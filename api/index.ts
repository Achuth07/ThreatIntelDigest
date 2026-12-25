import type { VercelRequest, VercelResponse } from '@vercel/node';
import { sql } from 'drizzle-orm';
import { storage, initializeStorage } from '../server/storage.js';
import { fetchCveFromR2, getCveHistory } from '../server/services/r2.js';
import { excerptFromSearchVector, SEARCH_VECTOR_HEAD } from '../server/services/cve-text.js';
import { EXPOSURE_CACHE, kevCatalogResponse, kevExposureResponse } from '../server/services/kev-exposure.js';
import { PRIORITISE_CACHE, cvePrioritiseResponse } from '../server/services/cve-prioritise.js';
import { publishedProfile, showDrafts } from '../client/src/lib/actor-profile.js';
import { extractCveMentions, getArticleCveIds, getArticlesMentioningCve, linkArticleCves, mergeRelatedNews } from '../server/services/article-cves.js';
import { checkSiteRateLimit, clientIp, isExemptFromSiteLimit, isNoDatabaseRoute, limitsFor } from '../server/services/site-rate-limit.js';
import { getDb as getSharedDb } from '../server/db.js';
import { FEED_HEADERS } from '../server/services/feed-request.js';
import { linkArticleActors, loadActors } from '../server/services/actor-news.js';
import { ARTICLE_EXCERPT_MAX, shortSummary } from '../server/api-v1/lib/text.js';
import { cvePageApiResponse, publishCveNews, publishHubs, publishSafely } from '../server/services/cve-page-data.js';
import { publishFeedLists, publishPages, snapshotApiResponse } from '../server/services/page-snapshots.js';
import { getDashboardOverview, publishDashboard } from '../server/services/dashboard.js';
import { loadActorDetail } from '../server/services/actor-detail.js';
import { FollowError, addFollow, combineFeeds, convertKeyword, followFeed, keywordVendorMatches, listFollows, planFor, removeFollow, searchCatalog } from '../server/follows.js';
import { FOLLOW_PLANS } from '../shared/follows.js';
import { applyImport, previewImport } from '../server/tech-import/index.js';
import { getTracked, listTracked, updateTracked } from '../server/tracker.js';
import { can } from '../shared/organizations.js';
import { alertsAvailable } from '../server/notifications/alert-settings.js';
import { ChannelLimitError, syncAccountEmail } from '../server/notifications/service.js';
import { getReport, getReportSettings, listReports, saveReportSettings } from '../server/reports/store.js';
import { previewAutomation } from '../server/automations/engine.js';
import { checkPreviewDefinition, createAutomation, deleteAutomation, listAutomations, listExecutions, updateAutomation } from '../server/automations/store.js';
import { MfaError, completeChallenge, disableMfa, enableMfa, mfaEnabled, mfaStatus, newChallenge, replaceRecoveryCodes, startSetup } from '../server/auth/mfa.js';
import { ProjectError, createProject, deleteProject, listProjectMembers, listProjects, projectOverview, removeProjectMember, resolveProject, setProjectMember, updateProject } from '../server/projects.js';
import {
  OrgError, acceptInvitation, createInvitation, createOrganization, deleteOrganization, listInvitations, listMembers, listOrganizations,
  previewInvitation, removeMember, renameOrganization, requireOrg, resendInvitation, revokeInvitation, setMemberRole,
} from '../server/organizations.js';

// Module-level guard: only initialize storage once per warm function invocation
let storageInitialized = false;

async function handleSitemapRequest(name: string | undefined, res: VercelResponse) {
  try {
    const { renderSitemap } = await import('../server/services/sitemap.js');
    const xml = await renderSitemap(name, getDb);
    if (xml === null) {
      return res.status(404).send('Not found');
    }
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).send(xml);
  } catch (error) {
    console.error('Error generating sitemap:', error);
    return res.status(500).send('Error generating sitemap');
  }
}

// Public RSS and JSON feeds of new KEV entries and critical CVEs (WHA-31). No account needed.
// The CDN caches each feed, so the per-IP limit only counts requests that reach this function.
async function handleFeedRequest(req: VercelRequest, res: VercelResponse, pathname: string) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).send('Method not allowed');

  const feeds = await import('../server/services/public-feeds.js');
  const parsed = feeds.parseFeedPath(pathname);
  if (!parsed) return res.status(404).send('Not found');

  try {
    const limited = await feeds.checkFeedRateLimit(() => getSharedDb() as any, clientIp(req.headers));
    if (limited.blocked) {
      res.setHeader('Retry-After', String(limited.retryAfter));
      res.setHeader('Cache-Control', 'no-store');
      return res.status(429).send('Too many requests. Feeds are cached for 15 minutes, so polling more often than that has no benefit.');
    }

    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    const { neon } = await import('@neondatabase/serverless');
    const feed = await feeds.getFeed(neon(process.env.DATABASE_URL) as any, parsed.slug);

    res.setHeader('Content-Type', parsed.format === 'xml' ? 'application/rss+xml; charset=utf-8' : 'application/feed+json; charset=utf-8');
    res.setHeader('Cache-Control', `public, s-maxage=${feeds.FEED_CACHE_SECONDS}, stale-while-revalidate=86400`);
    res.setHeader('X-Robots-Tag', 'noindex');
    return res.status(200).send(parsed.format === 'xml' ? feeds.renderRss(feed) : feeds.renderJsonFeed(feed));
  } catch (error) {
    console.error('Error generating feed:', error);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(500).send('Error generating feed');
  }
}

