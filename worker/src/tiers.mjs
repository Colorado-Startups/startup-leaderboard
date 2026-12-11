export const RATING_MIN_PUBLIC = 5;
export const BAYESIAN_SHRINKAGE_M = 10;
export const DECAY_HALF_LIFE_MONTHS = 24;
export const DEFAULT_VISIBILITY_MODE = "top-public";

export const RATING_TIERS = [
  { id: "peak-backer", label: "Peak Backer", min: 4.3, max: 5.0, publicDefault: true },
  { id: "basecamp-ally", label: "Basecamp Ally", min: 3.6, max: 4.29, publicDefault: true },
  { id: "trail-partner", label: "Trail Partner", min: 2.8, max: 3.59, publicDefault: true },
  { id: "rocky-path", label: "Rocky Path", min: 2.0, max: 2.79, publicDefault: false },
  { id: "greedy-goblin", label: "Greedy Goblin", min: 1.0, max: 1.99, publicDefault: false },
];

export function tierForScore(score) {
  if (!Number.isFinite(score) || score < 1 || score > 5) {
    throw new Error("score must be between 1 and 5");
  }
  if (score >= 4.3) return RATING_TIERS[0];
  if (score >= 3.6) return RATING_TIERS[1];
  if (score >= 2.8) return RATING_TIERS[2];
  if (score >= 2.0) return RATING_TIERS[3];
  return RATING_TIERS[4];
}

export function recencyDecayWeight(monthsAgo, halfLifeMonths = DECAY_HALF_LIFE_MONTHS) {
  if (!Number.isFinite(monthsAgo) || monthsAgo < 0) throw new Error("monthsAgo must be nonnegative");
  if (!Number.isFinite(halfLifeMonths) || halfLifeMonths <= 0) throw new Error("halfLifeMonths must be positive");
  return Math.pow(0.5, monthsAgo / halfLifeMonths);
}

export function isTierPublic(tier, ratingsCount, mode = DEFAULT_VISIBILITY_MODE) {
  if (!Number.isInteger(ratingsCount) || ratingsCount < RATING_MIN_PUBLIC) return false;
  return mode === "full-public" || tier.publicDefault;
}
