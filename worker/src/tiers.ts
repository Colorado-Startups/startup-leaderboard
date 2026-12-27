// Startup Leaderboard Fan Favorites tier rubric, Bayesian shrinkage, 24-month recency decay, and 90-day Proof helpers.

export const RATING_MIN_PUBLIC = 5;
export const BAYESIAN_SHRINKAGE_M = 10;
export const BAYESIAN_PRIOR_MEAN = 3.0;
export const DECAY_HALF_LIFE_MONTHS = 24;
export const DEFAULT_VISIBILITY_MODE = "top-public" as const;
export const RAW_PROOF_PURGE_DAYS = 90;
export const RUBRIC_VERSION = "2026-world-impact-v1" as const;

export type VisibilityMode = "top-public" | "full-public";
export type ProofTrack = "revenue-growth" | "funding-growth";

export interface RatingTier {
  readonly id: string;
  readonly label: string;
  readonly mascot: "titan" | "dwarf" | "gnome" | "gremlin" | "goblin";
  readonly min: number;
  readonly max: number;
  readonly publicDefault: boolean;
}

export interface CriterionSpec {
  readonly id: string;
  readonly label: string;
  readonly weight: number;
}

export const STARTUP_CRITERIA: readonly CriterionSpec[] = [
  { id: "product_innovation", label: "Product Magic & Craft", weight: 0.2 },
  { id: "customer_traction", label: "Real Customer Love", weight: 0.2 },
  { id: "founder_grit", label: "Founder Grit", weight: 0.15 },
  { id: "colorado_impact", label: "World & Colorado Good", weight: 0.15 },
  { id: "team_culture", label: "Dream Team Culture", weight: 0.1 },
  { id: "market_ambition", label: "Bold Bet", weight: 0.1 },
  { id: "momentum", label: "Shipping Velocity", weight: 0.1 },
];

export const RATING_TIERS: readonly RatingTier[] = [
  { id: "peak-backer", label: "Rocket Titan", mascot: "titan", min: 4.3, max: 5.0, publicDefault: true },
  { id: "basecamp-ally", label: "Builder Dwarf", mascot: "dwarf", min: 3.6, max: 4.29, publicDefault: true },
  { id: "trail-partner", label: "Tinker Gnome", mascot: "gnome", min: 2.8, max: 3.59, publicDefault: true },
  { id: "rocky-path", label: "Bug Gremlin", mascot: "gremlin", min: 2.0, max: 2.79, publicDefault: false },
  { id: "greedy-goblin", label: "Hype Goblin", mascot: "goblin", min: 1.0, max: 1.99, publicDefault: false },
];

const MS_PER_DAY = 86_400_000;