// Consolidated API handler that handles all endpoints through action-based routing
export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Sitemaps are rewritten here from vercel.json; answer before any storage setup.
  const sitemapPath = new URL(req.url!, `https://${req.headers.host}`).pathname;
  const sitemapMatch = sitemapPath.match(/^\/sitemap(?:-([a-z0-9-]+))?\.xml$/);
  if (sitemapMatch) {
    return handleSitemapRequest(sitemapMatch[1], res);
  }

  // Public feeds (WHA-31) are rewritten here from vercel.json, and need no storage setup either.
  if (sitemapPath.startsWith('/feeds/')) {
    return handleFeedRequest(req, res, sitemapPath);
  }

  // What the CVE pages request, from R2. Answered before the storage setup and the rate limiter, which
  // both use Postgres: crawlers open these pages all day and would keep the database awake.
  // The same goes for the vendor, weakness, product, threat actor and report pages.
  const stored = await cvePageApiResponse(sitemapPath, req.method, req.query.limit)
    ?? await snapshotApiResponse(sitemapPath, req.method, req.query);
  if (stored) {
    res.setHeader('Cache-Control', stored.cache);
    return res.status(stored.status).json(stored.body);
  }

  // IMPORTANT: Initialize storage to switch from MemStorage to PostgresStorage
  // This is required for Vercel serverless functions, but only needs to run once per warm invocation.
  // Creating it queries rss_sources, so routes that never use Postgres skip it.
  if (!storageInitialized && !isNoDatabaseRoute(sitemapPath)) {
    await initializeStorage();
    storageInitialized = true;
  }

  const { pathname } = new URL(req.url!, `https://${req.headers.host}`);
  const action = req.query.action as string || '';

  console.log(`API Request: ${req.method} ${pathname} with action: ${action}`);

  // Handle different API endpoints based on pathname and action
  try {
    const accessFailure = getPrivilegedRouteFailure(req, pathname, action);
    if (accessFailure) {
      return res.status(accessFailure.status).json({ message: accessFailure.message });
    }

    // Per-IP throttling against bulk scraping (WHA-41). Scheduled jobs and the admin are not counted.
    if (!isExemptFromSiteLimit(pathname, req.method) && !hasCronSecret(req) && getAdminTokenStatus(req) !== 'admin') {
      const limited = await checkSiteRateLimit(() => getSharedDb() as any, clientIp(req.headers), limitsFor(pathname, req.method));
      if (limited.blocked) {
        res.setHeader('Retry-After', String(limited.retryAfter));
        res.setHeader('Cache-Control', 'no-store');
        return res.status(429).json({ message: 'Too many requests. Please wait a moment and try again.' });
      }
    }

    // Auth endpoints - handle email auth separately from Google OAuth
    if (pathname.startsWith('/api/auth/email')) {
      return handleEmailAuthEndpoints(req, res);
    }

    // Two-step sign-in settings (WHA-86)
    if (pathname === '/api/account/mfa' || pathname.startsWith('/api/account/mfa/')) {
      return handleMfaEndpoints(req, res, pathname);
    }

    if (pathname.startsWith('/api/auth')) {
      return handleAuthEndpoints(req, res, action);
    }

    // Sources endpoints
    if (pathname.startsWith('/api/sources')) {
      return handleSourcesEndpoints(req, res, action);
    }

    // Articles endpoints
    if (pathname.startsWith('/api/articles')) {
      return handleArticlesEndpoints(req, res, action);
    }

    // Bookmarks endpoints
    if (pathname.startsWith('/api/bookmarks')) {
      return handleBookmarksEndpoints(req, res, action);
    }

    // User management endpoints
    if (pathname.startsWith('/api/user-management')) {
      return handleUserManagementEndpoints(req, res, action);
    }

    // User onboarding endpoints
    if (pathname.startsWith('/api/user/onboarding')) {
      return handleUserOnboardingEndpoints(req, res, action);
    }

    // User source preferences endpoints
    if (pathname.startsWith('/api/user-source-preferences')) {
      return handleUserSourcePreferencesEndpoints(req, res, action);
    }

    // User preferences endpoints
    if (pathname.startsWith('/api/user-preferences')) {
      return handleUserPreferencesEndpoints(req, res, action);
    }

    // Watchlist endpoints
    if (pathname.startsWith('/api/watchlist')) {
      return handleWatchlistEndpoints(req, res, action);
    }

    // Follows: threat actors, KEV, topics and industries (WHA-80)
    if (pathname === '/api/follows' || pathname.startsWith('/api/follows/')) {
      return handleFollowEndpoints(req, res, pathname);
    }

    // Projects that group follows and channels (WHA-83)
    if (pathname === '/api/projects' || pathname.startsWith('/api/projects/')) {
      return handleProjectEndpoints(req, res, pathname);
    }

    // Organizations, members and invitations (WHA-87)
    if (pathname === '/api/organizations' || pathname.startsWith('/api/organizations/') || pathname.startsWith('/api/invitations/')) {
      return handleOrganizationEndpoints(req, res, pathname);
    }

    // Stats endpoints
    // The dashboard's figures normally come from R2 (snapshotApiResponse); this is the fallback.
    if (pathname === '/api/stats/overview') {
      try {
        const overview = await getDashboardOverview(getSharedDb() as any);
        res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
        return res.status(200).json(overview);
      } catch (error) {
        console.error('Error building the dashboard overview:', error);
        return res.status(500).json({ error: 'Failed to fetch stats' });
      }
    }

    if (pathname.startsWith('/api/stats/top-cwes')) {
      try {
        const stats = await storage.getTop25CWEs();
        res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
        return res.status(200).json(stats);
      } catch (error) {
        console.error("Error fetching Top 25 CWEs:", error);
        return res.status(500).json({ error: "Failed to fetch stats" });
      }
    }

    if (pathname.startsWith('/api/stats/industries')) {
      try {
        const stats = await storage.getIndustryStats();
        res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
        return res.status(200).json(stats);
      } catch (error) {
        console.error("Error fetching industry stats:", error);
        return res.status(500).json({ error: "Failed to fetch stats" });
      }
    }

    if (pathname.startsWith('/api/stats/top-malware')) {
      try {
        const days = parseBoundedInt(req.query.days, 7, MAX_STATS_DAYS);
        const stats = await storage.getTopMalware(days);
        res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
        return res.status(200).json(stats);
      } catch (error) {
        console.error("Error fetching top malware:", error);
        return res.status(500).json({ error: "Failed to fetch top malware" });
      }
    }

    // Global Threat Map Data (R2 Proxy)
    if (pathname === '/api/map-data') {
      try {
        const { S3Client, GetObjectCommand } = await import('@aws-sdk/client-s3');

        const r2 = new S3Client({
          region: 'auto',
          endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
          credentials: {
            accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
            secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
          },
        });

        const command = new GetObjectCommand({
          Bucket: process.env.R2_BUCKET_NAME,
          Key: 'threat-map/data.json',
        });

        const response = await r2.send(command);

        if (!response.Body) {
          throw new Error('No body in R2 response');
        }

        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
        const str = await response.Body.transformToString();
        return res.send(str);

      } catch (error) {
        console.error("Error fetching map data from R2:", error);
        // Fallback: If R2 fails (e.g. file doesn't exist yet), return empty array
        return res.json([]);
      }
    }

    // GET /api/cve-prioritise?id=CVE-...&id=CVE-... (CVE prioritiser, WHA-29). It has its own prefix, so it
    // is matched here; the dispatcher only sends /api/kev... to the KEV handler.
    if ((pathname === '/api/cve-prioritise' || pathname === '/api/cve-prioritise/') && req.method === 'GET') {
      try {
        const result = await cvePrioritiseResponse(storage, req.query.id);
        if (result.status === 200) res.setHeader('Cache-Control', PRIORITISE_CACHE);
        return res.status(result.status).json(result.body);
      } catch (error) {
        console.error('Error prioritising CVEs:', error);
        return res.status(500).json({ error: 'Failed to prioritise CVEs' });
      }
    }

    // Vulnerabilities endpoints
    if (pathname.startsWith('/api/vulnerabilities/vendors')) {
      return handleVulnerabilitiesVendorsEndpoint(req, res);
    }

    const cveHistoryMatch = pathname.match(/^\/api\/vulnerabilities\/(CVE-\d{4}-\d{4,})\/history$/);
    if (cveHistoryMatch) {
      if (req.method !== 'GET') {
        return res.status(405).json({ message: 'Method not allowed' });
      }
      const changes = await getCveHistory(cveHistoryMatch[1]);
      res.setHeader('Cache-Control', 'public, s-maxage=900, stale-while-revalidate=3600');
      return res.status(200).json({ cveId: cveHistoryMatch[1], changes });
    }

    // Check for specific CVE ID in the path
    const cveIdMatch = pathname.match(/^\/api\/vulnerabilities\/(CVE-\d{4}-\d{4,})$/);
    if (cveIdMatch) {
      return handleVulnerabilityDetailEndpoint(req, res, cveIdMatch[1]);
    }


    if (pathname.startsWith('/api/vulnerabilities')) {
      return handleVulnerabilitiesEndpoints(req, res, action);
    }

    // Watchlist endpoints
    if (pathname.startsWith('/api/watchlist')) {
      return handleWatchlistEndpoints(req, res, action);
    }



    // Fetch feeds endpoints
    if (pathname.startsWith('/api/fetch-feeds')) {
      return handleFetchFeedsEndpoints(req, res, action);
    }

    // Fetch article endpoints
    if (pathname.startsWith('/api/fetch-article')) {
      return handleFetchArticleEndpoints(req, res, action);
    }

    // Database endpoints
    if (pathname.startsWith('/api/database')) {
      return handleDatabaseEndpoints(req, res, action);
    }

    // IndexNow endpoint
    if (pathname.startsWith('/api/admin/indexnow/submit')) {
      return handleIndexNowEndpoint(req, res);
    }

    // Backfill endpoint to fetch missing NVD data for KEVs
    if (pathname === '/api/admin/backfill-nvd' && req.method === 'GET') {
      try {
        console.log('Starting NVD backfill for KEVs...');
        const { drizzle } = await import('drizzle-orm/neon-serverless');
        const { Pool } = await import('@neondatabase/serverless');
        const { sql } = await import('drizzle-orm');

        if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL missing');
        const pool = new Pool({ connectionString: process.env.DATABASE_URL });
        const db = drizzle(pool);

        // Get KEVs
        const kevsResult = await db.execute(sql`SELECT cve_id FROM known_exploited_vulnerabilities`);
        const kevIds = kevsResult.rows.map((r: any) => r.cve_id as string);

        // Get existing NVDs
        const nvdResult = await db.execute(sql`SELECT id FROM vulnerabilities`);
        const nvdIds = new Set(nvdResult.rows.map((r: any) => r.id as string));

        // Find missing
        const missing = kevIds.filter(id => !nvdIds.has(id));
        console.log(`Found ${missing.length} KEVs missing NVD data`);

        if (missing.length === 0) {
          return res.json({ message: 'All KEVs have NVD data', missing: 0 });
        }

        // Process batch of 10
        const batch = missing.slice(0, 10);
        let processed = 0;
        const errors = [];

        for (const cveId of batch) {
          try {
            // Fetch from NVD
            console.log(`Fetching ${cveId} from NVD...`);
            const nvdRes = await fetch(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${cveId}`, {
              headers: {
                'apiKey': process.env.NVD_API_KEY || '',
                'User-Agent': 'ThreatIntelDigest/1.0'
              }
            });

            if (!nvdRes.ok) throw new Error(`Status ${nvdRes.status}`);
            const data = await nvdRes.json();
            const vuln = data.vulnerabilities?.[0]?.cve;

            if (vuln) {
              // Simplified Upsert Logic
              const description = vuln.descriptions?.find((d: any) => d.lang === 'en')?.value || 'No description';

              let cvssV3Score = null, cvssV3Severity = null;
              const metrics = vuln.metrics;
              if (metrics?.cvssMetricV31?.[0]) {
                cvssV3Score = metrics.cvssMetricV31[0].cvssData.baseScore;
                cvssV3Severity = metrics.cvssMetricV31[0].cvssData.baseSeverity;
              } else if (metrics?.cvssMetricV30?.[0]) {
                cvssV3Score = metrics.cvssMetricV30[0].cvssData.baseScore;
                cvssV3Severity = metrics.cvssMetricV30[0].cvssData.baseSeverity;
              }

              // Upsert
              await db.execute(sql`
                  INSERT INTO vulnerabilities (id, published_date, last_modified_date, vuln_status, cvss_v3_score, cvss_v3_severity)
                  VALUES (${cveId}, ${vuln.published}, ${vuln.lastModified}, ${vuln.vulnStatus}, ${cvssV3Score ? String(cvssV3Score) : null}, ${cvssV3Severity})
                  ON CONFLICT (id) DO UPDATE SET
                    cvss_v3_score = EXCLUDED.cvss_v3_score,
                    cvss_v3_severity = EXCLUDED.cvss_v3_severity
                `);
              processed++;
            }
            // Rate limit
            await new Promise(r => setTimeout(r, 600));
          } catch (e) {
            console.error(`Error processing ${cveId}:`, e);
            errors.push({ id: cveId, error: String(e) });
          }
        }

        return res.json({
          message: `Processed ${processed} CVEs`,
          remaining: missing.length - batch.length,
          errors
        });

      } catch (err) {
        return res.status(500).json({ error: String(err) });
      }
    }

    // KEV endpoints
    if (pathname.startsWith('/api/kev') || pathname.startsWith('/api/cron/fetch-kev')) {
      return handleKevEndpoints(req, res, action);
    }

    // Vendor and CWE hub data (WHA-24)
    if (pathname === '/api/cron/patch-tuesday') {
      return handlePatchTuesdayCron(req, res);
    }
    if (pathname.startsWith('/api/hubs/') || pathname === '/api/cron/refresh-hub-stats') {
      return handleHubEndpoints(req, res);
    }

    // Threat Groups endpoints
    if (pathname.startsWith('/api/threat-groups')) {
      return handleThreatGroupsEndpoints(req, res, action);
    }

    // WhatCyber Blog RSS Endpoint
    if (pathname === '/api/rss/whatcyber') {
      return handleWhatCyberRssEndpoint(req, res);
    }

    // Weekly Digest Cron endpoint
    if (pathname === '/api/cron/weekly-digest') {
      return handleWeeklyDigestCronEndpoint(req, res, action);
    }

    // Global Search
    if (pathname === '/api/global-search') {
      try {
        const q = req.query.q as string || '';
        if (!q) {
          return res.status(400).json({ error: 'Query parameter q is required' });
        }
        const results = await storage.globalSearch(q);
        return res.status(200).json(results);
      } catch (error) {
        console.error('Error handling global search:', error);
        return res.status(500).json({ error: 'Internal server error during search' });
      }
    }

    // Default 404 response
    res.status(404).json({ message: 'API endpoint not found' });
  } catch (error) {
    console.error('API Error:', error);
    res.status(500).json({
      message: 'Internal server error',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}

// In-memory storage for local development
let inMemorySources: any[] = [
  {
    id: '1',
    name: 'Bleeping Computer',
    url: 'https://www.bleepingcomputer.com/feed/',
    icon: 'fas fa-exclamation',
    color: '#ef4444',
    isActive: true,
    lastFetched: new Date().toISOString()
  },
  {
    id: '2',
    name: 'Microsoft Security Blog',
    url: 'https://www.microsoft.com/en-us/security/blog/feed/',
    icon: 'fas fa-microsoft',
    color: '#00bcf2',
    isActive: true,
    lastFetched: new Date().toISOString()
  },
  {
    id: '3',
    name: 'The DFIR Report',
    url: 'https://thedfirreport.com/feed/',
    icon: 'fas fa-file-alt',
    color: '#8b5cf6',
    isActive: true,
    lastFetched: new Date().toISOString()
  },
  {
    id: '4',
    name: 'Palo Alto Unit 42',
    url: 'https://unit42.paloaltonetworks.com/feed/',
    icon: 'fas fa-shield-alt',
    color: '#f97316',
    isActive: true,
    lastFetched: new Date().toISOString()
  },
  {
    id: '5',
    name: 'The Hacker News',
    url: 'https://feeds.feedburner.com/TheHackersNews',
    icon: 'fas fa-user-secret',
    color: '#ef4444',
    isActive: true,
    lastFetched: new Date().toISOString()
  }
];

// In-memory storage for user source preferences (local development)
let inMemoryUserPreferences: any[] = [];



// Helper function to get user ID from request
function getUserIdFromRequest(req: any): number | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }

  const token = authHeader.substring(7); // Remove 'Bearer ' prefix
  const payload = verifyToken(token);

  if (!payload || !payload.userId) {
    return null;
  }

  return payload.userId;
}

import { pgTable, serial, varchar, text, timestamp } from 'drizzle-orm/pg-core';
import { eq } from 'drizzle-orm';
import * as crypto from 'crypto';
import { boolean as pgBoolean, integer, jsonb } from 'drizzle-orm/pg-core';

// Define the users table schema directly
const users = pgTable('users', {
  id: serial('id').primaryKey(),
  googleId: varchar('google_id', { length: 255 }).unique(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  avatar: text('avatar'),
  passwordHash: text('password_hash'),
  emailVerified: pgBoolean('email_verified').default(false),
  verificationToken: text('verification_token'),
  verificationTokenExpiry: timestamp('verification_token_expiry'),
  resetToken: text('reset_token'),
  resetTokenExpiry: timestamp('reset_token_expiry'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  lastLoginAt: timestamp('last_login_at').defaultNow().notNull(),
  role: text('role'),
  topics: jsonb('topics').$type<string[]>().default([]),
  hasOnboarded: pgBoolean('has_onboarded').default(false),
  loginCount: integer('login_count').default(1),
});

// Define the user_preferences table schema directly
const userPreferences = pgTable('user_preferences', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').notNull().unique().references(() => users.id, { onDelete: 'cascade' }),
  displayName: text('display_name'),
  watchlistKeywords: text('watchlist_keywords'),
  autoExtractIOCs: pgBoolean('auto_extract_iocs').default(true),
  autoEnrichIOCs: pgBoolean('auto_enrich_iocs').default(false),
  hiddenIOCTypes: jsonb('hidden_ioc_types').$type<string[]>().default([]),
  emailWeeklyDigest: pgBoolean('email_weekly_digest').default(false),
  emailWatchlistAlerts: pgBoolean('email_watchlist_alerts').default(false),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

// The admin account, from ADMIN_EMAIL only. Without it nobody is admin: there is no built-in default.
// The match is exact on purpose: email sign-up does not prove the address belongs to the person,
// so a case variant of the admin address must not count as the admin.
const CONFIGURED_ADMIN_EMAIL = process.env.ADMIN_EMAIL?.trim() || null;
function isAdminEmail(email: string | null | undefined): boolean {
  return CONFIGURED_ADMIN_EMAIL !== null && typeof email === 'string' && email === CONFIGURED_ADMIN_EMAIL;
}

// Login tokens are signed with SESSION_SECRET only. Without it, tokens can be neither issued nor
// accepted: a built-in fallback key would be public in this repository, letting anyone forge one.
function sessionSecret(): string | null {
  return process.env.SESSION_SECRET || null;
}

// Simple interface for user tracking data
interface UserLoginRecord {
  id: number;
  googleId: string | null;
  name: string;
  email: string;
  avatar: string | null;
  createdAt: Date;
  lastLoginAt: Date;
  hasOnboarded: boolean;
}

/**
 * Get database connection (singleton - reused across warm invocations)
 */
let cachedDb: any = null;
async function getDb() {
  if (cachedDb) return cachedDb;

  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('DATABASE_URL environment variable is required');
  }

  // Import modules dynamically to avoid module loading issues
  const { drizzle } = await import('drizzle-orm/neon-serverless');
  const { Pool } = await import('@neondatabase/serverless');

  const pool = new Pool({ connectionString });
  cachedDb = drizzle(pool);
  return cachedDb;
}

/**
 * Initialize the users table if it doesn't exist
 */
async function initializeUsersTable() {
  const db = await getDb();

  try {
    // Check if table exists by attempting to query it
    await db.execute(sql`SELECT 1 FROM users LIMIT 1`);
  } catch (error) {
    // If table doesn't exist, create it
    if (error instanceof Error && error.message.includes('relation "users" does not exist')) {
      console.log('Creating users table...');
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS users (
          id SERIAL PRIMARY KEY,
          google_id VARCHAR(255) UNIQUE NOT NULL,
          name TEXT NOT NULL,
          email TEXT NOT NULL,
          avatar TEXT,
          created_at TIMESTAMP DEFAULT NOW() NOT NULL,
          last_login_at TIMESTAMP DEFAULT NOW() NOT NULL
        )
      `);
      console.log('Users table created successfully');
    } else {
      throw error;
    }
  }

  // Ensure login_count column exists for older users
  try {
    await db.execute(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS login_count INTEGER DEFAULT 1`);
  } catch (error) {
    console.error('Error adding login_count column:', error);
  }
}

/**
 * Get or create a user record in the database
 * @param googleId Google user ID
 * @param name User's name
 * @param email User's email
 * @param avatar User's avatar URL
 * @returns User record
 */
async function getOrCreateUser(googleId: string, name: string, email: string, avatar: string | null): Promise<UserLoginRecord> {
  const db = await getDb();

  try {
    // Try to find existing user
    const existingUsers = await db.select().from(users).where(eq(users.googleId, googleId)).limit(1);

    if (existingUsers.length > 0) {
      const existingUser = existingUsers[0];
      // Update last login time and increment login count
      const updatedUsers = await db.update(users)
        .set({ 
          lastLoginAt: new Date(),
          loginCount: sql`${users.loginCount} + 1`
        })
        .where(eq(users.id, existingUser.id))
        .returning();

      const updatedUser = updatedUsers[0];
      return {
        id: updatedUser.id,
        googleId: updatedUser.googleId,
        name: updatedUser.name,
        email: updatedUser.email,
        avatar: updatedUser.avatar || null,
        createdAt: updatedUser.createdAt,
        lastLoginAt: updatedUser.lastLoginAt,
        hasOnboarded: updatedUser.hasOnboarded || false,
      };
    } else {
      // Create new user
      const newUsers = await db.insert(users).values({
        googleId,
        name,
        email,
        avatar: avatar || null,
      }).returning();

      const newUser = newUsers[0];
      return {
        id: newUser.id,
        googleId: newUser.googleId,
        name: newUser.name,
        email: newUser.email,
        avatar: newUser.avatar || null,
        createdAt: newUser.createdAt,
        lastLoginAt: newUser.lastLoginAt,
        hasOnboarded: false,
      };
    }
  } catch (error) {
    console.error('Error in getOrCreateUser:', error);
    throw error;
  }
}

/**
 * Generate a secure JWT token
 * @param payload Data to include in the token
 * @returns Token string
 */
function generateToken(payload: any): string {
  const secret = sessionSecret();
  // Callers catch this and answer 500: signing in fails rather than issuing a forgeable token.
  if (!secret) throw new Error('SESSION_SECRET is not set; cannot issue login tokens');
  const header = { alg: 'HS256', typ: 'JWT' };

  // Add issued at time and ensure expiration is a number
  const fullPayload = {
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor((Date.now() + 24 * 60 * 60 * 1000) / 1000) // 24 hours in seconds
  };

  const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64').replace(/=/g, '');
  const encodedPayload = Buffer.from(JSON.stringify(fullPayload)).toString('base64').replace(/=/g, '');

  // Create signature using HMAC-SHA256
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest('base64')
    .replace(/=/g, '');

  return `${encodedHeader}.${encodedPayload}.${signature}`;
}

/**
 * Verify a token with enhanced security checks
 * @param token Token to verify
 * @returns Decoded payload or null if invalid
 */
function verifyToken(token: string): any | null {
  try {
    // Basic format check
    const parts = token.split('.');
    if (parts.length !== 3) {
      return null;
    }

    const [encodedHeader, encodedPayload, signature] = parts;
    const secret = sessionSecret();
    if (!secret) {
      return null;
    }

    // Verify signature using timing-safe comparison
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(`${encodedHeader}.${encodedPayload}`)
      .digest('base64')
      .replace(/=/g, '');

    // Use timingSafeEqual to prevent timing attacks
    try {
      const expectedSigBuffer = Buffer.from(expectedSignature);
      const actualSigBuffer = Buffer.from(signature);

      // Ensure buffers are same length for timingSafeEqual
      if (expectedSigBuffer.length !== actualSigBuffer.length) {
        return null;
      }

      if (!crypto.timingSafeEqual(expectedSigBuffer, actualSigBuffer)) {
        return null;
      }
    } catch (e) {
      return null;
    }

    // Decode payload
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64').toString());

    // Check if token has expired
    const currentTime = Math.floor(Date.now() / 1000);
    if (payload.exp && currentTime > payload.exp) {
      return null;
    }

    // Check if issued at time is in the future (prevents future tokens)
    if (payload.iat && payload.iat > currentTime + 60) { // Allow 1 minute clock skew
      return null;
    }

    return payload;
  } catch (error) {
    console.error('Token verification error:', error);
    return null;
  }
}

// Fails closed: without a configured secret, no request can match it.
function hasCronSecret(req: VercelRequest): boolean {
  const secret = process.env.CRON_SECRET;
  const authHeader = req.headers.authorization;
  if (!secret || !authHeader) {
    return false;
  }

  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(authHeader);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function getAdminTokenStatus(req: VercelRequest): 'admin' | 'not-admin' | 'invalid' {
  // verifyToken rejects every token when SESSION_SECRET is missing, so this fails closed too.
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return 'invalid';
  }

  const payload = verifyToken(authHeader.substring(7));
  if (!payload) {
    return 'invalid';
  }
  return payload.isAdmin === true ? 'admin' : 'not-admin';
}

// Path checks use the same prefixes as the dispatcher, so no variant can skip the guard.
function getPrivilegedRouteFailure(
  req: VercelRequest,
  pathname: string,
  action: string
): { status: number; message: string } | null {
  if (pathname.startsWith('/api/cron')) {
    return hasCronSecret(req) ? null : { status: 401, message: 'Unauthorized' };
  }

  const isAdminRoute =
    pathname.startsWith('/api/admin') ||
    pathname.startsWith('/api/fetch-feeds') ||
    pathname.startsWith('/api/fetch-cves') ||
    (pathname.startsWith('/api/database') && action !== 'ping');
  if (!isAdminRoute || hasCronSecret(req)) {
    return null;
  }

  const status = getAdminTokenStatus(req);
  if (status === 'admin') {
    return null;
  }
  return status === 'not-admin'
    ? { status: 403, message: 'Admin access required' }
    : { status: 401, message: 'Unauthorized' };
}

const MAX_LIST_LIMIT = 100;
// CDN caching for the public CVE and KEV lists, which every visit to those pages requests.
const LIST_CACHE = 'public, s-maxage=300, stale-while-revalidate=3600';
const MAX_STATS_DAYS = 366;

function parseBoundedInt(value: unknown, fallback: number, max: number): number {
  const parsed = parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return fallback;
  }
  return Math.min(parsed, max);
}

function parseListLimit(value: unknown, fallback: number): number {
  return parseBoundedInt(value, fallback, MAX_LIST_LIMIT);
}

function parseListPage(value: unknown): number {
  return parseBoundedInt(value, 1, Number.MAX_SAFE_INTEGER);
}

function parseListOffset(value: unknown): number {
  const parsed = parseInt(String(value), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

async function handleGoogleCallback(req: VercelRequest, res: VercelResponse) {
  const { code } = req.query;

  // Determine the redirect URI based on environment
  // Use VERCAL_ENV for Vercel deployments, fallback to NODE_ENV
  const isProduction = process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
  const backendUrl = isProduction ? 'https://www.whatcyber.com' : 'http://localhost:5001';
  const frontendUrl = isProduction ? 'https://www.whatcyber.com/threatfeed' : 'http://localhost:5173/threatfeed';
  const redirectUri = `${backendUrl}/api/auth?action=callback`;

  console.log('Environment Detection:');
  console.log('  VERCEL_ENV:', process.env.VERCEL_ENV);
  console.log('  NODE_ENV:', process.env.NODE_ENV);
  console.log('  Is Production:', isProduction);

  console.log('Google Callback - Environment:', process.env.NODE_ENV);
  console.log('Google Callback - Is Production:', isProduction);
  console.log('Google Callback - Backend URL:', backendUrl);
  console.log('Google Callback - Frontend URL:', frontendUrl);
  console.log('Google Callback - Redirect URI:', redirectUri);
  console.log('Google Callback - Received Code:', !!code);

  if (!code) {
    // If there's no code, redirect to the frontend with an error
    console.log('Google Callback - No code received, redirecting with error');
    res.redirect(`${frontendUrl}?error=authentication_failed`);
    return;
  }

  try {
    // Initialize users table if it doesn't exist
    await initializeUsersTable();

    // Exchange the code for an access token
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID || '',
        client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
        code: code as string,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }),
    });

    if (!tokenResponse.ok) {
      throw new Error(`Token exchange failed: ${tokenResponse.status}`);
    }

    const tokenData = await tokenResponse.json();

    // Get user profile information
    const profileResponse = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: {
        'Authorization': `Bearer ${tokenData.access_token}`,
      },
    });

    if (!profileResponse.ok) {
      throw new Error(`Profile fetch failed: ${profileResponse.status}`);
    }

    const profile = await profileResponse.json();

    // Save user to database using our tracking utility
    const user = await getOrCreateUser(
      profile.id,
      profile.name,
      profile.email,
      profile.picture
    );

    // Generate authentication token
    const tokenPayload = {
      userId: user.id,
      email: user.email,
      name: user.name,
      isAdmin: isAdminEmail(user.email),
      exp: Date.now() + 24 * 60 * 60 * 1000 // 24 hours
    };

    const token = generateToken(tokenPayload);

    // Prepare user data for frontend
    const userData = {
      id: user.id,
      googleId: user.googleId,
      name: user.name,
      email: user.email,
      avatar: user.avatar,
      isAdmin: isAdminEmail(user.email),
      hasOnboarded: user.hasOnboarded,
      token: token
    };

    // Redirect to frontend with user data (URL encoded)
    const userDataString = encodeURIComponent(JSON.stringify(userData));
    const redirectUrl = `${frontendUrl}?user=${userDataString}`;
    // Never log this address: it holds the login token.
    res.redirect(redirectUrl);
  } catch (error) {
    console.error('Authentication error:', error);
    console.log('Google Callback - Redirecting with error');
    res.redirect(`${frontendUrl}?error=authentication_failed`);
  }
}

async function handleGoogleLogin(req: VercelRequest, res: VercelResponse) {
  // Determine the redirect URI based on environment
  // Use VERCAL_ENV for Vercel deployments, fallback to NODE_ENV
  const isProduction = process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
  const backendUrl = isProduction ? 'https://www.whatcyber.com' : 'http://localhost:5001';
  const redirectUri = `${backendUrl}/api/auth?action=callback`;

  console.log('Google Login - Environment Detection:');
  console.log('  VERCEL_ENV:', process.env.VERCEL_ENV);
  console.log('  NODE_ENV:', process.env.NODE_ENV);
  console.log('  Is Production:', isProduction);
  console.log('  Backend URL:', backendUrl);
  console.log('  Redirect URI:', redirectUri);

  const googleAuthUrl = `https://accounts.google.com/o/oauth2/v2/auth?` +
    `client_id=${process.env.GOOGLE_CLIENT_ID || ''}` +
    `&redirect_uri=${redirectUri}` +
    `&response_type=code` +
    `&scope=openid%20email%20profile` +
    `&access_type=offline`;

  console.log('Google Login - Final Auth URL:', googleAuthUrl);
  res.redirect(googleAuthUrl);
}


// Handler for checking authentication status
async function handleAuthStatus(req: VercelRequest, res: VercelResponse) {
  // Since we're using localStorage for authentication data in the frontend,
  // we can't actually check a server-side session state in this simple implementation.
  // In a real implementation, we would check the session or JWT here.
  res.status(200).json({
    isAuthenticated: false,
    message: 'Authentication status should be checked via localStorage in the frontend. This endpoint is not used in the current implementation.'
  });
}

// Handler for logging out
async function handleLogout(req: VercelRequest, res: VercelResponse) {
  res.status(200).json({
    message: 'Logged out successfully. User data is cleared from localStorage.'
  });
}

// Two-step sign-in for the signed-in user (WHA-86): GET /api/account/mfa says whether it is on;
// POST /setup ({ password }) returns a new secret, /enable ({ code }) turns it on and returns the
// recovery codes, /disable and /recovery-codes ({ code }) need a fresh code. See server/auth/mfa.ts.
async function handleMfaEndpoints(req: VercelRequest, res: VercelResponse, pathname: string) {
  const userId = getUserIdFromRequest(req);
  if (!userId) return res.status(401).json({ message: 'Sign in first.' });
  res.setHeader('Cache-Control', 'no-store');
  const db = getSharedDb() as any;
  const action = pathname.replace(/^\/api\/account\/mfa\/?/, '').replace(/\/$/, '');
  try {
    if (!action && req.method === 'GET') return res.status(200).json(await mfaStatus(db, userId));
    if (req.method === 'POST') {
      if (action === 'setup') return res.status(200).json(await startSetup(db, userId, req.body?.password));
      if (action === 'enable') return res.status(200).json({ recoveryCodes: await enableMfa(db, userId, req.body?.code) });
      if (action === 'recovery-codes') return res.status(200).json({ recoveryCodes: await replaceRecoveryCodes(db, userId, req.body?.code) });
      if (action === 'disable') {
        await disableMfa(db, userId, req.body?.code);
        return res.status(200).json(await mfaStatus(db, userId));
      }
    }
    return res.status(404).json({ message: 'Not found' });
  } catch (error) {
    if (error instanceof MfaError) return res.status(error.status).json({ code: error.code, message: error.message });
    console.error('Error handling two-step sign-in:', error);
    return res.status(500).json({ message: 'Could not update two-step sign-in. Please try again.' });
  }
}

async function handleEmailAuthEndpoints(req: VercelRequest, res: VercelResponse) {
  const { pathname } = new URL(req.url!, `https://${req.headers.host}`);

  // Check if database is configured
  if (!process.env.DATABASE_URL) {
    return res.status(500).json({
      error: 'Database not configured',
      message: 'EMAIL authentication requires PostgreSQL database'
    });
  }

  // Use singleton DB connection instead of creating new pool per request
  const db = await getDb();

  // Import only email-auth-specific dependencies (these are only needed here)
  const { PostgresStorage } = await import('../server/postgres-storage.js');
  const {
    hashPassword,
    verifyPassword,
    generateSecureToken,
    validatePasswordStrength
  } = await import('../server/auth/password-utils.js');
  const {
    sendVerificationEmail,
    sendPasswordResetEmail
  } = await import('../server/email-service.js');
  const { users: usersTable } = await import('../shared/schema.js');
  const { eq } = await import('drizzle-orm');

  // Create storage instance
  const storage = new PostgresStorage();

  // Determine environment for URL construction
  const isProduction = process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
  const baseUrl = isProduction ? 'https://www.whatcyber.com/threatfeed' : 'http://localhost:5173';

  // The end of a password sign-in: records it and answers with the login token.
  const finishLogin = async (user: { id: number; name: string; email: string; avatar: string | null; hasOnboarded: boolean | null }) => {
    await db.update(usersTable)
      .set({ lastLoginAt: new Date() })
      .where(eq(usersTable.id, user.id));
    const isAdmin = isAdminEmail(user.email);
    const token = generateToken({ userId: user.id, email: user.email, name: user.name, isAdmin });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      token,
      user: { id: user.id, name: user.name, email: user.email, avatar: user.avatar, isAdmin, hasOnboarded: user.hasOnboarded || false },
    });
  };

  // POST /api/auth/email/login/mfa ({ challenge, code }) - The second step (WHA-86)
  if ((pathname === '/api/auth/email/login/mfa' || pathname === '/api/auth/email/login/mfa/') && req.method === 'POST') {
    try {
      const userId = await completeChallenge(db, req.body?.challenge, req.body?.code);
      const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
      return await finishLogin(user);
    } catch (error) {
      if (error instanceof MfaError) return res.status(error.status).json({ code: error.code, message: error.message });
      console.error('MFA login error:', error);
      return res.status(500).json({ message: 'Could not sign you in. Please try again.' });
    }
  }

  // POST /api/auth/email/login - Login with email/password
  if ((pathname === '/api/auth/email/login' || pathname === '/api/auth/email/login/') && req.method === 'POST') {
    try {
      const { email, password } = req.body;

      if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required' });
      }

      // Find user by email
      const user = await storage.getUserByEmail(email);
      if (!user || !user.passwordHash) {
        // Don't reveal if user exists
        return res.status(401).json({ message: 'Email or password is wrong' });
      }

      // Verify password
      const isPasswordValid = await verifyPassword(password, user.passwordHash);
      if (!isPasswordValid) {
        return res.status(401).json({ message: 'Email or password is wrong' });
      }

      // Temporarily disable email verification requirement
      // Check if email is verified
      // if (!user.emailVerified) {
      //   return res.status(403).json({ 
      //     error: 'Email not verified',
      //     message: 'Please verify your email before logging in. Check your inbox for the verification link.' 
      //   });
      // }

      // With two-step sign-in on, the password earns a challenge for the next step, not a token.
      // An error reading the setting fails the sign-in: it must not skip the second step.
      if (await mfaEnabled(db, user.id)) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).json({ mfaRequired: true, challenge: newChallenge(user.id, user.passwordHash) });
      }

      return await finishLogin(user);

    } catch (error) {
      console.error('Email Login Error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }

  // POST /api/auth/email/register - Register a new account with email/password
  if ((pathname === '/api/auth/email/register' || pathname === '/api/auth/email/register/') && req.method === 'POST') {
    try {
      const { name, email, password } = req.body;

      if (!name || !email || !password) {
        return res.status(400).json({ error: 'All fields are required' });
      }

      const strength = validatePasswordStrength(password);
      if (!strength.valid) {
        return res.status(400).json({ error: 'Password too weak', message: strength.message });
      }

      const existingUser = await storage.getUserByEmail(email);
      if (existingUser) {
        return res.status(409).json({ error: 'Email already exists', message: 'Please use another email to create a new account or use "login instead". Also consider clearing cache before doing a password recovery or resetting credentials for already signed in email id if password changed before re-check' });
      }

      const passwordHash = await hashPassword(password);

      // Create user with email already verified for auto-login
      const newUser = await storage.createEmailUser({
        name,
        email,
        passwordHash,
        verificationToken: null,
        verificationTokenExpiry: null,
      });

      // Auto-verify the user during registration
      await storage.verifyUserEmail(newUser.id);

      // Generate JWT token for immediate login
      const tokenPayload = {
        userId: newUser.id,
        email: newUser.email,
        name: newUser.name,
        isAdmin: isAdminEmail(newUser.email),
      };
      const token = generateToken(tokenPayload);

      return res.status(200).json({
        message: 'Registration successful. Welcome to WhatCyber ThreatFeed!',
        token,
        user: {
          id: newUser.id,
          name: newUser.name,
          email: newUser.email,
          avatar: newUser.avatar,
          isAdmin: isAdminEmail(newUser.email),
          hasOnboarded: false,
        }
      });

    } catch (error) {
      console.error('Email Registration Error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }

  // POST /api/auth/email/verify - Verify email with token
  if ((pathname === '/api/auth/email/verify' || pathname === '/api/auth/email/verify/') && req.method === 'POST') {
    try {
      const { token } = req.body;

      if (!token) {
        return res.status(400).json({ error: 'Verification token is required' });
      }

      const user = await storage.getUserByVerificationToken(token);
      if (!user) {
        return res.status(404).json({ error: 'Invalid verification token' });
      }

      await db.update(usersTable)
        .set({ emailVerified: true })
        .where(eq(usersTable.id, user.id));

      return res.status(200).json({ message: 'Email verified successfully. Please log in to continue.' });

    } catch (error) {
      console.error('Email Verification Error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  }



  // Handler for email verification
  if ((pathname === '/api/auth/email/verify' || pathname === '/api/auth/email/verify/') && req.method === 'GET') {
    try {
      const token = req.query.token as string;

      if (!token) {
        // Redirect to login with error
        const loginUrl = isProduction
          ? 'https://www.whatcyber.com/login?error=missing_token'
          : 'http://localhost:5173/login?error=missing_token';
        return res.redirect(302, loginUrl);
      }

      // Find user by verification token (also checks expiry)
      const user = await storage.getUserByVerificationToken(token);
      if (!user) {
        // Redirect to login with error
        const loginUrl = isProduction
          ? 'https://www.whatcyber.com/login?error=invalid_token'
          : 'http://localhost:5173/login?error=invalid_token';
        return res.redirect(302, loginUrl);
      }

      // Verify the user's email
      await storage.verifyUserEmail(user.id);

      // Redirect to login with success message
      const loginUrl = isProduction
        ? 'https://www.whatcyber.com/login?verified=true'
        : 'http://localhost:5173/login?verified=true';
      return res.redirect(302, loginUrl);
    } catch (error) {
      console.error('Email verification error:', error);
      // Redirect to login with error
      const loginUrl = isProduction
        ? 'https://www.whatcyber.com/login?error=verification_failed'
        : 'http://localhost:5173/login?error=verification_failed';
      return res.redirect(302, loginUrl);
    }
  }

  // POST /api/auth/email/forgot-password - Request password reset
  if ((pathname === '/api/auth/email/forgot-password' || pathname === '/api/auth/email/forgot-password/') && req.method === 'POST') {
    try {
      const { email } = req.body;

      if (!email) {
        return res.status(400).json({ error: 'Email is required' });
      }

      // Find user by email
      const user = await storage.getUserByEmail(email);

      // Always return success to prevent email enumeration
      if (!user || !user.passwordHash) {
        return res.status(200).json({
          message: 'If an account with this email exists, a password reset link has been sent.'
        });
      }

      // Generate reset token (expires in 1 hour)
      const resetToken = generateSecureToken();
      const resetTokenExpiry = new Date(Date.now() + 60 * 60 * 1000);

      // Save reset token
      await storage.setResetToken(user.id, resetToken, resetTokenExpiry);

      // Send password reset email
      await sendPasswordResetEmail(email, user.name, resetToken);

      return res.status(200).json({
        message: 'If an account with this email exists, a password reset link has been sent.'
      });
    } catch (error) {
      console.error('Password reset request error:', error);
      return res.status(500).json({ error: 'Password reset request failed' });
    }
  }

  // POST /api/auth/email/reset-password - Reset password with token
  if ((pathname === '/api/auth/email/reset-password' || pathname === '/api/auth/email/reset-password/') && req.method === 'POST') {
    try {
      const { token, password } = req.body;

      if (!token || !password) {
        return res.status(400).json({ error: 'Token and new password are required' });
      }

      // Validate password strength
      const passwordValidation = validatePasswordStrength(password);
      if (!passwordValidation.valid) {
        return res.status(400).json({
          error: 'Password does not meet requirements',
          message: passwordValidation.message
        });
      }

      // Find user by reset token (also checks expiry)
      const user = await storage.getUserByResetToken(token);
      if (!user) {
        return res.status(400).json({ error: 'Invalid or expired reset token' });
      }

      // Hash new password
      const passwordHash = await hashPassword(password);

      // Update password and clear reset token
      await storage.updateUserPassword(user.id, passwordHash);
      await storage.clearResetToken(user.id);

      return res.status(200).json({
        message: 'Password reset successfully! You can now log in with your new password.'
      });
    } catch (error) {
      console.error('Password reset error:', error);
      return res.status(500).json({ error: 'Password reset failed' });
    }
  }

  // POST /api/auth/email/set-password - Allow authenticated users to set/change password
  if ((pathname === '/api/auth/email/set-password' || pathname === '/api/auth/email/set-password/') && req.method === 'POST') {
    try {
      // Get user ID from JWT token
      const userId = getUserIdFromRequest(req);
      if (!userId) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const { currentPassword, newPassword } = req.body;

      if (!newPassword) {
        return res.status(400).json({ error: 'New password is required' });
      }

      // Validate new password strength
      const passwordValidation = validatePasswordStrength(newPassword);
      if (!passwordValidation.valid) {
        return res.status(400).json({
          error: 'Password does not meet requirements',
          message: passwordValidation.message
        });
      }

      // Get user from database
      const { users: usersTable } = await import('../shared/schema.js');
      const { eq } = await import('drizzle-orm');
      const userResult = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);

      if (!userResult || userResult.length === 0) {
        return res.status(404).json({ error: 'User not found' });
      }

      const user = userResult[0];

      // If user already has a password, verify the current password
      if (user.passwordHash) {
        if (!currentPassword) {
          return res.status(400).json({ error: 'Current password is required' });
        }

        const isCurrentPasswordValid = await verifyPassword(currentPassword, user.passwordHash);
        if (!isCurrentPasswordValid) {
          return res.status(401).json({ error: 'Current password is incorrect' });
        }
      }

      // Hash new password
      const newPasswordHash = await hashPassword(newPassword);

      // Update password
      await storage.updateUserPassword(userId, newPasswordHash);

      // If this is a Google OAuth user setting their first password, mark email as verified
      if (user.googleId && !user.passwordHash) {
        await storage.verifyUserEmail(userId);
      }

      return res.status(200).json({
        message: user.passwordHash
          ? 'Password changed successfully!'
          : 'Password set successfully! You can now log in with your email and password.'
      });
    } catch (error) {
      console.error('Set password error:', error);
      return res.status(500).json({ error: 'Failed to set password' });
    }
  }

  // POST /api/auth/email/register - Register new user with email/password
  if ((pathname === '/api/auth/email/register' || pathname === '/api/auth/email/register/') && req.method === 'POST') {
    try {
      const { name, email, password } = req.body;

      // Validate input
      if (!name || !email || !password) {
        return res.status(400).json({ error: 'Name, email, and password are required' });
      }

      // Validate email format

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        return res.status(400).json({ error: 'Invalid email format' });
      }

      // Validate password strength
      const passwordValidation = validatePasswordStrength(password);
      if (!passwordValidation.valid) {
        return res.status(400).json({
          error: 'Password does not meet requirements',
          message: passwordValidation.message
        });
      }

      // Check if user already exists
      const existingUser = await storage.getUserByEmail(email);
      if (existingUser) {
        // Don't reveal if user exists (prevent email enumeration)
        return res.status(200).json({
          message: 'If this email is not already registered, you will receive a verification email shortly.'
        });
      }

      // Hash password
      const passwordHash = await hashPassword(password);

      // Generate verification token (expires in 24 hours)
      const verificationToken = generateSecureToken();
      const verificationTokenExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);

      // Create user
      const user = await storage.createEmailUser({
        name,
        email,
        passwordHash,
        verificationToken,
        verificationTokenExpiry
      });

      console.log('✅ User created successfully, preparing to send verification email:', {
        email,
        name,
        userId: user?.id,
        hasToken: !!verificationToken
      });

      // Send verification email
      try {
        await sendVerificationEmail(email, name, verificationToken);
        console.log('✅ Verification email sent successfully for:', email);
      } catch (emailError) {
        console.error('❌ Failed to send verification email:', emailError);
        // Don't fail registration if email fails - user can request new verification email
      }

      return res.status(200).json({
        message: 'If this email is not already registered, you will receive a verification email shortly.'
      });
    } catch (error) {
      console.error('Register error:', error);
      return res.status(500).json({ error: 'Registration failed' });
    }
  }

  // If no route matched
  return res.status(404).json({ error: 'Email auth endpoint not found' });
}

async function handleAuthEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  // Check if required environment variables are set
  if (!process.env.DATABASE_URL) {
    return res.status(500).json({
      error: 'Database not configured',
      message: 'DATABASE_URL environment variable is not set'
    });
  }

  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    return res.status(500).json({
      error: 'Google OAuth not configured',
      message: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET environment variables are required'
    });
  }

  switch (action) {
    case 'google':
      return handleGoogleLogin(req, res);
    case 'callback':
      return handleGoogleCallback(req, res);
    case 'status':
      return handleAuthStatus(req, res);
    case 'logout':
      return handleLogout(req, res);
    default:
      res.status(400).json({ error: 'Invalid action parameter' });
  }
}

async function handleSourcesEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  try {
    console.log(`${req.method} /api/sources - Starting request`);

    // Use in-memory storage when no DATABASE_URL is provided
    if (!process.env.DATABASE_URL) {
      console.log('Using in-memory storage for sources');

      if (req.method === 'GET') {
        console.log('Fetching RSS sources from memory...');

        // Get user ID from request for user-specific sources
        const userId = getUserIdFromRequest(req);

        if (userId) {
          // For in-memory storage, we'll need to implement user preferences
          // This is a simplified implementation for development only
          const userPreferences = inMemoryUserPreferences.filter(p => p.userId === userId);

          const sources = inMemorySources.filter(source => source.isActive).map(source => {
            const userPref = userPreferences.find(p => p.sourceId === source.id);
            return {
              ...source,
              isActive: userPref ? userPref.isActive : true // Default to active if no preference
            };
          });

          console.log(`Successfully fetched ${sources.length} user-specific sources`);
          return res.json(sources);
        } else {
          // Fetch all active sources for unauthenticated users
          const sources = inMemorySources.filter(source => source.isActive);
          console.log(`Successfully fetched ${sources.length} sources`);
          return res.json(sources);
        }

      } else if (req.method === 'POST') {
        console.log('Creating new RSS source in memory...');
        const { name, url, icon, color, isActive = true } = req.body;

        if (!name || !url) {
          return res.status(400).json({ message: "Name and URL are required" });
        }

        const newSource = {
          id: String(inMemorySources.length + 1),
          name,
          url,
          icon: icon || null,
          color: color || null,
          isActive,
          lastFetched: new Date().toISOString()
        };

        inMemorySources.push(newSource);
        console.log('Successfully created RSS source:', newSource.id);
        return res.status(201).json(newSource);

      } else if (req.method === 'PATCH') {
        console.log('Updating RSS source in memory...');

        // Handle both path parameter and query parameter for source ID
        const { pathname } = new URL(req.url!, `https://${req.headers.host}`);
        let sourceId = pathname.split('/').pop();

        // If no source ID in path, check query parameters
        if (!sourceId || sourceId === 'sources') {
          sourceId = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
        }

        if (!sourceId) {
          return res.status(400).json({ message: "Source ID is required" });
        }

        const sourceIndex = inMemorySources.findIndex(source => source.id === sourceId);
        if (sourceIndex === -1) {
          return res.status(404).json({ message: "Source not found" });
        }

        const { isActive, name, url, icon, color } = req.body;

        // Update the source
        if (name !== undefined) inMemorySources[sourceIndex].name = name;
        if (url !== undefined) inMemorySources[sourceIndex].url = url;
        if (icon !== undefined) inMemorySources[sourceIndex].icon = icon;
        if (color !== undefined) inMemorySources[sourceIndex].color = color;
        if (isActive !== undefined) inMemorySources[sourceIndex].isActive = isActive;

        console.log('Successfully updated RSS source:', sourceId);
        return res.json(inMemorySources[sourceIndex]);

      } else if (req.method === 'DELETE') {
        console.log('Deleting RSS source from memory...');
        const { pathname } = new URL(req.url!, `https://${req.headers.host}`);
        const sourceId = pathname.split('/').pop();

        if (!sourceId) {
          return res.status(400).json({ message: "Source ID is required" });
        }

        const sourceIndex = inMemorySources.findIndex(source => source.id === sourceId);
        if (sourceIndex === -1) {
          return res.status(404).json({ message: "Source not found" });
        }

        inMemorySources.splice(sourceIndex, 1);
        console.log('Successfully deleted RSS source:', sourceId);
        return res.status(204).send('');

      } else {
        return res.status(405).json({ message: 'Method not allowed' });
      }
    }

    // Use singleton DB connection
    const db = await getDb();

    if (req.method === 'GET') {
      console.log('Fetching RSS sources...');

      // Check if 'all' parameter is set to fetch all sources
      const fetchAll = req.query.all === 'true';

      // Get user ID from request for user-specific sources
      const userId = getUserIdFromRequest(req);

      if (fetchAll || !userId) {
        // Fetch all active sources (for unauthenticated users or when explicitly requested)
        const result = await db.execute(sql`
          SELECT id, name, url, icon, color, is_active, last_fetched
          FROM rss_sources 
          WHERE is_active = true
          ORDER BY name ASC
        `);

        const sources = result.rows.map((row: any) => ({
          id: row.id,
          name: row.name,
          url: row.url,
          icon: row.icon,
          color: row.color,
          isActive: row.is_active,
          lastFetched: row.last_fetched
        }));

        console.log(`Successfully fetched ${sources.length} sources (all sources mode)`);
        res.json(sources);
      } else if (userId) {
        // First, check if user has any source preferences
        const prefsCheck = await db.execute(sql`
          SELECT COUNT(*) as count 
          FROM user_source_preferences 
          WHERE user_id = ${userId}
        `);

        const hasPreferences = (prefsCheck.rows[0] as any).count > 0;

        if (hasPreferences) {
          // User has preferences - show only their selected sources (where preference exists and is active)
          const result = await db.execute(sql`
            SELECT s.id, s.name, s.url, s.icon, s.color, s.is_active, s.last_fetched,
                   p.is_active as user_active
            FROM rss_sources s
            INNER JOIN user_source_preferences p ON s.id = p.source_id AND p.user_id = ${userId}
            WHERE s.is_active = true AND p.is_active = true
            ORDER BY s.name ASC
          `);

          const sources = result.rows.map((row: any) => ({
            id: row.id,
            name: row.name,
            url: row.url,
            icon: row.icon,
            color: row.color,
            isActive: true, // All returned sources are active
            lastFetched: row.last_fetched
          }));

          console.log(`Successfully fetched ${sources.length} user-selected sources`);
          res.json(sources);
        } else {
          // User has no preferences yet - show all active sources
          const result = await db.execute(sql`
            SELECT s.id, s.name, s.url, s.icon, s.color, s.is_active, s.last_fetched
            FROM rss_sources s
            WHERE s.is_active = true
            ORDER BY s.name ASC
          `);

          const sources = result.rows.map((row: any) => ({
            id: row.id,
            name: row.name,
            url: row.url,
            icon: row.icon,
            color: row.color,
            isActive: true,
            lastFetched: row.last_fetched
          }));

          console.log(`Successfully fetched ${sources.length} sources (no user preferences)`);
          res.json(sources);
        }
      }

    } else if (req.method === 'POST') {
      console.log('Creating new RSS source...');
      const { name, url, icon, color, isActive = true } = req.body;

      if (!name || !url) {
        return res.status(400).json({ message: "Name and URL are required" });
      }

      const result = await db.execute(sql`
        INSERT INTO rss_sources (name, url, icon, color, is_active) 
        VALUES (${name}, ${url}, ${icon || null}, ${color || null}, ${isActive})
        RETURNING id, name, url, icon, color, is_active, last_fetched
      `);

      const source = result.rows[0];
      console.log('Successfully created RSS source:', source.id);
      res.status(201).json({
        id: source.id,
        name: source.name,
        url: source.url,
        icon: source.icon,
        color: source.color,
        isActive: source.is_active,
        lastFetched: source.last_fetched
      });

    } else if (req.method === 'PATCH') {
      console.log('Updating RSS source...');

      // Handle both path parameter and query parameter for source ID
      // This fixes the Vercel routing issue where path parameters aren't always available
      const { pathname } = new URL(req.url!, `https://${req.headers.host}`);
      let sourceId = pathname.split('/').pop();

      // If no source ID in path, check query parameters
      if (!sourceId || sourceId === 'sources') {
        sourceId = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
      }

      if (!sourceId) {
        return res.status(400).json({ message: "Source ID is required" });
      }

      const { isActive, name, url, icon, color } = req.body;

      // For now, just handle isActive field (most common use case)
      if (isActive !== undefined) {
        const result = await db.execute(sql`
          UPDATE rss_sources 
          SET is_active = ${isActive}
          WHERE id = ${sourceId}
          RETURNING id, name, url, icon, color, is_active, last_fetched
        `);

        if (result.rows.length === 0) {
          return res.status(404).json({ message: "Source not found" });
        }

        const source = result.rows[0];
        console.log('Successfully updated RSS source:', sourceId);
        res.json({
          id: source.id,
          name: source.name,
          url: source.url,
          icon: source.icon,
          color: source.color,
          isActive: source.is_active,
          lastFetched: source.last_fetched
        });
      } else {
        return res.status(400).json({ message: "No valid fields to update" });
      }

    } else if (req.method === 'DELETE') {
      console.log('Deleting RSS source...');
      const { pathname } = new URL(req.url!, `https://${req.headers.host}`);
      const sourceId = pathname.split('/').pop();

      if (!sourceId) {
        return res.status(400).json({ message: "Source ID is required" });
      }

      const result = await db.execute(sql`
        DELETE FROM rss_sources WHERE id = ${sourceId}
        RETURNING id
      `);

      if (result.rows.length === 0) {
        return res.status(404).json({ message: "Source not found" });
      }

      console.log('Successfully deleted RSS source:', sourceId);
      res.status(204).send('');

    } else {
      res.status(405).json({ message: 'Method not allowed' });
    }

  } catch (error) {
    console.error('Fatal error in sources API:', error);

    // Check if this is a duplicate URL error (PostgreSQL error code 23505)
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
      return res.status(409).json({
        message: "This source already exists",
        error: "A source with this URL has already been added to your feed"
      });
    }

    res.status(500).json({
      message: "Internal server error",
      error: error instanceof Error ? error.message : 'Unknown error',
      hasDbUrl: !!process.env.DATABASE_URL,
      stack: error instanceof Error ? error.stack?.split('\n').slice(0, 5) : undefined
    });
  }
}

// In-memory storage for local development
let inMemoryArticles: any[] = [
  {
    id: '1',
    title: 'New Zero-Day Exploit Targets Popular Web Browsers',
    summary: 'Security researchers have discovered a critical zero-day vulnerability affecting major web browsers that could allow remote code execution.',
    url: 'https://example.com/article1',
    source: 'Bleeping Computer',
    threatLevel: 'HIGH',
    tags: ['browser', 'zero-day', 'exploit'],
    readTime: 5,
    publishedAt: new Date(Date.now() - 3600000).toISOString(), // 1 hour ago
    createdAt: new Date(Date.now() - 3600000).toISOString()
  },
  {
    id: '2',
    title: 'Ransomware Group Claims Responsibility for Healthcare Data Breach',
    summary: 'A notorious ransomware gang has announced they breached a major healthcare provider and are demanding payment.',
    url: 'https://example.com/article2',
    source: 'The Hacker News',
    threatLevel: 'CRITICAL',
    tags: ['ransomware', 'healthcare', 'breach'],
    readTime: 8,
    publishedAt: new Date(Date.now() - 7200000).toISOString(), // 2 hours ago
    createdAt: new Date(Date.now() - 7200000).toISOString()
  },
  {
    id: '3',
    title: 'New Phishing Campaign Targets Financial Institutions',
    summary: 'Cybercriminals are using sophisticated techniques to bypass email security filters and target banking customers.',
    url: 'https://example.com/article3',
    source: 'Dark Reading',
    threatLevel: 'MEDIUM',
    tags: ['phishing', 'finance', 'email'],
    readTime: 4,
    publishedAt: new Date(Date.now() - 10800000).toISOString(), // 3 hours ago
    createdAt: new Date(Date.now() - 10800000).toISOString()
  }
];

async function handleArticlesEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  try {
    console.log(`${req.method} /api/articles - Starting request`);

    // Use in-memory storage when no DATABASE_URL is provided
    if (!process.env.DATABASE_URL) {
      console.log('Using in-memory storage for articles');

      if (req.method === 'GET') {
        console.log('Fetching articles from memory...');
        const { source, limit = '10', offset = '0', search, sortBy = 'newest' } = req.query;

        // Filter by source if provided
        let filteredArticles = [...inMemoryArticles];
        if (source && source !== 'all') {
          filteredArticles = filteredArticles.filter(article => article.source === source);
        }

        // Filter by search term if provided
        if (search) {
          const searchTerm = (search as string).toLowerCase();
          filteredArticles = filteredArticles.filter(article =>
            article.title.toLowerCase().includes(searchTerm) ||
            article.summary.toLowerCase().includes(searchTerm)
          );
        }

        // Sort articles
        if (sortBy === 'newest') {
          filteredArticles.sort((a, b) =>
            new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()
          );
        } else if (sortBy === 'oldest') {
          filteredArticles.sort((a, b) =>
            new Date(a.publishedAt).getTime() - new Date(b.publishedAt).getTime()
          );
        }

        // Apply pagination
        const limitNum = parseListLimit(limit, 10);
        const offsetNum = parseListOffset(offset);
        const paginatedArticles = filteredArticles.slice(offsetNum, offsetNum + limitNum);

        console.log(`Successfully fetched ${paginatedArticles.length} articles`);
        return res.json(paginatedArticles);

      } else if (req.method === 'POST') {
        console.log('Creating new article in memory...');
        const { title, summary, url, source, threatLevel = 'LOW', tags = [], readTime = 1 } = req.body;

        if (!title || !url || !source) {
          return res.status(400).json({ message: "Title, URL, and source are required" });
        }

        const newArticle = {
          id: String(inMemoryArticles.length + 1),
          title,
          summary,
          url,
          source,
          threatLevel,
          tags,
          readTime,
          publishedAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
          isBookmarked: false
        };

        inMemoryArticles.push(newArticle);
        console.log('Successfully created article:', newArticle.id);
        return res.status(201).json(newArticle);

      } else {
        return res.status(405).json({ message: 'Method not allowed' });
      }
    }

    // Use singleton DB connection
    const db = await getDb();

    if (req.method === 'GET') {
      console.log('Fetching articles...');
      const { id, source, source_ids, limit = '10', offset = '0', search, sortBy = 'newest', threatLevels, industry } = req.query;

      // Handle single article fetch by ID
      if (id) {
        console.log(`Fetching single article with ID: ${id}`);
        const articleResult = await db.execute(sql`
          SELECT * FROM articles WHERE id = ${id}
        `);

        if (articleResult.rows.length === 0) {
          return res.status(404).json({ message: 'Article not found' });
        }

        // Map snake_case to camelCase for consistency
        const row = articleResult.rows[0] as any;
        const article = {
          id: row.id,
          title: row.title,
          summary: row.summary,
          url: row.url,
          source: row.source,
          sourceIcon: row.source_icon,
          publishedAt: row.published_at,
          threatLevel: row.threat_level,
          tags: row.tags,
          readTime: row.read_time,
          createdAt: row.created_at,
          cveIds: await getArticleCveIds(db, row.id).catch(() => [] as string[])
        };

        return res.json(article);
      }

      // Check if user is authenticated and get their source preferences
      const userId = getUserIdFromRequest(req);
      let userActiveSourceNames: string[] = [];
      let userHasAnyPreferences = false;

      if (userId) {
        console.log('User authenticated, fetching their active sources...');

        // First, check if user has ANY preferences at all
        const allPrefsResult = await db.execute(sql`
          SELECT COUNT(*) as count FROM user_source_preferences 
          WHERE user_id = ${userId}
        `);
        userHasAnyPreferences = (allPrefsResult.rows[0] as any).count > 0;
        console.log('User has preferences:', userHasAnyPreferences);

        if (userHasAnyPreferences) {
          // User has explicit preferences - get ONLY sources they have enabled
          const userPrefsResult = await db.execute(sql`
            SELECT rs.name 
            FROM rss_sources rs
            INNER JOIN user_source_preferences usp ON rs.id = usp.source_id
            WHERE rs.is_active = true
              AND usp.user_id = ${userId}
              AND usp.is_active = true
          `);
          userActiveSourceNames = userPrefsResult.rows.map((row: any) => row.name);
        } else {
          // User has no preferences yet - show all active sources
          const allSourcesResult = await db.execute(sql`
            SELECT name FROM rss_sources WHERE is_active = true
          `);
          userActiveSourceNames = allSourcesResult.rows.map((row: any) => row.name);
        }

        console.log('User active source names:', userActiveSourceNames);
      }

      // Build base query with LEFT JOIN to get source URL from rss_sources
      let baseQuery = sql`
        SELECT 
          a.id, a.title, a.summary, a.url, a.source, a.threat_level, a.tags, 
          a.read_time, a.published_at, a.created_at,
          rs.url as source_url
        FROM articles a
        LEFT JOIN rss_sources rs ON a.source = rs.name
      `;

      // Add WHERE conditions
      const conditions: any[] = [];

      if (source && source !== 'all') {
        // Specific source selected
        conditions.push(sql`source = ${source}`);
      } else if (source_ids) {
        // Filter by specific source IDs provided in query
        // IDs are UUID strings, so we just split and trim
        const ids = (source_ids as string).split(',').map(id => id.trim()).filter(id => id.length > 0);

        if (ids.length > 0) {
          // Get names for these IDs
          const namesResult = await db.execute(sql`
            SELECT name FROM rss_sources WHERE id IN (${sql.join(ids, sql`, `)})
          `);
          const names = namesResult.rows.map((row: any) => row.name);

          if (names.length > 0) {
            const inClause = names.map((name: string) => sql`${name}`).reduce((acc: any, curr: any, idx: number) =>
              idx === 0 ? curr : sql`${acc}, ${curr}`
            );
            conditions.push(sql`source IN (${inClause})`);
          } else {
            // IDs provided but no matching names found - return no results
            conditions.push(sql`1 = 0`);
          }
        }
      } else if (userId && userActiveSourceNames.length > 0) {
        // User is authenticated and has preferences - filter by active source names
        const inClause = userActiveSourceNames.map((name: string) => sql`${name}`).reduce((acc: any, curr: any, idx: number) =>
          idx === 0 ? curr : sql`${acc}, ${curr}`
        );
        conditions.push(sql`source IN (${inClause})`);
      } else if (userId && !userHasAnyPreferences) {
        // User is authenticated but has NO preferences (e.g. new user)
        // Show NO articles to encourage onboarding/following
        conditions.push(sql`1 = 0`);
      }

      // Filter by threat levels if provided
      if (threatLevels) {
        const levels = (threatLevels as string).split(',').map(level => level.trim()).filter(level => level.length > 0);
        if (levels.length > 0) {
          const inClause = levels.map((level: string) => sql`${level}`).reduce((acc: any, curr: any, idx: number) =>
            idx === 0 ? curr : sql`${acc}, ${curr}`
          );
          conditions.push(sql`threat_level IN (${inClause})`);
        }
      }

      // Filter by industry if provided
      if (industry) {
        // targeted_industries is a JSONB array of strings
        // We want to find articles where this array contains the requested industry
        // We use the JSONB containment operator @>
        // Note: The industry needs to be a JSON string inside a JSON array string for the operator to work correctly with some drivers,
        // but typically with drizzle/postgres we might need a specific SQL construction.
        // Let's try matching a JSON array containing the string.
        conditions.push(sql`targeted_industries @> ${JSON.stringify([industry])}`);
      }
      // If no source filter and user has no preferences, show all articles

      if (search) {
        const searchTerm = `%${search}%`;
        conditions.push(sql`(title ILIKE ${searchTerm} OR summary ILIKE ${searchTerm})`);
      }

      // Combine conditions
      let query = baseQuery;
      if (conditions.length > 0) {
        query = sql`${baseQuery} WHERE ${sql.join(conditions, sql` AND `)}`;
      }

      // Add sorting
      if (sortBy === 'newest') {
        query = sql`${query} ORDER BY published_at DESC`;
      } else if (sortBy === 'oldest') {
        query = sql`${query} ORDER BY published_at ASC`;
      } else {
        query = sql`${query} ORDER BY created_at DESC`;
      }

      // Add pagination
      const limitNum = parseListLimit(limit, 10);
      const offsetNum = parseListOffset(offset);
      query = sql`${query} LIMIT ${limitNum} OFFSET ${offsetNum}`;

      const result = await db.execute(query);

      const articles = result.rows.map((row: any) => ({
        id: row.id,
        title: row.title,
        summary: row.summary,
        url: row.url,
        source: row.source,
        sourceUrl: row.source_url || null,
        threatLevel: row.threat_level,
        tags: row.tags || [],
        readTime: row.read_time,
        publishedAt: row.published_at,
        createdAt: row.created_at,
        isBookmarked: false // Simplified for now
      }));

      console.log(`Successfully fetched ${articles.length} articles`);
      res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
      res.json(articles);

    } else if (req.method === 'POST') {
      console.log('Creating new article...');
      const { title, summary, url, source, threatLevel = 'LOW', tags = [], readTime = 1 } = req.body;

      if (!title || !url || !source) {
        return res.status(400).json({ message: "Title, URL, and source are required" });
      }

      const publishedAt = new Date();

      const result = await db.execute(sql`
        INSERT INTO articles (title, summary, url, source, threat_level, tags, read_time, published_at)
        VALUES (${title}, ${summary}, ${url}, ${source}, ${threatLevel}, ${tags}, ${readTime}, ${publishedAt})
        RETURNING id, title, summary, url, source, threat_level, tags, read_time, published_at, created_at
      `);

      const article = result.rows[0];
      console.log('Successfully created article:', article.id);
      try {
        await linkArticleCves(db, { id: article.id as string, url, title, source, publishedAt }, extractCveMentions({ title, summary }));
      } catch (linkError) {
        console.error('CVE linking failed for new article:', linkError);
      }
      res.status(201).json({
        id: article.id,
        title: article.title,
        summary: article.summary,
        url: article.url,
        source: article.source,
        threatLevel: article.threat_level,
        tags: article.tags || [],
        readTime: article.read_time,
        publishedAt: article.published_at,
        createdAt: article.created_at,
        isBookmarked: false
      });

    } else {
      res.status(405).json({ message: 'Method not allowed' });
    }

  } catch (error) {
    console.error('Fatal error in articles API:', error);
    res.status(500).json({
      message: "Internal server error",
      error: error instanceof Error ? error.message : 'Unknown error',
      hasDbUrl: !!process.env.DATABASE_URL,
      stack: error instanceof Error ? error.stack?.split('\n').slice(0, 5) : undefined
    });
  }
}

