-- Migration: record acceptance of the API terms (WHA-73)
-- Date: 2026-12-20
-- Creating a first API key now needs the API terms accepted. The version is the date of the terms
-- accepted, so a later change to the terms can ask again. Both columns are nullable: existing users
-- and site-only users have accepted nothing.

ALTER TABLE users ADD COLUMN IF NOT EXISTS api_terms_accepted_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS api_terms_version TEXT;
