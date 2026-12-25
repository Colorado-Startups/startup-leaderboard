// Account-required Community Karma rating intake (immutable sub-keyed, one updatable rating per startup per account across editions),
// Turnstile guard, GET /api/ratings/mine lookup, and March/April Proof vault intake.

import type { StartupsBundle } from "../../mcp/core.ts";
import {
  companyExistsInBundle,
  recomputeCompanyAggregates,
  resolveEdition,
  resolveVisibilityMode,
  type WorkerEnv,
} from "./db.ts";
import {
  RAW_PROOF_PURGE_DAYS,
  RUBRIC_VERSION,
  STARTUP_CRITERIA,
  formatProofRangeUsd,
  weightedCriterionScore,
  type ProofTrack,
} from "./tiers.ts";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_TURNSTILE_TOKEN_LENGTH = 2048;
const EXTERNAL_FETCH_TIMEOUT_MS = 10_000;
const RATE_KARMA_ANCHOR = "#rate-karma";
const KARMA_QUEST_KEY = "karma-startups";
const MEMBER_QUEST_ID = "karma_startups";

export const PRIVATE_API_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Cache-Control": "private, no-store",
  Vary: "X-CS-Verified-Session, Origin",
};

export async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function constantTimeStringEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBuffer, b: ArrayBuffer) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(digestA, digestB);
  }
  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);
  if (bytesA.length !== bytesB.length) return false;
  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

function decodeBase64Url(input: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  try {
    return atob(normalized + "=".repeat(padLen));
  } catch {
    return null;
  }
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function isValidEmailSyntax(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed.length < 5 || trimmed.length > 254 || /\s/.test(trimmed)) return false;
  const atIndex = trimmed.indexOf("@");
  if (atIndex <= 0 || atIndex !== trimmed.lastIndexOf("@")) return false;
  const domain = trimmed.slice(atIndex + 1);
  return domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
}

function isValidSubjectKey(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(trimmed);
}

export interface VerifiedSessionPayload {
  readonly sub: string;
  readonly email?: string;
  readonly emailVerified: true;
  readonly exp: number;
}

export async function verifySessionToken(
  token: string,
  secret: string | undefined,
  nowIso: string,
): Promise<VerifiedSessionPayload | null> {
  const cleanSecret = secret?.trim() ?? "";
  if (cleanSecret.length === 0) return null;
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, signatureHex] = parts;
  if (!payloadB64 || !signatureHex || !/^[a-f0-9]{64}$/i.test(signatureHex)) return null;

  const expectedHex = await hmacSha256Hex(cleanSecret, payloadB64);
  if (!(await constantTimeStringEqual(expectedHex, signatureHex.toLowerCase()))) return null;

  const rawJson = decodeBase64Url(payloadB64);
  if (!rawJson) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const rec = parsed as Record<string, unknown>;
  if (rec["emailVerified"] !== true) return null;
  const exp = rec["exp"];
  const nowSec = Date.parse(nowIso) / 1000;
  if (typeof exp !== "number" || !Number.isFinite(exp) || !Number.isFinite(nowSec) || exp <= nowSec) {
    return null;
  }

  if (!isValidSubjectKey(rec["sub"])) return null;
  const sub = rec["sub"].trim();

  let normalizedEmail: string | undefined;
  if (rec["email"] !== undefined) {
    if (!isValidEmailSyntax(rec["email"])) return null;
    normalizedEmail = rec["email"].trim().toLowerCase();
  }

  return {
    sub,
    ...(normalizedEmail ? { email: normalizedEmail } : {}),
    emailVerified: true,
    exp,
  };
}

export async function computeAccountRaterHash(sub: string): Promise<string> {
  return sha256Hex(`ascendus:rater:sub:${sub}`);
}

export interface TurnstileResult {
  readonly ok: boolean;
  readonly status?: 403 | 503;
  readonly reason?: string;
}

