// Turnstile-guarded Community Karma rating intake, one-click email token verification, and March/April Proof vault intake.

import type { StartupsBundle } from "../../mcp/core.ts";
import {
  companyExistsInBundle,
  recomputeCompanyAggregates,
  resolveEdition,
  resolveVisibilityMode,
  type D1Database,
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
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_TURNSTILE_TOKEN_LENGTH = 2048;
const EXTERNAL_FETCH_TIMEOUT_MS = 10_000;
const RATE_KARMA_ANCHOR = "#rate-karma";
const KARMA_QUEST_KEY = "karma-startups";
const MEMBER_QUEST_ID = "karma_startups";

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

function generateOpaqueToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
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

function isValidEmailSyntax(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed.length < 5 || trimmed.length > 254 || /\s/.test(trimmed)) return false;
  const atIndex = trimmed.indexOf("@");
  if (atIndex <= 0 || atIndex !== trimmed.lastIndexOf("@")) return false;
  const domain = trimmed.slice(atIndex + 1);
  return domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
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

interface PendingTokenRow {
  readonly id: string;
  readonly token_hash: string;
  readonly edition: string;
  readonly target_id: string;
  readonly rater_hash: string;
  readonly criteria_json: string;
  readonly weighted_score: number;
  readonly note: string | null;
  readonly expires_at: string;
  readonly used_at: string | null;
}

async function confirmOneClickToken(
  rawToken: string,
  db: D1Database,
  bundle: StartupsBundle,
  env: WorkerEnv,
  nowIso: string,
): Promise<Response> {
  const cleanToken = rawToken.trim();
  if (cleanToken.length < 16 || cleanToken.length > 512) {
    return Response.json({ ok: false, error: "Invalid verification token." }, { status: 400 });
  }

  const tokenHash = await sha256Hex(cleanToken);
  const row = await db
    .prepare(
      `SELECT id, token_hash, edition, target_id, rater_hash, criteria_json, weighted_score, note, expires_at, used_at
       FROM rating_tokens WHERE token_hash = ?`,
    )
    .bind(tokenHash)
    .first<PendingTokenRow>();

  if (!row || !(await constantTimeStringEqual(row.token_hash, tokenHash))) {
    return Response.json({ ok: false, error: "Verification token was not found." }, { status: 404 });
  }
  if (row.used_at !== null) {
    return Response.json({ ok: false, error: "Verification token has already been used." }, { status: 409 });
  }

  const expiresMs = Date.parse(row.expires_at);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(expiresMs) || !Number.isFinite(nowMs) || expiresMs <= nowMs) {
    return Response.json({ ok: false, error: "Verification token has expired." }, { status: 410 });
  }

  const ratingId = crypto.randomUUID();
  const batchResults = await db.batch([
    db
      .prepare(
        `INSERT INTO verified_ratings (id, created_at, updated_at, edition, target_id, rater_hash, criteria_json, weighted_score, note, rubric_version)
         SELECT ?, ?, ?, edition, target_id, rater_hash, criteria_json, weighted_score, note, rubric_version
         FROM rating_tokens
         WHERE id = ? AND used_at IS NULL
         ON CONFLICT(edition, target_id, rater_hash) DO UPDATE SET
           updated_at = excluded.updated_at,
           criteria_json = excluded.criteria_json,
           weighted_score = excluded.weighted_score,
           note = excluded.note,
           rubric_version = excluded.rubric_version`,
      )
      .bind(ratingId, nowIso, nowIso, row.id),
    db
      .prepare("UPDATE rating_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL")
      .bind(nowIso, row.id),
  ]);

  if ((batchResults[1]?.meta?.changes ?? 0) === 0) {
    return Response.json({ ok: false, error: "Verification token has already been used." }, { status: 409 });
  }

  await recomputeCompanyAggregates(db, bundle, {
    edition: row.edition,
    visibilityMode: resolveVisibilityMode(env),
    nowIso,
  });

  return Response.json({
    ok: true,
    status: "verified",
    edition: row.edition,
    targetId: row.target_id,
    verifiedAt: nowIso,
    rateAnchor: RATE_KARMA_ANCHOR,
    questKey: KARMA_QUEST_KEY,
    memberQuestId: MEMBER_QUEST_ID,
  });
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
    return Response.json({ ok: false, error: "D1 database binding is not configured." }, { status: 503 });
  }

  const url = new URL(request.url);
  if (request.method === "GET") {
    const token = url.searchParams.get("token");
    if (!token) {
      return Response.json(
        { ok: false, error: "Provide a one-click ?token=... query parameter to confirm a rating." },
        { status: 400 },
      );
    }
    return confirmOneClickToken(token, db, bundle, env, nowIso);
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
  if (typeof record["token"] === "string") {
    return confirmOneClickToken(record["token"], db, bundle, env, nowIso);
  }

  const targetId = typeof record["targetId"] === "string" ? record["targetId"].trim() : "";
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(targetId)) {
    return Response.json({ ok: false, error: "Valid kebab-case targetId is required." }, { status: 400 });
  }

  if (!isValidEmailSyntax(record["email"])) {
    return Response.json({ ok: false, error: "A valid email address is required for verification." }, { status: 400 });
  }

  const criteria = normalizeCriteriaInput(record["criteria"]);
  if (!criteria) {
    return Response.json(
      { ok: false, error: "All seven criteria ratings between 1 and 5 are required." },
      { status: 400 },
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
      { status: turnstile.status ?? 403 },
    );
  }

  const mailerUrl = env.EMAIL_WEBHOOK_URL?.trim() ?? "";
  const demoAllowed = env.DEMO_ALLOW_TEST_TOKENS === "1";
  if (mailerUrl.length === 0 && !demoAllowed) {
    return Response.json({ ok: false, error: "Email verification delivery is not configured." }, { status: 503 });
  }

  if (!companyExistsInBundle(bundle, targetId)) {
    return Response.json({ ok: false, error: `Unknown company id: ${targetId}` }, { status: 404 });
  }

  const edition = resolveEdition(env);
  const weightedScore = weightedCriterionScore(criteria, STARTUP_CRITERIA);
  const normalizedEmail = record["email"].trim().toLowerCase();
  const raterHash = await sha256Hex(`ascendus:rater:${normalizedEmail}`);
  const rawToken = generateOpaqueToken();
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = new Date(Date.parse(nowIso) + TOKEN_TTL_MS).toISOString();
  const tokenId = crypto.randomUUID();

  await db
    .prepare(
      `INSERT INTO rating_tokens (
        id, token_hash, edition, target_id, rater_hash, criteria_json, weighted_score, note, rubric_version, expires_at, used_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .bind(
      tokenId,
      tokenHash,
      edition,
      targetId,
      raterHash,
      JSON.stringify(criteria),
      weightedScore,
      note,
      RUBRIC_VERSION,
      expiresAt,
      nowIso,
    )
    .run();

  const siteBase = (env.SITE_URL ?? url.origin).replace(/\/+$/, "");
  const verifyPath = `/api/ratings?token=${encodeURIComponent(rawToken)}`;

  if (mailerUrl.length > 0) {
    try {
      const emailRes = await fetchImpl(mailerUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: normalizedEmail,
          subject: "Confirm your Ascendus Fan Favorites rating",
          verifyUrl: `${siteBase}${verifyPath}`,
          targetId,
        }),
        signal: AbortSignal.timeout(EXTERNAL_FETCH_TIMEOUT_MS),
      });
      if (!emailRes.ok) {
        await db.prepare("DELETE FROM rating_tokens WHERE id = ?").bind(tokenId).run();
        return Response.json(
          { ok: false, error: `Verification email delivery failed with HTTP ${emailRes.status}.` },
          { status: 502 },
        );
      }
    } catch {
      await db.prepare("DELETE FROM rating_tokens WHERE id = ?").bind(tokenId).run();
      return Response.json(
        { ok: false, error: "Verification email delivery service could not be reached." },
        { status: 503 },
      );
    }
  }

  const responsePayload: Record<string, unknown> = {
    ok: true,
    status: "pending_verification",
    edition,
    targetId,
    expiresAt,
    rateAnchor: RATE_KARMA_ANCHOR,
    questKey: KARMA_QUEST_KEY,
    memberQuestId: MEMBER_QUEST_ID,
    message:
      mailerUrl.length > 0
        ? "One-click email verification link dispatched; rating counts once confirmed."
        : "Demo mode: verification token issued without external email dispatch.",
  };

  if (demoAllowed && (env.ALLOW_DEMO_TOKEN_PREVIEW === "true" || mailerUrl.length === 0)) {
    responsePayload["previewVerifyPath"] = verifyPath;
    responsePayload["previewToken"] = rawToken;
  }

  return Response.json(responsePayload, { status: 202 });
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
