import { and, desc, asc, ilike, inArray, eq, or, sql, type SQL } from 'drizzle-orm';
import { getDb } from './db.js';
import { articles, bookmarks, rssSources, vulnerabilities, users, userSourcePreferences, userPreferences, knownExploitedVulnerabilities, cweCategories, malwareDailyStats, threatGroups, watchlistItems } from '../shared/schema.js';
import type { IStorage, CVE, InsertCVE } from './storage.js';
import { buildPrefixTsQuery, CVE_ID_PATTERN, descriptionFromSearchVector } from './services/cve-text.js';
import type { Article, InsertArticle, Bookmark, InsertBookmark, RssSource, InsertRssSource } from '../shared/schema.js';
import type { User, InsertUser, UserSourcePreference, InsertUserSourcePreference, UserPreferences, InsertUserPreferences, KnownExploitedVulnerability, InsertKnownExploitedVulnerability, MalwareDailyStat, ThreatGroup, WatchlistItem, InsertWatchlistItem } from '../shared/schema.js';

export class PostgresStorage implements IStorage {
  private db = getDb();

  constructor() {
    this.initializeDefaultSources();
  }

  private async initializeDefaultSources() {
    try {
      const existingSources = await this.db.select().from(rssSources);

      if (existingSources.length === 0) {
        const defaultSources: InsertRssSource[] = [
          {
            name: "Bleeping Computer",
            url: "https://www.bleepingcomputer.com/feed/",
            icon: "fas fa-exclamation",
            color: "#ef4444",
            isActive: true,
          },
          {
            name: "The Hacker News",
            url: "https://feeds.feedburner.com/TheHackersNews",
            icon: "fas fa-user-secret",
            color: "#f97316",
            isActive: true,
          },
          {
            name: "CrowdStrike Blog",
            url: "https://www.crowdstrike.com/blog/feed/",
            icon: "fas fa-crow",
            color: "#dc2626",
            isActive: true,
          },
          {
            name: "Unit 42",
            url: "https://unit42.paloaltonetworks.com/feed/",
            icon: "fas fa-shield-virus",
            color: "#2563eb",
            isActive: true,
          },
          {
            name: "The DFIR Report",
            url: "https://thedfirreport.com/feed/",
            icon: "fas fa-search",
            color: "#16a34a",
            isActive: true,
          },
        ];

        for (const source of defaultSources) {
          await this.createRssSource(source);
        }
      }
    } catch (error) {
      console.error('Error initializing default sources:', error);
    }
  }

  // Articles
  async getArticles(params?: { source?: string; limit?: number; offset?: number; search?: string; sortBy?: string }): Promise<Article[]> {
    try {
      let queryBuilder = this.db.select().from(articles);

      const conditions = [];

      if (params?.source && params.source !== "all") {
        conditions.push(eq(articles.source, params.source));
      }

      if (params?.search) {
        const searchTerm = `%${params.search.toLowerCase()}%`;
        conditions.push(
          ilike(articles.title, searchTerm)
        );
      }

      if (conditions.length > 0) {
        queryBuilder = queryBuilder.where(and(...conditions)) as typeof queryBuilder;
      }

      // Apply sorting
      const sortBy = params?.sortBy || "newest";
      if (sortBy === "oldest") {
        queryBuilder = queryBuilder.orderBy(asc(articles.publishedAt)) as typeof queryBuilder;
      } else {
        queryBuilder = queryBuilder.orderBy(desc(articles.publishedAt)) as typeof queryBuilder;
      }

      // Apply pagination
      const limit = params?.limit || 20;
      const offset = params?.offset || 0;
      queryBuilder = queryBuilder.limit(limit).offset(offset) as typeof queryBuilder;

      return await queryBuilder;
    } catch (error) {
      console.error('Error fetching articles:', error);
      return [];
    }
  }

  async getArticle(id: string): Promise<Article | undefined> {
    try {
      const result = await this.db.select().from(articles).where(eq(articles.id, id)).limit(1);
      return result[0];
    } catch (error) {
      console.error('Error fetching article:', error);
      return undefined;
    }
  }

  async createArticle(insertArticle: InsertArticle): Promise<Article> {
    try {
      const articleData = {
        title: insertArticle.title,
        summary: insertArticle.summary || null,
        url: insertArticle.url,
        source: insertArticle.source,
        sourceIcon: insertArticle.sourceIcon || null,
        publishedAt: insertArticle.publishedAt,
        threatLevel: insertArticle.threatLevel || "MEDIUM",
        tags: (insertArticle.tags ? [...(insertArticle.tags as string[])] : []) as string[],
        readTime: insertArticle.readTime || 5,
      };

      const result = await this.db.insert(articles).values(articleData).returning();
      return result[0];
    } catch (error) {
      console.error('Error creating article:', error);
      throw error;
    }
  }

  async deleteArticle(id: string): Promise<boolean> {
    try {
      const result = await this.db.delete(articles).where(eq(articles.id, id));
      return (result.rowCount || 0) > 0;
    } catch (error) {
      console.error('Error deleting article:', error);
      return false;
    }
  }

  // Clean up old articles (older than 30 days)
  async cleanupOldArticles(): Promise<number> {
    try {
      // Calculate the date 30 days ago
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      // Delete articles older than 30 days
      // This will automatically delete associated bookmarks due to foreign key constraints
      const result = await this.db.delete(articles).where(
        and(
          eq(articles.source, 'automated_cleanup'),
          // Delete articles older than 30 days
        )
      );

      console.log(`Cleaned up ${result.rowCount || 0} old articles`);
      return result.rowCount || 0;
    } catch (error) {
      console.error('Error cleaning up old articles:', error);
      return 0;
    }
  }

  // Bookmarks
  async getBookmarks(userId: number): Promise<Bookmark[]> {
    try {
      return await this.db.select().from(bookmarks).where(eq(bookmarks.userId, userId)).orderBy(desc(bookmarks.createdAt));
    } catch (error) {
      console.error('Error fetching bookmarks:', error);
      return [];
    }
  }

  async getBookmarksWithArticles(userId: number): Promise<{ bookmark: Bookmark; article: Article }[]> {
    try {
      const result = await this.db
        .select({
          bookmark: bookmarks,
          article: articles
        })
        .from(bookmarks)
        .innerJoin(articles, eq(bookmarks.articleId, articles.id))
        .where(eq(bookmarks.userId, userId))
        .orderBy(desc(bookmarks.createdAt));

      return result.map(row => ({
        bookmark: row.bookmark,
        article: row.article
      }));
    } catch (error) {
      console.error('Error fetching bookmarks with articles:', error);
      return [];
    }
  }