export function clampPercentile(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function clampRating(score: number): number {
  return Math.max(1, Math.min(5, score));
}

export function roundRating(score: number): number {
  return clampRating(Math.round(score * 1000) / 1000);
}

export function tierForScore(score: number): RatingTier {
  if (!Number.isFinite(score) || score < 1 || score > 5) {
    throw new Error("score must be between 1 and 5");
  }
  if (score >= 4.3) return RATING_TIERS[0]!;
  if (score >= 3.6) return RATING_TIERS[1]!;
  if (score >= 2.8) return RATING_TIERS[2]!;
  if (score >= 2.0) return RATING_TIERS[3]!;
  return RATING_TIERS[4]!;
}

export function recencyDecayWeight(monthsAgo: number, halfLifeMonths = DECAY_HALF_LIFE_MONTHS): number {
  if (!Number.isFinite(monthsAgo) || monthsAgo < 0) throw new Error("monthsAgo must be nonnegative");
  if (!Number.isFinite(halfLifeMonths) || halfLifeMonths <= 0) throw new Error("halfLifeMonths must be positive");
  return Math.pow(0.5, monthsAgo / halfLifeMonths);
}

export function decayedWeightedMean(
  entries: ReadonlyArray<{ readonly score: number; readonly monthsAgo: number }>,
  halfLifeMonths = DECAY_HALF_LIFE_MONTHS,
): number | null {
  if (entries.length === 0) return null;
  let weightedSum = 0;
  let totalWeight = 0;
  for (const entry of entries) {
    if (!Number.isFinite(entry.score) || entry.score < 1 || entry.score > 5) {
      throw new Error("score must be between 1 and 5");
    }
    const weight = recencyDecayWeight(entry.monthsAgo, halfLifeMonths);
    weightedSum += entry.score * weight;
    totalWeight += weight;
  }
  return totalWeight > 0 ? clampRating(weightedSum / totalWeight) : null;
}

export function weightedCriterionScore(
  ratings: Readonly<Record<string, number>>,
  criteria: readonly CriterionSpec[] = STARTUP_CRITERIA,
): number {
  let sum = 0;
  for (const criterion of criteria) {
    const val = ratings[criterion.id];
    if (typeof val !== "number" || !Number.isFinite(val) || val < 1 || val > 5) {
      throw new Error(`invalid or missing criterion rating: ${criterion.id}`);
    }
    sum += val * criterion.weight;
  }
  return roundRating(sum);
}

export function bayesianScore(
  rawAvg: number,
  count: number,
  m = BAYESIAN_SHRINKAGE_M,
  prior = BAYESIAN_PRIOR_MEAN,
): number {
  if (!Number.isFinite(rawAvg) || !Number.isInteger(count) || count < 0) {
    throw new Error("invalid rating summary");
  }
  if (!Number.isFinite(m) || m <= 0 || prior < 1 || prior > 5) {
    throw new Error("invalid Bayesian parameters");
  }
  return (count * rawAvg + m * prior) / (count + m);
}

export function isTierPublic(
  tier: RatingTier,
  ratingsCount: number,
  mode: VisibilityMode = DEFAULT_VISIBILITY_MODE,
  minPublicRatings = RATING_MIN_PUBLIC,
): boolean {
  if (!Number.isInteger(ratingsCount) || ratingsCount < minPublicRatings) return false;
  return mode === "full-public" || tier.publicDefault;
}

export function formatProofRangeUsd(amountUsd: number): string {
  if (!Number.isFinite(amountUsd) || amountUsd < 0) {
    throw new Error("amountUsd must be nonnegative");
  }
  if (amountUsd < 10_000) return "$0 to $10K";
  if (amountUsd < 200_000) return "$10K to $200K";
  if (amountUsd < 1_000_000) return "$200K to $1M";
  if (amountUsd < 10_000_000) return "$1M to $10M";
  if (amountUsd < 100_000_000) return "$10M to $100M";
  return "$100M+";
}

export function computePurgeTimestamp(publishedAtIso: string, purgeDays = RAW_PROOF_PURGE_DAYS): string {
  const ms = Date.parse(publishedAtIso);
  if (!Number.isFinite(ms)) throw new Error("publishedAtIso must be a valid ISO timestamp");
  return new Date(ms + purgeDays * MS_PER_DAY).toISOString();
}

export interface ProofRetentionRow {
  readonly id: string;
  readonly publishedAt: string | null;
  readonly purgeAfter: string | null;
}

export function selectExpiredProofIds(
  submissions: readonly ProofRetentionRow[],
  nowIso: string = new Date().toISOString(),
  defaultPurgeDays = RAW_PROOF_PURGE_DAYS,
): string[] {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) throw new Error("nowIso must be valid ISO timestamp");
  return submissions
    .filter((s) => {
      const effectivePurge =
        s.purgeAfter ?? (s.publishedAt ? computePurgeTimestamp(s.publishedAt, defaultPurgeDays) : null);
      if (!effectivePurge) return false;
      const purgeMs = Date.parse(effectivePurge);
      return Number.isFinite(purgeMs) && purgeMs <= nowMs;
    })
    .map((s) => s.id);
}