// In-memory storage for local development
let inMemoryBookmarks: any[] = [];

// Simplified bookmark storage implementation for Vercel
class SimpleBookmarkStorage {
  async getBookmarks(userId: number): Promise<any[]> {
    if (!process.env.DATABASE_URL) {
      // Return in-memory bookmarks filtered by userId
      return inMemoryBookmarks.filter(b => b.userId === userId);
    }

    // For Vercel, we'll need to import modules dynamically
    try {
      const { drizzle } = await import('drizzle-orm/neon-serverless');
      const { Pool } = await import('@neondatabase/serverless');
      const { sql } = await import('drizzle-orm');

      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      const db = drizzle(pool);

      // Query bookmarks table
      const result = await db.execute(sql`
        SELECT id, article_id, user_id, created_at 
        FROM bookmarks 
        WHERE user_id = ${userId}
        ORDER BY created_at DESC
      `);

      return result.rows.map((row: any) => ({
        id: row.id,
        articleId: row.article_id,
        userId: row.user_id,
        createdAt: row.created_at
      }));
    } catch (error) {
      console.error('Error fetching bookmarks:', error);
      return [];
    }
  }

  async getBookmarksWithArticles(userId: number): Promise<any[]> {
    if (!process.env.DATABASE_URL) {
      // For in-memory storage, we don't have articles, so return bookmarks only
      return inMemoryBookmarks.filter(b => b.userId === userId);
    }

    // For Vercel, we'll need to import modules dynamically
    try {
      const { drizzle } = await import('drizzle-orm/neon-serverless');
      const { Pool } = await import('@neondatabase/serverless');
      const { sql } = await import('drizzle-orm');

      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      const db = drizzle(pool);

      // Query bookmarks with articles
      const result = await db.execute(sql`
        SELECT 
          b.id as bookmark_id,
          b.article_id,
          b.user_id,
          b.created_at as bookmark_created_at,
          a.id as article_id,
          a.title,
          a.summary,
          a.url,
          a.source,
          a.threat_level,
          a.tags,
          a.read_time,
          a.published_at,
          a.created_at as article_created_at,
          rs.url as source_url
        FROM bookmarks b
        INNER JOIN articles a ON b.article_id = a.id
        LEFT JOIN rss_sources rs ON a.source = rs.name
        WHERE b.user_id = ${userId}
        ORDER BY b.created_at DESC
      `);

      return result.rows.map((row: any) => ({
        bookmark: {
          id: row.bookmark_id,
          articleId: row.article_id,
          userId: row.user_id,
          createdAt: row.bookmark_created_at
        },
        article: {
          id: row.article_id,
          title: row.title,
          summary: row.summary,
          url: row.url,
          source: row.source,
          sourceUrl: row.source_url || null,
          threatLevel: row.threat_level,
          tags: row.tags || [],
          readTime: row.read_time,
          publishedAt: row.published_at,
          createdAt: row.article_created_at
        }
      }));
    } catch (error) {
      console.error('Error fetching bookmarks with articles:', error);
      return [];
    }
  }

