-- SPDX-License-Identifier: CC0-1.0
-- Persist USD-ordered proof_rank / proof_percentile before 90-day raw purge and track rubric_version.

ALTER TABLE company_aggregates ADD COLUMN proof_rank INTEGER;
ALTER TABLE company_aggregates ADD COLUMN proof_percentile INTEGER;
ALTER TABLE company_aggregates ADD COLUMN proof_submission_id TEXT;
ALTER TABLE company_aggregates ADD COLUMN rubric_version TEXT NOT NULL DEFAULT '2026-world-impact-v1';

ALTER TABLE rating_tokens ADD COLUMN rubric_version TEXT NOT NULL DEFAULT '2026-world-impact-v1';
ALTER TABLE verified_ratings ADD COLUMN rubric_version TEXT NOT NULL DEFAULT '2026-world-impact-v1';

CREATE TABLE IF NOT EXISTS proof_cohort_locks (
  cohort_key TEXT PRIMARY KEY,
  locked_at TEXT NOT NULL
);
