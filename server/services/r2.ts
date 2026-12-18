
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import type { CveChangeEvent } from '../../shared/cve-history.js';

if (!process.env.R2_ACCOUNT_ID || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY || !process.env.R2_BUCKET_NAME) {
    console.error("Missing R2 environment variables");
}


let r2Client: S3Client | null = null;
const BUCKET_NAME = process.env.R2_BUCKET_NAME || 'whatcyber-datalake';

function getR2() {
    if (r2Client) return r2Client;

    if (!process.env.R2_ACCOUNT_ID || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY) {
        console.error("Missing R2 environment variables during initialization");
        // We might still return a client to avoid crashing, but it won't work
    }

    const endpoint = process.env.R2_ENDPOINT_URL || (process.env.R2_ACCOUNT_ID ? `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : undefined);

    r2Client = new S3Client({
        region: 'auto',
        endpoint,
        credentials: {
            accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
            secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
        },
    });
    return r2Client;
}

export async function uploadCveToR2(cveId: string, data: any) {
    try {
        const r2 = getR2();
        const key = `cves/${cveId}.json`;
        const command = new PutObjectCommand({
            Bucket: BUCKET_NAME,
            Key: key,
            Body: JSON.stringify(data),
            ContentType: 'application/json',
        });
        await r2.send(command);
        return true;
    } catch (error) {
        console.error(`Failed to upload ${cveId} to R2:`, error);
        return false;
    }
}

export async function fetchCveFromR2(cveId: string) {
    try {
        const r2 = getR2();
        const key = `cves/${cveId}.json`;
        const command = new GetObjectCommand({
            Bucket: BUCKET_NAME,
            Key: key,
        });
        const response = await r2.send(command);
        if (!response.Body) return null;
        const str = await response.Body.transformToString();
        return JSON.parse(str);
    } catch (error) {
        console.error(`Failed to fetch ${cveId} from R2:`, error);
        return null; // Return null to fallback (though fallback data is empty now)
    }
}

// Unlike fetchCveFromR2, a failed read throws: callers merge into what they read,
// so treating an outage as "no file" would overwrite stored data.
async function readR2Json<T>(key: string): Promise<T | null> {
    try {
        const response = await getR2().send(new GetObjectCommand({ Bucket: BUCKET_NAME, Key: key }));
        if (!response.Body) return null;
        return JSON.parse(await response.Body.transformToString()) as T;
    } catch (error: any) {
        if (error?.name === 'NoSuchKey' || error?.$metadata?.httpStatusCode === 404) {
            return null;
        }
        throw error;
    }
}

async function writeR2Json(key: string, data: unknown): Promise<void> {
    await getR2().send(new PutObjectCommand({
        Bucket: BUCKET_NAME,
        Key: key,
        Body: JSON.stringify(data),
        ContentType: 'application/json',
    }));
}

// A CVE's record, or null when there is none. Unlike fetchCveFromR2, an outage throws, so a page is
// never served as "not found" because storage was down.
export async function readStoredCve(cveId: string): Promise<any | null> {
    return readR2Json<any>(`cves/${cveId}.json`);
}

// Shared files for the CVE pages (server/services/cve-page-data.ts).
export async function readPageData<T>(key: string): Promise<T | null> {
    return readR2Json<T>(`page-data/${key}`);
}

export async function writePageData(key: string, data: unknown): Promise<void> {
    await writeR2Json(`page-data/${key}`, data);
}

export async function getCveHistory(cveId: string): Promise<CveChangeEvent[]> {
    return (await readR2Json<CveChangeEvent[]>(`cve-history/${cveId}.json`)) ?? [];
}

export async function saveCveHistory(cveId: string, changes: CveChangeEvent[]): Promise<void> {
    await writeR2Json(`cve-history/${cveId}.json`, changes);
}

export interface NvdSyncState {
    lastSyncedAt: string;
}

export async function getNvdSyncState(): Promise<NvdSyncState | null> {
    return readR2Json<NvdSyncState>('sync/nvd-state.json');
}

export async function saveNvdSyncState(state: NvdSyncState): Promise<void> {
    await writeR2Json('sync/nvd-state.json', state);
}

export interface EpssSyncState {
    scoreDate: string;
    modelVersion: string;
}

export async function getEpssSyncState(): Promise<EpssSyncState | null> {
    return readR2Json<EpssSyncState>('sync/epss-state.json');
}

export async function saveEpssSyncState(state: EpssSyncState): Promise<void> {
    await writeR2Json('sync/epss-state.json', state);
}

// CVE List sync (WHA-53): the delta-log fetch time the last run processed up to.
export interface CvelistSyncState {
    lastFetchTime: string;
}

export async function getCvelistSyncState(): Promise<CvelistSyncState | null> {
    return readR2Json<CvelistSyncState>('sync/cvelist-state.json');
}

export async function saveCvelistSyncState(state: CvelistSyncState): Promise<void> {
    await writeR2Json('sync/cvelist-state.json', state);
}

// false only when R2 says the record does not exist; any other failure throws.
export async function cveRecordExists(cveId: string): Promise<boolean> {
    try {
        await getR2().send(new HeadObjectCommand({ Bucket: BUCKET_NAME, Key: `cves/${cveId}.json` }));
        return true;
    } catch (error: any) {
        if (error?.name === 'NotFound' || error?.$metadata?.httpStatusCode === 404) return false;
        throw error;
    }
}

export async function checkCveInR2(cveId: string) {
    try {
        const r2 = getR2();
        const key = `cves/${cveId}.json`;
        const command = new HeadObjectCommand({
            Bucket: BUCKET_NAME,
            Key: key,
        });
        await r2.send(command);
        return true;
    } catch (error) {
        return false;
    }
}
