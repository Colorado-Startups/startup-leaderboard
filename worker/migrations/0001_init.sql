-- D1 schema for Ascendus Startup Leaderboard: verified ratings, one-click email tokens,
-- March/April private Proof submissions with 90-day purge, and materialized public-safe aggregates.
-- Zero raw email addresses or PII stored; rater_hash holds a one-way salted SHA-256 digest.

CREATE TABLE IF NOT EXISTS verified_ratings (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  edition TEXT NOT NULL,
  target_id TEXT NOT NULL,
  rater_hash TEXT NOT NULL,
  criteria_json TEXT NOT NULL,
  weighted_score REAL NOT NULL CHECK (weighted_score >= 1.0 AND weighted_score <= 5.0),
  note TEXT,
  UNIQUE (edition, target_id, rater_hash)
);

CREATE INDEX IF NOT EXISTS idx_verified_ratings_target
  ON verified_ratings (edition, target_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS rating_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  edition TEXT NOT NULL,
  target_id TEXT NOT NULL,
  rater_hash TEXT NOT NULL,
  criteria_json TEXT NOT NULL,
  weighted_score REAL NOT NULL CHECK (weighted_score >= 1.0 AND weighted_score <= 5.0),
  note TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rating_tokens_expires
  ON rating_tokens (expires_at);

CREATE TABLE IF NOT EXISTS proof_submissions (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  cycle_year INTEGER NOT NULL,
  track TEXT NOT NULL CHECK (track IN ('revenue-growth', 'funding-growth')),
  target_id TEXT NOT NULL,
  amount_usd REAL NOT NULL CHECK (amount_usd >= 0),
  growth_pct REAL,
  private_notes TEXT NOT NULL DEFAULT '',
  submitted_at TEXT NOT NULL,
  published_at TEXT,
  purge_after TEXT,
  verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_proof_submissions_purge
  ON proof_submissions (purge_after, published_at);

CREATE INDEX IF NOT EXISTS idx_proof_submissions_target
  ON proof_submissions (target_id, cycle_year, track);

CREATE TABLE IF NOT EXISTS company_aggregates (
  target_id TEXT PRIMARY KEY,
  edition TEXT NOT NULL,
  ratings_count INTEGER NOT NULL DEFAULT 0,
  decayed_mean REAL,
  bayesian_score REAL,
  tier_id TEXT,
  tier_label TEXT,
  public_tier INTEGER NOT NULL DEFAULT 0 CHECK (public_tier IN (0, 1)),
  criteria_averages_json TEXT,
  proof_cycle_year INTEGER,
  proof_track TEXT,
  proof_display_range TEXT,
  proof_growth_pct REAL,
  proof_verified INTEGER NOT NULL DEFAULT 0 CHECK (proof_verified IN (0, 1)),
  updated_at TEXT NOT NULL
);
