// Self-typed Cloudflare D1 bindings, 24-month recency decay Bayesian rollup, and 90-day Proof purge.

import type { FanFavoriteEntry, FanFavoritesBundle, GrowthRankingEntry, StartupsBundle } from "../../mcp/core.ts";
import {
  BAYESIAN_PRIOR_MEAN,
  BAYESIAN_SHRINKAGE_M,
  DECAY_HALF_LIFE_MONTHS,
  DEFAULT_VISIBILITY_MODE,
  RATING_MIN_PUBLIC,
  RAW_PROOF_PURGE_DAYS,
  RUBRIC_VERSION,
  STARTUP_CRITERIA,
  bayesianScore,
  clampPercentile,
  decayedWeightedMean,
  formatProofRangeUsd,
  isTierPublic,
  roundRating,
  selectExpiredProofIds,
  tierForScore,
  type VisibilityMode,
} from "./tiers.ts";

export interface D1Meta {
  readonly changes?: number;
  readonly duration?: number;
  readonly last_row_id?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  readonly results: T[];
  readonly success: boolean;
  readonly meta?: D1Meta;
}

export interface D1ExecResult {
  readonly count: number;
  readonly duration: number;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  raw<T = unknown[]>(options?: { readonly columnNames?: boolean }): Promise<T[]>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: readonly D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<D1ExecResult>;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface ScheduledController {
  readonly cron?: string;
  readonly scheduledTime?: number;
}

export interface WorkerEnv {
  readonly DB?: D1Database;
  readonly EDITION?: string;
  readonly VISIBILITY_MODE?: string;
  readonly SITE_URL?: string;
  readonly TURNSTILE_SECRET_KEY?: string;
  readonly VERIFIED_SESSION_SECRET?: string;
  readonly EMAIL_WEBHOOK_URL?: string;
  readonly DEMO_ALLOW_TEST_TOKENS?: string;
  readonly ALLOW_DEMO_TOKEN_PREVIEW?: string;
  readonly REBUILD_WEBHOOK_URL?: string;
}

interface VerifiedRatingRow {
  readonly target_id: string;
  readonly weighted_score: number;
  readonly criteria_json: string;
  readonly updated_at: string;
}

interface ProofSubmissionRow {
  readonly id: string;
  readonly target_id: string;
  readonly cycle_year: number;
  readonly track: string;
  readonly amount_usd: number;
  readonly growth_pct: number | null;
  readonly submitted_at: string;
  readonly published_at: string | null;
  readonly purge_after: string | null;
  readonly verified: number;
}

interface AggregateRow {
  readonly target_id: string;
  readonly edition: string;
  readonly ratings_count: number;
  readonly decayed_mean: number | null;
  readonly bayesian_score: number | null;
  readonly tier_id: string | null;
  readonly tier_label: string | null;
  readonly public_tier: number;
  readonly criteria_averages_json: string | null;
  readonly proof_cycle_year: number | null;
  readonly proof_track: string | null;
  readonly proof_display_range: string | null;
  readonly proof_growth_pct: number | null;
  readonly proof_rank: number | null;
  readonly proof_percentile: number | null;
  readonly proof_submission_id: string | null;
  readonly proof_verified: number;
  readonly rubric_version: string | null;
  readonly updated_at: string;
}

export function resolveVisibilityMode(env?: Pick<WorkerEnv, "VISIBILITY_MODE">): VisibilityMode {
  return env?.VISIBILITY_MODE === "full-public" ? "full-public" : DEFAULT_VISIBILITY_MODE;
}

export function resolveEdition(env?: Pick<WorkerEnv, "EDITION">): string {
  return env?.EDITION?.trim() || "2026-honorees";
}

function monthsBetween(fromIso: string, toIso: string): number {
  const fromMs = Date.parse(fromIso);
  const toMs = Date.parse(toIso);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return 0;
  return (toMs - fromMs) / (30.4375 * 86_400_000);
}

function parseNumericMap(raw: string | null): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function companyExistsInBundle(bundle: StartupsBundle, targetId: string): boolean {
  return (bundle.companies ?? []).some((c) => c.id === targetId);
}

export async function recomputeCompanyAggregates(
  db: D1Database,
  bundle: StartupsBundle,
  options: {
    readonly edition?: string;
    readonly visibilityMode?: VisibilityMode;
    readonly nowIso?: string;
  } = {},
): Promise<void> {
  const edition = options.edition ?? "2026-honorees";
  const visibilityMode = options.visibilityMode ?? DEFAULT_VISIBILITY_MODE;
  const nowIso = options.nowIso ?? new Date().toISOString();
  const allowedIds = new Set((bundle.companies ?? []).map((c) => c.id));

  const ratingsRes = await db
    .prepare(
      "SELECT target_id, weighted_score, criteria_json, updated_at FROM verified_ratings",
    )
    .all<VerifiedRatingRow>();

  const groupedRatings = new Map<string, VerifiedRatingRow[]>();
  for (const row of ratingsRes.results) {
    if (!allowedIds.has(row.target_id)) continue;
    const list = groupedRatings.get(row.target_id);
    if (list) list.push(row);
    else groupedRatings.set(row.target_id, [row]);
  }

  const proofRes = await db
    .prepare(
      `SELECT id, target_id, cycle_year, track, amount_usd, growth_pct, submitted_at, published_at, purge_after, verified
       FROM proof_submissions
       WHERE verified = 1 AND published_at IS NOT NULL
       ORDER BY cycle_year DESC, submitted_at DESC, published_at DESC, rowid DESC`,
    )
    .all<ProofSubmissionRow>();

  const proofRowsByTarget = new Map<string, ProofSubmissionRow[]>();
  for (const row of proofRes.results) {
    if (!allowedIds.has(row.target_id)) continue;
    const rows = proofRowsByTarget.get(row.target_id) ?? [];
    rows.push(row);
    proofRowsByTarget.set(row.target_id, rows);
  }

  const existingRes = await db
    .prepare(
      `SELECT target_id, proof_cycle_year, proof_track, proof_display_range, proof_growth_pct, proof_rank, proof_percentile, proof_submission_id, proof_verified
       FROM company_aggregates`,
    )
    .all<Pick<
      AggregateRow,
      | "target_id"
      | "proof_cycle_year"
      | "proof_track"
      | "proof_display_range"
      | "proof_growth_pct"
      | "proof_rank"
      | "proof_percentile"
      | "proof_submission_id"
      | "proof_verified"
    >>();
  const existingByTarget = new Map(existingRes.results.map((r) => [r.target_id, r]));

  const locksRes = await db
    .prepare("SELECT cohort_key FROM proof_cohort_locks")
    .all<{ readonly cohort_key: string }>();

  // Compute USD-ordered competition rank and percentile per (track, cycle_year) before raw submissions purge.
  const allLiveProofRows = [...proofRowsByTarget.values()].flat();
  const expiredProofIds = new Set(
    selectExpiredProofIds(
      allLiveProofRows.map((r) => ({
        id: r.id,
        publishedAt: r.published_at,
        purgeAfter: r.purge_after,
      })),
      nowIso,
      RAW_PROOF_PURGE_DAYS,
    ),
  );
  const purgedCohorts = new Set<string>(locksRes.results.map((r) => r.cohort_key));
  const newlyLockedCohorts = new Set<string>();
  const earliestExpiryByCohort = new Map<string, number>();
  for (const row of existingByTarget.values()) {
    if (!allowedIds.has(row.target_id)) continue;
    if (
      row.proof_verified === 1 &&
      row.proof_track &&
      row.proof_cycle_year !== null &&
      row.proof_rank !== null
    ) {
      const key = `${row.proof_track}:${row.proof_cycle_year}`;
      if (purgedCohorts.has(key)) continue;
      const targetCohortRows = (proofRowsByTarget.get(row.target_id) ?? []).filter(
        (r) => r.track === row.proof_track && r.cycle_year === row.proof_cycle_year,
      );
      const backingRow =
        row.proof_submission_id !== null
          ? targetCohortRows.find((r) => r.id === row.proof_submission_id)
          : targetCohortRows[0];
      if (!backingRow) {
        purgedCohorts.add(key);
        newlyLockedCohorts.add(key);
      } else if (expiredProofIds.has(backingRow.id)) {
        const effPurgeIso =
          backingRow.purge_after ??
          new Date(Date.parse(backingRow.published_at!) + RAW_PROOF_PURGE_DAYS * 86_400_000).toISOString();
        const effPurgeMs = Date.parse(effPurgeIso);
        if (Number.isFinite(effPurgeMs)) {
          const prev = earliestExpiryByCohort.get(key);
          if (prev === undefined || effPurgeMs < prev) earliestExpiryByCohort.set(key, effPurgeMs);
        }
      }
    }
  }

  const liveByCohort = new Map<string, ProofSubmissionRow[]>();
  const snapshotProofByTarget = new Map<string, ProofSubmissionRow>();
  for (const [targetId, rows] of proofRowsByTarget) {
    const latestRow = rows[0]!;
    const cohortKey = `${latestRow.track}:${latestRow.cycle_year}`;
    const preserved = existingByTarget.get(targetId);
    const preservedMatchesLatest =
      preserved?.proof_verified === 1 &&
      preserved.proof_track === latestRow.track &&
      preserved.proof_cycle_year === latestRow.cycle_year;

    if (purgedCohorts.has(cohortKey)) {
      // Once a cohort is frozen by purge, preserve existing snapshot fields rather than overwriting with late replacements.
      if (!preservedMatchesLatest) snapshotProofByTarget.set(targetId, latestRow);
      continue;
    }

    const cutoffMs = earliestExpiryByCohort.get(cohortKey);
    const eligibleRow =
      cutoffMs === undefined
        ? latestRow
        : rows.find((r) => {
            if (r.track !== latestRow.track || r.cycle_year !== latestRow.cycle_year) return false;
            const pubMs = r.published_at ? Date.parse(r.published_at) : Number.POSITIVE_INFINITY;
            return Number.isFinite(pubMs) && pubMs < cutoffMs;
          });

    if (eligibleRow) {
      const list = liveByCohort.get(cohortKey) ?? [];
      list.push(eligibleRow);
      liveByCohort.set(cohortKey, list);
      snapshotProofByTarget.set(targetId, eligibleRow);
    } else {
      snapshotProofByTarget.set(targetId, latestRow);
    }
  }

  const computedProofStandings = new Map<string, { readonly rank: number; readonly percentile: number }>();
  for (const cohortRows of liveByCohort.values()) {
    const sorted = [...cohortRows].sort(
      (a, b) => b.amount_usd - a.amount_usd || a.target_id.localeCompare(b.target_id, "en"),
    );
    const total = sorted.length;
    for (const row of sorted) {
      const firstTieIdx = sorted.findIndex((other) => other.amount_usd === row.amount_usd);
      const rank = firstTieIdx + 1;
      const percentile = total === 1 ? 100 : clampPercentile(((total - 1 - firstTieIdx) / (total - 1)) * 100);
      computedProofStandings.set(row.target_id, { rank, percentile });
    }
  }

  const targetIds = new Set<string>([
    ...groupedRatings.keys(),
    ...proofRowsByTarget.keys(),
    ...existingByTarget.keys(),
  ]);

  const statements: D1PreparedStatement[] = [];
  for (const cohortKey of [...newlyLockedCohorts].sort()) {
    statements.push(
      db
        .prepare("INSERT OR IGNORE INTO proof_cohort_locks (cohort_key, locked_at) VALUES (?, ?)")
        .bind(cohortKey, nowIso),
    );
  }
  for (const targetId of [...targetIds].sort((a, b) => a.localeCompare(b, "en"))) {
    const ratingRows = groupedRatings.get(targetId) ?? [];
    const ratingsCount = ratingRows.length;

    let decayedMean: number | null = null;
    let bayesian: number | null = null;
    let tierId: string | null = null;
    let tierLabel: string | null = null;
    let publicTier = 0;
    let criteriaAveragesJson: string | null = null;
    let latestUpdated = nowIso;

    if (ratingsCount > 0) {
      const decayedEntries = ratingRows.map((r) => ({
        score: r.weighted_score,
        monthsAgo: monthsBetween(r.updated_at, nowIso),
      }));
      const rawMean = decayedWeightedMean(decayedEntries, DECAY_HALF_LIFE_MONTHS);
      if (rawMean !== null) {
        decayedMean = roundRating(rawMean);
        bayesian = roundRating(
          bayesianScore(decayedMean, ratingsCount, BAYESIAN_SHRINKAGE_M, BAYESIAN_PRIOR_MEAN),
        );
        const tier = tierForScore(bayesian);
        tierId = tier.id;
        tierLabel = tier.label;
        publicTier = isTierPublic(tier, ratingsCount, visibilityMode, RATING_MIN_PUBLIC) ? 1 : 0;

        const criteriaAverages: Record<string, number> = {};
        for (const criterion of STARTUP_CRITERIA) {
          const criterionEntries: Array<{ score: number; monthsAgo: number }> = [];
          for (const r of ratingRows) {
            const parsed = parseNumericMap(r.criteria_json);
            const val = parsed[criterion.id];
            if (typeof val === "number" && Number.isFinite(val) && val >= 1 && val <= 5) {
              criterionEntries.push({ score: val, monthsAgo: monthsBetween(r.updated_at, nowIso) });
            }
          }
          const cMean = decayedWeightedMean(criterionEntries, DECAY_HALF_LIFE_MONTHS);
          if (cMean !== null) criteriaAverages[criterion.id] = roundRating(cMean);
        }
        criteriaAveragesJson = JSON.stringify(criteriaAverages);
      }
      latestUpdated = ratingRows.reduce(
        (best, cur) => (cur.updated_at > best ? cur.updated_at : best),
        ratingRows[0]!.updated_at,
      );
    }

    const liveProof = snapshotProofByTarget.get(targetId);
    const preserved = existingByTarget.get(targetId);
    const computedStanding = computedProofStandings.get(targetId);
    const proofCycleYear =
      liveProof?.cycle_year ?? (preserved?.proof_verified === 1 ? preserved.proof_cycle_year : null);
    const proofTrack = liveProof?.track ?? (preserved?.proof_verified === 1 ? preserved.proof_track : null);
    const proofDisplayRange = liveProof
      ? formatProofRangeUsd(liveProof.amount_usd)
      : preserved?.proof_verified === 1
        ? preserved.proof_display_range
        : null;
    const proofGrowthPct = liveProof
      ? liveProof.growth_pct
      : preserved?.proof_verified === 1
        ? preserved.proof_growth_pct
        : null;
    const preservedSameCohort =
      preserved?.proof_verified === 1 &&
      (!liveProof ||
        (preserved.proof_track === liveProof.track &&
          preserved.proof_cycle_year === liveProof.cycle_year));
    const proofRank =
      computedStanding?.rank ??
      (preservedSameCohort ? preserved.proof_rank : null);
    const proofPercentile =
      computedStanding?.percentile ??
      (preservedSameCohort && preserved.proof_percentile !== null
        ? clampPercentile(preserved.proof_percentile)
        : null);
    const proofSubmissionId =
      liveProof?.id ??
      (preservedSameCohort ? (preserved?.proof_submission_id ?? null) : null);
    const proofVerified = liveProof || preserved?.proof_verified === 1 ? 1 : 0;

    statements.push(
      db
        .prepare(
          `INSERT INTO company_aggregates (
            target_id, edition, ratings_count, decayed_mean, bayesian_score, tier_id, tier_label,
            public_tier, criteria_averages_json, proof_cycle_year, proof_track, proof_display_range,
            proof_growth_pct, proof_rank, proof_percentile, proof_submission_id, proof_verified, rubric_version, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(target_id) DO UPDATE SET
            edition = excluded.edition,
            ratings_count = excluded.ratings_count,
            decayed_mean = excluded.decayed_mean,
            bayesian_score = excluded.bayesian_score,
            tier_id = excluded.tier_id,
            tier_label = excluded.tier_label,
            public_tier = excluded.public_tier,
            criteria_averages_json = excluded.criteria_averages_json,
            proof_cycle_year = excluded.proof_cycle_year,
            proof_track = excluded.proof_track,
            proof_display_range = excluded.proof_display_range,
            proof_growth_pct = excluded.proof_growth_pct,
            proof_rank = excluded.proof_rank,
            proof_percentile = excluded.proof_percentile,
            proof_submission_id = excluded.proof_submission_id,
            proof_verified = excluded.proof_verified,
            rubric_version = excluded.rubric_version,
            updated_at = excluded.updated_at`,
        )
        .bind(
          targetId,
          edition,
          ratingsCount,
          decayedMean,
          bayesian,
          tierId,
          tierLabel,
          publicTier,
          criteriaAveragesJson,
          proofCycleYear,
          proofTrack,
          proofDisplayRange,
          proofGrowthPct,
          proofRank,
          proofPercentile,
          proofSubmissionId,
          proofVerified,
          RUBRIC_VERSION,
          latestUpdated,
        ),
    );
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }
}

export async function readPublicFanFavorites(
  db: D1Database,
  bundle: StartupsBundle,
  edition = "2026-honorees",
  visibilityMode: VisibilityMode = DEFAULT_VISIBILITY_MODE,
): Promise<FanFavoritesBundle> {
  const nameById = new Map((bundle.companies ?? []).map((c) => [c.id, c.name]));
  const res = await db
    .prepare(
      `SELECT target_id, ratings_count, decayed_mean, bayesian_score, tier_id, tier_label, public_tier, criteria_averages_json
       FROM company_aggregates
       WHERE edition = ? AND public_tier = 1 AND ratings_count >= ?
       ORDER BY bayesian_score DESC, target_id ASC`,
    )
    .bind(edition, RATING_MIN_PUBLIC)
    .all<AggregateRow>();

  const entries: FanFavoriteEntry[] = [];
  for (const row of res.results) {
    const name = nameById.get(row.target_id);
    if (!name || row.bayesian_score === null || row.decayed_mean === null) continue;
    const tier = tierForScore(row.bayesian_score);
    if (!isTierPublic(tier, row.ratings_count, visibilityMode, RATING_MIN_PUBLIC)) continue;
    entries.push({
      id: row.target_id,
      name,
      score: row.bayesian_score,
      decayed_mean: row.decayed_mean,
      verified_ratings: row.ratings_count,
      tier: row.tier_label ?? tier.label,
      criteria_averages: parseNumericMap(row.criteria_averages_json),
    });
  }

  return {
    edition,
    status: entries.length > 0 ? "published" : "collecting",
    min_ratings: RATING_MIN_PUBLIC,
    visibility_mode: visibilityMode,
    entries,
  };
}

export async function readPublicGrowthRankings(
  db: D1Database,
  bundle: StartupsBundle,
): Promise<Record<string, GrowthRankingEntry[]>> {
  const nameById = new Map((bundle.companies ?? []).map((c) => [c.id, c.name]));
  const res = await db
    .prepare(
      `SELECT target_id, proof_cycle_year, proof_track, proof_display_range, proof_growth_pct, proof_rank, proof_percentile
       FROM company_aggregates
       WHERE proof_verified = 1 AND proof_track IS NOT NULL
       ORDER BY
         CASE WHEN proof_rank IS NOT NULL THEN 0 ELSE 1 END ASC,
         COALESCE(proof_rank, 2147483647) ASC,
         COALESCE(proof_growth_pct, 0) DESC,
         target_id ASC`,
    )
    .all<
      Pick<
        AggregateRow,
        | "target_id"
        | "proof_cycle_year"
        | "proof_track"
        | "proof_display_range"
        | "proof_growth_pct"
        | "proof_rank"
        | "proof_percentile"
      >
    >();

  const validResults = res.results.filter(
    (row) =>
      nameById.has(row.target_id) &&
      (row.proof_track === "revenue-growth" || row.proof_track === "funding-growth"),
  );

  const latestCycleByTrack = new Map<string, number>();
  for (const row of validResults) {
    if (row.proof_track && row.proof_cycle_year !== null) {
      const prev = latestCycleByTrack.get(row.proof_track);
      if (prev === undefined || row.proof_cycle_year > prev) {
        latestCycleByTrack.set(row.proof_track, row.proof_cycle_year);
      }
    }
  }

  const tracks: Record<string, GrowthRankingEntry[]> = {
    "revenue-growth": [],
    "funding-growth": [],
  };

  for (const row of validResults) {
    const name = nameById.get(row.target_id)!;
    const track = row.proof_track!;
    const latestCycle = latestCycleByTrack.get(track);
    if (latestCycle !== undefined && row.proof_cycle_year !== latestCycle) continue;
    const list = tracks[track]!;
    const clampedPercentile =
      row.proof_percentile !== null && row.proof_percentile !== undefined
        ? clampPercentile(row.proof_percentile)
        : null;
    list.push({
      rank: row.proof_rank ?? list.length + 1,
      id: row.target_id,
      name,
      display_range: row.proof_display_range ?? "not published",
      growth_percentage: row.proof_growth_pct,
      ...(clampedPercentile !== null ? { growth_percentile: clampedPercentile } : {}),
    });
  }

  return tracks;
}

export interface PurgeSummary {
  readonly purgedProofCount: number;
  readonly purgedProofIds: readonly string[];
  readonly purgedTokensCount: number;
}

export async function purgeExpiredSubmissions(
  db: D1Database,
  nowIso: string = new Date().toISOString(),
  allowedIds?: ReadonlySet<string>,
): Promise<PurgeSummary> {
  const rowsRes = await db
    .prepare(
      `SELECT id, target_id, track, cycle_year, published_at, purge_after
       FROM proof_submissions
       WHERE purge_after IS NOT NULL OR published_at IS NOT NULL`,
    )
    .all<{
      readonly id: string;
      readonly target_id: string;
      readonly track: string;
      readonly cycle_year: number;
      readonly published_at: string | null;
      readonly purge_after: string | null;
    }>();

  const expiredIds = selectExpiredProofIds(
    rowsRes.results.map((r) => ({
      id: r.id,
      publishedAt: r.published_at,
      purgeAfter: r.purge_after,
    })),
    nowIso,
    RAW_PROOF_PURGE_DAYS,
  );

  if (expiredIds.length > 0) {
    const expiredSet = new Set(expiredIds);
    const rankedAggRes = await db
      .prepare(
        `SELECT target_id, proof_track, proof_cycle_year, proof_submission_id
         FROM company_aggregates
         WHERE proof_verified = 1 AND proof_rank IS NOT NULL AND proof_track IS NOT NULL AND proof_cycle_year IS NOT NULL`,
      )
      .all<{
        readonly target_id: string;
        readonly proof_track: string;
        readonly proof_cycle_year: number;
        readonly proof_submission_id: string | null;
      }>();
    const rankedByTarget = new Map(rankedAggRes.results.map((r) => [r.target_id, r]));
    const lockKeys = new Set<string>();
    for (const row of rowsRes.results) {
      if (!expiredSet.has(row.id)) continue;
      if (allowedIds && !allowedIds.has(row.target_id)) continue;
      const agg = rankedByTarget.get(row.target_id);
      if (!agg) continue;
      if (agg.proof_track === row.track && agg.proof_cycle_year === row.cycle_year) {
        if (agg.proof_submission_id === null || agg.proof_submission_id === row.id) {
          lockKeys.add(`${row.track}:${row.cycle_year}`);
        }
      }
    }
    const batch: D1PreparedStatement[] = [
      ...[...lockKeys].sort().map((key) =>
        db
          .prepare("INSERT OR IGNORE INTO proof_cohort_locks (cohort_key, locked_at) VALUES (?, ?)")
          .bind(key, nowIso),
      ),
      ...expiredIds.map((id) => db.prepare("DELETE FROM proof_submissions WHERE id = ?").bind(id)),
    ];
    await db.batch(batch);
  }

  const tokenCleanup = await db
    .prepare("DELETE FROM rating_tokens WHERE expires_at <= ? OR used_at IS NOT NULL")
    .bind(nowIso)
    .run();

  return {
    purgedProofCount: expiredIds.length,
    purgedProofIds: expiredIds,
    purgedTokensCount: tokenCleanup.meta?.changes ?? 0,
  };
}
