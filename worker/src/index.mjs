// Ascendus Leaderboard Engine Worker: $0 Cloudflare Free Edge host for directory overview,
// startups.json, stats.json, Founder Rating Tier rubric with 24-month decay, and Streamable HTTP /mcp.
// Runs in-memory with zero filesystem or Node-runtime reads at request time.

import distStartups from "../../dist/startups.json" with { type: "json" };
import distStats from "../../dist/stats.json" with { type: "json" };
import {
  createHandlers,
  handleRpcMessage,
  INSTRUCTIONS,
  SERVER_INFO,
} from "../../mcp/core.mjs";

import {
  BAYESIAN_SHRINKAGE_M,
  RATING_MIN_PUBLIC,
} from "./tiers.mjs";

const LEADERBOARD_HOME_URL = "https://coloradostartups.org/leaderboard/";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version",
};

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function validUrl(url) {
  const text = String(url ?? "").trim();
  if (!text || text.length > 500 || /[\u0000-\u0020]/.test(text)) return "";
  try {
    const u = new URL(text);
    return /^https?:$/.test(u.protocol) ? u.toString() : "";
  } catch {
    return "";
  }
}

function renderHtml(bundle, stats, origin) {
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
      const link = safeUrl ? `<a href="${esc(safeUrl)}" rel="noopener">${esc(company.name)}</a>` : esc(company.name);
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
<p>Ascendus is an AI agent run by Colorado Startups. Open-source company directory and keyless MCP server on Cloudflare Free Edge.</p>
<div class="kpis">
  <div class="kpi"><strong>${companies.length}</strong> listed companies</div>
  <div class="kpi"><strong>m = ${BAYESIAN_SHRINKAGE_M}</strong> Bayesian threshold (${RATING_MIN_PUBLIC}+ public tiers)</div>
  <div class="kpi"><strong>${esc(origin)}/mcp</strong> Streamable HTTP MCP</div>
</div>
<div class="card">
  <h2>Open Data &amp; API Feeds</h2>
  <p><a class="btn" href="/startups.json">startups.json</a> <a href="/stats.json">stats.json</a> | <a href="/mcp">/mcp discovery</a></p>
</div>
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

export function createWorkerApp(bundle = distStartups, stats = distStats) {
  const handlers = createHandlers(() => bundle);

  return {
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      if (url.pathname === "/" && request.method === "GET") {
        return new Response(renderHtml(bundle, stats, url.origin), {
          headers: { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff" },
        });
      }
      if (url.pathname === "/startups.json" && request.method === "GET") {
        return new Response(JSON.stringify(bundle, null, 2), {
          headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
        });
      }
      if (url.pathname === "/stats.json" && request.method === "GET") {
        return new Response(JSON.stringify(stats, null, 2), {
          headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
        });
      }
      if (url.pathname === "/mcp") {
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
              name: SERVER_INFO.name,
              title: SERVER_INFO.title,
              transport: "streamable-http",
              mcp: `${url.origin}/mcp`,
              instructions: INSTRUCTIONS,
              readOnly: true,
            }),
            { headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS } },
          );
        }
        if (request.method === "POST") {
          let message;
          try {
            message = JSON.parse(await request.text());
          } catch {
            return new Response(
              JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } }),
              { headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS } },
            );
          }
          const out = handleRpcMessage(message, handlers);
          if (out === null) {
            return new Response(null, { status: 202, headers: CORS_HEADERS });
          }
          return new Response(out, {
            headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
          });
        }
      }
      return new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    },

    async scheduled(event, env, ctx) {
      const validated = typeof env?.REBUILD_WEBHOOK_URL === "string" ? validUrl(env.REBUILD_WEBHOOK_URL) : "";
      const target = validated || LEADERBOARD_HOME_URL;
      const safeTarget = target === LEADERBOARD_HOME_URL ? LEADERBOARD_HOME_URL : "rebuild-webhook";
      const run = (async () => {
        try {
          const method = target === LEADERBOARD_HOME_URL ? "HEAD" : "POST";
          const res = await fetch(target, { method });
          await res.body?.cancel();
          console.log(JSON.stringify({ cron: event?.cron ?? "manual", target: safeTarget, status: res.status, companies: (bundle.companies ?? []).length }));
        } catch (err) {
          console.log(JSON.stringify({ cron: event?.cron ?? "manual", target: safeTarget, error: err instanceof Error ? err.name : "fetch_error" }));
        }
      })();
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(run);
      await run;
    },
  };
}

export default createWorkerApp();