export async function verifyTurnstileToken(
  token: unknown,
  env: Pick<WorkerEnv, "TURNSTILE_SECRET_KEY" | "DEMO_ALLOW_TEST_TOKENS">,
  remoteIp: string | null,
  fetchImpl: FetchLike = fetch,
): Promise<TurnstileResult> {
  if (typeof token !== "string") {
    return { ok: false, status: 403, reason: "Missing or malformed Turnstile verification token." };
  }
  const trimmedToken = token.trim();
  if (trimmedToken.length < 8 || trimmedToken.length > MAX_TURNSTILE_TOKEN_LENGTH) {
    return { ok: false, status: 403, reason: "Missing or malformed Turnstile verification token." };
  }

  const cleanSecret = env.TURNSTILE_SECRET_KEY?.trim() ?? "";
  if (cleanSecret.length === 0) {
    if (env.DEMO_ALLOW_TEST_TOKENS === "1") {
      return { ok: true };
    }
    return { ok: false, status: 503, reason: "Turnstile verification is not configured." };
  }

  const form = new URLSearchParams();
  form.set("secret", cleanSecret);
  form.set("response", trimmedToken);
  if (remoteIp) {
    form.set("remoteip", remoteIp);
  }

  try {
    const res = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(EXTERNAL_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { ok: false, status: 503, reason: `Turnstile verification failed with HTTP ${res.status}.` };
    }
    const payload: unknown = await res.json();
    if (
      payload &&
      typeof payload === "object" &&
      "success" in payload &&
      (payload as { success?: unknown }).success === true
    ) {
      return { ok: true };
    }
    return { ok: false, status: 403, reason: "Turnstile challenge was rejected." };
  } catch {
    return { ok: false, status: 503, reason: "Turnstile verification service could not be reached." };
  }
}

function normalizeCriteriaInput(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const criterion of STARTUP_CRITERIA) {
    const val = input[criterion.id];
    if (typeof val !== "number" || !Number.isFinite(val) || val < 1 || val > 5) {
      return null;
    }
    out[criterion.id] = val;
  }
  return out;
}

interface ExistingRatingRow {
  readonly target_id: string;
  readonly edition: string;
  readonly weighted_score: number;
  readonly criteria_json: string;
  readonly note: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

function formatMyRatingRow(row: ExistingRatingRow): Record<string, unknown> {
  let criteria: Record<string, number> = {};
  try {
    const parsed: unknown = JSON.parse(row.criteria_json);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const criterion of STARTUP_CRITERIA) {
        const val = (parsed as Record<string, unknown>)[criterion.id];
        if (typeof val === "number" && Number.isFinite(val) && val >= 1 && val <= 5) {
          criteria[criterion.id] = val;
        }
      }
    }
  } catch {
    criteria = {};
  }

  return {
    targetId: row.target_id,
    edition: row.edition,
    score: row.weighted_score,
    criteria,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function handleMyRatingRequest(
  request: Request,
  env: WorkerEnv,
  nowIso: string = new Date().toISOString(),
): Promise<Response> {
  const db = env.DB;
  if (!db) {
    return Response.json(
      { ok: false, error: "D1 database binding is not configured." },
      { status: 503, headers: PRIVATE_API_HEADERS },
    );
  }

  if (request.method !== "GET") {
    return Response.json(
      { ok: false, error: "Method not allowed." },
      { status: 405, headers: { ...PRIVATE_API_HEADERS, Allow: "GET" } },
    );
  }

  const url = new URL(request.url);
  const originHeader = request.headers.get("Origin");
  if (originHeader && originHeader !== url.origin) {
    return Response.json(
      { ok: false, error: "Cross-origin rating lookup rejected." },
      { status: 403, headers: PRIVATE_API_HEADERS },
    );
  }

  const rawSession = request.headers.get("X-CS-Verified-Session")?.trim() ?? "";
  const verifiedSession = await verifySessionToken(rawSession, env.VERIFIED_SESSION_SECRET, nowIso);
  if (!verifiedSession) {
    return Response.json(
      { ok: false, error: "Verified Colorado Startups account session is required." },
      { status: 401, headers: PRIVATE_API_HEADERS },
    );
  }

  const raterHash = await computeAccountRaterHash(verifiedSession.sub);
  if (url.searchParams.has("targetId")) {
    const targetId = url.searchParams.get("targetId")?.trim() ?? "";
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(targetId)) {
      return Response.json(
        { ok: false, error: "Valid kebab-case targetId is required." },
        { status: 400, headers: PRIVATE_API_HEADERS },
      );
    }

    const row = await db
      .prepare(
        `SELECT target_id, edition, weighted_score, criteria_json, note, created_at, updated_at
         FROM verified_ratings
         WHERE target_id = ? AND rater_hash = ?`,
      )
      .bind(targetId, raterHash)
      .first<ExistingRatingRow>();

    return Response.json(
      { ok: true, rating: row ? formatMyRatingRow(row) : null },
      { status: 200, headers: PRIVATE_API_HEADERS },
    );
  }

  const rowsRes = await db
    .prepare(
      `SELECT target_id, edition, weighted_score, criteria_json, note, created_at, updated_at
       FROM verified_ratings
       WHERE rater_hash = ?
       ORDER BY updated_at DESC, target_id ASC`,
    )
    .bind(raterHash)
    .all<ExistingRatingRow>();

  return Response.json(
    { ok: true, ratings: rowsRes.results.map((r) => formatMyRatingRow(r)) },
    { status: 200, headers: PRIVATE_API_HEADERS },
  );
}

