import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { StartupsBundle } from "../../mcp/core.ts";
import type { D1Database, D1PreparedStatement, D1Result, WorkerEnv } from "../src/db.ts";
import { readPublicGrowthRankings, recomputeCompanyAggregates } from "../src/db.ts";
import { createWorkerApp, type StatsBundle } from "../src/index.ts";
import { RUBRIC_VERSION, clampPercentile, isTierPublic, recencyDecayWeight, tierForScore } from "../src/tiers.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const distStartups = JSON.parse(readFileSync(path.join(root, "dist/startups.json"), "utf8")) as StartupsBundle;
const distStats = JSON.parse(readFileSync(path.join(root, "dist/stats.json"), "utf8")) as StatsBundle;
const initSql = readFileSync(path.join(root, "worker/migrations/0001_init.sql"), "utf8");
const migration002Sql = readFileSync(
  path.join(root, "worker/migrations/0002_proof_rank_and_rubric.sql"),
  "utf8",
);
const migration003Sql = readFileSync(
  path.join(root, "worker/migrations/0003_account_unique_ratings.sql"),
  "utf8",
);

const TEST_SESSION_SECRET = "test-verified-session-secret";

function encodeBase64Url(input: string): string {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function signTestSession(
  payload: Record<string, unknown>,
  secret: string = TEST_SESSION_SECRET,
): Promise<string> {
  const payloadB64 = encodeBase64Url(JSON.stringify(payload));
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payloadB64));
  const sigHex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${payloadB64}.${sigHex}`;
}

function createSqliteD1Adapter(sqlite: DatabaseSync): D1Database {
  function makeStatement(query: string, bound: unknown[] = []): D1PreparedStatement {
    return {
      bind(...values: unknown[]): D1PreparedStatement {
        return makeStatement(query, values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const stmt = sqlite.prepare(query);
        const row = stmt.get(...(bound as never[])) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName !== undefined) return (row[colName] as T | undefined) ?? null;
        return row as T;
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const stmt = sqlite.prepare(query);
        const info = stmt.run(...(bound as never[]));
        return {
          results: [],
          success: true,
          meta: {
            changes: Number(info.changes),
            last_row_id: Number(info.lastInsertRowid),
          },
        };
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const stmt = sqlite.prepare(query);
        return {
          results: stmt.all(...(bound as never[])) as T[],
          success: true,
        };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        const stmt = sqlite.prepare(query);
        const rows = stmt.all(...(bound as never[])) as Record<string, unknown>[];
        return rows.map((r) => Object.values(r)) as T[];
      },
    };
  }

  return {
    prepare(query: string): D1PreparedStatement {
      return makeStatement(query);
    },
    async batch<T = Record<string, unknown>>(
      statements: readonly D1PreparedStatement[],
    ): Promise<D1Result<T>[]> {
      const results: D1Result<T>[] = [];
      sqlite.exec("BEGIN");
      try {
        for (const stmt of statements) {
          results.push(await stmt.run<T>());
        }
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
      return results;
    },
    async exec(query: string) {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
  };
}

const fullCriteria = (score: number): Record<string, number> => ({
  product_innovation: score,
  customer_traction: score,
  founder_grit: score,
  colorado_impact: score,
  team_culture: score,
  market_ambition: score,
  momentum: score,
});

test("worker renders Brand Navy directory overview and serves JSON bundles", async () => {
  const app = createWorkerApp(distStartups, distStats);
  const html = await (await app.fetch(new Request("https://ascendus.example.com/"))).text();
  assert.match(html, /Ascendus Leaderboard Engine/);
  assert.match(html, /Ascendus is an AI-powered Hero Agent run by Colorado Startups\./);
  assert.match(html, /Software/);
  assert.match(html, /#001970/);
  assert.equal((html.match(/id="rate-karma"/g) ?? []).length, 1);
  assert.ok(html.includes('data-quest-key="karma-startups"'));
  assert.ok(html.includes('data-member-quest-id="karma_startups"'));
  assert.ok(html.includes('data-fast-path="verified-member"'));
  assert.ok(html.includes('data-auth-mode="account-required"'));
  assert.ok(html.includes("https://coloradostartups.org/leaderboard/rate/#rate-karma"));
  assert.ok(html.includes("verified Colorado Startups account"));
  assert.ok(html.includes("one rating per startup"));
  assert.ok(html.includes("update it anytime"));
  assert.equal(html.includes("anonymous raters confirm"), false);
  assert.equal(html.includes("one-click email"), false);

  const startupsRes = await app.fetch(new Request("https://ascendus.example.com/startups.json"));
  assert.equal(startupsRes.status, 200);
  const payload = (await startupsRes.json()) as StartupsBundle;
  assert.ok(Array.isArray(payload.companies) && payload.companies.length >= 100);

  const statsRes = await app.fetch(new Request("https://ascendus.example.com/stats.json"));
  assert.equal(statsRes.status, 200);

  const rfcRes = await app.fetch(
    new Request("https://ascendus.example.com/.well-known/oauth-protected-resource"),
  );
  assert.equal(rfcRes.status, 200);
  const rfcBody = (await rfcRes.json()) as { resource: string; scopes_supported: string[] };
  assert.equal(rfcBody.resource, "https://ascendus.example.com/mcp/ascendus");
  assert.deepEqual(rfcBody.scopes_supported, ["mcp:read"]);

  const sseRes = await app.fetch(
    new Request("https://ascendus.example.com/mcp", { headers: { Accept: "text/event-stream" } }),
  );
  assert.equal(sseRes.status, 405);

  const optRes = await app.fetch(new Request("https://ascendus.example.com/mcp/ascendus", { method: "OPTIONS" }));
  assert.equal(optRes.status, 204);
  assert.match(optRes.headers.get("Access-Control-Allow-Headers") ?? "", /MCP-Protocol-Version/);
});

test("worker handles dual-spec Streamable HTTP /mcp and /mcp/ascendus calls (2026-07-28 + 2025-06-18)", async () => {
  const app = createWorkerApp(distStartups, distStats);
  const disc = await app.fetch(new Request("https://ascendus.example.com/mcp/ascendus"));
  assert.equal(disc.status, 200);
  const discJson = (await disc.json()) as { id: string; name: string; protocols: string[]; instructions: string };
  assert.equal(discJson.id, "io.github.Colorado-Startups/ascendus");
  assert.equal(discJson.name, "ascendus");
  assert.match(discJson.instructions, /Ascendus is a Hero Agent run by Colorado Startups\. It is read-only, powered by AI/);
  assert.ok(discJson.protocols.includes("2026-07-28"));
  assert.ok(discJson.protocols.includes("2025-06-18"));

  const discoverRpc = await app.fetch(
    new Request("https://ascendus.example.com/mcp/ascendus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover" }),
    }),
  );
  assert.equal(discoverRpc.status, 200);
  const discoverBody = (await discoverRpc.json()) as {
    result: { supportedVersions: string[]; serverInfo: { id: string } };
  };
  assert.ok(discoverBody.result.supportedVersions.includes("2026-07-28"));
  assert.equal(discoverBody.result.serverInfo.id, "io.github.Colorado-Startups/ascendus");

  const initRpc = await app.fetch(
    new Request("https://ascendus.example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      }),
    }),
  );
  assert.equal(initRpc.status, 200);
  const initBody = (await initRpc.json()) as { result: { protocolVersion: string } };
  assert.equal(initBody.result.protocolVersion, "2025-06-18");

  const rpc = await app.fetch(
    new Request("https://ascendus.example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    }),
  );
  assert.equal(rpc.status, 200);
  const rpcBody = (await rpc.json()) as { result: { tools: unknown[] } };
  assert.equal(rpcBody.result.tools.length, 5);
});

test("D1 verified ratings, 24m recency decay, top-public gating, and 90-day Proof purge work end-to-end", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(initSql);
  sqlite.exec(migration002Sql);
  sqlite.exec(migration003Sql);
  let currentNow = "2026-12-12T00:00:00.000Z";
  const db = createSqliteD1Adapter(sqlite);
  const env: WorkerEnv = {
    DB: db,
    EDITION: "2026-honorees",
    VISIBILITY_MODE: "top-public",
    DEMO_ALLOW_TEST_TOKENS: "1",
    VERIFIED_SESSION_SECRET: TEST_SESSION_SECRET,
    SITE_URL: "https://ascendus.example.com",
  };
  const app = createWorkerApp(distStartups, distStats, {
    now: () => currentNow,
    fetchImpl: async () => new Response(null, { status: 204 }),
  });

  const validExp = Math.floor(Date.parse("2027-12-12T00:00:00.000Z") / 1000);
  const guestRejected = await app.fetch(
    new Request("https://ascendus.example.com/api/ratings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetId: "crusoe",
        criteria: fullCriteria(5),
        turnstileToken: "turnstile-ok-token",
      }),
    }),
    env,
  );
  assert.equal(guestRejected.status, 401);
  assert.equal(guestRejected.headers.get("Cache-Control"), "private, no-store");
  assert.equal(guestRejected.headers.get("Access-Control-Allow-Origin"), null);

  // Anonymous one-click email token confirmation is disabled.
  const tokenGetRejected = await app.fetch(
    new Request("https://ascendus.example.com/api/ratings?token=disabled-email-token"),
    env,
  );
  assert.equal(tokenGetRejected.status, 403);

  const tokenPostRejected = await app.fetch(
    new Request("https://ascendus.example.com/api/ratings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "disabled-email-token" }),
    }),
    env,
  );
  assert.equal(tokenPostRejected.status, 403);

  for (const p of ["/api/ratings", "/api/ratings/mine"]) {
    const preflight = await app.fetch(
      new Request(`https://ascendus.example.com${p}`, { method: "OPTIONS" }),
      env,
    );
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), null);
    assert.equal(preflight.headers.get("Cache-Control"), "private, no-store");
  }

  // Fail-closed Turnstile guard rejects missing token for signed account session.
  const turnstileSession = await signTestSession({ sub: "acct-turnstile", emailVerified: true, exp: validExp });
  const rejected = await app.fetch(
    new Request("https://ascendus.example.com/api/ratings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CS-Verified-Session": turnstileSession,
      },
      body: JSON.stringify({
        targetId: "crusoe",
        criteria: fullCriteria(5),
      }),
    }),
    env,
  );
  assert.equal(rejected.status, 403);

  // Submit 5 verified ratings for crusoe (high) and 5 low ratings for spekit (caution tier).
  for (let i = 1; i <= 5; i += 1) {
    const founderSession = await signTestSession({
      sub: `acct-founder-${i}`,
      email: `founder${i}@example.com`,
      emailVerified: true,
      exp: validExp,
    });
    const submitRes = await app.fetch(
      new Request("https://ascendus.example.com/api/ratings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CS-Verified-Session": founderSession,
        },
        body: JSON.stringify({
          targetId: "crusoe",
          criteria: fullCriteria(5),
          turnstileToken: "turnstile-ok-token",
        }),
      }),
      env,
    );
    assert.equal(submitRes.status, 200);
    const submitBody = (await submitRes.json()) as {
      ok: boolean;
      status: string;
      updated: boolean;
      rateAnchor: string;
      questKey: string;
      memberQuestId: string;
    };
    assert.equal(submitBody.ok, true);
    assert.equal(submitBody.status, "verified");
    assert.equal(submitBody.updated, false);
    assert.equal(submitBody.rateAnchor, "#rate-karma");
    assert.equal(submitBody.questKey, "karma-startups");
    assert.equal(submitBody.memberQuestId, "karma_startups");

    // Caution-tier target spekit (score = 1.0 -> Bayesian = (5*1 + 10*3)/15 = 2.333 -> rocky-path, hidden).
    const criticSession = await signTestSession({
      sub: `acct-critic-${i}`,
      email: `critic${i}@example.com`,
      emailVerified: true,
      exp: validExp,
    });
    const lowRes = await app.fetch(
      new Request("https://ascendus.example.com/api/ratings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CS-Verified-Session": criticSession,
        },
        body: JSON.stringify({
          targetId: "spekit",
          criteria: fullCriteria(1),
          turnstileToken: "turnstile-ok-token",
        }),
      }),
      env,
    );
    assert.equal(lowRes.status, 200);
  }

  // Zero raw email addresses or account subject IDs stored in D1.
  const rawRaters = sqlite.prepare("SELECT rater_hash FROM verified_ratings").all() as Array<{ rater_hash: string }>;
  assert.equal(rawRaters.length, 10);
  assert.ok(rawRaters.every((r) => /^[a-f0-9]{64}$/.test(r.rater_hash)));
  assert.equal(rawRaters.some((r) => r.rater_hash.includes("acct-") || r.rater_hash.includes("@")), false);

  // Fan Favorites endpoint and MCP expose crusoe (Bayesian = (5*5 + 10*3)/15 = 3.667) and hide rocky-path spekit.
  const favRes = await app.fetch(new Request("https://ascendus.example.com/fan-favorites.json"), env);
  assert.equal(favRes.status, 200);
  const favJson = (await favRes.json()) as {
    status: string;
    entries: Array<{ id: string; score: number; verified_ratings: number }>;
  };
  assert.equal(favJson.status, "published");
  assert.equal(favJson.entries.length, 1);
  assert.equal(favJson.entries[0]?.id, "crusoe");
  assert.equal(favJson.entries[0]?.verified_ratings, 5);
  assert.ok(Math.abs((favJson.entries[0]?.score ?? 0) - 3.667) < 0.01);

  const mcpFavRes = await app.fetch(
    new Request("https://ascendus.example.com/mcp/ascendus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "fan_favorites" } }),
    }),
    env,
  );
  const mcpFavJson = (await mcpFavRes.json()) as {
    result: { structuredContent: { entries: Array<{ id: string }> } };
  };
  assert.equal(mcpFavJson.result.structuredContent.entries.length, 1);
  assert.equal(mcpFavJson.result.structuredContent.entries[0]?.id, "crusoe");

  // March private Proof submission -> April publish -> 90-day purge deletes raw row while preserving public band.
  const proofRes = await app.fetch(
    new Request("https://ascendus.example.com/api/proof-intake", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targetId: "crusoe",
        track: "revenue-growth",
        cycleYear: 2026,
        amountUsd: 5_250_000,
        growthPct: 340.5,
        privateNotes: "CONFIDENTIAL-ACCOUNTANT-WORKSHEET",
        turnstileToken: "turnstile-ok-token",
      }),
    }),
    env,
  );
  assert.equal(proofRes.status, 201);
  const proofBody = (await proofRes.json()) as { id: string; displayRange: string; rawPurgeDays: number };
  assert.equal(proofBody.displayRange, "$1M to $10M");
  assert.equal(proofBody.rawPurgeDays, 90);

  // Mark Proof verified and published on 2026-04-05 with 90-day purge on 2026-07-04.
  sqlite
    .prepare("UPDATE proof_submissions SET verified = 1, published_at = ?, purge_after = ? WHERE id = ?")
    .run("2026-04-05T00:00:00.000Z", "2026-07-04T00:00:00.000Z", proofBody.id);

  // Run scheduled maintenance past 90-day purge deadline.
  currentNow = "2026-07-05T00:00:00.000Z";
  await app.scheduled({ cron: "0 6 * * 1" }, env);

  const remainingProofRows = sqlite.prepare("SELECT id FROM proof_submissions").all();
  assert.equal(remainingProofRows.length, 0);

  const growthMcpRes = await app.fetch(
    new Request("https://ascendus.example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "top_growth", arguments: { track: "revenue-growth" } },
      }),
    }),
    env,
  );
  const growthText = await growthMcpRes.text();
  assert.ok(!growthText.includes("CONFIDENTIAL-ACCOUNTANT-WORKSHEET"));
  assert.ok(!growthText.includes("5250000"));
  assert.match(growthText, /\$1M to \$10M/);
  assert.match(growthText, /340\.5/);
});

