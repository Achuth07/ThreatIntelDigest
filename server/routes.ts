import type { Express } from "express";
import { createServer, type Server } from "http";
import { insertArticleSchema, insertBookmarkSchema, insertRssSourceSchema, insertWatchlistItemSchema } from "../shared/schema";
import { storage, type IStorage } from "./storage";
import { MemStorage, type CVE } from "./storage";
import Parser from "rss-parser";
import axios from "axios";
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { submitUrl } from "./services/indexnow";
import { fetchCisaKevData } from "./services/cisa-service";
import { kevCatalogResponse, kevExposureResponse } from "./services/kev-exposure";
import { cvePrioritiseResponse } from "./services/cve-prioritise";

const parser = new Parser();

export async function registerRoutes(app: Express): Promise<Server> {
  // Create HTTP server
  const httpServer = createServer(app);

  // Log when API routes are being registered
  console.log('Registering API routes...');

  // The v1 API (Hono) is its own Vercel function in production (api/v1.ts); mount it for local dev.
  // express.json() has already read the body, so it is passed on re-serialised.
  const { app: v1App } = await import('./api-v1/app');
  app.all(/^\/api\/v1(\/.*)?$/, async (req, res) => {
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (key === 'content-length' || value === undefined) continue;
      headers.set(key, Array.isArray(value) ? value.join(', ') : value);
    }
    const hasBody = !['GET', 'HEAD'].includes(req.method) && req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0;
    const response = await v1App.fetch(new Request(`http://${req.headers.host}${req.originalUrl}`, {
      method: req.method,
      headers,
      body: hasBody ? JSON.stringify(req.body) : undefined,
    }));
    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));
    res.send(Buffer.from(await response.arrayBuffer()));
  });

  // Import the consolidated API handler
  const { default: consolidatedApiHandler } = await import('../api/index');

  // Create a helper function to create mock VercelRequest and VercelResponse objects
  const createMockHandlers = (req: any, res: any, url: string) => {
    const mockReq = {
      method: req.method,
      url: url,
      headers: req.headers,
      query: req.query,
      body: req.body,
      params: req.params,
    };

    const mockRes = {
      status: (code: number) => {
        res.status(code);
        return mockRes;
      },
      json: (data: any) => {
        res.json(data);
        return mockRes;
      },
      send: (data: any) => {
        res.send(data);
        return mockRes;
      },
      setHeader: (name: string, value: string) => {
        res.setHeader(name, value);
        return mockRes;
      },
      end: () => {
        res.end();
        return mockRes;
      }
    };

    return { mockReq, mockRes };
  };

  // Sources API
  app.get('/api/sources', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/sources');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.post('/api/sources', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/sources');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.patch('/api/sources/:id', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, `/api/sources/${req.params.id}`);
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.delete('/api/sources/:id', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, `/api/sources/${req.params.id}`);
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // Articles API
  app.get('/api/articles', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/articles');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // Bookmarks API
  app.get('/api/bookmarks', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/bookmarks');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.post('/api/bookmarks', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/bookmarks');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.delete('/api/bookmarks/:articleId', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, `/api/bookmarks/${req.params.articleId}`);
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // Vulnerabilities API (delegated to consolidated handler)
  app.get('/api/vulnerabilities', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/vulnerabilities');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.get('/api/vulnerabilities/vendors', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/vulnerabilities/vendors');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.get('/api/fetch-cves', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/fetch-cves');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // Top 25 CWEs Stats
  app.get('/api/stats/top-cwes', async (req, res) => {
    try {
      const stats = await storage.getTop25CWEs();
      res.json(stats);
    } catch (error) {
      console.error("Error fetching Top 25 CWEs:", error);
      res.status(500).json({ error: "Failed to fetch stats" });
    }
  });

  // Targeted Industries Stats
  app.get('/api/stats/industries', async (req, res) => {
    try {
      const stats = await storage.getIndustryStats();
      res.json(stats);
    } catch (error) {
      console.error("Error fetching industry stats:", error);
      res.status(500).json({ error: "Failed to fetch stats" });
    }
  });

  // Global Threat Map Data (R2 Proxy)
  app.get('/api/map-data', async (req, res) => {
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
      // Convert web stream to node stream if necessary, or just read it
      // For simple JSON, reading to string is easiest if it's not huge (it's ~500 points, so small)
      const str = await response.Body.transformToString();
      res.send(str);

    } catch (error) {
      console.error("Error fetching map data from R2:", error);
      // Fallback: If R2 fails (e.g. file doesn't exist yet), return empty array
      res.json([]);
    }
  });

  app.get("/api/stats/top-malware", async (req, res) => {
    try {
      const days = req.query.days ? parseInt(req.query.days as string) : 7;
      const stats = await storage.getTopMalware(days);
      res.json(stats);
    } catch (error) {
      console.error("Error fetching top malware:", error);
      res.status(500).json({ error: "Failed to fetch top malware" });
    }
  });

  // User Source Preferences API

  app.post('/api/user-source-preferences', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/user-source-preferences');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.delete('/api/user-source-preferences/:sourceId', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, `/api/user-source-preferences/${req.params.sourceId}`);
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // User Preferences API
  app.get('/api/user-preferences', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/user-preferences');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.post('/api/user-preferences', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/user-preferences');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.put('/api/user-preferences', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/user-preferences');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.patch('/api/user-preferences', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/user-preferences');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // Watchlist API
  app.get('/api/watchlist', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/watchlist');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.post('/api/watchlist', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/watchlist');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.delete('/api/watchlist/:id', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, `/api/watchlist/${req.params.id}`);
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.get('/api/watchlist/feed', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/watchlist/feed');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // User Onboarding API
  app.post('/api/user/onboarding', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/user/onboarding');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // WhatCyber Blog RSS
  app.get('/api/rss/whatcyber', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/rss/whatcyber');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // Fetch feeds API
  app.post(['/api/fetch-feeds', '/api/fetch-feeds/'], async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/fetch-feeds');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // Fetch Article Content
  app.get("/api/fetch-article", async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/fetch-article');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // CounterAPI Proxy Endpoint
  app.get("/api/counter", async (req, res) => {
    console.log('GET /api/counter called');
    try {
      const apiToken = process.env.VITE_THREATFEED_COUNTER || process.env.COUNTERAPI_TOKEN;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) {
        headers['Authorization'] = `Bearer ${apiToken}`;
      }

      const counterResponse = await fetch('https://api.counterapi.dev/v2/threatfeed/visitorstothreatfeed', {
        method: 'GET',
        headers
      });

      if (counterResponse.ok) {
        const data = await counterResponse.json();
        const count = data.data?.up_count ?? data.up_count ?? data.count ?? 0;
        res.json({ ...data, count });
      } else {
        const errorText = await counterResponse.text();
        res.status(counterResponse.status).json({
          error: `CounterAPI error: ${counterResponse.status}`,
          details: errorText
        });
      }
    } catch (error) {
      console.error('CounterAPI proxy error:', error);
      res.status(500).json({
        error: 'Failed to fetch counter data',
        message: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  app.post("/api/counter/increment", async (req, res) => {
    console.log('POST /api/counter/increment called');
    try {
      const apiToken = process.env.VITE_THREATFEED_COUNTER || process.env.COUNTERAPI_TOKEN;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) {
        headers['Authorization'] = `Bearer ${apiToken}`;
      }

      // CounterAPI v2 uses GET for /up endpoint
      const counterResponse = await fetch('https://api.counterapi.dev/v2/threatfeed/visitorstothreatfeed/up', {
        method: 'GET',
        headers
      });

      if (counterResponse.ok) {
        const data = await counterResponse.json();
        const count = data.data?.up_count ?? data.up_count ?? data.count ?? 0;
        res.json({ ...data, count });
      } else {
        const errorText = await counterResponse.text();
        res.status(counterResponse.status).json({
          error: `CounterAPI error: ${counterResponse.status}`,
          details: errorText
        });
      }
    } catch (error) {
      console.error('CounterAPI proxy increment error:', error);
      res.status(500).json({
        error: 'Failed to increment counter',
        message: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  const handleVisitorCountIncrement = async (req: any, res: any) => {
    try {
      console.log(`${req.method} ${req.path} - Starting increment request`);

      const apiToken = process.env.VITE_THREATFEED_COUNTER || process.env.COUNTERAPI_TOKEN;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) {
        headers['Authorization'] = `Bearer ${apiToken}`;
      }

      // CounterAPI v2 uses GET method for incrementing via /up
      const counterUrl = `https://api.counterapi.dev/v2/threatfeed/visitorstothreatfeed/up`;

      const response = await fetch(counterUrl, {
        method: 'GET',
        headers
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`CounterAPI v2 failed: ${response.status} ${response.statusText} - ${errorText}`);
      }

      const data = await response.json();
      const count = data.data?.up_count ?? data.up_count ?? data.count ?? 0;
      console.log(`${req.method} ${req.path} - Success`, data);
      res.json({ ...data, count });
    } catch (error) {
      console.error(`Visitor count increment error:`, error);
      res.status(500).json({ error: 'Failed to increment visitor count' });
    }
  };

  app.post('/api/visitor-count/increment', handleVisitorCountIncrement);
  app.post('/api/visitor-count', handleVisitorCountIncrement);

  app.get('/api/visitor-count', async (req, res) => {
    try {
      console.log('GET /api/visitor-count - Starting request');

      const apiToken = process.env.VITE_THREATFEED_COUNTER || process.env.COUNTERAPI_TOKEN;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiToken) {
        headers['Authorization'] = `Bearer ${apiToken}`;
      }

      const counterUrl = `https://api.counterapi.dev/v2/threatfeed/visitorstothreatfeed`;

      const response = await fetch(counterUrl, {
        method: 'GET',
        headers
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`CounterAPI v2 failed: ${response.status} ${response.statusText} - ${errorText}`);
      }

      const data = await response.json();
      const count = data.data?.up_count ?? data.up_count ?? data.count ?? 0;
      console.log('GET /api/visitor-count - Success', data);
      res.json({ ...data, count });
    } catch (error) {
      console.error('GET /api/visitor-count - Error:', error);
      res.status(500).json({ error: 'Failed to fetch visitor count' });
    }
  });

  // IndexNow Submission Endpoint
  app.post('/api/admin/indexnow/submit', async (req, res) => {
    try {
      const { urls } = req.body;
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
  });




  // KEV Endpoints (Express)
  app.get('/api/kev', async (req, res) => {
    try {
      const page = parseInt(req.query.page as string) || 1;
      const limit = parseInt(req.query.limit as string) || 50;
      const offset = (page - 1) * limit;
      const vendorProject = req.query.vendorProject as string;
      const knownRansomwareCampaignUse = req.query.knownRansomwareCampaignUse as string;
      const sort = req.query.sort as string;

      const kevs = await storage.getKnownExploitedVulnerabilities({
        limit,
        offset,
        vendorProject,
        knownRansomwareCampaignUse,
        sort
      });

      const total = await storage.countKnownExploitedVulnerabilities({ vendorProject, knownRansomwareCampaignUse });

      res.json({
        data: kevs,
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      });
    } catch (error) {
      console.error('Error fetching KEVs:', error);
      res.status(500).json({ error: 'Failed to fetch KEVs' });
    }
  });

  app.get('/api/kev/vendors', async (req, res) => {
    try {
      const vendors = await storage.getKevVendors();
      res.json(vendors);
    } catch (error) {
      console.error('Error fetching KEV vendors:', error);
      res.status(500).json({ error: 'Failed to fetch KEV vendors' });
    }
  });

  // KEV exposure checker (WHA-29): the catalog to pick from, and the entries for a stack.
  app.get('/api/kev/catalog', async (_req, res) => {
    try {
      res.json(await kevCatalogResponse(storage));
    } catch (error) {
      console.error('Error fetching KEV catalog:', error);
      res.status(500).json({ error: 'Failed to fetch KEV catalog' });
    }
  });

  app.get('/api/kev/exposure', async (req, res) => {
    try {
      const result = await kevExposureResponse(storage, req.query.item);
      res.status(result.status).json(result.body);
    } catch (error) {
      console.error('Error fetching KEV exposure:', error);
      res.status(500).json({ error: 'Failed to fetch KEV exposure' });
    }
  });

  // CVE prioritiser (WHA-29): tier, KEV, EPSS and CVSS for a list of CVE IDs.
  app.get('/api/cve-prioritise', async (req, res) => {
    try {
      const result = await cvePrioritiseResponse(storage, req.query.id);
      res.status(result.status).json(result.body);
    } catch (error) {
      console.error('Error prioritising CVEs:', error);
      res.status(500).json({ error: 'Failed to prioritise CVEs' });
    }
  });

  // Get single KEV by ID (Delegated to consolidated handler, but overridden here for local consistency if needed)
  app.get('/api/kev/:cveId', async (req, res) => {
    // We can also route this to our new generic handler logic or keep it delegated if we trust api/index.ts fix.
    // Let's implement it directly to ensure the fix works locally regardless of restart issues.
    const { cveId } = req.params;
    try {
      const kev = await storage.getKnownExploitedVulnerability(cveId);

      let nvd = null;
      try {
        nvd = await storage.getCVE(cveId);
      } catch (err) {
        console.error(`Error fetching NVD data for ${cveId}:`, err);
      }

      if (!kev && !nvd) {
        return res.status(404).json({ error: 'KEV entry not found' });
      }

      res.json({ kev: kev || null, nvd });
    } catch (error) {
      console.error('Error fetching KEV:', error);
      res.status(500).json({ error: 'Failed to fetch KEV' });
    }
  });

  // Get related articles for a specific KEV entry (smart matching)
  app.get('/api/kev/:cveId/related-articles', async (req, res) => {
    try {
      const cveId = req.params.cveId.toUpperCase();
      const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 10, 1), 100);
      const { getArticlesMentioningCve, mergeRelatedNews } = await import('./services/article-cves.js');

      // Same order as api/index.ts: articles naming the CVE, then KEV keyword matches.
      const mentioned = await getArticlesMentioningCve(cveId, limit);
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

      res.json(mergeRelatedNews(mentioned, related, limit));
    } catch (error) {
      console.error('Error fetching related articles for KEV:', error);
      res.status(500).json({ error: 'Failed to fetch related articles' });
    }
  });

  // Generic Vulnerability Endpoint - Routes to consolidated API handler with R2 support
  app.get('/api/vulnerabilities/:id/history', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, `/api/vulnerabilities/${req.params.id}/history`);
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.get('/api/vulnerabilities/:id', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, `/api/vulnerabilities/${req.params.id}`);
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.get('/api/cron/fetch-kev', async (req, res) => {
    try {
      const result = await fetchCisaKevData(storage);
      res.json(result);
    } catch (error) {
      console.error('Error in KEV cron:', error);
      res.status(500).json({ error: 'Failed to fetch KEV data' });
    }
  });

  // Hub pages (vendors, products, CWE, ransomware groups): the same handler production runs.
  app.get(/^\/api\/hubs\/.+/, async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, req.originalUrl);
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // Public RSS and JSON feeds (WHA-31): the same handler production runs.
  app.get(/^\/feeds\/[a-z-]+\.(xml|json)$/, async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, req.originalUrl);
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // Threat Groups API
  app.get('/api/threat-groups', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/threat-groups');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  app.get('/api/threat-groups/:id', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, `/api/threat-groups/${req.params.id}`);
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  // Global Search
  app.get('/api/global-search', async (req, res) => {
    const { mockReq, mockRes } = createMockHandlers(req, res, '/api/global-search');
    await consolidatedApiHandler(mockReq as any, mockRes as any);
  });

  console.log('API routes registered successfully');
  return httpServer;
}

// Helper functions for in-memory CVE support
async function fetchCVEsToMemory(storage: any, res: any) {
  console.log('Fetching CVEs to in-memory storage...');

  if (!process.env.NVD_API_KEY) {
    return res.status(500).json({
      error: 'NVD_API_KEY environment variable is required'
    });
  }

  try {
    // Calculate date range for recent CVEs (last 7 days)
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - 7);

    const startDateStr = startDate.toISOString().split('T')[0];
    const endDateStr = endDate.toISOString().split('T')[0];

    // Fetch CVEs from NVD API
    const nvdResponse = await fetch(
      `https://services.nvd.nist.gov/rest/json/cves/2.0/?lastModStartDate=${startDateStr}T00:00:00.000&lastModEndDate=${endDateStr}T23:59:59.999&resultsPerPage=50`,
      {
        headers: {
          'apiKey': process.env.NVD_API_KEY,
          'User-Agent': 'ThreatIntelDigest/1.0',
          'Accept': 'application/json'
        }
      }
    );

    if (!nvdResponse.ok) {
      throw new Error(`NVD API error: ${nvdResponse.status} ${nvdResponse.statusText}`);
    }

    const nvdData = await nvdResponse.json();
    console.log(`Found ${nvdData.vulnerabilities?.length || 0} CVEs from NVD`);

    let processedCount = 0;
    let errors: string[] = [];

    if (nvdData.vulnerabilities && nvdData.vulnerabilities.length > 0) {
      for (const vuln of nvdData.vulnerabilities) {
        try {
          const cve = vuln.cve;
          const cveId = cve.id;

          // Check if CVE already exists
          const exists = await storage.cveExists(cveId);

          if (!exists) {
            // Extract description
            const description = cve.descriptions?.find((desc: any) => desc.lang === 'en')?.value || 'No description available';

            // Extract CVSS scores
            let cvssV3Score = null;
            let cvssV3Severity = null;
            let cvssV2Score = null;
            let cvssV2Severity = null;

            const metrics = cve.metrics;
            if (metrics?.cvssMetricV31?.[0]) {
              cvssV3Score = metrics.cvssMetricV31[0].cvssData.baseScore;
              cvssV3Severity = metrics.cvssMetricV31[0].cvssData.baseSeverity;
            } else if (metrics?.cvssMetricV30?.[0]) {
              cvssV3Score = metrics.cvssMetricV30[0].cvssData.baseScore;
              cvssV3Severity = metrics.cvssMetricV30[0].baseSeverity;
            }

            if (metrics?.cvssMetricV2?.[0]) {
              cvssV2Score = metrics.cvssMetricV2[0].cvssData.baseScore;
              cvssV2Severity = metrics.cvssMetricV2[0].baseSeverity;
            }

            // Extract weaknesses (CWEs)
            const weaknesses = cve.weaknesses?.map((weakness: any) =>
              weakness.description?.find((desc: any) => desc.lang === 'en')?.value
            ).filter(Boolean) || [];

            // Extract references
            const references = cve.references?.map((ref: any) => ({
              url: ref.url,
              source: ref.source || 'Unknown',
              tags: ref.tags || []
            })) || [];

            await storage.createCVE({
              id: cveId,
              description,
              publishedDate: new Date(cve.published),
              lastModifiedDate: new Date(cve.lastModified),
              vulnStatus: cve.vulnStatus,
              cvssV3Score,
              cvssV3Severity,
              cvssV2Score,
              cvssV2Severity,
              weaknesses,
              references
            });

            processedCount++;
            console.log(`Saved CVE: ${cveId}`);
          } else {
            console.log(`CVE already exists: ${cveId}`);
          }
        } catch (cveError) {
          console.error(`Failed to process CVE:`, cveError);
          errors.push(`Failed to process CVE: ${cveError instanceof Error ? cveError.message : 'Unknown error'}`);
        }
      }
    }

    console.log(`CVE fetch complete. Processed ${processedCount} new CVEs.`);
    res.json({
      message: `Successfully fetched ${processedCount} new CVEs`,
      totalProcessed: processedCount,
      totalFromAPI: nvdData.vulnerabilities?.length || 0,
      errors: errors.length > 0 ? errors.slice(0, 5) : [],
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    console.error("Error fetching CVEs:", error);
    res.status(500).json({
      message: "Failed to fetch CVEs from NVD",
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}

async function getVulnerabilitiesFromMemory(storage: any, req: any, res: any) {
  try {
    const {
      limit = '50',
      severity,
      page = '1'
    } = req.query;

    const limitNum = Math.min(parseInt(limit as string, 10) || 50, 100);
    const pageNum = Math.max(parseInt(page as string, 10) || 1, 1);
    const offset = (pageNum - 1) * limitNum;

    const cves = await storage.getCVEs({
      limit: limitNum,
      offset,
      severity: severity as string
    });

    // Get total count for pagination (simplified for memory storage)
    const allCVEs = await storage.getCVEs({});
    const totalCount = allCVEs.length;

    // Transform CVEs to match the API response format
    const vulnerabilities = cves.map((cve: any) => ({
      id: cve.id,
      description: cve.description,
      publishedDate: cve.publishedDate.toISOString(),
      lastModifiedDate: cve.lastModifiedDate.toISOString(),
      vulnStatus: cve.vulnStatus,
      cvssV3Score: cve.cvssV3Score,
      cvssV3Severity: cve.cvssV3Severity,
      cvssV2Score: cve.cvssV2Score,
      cvssV2Severity: cve.cvssV2Severity,
      weaknesses: cve.weaknesses || [],
      references: cve.references || [],
      createdAt: cve.createdAt.toISOString(),
    }));

    res.json({
      vulnerabilities,
      pagination: {
        currentPage: pageNum,
        totalPages: Math.ceil(totalCount / limitNum),
        totalCount,
        hasNext: pageNum < Math.ceil(totalCount / limitNum),
        hasPrev: pageNum > 1,
        limit: limitNum
      }
    });
  } catch (error) {
    console.error("Error getting vulnerabilities:", error);
    res.status(500).json({
      message: "Failed to get vulnerabilities",
      error: error instanceof Error ? error.message : 'Unknown error'
    });
  }
}