export async function handleRatingsRequest(
  request: Request,
  env: WorkerEnv,
  bundle: StartupsBundle,
  nowIso: string = new Date().toISOString(),
  fetchImpl: FetchLike = fetch,
): Promise<Response> {
  const db = env.DB;
  if (!db) {
    return Response.json(
      { ok: false, error: "D1 database binding is not configured." },
      { status: 503, headers: PRIVATE_API_HEADERS },
    );
  }

  if (request.method === "GET") {
    return Response.json(
      {
        ok: false,
        error:
          "Anonymous email token confirmation is disabled. Sign in with a verified Colorado Startups account and use POST /api/ratings or GET /api/ratings/mine.",
      },
      { status: 403, headers: PRIVATE_API_HEADERS },
    );
  }

  if (request.method !== "POST") {
    return Response.json(
      { ok: false, error: "Method not allowed." },
      { status: 405, headers: { ...PRIVATE_API_HEADERS, Allow: "POST" } },
    );
  }

  const url = new URL(request.url);
  const originHeader = request.headers.get("Origin");
  if (originHeader && originHeader !== url.origin) {
    return Response.json(
      { ok: false, error: "Cross-origin session rating rejected." },
      { status: 403, headers: PRIVATE_API_HEADERS },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { ok: false, error: "Request body must be valid JSON." },
      { status: 400, headers: PRIVATE_API_HEADERS },
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json(
      { ok: false, error: "Request body must be a JSON object." },
      { status: 400, headers: PRIVATE_API_HEADERS },
    );
  }

  const record = body as Record<string, unknown>;
  if (typeof record["token"] === "string") {
    return Response.json(
      { ok: false, error: "Anonymous email token confirmation is disabled." },
      { status: 403, headers: PRIVATE_API_HEADERS },
    );
  }

  const headerSession = request.headers.get("X-CS-Verified-Session");
  const bodySession = typeof record["verifiedSession"] === "string" ? record["verifiedSession"] : null;
  const rawSession = (headerSession ?? bodySession)?.trim() ?? "";
  const verifiedSession = await verifySessionToken(rawSession, env.VERIFIED_SESSION_SECRET, nowIso);
  if (!verifiedSession) {
    return Response.json(
      { ok: false, error: "Verified Colorado Startups account session with immutable subject ID is required." },
      { status: 401, headers: PRIVATE_API_HEADERS },
    );
  }

  const targetId = typeof record["targetId"] === "string" ? record["targetId"].trim() : "";
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(targetId)) {
    return Response.json(
      { ok: false, error: "Valid kebab-case targetId is required." },
      { status: 400, headers: PRIVATE_API_HEADERS },
    );
  }

  const criteria = normalizeCriteriaInput(record["criteria"]);
  if (!criteria) {
    return Response.json(
      { ok: false, error: "All seven criteria ratings between 1 and 5 are required." },
      { status: 400, headers: PRIVATE_API_HEADERS },
    );
  }

  const rawNote = record["note"];
  const note = typeof rawNote === "string" ? rawNote.trim().slice(0, 500) : null;

  const turnstile = await verifyTurnstileToken(
    record["turnstileToken"],
    env,
    request.headers.get("CF-Connecting-IP"),
    fetchImpl,
  );
  if (!turnstile.ok) {
    return Response.json(
      { ok: false, error: turnstile.reason ?? "Turnstile check failed." },
      { status: turnstile.status ?? 403, headers: PRIVATE_API_HEADERS },
    );
  }

  if (!companyExistsInBundle(bundle, targetId)) {
    return Response.json(
      { ok: false, error: `Unknown company id: ${targetId}` },
      { status: 404, headers: PRIVATE_API_HEADERS },
    );
  }

  const edition = resolveEdition(env);
  const weightedScore = weightedCriterionScore(criteria, STARTUP_CRITERIA);
  const raterHash = await computeAccountRaterHash(verifiedSession.sub);
  const existingRow = await db
    .prepare("SELECT id FROM verified_ratings WHERE target_id = ? AND rater_hash = ?")
    .bind(targetId, raterHash)
    .first<{ id: string }>();
  const updated = existingRow !== null;
  const ratingId = crypto.randomUUID();

  await db
    .prepare(
      `INSERT INTO verified_ratings (
        id, created_at, updated_at, edition, target_id, rater_hash, criteria_json, weighted_score, note, rubric_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(target_id, rater_hash) DO UPDATE SET
        edition = excluded.edition,
        updated_at = excluded.updated_at,
        criteria_json = excluded.criteria_json,
        weighted_score = excluded.weighted_score,
        note = excluded.note,
        rubric_version = excluded.rubric_version`,
    )
    .bind(ratingId, nowIso, nowIso, edition, targetId, raterHash, JSON.stringify(criteria), weightedScore, note, RUBRIC_VERSION)
    .run();

  await recomputeCompanyAggregates(db, bundle, {
    edition,
    visibilityMode: resolveVisibilityMode(env),
    nowIso,
  });

  return Response.json(
    {
      ok: true,
      status: "verified",
      updated,
      message: updated ? "Rating updated." : "Rating saved.",
      edition,
      targetId,
      verifiedAt: nowIso,
      rateAnchor: RATE_KARMA_ANCHOR,
      questKey: KARMA_QUEST_KEY,
      memberQuestId: MEMBER_QUEST_ID,
    },
    { status: 200, headers: PRIVATE_API_HEADERS },
  );
}