test("tier rubric, 24-month decay, XSS guard, and redacted scheduled() behave correctly", async () => {
  assert.equal(tierForScore(4.6).id, "peak-backer");
  assert.equal(tierForScore(2.2).id, "rocky-path");
  assert.equal(recencyDecayWeight(24), 0.5);
  assert.equal(isTierPublic(tierForScore(4.6), 4), false);
  assert.equal(isTierPublic(tierForScore(4.6), 5), true);
  assert.equal(isTierPublic(tierForScore(2.2), 10, "top-public"), false);
  assert.equal(isTierPublic(tierForScore(2.2), 10, "full-public"), true);

  const app = createWorkerApp(
    {
      companies: [
        {
          id: "xss-startup",
          name: "Unsafe Test",
          website: "javascript:alert(1)",
          hq_city: "Denver",
          sector: "Software",
        },
      ],
    },
    { sectors: { Software: 1 } },
    { fetchImpl: async () => new Response(null, { status: 204 }) },
  );

  const html = await (await app.fetch(new Request("https://ascendus.example.com/"))).text();
  assert.ok(!html.includes("javascript:alert(1)"));

  const badRpc = await app.fetch(
    new Request("https://ascendus.example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "null",
    }),
  );
  assert.equal(badRpc.status, 200);
  assert.equal(((await badRpc.json()) as { error: { code: number } }).error.code, -32600);

  const logs: string[] = [];
  const origLog = console.log;
  console.log = (entry: unknown) => logs.push(String(entry));
  try {
    await app.scheduled(
      { cron: "0 6 * * 1" },
      { REBUILD_WEBHOOK_URL: "https://secret.example.invalid/token/do-not-log" },
      { waitUntil: () => {}, passThroughOnException: () => {} },
    );
  } finally {
    console.log = origLog;
  }
  assert.equal(logs.length, 1);
  assert.ok(logs[0]?.includes('"target":"rebuild-webhook"'));
  assert.ok(!logs[0]?.includes("do-not-log"));
});

