-- Migration: CVE and KEV counts per vendor and product (WHA-61)
-- Date: 2026-12-12
-- GET /v1/vendors and /v1/vendors/{name}/products read counts from these rollups instead of
-- counting live. scripts/refresh_catalog_counts.ts fills them after each hourly CVE sync and only
-- rewrites rows whose counts changed. Counts follow the /v1/cves filters: a vendor's CVEs are those
-- whose vendors list names it, a product's are those in cve_products, and kev_count is the share
-- of those in CISA KEV.

CREATE TABLE IF NOT EXISTS vendor_cve_counts (
  vendor_id     INTEGER PRIMARY KEY REFERENCES vendors(id) ON DELETE CASCADE,
  cve_count     INTEGER NOT NULL DEFAULT 0,
  kev_count     INTEGER NOT NULL DEFAULT 0,
  product_count INTEGER NOT NULL DEFAULT 0,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_vendor_cve_counts_cves ON vendor_cve_counts (cve_count DESC);

CREATE TABLE IF NOT EXISTS product_cve_counts (
  product_id INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  cve_count  INTEGER NOT NULL DEFAULT 0,
  kev_count  INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Prefix search on display names (slugs are already lowercase and use the unique indexes).
CREATE INDEX IF NOT EXISTS idx_vendors_display_name_prefix ON vendors (lower(display_name) text_pattern_ops);
CREATE INDEX IF NOT EXISTS idx_vendors_slug_prefix ON vendors (slug text_pattern_ops);
