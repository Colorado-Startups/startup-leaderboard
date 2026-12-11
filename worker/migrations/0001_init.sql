-- D1 schema for verified community ratings and monthly recency decay rollup.
-- Zero raw email addresses or PII stored; rater_hash holds a one-way salted digest.

CREATE TABLE IF NOT EXISTS verified_ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  edition TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('startup', 'investor')),
  target_id TEXT NOT NULL,
  rater_hash TEXT NOT NULL,
  scores_json TEXT NOT NULL,
  weighted_score REAL NOT NULL CHECK (weighted_score >= 1.0 AND weighted_score <= 5.0),
  note TEXT,
  UNIQUE (edition, target_type, target_id, rater_hash)
);

CREATE INDEX IF NOT EXISTS idx_verified_ratings_target
  ON verified_ratings (target_type, target_id, updated_at DESC);
