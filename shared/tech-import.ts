// Importing followed technology from a file (WHA-89), shared by the server and the client.

/** Largest file, and largest request once compressed. Vercel refuses bodies over 4.5 MB. */
export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
export const IMPORT_MAX_COMPRESSED = 3 * 1024 * 1024;
/** Most distinct components read from one file. */
export const IMPORT_MAX_COMPONENTS = 10_000;

export type ImportFormat = 'cyclonedx' | 'spdx' | 'cpe' | 'csv';
export const IMPORT_FORMATS: Record<ImportFormat, string> = {
  cyclonedx: 'CycloneDX SBOM', spdx: 'SPDX SBOM', cpe: 'CPE list', csv: 'CSV',
};

export interface ImportTarget { type: 'vendor' | 'product'; id: number }

export interface ImportCandidate extends ImportTarget {
  label: string;
  cves: number;
}

export interface MatchedTechnology extends ImportCandidate {
  /** What the match rests on: a CPE or package URL in the file, or the vendor and product names. */
  by: 'cpe' | 'purl' | 'name';
  /** Components in the file that led here, e.g. log4j-core and log4j-api. */
  components: string[];
}

export interface UnsureTechnology { component: string; candidates: ImportCandidate[] }

export interface ImportPreview {
  format: ImportFormat;
  components: number;
  matched: MatchedTechnology[];
  unsure: UnsureTechnology[];
  unmatched: string[];
  /** Vendors and products this project follows now. */
  current: (ImportTarget & { label: string })[];
  /** How many vendors and products this project can follow in all, given the user's plan. */
  slots: number;
}

export type ImportMode = 'add' | 'replace';
export interface ImportResult { added: number; removed: number; total: number }

export const targetKey = (t: ImportTarget) => `${t.type}:${t.id}`;
