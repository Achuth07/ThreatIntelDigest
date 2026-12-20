-- Migration: complete CWE catalog and CVE counts per CWE (WHA-60)
-- Date: 2026-12-20
-- GET /v1/weaknesses reads the catalog from cwe_categories, now filled from MITRE's full CWE list
-- (scripts/ingest_cwe_catalog.ts) instead of View 1000 alone, so categories and deprecated
-- entries that NVD still assigns to CVEs resolve too. The new columns are nullable or defaulted,
-- so rows written by the older ingest_attack_types.py keep working.
-- cwe_cve_counts is the rollup behind cve_count on the detail route. It has a row for every CWE
-- a CVE references, whether or not the catalog knows it; rows without a catalog entry are the
-- data-quality report (server/services/catalog-counts.ts, findUnresolvedCwes).

ALTER TABLE cwe_categories ADD COLUMN IF NOT EXISTS kind        TEXT NOT NULL DEFAULT 'weakness';
ALTER TABLE cwe_categories ADD COLUMN IF NOT EXISTS abstraction TEXT;
ALTER TABLE cwe_categories ADD COLUMN IF NOT EXISTS status      TEXT;
ALTER TABLE cwe_categories ADD COLUMN IF NOT EXISTS parents     TEXT[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS cwe_cve_counts (
  cwe_id     TEXT PRIMARY KEY,
  cve_count  INTEGER NOT NULL DEFAULT 0,
  kev_count  INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cwe_cve_counts_cves ON cwe_cve_counts (cve_count DESC);