test("USD-ordered proof_rank, rubric_version, and clamped growth_percentile persist after 90-day Proof purge", async () => {
  assert.equal(RUBRIC_VERSION, "2026-world-impact-v1");
  assert.equal(clampPercentile(-12), 0);
  assert.equal(clampPercentile(145.4), 100);
  assert.equal(clampPercentile(Number.NaN), 0);

  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(initSql);
  sqlite.exec(migration002Sql);
  sqlite.exec(migration003Sql);
  const db = createSqliteD1Adapter(sqlite);
  let currentNow = "2026-04-05T00:00:00.000Z";
  const env: WorkerEnv = {
    DB: db,
    DEMO_ALLOW_TEST_TOKENS: "1",
    VERIFIED_SESSION_SECRET: TEST_SESSION_SECRET,
  };
  const app = createWorkerApp(distStartups, distStats, {
    now: () => currentNow,
    fetchImpl: async () => new Response(null, { status: 204 }),
  });

  const companies = distStartups.companies ?? [];
  const firstCompany = companies[0]!;
  const secondCompany = companies[1]!;
  const thirdCompany = companies[2]!;
  const fourthCompany = companies[3]!;

  // Insert verified rating and check rubric_version persistence on both verified_ratings and company_aggregates
  const rubricSession = await signTestSession({
    sub: "acct-rubric-1",
    email: "rubric-rater@example.com",
    emailVerified: true,
    exp: Math.floor(Date.parse("2027-04-05T00:00:00.000Z") / 1000),
  });
  const rateRes = await app.fetch(
    new Request("https://ascendus.example.com/api/ratings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CS-Verified-Session": rubricSession,
      },
      body: JSON.stringify({
        targetId: firstCompany.id,
        criteria: fullCriteria(4.8),
        turnstileToken: "turnstile-ok-token",
      }),
    }),
    env,
  );
  assert.equal(rateRes.status, 200);
  const ratingRubric = sqlite
    .prepare("SELECT rubric_version FROM verified_ratings WHERE target_id = ?")
    .get(firstCompany.id) as { rubric_version: string } | undefined;
  assert.equal(ratingRubric?.rubric_version, "2026-world-impact-v1");
  const aggRubric = sqlite
    .prepare("SELECT rubric_version FROM company_aggregates WHERE target_id = ?")
    .get(firstCompany.id) as { rubric_version: string } | undefined;
  assert.equal(aggRubric?.rubric_version, "2026-world-impact-v1");

  // Submit three revenue-growth Proof rows: first two tied at $8.4M (rank 1, 1), third lower USD with higher growth_pct (rank 3)
  const submitProof = async (targetId: string, cycleYear: number, amountUsd: number, growthPct: number) => {
    const res = await app.fetch(
      new Request("https://ascendus.example.com/api/proof-intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetId,
          cycleYear,
          track: "revenue-growth",
          amountUsd,
          growthPct,
          turnstileToken: "turnstile-ok-token",
        }),
      }),
      env,
    );
    return ((await res.json()) as { id: string }).id;
  };
  const firstId = await submitProof(firstCompany.id, 2026, 8_400_000, 80);
  const secondId = await submitProof(secondCompany.id, 2026, 8_400_000, 110);
  const thirdId = await submitProof(thirdCompany.id, 2026, 650_000, 450);

  // Staggered purge: firstCompany purges on 2026-07-04, second & third on 2026-07-10
  sqlite
    .prepare("UPDATE proof_submissions SET verified = 1, published_at = ?, purge_after = ? WHERE id = ?")
    .run("2026-04-05T00:00:00.000Z", "2026-07-04T00:00:00.000Z", firstId);
  sqlite
    .prepare("UPDATE proof_submissions SET verified = 1, published_at = ?, purge_after = ? WHERE id IN (?, ?)")
    .run("2026-04-05T00:00:00.000Z", "2026-07-10T00:00:00.000Z", secondId, thirdId);

  // Materialize full cohort before any purge
  await app.scheduled({ cron: "0 6 * * 1" }, env);

  // Pre-expiry submission (published July 1 before July 4 expiry) arrives before July 5 cron runs: must materialize BEFORE purge deletes firstId!
  const fifthCompany = companies[4]!;
  const preExpiryId = await submitProof(fifthCompany.id, 2026, 4_000_000, 130);
  sqlite
    .prepare("UPDATE proof_submissions SET verified = 1, published_at = ?, purge_after = ? WHERE id = ?")
    .run("2026-07-01T00:00:00.000Z", "2026-09-29T00:00:00.000Z", preExpiryId);

  // Already-ranked thirdCompany replaces its April proof after July 4 expiry (July 5, $99M): cohort must fall back to its April eligible proof ($650K), never freeze peers as rank 1 or leak the post-cutoff $99M range.
  currentNow = "2026-07-05T00:00:00.000Z";
  const lateReplacementId = await submitProof(thirdCompany.id, 2026, 99_000_000, 999);
  sqlite
    .prepare("UPDATE proof_submissions SET verified = 1, published_at = ?, purge_after = ? WHERE id = ?")
    .run("2026-07-05T00:00:00.000Z", "2026-10-03T00:00:00.000Z", lateReplacementId);
  // Already-ranked firstCompany (whose April proof expires July 4) also submits a post-cutoff replacement on July 5: Pass 2 after firstId is purged must keep revenue-growth:2026 locked via proof_cohort_locks instead of re-ranking Pass 2 with $50M/fourthCompany.
  const purgedOwnerLateId = await submitProof(firstCompany.id, 2026, 50_000_000, 777);
  sqlite
    .prepare("UPDATE proof_submissions SET verified = 1, published_at = ?, purge_after = ? WHERE id = ?")
    .run("2026-07-05T00:00:00.000Z", "2026-10-03T00:00:00.000Z", purgedOwnerLateId);

  // Removed company in 2026 aggregate row must NOT falsely freeze unpurged 2026 cohort before purge runs
  sqlite
    .prepare(
      `INSERT INTO company_aggregates (
        target_id, edition, ratings_count, public_tier, proof_cycle_year, proof_track, proof_display_range, proof_rank, proof_percentile, proof_verified, rubric_version, updated_at
      ) VALUES ('stale-removed-2026', '2026-honorees', 0, 0, 2026, 'revenue-growth', '$1M to $10M', 9, 10, 1, '2026-world-impact-v1', '2026-04-05T00:00:00.000Z')`,
    )
    .run();

  // Advance past firstCompany's July 4 expiry; latecomer fourthCompany published July 5 (>= expiry) must NOT materialize
  const lateId = await submitProof(fourthCompany.id, 2026, 50_000, 900);
  sqlite
    .prepare("UPDATE proof_submissions SET verified = 1, published_at = ?, purge_after = ? WHERE id = ?")
    .run("2026-07-05T00:00:00.000Z", "2026-10-03T00:00:00.000Z", lateId);
  await app.scheduled({ cron: "0 6 * * 1" }, env);
  sqlite.prepare("DELETE FROM company_aggregates WHERE target_id = 'stale-removed-2026'").run();

  const midRankings = (await readPublicGrowthRankings(db, distStartups))["revenue-growth"] ?? [];
  const tiedFirstTwo = midRankings.slice(0, 2);
  assert.deepEqual(tiedFirstTwo.map((e) => e.rank), [1, 1]);
  assert.deepEqual(tiedFirstTwo.map((e) => e.growth_percentile), [100, 100]);
  const rankedFifth = midRankings.find((e) => e.id === fifthCompany.id);
  assert.equal(rankedFifth?.rank, 3);
  const rankedThird = midRankings.find((e) => e.id === thirdCompany.id);
  assert.equal(rankedThird?.rank, 4);
  assert.equal(rankedThird?.growth_percentile, 0);
  const thirdAgg = sqlite
    .prepare("SELECT proof_growth_pct, proof_display_range FROM company_aggregates WHERE target_id = ?")
    .get(thirdCompany.id) as { proof_growth_pct: number; proof_display_range: string };
  assert.equal(thirdAgg.proof_growth_pct, 450);
  assert.equal(thirdAgg.proof_display_range.includes("99"), false);
  const firstAgg = sqlite
    .prepare("SELECT proof_growth_pct, proof_rank, proof_percentile FROM company_aggregates WHERE target_id = ?")
    .get(firstCompany.id) as { proof_growth_pct: number; proof_rank: number; proof_percentile: number };
  assert.equal(firstAgg.proof_growth_pct, 80);
  assert.equal(firstAgg.proof_rank, 1);
  assert.equal(firstAgg.proof_percentile, 100);
  const lateRow = midRankings.find((e) => e.id === fourthCompany.id);
  assert.equal(lateRow?.growth_percentile, undefined);

  // Removing the sole already-purged company (firstCompany) from the bundle while peers still hold live rows must NOT reopen the locked cohort for fourthCompany.
  const withoutPurgedOwner: StartupsBundle = {
    ...distStartups,
    companies: (distStartups.companies ?? []).filter((c) => c.id !== firstCompany.id),
  };
  await recomputeCompanyAggregates(db, withoutPurgedOwner, { nowIso: "2026-07-06T00:00:00.000Z" });
  const frozenAfterDrop = (await readPublicGrowthRankings(db, distStartups))["revenue-growth"] ?? [];
  assert.equal(frozenAfterDrop.find((e) => e.id === fourthCompany.id)?.growth_percentile, undefined);
  assert.equal(frozenAfterDrop.find((e) => e.id === secondCompany.id)?.rank, 1);
  assert.equal(frozenAfterDrop.find((e) => e.id === thirdCompany.id)?.rank, 4);

  // Advance past remaining 2026 purges
  currentNow = "2026-10-04T00:00:00.000Z";
  await app.scheduled({ cron: "0 6 * * 1" }, env);
  assert.equal(sqlite.prepare("SELECT id FROM proof_submissions").all().length, 0);

  // Superseded historical proof expiring BEFORE any live ranked peer must NOT cut off eligible entrants before peer's expiry (using funding-growth 2026 track).
  const fundAda = companies[0]!;
  const fundBen = companies[1]!;
  const fundCara = companies[2]!;
  const submitFunding = async (targetId: string, amountUsd: number, growthPct: number, publishedAt: string, purgeAfter: string) => {
    const res = await app.fetch(
      new Request("https://ascendus.example.com/api/proof-intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetId,
          cycleYear: 2026,
          track: "funding-growth",
          amountUsd,
          growthPct,
          turnstileToken: "turnstile-ok-token",
        }),
      }),
      env,
    );
    const id = ((await res.json()) as { id: string }).id;
    sqlite
      .prepare("UPDATE proof_submissions SET verified = 1, published_at = ?, purge_after = ? WHERE id = ?")
      .run(publishedAt, purgeAfter, id);
    return id;
  };
  currentNow = "2026-04-10T00:00:00.000Z";
  await submitFunding(fundAda.id, 1_000_000, 50, "2026-04-10T00:00:00.000Z", "2026-07-09T00:00:00.000Z");
  // Ada supersedes her July 9 proof with a newer April 15 proof expiring July 14, and Ben is ranked with July 12 expiry
  currentNow = "2026-04-15T00:00:00.000Z";
  await submitFunding(fundAda.id, 10_000_000, 200, "2026-04-15T00:00:00.000Z", "2026-07-14T00:00:00.000Z");
  await submitFunding(fundBen.id, 2_000_000, 100, "2026-04-13T00:00:00.000Z", "2026-07-12T00:00:00.000Z");
  await recomputeCompanyAggregates(db, distStartups, { nowIso: "2026-04-16T00:00:00.000Z" });
  // Cara submits July 10 (< Ben's July 12 expiry, > Ada's superseded July 9 expiry) and runs on July 13 before purge
  currentNow = "2026-07-13T00:00:00.000Z";
  await submitFunding(fundCara.id, 5_000_000, 150, "2026-07-10T00:00:00.000Z", "2026-10-08T00:00:00.000Z");
  await app.scheduled({ cron: "0 6 * * 1" }, env);
  const fundRankings = (await readPublicGrowthRankings(db, distStartups))["funding-growth"] ?? [];
  assert.deepEqual(
    fundRankings.map((e) => [e.id, e.rank, e.growth_percentile]),
    [
      [fundAda.id, 1, 100],
      [fundCara.id, 2, 50],
      [fundBen.id, 3, 0],
    ],
  );
  currentNow = "2026-10-09T00:00:00.000Z";
  await app.scheduled({ cron: "0 6 * * 1" }, env);

  // Removing a ranked owner BEFORE its proof first purges must NOT create a proof_cohort_locks freeze when scheduled() purges its expired proof.
  const withoutRemovedOwnerBundle: StartupsBundle = {
    ...distStartups,
    companies: (distStartups.companies ?? []).filter((c) => c.id !== fundAda.id),
  };
  const appWithoutRemovedOwner = createWorkerApp(withoutRemovedOwnerBundle, distStats, {
    now: () => currentNow,
    fetchImpl: async () => new Response(null, { status: 204 }),
  });
  currentNow = "2027-04-10T00:00:00.000Z";
  await submitFunding(fundAda.id, 1_000_000, 50, "2027-04-05T00:00:00.000Z", "2027-07-04T00:00:00.000Z");
  await submitFunding(fundBen.id, 2_000_000, 100, "2027-04-05T00:00:00.000Z", "2027-07-14T00:00:00.000Z");
  sqlite.prepare("UPDATE proof_submissions SET cycle_year = 2027 WHERE track = 'funding-growth'").run();
  await app.scheduled({ cron: "0 6 * * 1" }, env);
  currentNow = "2027-07-06T00:00:00.000Z";
  await appWithoutRemovedOwner.scheduled({ cron: "0 6 * * 1" }, env);
  assert.equal(
    sqlite.prepare("SELECT cohort_key FROM proof_cohort_locks WHERE cohort_key = 'funding-growth:2027'").all().length,
    0,
  );
  // Active peer fundBen (July 14) still allows eligible July 8 newcomer fundCara ($15M) to earn rank 1 & 100th percentile before peer expires.
  currentNow = "2027-07-10T00:00:00.000Z";
  const cara2027Id = await submitFunding(fundCara.id, 15_000_000, 300, "2027-07-08T00:00:00.000Z", "2027-10-06T00:00:00.000Z");
  sqlite.prepare("UPDATE proof_submissions SET cycle_year = 2027 WHERE id = ?").run(cara2027Id);
  await appWithoutRemovedOwner.scheduled({ cron: "0 6 * * 1" }, env);
  const fund2027 = (await readPublicGrowthRankings(db, withoutRemovedOwnerBundle))["funding-growth"] ?? [];
  assert.deepEqual(
    fund2027.map((e) => [e.id, e.rank, e.growth_percentile]),
    [
      [fundCara.id, 1, 100],
      [fundBen.id, 2, 0],
    ],
  );
  currentNow = "2027-10-07T00:00:00.000Z";
  await appWithoutRemovedOwner.scheduled({ cron: "0 6 * * 1" }, env);
  sqlite.prepare("DELETE FROM proof_cohort_locks WHERE cohort_key = 'funding-growth:2027'").run();
  currentNow = "2027-05-01T00:00:00.000Z";

  // New 2027 cycle excludes stale 2026 leaders from readPublicGrowthRankings, while a removed 2028 company never blanks valid 2027 rows
  const id2027 = await submitProof(fourthCompany.id, 2027, 2_000_000, 95);
  sqlite
    .prepare("UPDATE proof_submissions SET verified = 1, published_at = ?, purge_after = ? WHERE id = ?")
    .run("2027-04-05T00:00:00.000Z", "2027-07-04T00:00:00.000Z", id2027);
  await app.scheduled({ cron: "0 6 * * 1" }, env);
  sqlite
    .prepare(
      `INSERT INTO company_aggregates (
        target_id, edition, ratings_count, public_tier, proof_cycle_year, proof_track, proof_display_range, proof_rank, proof_percentile, proof_verified, rubric_version, updated_at
      ) VALUES ('removed-company', '2026-honorees', 0, 0, 2028, 'revenue-growth', '$1M to $10M', 1, 100, 1, '2026-world-impact-v1', '2028-04-05T00:00:00.000Z')`,
    )
    .run();
  const cy2027 = (await readPublicGrowthRankings(db, distStartups))["revenue-growth"] ?? [];
  assert.equal(cy2027.length, 1);
  assert.equal(cy2027[0]?.id, fourthCompany.id);
  assert.equal(cy2027[0]?.rank, 1);
  sqlite.prepare("DELETE FROM company_aggregates WHERE target_id = 'removed-company'").run();

  // Null proof_percentile omits growth_percentile (no proof_growth_pct fabrication); out-of-bounds clamps to [0, 100]
  sqlite.prepare("UPDATE company_aggregates SET proof_percentile = NULL WHERE target_id = ?").run(fourthCompany.id);
  const nullPctRankings = await readPublicGrowthRankings(db, distStartups);
  assert.equal("growth_percentile" in (nullPctRankings["revenue-growth"]?.[0] ?? {}), false);

  sqlite.prepare("UPDATE company_aggregates SET proof_percentile = 240 WHERE target_id = ?").run(fourthCompany.id);
  assert.equal((await readPublicGrowthRankings(db, distStartups))["revenue-growth"]?.[0]?.growth_percentile, 100);
  sqlite.prepare("UPDATE company_aggregates SET proof_percentile = -15 WHERE target_id = ?").run(fourthCompany.id);
  assert.equal((await readPublicGrowthRankings(db, distStartups))["revenue-growth"]?.[0]?.growth_percentile, 0);
});