  // Malware Stats
  async getTopMalware(days: number = 7): Promise<{ name: string; value: number }[]> {
    try {
      // Calculate start date
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - days);

      const result = await this.db.select({
        name: malwareDailyStats.familyName,
        value: sql<number>`SUM(${malwareDailyStats.sampleCount})::int`
      })
        .from(malwareDailyStats)
        .where(sql`${malwareDailyStats.date} >= ${startDate}`)
        .groupBy(malwareDailyStats.familyName)
        .orderBy(desc(sql`SUM(${malwareDailyStats.sampleCount})`))
        .limit(10);

      return result.map(row => ({
        name: row.name as string,
        value: row.value
      }));
    } catch (error) {
      console.error('Error fetching top malware:', error);
      return [];
    }
  }

  async createBookmark(insertBookmark: InsertBookmark & { userId: number }): Promise<Bookmark> {
    try {
      // Check if bookmark already exists for this user and article
      const existing = await this.db.select().from(bookmarks).where(
        and(
          eq(bookmarks.userId, insertBookmark.userId),
          eq(bookmarks.articleId, insertBookmark.articleId)
        )
      ).limit(1);

      // If bookmark already exists, return it
      if (existing.length > 0) {
        return existing[0];
      }

      const result = await this.db.insert(bookmarks).values(insertBookmark).returning();
      return result[0];
    } catch (error) {
      console.error('Error creating bookmark:', error);
      throw error;
    }
  }

  async deleteBookmark(articleId: string, userId: number): Promise<boolean> {
    try {
      const result = await this.db.delete(bookmarks).where(and(eq(bookmarks.articleId, articleId), eq(bookmarks.userId, userId)));
      return (result.rowCount || 0) > 0;
    } catch (error) {
      console.error('Error deleting bookmark:', error);
      return false;
    }
  }

  async isBookmarked(articleId: string, userId: number): Promise<boolean> {
    try {
      const result = await this.db.select({ id: bookmarks.id }).from(bookmarks).where(and(eq(bookmarks.articleId, articleId), eq(bookmarks.userId, userId))).limit(1);
      return result.length > 0;
    } catch (error) {
      console.error('Error checking if article is bookmarked:', error);
      return false;
    }
  }

  // User Source Preferences
  async getUserSourcePreferences(userId: number): Promise<UserSourcePreference[]> {
    try {
      return await this.db.select().from(userSourcePreferences).where(eq(userSourcePreferences.userId, userId));
    } catch (error) {
      console.error('Error fetching user source preferences:', error);
      return [];
    }
  }

  async createUserSourcePreference(insertPreference: InsertUserSourcePreference): Promise<UserSourcePreference> {
    try {
      // Check if preference already exists
      const existing = await this.db.select().from(userSourcePreferences).where(
        and(
          eq(userSourcePreferences.userId, insertPreference.userId),
          eq(userSourcePreferences.sourceId, insertPreference.sourceId)
        )
      ).limit(1);

      // If preference already exists, update it
      if (existing.length > 0) {
        const result = await this.db.update(userSourcePreferences)
          .set({
            isActive: insertPreference.isActive ?? true,
            updatedAt: new Date()
          })
          .where(
            and(
              eq(userSourcePreferences.userId, insertPreference.userId),
              eq(userSourcePreferences.sourceId, insertPreference.sourceId)
            )
          )
          .returning();
        return result[0];
      }

      // Create new preference
      const result = await this.db.insert(userSourcePreferences).values(insertPreference).returning();
      return result[0];
    } catch (error) {
      console.error('Error creating user source preference:', error);
      throw error;
    }
  }

  async updateUserSourcePreference(userId: number, sourceId: string, updatePreference: Partial<InsertUserSourcePreference>): Promise<UserSourcePreference> {
    try {
      const result = await this.db.update(userSourcePreferences)
        .set(updatePreference)
        .where(
          and(
            eq(userSourcePreferences.userId, userId),
            eq(userSourcePreferences.sourceId, sourceId)
          )
        )
        .returning();
      return result[0];
    } catch (error) {
      console.error('Error updating user source preference:', error);
      throw error;
    }
  }

  async deleteUserSourcePreference(userId: number, sourceId: string): Promise<boolean> {
    try {
      const result = await this.db.delete(userSourcePreferences)
        .where(
          and(
            eq(userSourcePreferences.userId, userId),
            eq(userSourcePreferences.sourceId, sourceId)
          )
        );
      return (result.rowCount || 0) > 0;
    } catch (error) {
      console.error('Error deleting user source preference:', error);
      return false;
    }
  }

  // User Preferences
  async getUserPreferences(userId: number): Promise<UserPreferences | undefined> {
    try {
      const result = await this.db.select().from(userPreferences).where(eq(userPreferences.userId, userId)).limit(1);
      return result[0];
    } catch (error) {
      console.error('Error fetching user preferences:', error);
      return undefined;
    }
  }

  async createUserPreferences(insertPreferences: InsertUserPreferences): Promise<UserPreferences> {
    try {
      const result = await this.db.insert(userPreferences).values({
        userId: insertPreferences.userId,
        displayName: insertPreferences.displayName || null,
        watchlistKeywords: insertPreferences.watchlistKeywords || null,
        autoExtractIOCs: insertPreferences.autoExtractIOCs,
        autoEnrichIOCs: insertPreferences.autoEnrichIOCs,
        hiddenIOCTypes: insertPreferences.hiddenIOCTypes as string[],
        emailWeeklyDigest: insertPreferences.emailWeeklyDigest,
        emailWatchlistAlerts: insertPreferences.emailWatchlistAlerts,
      }).returning();
      return result[0];
    } catch (error) {
      console.error('Error creating user preferences:', error);
      throw error;
    }
  }

  async updateUserPreferences(userId: number, updatePreferences: Partial<InsertUserPreferences>): Promise<UserPreferences | undefined> {
    try {
      // Check if preferences exist
      const existing = await this.getUserPreferences(userId);

      if (!existing) {
        // Create new if doesn't exist
        const defaults: InsertUserPreferences = {
          userId,
          autoExtractIOCs: true,
          autoEnrichIOCs: false,
          hiddenIOCTypes: [],
          emailWeeklyDigest: false,
          emailWatchlistAlerts: false,
          ...updatePreferences,
        };
        return this.createUserPreferences(defaults);
      }

      const result = await this.db.update(userPreferences)
        .set({
          ...updatePreferences,
          updatedAt: new Date(),
        })
        .where(eq(userPreferences.userId, userId))
        .returning();
      return result[0];
    } catch (error) {
      console.error('Error updating user preferences:', error);
      return undefined;
    }
  }

  // RSS Sources
  async getRssSources(): Promise<RssSource[]> {
    try {
      return await this.db.select().from(rssSources).where(eq(rssSources.isActive, true));
    } catch (error) {
      console.error('Error fetching RSS sources:', error);
      return [];
    }
  }

  async getAllRssSources(): Promise<RssSource[]> {
    try {
      return await this.db.select().from(rssSources);
    } catch (error) {
      console.error('Error fetching all RSS sources:', error);
      return [];
    }
  }

  async getRssSource(id: string): Promise<RssSource | undefined> {
    try {
      const result = await this.db.select().from(rssSources).where(eq(rssSources.id, id)).limit(1);
      return result[0];
    } catch (error) {
      console.error('Error fetching RSS source:', error);
      return undefined;
    }
  }

  async createRssSource(insertRssSource: InsertRssSource): Promise<RssSource> {
    try {
      const result = await this.db.insert(rssSources).values(insertRssSource).returning();
      return result[0];
    } catch (error) {
      console.error('Error creating RSS source:', error);
      throw error;
    }
  }

  async updateRssSource(id: string, updateRssSource: Partial<InsertRssSource>): Promise<RssSource> {
    try {
      const result = await this.db.update(rssSources).set(updateRssSource).where(eq(rssSources.id, id)).returning();
      return result[0];
    } catch (error) {
      console.error('Error updating RSS source:', error);
      throw error;
    }
  }

  async deleteRssSource(id: string): Promise<boolean> {
    try {
      // Instead of deleting, we'll just set isActive to false
      const result = await this.db.update(rssSources).set({ isActive: false }).where(eq(rssSources.id, id));
      return (result.rowCount || 0) > 0;
    } catch (error) {
      console.error('Error deleting RSS source:', error);
      return false;
    }
  }

  // CVEs
  async getCVEs(params?: { limit?: number; offset?: number; severity?: string }): Promise<CVE[]> {
    try {
      let queryBuilder = this.db.select().from(vulnerabilities);

      const conditions = [];

      if (params?.severity) {
        conditions.push(eq(vulnerabilities.cvssV3Severity, params.severity));
      }

      if (conditions.length > 0) {
        queryBuilder = queryBuilder.where(and(...conditions)) as typeof queryBuilder;
      }

      // Apply sorting by published date (newest first)
      queryBuilder = queryBuilder.orderBy(desc(vulnerabilities.publishedDate)) as typeof queryBuilder;

      // Apply pagination
      const limit = params?.limit || 20;
      const offset = params?.offset || 0;
      queryBuilder = queryBuilder.limit(limit).offset(offset) as typeof queryBuilder;

      const results = await queryBuilder;
      return results.map(result => ({
        id: result.id,
        description: descriptionFromSearchVector(result.id, result.searchVector, result.vendors),
        publishedDate: result.publishedDate,
        lastModifiedDate: result.lastModifiedDate,
        vulnStatus: result.vulnStatus,
        cvssV3Score: result.cvssV3Score ? parseFloat(result.cvssV3Score as any) : null,
        cvssV3Severity: result.cvssV3Severity,
        cvssV2Score: result.cvssV2Score ? parseFloat(result.cvssV2Score as any) : null,
        cvssV2Severity: result.cvssV2Severity,
        cvssVector: result.cvssVector,
        exploitabilityScore: result.exploitabilityScore ? parseFloat(result.exploitabilityScore as any) : null,
        impactScore: result.impactScore ? parseFloat(result.impactScore as any) : null,
        weaknesses: result.weaknesses || [],
        affectedProducts: [], // Dropped column
        references: [], // Dropped column
        createdAt: result.createdAt || new Date()
      }));
    } catch (error) {
      console.error('Error fetching CVEs:', error);
      return [];
    }
  }

  async getCVE(id: string): Promise<CVE | undefined> {
    try {
      const result = await this.db.select().from(vulnerabilities).where(eq(vulnerabilities.id, id)).limit(1);
      if (result.length === 0) return undefined;

      const vuln = result[0];
      return {
        id: vuln.id,
        description: descriptionFromSearchVector(vuln.id, vuln.searchVector, vuln.vendors),
        publishedDate: vuln.publishedDate,
        lastModifiedDate: vuln.lastModifiedDate,
        vulnStatus: vuln.vulnStatus,
        cvssV3Score: vuln.cvssV3Score ? parseFloat(vuln.cvssV3Score as any) : null,
        cvssV3Severity: vuln.cvssV3Severity,
        cvssV2Score: vuln.cvssV2Score ? parseFloat(vuln.cvssV2Score as any) : null,
        cvssV2Severity: vuln.cvssV2Severity,
        cvssVector: vuln.cvssVector,
        exploitabilityScore: vuln.exploitabilityScore ? parseFloat(vuln.exploitabilityScore as any) : null,
        impactScore: vuln.impactScore ? parseFloat(vuln.impactScore as any) : null,
        weaknesses: vuln.weaknesses || [],
        affectedProducts: [], // Dropped column
        references: [], // Dropped column
        createdAt: vuln.createdAt || new Date()
      };
    } catch (error) {
      console.error('Error fetching CVE:', error);
      return undefined;
    }
  }

  async createCVE(insertCVE: InsertCVE): Promise<CVE> {
    try {
      // Convert references to referenceUrls format and handle decimal types
      const vulnerabilityData: any = {
        id: insertCVE.id,
        // description: insertCVE.description, // Dropped
        publishedDate: insertCVE.publishedDate,
        lastModifiedDate: insertCVE.lastModifiedDate,
        vulnStatus: insertCVE.vulnStatus,
        cvssV3Score: insertCVE.cvssV3Score !== undefined && insertCVE.cvssV3Score !== null ? String(insertCVE.cvssV3Score) : null,
        cvssV3Severity: insertCVE.cvssV3Severity,
        cvssV2Score: insertCVE.cvssV2Score !== undefined && insertCVE.cvssV2Score !== null ? String(insertCVE.cvssV2Score) : null,
        cvssV2Severity: insertCVE.cvssV2Severity,
        cvssVector: insertCVE.cvssVector,
        weaknesses: insertCVE.weaknesses || [],
        vendors: (insertCVE as any).vendors || [],
        // referenceUrls: insertCVE.references || [], // Dropped
        createdAt: new Date()
      };

      const result = await this.db.insert(vulnerabilities).values(vulnerabilityData).returning();
      const vuln = result[0];

      return {
        id: vuln.id,
        description: insertCVE.description || "", // Use input description as fallback
        publishedDate: vuln.publishedDate,
        lastModifiedDate: vuln.lastModifiedDate,
        vulnStatus: vuln.vulnStatus,
        cvssV3Score: vuln.cvssV3Score ? parseFloat(vuln.cvssV3Score as any) : null,
        cvssV3Severity: vuln.cvssV3Severity,
        cvssV2Score: vuln.cvssV2Score ? parseFloat(vuln.cvssV2Score as any) : null,
        cvssV2Severity: vuln.cvssV2Severity,
        cvssVector: vuln.cvssVector,
        exploitabilityScore: vuln.exploitabilityScore ? parseFloat(vuln.exploitabilityScore as any) : null,
        impactScore: vuln.impactScore ? parseFloat(vuln.impactScore as any) : null,
        weaknesses: vuln.weaknesses || [],
        affectedProducts: [], // Dropped column
        references: [], // Dropped column
        createdAt: vuln.createdAt || new Date()
      };
    } catch (error) {
      console.error('Error creating CVE:', error);
      throw error;
    }
  }

  async cveExists(id: string): Promise<boolean> {
    try {
      const result = await this.db.select({ id: vulnerabilities.id }).from(vulnerabilities).where(eq(vulnerabilities.id, id)).limit(1);
      return result.length > 0;
    } catch (error) {
      console.error('Error checking if CVE exists:', error);
      return false;
    }
  }

  // Users
  async getUserByGoogleId(googleId: string): Promise<User | undefined> {
    try {
      const result = await this.db.select().from(users).where(eq(users.googleId, googleId)).limit(1);
      return result[0];
    } catch (error) {
      console.error('Error fetching user by Google ID:', error);
      return undefined;
    }
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    try {
      const result = await this.db.insert(users).values(insertUser).returning();
      return result[0];
    } catch (error) {
      console.error('Error creating user:', error);
      throw error;
    }
  }

  async updateUserLastLogin(googleId: string): Promise<User | undefined> {
    try {
      const result = await this.db.update(users)
        .set({ lastLoginAt: new Date() })
        .where(eq(users.googleId, googleId))
        .returning();
      return result[0];
    } catch (error) {
      console.error('Error updating user last login:', error);
      return undefined;
    }
  }

  async getAllUsers(): Promise<User[]> {
    try {
      return await this.db.select().from(users).orderBy(desc(users.lastLoginAt));
    } catch (error) {
      console.error('Error fetching all users:', error);
      return [];
    }
  }

  // Email Authentication Methods
  async getUserByEmail(email: string): Promise<User | undefined> {
    try {
      const result = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
      return result[0];
    } catch (error) {
      console.error('Error fetching user by email:', error);
      return undefined;
    }
  }

  async getUserByVerificationToken(token: string): Promise<User | undefined> {
    try {
      const { sql } = await import('drizzle-orm');
      const result = await this.db.select().from(users).where(
        and(
          eq(users.verificationToken, token),
          sql`${users.verificationTokenExpiry} > NOW()`
        )
      ).limit(1);
      return result[0];
    } catch (error) {
      console.error('Error fetching user by verification token:', error);
      return undefined;
    }
  }

  async getUserByResetToken(token: string): Promise<User | undefined> {
    try {
      const { sql } = await import('drizzle-orm');
      const result = await this.db.select().from(users).where(
        and(
          eq(users.resetToken, token),
          sql`${users.resetTokenExpiry} > NOW()`
        )
      ).limit(1);
      return result[0];
    } catch (error) {
      console.error('Error fetching user by reset token:', error);
      return undefined;
    }
  }

  async createEmailUser(user: {
    name: string;
    email: string;
    passwordHash: string;
    verificationToken: string | null;
    verificationTokenExpiry: Date | null;
  }): Promise<User> {
    try {
      const result = await this.db.insert(users).values({
        name: user.name,
        email: user.email,
        passwordHash: user.passwordHash,
        verificationToken: user.verificationToken,
        verificationTokenExpiry: user.verificationTokenExpiry,
        emailVerified: false,
        createdAt: new Date(),
        lastLoginAt: new Date(),
      }).returning();
      return result[0];
    } catch (error) {
      console.error('Error creating email user:', error);
      throw new Error('Failed to create user');
    }
  }

  async verifyUserEmail(userId: number): Promise<boolean> {
    try {
      const result = await this.db.update(users)
        .set({
          emailVerified: true,
          verificationToken: null,
          verificationTokenExpiry: null,
        })
        .where(eq(users.id, userId));
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      console.error('Error verifying user email:', error);
      return false;
    }
  }

  async updateUserPassword(userId: number, passwordHash: string): Promise<boolean> {
    try {
      const result = await this.db.update(users)
        .set({ passwordHash })
        .where(eq(users.id, userId));
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      console.error('Error updating user password:', error);
      return false;
    }
  }

  async setResetToken(userId: number, resetToken: string, expiry: Date): Promise<boolean> {
    try {
      const result = await this.db.update(users)
        .set({
          resetToken,
          resetTokenExpiry: expiry,
        })
        .where(eq(users.id, userId));
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      console.error('Error setting reset token:', error);
      return false;
    }
  }

  async clearResetToken(userId: number): Promise<boolean> {
    try {
      const result = await this.db.update(users)
        .set({
          resetToken: null,
          resetTokenExpiry: null,
        })
        .where(eq(users.id, userId));
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      console.error('Error clearing reset token:', error);
      return false;
    }
  }

  // Onboarding
  async updateUserOnboarding(userId: number, data: { role: string; topics: string[] }): Promise<User> {
    try {
      const result = await this.db.update(users)
        .set({
          role: data.role,
          topics: data.topics,
          hasOnboarded: true,
        })
        .where(eq(users.id, userId))
        .returning();

      if (result.length === 0) {
        throw new Error('User not found');
      }

      return result[0];
    } catch (error) {
      console.error('Error updating user onboarding:', error);
      throw error;
    }
  }

  // Watchlist Implementation
  async getWatchlistItems(userId: number): Promise<WatchlistItem[]> {
    try {
      return await this.db.select().from(watchlistItems).where(eq(watchlistItems.userId, userId)).orderBy(desc(watchlistItems.createdAt));
    } catch (error) {
      console.error('Error fetching watchlist items:', error);
      return [];
    }
  }

  async createWatchlistItem(insertWatchlistItem: InsertWatchlistItem): Promise<WatchlistItem> {
    try {
      const result = await this.db.insert(watchlistItems).values({
        userId: insertWatchlistItem.userId,
        keyword: insertWatchlistItem.keyword,
      }).returning();
      return result[0];
    } catch (error) {
      console.error('Error creating watchlist item:', error);
      throw error;
    }
  }

  async deleteWatchlistItem(id: string, userId: number): Promise<boolean> {
    try {
      const result = await this.db.delete(watchlistItems).where(and(eq(watchlistItems.id, id), eq(watchlistItems.userId, userId)));
      return (result.rowCount || 0) > 0;
    } catch (error) {
      console.error('Error deleting watchlist item:', error);
      return false;
    }
  }

  async getArticlesByKeywords(keywords: string[], limit = 50): Promise<Article[]> {
    if (!keywords.length) return [];
    try {
      // Use efficient FTS (Full Text Search) with websearch_to_tsquery for multiple keywords
      // distinct on (articles.id) to avoid duplicates if multiple keywords match
      const conditions = keywords.map(keyword => {
        return sql`to_tsvector('english', ${articles.title} || ' ' || ${articles.summary}) @@ websearch_to_tsquery('english', ${keyword})`;
      });

      return await this.db.select().from(articles)
        .where(or(...conditions))
        .orderBy(desc(articles.publishedAt))
        .limit(limit);
    } catch (error) {
      console.error('Error fetching articles by keywords:', error);
      return [];
    }
  }

  async getCVEsByKeywords(keywords: string[], limit = 50): Promise<CVE[]> {
    if (!keywords.length) return [];
    try {
      // search_vector starts with the ID. This expression matches idx_vulnerabilities_fts (migration 008).
      const anyKeyword = sql.join(keywords.map(keyword => sql`websearch_to_tsquery('english', ${keyword})`), sql` || `);
      const results = await this.newestMatchingCves(sql`to_tsvector('english', COALESCE(search_vector, '')) @@ (${anyKeyword})`, limit);

      return results.map(result => ({
        id: result.id,
        description: descriptionFromSearchVector(result.id, result.searchVector, result.vendors),
        publishedDate: result.publishedDate,
        lastModifiedDate: result.lastModifiedDate,
        vulnStatus: result.vulnStatus,
        cvssV3Score: result.cvssV3Score ? parseFloat(result.cvssV3Score as any) : null,
        cvssV3Severity: result.cvssV3Severity,
        cvssV2Score: result.cvssV2Score ? parseFloat(result.cvssV2Score as any) : null,
        cvssV2Severity: result.cvssV2Severity,
        cvssVector: result.cvssVector,
        exploitabilityScore: result.exploitabilityScore ? parseFloat(result.exploitabilityScore as any) : null,
        impactScore: result.impactScore ? parseFloat(result.impactScore as any) : null,
        weaknesses: result.weaknesses || [],
        affectedProducts: [],
        references: [],
        createdAt: result.createdAt || new Date()
      }));
    } catch (error) {
      console.error('Error fetching CVEs by keywords:', error);
      return [];
    }
  }

  async getKEVsByKeywords(keywords: string[], limit = 50): Promise<KnownExploitedVulnerability[]> {
    if (!keywords.length) return [];
    try {
      const conditions = keywords.map(keyword => {
        return sql`to_tsvector('english', ${knownExploitedVulnerabilities.vendorProject} || ' ' || ${knownExploitedVulnerabilities.product} || ' ' || ${knownExploitedVulnerabilities.vulnerabilityName} || ' ' || ${knownExploitedVulnerabilities.shortDescription}) @@ websearch_to_tsquery('english', ${keyword})`;
      });

      return await this.db.select().from(knownExploitedVulnerabilities)
        .where(or(...conditions))
        .orderBy(desc(knownExploitedVulnerabilities.dateAdded))
        .limit(limit);
    } catch (error) {
      console.error('Error fetching KEVs by keywords:', error);
      return [];
    }
  }

  // CISA KEV
  async getKnownExploitedVulnerabilities(params?: { limit?: number; offset?: number; vendorProject?: string; knownRansomwareCampaignUse?: string; sort?: string }): Promise<(KnownExploitedVulnerability & { cvssV3Score: number | null, cvssV3Severity: string | null })[]> {
    console.log('getKnownExploitedVulnerabilities called with params:', params);
    try {
      let queryBuilder = this.db.select({
        cveID: knownExploitedVulnerabilities.cveID,
        vendorProject: knownExploitedVulnerabilities.vendorProject,
        product: knownExploitedVulnerabilities.product,
        vulnerabilityName: knownExploitedVulnerabilities.vulnerabilityName,
        dateAdded: knownExploitedVulnerabilities.dateAdded,
        shortDescription: knownExploitedVulnerabilities.shortDescription,
        requiredAction: knownExploitedVulnerabilities.requiredAction,
        dueDate: knownExploitedVulnerabilities.dueDate,
        knownRansomwareCampaignUse: knownExploitedVulnerabilities.knownRansomwareCampaignUse,
        notes: knownExploitedVulnerabilities.notes,
        createdAt: knownExploitedVulnerabilities.createdAt,
        updatedAt: knownExploitedVulnerabilities.updatedAt,
        cvssV3Score: vulnerabilities.cvssV3Score,
        cvssV3Severity: vulnerabilities.cvssV3Severity
      })
        .from(knownExploitedVulnerabilities)
        .leftJoin(vulnerabilities, eq(knownExploitedVulnerabilities.cveID, vulnerabilities.id));

      const conditions = [];

      if (params?.vendorProject) {
        conditions.push(eq(knownExploitedVulnerabilities.vendorProject, params.vendorProject));
      }

      if (params?.knownRansomwareCampaignUse) {
        conditions.push(eq(knownExploitedVulnerabilities.knownRansomwareCampaignUse, params.knownRansomwareCampaignUse));
      }

      if (conditions.length > 0) {
        // @ts-ignore - complex query builder types
        queryBuilder.where(and(...conditions));
      }

      // Sort
      const sort = params?.sort || 'newest';
      // @ts-ignore
      if (sort === 'oldest') {
        queryBuilder.orderBy(asc(knownExploitedVulnerabilities.dateAdded), asc(knownExploitedVulnerabilities.cveID));
      } else {
        // cve_id breaks ties: many entries share a date, and without it pages repeat or skip entries.
        queryBuilder.orderBy(desc(knownExploitedVulnerabilities.dateAdded), desc(knownExploitedVulnerabilities.cveID));
      }

      // Pagination
      const limit = params?.limit || 50;
      const offset = params?.offset || 0;
      // @ts-ignore
      queryBuilder.limit(limit).offset(offset);

      const rows = await queryBuilder;

      // Parse decimal scores to numbers
      return rows.map(row => ({
        ...row,
        cvssV3Score: row.cvssV3Score ? parseFloat(row.cvssV3Score as unknown as string) : null
      }));
    } catch (error) {
      console.error('Error fetching KEVs:', error);
      return [];
    }
  }

  /** How many KEV entries match the same filters as getKnownExploitedVulnerabilities (for page counts). */
  async countKnownExploitedVulnerabilities(params?: { vendorProject?: string; knownRansomwareCampaignUse?: string }): Promise<number> {
    try {
      const conditions = [];
      if (params?.vendorProject) {
        conditions.push(eq(knownExploitedVulnerabilities.vendorProject, params.vendorProject));
      }
      if (params?.knownRansomwareCampaignUse) {
        conditions.push(eq(knownExploitedVulnerabilities.knownRansomwareCampaignUse, params.knownRansomwareCampaignUse));
      }
      const query = this.db.select({ count: sql<number>`count(*)` }).from(knownExploitedVulnerabilities);
      // @ts-ignore - complex query builder types
      const rows = await (conditions.length > 0 ? query.where(and(...conditions)) : query);
      return Number(rows[0]?.count ?? 0);
    } catch (error) {
      console.error('Error counting KEVs:', error);
      return 0;
    }
  }

  async getKnownExploitedVulnerability(cveID: string): Promise<KnownExploitedVulnerability | undefined> {
    try {
      const result = await this.db.select().from(knownExploitedVulnerabilities).where(eq(knownExploitedVulnerabilities.cveID, cveID)).limit(1);
      return result[0];
    } catch (error) {
      console.error('Error fetching KEV:', error);
      return undefined;
    }
  }

  async createKnownExploitedVulnerability(insertKev: InsertKnownExploitedVulnerability): Promise<KnownExploitedVulnerability> {
    try {
      const result = await this.db.insert(knownExploitedVulnerabilities).values({
        ...insertKev,
        createdAt: new Date(),
        updatedAt: new Date()
      }).onConflictDoUpdate({
        target: knownExploitedVulnerabilities.cveID,
        set: {
          vendorProject: insertKev.vendorProject,
          product: insertKev.product,
          vulnerabilityName: insertKev.vulnerabilityName,
          dateAdded: insertKev.dateAdded,
          shortDescription: insertKev.shortDescription,
          requiredAction: insertKev.requiredAction,
          dueDate: insertKev.dueDate,
          knownRansomwareCampaignUse: insertKev.knownRansomwareCampaignUse,
          notes: insertKev.notes,
          updatedAt: new Date()
        }
      }).returning();
      return result[0];
    } catch (error) {
      console.error('Error creating/updating KEV:', error);
      throw error;
    }
  }

  async batchCreateKnownExploitedVulnerabilities(kevs: InsertKnownExploitedVulnerability[]): Promise<KnownExploitedVulnerability[]> {
    try {
      if (kevs.length === 0) return [];

      // Drizzle supports batch insert with values array
      const result = await this.db.insert(knownExploitedVulnerabilities)
        .values(kevs.map(kev => ({
          ...kev,
          createdAt: new Date(),
          updatedAt: new Date()
        })))
        .onConflictDoUpdate({
          target: knownExploitedVulnerabilities.cveID,
          set: {
            vendorProject: sql`excluded.vendor_project`,
            product: sql`excluded.product`,
            vulnerabilityName: sql`excluded.vulnerability_name`,
            dateAdded: sql`excluded.date_added`,
            shortDescription: sql`excluded.short_description`,
            requiredAction: sql`excluded.required_action`,
            dueDate: sql`excluded.due_date`,
            knownRansomwareCampaignUse: sql`excluded.known_ransomware_campaign_use`,
            notes: sql`excluded.notes`,
            updatedAt: new Date()
          }
        })
        .returning();

      return result;
    } catch (error) {
      console.error('Error batch creating/updating KEVs:', error);
      throw error;
    }
  }

  async kevExists(cveID: string): Promise<boolean> {
    try {
      const result = await this.db.select({ id: knownExploitedVulnerabilities.cveID }).from(knownExploitedVulnerabilities).where(eq(knownExploitedVulnerabilities.cveID, cveID)).limit(1);
      return result.length > 0;
    } catch (error) {
      console.error('Error checking if KEV exists:', error);
      return false;
    }
  }

  async getKevVendors(): Promise<{ vendorProject: string; count: number }[]> {
    try {
      const { sql } = await import('drizzle-orm');
      const result = await this.db
        .select({
          vendorProject: knownExploitedVulnerabilities.vendorProject,
          count: sql<number>`count(*)::int`,
        })
        .from(knownExploitedVulnerabilities)
        .groupBy(knownExploitedVulnerabilities.vendorProject)
        .orderBy(desc(sql`count(*)`));

      return result;
    } catch (error) {
      console.error('Error fetching KEV vendors:', error);
      return [];
    }
  }

  async getKevCatalog(): Promise<{ vendor: string; count: number; products: { product: string; count: number }[] }[]> {
    try {
      const rows = await this.db
        .select({
          vendor: knownExploitedVulnerabilities.vendorProject,
          product: knownExploitedVulnerabilities.product,
          count: sql<number>`count(*)::int`,
        })
        .from(knownExploitedVulnerabilities)
        .groupBy(knownExploitedVulnerabilities.vendorProject, knownExploitedVulnerabilities.product);
      const byVendor = new Map<string, { vendor: string; count: number; products: { product: string; count: number }[] }>();
      for (const row of rows) {
        const entry = byVendor.get(row.vendor) ?? { vendor: row.vendor, count: 0, products: [] };
        entry.count += row.count;
        entry.products.push({ product: row.product, count: row.count });
        byVendor.set(row.vendor, entry);
      }
      const catalog = Array.from(byVendor.values()).sort((a, b) => b.count - a.count || a.vendor.localeCompare(b.vendor));
      for (const entry of catalog) entry.products.sort((a, b) => b.count - a.count || a.product.localeCompare(b.product));
      return catalog;
    } catch (error) {
      console.error('Error fetching KEV catalog:', error);
      return [];
    }
  }

  async getKevExposure(items: { vendor: string; product: string }[], limit: number): Promise<import('../client/src/lib/exposure.js').ExposureEntry[]> {
    if (items.length === 0) return [];
    const k = knownExploitedVulnerabilities;
    // Names match exactly, ignoring case: the visitor picks them from the catalog list or follows a shared link.
    const match = items.map((item) =>
      item.product
        ? and(sql`lower(${k.vendorProject}) = ${item.vendor.toLowerCase()}`, sql`lower(${k.product}) = ${item.product.toLowerCase()}`)
        : sql`lower(${k.vendorProject}) = ${item.vendor.toLowerCase()}`,
    );
    const rows = await this.db
      .select({
        cveId: k.cveID,
        vendor: k.vendorProject,
        product: k.product,
        name: k.vulnerabilityName,
        dateAdded: k.dateAdded,
        dueDate: k.dueDate,
        ransomware: k.knownRansomwareCampaignUse,
        cvssScore: vulnerabilities.cvssV3Score,
        epss: vulnerabilities.epssScore,
      })
      .from(k)
      .leftJoin(vulnerabilities, eq(k.cveID, vulnerabilities.id))
      .where(or(...match))
      .orderBy(desc(k.dateAdded))
      .limit(limit);
    const day = (value: Date | string | null) => (value ? new Date(value).toISOString().slice(0, 10) : null);
    const num = (value: unknown) => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
    return rows.map((row) => ({
      cveId: row.cveId,
      vendor: row.vendor,
      product: row.product,
      name: row.name,
      dateAdded: day(row.dateAdded),
      dueDate: day(row.dueDate),
      ransomware: row.ransomware === 'Known',
      cvssScore: num(row.cvssScore),
      epss: num(row.epss),
    }));
  }

  async getPrioritiseEntries(ids: string[]): Promise<import('../client/src/lib/prioritise.js').PrioritiseEntry[]> {
    if (ids.length === 0) return [];
    const k = knownExploitedVulnerabilities;
    const [vulnRows, kevRows] = await Promise.all([
      this.db
        .select({
          id: vulnerabilities.id,
          published: vulnerabilities.publishedDate,
          cvss: vulnerabilities.cvssV3Score,
          severity: vulnerabilities.cvssV3Severity,
          epss: vulnerabilities.epssScore,
          epssPercentile: vulnerabilities.epssPercentile,
          vendors: vulnerabilities.vendors,
        })
        .from(vulnerabilities)
        .where(inArray(vulnerabilities.id, ids)),
      this.db
        .select({ id: k.cveID, vendor: k.vendorProject, name: k.vulnerabilityName, added: k.dateAdded, due: k.dueDate, ransomware: k.knownRansomwareCampaignUse })
        .from(k)
        .where(inArray(k.cveID, ids)),
    ]);
    const vulnById = new Map(vulnRows.map((row) => [row.id, row]));
    const kevById = new Map(kevRows.map((row) => [row.id, row]));
    const day = (value: Date | string | null) => (value ? new Date(value).toISOString().slice(0, 10) : null);
    const num = (value: unknown) => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
    return ids.map((cveId) => {
      const vuln = vulnById.get(cveId);
      const kev = kevById.get(cveId);
      // Only a KEV entry names its vendor reliably. The vulnerability record's vendor list holds raw slugs that
      // often name bundled or unrelated products (OpenSSH lists two firewall vendors), so it is not shown.
      const vendors = kev ? [kev.vendor] : [];
      return {
        cveId,
        found: !!vuln || !!kev,
        vendors,
        name: kev?.name ?? null,
        publishedDate: day(vuln?.published ?? null),
        cvssScore: num(vuln?.cvss),
        cvssSeverity: vuln?.severity ?? null,
        epss: num(vuln?.epss),
        epssPercentile: num(vuln?.epssPercentile),
        inKev: !!kev,
        kevDateAdded: day(kev?.added ?? null),
        kevDueDate: day(kev?.due ?? null),
        ransomware: kev?.ransomware === 'Known',
      };
    });
  }

  async getRelatedArticlesForKev(params: { cveID: string; product?: string; vendor?: string; vulnerabilityName?: string; limit?: number }): Promise<Article[]> {
    try {
      const { cveID, product, vendor, vulnerabilityName, limit = 10 } = params;

      // Build HIGH PRIORITY conditions (CVE ID, product name)
      // These are precise enough to match alone
      const highPriorityConditions = [];

      // CVE ID is always high priority - very specific
      if (cveID) {
        const cveTerm = `%${cveID}%`;
        highPriorityConditions.push(or(
          ilike(articles.title, cveTerm),
          ilike(articles.summary, cveTerm)
        ));
      }

      // Product name is high priority if it's specific enough (more than 5 chars)
      if (product && product.length > 5) {
        const productTerm = `%${product}%`;
        highPriorityConditions.push(or(
          ilike(articles.title, productTerm),
          ilike(articles.summary, productTerm)
        ));
      }

      // Build COMBINED conditions (vendor + vulnerability keywords together)
      // These are only useful when combined to avoid false positives
      let combinedCondition = null;
      if (vendor && vulnerabilityName) {
        const vendorTerm = `%${vendor}%`;

        // Extract meaningful keywords (skip common words and short words)
        const skipWords = ['vulnerability', 'and', 'the', 'in', 'of', 'a', 'an', 'is', 'for', 'to', 'with', 'remote', 'code', 'execution', 'arbitrary'];
        const keywords = vulnerabilityName
          .split(/[\s,]+/)
          .filter(word => word.length > 4 && !skipWords.includes(word.toLowerCase()))
          .slice(0, 2); // Take top 2 keywords

        if (keywords.length > 0) {
          // Require BOTH vendor AND at least one keyword to match
          const keywordConditions = keywords.map(keyword => {
            const keywordTerm = `%${keyword}%`;
            return or(
              ilike(articles.title, keywordTerm),
              ilike(articles.summary, keywordTerm)
            );
          });

          // Vendor in title + keyword somewhere
          combinedCondition = and(
            ilike(articles.title, vendorTerm),
            or(...keywordConditions)
          );
        }
      }

      // Combine all conditions with OR
      const allConditions = [...highPriorityConditions];
      if (combinedCondition) {
        allConditions.push(combinedCondition);
      }

      if (allConditions.length === 0) {
        return [];
      }

      // Select only columns that exist in the database to avoid schema mismatch
      const result = await this.db
        .selectDistinct({
          id: articles.id,
          title: articles.title,
          summary: articles.summary,
          url: articles.url,
          source: articles.source,
          publishedAt: articles.publishedAt,
          threatLevel: articles.threatLevel,
          tags: articles.tags,
          readTime: articles.readTime,
          createdAt: articles.createdAt,
        })
        .from(articles)
        .where(or(...allConditions))
        .orderBy(desc(articles.publishedAt))
        .limit(limit);

      console.log(`getRelatedArticlesForKev found ${result.length} articles for CVE: ${cveID}, product: ${product}, vendor: ${vendor}`);
      return result as Article[];
    } catch (error) {
      console.error('Error fetching related articles for KEV:', error);
      return [];
    }
  }

  async getAttackVectorStats(): Promise<{ name: string; value: number; category: string }[]> {
    try {
      // Aggregate vulnerabilities by Unnesting the weaknesses array and joining with cwe_categories table.
      const result = await this.db.execute(sql`
            SELECT 
                cc.name, 
                cc.category,
                COUNT(*)::int as value
            FROM ${vulnerabilities} v
            CROSS JOIN LATERAL unnest(v.weaknesses) as w_id
            JOIN ${cweCategories} cc ON cc.id = w_id
            GROUP BY cc.name, cc.category
            ORDER BY count(*) DESC
            LIMIT 50;
         `);

      return result.rows.map(row => ({
        name: row.name as string,
        value: row.value as number,
        category: row.category as string
      }));

    } catch (error) {
      console.error("Error aggregating attack vector stats", error);
      return [];
    }
  }

  async getTop25CWEs(): Promise<{
    cweId: string;
    name: string;
    cveCount: number;
    kevCount: number;
    kevToCveRatio: number;
  }[]> {
    try {
      // Complex query to get Top 25 CWEs
      // 1. Unnest vulnerabilities to get (cve_id, cwe_id) pairs
      // 2. Join with cwe_categories to get names
      // 3. Count total CVEs per CWE
      // 4. Count KEVs by joining with known_exploited_vulnerabilities
      // 5. Calculate ratio and return top 25 by CVE count

      const result = await this.db.execute(sql`
        WITH cve_cwe AS (
          SELECT 
            v.id as cve_id,
            unnest(v.weaknesses) as cwe_id
          FROM ${vulnerabilities} v
        ),
        cwe_stats AS (
          SELECT 
            cc.id as cwe_id,
            cc.name as cwe_name,
            COUNT(DISTINCT cc_vuln.cve_id)::int as cve_count,
            COUNT(DISTINCT kv.cve_id)::int as kev_count
          FROM ${cweCategories} cc
          JOIN cve_cwe cc_vuln ON cc.id = cc_vuln.cwe_id
          LEFT JOIN ${knownExploitedVulnerabilities} kv ON cc_vuln.cve_id = kv.cve_id
          GROUP BY cc.id, cc.name
        )
        SELECT 
          cwe_id,
          cwe_name,
          cve_count,
          kev_count,
          CASE 
            WHEN cve_count > 0 THEN (kev_count::float / cve_count::float) 
            ELSE 0 
          END as kev_ratio
        FROM cwe_stats
        ORDER BY cve_count DESC
        LIMIT 25;
      `);

      return result.rows.map(row => ({
        cweId: row.cwe_id as string,
        name: row.cwe_name as string,
        cveCount: row.cve_count as number,
        kevCount: row.kev_count as number,
        kevToCveRatio: row.kev_ratio as number
      }));
    } catch (error) {
      console.error("Error fetching Top 25 CWEs:", error);
      return [];
    }
  }

  async getIndustryStats(): Promise<{ name: string; value: number }[]> {
    try {
      const result = await this.db.execute(sql`
        SELECT 
          industry as name,
          COUNT(*)::int as value
        FROM (
          SELECT jsonb_array_elements_text(targeted_industries) as industry 
          FROM ${articles}
        ) t
        GROUP BY industry
        ORDER BY value DESC
        LIMIT 10;
      `);

      return result.rows.map(row => ({
        name: row.name as string,
        value: row.value as number
      }));
    } catch (error) {
      console.error("Error fetching industry stats:", error);
      return [];
    }
  }
  // Newest CVEs matching an indexed condition. A plain "WHERE ... ORDER BY published_date LIMIT n"
  // lets Postgres walk the published-date index and test every row, which took 18 s for a word
  // that matches nothing. Collecting matches first (MATERIALIZED), keeping the top n, then
  // fetching only those rows keeps the slowest search measured at about 190 ms (WHA-50).
  private async newestMatchingCves(condition: SQL, limit: number) {
    const { rows } = await this.db.execute(sql`
      WITH matches AS MATERIALIZED (
        SELECT id, published_date FROM vulnerabilities WHERE ${condition}
      )
      SELECT id FROM matches ORDER BY published_date DESC LIMIT ${limit}
    `);
    const ids = rows.map((row: any) => row.id as string);
    if (ids.length === 0) return [];
    const found = await this.db.select().from(vulnerabilities).where(inArray(vulnerabilities.id, ids));
    const order = new Map(ids.map((id, index) => [id, index]));
    return found.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }

  // Shared by global search. Every branch uses an index from migration 008.
  private async searchCves(query: string, limit: number) {
    const trimmed = query.trim();
    if (CVE_ID_PATTERN.test(trimmed)) {
      return this.db.select().from(vulnerabilities).where(eq(vulnerabilities.id, trimmed.toUpperCase())).limit(limit);
    }
    if (/^CVE-\d{4}(-\d{0,7})?$/i.test(trimmed)) {
      return this.newestMatchingCves(sql`id LIKE ${trimmed.toUpperCase() + '%'}`, limit);
    }
    const tsQuery = buildPrefixTsQuery(trimmed);
    if (!tsQuery) return [];
    return this.newestMatchingCves(sql`to_tsvector('english', COALESCE(search_vector, '')) @@ to_tsquery('english', ${tsQuery})`, limit);
  }

  async globalSearch(query: string): Promise<{
    articles: Article[];
    cves: CVE[];
    kevs: KnownExploitedVulnerability[];
    threat_actors: ThreatGroup[];
  }> {
    try {
      const searchTerm = `%${query.toLowerCase()}%`;

      const [articlesResult, cvesResult, kevsResult, threatGroupsResult] = await Promise.all([
        // Articles
        this.db.select({
          id: articles.id,
          title: articles.title,
          summary: articles.summary,
          url: articles.url,
          source: articles.source,
          publishedAt: articles.publishedAt,
          threatLevel: articles.threatLevel,
          tags: articles.tags,
          targetedIndustries: articles.targetedIndustries,
          readTime: articles.readTime,
          createdAt: articles.createdAt,
          sourceIcon: sql<string | null>`NULL`, // Explicitly return NULL to satisfy type but avoid missing column error
        }).from(articles).where(
          or(
            ilike(articles.title, searchTerm),
            ilike(articles.summary, searchTerm)
          )
        ).limit(5),

        // CVEs: an ID or ID prefix uses idx_vulnerabilities_id_pattern; words use the full-text
        // index (idx_vulnerabilities_fts), with the last word matched as a prefix.
        this.searchCves(query, 5),

        // KEVs
        this.db.select().from(knownExploitedVulnerabilities).where(
          or(
            ilike(knownExploitedVulnerabilities.cveID, searchTerm),
            ilike(knownExploitedVulnerabilities.product, searchTerm),
            ilike(knownExploitedVulnerabilities.vendorProject, searchTerm),
            ilike(knownExploitedVulnerabilities.vulnerabilityName, searchTerm)
          )
        ).limit(5),

        // Threat Groups
        this.db.select().from(threatGroups).where(
          or(
            ilike(threatGroups.name, searchTerm),
            // simplistic search for aliases in json text representation
            sql`${threatGroups.aliases}::text ILIKE ${searchTerm}`
          )
        ).limit(5)
      ]);

      // Map CVEs to CVE interface format
      const mappedCves: CVE[] = cvesResult.map(vuln => ({
        id: vuln.id,
        description: descriptionFromSearchVector(vuln.id, vuln.searchVector, vuln.vendors),
        publishedDate: vuln.publishedDate,
        lastModifiedDate: vuln.lastModifiedDate,
        vulnStatus: vuln.vulnStatus,
        cvssV3Score: vuln.cvssV3Score ? parseFloat(vuln.cvssV3Score as any) : null,
        cvssV3Severity: vuln.cvssV3Severity,
        cvssV2Score: vuln.cvssV2Score ? parseFloat(vuln.cvssV2Score as any) : null,
        cvssV2Severity: vuln.cvssV2Severity,
        weaknesses: vuln.weaknesses || [],

        affectedProducts: [], // Dropped column
        references: [], // Dropped column
        createdAt: vuln.createdAt || new Date()
      }));

      return {
        articles: articlesResult,
        cves: mappedCves,
        kevs: kevsResult,
        threat_actors: threatGroupsResult
      };

    } catch (error) {
      console.error('Error performing global search:', error);
      return {
        articles: [],
        cves: [],
        kevs: [],
        threat_actors: []
      };
    }
  }
}