
import type { IStorage } from "../storage";
import { InsertKnownExploitedVulnerability } from "@shared/schema";
import axios from "axios";
import { getDb } from "../db.js";
import { recordDatasetFailure, recordDatasetSync, safely } from "./dataset-status.js";
import { publishKev, publishSafely } from "./cve-page-data.js";
import { fillMissingCveRecords } from "./kev-records.js";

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

        console.log(`CISA KEV fetch fetch complete. Processed: ${processedCount}, Errors: ${errorCount}`);
        // KEV entries for CVEs the NVD sync never stored would otherwise have CVE pages that use the database.
        await publishSafely("missing CVE records", () => fillMissingCveRecords(data.vulnerabilities.map(item => item.cveID)));
        // Freshness for GET /v1/status (WHA-65): a run with failed batches counts as a failure.
        await safely(errorCount === 0
            ? recordDatasetSync(getDb() as any, "kev", { sourceUpdatedAt: data.dateReleased })
            : recordDatasetFailure(getDb() as any, "kev", `${errorCount} of ${allKevs.length} KEV entries failed to save`), "KEV sync");
        return {
            success: true,
            processed: processedCount,
            errors: errorCount,
            total: data.count
        };

    } catch (error) {
        console.error("Failed to fetch CISA KEV data:", error);
        await safely(recordDatasetFailure(getDb() as any, "kev", error), "KEV failure");
        throw error;
    }
}
