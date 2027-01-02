
import type { IStorage } from "../storage";
import { InsertKnownExploitedVulnerability } from "@shared/schema";
import { knownExploitedVulnerabilities } from "../../shared/schema.js";
import { inArray, notInArray } from "drizzle-orm";
import axios from "axios";
import { neon } from "@neondatabase/serverless";
import { getDb } from "../db.js";
import { recordDatasetFailure, recordDatasetSync, safely } from "./dataset-status.js";
import { publishKev, publishSafely } from "./cve-page-data.js";
import { fillMissingCveRecords } from "./kev-records.js";
import { publishFeeds } from "./public-feeds.js";

const CISA_KEV_URL = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";

interface CisaKevItem {
    cveID: string;
    vendorProject: string;
    product: string;
    vulnerabilityName: string;
    dateAdded: string;
    shortDescription: string;
    requiredAction: string;
    dueDate: string;
    knownRansomwareCampaignUse: string;
    notes: string;
}

interface CisaKevResponse {
    title: string;
    catalogVersion: string;
    dateReleased: string;
    count: number;
    vulnerabilities: CisaKevItem[];
}

// CISA withdraws an entry now and then, one or two at a time. More than this at once is a bad download.
export const MAX_WITHDRAWN = 20;

/**
 * Deletes stored entries that are no longer in CISA's catalog and returns their CVE IDs.
 * Throws, and deletes nothing, when the catalog looks incomplete.
 */
export async function removeWithdrawnKevs(db: any, catalog: Pick<CisaKevResponse, "count" | "vulnerabilities">): Promise<string[]> {
    const listed = catalog.vulnerabilities.map(item => item.cveID);
    if (!listed.length || listed.length !== catalog.count) {
        throw new Error(`CISA says ${catalog.count} KEV entries but sent ${listed.length}; nothing removed`);
    }
    const kev = knownExploitedVulnerabilities;
    const rows: { id: string }[] = await db.select({ id: kev.cveID }).from(kev).where(notInArray(kev.cveID, listed));
    const withdrawn = rows.map(row => row.id).sort();
    if (!withdrawn.length) return [];
    if (withdrawn.length > MAX_WITHDRAWN) {
        throw new Error(`${withdrawn.length} stored KEV entries are missing from CISA's catalog, more than the limit of ${MAX_WITHDRAWN}; nothing removed`);
    }
    await db.delete(kev).where(inArray(kev.cveID, withdrawn));
    console.log(`Removed ${withdrawn.length} KEV entries CISA has withdrawn: ${withdrawn.join(", ")}`);
    return withdrawn;
}

export async function fetchCisaKevData(storage: IStorage) {
    console.log("Fetching CISA KEV data...");
    try {
        const response = await axios.get<CisaKevResponse>(CISA_KEV_URL);
        const data = response.data;

        console.log(`Fetched ${data.count} vulnerabilities from CISA KEV.`);

        // The CVE pages read KEV from R2. First, so they stay current even if the database is down.
        await publishSafely("KEV", () => publishKev(data.vulnerabilities));

        let processedCount = 0;
        let errorCount = 0;

        const allKevs: InsertKnownExploitedVulnerability[] = [];

        // Prepare all KEV objects
        for (const item of data.vulnerabilities) {
            try {
                allKevs.push({
                    cveID: item.cveID,
                    vendorProject: item.vendorProject,
                    product: item.product,
                    vulnerabilityName: item.vulnerabilityName,
                    dateAdded: new Date(item.dateAdded),
                    shortDescription: item.shortDescription,
                    requiredAction: item.requiredAction,
                    dueDate: item.dueDate ? new Date(item.dueDate) : undefined,
                    knownRansomwareCampaignUse: item.knownRansomwareCampaignUse,
                    notes: item.notes,
                });
            } catch (err) {
                console.error(`Error parsing KEV item ${item.cveID}:`, err);
                errorCount++;
            }
        }

        // Process in batches
        const BATCH_SIZE = 500;
        console.log(`Processing ${allKevs.length} KEVs in batches of ${BATCH_SIZE}...`);

        for (let i = 0; i < allKevs.length; i += BATCH_SIZE) {
            const batch = allKevs.slice(i, i + BATCH_SIZE);
            try {
                await storage.batchCreateKnownExploitedVulnerabilities(batch);
                processedCount += batch.length;
                if ((i + BATCH_SIZE) % 500 === 0) {
                    console.log(`Processed ${Math.min(i + BATCH_SIZE, allKevs.length)} items...`);
                }
            } catch (err) {
                console.error(`Error processing batch starting at index ${i}:`, err);
                errorCount += batch.length;
            }
        }

        // Only after every entry was saved. A refusal is reported as a failed sync below, for someone to look at.
        let removed: string[] = [];
        let removalError: unknown = null;
        if (errorCount === 0) {
            try {
                removed = await removeWithdrawnKevs(getDb(), data);
            } catch (err) {
                console.error("Could not remove withdrawn KEV entries:", err);
                removalError = err;
            }
        }

        console.log(`CISA KEV fetch complete. Processed: ${processedCount}, Removed: ${removed.length}, Errors: ${errorCount}`);
        // KEV entries for CVEs the NVD sync never stored would otherwise have CVE pages that use the database.
        await publishSafely("missing CVE records", () => fillMissingCveRecords(data.vulnerabilities.map(item => item.cveID)));
        // After the save and the removals, which the feeds read back from the database.
        await publishSafely("feeds", () => publishFeeds(neon(process.env.DATABASE_URL!) as any));
        // Freshness for GET /v1/status (WHA-65): a run with failed batches counts as a failure.
        const failure = errorCount > 0 ? `${errorCount} of ${allKevs.length} KEV entries failed to save` : removalError;
        await safely(failure
            ? recordDatasetFailure(getDb() as any, "kev", failure)
            : recordDatasetSync(getDb() as any, "kev", { sourceUpdatedAt: data.dateReleased }), "KEV sync");
        return {
            success: true,
            processed: processedCount,
            removed: removed.length,
            errors: errorCount,
            total: data.count
        };

    } catch (error) {
        console.error("Failed to fetch CISA KEV data:", error);
        await safely(recordDatasetFailure(getDb() as any, "kev", error), "KEV failure");
        throw error;
    }
}