export async function handleProofIntakeRequest(
  request: Request,
  env: WorkerEnv,
  bundle: StartupsBundle,
  nowIso: string = new Date().toISOString(),
  fetchImpl: FetchLike = fetch,
): Promise<Response> {
  const db = env.DB;
  if (!db) {
    return Response.json({ ok: false, error: "D1 database binding is not configured." }, { status: 503 });
  }
  if (request.method !== "POST") {
    return Response.json({ ok: false, error: "Method not allowed." }, { status: 405 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Request body must be valid JSON." }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ ok: false, error: "Request body must be a JSON object." }, { status: 400 });
  }

  const record = body as Record<string, unknown>;
  const targetId = typeof record["targetId"] === "string" ? record["targetId"].trim() : "";
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(targetId)) {
    return Response.json({ ok: false, error: "Valid kebab-case targetId is required." }, { status: 400 });
  }

  const rawTrack = record["track"];
  if (rawTrack !== "revenue-growth" && rawTrack !== "funding-growth") {
    return Response.json(
      { ok: false, error: "track must be revenue-growth or funding-growth." },
      { status: 400 },
    );
  }
  const track: ProofTrack = rawTrack;

  const cycleYear = record["cycleYear"];
  if (typeof cycleYear !== "number" || !Number.isInteger(cycleYear) || cycleYear < 2020 || cycleYear > 2035) {
    return Response.json({ ok: false, error: "cycleYear must be an integer between 2020 and 2035." }, { status: 400 });
  }

  const amountUsd = record["amountUsd"];
  if (typeof amountUsd !== "number" || !Number.isFinite(amountUsd) || amountUsd < 0) {
    return Response.json({ ok: false, error: "amountUsd must be a nonnegative number." }, { status: 400 });
  }

  const rawGrowth = record["growthPct"];
  let growthPct: number | null = null;
  if (rawGrowth !== undefined && rawGrowth !== null) {
    if (typeof rawGrowth !== "number" || !Number.isFinite(rawGrowth)) {
      return Response.json({ ok: false, error: "growthPct must be null or a finite number." }, { status: 400 });
    }
    growthPct = rawGrowth;
  }

  const rawNotes = record["privateNotes"];
  const privateNotes = typeof rawNotes === "string" ? rawNotes.trim() : "";
  if (privateNotes.length > 2000) {
    return Response.json({ ok: false, error: "privateNotes must be 2000 characters or fewer." }, { status: 400 });
  }

  const turnstile = await verifyTurnstileToken(
    record["turnstileToken"],
    env,
    request.headers.get("CF-Connecting-IP"),
    fetchImpl,
  );
  if (!turnstile.ok) {
    return Response.json(
      { ok: false, error: turnstile.reason ?? "Turnstile check failed." },
      { status: turnstile.status ?? 403 },
    );
  }

  if (!companyExistsInBundle(bundle, targetId)) {
    return Response.json({ ok: false, error: `Unknown company id: ${targetId}` }, { status: 404 });
  }

  const submissionId = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO proof_submissions (
        id, created_at, cycle_year, track, target_id, amount_usd, growth_pct, private_notes, submitted_at, published_at, purge_after, verified
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0)`,
    )
    .bind(submissionId, nowIso, cycleYear, track, targetId, amountUsd, growthPct, privateNotes, nowIso)
    .run();

  return Response.json(
    {
      ok: true,
      id: submissionId,
      targetId,
      track,
      cycleYear,
      status: "stored_in_private_vault",
      displayRange: formatProofRangeUsd(amountUsd),
      rawPurgeDays: RAW_PROOF_PURGE_DAYS,
    },
    { status: 201 },
  );
}