  async createBookmark(data: { articleId: string; userId: number }): Promise<any> {
    if (!process.env.DATABASE_URL) {
      // Check if bookmark already exists
      const existingBookmarkIndex = inMemoryBookmarks.findIndex(
        bookmark => bookmark.articleId === data.articleId && bookmark.userId === data.userId
      );

      // If bookmark already exists, return it instead of creating a duplicate
      if (existingBookmarkIndex !== -1) {
        return inMemoryBookmarks[existingBookmarkIndex];
      }

      // Create new bookmark
      const newBookmark = {
        ...data,
        id: String(inMemoryBookmarks.length + 1),
        createdAt: new Date().toISOString()
      };
      inMemoryBookmarks.push(newBookmark);
      return newBookmark;
    }

    // For Vercel, we'll need to import modules dynamically
    try {
      const { drizzle } = await import('drizzle-orm/neon-serverless');
      const { Pool } = await import('@neondatabase/serverless');
      const { sql } = await import('drizzle-orm');

      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      const db = drizzle(pool);

      // Check if bookmark already exists
      const existingResult = await db.execute(sql`
        SELECT id FROM bookmarks 
        WHERE article_id = ${data.articleId} AND user_id = ${data.userId}
        LIMIT 1
      `);

      // If bookmark already exists, return it
      if (existingResult.rows.length > 0) {
        const existingRow = existingResult.rows[0];
        return {
          id: existingRow.id,
          articleId: data.articleId,
          userId: data.userId,
          createdAt: existingRow.created_at
        };
      }

      // Insert bookmark
      const result = await db.execute(sql`
        INSERT INTO bookmarks (article_id, user_id)
        VALUES (${data.articleId}, ${data.userId})
        RETURNING id, article_id, user_id, created_at
      `);

      const row = result.rows[0];
      return {
        id: row.id,
        articleId: row.article_id,
        userId: row.user_id,
        createdAt: row.created_at
      };
    } catch (error) {
      console.error('Error creating bookmark:', error);
      throw error;
    }
  }

  async deleteBookmark(articleId: string, userId: number): Promise<boolean> {
    if (!process.env.DATABASE_URL) {
      // Delete from in-memory storage
      const bookmarkIndex = inMemoryBookmarks.findIndex(
        bookmark => bookmark.articleId === articleId && bookmark.userId === userId
      );

      if (bookmarkIndex !== -1) {
        inMemoryBookmarks.splice(bookmarkIndex, 1);
        return true;
      }
      return false;
    }

    // For Vercel, we'll need to import modules dynamically
    try {
      const { drizzle } = await import('drizzle-orm/neon-serverless');
      const { Pool } = await import('@neondatabase/serverless');
      const { sql } = await import('drizzle-orm');

      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      const db = drizzle(pool);

      // Delete bookmark
      const result = await db.execute(sql`
        DELETE FROM bookmarks 
        WHERE article_id = ${articleId} AND user_id = ${userId}
      `);

      return (result.rowCount || 0) > 0;
    } catch (error) {
      console.error('Error deleting bookmark:', error);
      return false;
    }
  }
}

async function handleBookmarksEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  console.log(`Bookmark API ${req.method} ${req.url}`);

  // Get user ID from request (for authenticated endpoints)
  const userId = getUserIdFromRequest(req);

  // Create storage instance
  const storage = new SimpleBookmarkStorage();

  // Use in-memory storage when no DATABASE_URL is provided
  if (!process.env.DATABASE_URL) {
    console.log('Using in-memory storage for bookmarks');

    if (req.method === 'GET') {
      try {
        // For in-memory storage, we'll need to modify the structure to support user-specific bookmarks
        // This is a simplified implementation for development only
        const userBookmarks = userId ? inMemoryBookmarks.filter(b => b.userId === userId) : inMemoryBookmarks;

        const { export: isExport } = req.query;

        if (isExport === 'true') {
          // Export bookmarks with full article details
          const exportData = {
            exportedAt: new Date().toISOString(),
            totalBookmarks: userBookmarks.length,
            bookmarks: userBookmarks.map(bookmark => ({
              title: bookmark.title,
              summary: bookmark.summary,
              url: bookmark.url,
              source: bookmark.source,
              publishedAt: bookmark.publishedAt,
              threatLevel: bookmark.threatLevel,
              tags: bookmark.tags,
              bookmarkedAt: bookmark.createdAt
            }))
          };

          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Content-Disposition', `attachment; filename="cyberfeed-bookmarks-${new Date().toISOString().split('T')[0]}.json"`);
          return res.json(exportData);
        } else {
          // Regular bookmarks fetch
          return res.json(userBookmarks);
        }
      } catch (error) {
        return res.status(500).json({ message: "Failed to fetch bookmarks" });
      }
    } else if (req.method === 'POST') {
      // Require authentication for creating bookmarks
      if (!userId) {
        return res.status(401).json({ message: "Authentication required" });
      }

      try {
        // For validation, we only need to check the articleId since userId comes from auth
        const { articleId } = req.body;
        if (!articleId) {
          return res.status(400).json({ message: "Article ID is required" });
        }

        const newBookmark = await storage.createBookmark({ articleId, userId });
        return res.status(201).json(newBookmark);
      } catch (error) {
        return res.status(400).json({ message: "Invalid bookmark data" });
      }
    } else if (req.method === 'DELETE') {
      // Require authentication for deleting bookmarks
      if (!userId) {
        return res.status(401).json({ message: "Authentication required" });
      }

      try {
        // Parse the article ID from query parameters or URL path
        let articleId: string | undefined;

        // First check query parameters
        if (req.query && req.query.articleId) {
          articleId = req.query.articleId as string;
        } else {
          // Fallback to URL path parsing
          const { pathname } = new URL(req.url!, `https://${req.headers.host}`);
          console.log('DELETE request pathname:', pathname);

          // Extract article ID from path like /api/bookmarks/article-id
          const pathParts = pathname.split('/');
          const lastPart = pathParts[pathParts.length - 1];

          // Validate that we have an article ID
          if (lastPart && lastPart !== 'bookmarks') {
            articleId = lastPart;
          }
        }

        // Validate that we have an article ID
        if (!articleId) {
          console.log('Article ID is required');
          return res.status(400).json({ message: "Article ID is required" });
        }

        console.log('Deleting bookmark for article:', articleId, 'user:', userId);

        const deleted = await storage.deleteBookmark(articleId, userId);

        if (deleted) {
          return res.json({ message: "Bookmark removed successfully" });
        } else {
          console.log('Bookmark not found for article:', articleId, 'user:', userId);
          return res.status(404).json({ message: "Bookmark not found" });
        }
      } catch (error) {
        console.error('Error removing bookmark:', error);
        return res.status(500).json({ message: "Failed to remove bookmark" });
      }
    } else {
      console.log(`Method ${req.method} not allowed for in-memory storage`);
      return res.status(405).json({ message: 'Method not allowed' });
    }
  }

  // Use database storage when DATABASE_URL is provided
  if (req.method === 'GET') {
    // For GET requests, we'll allow unauthenticated requests to maintain backward compatibility
    // but will only return bookmarks for the authenticated user if provided
    try {
      const { export: isExport } = req.query;

      if (isExport === 'true') {
        // Export bookmarks with full article details
        // Note: For simplicity in Vercel environment, we're not implementing full export with articles
        const bookmarks = userId ? await storage.getBookmarks(userId) : [];

        // Format for export
        const exportData = {
          exportedAt: new Date().toISOString(),
          totalBookmarks: bookmarks.length,
          bookmarks: bookmarks.map((bookmark: any) => ({
            // Simplified export format for Vercel environment
            articleId: bookmark.articleId,
            bookmarkedAt: bookmark.createdAt
          }))
        };

        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Disposition', `attachment; filename="cyberfeed-bookmarks-${new Date().toISOString().split('T')[0]}.json"`);
        res.json(exportData);
      } else if (req.query.withArticles === 'true') {
        // Fetch bookmarks with associated articles
        if (!userId) {
          return res.status(401).json({ message: "Authentication required" });
        }

        try {
          const bookmarksWithArticles = await storage.getBookmarksWithArticles(userId);
          res.json(bookmarksWithArticles);
        } catch (error) {
          console.error('Error fetching bookmarks with articles:', error);
          res.status(500).json({ message: "Failed to fetch bookmarks with articles" });
        }
      } else {
        // Regular bookmarks fetch
        const bookmarks = userId ? await storage.getBookmarks(userId) : [];
        res.json(bookmarks);
      }
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch bookmarks" });
    }
  } else if (req.method === 'POST') {
    // Require authentication for creating bookmarks
    if (!userId) {
      return res.status(401).json({ message: "Authentication required" });
    }

    try {
      // For validation, we only need to check the articleId since userId comes from auth
      const { articleId } = req.body;
      if (!articleId) {
        return res.status(400).json({ message: "Article ID is required" });
      }

      const bookmark = await storage.createBookmark({ articleId, userId });
      res.status(201).json(bookmark);
    } catch (error) {
      res.status(400).json({ message: "Invalid bookmark data" });
    }
  } else if (req.method === 'DELETE') {
    // Require authentication for deleting bookmarks
    if (!userId) {
      return res.status(401).json({ message: "Authentication required" });
    }

    try {
      // Parse the article ID from query parameters or URL path
      let articleId: string | undefined;

      // First check query parameters
      if (req.query && req.query.articleId) {
        articleId = req.query.articleId as string;
      } else {
        // Fallback to URL path parsing
        const { pathname } = new URL(req.url!, `https://${req.headers.host}`);
        console.log('DELETE request pathname:', pathname);

        // Extract article ID from path like /api/bookmarks/article-id
        const pathParts = pathname.split('/').filter(p => p.length > 0);
        const lastPart = pathParts[pathParts.length - 1];

        // Validate that we have an article ID
        if (lastPart && lastPart !== 'bookmarks') {
          articleId = lastPart;
        }
      }

      // Validate that we have an article ID
      if (!articleId) {
        console.log('Article ID is required');
        return res.status(400).json({ message: "Article ID is required" });
      }

      console.log('Deleting bookmark for article:', articleId, 'user:', userId);

      const deleted = await storage.deleteBookmark(articleId, userId);

      if (deleted) {
        res.json({ message: "Bookmark removed successfully" });
      } else {
        console.log('Bookmark not found for article:', articleId, 'user:', userId);
        res.status(404).json({ message: "Bookmark not found" });
      }
    } catch (error) {
      console.error('Error removing bookmark:', error);
      res.status(500).json({ message: "Failed to remove bookmark" });
    }
  } else {
    console.log(`Method ${req.method} not allowed for database storage`);
    return res.status(405).json({ message: `Method ${req.method} not allowed` });
  }
}

// Add a function to refresh tokens
function refreshToken(payload: any): string {
  // Remove old timestamp fields if they exist
  const { iat, exp, ...cleanPayload } = payload;

  // Generate new token with updated timestamps
  const newPayload = {
    ...cleanPayload,
    exp: Math.floor((Date.now() + 24 * 60 * 60 * 1000) / 1000) // 24 hours in seconds
  };

  return generateToken(newPayload);
}

/**
 * Get user statistics
 * @returns User statistics including total users, recent logins, etc.
 */