test("account-required session auth, single updatable rating across email & edition changes, /api/ratings/mine, and migration 0003 dedupe", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(initSql);
  sqlite.exec(migration002Sql);

  // Seed duplicate multi-edition rows before migration 0003 to verify deduplication keeps newest row.
  sqlite
    .prepare(
      `INSERT INTO verified_ratings (id, created_at, updated_at, edition, target_id, rater_hash, criteria_json, weighted_score, note, rubric_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("old-row", "2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "2025-honorees", "jumpcloud", "a".repeat(64), JSON.stringify(fullCriteria(2)), 2, "old", "2026-world-impact-v1");
  sqlite
    .prepare(
      `INSERT INTO verified_ratings (id, created_at, updated_at, edition, target_id, rater_hash, criteria_json, weighted_score, note, rubric_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("new-row", "2026-02-01T00:00:00.000Z", "2026-03-02T00:00:00.000Z", "2026-honorees", "jumpcloud", "a".repeat(64), JSON.stringify(fullCriteria(4)), 4, "new", "2026-world-impact-v1");

  sqlite.exec(migration003Sql);
  const deduped = (
    sqlite
      .prepare("SELECT id, edition, weighted_score FROM verified_ratings WHERE target_id = 'jumpcloud'")
      .all() as Array<{ id: string; edition: string; weighted_score: number }>
  ).map((r) => ({ ...r }));
  assert.deepEqual(deduped, [{ id: "new-row", edition: "2026-honorees", weighted_score: 4 }]);

  const db = createSqliteD1Adapter(sqlite);
  let currentNow = "2026-12-20T00:00:00.000Z";
  const fixtureBundle: StartupsBundle = {
    companies: [
      ...(distStartups.companies ?? []),
      { id: "jumpcloud", name: "JumpCloud", website: "https://jumpcloud.example.com", hq_city: "Louisville", sector: "Software" },
    ],
  };
  const env: WorkerEnv = {
    DB: db,
    EDITION: "2026-honorees",
    VISIBILITY_MODE: "top-public",
    DEMO_ALLOW_TEST_TOKENS: "1",
    VERIFIED_SESSION_SECRET: TEST_SESSION_SECRET,
  };
  const app = createWorkerApp(fixtureBundle, distStats, {
    now: () => currentNow,
    fetchImpl: async () => new Response(null, { status: 204 }),
  });
  const validExp = Math.floor(Date.parse("2027-12-20T00:00:00.000Z") / 1000);
  const expiredExp = Math.floor(Date.parse("2026-12-19T00:00:00.000Z") / 1000);

  // Invalid session tokens return 401 on both POST /api/ratings and GET /api/ratings/mine.
  const badSessions = [
    "",
    "not-a-token",
    await signTestSession({ sub: "acct-1", emailVerified: true, exp: validExp }, "wrong-secret"),
    await signTestSession({ sub: "acct-1", emailVerified: true, exp: expiredExp }),
    await signTestSession({ sub: "acct-1", emailVerified: false, exp: validExp }),
    await signTestSession({ email: "nosub@example.com", emailVerified: true, exp: validExp }),
    await signTestSession({ sub: "   ", emailVerified: true, exp: validExp }),
  ];
  for (const tok of badSessions) {
    const postRes = await app.fetch(
      new Request("https://ascendus.example.com/api/ratings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(tok ? { "X-CS-Verified-Session": tok } : {}),
        },
        body: JSON.stringify({ targetId: "jumpcloud", criteria: fullCriteria(4), turnstileToken: "turnstile-ok-token" }),
      }),
      env,
    );
    assert.equal(postRes.status, 401);
    const mineRes = await app.fetch(
      new Request("https://ascendus.example.com/api/ratings/mine?targetId=jumpcloud", {
        headers: tok ? { "X-CS-Verified-Session": tok } : {},
      }),
      env,
    );
    assert.equal(mineRes.status, 401);
  }

  // Cross-origin Origin header rejected with 403.
  const validSessionV1 = await signTestSession({
    sub: "acct-jump",
    email: "before@example.com",
    emailVerified: true,
    exp: validExp,
  });
  const crossOriginPost = await app.fetch(
    new Request("https://ascendus.example.com/api/ratings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example.com",
        "X-CS-Verified-Session": validSessionV1,
      },
      body: JSON.stringify({ targetId: "jumpcloud", criteria: fullCriteria(3), turnstileToken: "turnstile-ok-token" }),
    }),
    env,
  );
  assert.equal(crossOriginPost.status, 403);
  const crossOriginMine = await app.fetch(
    new Request("https://ascendus.example.com/api/ratings/mine", {
      headers: {
        Origin: "https://evil.example.com",
        "X-CS-Verified-Session": validSessionV1,
      },
    }),
    env,
  );
  assert.equal(crossOriginMine.status, 403);

  // First save creates single row.
  const firstRes = await app.fetch(
    new Request("https://ascendus.example.com/api/ratings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://ascendus.example.com",
        "X-CS-Verified-Session": validSessionV1,
      },
      body: JSON.stringify({ targetId: "jumpcloud", criteria: fullCriteria(3), note: "Initial", turnstileToken: "turnstile-ok-token" }),
    }),
    env,
  );
  assert.equal(firstRes.status, 200);
  assert.equal(((await firstRes.json()) as { updated: boolean }).updated, false);
  assert.equal(firstRes.headers.get("Cache-Control"), "private, no-store");
  assert.equal(firstRes.headers.get("Access-Control-Allow-Origin"), null);

  // Second save after email change and edition change updates the same single row and preserves created_at.
  currentNow = "2027-01-05T00:00:00.000Z";
  const validSessionV2 = await signTestSession({
    sub: "acct-jump",
    email: "after@example.com",
    emailVerified: true,
    exp: Math.floor(Date.parse("2028-01-05T00:00:00.000Z") / 1000),
  });
  const secondRes = await app.fetch(
    new Request("https://ascendus.example.com/api/ratings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CS-Verified-Session": validSessionV2,
      },
      body: JSON.stringify({ targetId: "jumpcloud", criteria: fullCriteria(5), note: "Updated", turnstileToken: "turnstile-ok-token" }),
    }),
    { ...env, EDITION: "2027-honorees" },
  );
  assert.equal(secondRes.status, 200);
  assert.equal(((await secondRes.json()) as { updated: boolean }).updated, true);

  const storedRows = sqlite
    .prepare("SELECT edition, weighted_score, note, created_at, updated_at FROM verified_ratings WHERE target_id = 'jumpcloud' AND rater_hash != ?")
    .all("a".repeat(64)) as Array<{ edition: string; weighted_score: number; note: string; created_at: string; updated_at: string }>;
  assert.equal(storedRows.length, 1);
  assert.equal(storedRows[0]?.edition, "2027-honorees");
  assert.equal(storedRows[0]?.weighted_score, 5);
  assert.equal(storedRows[0]?.note, "Updated");
  assert.equal(storedRows[0]?.created_at, "2026-12-20T00:00:00.000Z");
  assert.equal(storedRows[0]?.updated_at, "2027-01-05T00:00:00.000Z");

  // GET /api/ratings/mine returns private, no-store single and list views with zero rater_hash/sub/email leakage.
  const singleRes = await app.fetch(
    new Request("https://ascendus.example.com/api/ratings/mine?targetId=jumpcloud", {
      headers: { "X-CS-Verified-Session": validSessionV2 },
    }),
    env,
  );
  assert.equal(singleRes.status, 200);
  assert.equal(singleRes.headers.get("Cache-Control"), "private, no-store");
  assert.equal(singleRes.headers.get("Vary"), "X-CS-Verified-Session, Origin");
  assert.equal(singleRes.headers.get("Access-Control-Allow-Origin"), null);
  const singleText = await singleRes.text();
  assert.ok(!singleText.includes("rater_hash"));
  assert.ok(!singleText.includes("acct-jump"));
  assert.ok(!singleText.includes("after@example.com"));
  const singleBody = JSON.parse(singleText) as { ok: boolean; rating: { targetId: string; score: number; edition: string; note: string } };
  assert.equal(singleBody.ok, true);
  assert.equal(singleBody.rating.targetId, "jumpcloud");
  assert.equal(singleBody.rating.score, 5);
  assert.equal(singleBody.rating.edition, "2027-honorees");
  assert.equal(singleBody.rating.note, "Updated");

  const listRes = await app.fetch(
    new Request("https://ascendus.example.com/api/ratings/mine", {
      headers: { "X-CS-Verified-Session": validSessionV2 },
    }),
    env,
  );
  assert.equal(listRes.status, 200);
  const listBody = (await listRes.json()) as { ok: boolean; ratings: Array<{ targetId: string }> };
  assert.equal(listBody.ratings.length, 1);
  assert.equal(listBody.ratings[0]?.targetId, "jumpcloud");

  // Invalid targetId returns 400.
  const badTargetMine = await app.fetch(
    new Request("https://ascendus.example.com/api/ratings/mine?targetId=INVALID_ID", {
      headers: { "X-CS-Verified-Session": validSessionV2 },
    }),
    env,
  );
  assert.equal(badTargetMine.status, 400);
});
