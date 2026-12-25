// Ascendus Leaderboard Engine Worker: $0 Cloudflare Free Edge host for directory overview,
// startups.json, stats.json, fan-favorites.json, D1 verified ratings + 24m decay rollup,
// March/April Proof intake with 90d purge, and dual-spec Streamable HTTP /mcp.

import distStartups from "../../dist/startups.json" with { type: "json" };
import distStats from "../../dist/stats.json" with { type: "json" };
import {
  createHandlers,
  DISCLOSURE,
  handleRpcPayload,
  INSTRUCTIONS,
  SERVER_INFO,
  SUPPORTED_PROTOCOL_VERSIONS,
  type StartupsBundle,
} from "../../mcp/core.ts";
import {
  purgeExpiredSubmissions,
  readPublicFanFavorites,
  readPublicGrowthRankings,
  recomputeCompanyAggregates,
  resolveEdition,
  resolveVisibilityMode,
  type ExecutionContext,
  type ScheduledController,
  type WorkerEnv,
} from "./db.ts";
import {
  PRIVATE_API_HEADERS,
  handleMyRatingRequest,
  handleProofIntakeRequest,
  handleRatingsRequest,
  type FetchLike,
} from "./ratings.ts";
import { BAYESIAN_SHRINKAGE_M, RATING_MIN_PUBLIC } from "./tiers.ts";

const LEADERBOARD_HOME_URL = "https://coloradostartups.org/leaderboard/";
export const RATE_KARMA_ANCHOR = "#rate-karma";
export const KARMA_QUEST_KEY = "karma-startups";
export const MEMBER_QUEST_ID = "karma_startups";
export const CANONICAL_RATE_URL = "https://coloradostartups.org/leaderboard/rate/#rate-karma";

const CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
};

export interface StatsBundle {
  readonly sectors?: Readonly<Record<string, number>>;
  readonly [key: string]: unknown;
}

export interface WorkerDeps {
  readonly now?: () => string;
  readonly fetchImpl?: FetchLike;
}

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function validUrl(url: unknown): string {
  const text = String(url ?? "").trim();
  if (!text || text.length > 500 || /[\u0000-\u0020]/.test(text)) return "";
  try {
    const u = new URL(text);
    return /^https?:$/.test(u.protocol) ? u.toString() : "";
  } catch {
    return "";
  }
}