async function getUserStatistics(days: number | 'all' = 30) {
  // Import modules dynamically
  const { drizzle } = await import('drizzle-orm/neon-serverless');
  const { Pool } = await import('@neondatabase/serverless');
  const { sql, eq } = await import('drizzle-orm');
  const { users, userPreferences, userSourcePreferences } = await import('../shared/schema.js');

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL environment variable is required');
  }

  const pool = new Pool({ connectionString });
  const db = drizzle(pool);

  try {
    // Hotfix: Ensure login_count column exists to prevent schema crash in Serverless Functions
    try {
      await db.execute(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS login_count INTEGER DEFAULT 1`);
    } catch (error) {
      console.error('Migration error adding login_count column:', error);
    }

    const allUsers = await db.select().from(users);

    // Fetch user preferences for display names and email preferences
    const allPreferences = await db.select().from(userPreferences);
    const preferencesMap = new Map(allPreferences.map(p => [p.userId, p]));

    // Calculate statistics
    const totalUsers = allUsers.length;

    // Count users who logged in within the last 24 hours
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recentLogins = allUsers.filter(user =>
      new Date(user.lastLoginAt) > oneDayAgo
    ).length;

    // Count users created within the last 7 days
    const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const newUserCount = allUsers.filter(user =>
      new Date(user.createdAt) > oneWeekAgo
    ).length;

    // Count active users (logged in within the last 7 days)
    const activeUsersWeek = allUsers.filter(user =>
      new Date(user.lastLoginAt) > oneWeekAgo
    ).length;

    // Fetch active sources count per user
    const activeSources = await db.select().from(userSourcePreferences).where(eq(userSourcePreferences.isActive, true));
    const sourceCountMap = new Map<number, number>();
    for (const source of activeSources) {
      sourceCountMap.set(source.userId, (sourceCountMap.get(source.userId) || 0) + 1);
    }

    // Return all users, frontend will handle tab-specific filtering
    const allUsersList = [...allUsers]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map(user => {
        const prefs = preferencesMap.get(user.id);
        return {
          id: user.id,
          name: user.name,
          displayName: prefs?.displayName || null,
          email: user.email,
          avatar: user.avatar || null,
          googleId: user.googleId || null,
          emailVerified: user.emailVerified || false,
          createdAt: user.createdAt,
          lastLoginAt: user.lastLoginAt,
          role: user.role || null,
          topics: user.topics || [],
          emailWeeklyDigest: prefs?.emailWeeklyDigest || false,
          loginCount: user.loginCount || 1,
          sourceCount: sourceCountMap.get(user.id) || 0,
        };
      });

    // Calculate signup trend data
    const signupTrend = [];
    const trendDays = days === 'all' ? 365 : days;

    for (let i = trendDays - 1; i >= 0; i--) {
      const date = new Date(Date.now() - i * 24 * 60 * 60 * 1000);
      const startOfDay = new Date(date.setHours(0, 0, 0, 0));
      const endOfDay = new Date(date.setHours(23, 59, 59, 999));

      const count = allUsers.filter(user => {
        const createdDate = new Date(user.createdAt);
        return createdDate >= startOfDay && createdDate <= endOfDay;
      }).length;

      signupTrend.push({
        date: startOfDay.toISOString().split('T')[0],
        count: count
      });
    }

    return {
      totalUsers,
      recentLogins,
      newUserCount,
      activeUsersWeek,
      allUsers: allUsersList,
      signupTrend,
    };
  } catch (error) {
    console.error('Error in getUserStatistics:', error);
    // Return default values if there's an error (e.g., table doesn't exist)
    return {
      totalUsers: 0,
      recentLogins: 0,
      newUserCount: 0,
      activeUsersWeek: 0,
      allUsers: [],
      signupTrend: [],
    };
  }
}

/**
 * Get all users (for admin purposes)
 * @returns All users in the system
 */
async function getAllUsers(): Promise<UserLoginRecord[]> {
  // Import modules dynamically
  const { drizzle } = await import('drizzle-orm/neon-serverless');
  const { Pool } = await import('@neondatabase/serverless');
  const { sql } = await import('drizzle-orm');

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL environment variable is required');
  }

  const pool = new Pool({ connectionString });
  const db = drizzle(pool);

  try {
    const allUsers = await db.select().from(users);

    return allUsers.map(user => ({
      id: user.id,
      googleId: user.googleId,
      name: user.name,
      email: user.email,
      avatar: user.avatar || null,
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt,
      hasOnboarded: user.hasOnboarded || false,
    }));
  } catch (error) {
    console.error('Error in getAllUsers:', error);
    // Return empty array if there's an error (e.g., table doesn't exist)
    return [];
  }
}

async function handleUserManagementEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  try {
    // Check if DATABASE_URL is configured
    if (!process.env.DATABASE_URL) {
      return res.status(500).json({
        error: 'Database not configured',
        message: 'DATABASE_URL environment variable is not set'
      });
    }

    // Verify admin authorization for all requests
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Missing or invalid authorization header'
      });
    }

    const token = authHeader.substring(7); // Remove 'Bearer ' prefix
    const decoded = verifyToken(token);

    if (!decoded) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid or expired token'
      });
    }

    // Check if user is admin
    if (!decoded.isAdmin) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'Access denied. Admin access required.'
      });
    }

    // Refresh the token for continued sessions
    const newToken = refreshToken(decoded);

    // GET requests
    if (req.method === 'GET') {
      const { stats } = req.query;

      if (stats === 'true') {
        const daysQuery = req.query.days as string;
        const days = daysQuery === 'all' ? 'all' : (daysQuery ? parseInt(daysQuery) : 30);
        // Get user statistics
        const statsData = await getUserStatistics(days);
        res.status(200).json({ ...statsData, token: newToken });
      } else {
        // Get all users
        const users = await getAllUsers();
        res.status(200).json({ users, token: newToken });
      }
    }
    // POST requests
    else if (req.method === 'POST' && action === 'resend-verification') {
      const { userId } = req.body;

      if (!userId) {
        return res.status(400).json({ error: 'User ID is required' });
      }

      // Import storage and email service dynamically
      const { PostgresStorage } = await import('../server/postgres-storage.js');
      const { sendVerificationEmail } = await import('../server/email-service.js');
      const storage = new PostgresStorage();

      // Get user by ID
      const { drizzle } = await import('drizzle-orm/neon-serverless');
      const { Pool } = await import('@neondatabase/serverless');
      const { users } = await import('../shared/schema.js');
      const { eq } = await import('drizzle-orm');

      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      const db = drizzle(pool);

      const userResult = await db.select().from(users).where(eq(users.id, userId)).limit(1);
      const user = userResult[0];

      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }

      if (user.googleId) {
        return res.status(400).json({ error: 'Google users do not need email verification' });
      }

      if (user.emailVerified) {
        return res.status(400).json({ error: 'User email is already verified' });
      }

      // Generate new verification token
      const { generateSecureToken } = await import('../server/auth/password-utils.js');
      const verificationToken = generateSecureToken();
      const verificationTokenExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);

      // Update user with new token
      await db.update(users)
        .set({
          verificationToken,
          verificationTokenExpiry
        })
        .where(eq(users.id, userId));

      // Send verification email
      await sendVerificationEmail(user.email, user.name, verificationToken);

      res.status(200).json({
        message: 'Verification email sent successfully',
        token: newToken
      });
    }
    // DELETE requests
    else if (req.method === 'DELETE' && action === 'delete') {
      const { userId } = req.query;

      if (!userId) {
        return res.status(400).json({ error: 'User ID is required' });
      }

      const userIdNum = parseInt(userId as string);

      // Prevent admin from deleting themselves
      if (decoded.userId === userIdNum) {
        return res.status(400).json({ error: 'Cannot delete your own account' });
      }

      // Delete user (cascade will handle related records)
      const { drizzle } = await import('drizzle-orm/neon-serverless');
      const { Pool } = await import('@neondatabase/serverless');
      const { users } = await import('../shared/schema.js');
      const { eq } = await import('drizzle-orm');

      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      const db = drizzle(pool);

      await db.delete(users).where(eq(users.id, userIdNum));

      res.status(200).json({
        message: 'User deleted successfully',
        token: newToken
      });
    }
    else {
      res.status(405).json({ error: 'Method not allowed' });
    }
  } catch (error) {
    console.error('Error in user management endpoint:', error);
    res.status(500).json({
      error: 'Failed to process request',
      message: error instanceof Error ? error.message : 'Unknown error occurred'
    });
  }
}

// Simplified user source preferences storage implementation
class SimpleUserSourcePreferenceStorage {
  // In-memory storage for local development
  private inMemoryPreferences: any[] = [];

  async getUserSourcePreferences(userId: number): Promise<any[]> {
    if (!process.env.DATABASE_URL) {
      // Return in-memory preferences filtered by userId
      return this.inMemoryPreferences.filter(p => p.userId === userId);
    }

    // For Vercel, we'll need to import modules dynamically
    try {
      const { drizzle } = await import('drizzle-orm/neon-serverless');
      const { Pool } = await import('@neondatabase/serverless');
      const { sql } = await import('drizzle-orm');

      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      const db = drizzle(pool);

      // Query user_source_preferences table
      const result = await db.execute(sql`
        SELECT id, user_id, source_id, is_active, created_at, updated_at
        FROM user_source_preferences 
        WHERE user_id = ${userId}
        ORDER BY created_at DESC
      `);

      return result.rows.map((row: any) => ({
        id: row.id,
        userId: row.user_id,
        sourceId: row.source_id,
        isActive: row.is_active,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      }));
    } catch (error) {
      console.error('Error fetching user source preferences:', error);
      return [];
    }
  }

  async createUserSourcePreference(data: { userId: number; sourceId: string; isActive?: boolean }): Promise<any> {
    if (!process.env.DATABASE_URL) {
      // Create in-memory preference
      const newPreference = {
        ...data,
        id: String(this.inMemoryPreferences.length + 1),
        isActive: data.isActive !== undefined ? data.isActive : true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      this.inMemoryPreferences.push(newPreference);
      return newPreference;
    }

    // For Vercel, we'll need to import modules dynamically
    try {
      const { drizzle } = await import('drizzle-orm/neon-serverless');
      const { Pool } = await import('@neondatabase/serverless');
      const { sql } = await import('drizzle-orm');

      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      const db = drizzle(pool);

      // Check if preference already exists
      const existingResult = await db.execute(sql`
        SELECT id FROM user_source_preferences 
        WHERE user_id = ${data.userId} AND source_id = ${data.sourceId}
        LIMIT 1
      `);

      // If preference already exists, update it
      if (existingResult.rows.length > 0) {
        const existingRow = existingResult.rows[0];
        const result = await db.execute(sql`
          UPDATE user_source_preferences 
          SET is_active = ${data.isActive !== undefined ? data.isActive : true}, updated_at = NOW()
          WHERE id = ${existingRow.id}
          RETURNING id, user_id, source_id, is_active, created_at, updated_at
        `);

        const updatedRow = result.rows[0];
        return {
          id: updatedRow.id,
          userId: updatedRow.user_id,
          sourceId: updatedRow.source_id,
          isActive: updatedRow.is_active,
          createdAt: updatedRow.created_at,
          updatedAt: updatedRow.updated_at
        };
      }

      // Insert new preference
      const result = await db.execute(sql`
        INSERT INTO user_source_preferences (user_id, source_id, is_active)
        VALUES (${data.userId}, ${data.sourceId}, ${data.isActive !== undefined ? data.isActive : true})
        RETURNING id, user_id, source_id, is_active, created_at, updated_at
      `);

      const insertedRow = result.rows[0];
      return {
        id: insertedRow.id,
        userId: insertedRow.user_id,
        sourceId: insertedRow.source_id,
        isActive: insertedRow.is_active,
        createdAt: insertedRow.created_at,
        updatedAt: insertedRow.updated_at
      };
    } catch (error) {
      console.error('Error creating user source preference:', error);
      throw error;
    }
  }

  async deleteUserSourcePreference(userId: number, sourceId: string): Promise<boolean> {
    if (!process.env.DATABASE_URL) {
      // Delete from in-memory storage
      const index = this.inMemoryPreferences.findIndex(p => p.userId === userId && p.sourceId === sourceId);
      if (index !== -1) {
        this.inMemoryPreferences.splice(index, 1);
        return true;
      }
      return false;
    }

    // For Vercel, we'll need to import modules dynamically
    try {
      const { drizzle } = await import('drizzle-orm/neon-serverless');
      const { Pool } = await import('@neondatabase/serverless');
      const { sql } = await import('drizzle-orm');

      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      const db = drizzle(pool);

      const result = await db.execute(sql`
        DELETE FROM user_source_preferences 
        WHERE user_id = ${userId} AND source_id = ${sourceId}
      `);

      return (result.rowCount || 0) > 0;
    } catch (error) {
      console.error('Error deleting user source preference:', error);
      return false;
    }
  }
}

async function handleUserSourcePreferencesEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  // Get user ID from request (for authenticated endpoints)
  const userId = getUserIdFromRequest(req);

  // Require authentication for all endpoints
  if (!userId) {
    return res.status(401).json({ message: "Authentication required" });
  }

  // Create storage instance
  const storage = new SimpleUserSourcePreferenceStorage();

  if (req.method === 'GET') {
    try {
      const preferences = await storage.getUserSourcePreferences(userId);
      res.json(preferences);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch user source preferences" });
    }
  } else if (req.method === 'POST') {
    try {
      const { sourceId, isActive } = req.body;
      if (!sourceId) {
        return res.status(400).json({ message: "Source ID is required" });
      }

      const preference = await storage.createUserSourcePreference({ userId, sourceId, isActive });
      res.status(201).json(preference);
    } catch (error) {
      res.status(400).json({ message: "Invalid preference data" });
    }
  } else if (req.method === 'DELETE') {
    try {
      // Parse the source ID from query parameters
      let sourceId: string | undefined;

      // First check query parameters
      if (req.query && req.query.sourceId) {
        sourceId = req.query.sourceId as string;
      }

      if (!sourceId) {
        return res.status(400).json({ message: "Source ID is required" });
      }

      const result = await storage.deleteUserSourcePreference(userId, sourceId);
      if (result) {
        res.status(204).send('');
      } else {
        res.status(404).json({ message: "Preference not found" });
      }
    } catch (error) {
      res.status(500).json({ message: "Failed to delete user source preference" });
    }
  } else {
    res.status(405).json({ message: 'Method not allowed' });
  }
}

async function handleUserPreferencesEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  // Get user ID from request (for authenticated endpoints)
  const userId = getUserIdFromRequest(req);

  // Require authentication for all endpoints
  if (!userId) {
    return res.status(401).json({ message: "Authentication required" });
  }

  // Get database connection
  try {
    if (!process.env.DATABASE_URL) {
      return res.status(500).json({ error: 'DATABASE_URL environment variable is required' });
    }

    const { drizzle } = await import('drizzle-orm/neon-serverless');
    const { Pool } = await import('@neondatabase/serverless');

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool);

    if (req.method === 'GET') {
      // Get user preferences
      const result = await db.select().from(userPreferences).where(eq(userPreferences.userId, userId)).limit(1);

      if (result.length === 0) {
        // Return default preferences if none exist
        return res.json({
          userId,
          displayName: null,
          watchlistKeywords: null,
          autoExtractIOCs: true,
          autoEnrichIOCs: false,
          hiddenIOCTypes: [],
          emailWeeklyDigest: false,
          emailWatchlistAlerts: false,
        });
      }

      res.json(result[0]);
    } else if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      // Update or create user preferences
      const { displayName, watchlistKeywords, autoExtractIOCs, autoEnrichIOCs, hiddenIOCTypes, emailWeeklyDigest, emailWatchlistAlerts } = req.body;

      // Validate displayName if provided
      if (displayName !== undefined && displayName !== null && displayName !== '') {
        if (typeof displayName !== 'string') {
          return res.status(400).json({ message: "Display name must be a string" });
        }
        if (displayName.length > 50) {
          return res.status(400).json({ message: "Display name must be 50 characters or less" });
        }
        if (!/^[a-zA-Z0-9\s]+$/.test(displayName)) {
          return res.status(400).json({ message: "Display name must contain only letters, numbers, and spaces" });
        }
      }

      // Check if preferences exist
      const existing = await db.select().from(userPreferences).where(eq(userPreferences.userId, userId)).limit(1);

      // The Watchlist Alerts switch has an email channel behind it (WHA-82). Set that up first, so
      // the switch is never saved as on when nothing could be sent.
      if (typeof emailWatchlistAlerts === 'boolean' && await alertsAvailable(getSharedDb() as any, userId)) {
        try {
          await syncAccountEmail(getSharedDb() as any, userId, emailWatchlistAlerts, process.env.PUBLIC_SITE_URL ?? 'https://www.whatcyber.com');
        } catch (error) {
          console.error('Could not set up email alerts:', error);
          return res.status(503).json({ message: error instanceof ChannelLimitError ? error.message : 'Email alerts could not be set up. Nothing was saved; please try again later.' });
        }
      }

      if (existing.length === 0) {
        // Create new preferences
        const result = await db.insert(userPreferences).values({
          userId,
          displayName: displayName || null,
          watchlistKeywords: watchlistKeywords || null,
          autoExtractIOCs: autoExtractIOCs ?? true,
          autoEnrichIOCs: autoEnrichIOCs ?? false,
          hiddenIOCTypes: hiddenIOCTypes || [],
          emailWeeklyDigest: emailWeeklyDigest ?? false,
          emailWatchlistAlerts: emailWatchlistAlerts ?? false,
        }).returning();

        return res.status(201).json(result[0]);
      } else {
        // Update existing preferences
        const updateData: any = { updatedAt: new Date() };

        if (displayName !== undefined) updateData.displayName = displayName || null;
        if (watchlistKeywords !== undefined) updateData.watchlistKeywords = watchlistKeywords || null;
        if (autoExtractIOCs !== undefined) updateData.autoExtractIOCs = autoExtractIOCs;
        if (autoEnrichIOCs !== undefined) updateData.autoEnrichIOCs = autoEnrichIOCs;
        if (hiddenIOCTypes !== undefined) updateData.hiddenIOCTypes = hiddenIOCTypes;
        if (emailWeeklyDigest !== undefined) updateData.emailWeeklyDigest = emailWeeklyDigest;
        if (emailWatchlistAlerts !== undefined) updateData.emailWatchlistAlerts = emailWatchlistAlerts;

        const result = await db.update(userPreferences)
          .set(updateData)
          .where(eq(userPreferences.userId, userId))
          .returning();

        return res.json(result[0]);
      }
    } else {
      res.status(405).json({ message: 'Method not allowed' });
    }
  } catch (error) {
    console.error('User preferences API error:', error);
    res.status(500).json({
      message: "Failed to process user preferences request",
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}

async function handleVulnerabilitiesEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    console.log('Fetching vulnerabilities from database...');

    if (!process.env.DATABASE_URL) {
      console.error('DATABASE_URL environment variable is missing');
      return res.status(500).json({
        error: 'DATABASE_URL environment variable is required',
        debug: 'Check Vercel environment variables configuration'
      });
    }

    console.log('DATABASE_URL is configured');

    const { sql, desc } = await import('drizzle-orm');
    // The shared connection. This route used to open a new pool, check the table exists and
    // count every row before running its own query: five round trips in a row per page.
    const db = await getDb();

    // Parse query parameters
    const {
      limit = '50',
      severity,
      page = '1',
      sort = 'newest',
      vendor
    } = req.query;

    console.log('Query parameters:', { limit, severity, page, sort, vendor });

    const limitNum = Math.min(parseInt(limit as string, 10) || 50, 100);
    const pageNum = Math.max(parseInt(page as string, 10) || 1, 1);
    const offset = (pageNum - 1) * limitNum;

    // Determine sort order
    let orderByClause;
    switch (sort) {
      case 'relevant':
        // For "Most Relevant", we might want to sort by CVSS score (highest first) 
        // and then by last modified date
        // The scores are stored as text; compare them as numbers so 10 ranks above 9.9 (migration 015).
        orderByClause = 'ORDER BY COALESCE(cvss_v3_score::numeric, cvss_v2_score::numeric) DESC NULLS LAST, last_modified_date DESC, published_date DESC';
        break;
      case 'newest':
      default:
        // Newest first by publication date (not modification date)
        orderByClause = 'ORDER BY published_date DESC, last_modified_date DESC';
        break;
    }

    // Build query based on whether severity filter is applied
    let query;
    if (severity && typeof severity === 'string') {
      const severityUpper = severity.toUpperCase();
      if (['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(severityUpper)) {
        query = sql`
          SELECT 
            id,
            published_date,
            last_modified_date,
            vuln_status,
            cvss_v3_score,
            cvss_v3_severity,
            cvss_v2_score,
            cvss_v2_severity,
            weaknesses,
            vendors,
            created_at,
            has_r2_backing,
            epss_score,
            epss_percentile,
            left(search_vector, ${SEARCH_VECTOR_HEAD}) AS sv_head
          FROM vulnerabilities
          WHERE (cvss_v3_severity = ${severityUpper} OR cvss_v2_severity = ${severityUpper})
          ${vendor ? sql`AND vendors @> ${JSON.stringify([vendor])}` : sql``}
          ${sql.raw(orderByClause)}
          LIMIT ${limitNum}
          OFFSET ${offset}
        `;
      } else {
        // Invalid severity filter, return all
        query = sql`
          SELECT 
            id,
            published_date,
            last_modified_date,
            vuln_status,
            cvss_v3_score,
            cvss_v3_severity,
            cvss_v2_score,
            cvss_v2_severity,
            weaknesses,
            vendors,
            created_at,
            has_r2_backing,
            epss_score,
            epss_percentile,
            left(search_vector, ${SEARCH_VECTOR_HEAD}) AS sv_head
          FROM vulnerabilities
          ${vendor ? sql`WHERE vendors @> ${JSON.stringify([vendor])}` : sql``}
          ${sql.raw(orderByClause)}
          LIMIT ${limitNum}
          OFFSET ${offset}
        `;
      }
    } else {
      // No severity filter, return all
      query = sql`
        SELECT 
          id,
          published_date,
          last_modified_date,
          vuln_status,
          cvss_v3_score,
          cvss_v3_severity,
          cvss_v2_score,
          cvss_v2_severity,
          weaknesses,
          vendors,
          created_at,
          has_r2_backing,
          epss_score,
          epss_percentile,
          left(search_vector, ${SEARCH_VECTOR_HEAD}) AS sv_head
        FROM vulnerabilities
        ${vendor ? sql`WHERE vendors @> ${JSON.stringify([vendor])}` : sql``}
        ${sql.raw(orderByClause)}
        LIMIT ${limitNum}
        OFFSET ${offset}
      `;
    }

    // Get total count for pagination
    let countQuery;
    if (severity && typeof severity === 'string') {
      const severityUpper = severity.toUpperCase();
      if (['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(severityUpper)) {
        countQuery = sql`
          SELECT COUNT(*) as total FROM vulnerabilities
          WHERE (cvss_v3_severity = ${severityUpper} OR cvss_v2_severity = ${severityUpper})
          ${vendor ? sql`AND vendors @> ${JSON.stringify([vendor])}` : sql``}
        `;
      } else {
        // Invalid severity filter, count all (with vendor filter if applied)
        countQuery = sql`
          SELECT COUNT(*) as total FROM vulnerabilities
          ${vendor ? sql`WHERE vendors @> ${JSON.stringify([vendor])}` : sql``}
        `;
      }
    } else {
      // No severity filter, count all (with vendor filter if applied)
      countQuery = sql`
        SELECT COUNT(*) as total FROM vulnerabilities
        ${vendor ? sql`WHERE vendors @> ${JSON.stringify([vendor])}` : sql``}
      `;
    }

    // The page and its total are independent, so fetch them together.
    const [result, countResult] = await Promise.all([db.execute(query), db.execute(countQuery)]);
    const totalCount = Number(countResult.rows[0]?.total || 0);

    // Format vulnerabilities data
    // Format vulnerabilities data
    const vulnerabilities = result.rows.map((row: any) => ({
      id: row.id,
      description: excerptFromSearchVector(row.id, row.sv_head, row.vendors) || "No description available",
      publishedDate: row.published_date,
      lastModifiedDate: row.last_modified_date,
      vulnStatus: row.vuln_status,
      cvssV3Score: row.cvss_v3_score ? parseFloat(row.cvss_v3_score) : null,
      cvssV3Severity: row.cvss_v3_severity,
      cvssV2Score: row.cvss_v2_score ? parseFloat(row.cvss_v2_score) : null,
      cvssV2Severity: row.cvss_v2_severity,
      weaknesses: row.weaknesses || [],
      vendors: row.vendors || [],
      references: [], // References are now in R2, not returned in list view
      createdAt: row.created_at,
      ...epssFields(row),
    }));

    console.log(`Found ${vulnerabilities.length} vulnerabilities`);

    // Public data that changes a few times a day. Each uncached request wakes the Neon compute and
    // counts every CVE, so the CDN serves repeats for 5 minutes (and stale copies while it refreshes).
    res.setHeader('Cache-Control', LIST_CACHE);
    res.json({
      vulnerabilities,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total: totalCount,
        totalPages: Math.ceil(totalCount / limitNum),
        hasNext: pageNum * limitNum < totalCount,
        hasPrev: pageNum > 1,
      },
      meta: {
        count: vulnerabilities.length,
        lastUpdated: new Date().toISOString(),
        sort: sort as string,
      },
    });

  } catch (error) {
    console.error("Error fetching vulnerabilities:", error);
    console.error('Error details:', {
      message: error instanceof Error ? error.message : 'Unknown error',
      stack: error instanceof Error ? error.stack : 'No stack trace',
      databaseUrl: !!process.env.DATABASE_URL
    });

    res.status(500).json({
      message: "Failed to fetch vulnerabilities",
      error: error instanceof Error ? error.message : 'Unknown error',
      debug: {
        timestamp: new Date().toISOString(),
        databaseConfigured: !!process.env.DATABASE_URL,
        errorType: error instanceof Error ? error.constructor.name : 'Unknown'
      }
    });
  }
}

async function handleVulnerabilitiesVendorsEndpoint(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    console.log('Fetching vendors list from database...');

    if (!process.env.DATABASE_URL) {
      return res.status(500).json({
        error: 'DATABASE_URL environment variable is required'
      });
    }

    // Import modules dynamically
    const { drizzle } = await import('drizzle-orm/neon-serverless');
    const { Pool } = await import('@neondatabase/serverless');
    const { sql } = await import('drizzle-orm');

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool);

    // Get all vendors with their CVE counts
    const query = sql`
      SELECT 
        jsonb_array_elements_text(vendors) as vendor,
        COUNT(*) as cve_count
      FROM vulnerabilities
      WHERE vendors IS NOT NULL 
      AND jsonb_array_length(vendors) > 0
      GROUP BY vendor
      ORDER BY cve_count DESC, vendor ASC
    `;

    const result = await db.execute(query);

    // Transform to expected format
    const vendors = result.rows.map((row: any) => ({
      vendor: row.vendor,
      count: parseInt(row.cve_count as string, 10)
    }));

    console.log(`Found ${vendors.length} unique vendors`);

    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    res.json({
      vendors,
      total: vendors.length,
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    console.error('Error fetching vendors:', error);
    res.status(500).json({
      message: 'Failed to fetch vendors',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}



// Helper functions for fetch-feeds
function epssFields(row: any): { epssScore: number | null; epssPercentile: number | null } {
  return {
    epssScore: row.epss_score != null ? parseFloat(row.epss_score) : null,
    epssPercentile: row.epss_percentile != null ? parseFloat(row.epss_percentile) : null,
  };
}

async function handleVulnerabilityDetailEndpoint(req: VercelRequest, res: VercelResponse, cveId: string) {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    console.log(`Fetching details for ${cveId}...`);

    if (!process.env.DATABASE_URL) {
      return res.status(500).json({
        error: 'DATABASE_URL environment variable is required'
      });
    }

    const { drizzle } = await import('drizzle-orm/neon-serverless');
    const { Pool } = await import('@neondatabase/serverless');
    const { sql } = await import('drizzle-orm');

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool);

    const result = await db.execute(sql`
      SELECT 
        id,
        published_date,
        last_modified_date,
        vuln_status,
        cvss_v3_score,
        cvss_v3_severity,
        cvss_v2_score,
        cvss_v2_severity,
        cvss_vector,
        weaknesses,
        vendors,
        exploitability_score,
        impact_score,
        has_r2_backing,
        epss_score,
        epss_percentile
      FROM vulnerabilities
      WHERE id = ${cveId}
      `);

    // Fetch KEV data if it exists
    const kevResult = await db.execute(sql`
      SELECT * FROM known_exploited_vulnerabilities WHERE cve_id = ${cveId}
      `);
    const kevData = kevResult.rows.length > 0 ? kevResult.rows[0] : null;

    if (result.rows.length === 0 && !kevData) {
      return res.status(404).json({ message: 'Vulnerability not found' });
    }

    let vulnerability = null;
    if (result.rows.length > 0) {
      const row = result.rows[0] as any;

      // Check if data is offloaded to R2
      if (row.has_r2_backing) {
        console.log(`Fetching ${cveId} from R2...`);
        const r2Data = await fetchCveFromR2(cveId);

        if (r2Data) {
          vulnerability = {
            ...r2Data,
            cvssVector: r2Data.cvssVector || r2Data.cvss_vector || row.cvss_vector || null,
            cvssV3Score: r2Data.cvssV3Score ?? (row.cvss_v3_score ? parseFloat(row.cvss_v3_score) : null),
            cvssV3Severity: r2Data.cvssV3Severity || row.cvss_v3_severity || null,
            cvssV2Score: r2Data.cvssV2Score ?? (row.cvss_v2_score ? parseFloat(row.cvss_v2_score) : null),
            cvssV2Severity: r2Data.cvssV2Severity || row.cvss_v2_severity || null,
            exploitabilityScore: r2Data.exploitabilityScore ?? (row.exploitability_score ? parseFloat(row.exploitability_score) : null),
            impactScore: r2Data.impactScore ?? (row.impact_score ? parseFloat(row.impact_score) : null),
          };
        } else {
          // Fallback if R2 fetch fails but DB says it should be there (consistency issue?)
          console.error(`R2 backing claimed but fetch failed for ${cveId}`);
          vulnerability = {
            id: row.id,
            description: row.description || '',
            publishedDate: row.published_date,
            lastModifiedDate: row.last_modified_date,
            vulnStatus: row.vuln_status,
            cvssV3Score: row.cvss_v3_score ? parseFloat(row.cvss_v3_score) : null,
            cvssV3Severity: row.cvss_v3_severity,
            cvssV2Score: row.cvss_v2_score ? parseFloat(row.cvss_v2_score) : null,
            cvssV2Severity: row.cvss_v2_severity,
            cvssVector: row.cvss_vector,
            weaknesses: row.weaknesses || [],
            vendors: row.vendors || [],
            affectedProducts: row.affected_products || [],
            references: row.reference_urls || [],
            exploitabilityScore: row.exploitability_score ? parseFloat(row.exploitability_score) : null,
            impactScore: row.impact_score ? parseFloat(row.impact_score) : null,
          };
        }
      } else {
        // Legacy: Fetch from DB columns
        vulnerability = {
          id: row.id,
          description: row.description || '',
          publishedDate: row.published_date,
          lastModifiedDate: row.last_modified_date,
          vulnStatus: row.vuln_status,
          cvssV3Score: row.cvss_v3_score ? parseFloat(row.cvss_v3_score) : null,
          cvssV3Severity: row.cvss_v3_severity,
          cvssV2Score: row.cvss_v2_score ? parseFloat(row.cvss_v2_score) : null,
          cvssV2Severity: row.cvss_v2_severity,
          cvssVector: row.cvss_vector,
          weaknesses: row.weaknesses || [],
          vendors: row.vendors || [],
          affectedProducts: row.affected_products || [],
          references: row.reference_urls || [],
          exploitabilityScore: row.exploitability_score ? parseFloat(row.exploitability_score) : null,
          impactScore: row.impact_score ? parseFloat(row.impact_score) : null,
        };
      }
      vulnerability = { ...vulnerability, ...epssFields(row) };
    }

    // If vulnerability record is missing or lacks CVSS data, attempt on-demand fetch from NVD API
    if (!vulnerability || !vulnerability.cvssVector || !vulnerability.cvssV3Score) {
      try {
        console.log(`[API] Checking NVD for missing CVSS data on ${cveId}...`);
        const nvdHeaders: Record<string, string> = {
          'User-Agent': 'ThreatIntelDigest/1.0',
          'Accept': 'application/json'
        };
        if (process.env.NVD_API_KEY) {
          nvdHeaders['apiKey'] = process.env.NVD_API_KEY;
        }
        const nvdResp = await fetch(`https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${cveId}`, {
          headers: nvdHeaders,
          signal: AbortSignal.timeout(6000)
        });
        if (nvdResp.ok) {
          const nvdJson = await nvdResp.json();
          const vulnItem = nvdJson.vulnerabilities?.[0]?.cve;
          if (vulnItem) {
            const metrics = vulnItem.metrics;
            let cvssV3Score = null;
            let cvssV3Severity = null;
            let cvssVector = null;
            let exploitabilityScore = null;
            let impactScore = null;

            if (metrics?.cvssMetricV31?.[0]) {
              const m = metrics.cvssMetricV31[0];
              cvssV3Score = m.cvssData?.baseScore;
              cvssV3Severity = m.cvssData?.baseSeverity;
              cvssVector = m.cvssData?.vectorString;
              exploitabilityScore = m.exploitabilityScore;
              impactScore = m.impactScore;
            } else if (metrics?.cvssMetricV30?.[0]) {
              const m = metrics.cvssMetricV30[0];
              cvssV3Score = m.cvssData?.baseScore;
              cvssV3Severity = m.cvssData?.baseSeverity;
              cvssVector = m.cvssData?.vectorString;
              exploitabilityScore = m.exploitabilityScore;
              impactScore = m.impactScore;
            }

            let cvssV2Score = null;
            let cvssV2Severity = null;
            if (metrics?.cvssMetricV2?.[0]) {
              cvssV2Score = metrics.cvssMetricV2[0].cvssData?.baseScore;
              cvssV2Severity = metrics.cvssMetricV2[0].baseSeverity;
              if (!cvssVector) {
                cvssVector = metrics.cvssMetricV2[0].cvssData?.vectorString;
              }
            }

            const weaknesses = vulnItem.weaknesses?.map((w: any) =>
              w.description?.find((d: any) => d.lang === 'en')?.value
            ).filter(Boolean) || [];

            const references = vulnItem.references?.map((r: any) => ({
              url: r.url,
              source: r.source || 'Unknown'
            })) || [];

            const nvdDescription = vulnItem.descriptions?.find((d: any) => d.lang === 'en')?.value || '';

            vulnerability = {
              id: cveId,
              description: nvdDescription || vulnerability?.description || '',
              publishedDate: vulnItem.published,
              lastModifiedDate: vulnItem.lastModified,
              vulnStatus: vulnItem.vulnStatus || 'Analyzed',
              cvssV3Score: cvssV3Score !== null ? Number(cvssV3Score) : (vulnerability?.cvssV3Score ?? null),
              cvssV3Severity: cvssV3Severity || vulnerability?.cvssV3Severity || null,
              cvssV2Score: cvssV2Score !== null ? Number(cvssV2Score) : (vulnerability?.cvssV2Score ?? null),
              cvssV2Severity: cvssV2Severity || vulnerability?.cvssV2Severity || null,
              cvssVector: cvssVector || vulnerability?.cvssVector || null,
              exploitabilityScore: exploitabilityScore !== null ? Number(exploitabilityScore) : (vulnerability?.exploitabilityScore ?? null),
              impactScore: impactScore !== null ? Number(impactScore) : (vulnerability?.impactScore ?? null),
              weaknesses: weaknesses.length > 0 ? weaknesses : (vulnerability?.weaknesses || []),
              vendors: vulnerability?.vendors || [],
              affectedProducts: vulnerability?.affectedProducts || [],
              references: references.length > 0 ? references : (vulnerability?.references || [])
            };

            // Asynchronously cache into DB
            try {
              const weaknessesLiteral = '{' + (vulnerability.weaknesses.map((w: string) => `"${w.replace(/"/g, '\\"')}"`).join(',')) + '}';
              await db.execute(sql`
                INSERT INTO vulnerabilities (
                  id, published_date, last_modified_date, vuln_status,
                  cvss_v3_score, cvss_v3_severity, cvss_v2_score, cvss_v2_severity,
                  weaknesses, vendors, cvss_vector, exploitability_score, impact_score,
                  has_r2_backing, search_vector
                ) VALUES (
                  ${cveId}, ${vulnItem.published}, ${vulnItem.lastModified}, ${vulnItem.vulnStatus || 'Analyzed'},
                  ${cvssV3Score ? String(cvssV3Score) : null}, ${cvssV3Severity},
                  ${cvssV2Score ? String(cvssV2Score) : null}, ${cvssV2Severity},
                  ${weaknessesLiteral}::text[],
                  ${JSON.stringify(vulnerability.vendors)}::jsonb,
                  ${cvssVector},
                  ${exploitabilityScore ? String(exploitabilityScore) : null},
                  ${impactScore ? String(impactScore) : null},
                  false,
                  ${cveId}
                )
                ON CONFLICT (id) DO UPDATE SET
                  cvss_v3_score = COALESCE(EXCLUDED.cvss_v3_score, vulnerabilities.cvss_v3_score),
                  cvss_v3_severity = COALESCE(EXCLUDED.cvss_v3_severity, vulnerabilities.cvss_v3_severity),
                  cvss_v2_score = COALESCE(EXCLUDED.cvss_v2_score, vulnerabilities.cvss_v2_score),
                  cvss_v2_severity = COALESCE(EXCLUDED.cvss_v2_severity, vulnerabilities.cvss_v2_severity),
                  cvss_vector = COALESCE(EXCLUDED.cvss_vector, vulnerabilities.cvss_vector),
                  exploitability_score = COALESCE(EXCLUDED.exploitability_score, vulnerabilities.exploitability_score),
                  impact_score = COALESCE(EXCLUDED.impact_score, vulnerabilities.impact_score)
              `);
            } catch (cacheErr) {
              console.warn(`[API] Failed to cache live NVD for ${cveId}:`, cacheErr);
            }
          }
        }
      } catch (err) {
        console.warn(`[API] Failed to fetch live NVD fallback for ${cveId}:`, err);
      }
    }

    // Cache for 1 hour
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');

    // Return structured response as expected by frontend
    res.json({
      kev: kevData ? {
        cveID: kevData.cve_id,
        vendorProject: kevData.vendor_project,
        product: kevData.product,
        vulnerabilityName: kevData.vulnerability_name,
        dateAdded: kevData.date_added,
        shortDescription: kevData.short_description,
        requiredAction: kevData.required_action,
        dueDate: kevData.due_date,
        notes: kevData.notes,
      } : null,
      nvd: vulnerability
    });

  } catch (error) {
    console.error(`Error fetching details for ${cveId}: `, error);
    res.status(500).json({
      message: 'Failed to fetch vulnerability details',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}

function determineThreatLevel(title: string, content: string): string {
  const text = (title + " " + content).toLowerCase();
  let score = 0;

  // Critical keywords (+30)
  const criticalKeywords = [
    "rce", "remote code execution", "active exploitation", "in the wild",
    "zero-day", "0-day", "cvss 10", "cvss 9", "unauthenticated", "critical",
    "ransomware", "data breach", "supply chain attack"
  ];

  // High keywords (+20)
  const highKeywords = [
    "privilege escalation", "dos", "denial of service", "high severity",
    "cvss 8", "cvss 7", "sql injection", "xss", "exploit available",
    "patch tuesday", "memory corruption"
  ];

  // Medium keywords (+10)
  const mediumKeywords = [
    "medium severity", "cvss 6", "cvss 5", "bypass", "spoofing",
    "cross-site", "information disclosure"
  ];

  // Calculate score based on unique keyword matches
  // We use 'some' to ensure we don't double count if multiple keywords from same category appear? 
  // No, the plan implies weighted scoring, so multiple keywords should increase score.
  // But to avoid over-inflating, let's count each keyword only once.

  criticalKeywords.forEach(word => { if (text.includes(word)) score += 30; });
  highKeywords.forEach(word => { if (text.includes(word)) score += 20; });
  mediumKeywords.forEach(word => { if (text.includes(word)) score += 10; });

  // Determine level based on score
  if (score >= 30) return "CRITICAL";
  if (score >= 20) return "HIGH";
  return "MEDIUM"; // Default
}

function extractTags(title: string, content: string): string[] {
  const text = (title + " " + content).toLowerCase();
  const tags: string[] = [];

  const commonTags = [
    "malware", "ransomware", "phishing", "zero-day", "vulnerability",
    "exploit", "apt", "microsoft", "google", "apple", "android", "ios",
    "windows", "linux", "cloud", "aws", "azure", "kubernetes", "docker"
  ];

  commonTags.forEach(tag => {
    if (text.includes(tag)) {
      tags.push(tag.charAt(0).toUpperCase() + tag.slice(1));
    }
  });

  return tags.slice(0, 3); // Limit to 3 tags
}

function estimateReadTime(content: string): number {
  const wordsPerMinute = 200;
  const wordCount = content.split(/\s+/).length;
  return Math.max(1, Math.ceil(wordCount / wordsPerMinute));
}

function extractTargetedIndustries(title: string, content: string): string[] {
  const text = (title + " " + content).toLowerCase();
  const scores: Record<string, number> = {};

  // 1. Industry Keywords (1 point each)
  const INDUSTRY_KEYWORDS: Record<string, string[]> = {
    "Finance": [
      "bank", "financial", "crypto", "currency", "swift", "atm", "wealth", "investment",
      "insurance", "defi", "blockchain", "wallet", "credit union", "fintech", "trading",
      "stock market", "capital", "loan", "mortgage", "audit", "tax", "payment gateway"
    ],
    "Healthcare": [
      "hospital", "medical", "patient", "clinic", "health", "pharmaceutical", "doctor",
      "nurse", "surgery", "hipaa", "ehr", "telehealth", "biotech", "vaccine", "research lab",
      "healthcare provider", "insurance claim", "radiology", "emr"
    ],
    "Technology": [
      "software", "hardware", "saas", "tech", "cloud", "platform", "app", "application",
      "developer", "semiconductor", "firmware", "ai", "artificial intelligence", "machine learning",
      "iot", "internet of things", "cybersecurity", "data center", "server", "microchip"
    ],
    "Energy": [
      "oil", "gas", "pipeline", "electric", "power", "grid", "energy", "solar", "nuclear",
      "utility", "petroleum", "refinery", "renewable", "wind farm", "power plant", "mining",
      "offshore", "drilling"
    ],
    "Education": [
      "university", "school", "college", "student", "faculty", "campus", "education",
      "research", "academic", "k-12", "learning management system", "lms", "tuition",
      "scholarship", "professor"
    ],
    "Government": [
      "government", "federal", "state", "agency", "ministry", "department", "public sector",
      "defense", "military", "municipality", "election", "voter", "legislation", "parliament",
      "congress", "senate", "law enforcement", "police"
    ],
    "Retail": [
      "retail", "store", "commerce", "e-commerce", "shop", "merchant", "customer", "pos",
      "point of sale", "supermarket", "mall", "shopping", "inventory", "supply chain",
      "black friday", "consumer"
    ],
    "Manufacturing": [
      "factory", "manufacturing", "industrial", "plant", "production", "supply chain",
      "ics", "scada", "ot", "assembly line", "machinery", "automation", "robotics",
      "warehouse", "distribution"
    ],
    "Telecom": [
      "telecom", "isp", "network provider", "5g", "mobile carrier", "broadband", "satellite",
      "internet service provider", "fiber optic", "cellular", "voip", "telco"
    ],
    "Transport": [
      "airline", "aviation", "airport", "shipping", "logistics", "transport", "rail",
      "maritime", "cargo", "train", "freight", "trucking", "fleet", "vessel", "port"
    ]
  };

  // 2. Industry Giants (5 points boost)
  const INDUSTRY_GIANTS: Record<string, string[]> = {
    "Technology": [
      "microsoft", "google", "apple", "amazon", "meta", "ibm", "oracle", "cisco", "nvidia",
      "intel", "adobe", "salesforce", "sap", "vmware", "dell", "hp", "lenovo", "amd",
      "qualcomm", "broadcom", "uber", "airbnb", "netflix", "spotify"
    ],
    "Finance": [
      "jpmorgan", "chase", "bank of america", "citi", "wells fargo", "goldman sachs",
      "morgan stanley", "visa", "mastercard", "paypal", "block", "stripe", "american express",
      "hsbc", "barclays", "coinbase", "binance", "blackrock", "fidelity"
    ],
    "Healthcare": [
      "unitedhealth", "pfizer", "johnson & johnson", "merck", "abbvie", "eli lilly",
      "bristol myers squibb", "thermo fisher", "abbott", "moderna", "astrazeneca",
      "cvs health", "cigna", "humana", "medtronic"
    ],
    "Government": [
      "fbi", "cisa", "nsa", "cia", "dod", "nhs", "hhs", "dhs", "white house", "pentagon",
      "european union", "nato", "united nations"
    ],
    "Energy": [
      "exxonmobil", "chevron", "shell", "bp", "totalenergies", "saudi aramco", "gazprom",
      "schlumberger", "baker hughes", "halliburton"
    ],
    "Telecom": [
      "at&t", "verizon", "t-mobile", "vodafone", "orange", "telefonica", "china mobile",
      "deutsche telekom", "comcast", "charter"
    ],
    "Transport": [
      "fedex", "ups", "dhl", "maersk", "boeing", "airbus", "delta", "american airlines",
      "united airlines", "tesla", "toyota", "volkswagen", "ford", "gm"
    ],
    "Retail": [
      "walmart", "target", "costco", "home depot", "lowe's", "best buy", "alibaba",
      "jd.com", "ebay", "shopify"
    ]
  };

  // Calculate scores
  for (const [industry, keywords] of Object.entries(INDUSTRY_KEYWORDS)) {
    scores[industry] = 0;

    // Check keywords
    for (const keyword of keywords) {
      if (text.includes(keyword)) {
        scores[industry] += 1;
      }
    }

    // Check giants (if defined for this industry)
    if (INDUSTRY_GIANTS[industry]) {
      for (const giant of INDUSTRY_GIANTS[industry]) {
        if (text.includes(giant)) {
          scores[industry] += 5; // Significant boost
        }
      }
    }
  }

  // Filter and sort: Return top 3 industries with score >= 2
  return Object.entries(scores)
    .filter(([_, score]) => score >= 2)
    .sort(([_, scoreA], [__, scoreB]) => scoreB - scoreA)
    .slice(0, 3)
    .map(([industry]) => industry);
}

async function handleFetchFeedsEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed. Use GET or POST.' });
  }

  try {
    console.log('Starting RSS feed fetch process...');

    if (!process.env.DATABASE_URL) {
      return res.status(500).json({
        error: 'DATABASE_URL environment variable is required'
      });
    }

    // Import modules dynamically
    const { drizzle } = await import('drizzle-orm/neon-serverless');
    const { Pool } = await import('@neondatabase/serverless');
    const { sql } = await import('drizzle-orm');
    const Parser = (await import('rss-parser')).default;

    const parser = new Parser();
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool);

    // Articles are kept for this long. The cleanup below and the ingest filter further down
    // must use the same window, or old feed items are deleted and re-inserted on every run.
    const ARTICLE_RETENTION_DAYS = 30;
    const retentionCutoff = new Date(Date.now() - ARTICLE_RETENTION_DAYS * 24 * 60 * 60 * 1000);

    console.log('Cleaning up old articles...');
    try {
      await db.execute(sql`
        DELETE FROM articles
        WHERE published_at < ${retentionCutoff}
      `);
      console.log('Cleaned up old articles');
    } catch (cleanupErr) {
      console.warn('Old articles cleanup warning:', cleanupErr);
    }

    // Pre-fetch all existing article URLs to avoid O(N) database queries during feed iteration
    console.log('Pre-loading existing article URLs...');
    const existingUrlsResult = await db.execute(sql`SELECT url FROM articles`);
    const existingUrls = new Set<string>(existingUrlsResult.rows.map((r: any) => r.url));
    console.log(`Loaded ${existingUrls.size} existing article URLs into cache`);

    // Get active RSS sources
    console.log('Fetching active RSS sources...');
    const sourcesResult = await db.execute(sql`
      SELECT id, name, url, icon, color, is_active 
      FROM rss_sources 
      WHERE is_active = true
    `);

    const activeSources = sourcesResult.rows.filter((s: any) => !s.disabled);
    console.log(`Found ${activeSources.length} active RSS sources`);

    let totalFetched = 0;
    let totalSkippedOld = 0;
    let cveLinksCreated = 0;
    const feedResults: any[] = [];
    let actors: ReturnType<typeof loadActors> | undefined; // loaded once, when the first new article arrives
    const CONCURRENCY = 10;

    async function fetchSourceFeed(source: any) {
      const sourceResult: any = {
        name: source.name,
        url: source.url,
        itemsFound: 0,
        itemsProcessed: 0,
        itemsSkippedOld: 0,
        errors: [] as string[]
      };

      let feedUrl = source.url as string;
      if (feedUrl.startsWith('/')) {
        const protocol = req.headers['x-forwarded-proto'] || 'http';
        const host = req.headers.host;
        if (host) {
          feedUrl = `${protocol}://${host}${feedUrl}`;
        }
      }

      let timeoutId: NodeJS.Timeout | undefined;
      let controller: AbortController | undefined;

      try {
        controller = new AbortController();
        timeoutId = setTimeout(() => controller?.abort(), 8000); // 8-second timeout per feed

        const response = await fetch(feedUrl, {
          signal: controller.signal,
          headers: FEED_HEADERS
        });
        if (timeoutId) clearTimeout(timeoutId);

        if (!response.ok) {
          sourceResult.errors.push(`HTTP ${response.status}: ${response.statusText}`);
          feedResults.push(sourceResult);
          return;
        }

        let xmlText = await response.text();
        xmlText = xmlText.replace(/&(?![a-zA-Z0-9#]{1,10};)/g, '&amp;').replace(/\0/g, '');

        const feed = await parser.parseString(xmlText);
        sourceResult.itemsFound = feed.items.length;

        let processedCount = 0;
        for (const item of feed.items.slice(0, 10)) {
          if (!item.title || !item.link) continue;

          if (!existingUrls.has(item.link)) {
            let publishedAt: Date;
            try {
              publishedAt = item.pubDate ? new Date(item.pubDate) : new Date();
              if (isNaN(publishedAt.getTime())) publishedAt = new Date();
            } catch {
              publishedAt = new Date();
            }

            // The cleanup above would delete it on the next run, and the run after would add it back.
            if (publishedAt < retentionCutoff) {
              sourceResult.itemsSkippedOld++;
              totalSkippedOld++;
              continue;
            }

            existingUrls.add(item.link);

            const threatLevel = determineThreatLevel(item.title || "", item.contentSnippet || "");
            const targetedIndustries = extractTargetedIndustries(item.title || "", item.contentSnippet || "");
            const readTime = estimateReadTime(item.contentSnippet || item.content || "");
            // Only an excerpt is stored. CVEs and actors are linked from the full text below.
            const fullText = item.contentSnippet || item.content || "";
            const summary = shortSummary(fullText, ARTICLE_EXCERPT_MAX) ?? "";

            let articleId: string | null = null;
            try {
              const inserted = await db.execute(sql`
                INSERT INTO articles (title, summary, url, source, threat_level, read_time, published_at, targeted_industries)
                VALUES (${item.title}, ${summary}, ${item.link}, ${source.name}, ${threatLevel}, ${readTime}, ${publishedAt}, ${JSON.stringify(targetedIndustries)})
                RETURNING id
              `);
              articleId = (inserted.rows[0] as any)?.id ?? null;
              totalFetched++;
              processedCount++;
              sourceResult.itemsProcessed++;
            } catch (insertError: any) {
              sourceResult.errors.push(`Insert failed: ${insertError?.message || 'Unknown error'}`);
            }

            // Link the CVEs the item names. A failure here must not lose the article.
            if (articleId) {
              try {
                const mentions = extractCveMentions({ title: item.title, summary, content: `${item.contentSnippet ?? ''} ${item.content ?? ''}` });
                cveLinksCreated += await linkArticleCves(db, { id: articleId, url: item.link, title: item.title, source: source.name, publishedAt }, mentions);
              } catch (linkError: any) {
                sourceResult.errors.push(`CVE linking failed: ${linkError?.message || 'Unknown error'}`);
              }
              try {
                actors ??= loadActors(db);
                await linkArticleActors(db, await actors, articleId, `${item.title} ${fullText}`);
              } catch (linkError: any) {
                sourceResult.errors.push(`Actor linking failed: ${linkError?.message || 'Unknown error'}`);
              }
            }
          }
        }

        // Update last_fetched timestamp
        await db.execute(sql`
          UPDATE rss_sources 
          SET last_fetched = NOW() 
          WHERE id = ${source.id}
        `);

      } catch (feedError: any) {
        if (timeoutId) clearTimeout(timeoutId);
        sourceResult.errors.push(feedError?.message || 'Unknown fetch error');
      }

      feedResults.push(sourceResult);
    }

    // Process sources in parallel batches
    for (let i = 0; i < activeSources.length; i += CONCURRENCY) {
      const batch = activeSources.slice(i, i + CONCURRENCY);
      await Promise.allSettled(batch.map((s: any) => fetchSourceFeed(s)));
    }

    console.log(`Feed fetch complete. Fetched ${totalFetched} new articles, skipped ${totalSkippedOld} older than ${ARTICLE_RETENTION_DAYS} days, ${cveLinksCreated} new CVE links.`);

    // The CVE pages read their news from R2.
    await publishSafely('CVE news', () => publishCveNews(db as any));
    // So do the threat feed and source pages.
    await publishSafely('latest articles', async () => {
      const { neon } = await import('@neondatabase/serverless');
      return publishFeedLists(neon(process.env.DATABASE_URL!) as any);
    });

    res.json({
      message: `Successfully fetched ${totalFetched} new articles`,
      totalFetched,
      totalSkippedOld,
      cveLinksCreated,
      sourceResults: feedResults,
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    console.error("Error fetching feeds:", error);
    res.status(500).json({
      message: "Failed to fetch RSS feeds",
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}

async function handleFetchArticleEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  const { url } = req.query;

  if (!url || typeof url !== 'string') {
    return res.status(400).json({ message: 'URL parameter is required' });
  }

  try {
    // Import required modules dynamically
    const { default: axios } = await import('axios');
    const { JSDOM } = await import('jsdom');
    const { Readability } = await import('@mozilla/readability');

    // Validate URL format
    try {
      new URL(url);
    } catch {
      return res.status(400).json({ message: 'Invalid URL format' });
    }

    // Special handling for WhatCyber Blog articles to fetch content directly from Sanity
    if (url.includes('whatcyber.com/blog/')) {
      try {
        // Extract slug from URL
        const urlObj = new URL(url);
        const pathSegments = urlObj.pathname.split('/').filter(Boolean);
        const slug = pathSegments[pathSegments.length - 1]; // Last segment is usually the slug

        console.log(`Intercepted WhatCyber blog request for slug: ${slug}`);

        const { createClient } = await import('@sanity/client');
        const { default: imageUrlBuilder } = await import('@sanity/image-url');

        const client = createClient({
          projectId: '0odjb7zx',
          dataset: 'production',
          useCdn: false, // Ensure fresh data
          apiVersion: '2024-03-13',
        });

        const builder = imageUrlBuilder(client);
        function urlFor(source: any) {
          return builder.image(source);
        }

        // Query valid for fields defined in schemaTypes/post.ts and blockContent.ts
        const query = `*[_type == "post" && slug.current == $slug][0]{
            title,
            publishedAt,
            excerpt,
            body,
            "author": author->name,
            mainImage
          }`;

        const post = await client.fetch(query, { slug });

        if (!post) {
          console.log(`Post not found in Sanity for slug: ${slug}`);
          // If not found in Sanity, fall through to normal scraping as a fallback
          throw new Error('Post not found in Sanity');
        }

        // Helper functions to serialize Portable Text to HTML
        const serializeBlock = (block: any) => {
          if (block._type === 'block') {
            const style = block.style || 'normal';

            // Helper to serialize children (spans)
            const serializeSpan = (span: any) => {
              let text = span.text;
              if (!text) return '';
              if (span.marks && span.marks.length > 0) {
                span.marks.forEach((mark: string) => {
                  if (mark === 'strong') text = `<strong>${text}</strong>`;
                  else if (mark === 'em') text = `<em>${text}</em>`;
                  else if (mark === 'code') text = `<code>${text}</code>`;
                  else if (mark === 'underline') text = `<u>${text}</u>`;
                  else {
                    // Check for link annotations
                    const markDef = block.markDefs?.find((def: any) => def._key === mark);
                    if (markDef && markDef._type === 'link') {
                      text = `<a href="${markDef.href}" target="_blank" rel="noopener noreferrer">${text}</a>`;
                    }
                  }
                });
              }
              return text;
            };

            const content = block.children?.map(serializeSpan).join('') || '';

            switch (style) {
              case 'h1': return `<h1>${content}</h1>`;
              case 'h2': return `<h2>${content}</h2>`;
              case 'h3': return `<h3>${content}</h3>`;
              case 'h4': return `<h4>${content}</h4>`;
              case 'blockquote': return `<blockquote>${content}</blockquote>`;
              case 'normal': return `<p>${content}</p>`;
              default: return `<p>${content}</p>`;
            }
          } else if (block._type === 'image') {
            const imageUrl = block.asset ? urlFor(block).width(800).url() : '';
            return imageUrl ? `<figure><img src="${imageUrl}" alt="${block.alt || ''}" /></figure>` : '';
          }
          return '';
        };

        let htmlContent = '';
        if (post.body) {
          htmlContent = post.body.map(serializeBlock).join('');
        }

        // Prepend main image if exists
        if (post.mainImage) {
          const mainImageUrl = urlFor(post.mainImage).width(800).url();
          htmlContent = `<figure><img src="${mainImageUrl}" alt="${post.title}" /></figure>` + htmlContent;
        }

        // Return formatted article object matching Readability format
        return res.json({
          title: post.title,
          content: htmlContent, // Full HTML content
          textContent: post.excerpt || '', // Fallback text content
          length: htmlContent.length,
          excerpt: post.excerpt,
          byline: post.author,
          dir: 'ltr',
          siteName: 'WhatCyber Blog',
          lang: 'en'
        });

      } catch (sanityError) {
        console.error('Error fetching/serializing from Sanity:', sanityError);
        console.error('Stack:', sanityError instanceof Error ? sanityError.stack : 'No stack');
        // Deliberately fall through to normal scraping if Sanity fails
      }
    }

    // Fetch the article HTML with more realistic browser headers
    const { default: zlib } = await import('zlib');
    let response;
    try {
      response = await axios.get(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
          'Accept-Language': 'en-US,en;q=0.9',
          'Connection': 'keep-alive',
          'Upgrade-Insecure-Requests': '1',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'none',
          'Sec-Fetch-User': '?1',
          'Cache-Control': 'max-age=0',
          'Referer': 'https://www.google.com/',
        },
        timeout: 15000,
        maxRedirects: 5,
        responseType: 'arraybuffer',
        decompress: false, // We will manually decompress to avoid all quirks
        validateStatus: (status) => status < 400 || status === 403 // Allow 403 to be caught manually instead of throwing if we want, or just let it throw
      });
    } catch (error: any) {
      if (error.response?.status === 403) {
        console.log(`Access denied (403) fetching ${url}, retrying with bot User-Agent...`);
        response = await axios.get(url, {
          headers: {
            'User-Agent': 'ThreatIntelDigest/1.0 (Article Extractor)'
          },
          timeout: 15000,
          maxRedirects: 5,
          responseType: 'arraybuffer',
          decompress: false
        });
      } else {
        throw error;
      }
    }
    
    if (response.status === 403) {
       // In case validateStatus let it through, we should trigger the retry logic
       console.log(`Access denied (403) fetching ${url}, retrying with bot User-Agent...`);
       response = await axios.get(url, {
         headers: {
           'User-Agent': 'ThreatIntelDigest/1.0 (Article Extractor)'
         },
         timeout: 15000,
         maxRedirects: 5,
         responseType: 'arraybuffer',
         decompress: false
       });
    }

    if (!response.data) {
      return res.status(404).json({ message: 'No content found at the provided URL' });
    }

    // Manually decompress the arraybuffer if needed
    let htmlText = '';
    try {
      let buffer = Buffer.from(response.data);
      const encoding = (response.headers['content-encoding'] || '').toLowerCase();
      
      if (encoding.includes('br')) {
        buffer = zlib.brotliDecompressSync(buffer);
      } else if (encoding.includes('gzip')) {
        buffer = zlib.gunzipSync(buffer);
      } else if (encoding.includes('deflate')) {
        buffer = zlib.inflateSync(buffer);
      }
      
      htmlText = buffer.toString('utf8');
    } catch (decompressionError) {
      console.error('Failed to decompress article response:', decompressionError);
      // Fallback: try parsing as string directly
      htmlText = Buffer.from(response.data).toString('utf8');
    }

    // Parse HTML with JSDOM
    const dom = new JSDOM(htmlText, {
      url: url,
    });

    // Clean up known cookie banners and modals before parsing
    const elementsToRemove = [
      '#cookie-law-info-bar',
      '#cookie-law-info-again',
      '#cliSettingsPopup',
      '.cookie-banner',
      '.cli-modal',
      '.cc-window',
      '#cookie-notice'
    ];
    elementsToRemove.forEach(selector => {
      dom.window.document.querySelectorAll(selector).forEach(el => el.remove());
    });

    // Use Readability to extract the main content
    const reader = new Readability(dom.window.document);
    const article = reader.parse();

    if (!article) {
      return res.status(422).json({
        message: 'Unable to extract readable content from this article. The page may not contain article content or may be behind a paywall.'
      });
    }

    // Clean up the DOM
    dom.window.close();

    // Return the parsed article content
    res.json({
      title: article.title,
      content: article.content,
      textContent: article.textContent,
      length: article.length,
      excerpt: article.excerpt,
      byline: article.byline,
      dir: article.dir,
      siteName: article.siteName,
      lang: article.lang,
    });

  } catch (error) {
    console.error('Error fetching article:', error);

    // Import axios dynamically to check for axios errors
    const { default: axios } = await import('axios');

    // Handle specific error types
    if (axios.isAxiosError(error)) {
      if (error.code === 'ENOTFOUND') {
        return res.status(404).json({ message: 'Article URL not found' });
      }
      if (error.code === 'ECONNABORTED') {
        return res.status(408).json({ message: 'Request timeout - the article took too long to load' });
      }
      if (error.response?.status === 403) {
        return res.status(403).json({
          message: 'Access denied - the website may be blocking automated requests. Try reading the article directly on the source website.',
          url: url
        });
      }
      if (error.response?.status === 404) {
        return res.status(404).json({ message: 'Article not found at the provided URL' });
      }
      if (error.response?.status === 429) {
        return res.status(429).json({ message: 'Rate limited - too many requests to this website' });
      }
      if (error.response?.status && error.response.status >= 500) {
        return res.status(502).json({ message: 'The article website is currently unavailable' });
      }
    }

    // Generic error response
    res.status(500).json({
      message: 'Failed to fetch article content. Please check the URL and try again.'
    });
  }
}

async function handleDatabaseEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  const { action: queryAction } = req.query;

  switch (queryAction) {
    case 'ping':
      return handlePing(req, res);
    case 'check':
      return handleCheckDb(req, res);
    case 'init':
      return handleInitDb(req, res);
    case 'test':
      return handleTestDb(req, res);
    case 'test-steps':
      return handleTestDbSteps(req, res);
    case 'initialize-sources':
      return handleInitializeSources(req, res);
    case 'remove-test-source':
      return handleRemoveTestSource(req, res);
    default:
      return res.status(400).json({
        error: 'Invalid action',
        availableActions: ['ping', 'check', 'init', 'test', 'test-steps', 'initialize-sources', 'remove-test-source']
      });
  }
}

// Ping functionality
async function handlePing(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  res.json({
    message: 'API is working!',
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development'
  });
}

// Check database functionality
async function handleCheckDb(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    console.log('Starting database check...');

    if (!process.env.DATABASE_URL) {
      return res.status(500).json({
        error: 'DATABASE_URL environment variable is required'
      });
    }

    // Import modules dynamically
    const { drizzle } = await import('drizzle-orm/neon-serverless');
    const { Pool } = await import('@neondatabase/serverless');
    const { sql } = await import('drizzle-orm');

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool);

    // Test basic connectivity
    const result = await db.execute(sql`SELECT NOW() as current_time`);
    const currentTime = result.rows[0]?.current_time;

    // Check table existence
    const tableCheck = await db.execute(sql`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
      AND table_name IN ('articles', 'bookmarks', 'rss_sources', 'vulnerabilities')
      ORDER BY table_name
    `);

    const existingTables = tableCheck.rows.map(row => row.table_name);
    const expectedTables = ['articles', 'bookmarks', 'rss_sources', 'vulnerabilities'];
    const missingTables = expectedTables.filter(table => !existingTables.includes(table));

    // Count records in each existing table
    const tableCounts: Record<string, number> = {};
    for (const table of existingTables) {
      try {
        const countResult = await db.execute(sql.raw(`SELECT COUNT(*) as count FROM ${table}`));
        tableCounts[table as string] = parseInt(countResult.rows[0]?.count as string || '0');
      } catch (error) {
        tableCounts[table as string] = -1; // Error counting
      }
    }

    res.json({
      status: 'success',
      database: {
        connected: true,
        currentTime,
        url: process.env.DATABASE_URL ? `${process.env.DATABASE_URL.split('@')[1]?.split('/')[0] || 'hidden'}` : null
      },
      tables: {
        existing: existingTables,
        missing: missingTables,
        counts: tableCounts
      },
      recommendations: missingTables.length > 0 ? [
        'Run database initialization to create missing tables',
        'Check that your database schema is up to date'
      ] : [
        'Database appears to be properly configured'
      ]
    });

  } catch (error) {
    console.error("Database check failed:", error);
    res.status(500).json({
      status: 'error',
      error: error instanceof Error ? error.message : 'Unknown database error',
      database: {
        connected: false
      }
    });
  }
}

// Initialize database functionality
async function handleInitDb(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    console.log('Starting database initialization...');

    if (!process.env.DATABASE_URL) {
      return res.status(500).json({
        error: 'DATABASE_URL environment variable is required'
      });
    }

    // Import modules dynamically
    const { drizzle } = await import('drizzle-orm/neon-serverless');
    const { Pool } = await import('@neondatabase/serverless');
    const { sql } = await import('drizzle-orm');

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool);

    console.log('Creating tables...');

    // Create articles table
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS articles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        title TEXT NOT NULL,
        summary TEXT,
        url TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL,
        source_icon TEXT,
        published_at TIMESTAMP WITH TIME ZONE NOT NULL,
        threat_level TEXT NOT NULL DEFAULT 'MEDIUM',
        tags TEXT[] DEFAULT '{}',
        read_time INTEGER DEFAULT 5,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )
    `);
    console.log('Articles table created/verified');

    // Create bookmarks table
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS bookmarks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        article_id UUID NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )
    `);
    console.log('Bookmarks table created/verified');

    // Create rss_sources table
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS rss_sources (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL UNIQUE,
        url TEXT NOT NULL UNIQUE,
        icon TEXT,
        color TEXT,
        is_active BOOLEAN DEFAULT true,
        last_fetched TIMESTAMP WITH TIME ZONE
      )
    `);
    console.log('RSS sources table created/verified');

    // Create vulnerabilities table
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS vulnerabilities (
        id TEXT PRIMARY KEY,
        description TEXT NOT NULL,
        published_date TIMESTAMP WITH TIME ZONE NOT NULL,
        last_modified_date TIMESTAMP WITH TIME ZONE NOT NULL,
        vuln_status TEXT NOT NULL,
        cvss_v3_score TEXT,
        cvss_v3_severity TEXT,
        cvss_v2_score TEXT,
        cvss_v2_severity TEXT,
        weaknesses TEXT[] DEFAULT '{}',
        reference_urls JSONB DEFAULT '[]'::jsonb,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      )
    `);
    console.log('Vulnerabilities table created/verified');

    // Create user_source_preferences table
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS user_source_preferences (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source_id UUID NOT NULL REFERENCES rss_sources(id) ON DELETE CASCADE,
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        UNIQUE(user_id, source_id)
      )
    `);
    console.log('User source preferences table created/verified');

    // Create indexes for better performance
    console.log('Creating indexes...');

    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_articles_source ON articles(source)
    `);

    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_articles_published_at ON articles(published_at DESC)
    `);

    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_articles_threat_level ON articles(threat_level)
    `);

    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_bookmarks_article_id ON bookmarks(article_id)
    `);

    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_vulnerabilities_severity ON vulnerabilities(cvss_v3_severity)
    `);

    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_vulnerabilities_modified ON vulnerabilities(last_modified_date DESC)
    `);

    // Create indexes for user_source_preferences
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_user_source_preferences_user_id ON user_source_preferences(user_id)
    `);
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_user_source_preferences_source_id ON user_source_preferences(source_id)
    `);
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_user_source_preferences_active ON user_source_preferences(is_active)
    `);

    console.log('Database initialization completed successfully');

    res.json({
      message: 'Database initialized successfully',
      tables: ['articles', 'bookmarks', 'rss_sources', 'vulnerabilities', 'user_source_preferences'],
      indexes: [
        'idx_articles_source',
        'idx_articles_published_at',
        'idx_articles_threat_level',
        'idx_bookmarks_article_id',
        'idx_vulnerabilities_severity',
        'idx_vulnerabilities_modified',
        'idx_user_source_preferences_user_id',
        'idx_user_source_preferences_source_id',
        'idx_user_source_preferences_active'
      ],
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    console.error("Database initialization failed:", error);
    res.status(500).json({
      message: "Failed to initialize database",
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}

async function handleRemoveTestSource(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    if (!process.env.DATABASE_URL) {
      return res.status(500).json({
        error: 'DATABASE_URL environment variable is required'
      });
    }

    // Import modules dynamically
    const { drizzle } = await import('drizzle-orm/neon-serverless');
    const { Pool } = await import('@neondatabase/serverless');
    const { sql } = await import('drizzle-orm');

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool);

    // Remove any source with "Test" in the name
    const result = await db.execute(sql`
      DELETE FROM rss_sources 
      WHERE name ILIKE '%test%' OR url ILIKE '%test%'
    `);

    res.json({
      message: `Successfully removed ${result.rowCount || 0} test sources`,
      removedCount: result.rowCount || 0
    });

  } catch (error) {
    console.error("Error removing test sources:", error);
    res.status(500).json({
      message: "Failed to remove test sources",
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}

// Test database functionality
async function handleTestDb(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    if (!process.env.DATABASE_URL) {
      return res.status(500).json({
        error: 'DATABASE_URL environment variable is required'
      });
    }

    // Import modules dynamically
    const { drizzle } = await import('drizzle-orm/neon-serverless');
    const { Pool } = await import('@neondatabase/serverless');
    const { sql } = await import('drizzle-orm');

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool);

    // Test database connection
    const result = await db.execute(sql`SELECT 'Database connection successful' as message, NOW() as timestamp`);

    res.json({
      status: 'success',
      message: result.rows[0]?.message,
      timestamp: result.rows[0]?.timestamp,
      database_url_configured: !!process.env.DATABASE_URL
    });

  } catch (error) {
    console.error("Database test failed:", error);
    res.status(500).json({
      status: 'error',
      message: "Database connection failed",
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}

// Test database steps functionality
async function handleTestDbSteps(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  const steps: Array<{ step: string; status: string; message?: string; error?: string }> = [];

  try {
    // Step 1: Check environment variable
    steps.push({
      step: 'Environment Check',
      status: process.env.DATABASE_URL ? 'success' : 'failed',
      message: process.env.DATABASE_URL ? 'DATABASE_URL is configured' : 'DATABASE_URL is missing'
    });

    if (!process.env.DATABASE_URL) {
      return res.status(500).json({ steps });
    }

    // Step 2: Import modules
    try {
      await import('drizzle-orm/neon-serverless');
      await import('@neondatabase/serverless');
      await import('drizzle-orm');
      steps.push({
        step: 'Module Import',
        status: 'success',
        message: 'All required modules imported successfully'
      });
    } catch (error) {
      steps.push({
        step: 'Module Import',
        status: 'failed',
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      return res.status(500).json({ steps });
    }

    // Step 3: Create connection
    const { drizzle } = await import('drizzle-orm/neon-serverless');
    const { Pool } = await import('@neondatabase/serverless');
    const { sql } = await import('drizzle-orm');

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool);

    steps.push({
      step: 'Connection Setup',
      status: 'success',
      message: 'Database connection pool created'
    });

    // Step 4: Test query
    try {
      const result = await db.execute(sql`SELECT NOW() as current_time, version() as db_version`);
      steps.push({
        step: 'Database Query',
        status: 'success',
        message: `Query successful at ${result.rows[0]?.current_time}`
      });
    } catch (error) {
      steps.push({
        step: 'Database Query',
        status: 'failed',
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      return res.status(500).json({ steps });
    }

    res.json({
      status: 'success',
      message: 'All database tests passed',
      steps
    });

  } catch (error) {
    steps.push({
      step: 'Unexpected Error',
      status: 'failed',
      error: error instanceof Error ? error.message : 'Unknown error'
    });

    res.status(500).json({
      status: 'error',
      message: 'Database test failed',
      steps
    });
  }
}

// Initialize sources functionality
async function handleInitializeSources(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    if (!process.env.DATABASE_URL) {
      return res.status(500).json({
        error: 'DATABASE_URL environment variable is required'
      });
    }

    // Import modules dynamically
    const { drizzle } = await import('drizzle-orm/neon-serverless');
    const { Pool } = await import('@neondatabase/serverless');
    const { sql } = await import('drizzle-orm');

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const db = drizzle(pool);

    const defaultSources = [
      {
        name: "Bleeping Computer",
        url: "https://www.bleepingcomputer.com/feed/",
        icon: "fas fa-exclamation",
        color: "#ef4444"
      },
      {
        name: "The Hacker News",
        url: "https://feeds.feedburner.com/TheHackersNews",
        icon: "fas fa-user-secret",
        color: "#f97316"
      },
      {
        name: "Dark Reading",
        url: "https://www.darkreading.com/rss_simple.asp",
        icon: "fas fa-eye",
        color: "#8b5cf6"
      },
      {
        name: "CrowdStrike Blog",
        url: "https://www.crowdstrike.com/blog/feed/",
        icon: "fas fa-crow",
        color: "#dc2626"
      },
      {
        name: "Unit 42",
        url: "https://unit42.paloaltonetworks.com/feed/",
        icon: "fas fa-shield-virus",
        color: "#2563eb"
      },
      {
        name: "The DFIR Report",
        url: "https://thedfirreport.com/feed/",
        icon: "fas fa-search",
        color: "#16a34a"
      }
    ];

    let insertedCount = 0;
    const errors: string[] = [];

    for (const source of defaultSources) {
      try {
        await db.execute(sql`
          INSERT INTO rss_sources (name, url, icon, color, is_active)
          VALUES (${source.name}, ${source.url}, ${source.icon}, ${source.color}, true)
          ON CONFLICT (name) DO NOTHING
        `);
        insertedCount++;
      } catch (error) {
        errors.push(`Failed to insert ${source.name}: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }

    res.json({
      message: `Successfully initialized ${insertedCount} RSS sources`,
      sourcesInitialized: insertedCount,
      totalSources: defaultSources.length,
      errors: errors.length > 0 ? errors : undefined
    });
  } catch (error) {
    console.error('Initialize sources error:', error);
    res.status(500).json({ error: 'Failed to initialize sources' });
  }
}

async function handleUserOnboardingEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  // Check authentication
  const userId = getUserIdFromRequest(req);
  if (!userId) {
    return res.status(401).json({ message: 'Unauthorized' });
  }

  // Initialize storage
  const { PostgresStorage } = await import('../server/postgres-storage.js');
  const storage = new PostgresStorage();

  if (req.method === 'POST') {
    try {
      const { role, topics, sourceIds, emailWeeklyDigest } = req.body;
      console.log('Onboarding submission received:', { userId, role, topics, sourceIds, emailWeeklyDigest });

      // Validate input
      if (!role || !Array.isArray(topics) || !Array.isArray(sourceIds)) {
        console.error('Invalid onboarding data:', { role, topics, sourceIds });
        return res.status(400).json({ message: 'Invalid onboarding data' });
      }

      // Update user profile with role and topics
      console.log('Updating user onboarding...');
      const updatedUser = await storage.updateUserOnboarding(userId, { role, topics });
      console.log('User onboarding updated:', updatedUser);

      // Handle source preferences
      // First, clear existing preferences for this user (if any)
      console.log('Getting existing preferences...');
      const existingPrefs = await storage.getUserSourcePreferences(userId);
      console.log('Existing preferences:', existingPrefs);

      for (const pref of existingPrefs) {
        await storage.deleteUserSourcePreference(userId, pref.sourceId);
      }

      // Add new source preferences
      console.log('Creating new source preferences...');
      const preferencePromises = sourceIds.map((sourceId: string) =>
        storage.createUserSourcePreference({
          userId,
          sourceId,
          isActive: true
        })
      );

      await Promise.all(preferencePromises);
      console.log('Source preferences created successfully');

      // Save email weekly digest preference
      if (emailWeeklyDigest !== undefined) {
        console.log('Saving email weekly digest preference:', emailWeeklyDigest);
        const existingUserPrefs = await storage.getUserPreferences(userId);

        if (existingUserPrefs) {
          // Update existing preferences
          await storage.updateUserPreferences(userId, {
            emailWeeklyDigest: emailWeeklyDigest
          });
          console.log('Updated existing user preferences with emailWeeklyDigest');
        } else {
          // Create new preferences
          await storage.createUserPreferences({
            userId,
            emailWeeklyDigest: emailWeeklyDigest,
            autoExtractIOCs: true,
            autoEnrichIOCs: false,
            hiddenIOCTypes: [],
            emailWatchlistAlerts: false
          });
          console.log('Created new user preferences with emailWeeklyDigest');
        }
      }

      return res.status(200).json({
        message: 'Onboarding completed successfully',
        user: updatedUser
      });

    } catch (error) {
      console.error('Error in onboarding:', error);
      return res.status(500).json({
        message: 'Failed to complete onboarding',
        error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }

  return res.status(405).json({ message: 'Method not allowed' });
}



async function handleIndexNowEndpoint(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    const { submitUrl } = await import('../server/services/indexnow.js');
    const { urls } = req.body || {};
    const urlsToSubmit = urls || ['https://www.whatcyber.com/'];

    await submitUrl(urlsToSubmit);

    res.json({ message: 'IndexNow submission triggered successfully' });
  } catch (error) {
    console.error('IndexNow submission error:', error);
    res.status(500).json({
      message: 'Failed to submit to IndexNow',
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}

async function handleKevEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  const { pathname } = new URL(req.url!, `https://${req.headers.host}`);
  const method = req.method;

  // Initialize storage
  let storage;
  if (process.env.DATABASE_URL) {
    const { PostgresStorage } = await import('../server/postgres-storage.js');
    storage = new PostgresStorage();
  } else {
    // Fallback for when DB not configured (should not happen for KEV ideally)
    return res.status(500).json({ error: 'Database required for KEV' });
  }

  // GET /api/cron/fetch-kev
  if (pathname === '/api/cron/fetch-kev' && method === 'GET') {
    try {
      const { fetchCisaKevData } = await import('../server/services/cisa-service.js');
      const result = await fetchCisaKevData(storage);
      return res.json(result);
    } catch (error) {
      console.error('CRITICAL ERROR in KEV cron:', error);
      if (error instanceof Error) {
        console.error('Error name:', error.name);
        console.error('Error message:', error.message);
        console.error('Error stack:', error.stack);
      }
      return res.status(500).json({
        error: 'Failed to fetch KEV data',
        details: error instanceof Error ? error.message : String(error)
      });
    }
  }

  // GET /api/kev
  if ((pathname === '/api/kev' || pathname === '/api/kev/') && method === 'GET') {
    try {
      const page = parseListPage(req.query.page);
      const limit = parseListLimit(req.query.limit, 50);
      const offset = (page - 1) * limit;
      const vendorProject = req.query.vendorProject as string;
      const knownRansomwareCampaignUse = req.query.knownRansomwareCampaignUse as string;
      const sort = req.query.sort as string; // 'newest' | 'oldest'

      const kevs = await storage.getKnownExploitedVulnerabilities({
        limit,
        offset,
        vendorProject,
        knownRansomwareCampaignUse,
        sort
      });

      // Get vendor stats for filter options (only on first page or separate endpoint? keeping here for simplicity)
      // Actually, let's make a separate endpoint for vendors if needed, but for now client might want it.
      // But query might be heavy. Let's add a specific endpoint for metadata or include it if requested.
      // For now, just return the list.

      const total = await storage.countKnownExploitedVulnerabilities({ vendorProject, knownRansomwareCampaignUse });

      // KEV changes once a day; repeats come from the CDN instead of waking the database.
      res.setHeader('Cache-Control', LIST_CACHE);
      return res.json({
        data: kevs,
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      });
    } catch (error) {
      console.error('Error fetching KEVs:', error);
      return res.status(500).json({ error: 'Failed to fetch KEVs' });
    }
  }

  // GET /api/kev/vendors
  if ((pathname === '/api/kev/vendors' || pathname === '/api/kev/vendors/') && method === 'GET') {
    try {
      const vendors = await storage.getKevVendors();
      res.setHeader('Cache-Control', LIST_CACHE);
      return res.json(vendors);
    } catch (error) {
      console.error('Error fetching KEV vendors:', error);
      return res.status(500).json({ error: 'Failed to fetch KEV vendors' });
    }
  }

  // GET /api/kev/catalog and /api/kev/exposure (KEV exposure checker, WHA-29). They sit before
  // /api/kev/:cveId, which would otherwise take them for a CVE ID.
  if ((pathname === '/api/kev/catalog' || pathname === '/api/kev/catalog/') && method === 'GET') {
    try {
      res.setHeader('Cache-Control', EXPOSURE_CACHE);
      return res.json(await kevCatalogResponse(storage));
    } catch (error) {
      console.error('Error fetching KEV catalog:', error);
      return res.status(500).json({ error: 'Failed to fetch KEV catalog' });
    }
  }
  if ((pathname === '/api/kev/exposure' || pathname === '/api/kev/exposure/') && method === 'GET') {
    try {
      const result = await kevExposureResponse(storage, req.query.item);
      if (result.status === 200) res.setHeader('Cache-Control', EXPOSURE_CACHE);
      return res.status(result.status).json(result.body);
    } catch (error) {
      console.error('Error fetching KEV exposure:', error);
      return res.status(500).json({ error: 'Failed to fetch KEV exposure' });
    }
  }

  // GET /api/kev/:cveId
  const singleCveMatch =pathname.match(/^\/api\/kev\/([\w-]+(?:-[\w-]+)*)\/?$/);
  if (singleCveMatch && singleCveMatch[1] && method === 'GET') {
    try {
      const cveId = singleCveMatch[1];
      console.log(`Fetching KEV details for: ${cveId}`);

      const kev = await storage.getKnownExploitedVulnerability(cveId);

      // Fetch NVD data
      let nvd = null;
      try {
        nvd = await storage.getCVE(cveId);
      } catch (err) {
        console.error(`Error fetching NVD data for ${cveId}:`, err);
      }

      if (!kev && !nvd) {
        console.log(`Neither KEV nor NVD entry found for: ${cveId}`);
        return res.status(404).json({ error: 'Vulnerability not found' });
      }

      return res.json({ kev: kev || null, nvd });
    } catch (error) {
      console.error('Error fetching KEV entry:', error);
      return res.status(500).json({ error: 'Failed to fetch KEV entry' });
    }
  }

  // GET /api/kev/:cveId/related-articles
  const relatedArticlesMatch = pathname.match(/^\/api\/kev\/([\w-]+(?:-[\w-]+)*)\/related-articles\/?$/);
  if (relatedArticlesMatch && relatedArticlesMatch[1] && method === 'GET') {
    try {
      const cveId = relatedArticlesMatch[1].toUpperCase();
      const limit = parseListLimit(req.query.limit, 10);

      // Articles that name the CVE come first, for any CVE, KEV or not.
      const mentioned = await getArticlesMentioningCve(cveId, limit);

      // KEV entries also get keyword matches on product and vendor to fill the list.
      let related: any[] = [];
      if (mentioned.length < limit) {
        const kev = await storage.getKnownExploitedVulnerability(cveId);
        if (kev) {
          related = await storage.getRelatedArticlesForKev({
            cveID: kev.cveID,
            product: kev.product,
            vendor: kev.vendorProject,
            vulnerabilityName: kev.vulnerabilityName,
            limit
          });
        }
      }

      res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=3600');
      return res.json(mergeRelatedNews(mentioned, related, limit));
    } catch (error) {
      console.error('Error fetching related articles for KEV:', error);
      return res.status(500).json({ error: 'Failed to fetch related articles' });
    }
  }

  // GET /api/kev/:cveId/actors
  // Threat actors named in the news articles that name this CVE. It is an inference from shared
  // articles, not a confirmed attribution, and the page says so.
  const cveActorsMatch = pathname.match(/^\/api\/kev\/([\w-]+(?:-[\w-]+)*)\/actors\/?$/);
  if (cveActorsMatch && cveActorsMatch[1] && method === 'GET') {
    try {
      const cveId = cveActorsMatch[1].toUpperCase();
      const db = await getDb();
      const { threatGroups, articleThreatGroups, articleCves } = await import('../shared/schema.js');
      const { eq, desc, sql } = await import('drizzle-orm');

      const mentions = sql<number>`count(distinct ${articleCves.articleUrl})::int`;
      const rows = await db
        .select({
          id: threatGroups.id,
          slug: threatGroups.slug,
          name: threatGroups.name,
          mentions,
        })
        .from(articleCves)
        .innerJoin(articleThreatGroups, eq(articleThreatGroups.articleId, articleCves.articleId))
        .innerJoin(threatGroups, eq(threatGroups.id, articleThreatGroups.threatGroupId))
        .where(eq(articleCves.cveId, cveId))
        .groupBy(threatGroups.id, threatGroups.slug, threatGroups.name)
        .orderBy(desc(mentions), threatGroups.name)
        .limit(8);

      res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=3600');
      return res.json(rows);
    } catch (error) {
      console.error('Error fetching actors for CVE:', error);
      return res.status(500).json({ error: 'Failed to fetch actors' });
    }
  }

  return res.status(404).json({ error: 'Endpoint not found' });
}

// GET /api/hubs/vendors, /api/hubs/vendors/:slug, /api/hubs/cwe, /api/hubs/cwe/:id
// The same data the server-rendered vendor and CWE pages are built from (server/services/hub-data.ts).
/** Daily cron (WHA-27): builds the Patch Tuesday snapshots that are missing or still inside their refresh window. */
async function handlePatchTuesdayCron(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    const { neon } = await import('@neondatabase/serverless');
    const { refreshPatchTuesday } = await import('../server/services/patch-tuesday.js');
    const result = await refreshPatchTuesday(neon(process.env.DATABASE_URL) as any);
    if (result.failed.length) console.error('[patch-tuesday] failed', result.failed);
    return res.json(result);
  } catch (error) {
    console.error('[patch-tuesday] cron error:', error);
    return res.status(500).json({ error: 'Failed to refresh Patch Tuesday reports' });
  }
}

async function handleHubEndpoints(req: VercelRequest, res: VercelResponse) {
  const { pathname } = new URL(req.url!, `https://${req.headers.host}`);
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    const { neon } = await import('@neondatabase/serverless');
    const hubs = await import('../server/services/hub-data.js');
    const query: any = neon(process.env.DATABASE_URL);
    // Daily cron: recompute the top vendors and CWEs (vercel.json "crons").
    if (pathname === '/api/cron/refresh-hub-stats') {
      // Vercel sends "Authorization: Bearer <CRON_SECRET>" when that variable is set on the project.
      if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      // The refresh scans the whole table, so a repeat call within a few hours does nothing.
      const last = (await query`SELECT max(updated_at) AS at FROM vendor_stats`)[0]?.at;
      if (last && Date.now() - new Date(last).getTime() < 6 * 60 * 60 * 1000) {
        return res.json({ skipped: true, reason: 'refreshed recently', last });
      }
      const refreshed = await hubs.refreshHubStats(query);
      // The CVE pages read which hubs exist from R2.
      await publishSafely('hub lists', async () => publishHubs(await hubs.getVendorIndex(query), await hubs.getCweIndex(query)));
      // And the pages themselves are served from there.
      await publishSafely('pages', () => publishPages(query));
      await publishSafely('dashboard', () => publishDashboard(getSharedDb() as any));
      return res.json(refreshed);
    }

    const parts = pathname.replace(/^\/api\/hubs\//, '').replace(/\/+$/, '').split('/');
    const [kind, id, third] = parts;

    let result: unknown = null;
    if (kind === 'products' && id && third) {
      result = await hubs.getProductHub(query, id.toLowerCase(), third.toLowerCase());
      if (result === null) return res.status(404).json({ error: 'Not found' });
      res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
      return res.json(result);
    }
    if (kind === 'vendors' && !id) result = await hubs.getVendorIndex(query);
    else if (kind === 'vendors' && id) result = await hubs.getVendorHub(query, id.toLowerCase());
    else if (kind === 'kev-reports' && !id) result = await (await import('../server/services/kev-report.js')).getKevReportIndex(query);
    else if (kind === 'kev-report' && id && /^\d{4}-\d{2}$/.test(id)) result = await (await import('../server/services/kev-report.js')).getKevReport(query, id);
    else if (kind === 'patch-tuesday-reports' && !id) result = await (await import('../server/services/patch-tuesday.js')).readPatchTuesdayIndex();
    else if (kind === 'patch-tuesday-report' && id && /^\d{4}-\d{2}$/.test(id)) result = await (await import('../server/services/patch-tuesday.js')).readPatchTuesdayReport(id);
    else if (kind === 'ransomware-groups' && !id) result = await (await import('../server/services/ransomware-hub.js')).getRansomwareHub(query);
    else if (kind === 'cwe' && !id) result = await hubs.getCweIndex(query);
    else if (kind === 'cwe' && id && /^CWE-\d{1,5}$/i.test(id)) result = await hubs.getCweHub(query, id.toUpperCase());
    else return res.status(404).json({ error: 'Endpoint not found' });

    if (result === null) return res.status(404).json({ error: 'Not found' });
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    return res.json(result);
  } catch (error) {
    console.error('Error fetching hub data:', error);
    return res.status(500).json({ error: 'Failed to fetch hub data' });
  }
}

async function handleThreatGroupsEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  const { pathname } = new URL(req.url!, `https://${req.headers.host}`);
  const method = req.method;

  if (method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    const db = await getDb();
    const { threatGroups } = await import('../shared/schema.js');
    const { desc, ilike, or, sql } = await import('drizzle-orm');

    // GET /api/threat-groups/:id
    const idMatch = pathname.match(/\/api\/threat-groups\/([a-zA-Z0-9-]+)\/?$/);
    if (idMatch && idMatch[1] && idMatch[1] !== 'search') {
      // Reached only when the published copy could not be read (snapshotApiResponse answers first).
      const { neon } = await import('@neondatabase/serverless');
      const actor = await loadActorDetail(neon(process.env.DATABASE_URL!) as any, idMatch[1]);
      if (!actor) return res.status(404).json({ message: 'Threat group not found' });

      res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
      // The written profile (WHA-20). Decided here so unreviewed drafts never reach production.
      return res.json({ ...actor, profile: publishedProfile(actor.slug, showDrafts(process.env.VERCEL_ENV)) });
    }

    // GET /api/threat-groups (List/Search)
    if (pathname === '/api/threat-groups' || pathname === '/api/threat-groups/') {
      const page = parseListPage(req.query.page);
      const limit = parseListLimit(req.query.limit, 20);
      const offset = (page - 1) * limit;
      const search = req.query.search as string;

      let conditions = undefined;
      if (search) {
        const searchVal = `%${search}%`;
        conditions = or(
          ilike(threatGroups.name, searchVal),
          sql`${threatGroups.aliases}::text ILIKE ${searchVal}`
        );
      }

      const groups = await db
        .select()
        .from(threatGroups)
        .where(conditions)
        .orderBy(desc(threatGroups.lastUpdated), threatGroups.name)
        .limit(limit)
        .offset(offset);

      const totalResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(threatGroups)
        .where(conditions);
      const total = Number(totalResult[0].count);

      return res.json({
        data: groups,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        }
      });
    }

    return res.status(404).json({ message: 'Endpoint not found' });
  } catch (error) {
    console.error('Error in threat groups API:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function handleWeeklyDigestCronEndpoint(req: VercelRequest, res: VercelResponse, action: string) {
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  try {
    // Import digest service dynamically
    const { digestService } = await import('../server/services/digest-service.js');
    console.log('Triggering weekly digest generation via cron...');
    const result = await digestService.generateWeeklyDigest();

    return res.json({
      success: true,
      message: 'Weekly digest generation completed',
      result
    });
  } catch (error) {
    console.error('Error in weekly digest cron:', error);
    return res.status(500).json({
      error: 'Failed to generate weekly digest',
      details: error instanceof Error ? error.message : String(error)
    });
  }
}


async function handleWhatCyberRssEndpoint(req: VercelRequest, res: VercelResponse) {
  try {
    const { createClient } = await import('@sanity/client');
    const { default: imageUrlBuilder } = await import('@sanity/image-url');

    const client = createClient({
      projectId: "0odjb7zx",
      dataset: "production",
      useCdn: true, // set to `false` to bypass the edge cache
      apiVersion: "2024-01-01",
    });

    const builder = imageUrlBuilder(client);
    const urlFor = (source: any) => builder.image(source);

    // Fetch posts
    const query = `*[_type == "post"] | order(publishedAt desc) {
      title,
      "slug": slug.current,
      publishedAt,
      excerpt,
      "author": author->name,
      mainImage
    }`;

    const posts = await client.fetch(query);
    console.log(`WhatCyber RSS: Fetched ${posts.length} posts from Sanity`);

    // Helper to escape XML special chars
    const escapeXml = (unsafe: string) => {
      return unsafe.replace(/[<>&'"]/g, (c) => {
        switch (c) {
          case '<': return '&lt;';
          case '>': return '&gt;';
          case '&': return '&amp;';
          case '\'': return '&apos;';
          case '"': return '&quot;';
          default: return c;
        }
      });
    };

    // Generate RSS XML
    const rssItems = posts.map((post: any) => {
      const postUrl = `https://www.whatcyber.com/blog/${post.slug}`;
      let imageUrl = post.mainImage ? urlFor(post.mainImage).width(800).url() : '';

      // Escape URL for XML attribute
      if (imageUrl) {
        imageUrl = escapeXml(imageUrl);
      }

      // Use CDATA for text content to avoid parsing issues, but still safer to basic escape the CDATA closing tag if it exists (very rare)
      const safeTitle = (post.title || '').replace(/]]>/g, ']]]]><![CDATA[>');
      const safeDescription = (post.excerpt || '').replace(/]]>/g, ']]]]><![CDATA[>');
      const safeAuthor = (post.author || '').replace(/]]>/g, ']]]]><![CDATA[>');

      // URL needs to be just text, already safe if it's a slug but good to be careful
      const safeUrl = (postUrl || '').replace(/[<>"']/g, ''); // URLs shouldn't have these chars

      return `
    <item>
      <title><![CDATA[${safeTitle}]]></title>
      <link>${safeUrl}</link>
      <guid>${safeUrl}</guid>
      <pubDate>${new Date(post.publishedAt).toUTCString()}</pubDate>
      <description><![CDATA[${safeDescription}]]></description>
      ${safeAuthor ? `<dc:creator><![CDATA[${safeAuthor}]]></dc:creator>` : ''}
      ${imageUrl ? `<media:content url="${imageUrl}" medium="image" />` : ''}
    </item>`;
    }).join('');

    const rssXml = `<?xml version="1.0" encoding="UTF-8" ?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>WhatCyber Blog</title>
    <link>https://www.whatcyber.com/blog</link>
    <description>Latest insights and updates from WhatCyber</description>
    <language>en-us</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <atom:link href="https://www.whatcyber.com/api/rss/whatcyber" rel="self" type="application/rss+xml" />
    ${rssItems}
  </channel>
</rss>`;

    // Log the generated XML for debugging
    console.log('Generated WhatCyber RSS XML:', rssXml);

    res.setHeader('Content-Type', 'application/xml');
    res.send(rssXml);

  } catch (error) {
    console.error('Error generating WhatCyber RSS:', error);
    res.status(500).send('Error generating RSS feed');
  }
}



// Follows (WHA-80): GET /api/follows lists them, POST adds one ({ type, target }),
// DELETE /api/follows/:id removes one. Signed-in users only. Each call works on one project
// (WHA-83): `project` in the query string or the POST body, or the user's default project.
async function handleFollowEndpoints(req: VercelRequest, res: VercelResponse, pathname: string) {
  const userId = getUserIdFromRequest(req);
  if (!userId) {
    return res.status(401).json({ error: 'Sign in to follow threat actors, KEV and topics.' });
  }
  res.setHeader('Cache-Control', 'no-store');
  const db = getSharedDb() as any;
  const id = pathname.replace(/^\/api\/follows\/?/, '').replace(/\/$/, '');

  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    // Search does not depend on a project; everything else does. Reading needs view access to the
    // project, changing its follows the contributor role (WHA-87).
    const project = id === 'search' ? null : await resolveProject(db, userId, body.project ?? req.query.project, req.method === 'GET' ? 'project:view' : 'project:edit');
    if (!id && req.method === 'GET') {
      const plan = FOLLOW_PLANS[planFor(userId)];
      return res.status(200).json({ project, follows: await listFollows(db, project!.id), max: plan.total, maxTechnology: plan.technology });
    }
    // Vendor and product picker (WHA-79).
    if (id === 'search' && req.method === 'GET') {
      return res.status(200).json({ results: await searchCatalog(db, String(req.query.q ?? '')) });
    }
    // Watchlist keywords that name a vendor, and turning one into a vendor follow (WHA-79).
    if (id === 'keyword-matches' && req.method === 'GET') {
      return res.status(200).json({ matches: await keywordVendorMatches(db, userId, project!.id) });
    }
    if (id === 'convert' && req.method === 'POST') {
      return res.status(201).json({ follow: await convertKeyword(db, userId, project!.id, body.keywordId) });
    }
    // Importing technology from an SBOM, CPE list or CSV (WHA-89): review first, then save.
    if (id === 'import' && req.method === 'POST') {
      return res.status(200).json(await previewImport(db, userId, project!.id, body.file));
    }
    if (id === 'import/apply' && req.method === 'POST') {
      return res.status(200).json(await applyImport(db, userId, project!.id, { mode: body.mode, targets: body.targets }));
    }
    if (!id && req.method === 'POST') {
      const { follow, created } = await addFollow(db, userId, project!.id, { type: body.type, target: body.target, vendor: body.vendor, product: body.product });
      return res.status(created ? 201 : 200).json({ follow });
    }
    if (id && req.method === 'DELETE') {
      return (await removeFollow(db, project!.id, id))
        ? res.status(204).end()
        : res.status(404).json({ error: 'No such follow.' });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    if (error instanceof FollowError || error instanceof ProjectError) return res.status(error.status).json({ error: error.message });
    console.error('Error handling follows:', error);
    return res.status(500).json({ error: 'Could not update your follows. Please try again.' });
  }
}

// Reports of a project (WHA-90): GET /api/projects/:id/reports lists them with the settings,
// GET /api/projects/:id/reports/:reportId returns one, PUT /api/projects/:id/reports
// ({ daily, weekly, timezone }) changes the settings. scripts/run_reports.ts makes the reports.
//
// Automations of a project (WHA-95), when-if-then rules that notify a channel: GET lists them with the
// plan limits, POST creates one ({ name, definition }), PATCH /:automationId changes it ({ name, enabled,
// definition }), DELETE removes it, POST /preview ({ definition }) is the dry-run over the last 7 days,
// GET /history lists what they did (?automation= for one). Viewing needs project:view; changing needs
// project:manage. scripts/run_automations.ts runs them.
//
// Projects (WHA-83): GET /api/projects lists them, POST creates one ({ name, description, organization }),
// PATCH /api/projects/:id renames, describes or pauses one, DELETE /api/projects/:id deletes one
// with its follows and channels, GET /api/projects/:id/overview counts. Who works in a project
// (WHA-87): GET /api/projects/:id/members, PUT /api/projects/:id/members/:userId ({ role }) adds or
// changes, DELETE removes. Signed-in users only; access is checked in server/projects.ts.
async function handleProjectEndpoints(req: VercelRequest, res: VercelResponse, pathname: string) {
  const userId = getUserIdFromRequest(req);
  if (!userId) return res.status(401).json({ error: 'Sign in to use projects.' });
  res.setHeader('Cache-Control', 'no-store');
  const db = getSharedDb() as any;
  const [id, sub, memberId] = pathname.replace(/^\/api\/projects\/?/, '').replace(/\/$/, '').split('/');
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    if (id && sub === 'automations') {
      const plan = planFor(userId);
      const manage = req.method !== 'GET' && !(req.method === 'POST' && memberId === 'preview');
      const project = await resolveProject(db, userId, id, manage ? 'project:manage' : 'project:view');
      if (!memberId && req.method === 'GET') {
        const { rows: channels } = await db.execute(sql`
          SELECT id, name, type, enabled, confirmed_at IS NOT NULL AS confirmed FROM notification_channels WHERE project_id = ${project.id}::uuid ORDER BY created_at`);
        // Vendors and products the project follows: what a "vendor is" or "product is" condition can name.
        const technology = (await listFollows(db, project.id)).filter(f => f.type === 'product' || f.type === 'vendor')
          .map(f => ({ type: f.type, label: f.label, ...(f.type === 'vendor' ? { vendor: f.vendor } : { productId: Number(f.target) }) }));
        return res.status(200).json({
          automations: await listAutomations(db, project.id), channels, technology,
          limits: { automations: FOLLOW_PLANS[plan].automations, groups: FOLLOW_PLANS[plan].automationGroups },
        });
      }
      if (!memberId && req.method === 'POST') return res.status(201).json({ automation: await createAutomation(db, userId, project.id, body, plan) });
      if (memberId === 'preview' && req.method === 'POST') {
        return res.status(200).json({ preview: await previewAutomation(db, project.id, checkPreviewDefinition(body.definition, plan)) });
      }
      if (memberId === 'history' && req.method === 'GET') {
        const automation = typeof req.query?.automation === 'string' ? req.query.automation : undefined;
        return res.status(200).json({ executions: await listExecutions(db, project.id, automation) });
      }
      if (memberId && req.method === 'PATCH') return res.status(200).json({ automation: await updateAutomation(db, project.id, memberId, body, plan) });
      if (memberId && req.method === 'DELETE') {
        await deleteAutomation(db, project.id, memberId);
        return res.status(204).end();
      }
      return res.status(405).json({ error: 'Method not allowed' });
    }
    if (!id && req.method === 'GET') {
      return res.status(200).json({ projects: await listProjects(db, userId), max: FOLLOW_PLANS[planFor(userId)].projects });
    }
    if (!id && req.method === 'POST') return res.status(201).json({ project: await createProject(db, userId, body) });
    if (id && sub === 'overview' && req.method === 'GET') {
      const project = await resolveProject(db, userId, id);
      return res.status(200).json({ project, overview: await projectOverview(db, userId, project) });
    }
    if (id && sub === 'members' && !memberId && req.method === 'GET') {
      return res.status(200).json({ members: await listProjectMembers(db, userId, id) });
    }
    if (id && sub === 'members' && memberId) {
      const target = Number(memberId);
      if (!Number.isInteger(target)) return res.status(404).json({ error: 'No such member.' });
      if (req.method === 'PUT') {
        await setProjectMember(db, userId, id, target, body.role);
        return res.status(200).json({ members: await listProjectMembers(db, userId, id) });
      }
      if (req.method === 'DELETE') {
        await removeProjectMember(db, userId, id, target);
        return res.status(204).end();
      }
    }
    if (id && sub === 'reports' && req.method === 'GET') {
      const project = await resolveProject(db, userId, id);
      if (memberId) return res.status(200).json({ report: await getReport(db, project.id, memberId) });
      const [reports, settings] = await Promise.all([listReports(db, project.id), getReportSettings(db, project.id)]);
      return res.status(200).json({ reports, settings });
    }
    if (id && sub === 'reports' && !memberId && req.method === 'PUT') {
      const project = await resolveProject(db, userId, id, 'project:manage');
      return res.status(200).json({ settings: await saveReportSettings(db, project.id, body) });
    }
    // The CVE tracker (WHA-88): GET /api/projects/:id/cves?view= lists, GET .../cves/:cveId gives one with
    // its history, PATCH .../cves ({ cveIds, status, assigneeId, note, reviewed }) changes one or many.
    if (id && sub === 'cves' && req.method === 'GET') {
      const project = await resolveProject(db, userId, id);
      return res.status(200).json(memberId ? await getTracked(db, project, memberId) : await listTracked(db, userId, project, req.query));
    }
    if (id && sub === 'cves' && !memberId && req.method === 'PATCH') {
      const project = await resolveProject(db, userId, id, 'project:edit');
      return res.status(200).json(await updateTracked(db, userId, project, body));
    }
    if (id && !sub && req.method === 'PATCH') return res.status(200).json({ project: await updateProject(db, userId, id, body) });
    if (id && !sub && req.method === 'DELETE') {
      await deleteProject(db, userId, id);
      return res.status(204).end();
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    if (error instanceof ProjectError || error instanceof OrgError) return res.status(error.status).json({ error: error.message, field: error.field });
    console.error('Error handling projects:', error);
    return res.status(500).json({ error: 'Could not update your projects. Please try again.' });
  }
}

// Organizations (WHA-87). Signed-in users only; access is checked in server/organizations.ts.
//   GET /api/organizations                         the user's organizations, personal first
//   POST /api/organizations { name }               create a team organization
//   PATCH|DELETE /api/organizations/:id            rename { name } or delete one
//   GET /api/organizations/:id/members             members, and open invitations for those who may invite
//   PATCH|DELETE /api/organizations/:id/members/:userId   change a role { role }, remove, or leave (your own id)
//   POST /api/organizations/:id/invitations { email, role }       invite; the link is returned too
//   POST /api/organizations/:id/invitations/:invId/resend, DELETE /api/organizations/:id/invitations/:invId
//   GET /api/invitations/:token                    what the link is for (anyone with the link)
//   POST /api/invitations/:token/accept            join, signed in with the invited address
async function handleOrganizationEndpoints(req: VercelRequest, res: VercelResponse, pathname: string) {
  res.setHeader('Cache-Control', 'no-store');
  const db = getSharedDb() as any;
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const siteUrl = process.env.PUBLIC_SITE_URL ?? 'https://www.whatcyber.com';
  const userId = getUserIdFromRequest(req);
  try {
    if (pathname.startsWith('/api/invitations/')) {
      const [token, sub] = pathname.replace(/^\/api\/invitations\//, '').replace(/\/$/, '').split('/');
      if (!sub && req.method === 'GET') return res.status(200).json({ invitation: await previewInvitation(db, token) });
      if (sub === 'accept' && req.method === 'POST') {
        if (!userId) return res.status(401).json({ error: 'Sign in to accept the invitation.' });
        return res.status(200).json(await acceptInvitation(db, userId, token));
      }
      return res.status(405).json({ error: 'Method not allowed' });
    }
    if (!userId) return res.status(401).json({ error: 'Sign in to use organizations.' });
    const [id, sub, itemId, action] = pathname.replace(/^\/api\/organizations\/?/, '').replace(/\/$/, '').split('/');
    if (!id && req.method === 'GET') {
      return res.status(200).json({ organizations: await listOrganizations(db, userId), max: FOLLOW_PLANS[planFor(userId)].organizations, maxMembers: FOLLOW_PLANS[planFor(userId)].members });
    }
    if (!id && req.method === 'POST') return res.status(201).json({ organization: await createOrganization(db, userId, body) });
    if (id && !sub && req.method === 'PATCH') {
      await renameOrganization(db, userId, id, body);
      return res.status(200).json({ organizations: await listOrganizations(db, userId) });
    }
    if (id && !sub && req.method === 'DELETE') {
      await deleteOrganization(db, userId, id);
      return res.status(204).end();
    }
    if (id && sub === 'members' && !itemId && req.method === 'GET') {
      const org = await requireOrg(db, userId, id, 'org:view');
      const members = await listMembers(db, userId, id);
      const invitations = can({ org: org.role, personal: org.personal }, 'org:invite') ? await listInvitations(db, userId, id) : [];
      return res.status(200).json({ organization: org, members, invitations });
    }
    if (id && sub === 'members' && itemId) {
      const target = Number(itemId);
      if (!Number.isInteger(target)) return res.status(404).json({ error: 'No such member.' });
      if (req.method === 'PATCH') {
        await setMemberRole(db, userId, id, target, body.role);
        return res.status(200).json({ members: await listMembers(db, userId, id) });
      }
      if (req.method === 'DELETE') {
        await removeMember(db, userId, id, target);
        return res.status(204).end();
      }
    }
    if (id && sub === 'invitations' && !itemId && req.method === 'POST') {
      return res.status(201).json(await createInvitation(db, userId, id, body, siteUrl));
    }
    if (id && sub === 'invitations' && itemId && action === 'resend' && req.method === 'POST') {
      return res.status(200).json(await resendInvitation(db, userId, id, itemId, siteUrl));
    }
    if (id && sub === 'invitations' && itemId && !action && req.method === 'DELETE') {
      await revokeInvitation(db, userId, id, itemId);
      return res.status(204).end();
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    if (error instanceof OrgError || error instanceof ProjectError) return res.status(error.status).json({ error: error.message, field: error.field });
    console.error('Error handling organizations:', error);
    return res.status(500).json({ error: 'Could not update the organization. Please try again.' });
  }
}

// Handler for Watchlist endpoints
async function handleWatchlistEndpoints(req: VercelRequest, res: VercelResponse, action: string) {
  const userId = getUserIdFromRequest(req);
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // GET /api/watchlist/feed
  if (req.url?.includes('/feed') && req.method === 'GET') {
    try {
      // Get user's watchlist items first
      const items = await storage.getWatchlistItems(userId);
      const keywords = items.map(item => item.keyword);

      const db = getSharedDb() as any;
      // The feed of one project (WHA-83); keywords are the user's own and show in every project.
      let project;
      try {
        project = await resolveProject(db, userId, req.query.project);
      } catch (error) {
        if (error instanceof ProjectError) return res.status(error.status).json({ error: error.message });
        throw error;
      }
      const follows = await listFollows(db, project.id);
      const [articles, cves, kevs, followed] = await Promise.all([
        storage.getArticlesByKeywords(keywords),
        storage.getCVEsByKeywords(keywords),
        storage.getKEVsByKeywords(keywords),
        follows.length ? followFeed(db, follows) : Promise.resolve({ articles: [], kevs: [], cves: [] }),
      ]);

      // Followed actors, KEV, topics and industries (WHA-80) and technology (WHA-79) join the keyword matches.
      const combined = combineFeeds({ articles, kevs, cves }, followed);
      return res.status(200).json(combined);
    } catch (error) {
      console.error('Error fetching watchlist feed:', error);
      return res.status(500).json({ error: 'Failed to fetch watchlist feed' });
    }
  }

  // GET /api/watchlist
  if (req.method === 'GET') {
    try {
      const items = await storage.getWatchlistItems(userId);
      return res.status(200).json(items);
    } catch (error) {
      console.error('Error fetching watchlist items:', error);
      return res.status(500).json({ error: 'Failed to fetch watchlist items' });
    }
  }

  // POST /api/watchlist
  if (req.method === 'POST') {
    try {
      const { keyword } = req.body;
      if (!keyword) {
        return res.status(400).json({ error: 'Keyword is required' });
      }

      const newItem = await storage.createWatchlistItem({
        userId,
        keyword
      });
      return res.status(201).json(newItem);
    } catch (error) {
      console.error('Error creating watchlist item:', error);
      return res.status(500).json({ error: 'Failed to create watchlist item' });
    }
  }

  // DELETE /api/watchlist/:id
  if (req.method === 'DELETE') {
    try {
      // Extract ID from URL path or action
      const pathParts = new URL(req.url!, `https://${req.headers.host}`).pathname.split('/');
      const id = pathParts[pathParts.length - 1];

      if (!id) {
        return res.status(400).json({ error: 'ID is required' });
      }

      const success = await storage.deleteWatchlistItem(id, userId);
      if (success) {
        return res.status(200).json({ message: 'Item deleted' });
      } else {
        return res.status(404).json({ error: 'Item not found' });
      }
    } catch (error) {
      console.error('Error deleting watchlist item:', error);
      return res.status(500).json({ error: 'Failed to delete watchlist item' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
