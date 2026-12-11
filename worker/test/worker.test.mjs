import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createWorkerApp } from "../src/index.mjs";
import { isTierPublic, recencyDecayWeight, tierForScore } from "../src/tiers.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const distStartups = JSON.parse(readFileSync(path.join(root, "dist/startups.json"), "utf8"));
const distStats = JSON.parse(readFileSync(path.join(root, "dist/stats.json"), "utf8"));

test("worker renders Brand Navy directory overview and serves JSON bundles", async () => {
  const app = createWorkerApp(distStartups, distStats);
  const html = await (await app.fetch(new Request("https://ascendus.example.com/"))).text();
  assert.match(html, /Ascendus Leaderboard Engine/);
  assert.match(html, /Software/);
  assert.match(html, /#001970/);
  assert.ok(!html.includes("\u2014") && !html.includes(" \u2013 "));

  const startupsRes = await app.fetch(new Request("https://ascendus.example.com/startups.json"));
  assert.equal(startupsRes.status, 200);
  const payload = await startupsRes.json();
  assert.ok(Array.isArray(payload.companies) && payload.companies.length >= 100);

  const statsRes = await app.fetch(new Request("https://ascendus.example.com/stats.json"));
  assert.equal(statsRes.status, 200);

  const sseRes = await app.fetch(
    new Request("https://ascendus.example.com/mcp", { headers: { Accept: "text/event-stream" } }),
  );
  assert.equal(sseRes.status, 405);

  const optRes = await app.fetch(new Request("https://ascendus.example.com/mcp", { method: "OPTIONS" }));
  assert.equal(optRes.status, 204);
  assert.match(optRes.headers.get("Access-Control-Allow-Headers") ?? "", /MCP-Protocol-Version/);
});

test("worker handles Streamable HTTP /mcp calls cleanly", async () => {
  const app = createWorkerApp(distStartups, distStats);
  const disc = await app.fetch(new Request("https://ascendus.example.com/mcp"));
  assert.equal(disc.status, 200);
  assert.equal((await disc.json()).name, "ascendus");

  const rpc = await app.fetch(
    new Request("https://ascendus.example.com/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );
  assert.equal(rpc.status, 200);
  assert.equal((await rpc.json()).result.tools.length, 5);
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
  assert.equal((await badRpc.json()).error.code, -32600);

  const logs = [];
  const origLog = console.log;
  console.log = (entry) => logs.push(entry);
  try {
    await app.scheduled(
      { cron: "0 6 * * 1" },
      { REBUILD_WEBHOOK_URL: "https://secret.example.invalid/token/do-not-log" },
      { waitUntil: () => {} },
    );
  } finally {
    console.log = origLog;
  }
  assert.equal(logs.length, 1);
  assert.ok(logs[0].includes('"target":"rebuild-webhook"'));
  assert.ok(!logs[0].includes("do-not-log"));
});