function renderHtml(bundle: StartupsBundle, stats: StatsBundle, origin: string): string {
  const companies = bundle.companies ?? [];
  const sectorRows = Object.entries(stats.sectors ?? {})
    .sort(([a, na], [b, nb]) => nb - na || a.localeCompare(b))
    .slice(0, 15)
    .map(([sector, n]) => `<tr><td>${esc(sector)}</td><td>${n}</td></tr>`)
    .join("");
  const previewRows = companies
    .slice(0, 20)
    .map((company) => {
      const safeUrl = validUrl(company.website);
      const link = safeUrl
        ? `<a href="${esc(safeUrl)}" rel="noopener noreferrer">${esc(company.name)}</a>`
        : esc(company.name);
      return `<li><strong>${link}</strong> <span class="meta">${esc(company.hq_city)} | ${esc(company.sector)}</span></li>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ascendus Leaderboard Engine | Colorado Startups</title>
<style>
:root{color-scheme:only light;--bg:#FFFFFF;--surface:#F2F4F8;--ink:#001970;--dim:#384C8F;--rule:#D6DAE8;--gold:#FFD100}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,sans-serif}
main{max-width:56rem;margin:0 auto;padding:2rem 1rem}
.card{background:var(--surface);border:1px solid var(--rule);border-radius:10px;padding:1rem;margin:1rem 0}
.kpis{display:flex;gap:1rem;flex-wrap:wrap}
.kpi{background:var(--bg);border:1px solid var(--rule);border-radius:8px;padding:.75rem 1rem}
.btn{display:inline-block;background:var(--gold);color:var(--ink);font-weight:700;padding:.5rem .9rem;border-radius:6px;text-decoration:none}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:.4rem;border-bottom:1px solid var(--rule)}
.meta{color:var(--dim);font-size:.9rem}
</style>
</head>
<body>
<main>
<h1>Ascendus Leaderboard Engine</h1>
<p>${esc(DISCLOSURE)} Open-source company directory, D1 verified ratings, and dual-spec MCP server on Cloudflare Free Edge.</p>
<div class="kpis">
  <div class="kpi"><strong>${companies.length}</strong> listed companies</div>
  <div class="kpi"><strong>m = ${BAYESIAN_SHRINKAGE_M}</strong> Bayesian threshold (${RATING_MIN_PUBLIC}+ public tiers, 24m decay)</div>
  <div class="kpi"><strong>${esc(origin)}/mcp/ascendus</strong> Dual-spec Streamable HTTP MCP</div>
</div>
<div class="card">
  <h2>Open Data &amp; API Feeds</h2>
  <p><a class="btn" href="/startups.json">startups.json</a> <a href="/stats.json">stats.json</a> | <a href="/fan-favorites.json">fan-favorites.json</a> | <a href="/mcp/ascendus">/mcp/ascendus discovery</a></p>
</div>
<section id="rate-karma" class="card" data-quest-key="${KARMA_QUEST_KEY}" data-member-quest-id="${MEMBER_QUEST_ID}" data-fast-path="verified-member" data-auth-mode="account-required">
  <h2>Rate World Impact Karma (7 Criteria)</h2>
  <p>Rating requires a verified Colorado Startups account. Each account holds one rating per startup and can update it anytime on <a href="${CANONICAL_RATE_URL}">coloradostartups.org/leaderboard/rate/#rate-karma</a>. Your first rating completes the quest (<code>${KARMA_QUEST_KEY}</code> / <code>${MEMBER_QUEST_ID}</code>).</p>
  <p><a class="btn" href="${CANONICAL_RATE_URL}">Rate a Startup</a></p>
</section>
<div class="card">
  <h2>Top Sectors</h2>
  <table><thead><tr><th>Sector</th><th>Companies</th></tr></thead><tbody>${sectorRows}</tbody></table>
</div>
<div class="card">
  <h2>Sample Honorees</h2>
  <ul>${previewRows}</ul>
</div>
</main>
</body>
</html>`;
}

async function resolveEnrichedBundle(bundle: StartupsBundle, env?: WorkerEnv): Promise<StartupsBundle> {
  if (!env?.DB) return bundle;
  const edition = resolveEdition(env);
  const visibilityMode = resolveVisibilityMode(env);
  const [fanFavorites, growthRankings] = await Promise.all([
    readPublicFanFavorites(env.DB, bundle, edition, visibilityMode),
    readPublicGrowthRankings(env.DB, bundle),
  ]);
  return {
    ...bundle,
    fan_favorites: fanFavorites,
    growth_rankings: growthRankings,
  };
}

export function createWorkerApp(
  bundle: StartupsBundle = distStartups as unknown as StartupsBundle,
  stats: StatsBundle = distStats as StatsBundle,
  deps: WorkerDeps = {},
) {
  const now = deps.now ?? (() => new Date().toISOString());
  const fetchImpl = deps.fetchImpl ?? fetch;

  return {
    async fetch(request: Request, env: WorkerEnv = {}, _ctx?: ExecutionContext): Promise<Response> {
      const url = new URL(request.url);
      if (request.method === "OPTIONS") {
        if (url.pathname === "/api/ratings" || url.pathname === "/api/ratings/mine") {
          return new Response(null, { status: 204, headers: PRIVATE_API_HEADERS });
        }
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      if (url.pathname === "/" && request.method === "GET") {
        return new Response(renderHtml(bundle, stats, url.origin), {
          headers: { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff" },
        });
      }
      if (url.pathname === "/startups.json" && request.method === "GET") {
        const enriched = await resolveEnrichedBundle(bundle, env);
        return new Response(JSON.stringify(enriched, null, 2), {
          headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
        });
      }
      if (url.pathname === "/stats.json" && request.method === "GET") {
        return new Response(JSON.stringify(stats, null, 2), {
          headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
        });
      }
      if (url.pathname === "/fan-favorites.json" && request.method === "GET") {
        const enriched = await resolveEnrichedBundle(bundle, env);
        const payload = enriched.fan_favorites ?? { status: "collecting", min_ratings: RATING_MIN_PUBLIC, entries: [] };
        return new Response(JSON.stringify(payload, null, 2), {
          headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
        });
      }
      if (url.pathname === "/.well-known/oauth-protected-resource" && request.method === "GET") {
        return new Response(
          JSON.stringify({
            resource: `${url.origin}/mcp/ascendus`,
            scopes_supported: ["mcp:read"],
            bearer_methods_supported: [],
            resource_documentation: "https://github.com/Colorado-Startups/startup-leaderboard",
          }),
          { headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS } },
        );
      }
      if (url.pathname === "/api/ratings/mine") {
        return handleMyRatingRequest(request, env, now());
      }
      if (url.pathname === "/api/ratings") {
        return handleRatingsRequest(request, env, bundle, now(), fetchImpl);
      }
      if (url.pathname === "/api/proof-intake") {
        const res = await handleProofIntakeRequest(request, env, bundle, now(), fetchImpl);
        const headers = new Headers(res.headers);
        for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
        return new Response(res.body, { status: res.status, headers });
      }
      if (url.pathname === "/mcp" || url.pathname === "/mcp/ascendus") {
        if (request.method === "GET") {
          const accept = (request.headers.get("accept") ?? "").toLowerCase();
          if (accept.includes("text/event-stream")) {
            return new Response("Method Not Allowed", {
              status: 405,
              headers: { Allow: "POST, OPTIONS", "Content-Type": "text/plain; charset=utf-8", ...CORS_HEADERS },
            });
          }
          return new Response(
            JSON.stringify({
              id: SERVER_INFO.id,
              name: SERVER_INFO.name,
              title: SERVER_INFO.title,
              transport: "streamable-http",
              protocols: [...SUPPORTED_PROTOCOL_VERSIONS],
              mcp: `${url.origin}/mcp/ascendus`,
              instructions: INSTRUCTIONS,
              readOnly: true,
            }),
            { headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS } },
          );
        }
        if (request.method === "POST") {
          let message: unknown;
          try {
            message = JSON.parse(await request.text());
          } catch {
            return new Response(
              JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } }),
              { headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS } },
            );
          }
          const enriched = await resolveEnrichedBundle(bundle, env);
          const handlers = createHandlers(() => enriched);
          const out = handleRpcPayload(message, handlers);
          if (out === null) {
            return new Response(null, { status: 202, headers: CORS_HEADERS });
          }
          return new Response(JSON.stringify(out), {
            headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
          });
        }
      }
      return new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    },

    async scheduled(event: ScheduledController = {}, env: WorkerEnv = {}, ctx?: ExecutionContext): Promise<void> {
      const nowIso = now();
      const validated = typeof env.REBUILD_WEBHOOK_URL === "string" ? validUrl(env.REBUILD_WEBHOOK_URL) : "";
      const target = validated || LEADERBOARD_HOME_URL;
      const safeTarget = target === LEADERBOARD_HOME_URL ? LEADERBOARD_HOME_URL : "rebuild-webhook";

      const run = (async () => {
        let purgedProofCount = 0;
        let purgedTokensCount = 0;
        if (env.DB) {
          const edition = resolveEdition(env);
          const visibilityMode = resolveVisibilityMode(env);
          const allowedIds = new Set((bundle.companies ?? []).map((c) => c.id));
          await recomputeCompanyAggregates(env.DB, bundle, { edition, visibilityMode, nowIso });
          const purge = await purgeExpiredSubmissions(env.DB, nowIso, allowedIds);
          purgedProofCount = purge.purgedProofCount;
          purgedTokensCount = purge.purgedTokensCount;
          await recomputeCompanyAggregates(env.DB, bundle, { edition, visibilityMode, nowIso });
        }

        try {
          const method = target === LEADERBOARD_HOME_URL ? "HEAD" : "POST";
          const res = await fetchImpl(target, { method });
          await res.body?.cancel();
          console.log(
            JSON.stringify({
              cron: event.cron ?? "manual",
              target: safeTarget,
              status: res.status,
              companies: (bundle.companies ?? []).length,
              purgedProofCount,
              purgedTokensCount,
            }),
          );
        } catch (err) {
          console.log(
            JSON.stringify({
              cron: event.cron ?? "manual",
              target: safeTarget,
              error: err instanceof Error ? err.name : "fetch_error",
              purgedProofCount,
              purgedTokensCount,
            }),
          );
        }
      })();

      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(run);
      await run;
    },
  };
}

export default createWorkerApp();
