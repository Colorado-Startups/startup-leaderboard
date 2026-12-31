#!/usr/bin/env node
/**
 * Deterministically generate docs/wiki/Home.md and docs/wiki/_Sidebar.md
 * from dist/startups.json, dist/stats.json, and product.lock.
 *
 *   node scripts/generate_wiki.ts          write docs/wiki/Home.md and docs/wiki/_Sidebar.md
 *   node scripts/generate_wiki.ts --check  verify generated wiki files are current
 *
 * Uses only built-in Node modules and local validator helpers.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CORRIDOR_SLUGS,
  loadJson,
  readText,
  type LeaderboardPayload,
  type LeaderboardStats,
} from "./validate_and_build.ts";

export interface ProductLock {
  upstream: string;
  ref: string;
  commit: string;
  updatedAt: string;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedCountsDesc(counts: Record<string, number>): Array<[string, number]> {
  return Object.entries(counts).sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return compareCodeUnits(a[0], b[0]);
  });
}

export function renderWikiHome(
  payload: LeaderboardPayload,
  stats: LeaderboardStats,
  lock: ProductLock,
): string {
  const streetPinnedCount = payload.companies.filter(
    (company) => typeof company.lat === "number" && typeof company.lon === "number",
  ).length;

  const corridorCounts = new Map<string, number>();
  for (const slug of CORRIDOR_SLUGS) {
    corridorCounts.set(slug, 0);
  }
  let unassignedCount = 0;
  for (const company of payload.companies) {
    if (typeof company.corridor === "string" && corridorCounts.has(company.corridor)) {
      corridorCounts.set(company.corridor, (corridorCounts.get(company.corridor) ?? 0) + 1);
    } else {
      unassignedCount += 1;
    }
  }

  const regionRows = CORRIDOR_SLUGS.map(
    (slug) => `| \`${slug}\` | ${corridorCounts.get(slug) ?? 0} |`,
  );
  if (unassignedCount > 0) {
    regionRows.push(`| \`unassigned\` | ${unassignedCount} |`);
  }

  const sectorEntries = sortedCountsDesc(stats.sectors);
  const sectorRows = sectorEntries.map(([sector, count]) => `| ${sector} | ${count} |`);

  const hqEntries = sortedCountsDesc(stats.headquarters);
  const topHqRows = hqEntries
    .filter(([, count]) => count >= 2)
    .map(([city, count]) => `| ${city} | ${count} |`);

  const shortCommit = lock.commit.slice(0, 7);

  const lines: string[] = [
    "# 🚀 Startup Leaderboard Wiki (`Ascendus`)",
    "",
    "Ascendus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Startup Leaderboard data.",
    "",
    "```mermaid",
    "flowchart LR",
    `  DIR["🏢 ${stats.companies} Verified Companies<br/>(A to Z, First-Party HTTPS)"] --> CFG["⚙️ leaderboard.config.yaml<br/>+ product.lock (Leaderbeard)"]`,
    '  IN["🌱 March Private D1 Intake<br/>Past-Year $220K+ Cash-Comp Headcount<br/>+ Verified Account & Turnstile Ratings"] -->|"Maintainer Verifies"| PUB["🏆 April Public Reveal<br/>Banded Ranges + 24m Decay Bayesian"]',
    '  PUB --> PURGE["🧹 90-Day Worker Purge<br/>Raw Financials Deleted"]',
    '  PUB --> WEB["🌐 coloradostartups.org/leaderboard/"]',
    '  PUB --> MCP["🤖 Dual-Spec Ascendus /mcp<br/>2026-07-28 + 2025-06-18"]',
    "  classDef priv fill:#FEF2F2,stroke:#DC2626,color:#7F1D1D",
    "  classDef pub fill:#ECFDF5,stroke:#059669,color:#065F46",
    "  classDef mcp fill:#F5F3FF,stroke:#7C3AED,color:#4C1D95",
    "  class IN,PURGE priv",
    "  class DIR,CFG,PUB,WEB pub",
    "  class MCP mcp",
    "```",
    "",
    "## 📚 Wiki Pages",
    "",
    "| Page | Covers |",
    "| --- | --- |",
    "| [Home](Home) | Dataset snapshot, regions, sectors, architecture guards, and Board `#22` links |",
    "| [Dual-Pillar Scoring](Dual-Pillar-Scoring) | April 2027 `$220,000/yr` pre-tax cash-comp headcount (`Startup < 50 FTE` / `Growth >= 50 FTE`, ranges only) and 7-criteria Bayesian World Impact Karma |",
    "| [Ascendus MCP](Ascendus-MCP) | Dual-spec `2026-07-28` (`server/discover`) and `2025-06-18` (`initialize`), stdio, and OIDC registry |",
    "",
    "## 📊 Dataset Snapshot",
    "",
    "| Metric | Value |",
    "| --- | --- |",
    `| Current edition | \`${payload.latest_edition}\` (${payload.latest_edition_status}, A to Z) |`,
    `| Verified companies | ${stats.companies} |`,
    `| Edition entries | ${stats.edition_entries} (${stats.distinct_edition_companies} distinct companies) |`,
    `| First-party and official sources | ${stats.sources} |`,
    `| Street-pinned coordinates | ${streetPinnedCount} / ${stats.companies} |`,
    `| Companies with founded year | ${stats.companies_with_founded_year} / ${stats.companies} |`,
    `| Fan Favorites | \`${String(stats.fan_favorite_status)}\` (${stats.fan_favorite_entries} entries, quorum \`N >= ${String(stats.minimum_verified_ratings)}\`) |`,
    `| Next verified reveal | ${payload.april_verified_edition} |`,
    `| Upstream engine pin | \`${lock.upstream}@${shortCommit}\` |`,
    "",
    "## 🗺️ Regions",
    "",
    "| Corridor | Companies |",
    "| --- | ---: |",
    ...regionRows,
    "",
    "## 🏭 Sectors",
    "",
    "| Sector | Companies |",
    "| --- | ---: |",
    ...sectorRows,
    "",
    "## 🏙️ Headquarters",
    "",
    `Cities with 2 or more listed companies across ${hqEntries.length} distinct headquarters.`,
    "",
    "| City | Companies |",
    "| --- | ---: |",
    ...topHqRows,
    "",
    "## 🏗️ Architecture & Guards",
    "",
    "| Layer | Role | Guard |",
    "| --- | --- | --- |",
    "| Single live host | `coloradostartups.org` (`coloradostartups-site` Worker + `coloradostartups` D1) | Canonical feed published from `dist/startups.json` and `dist/stats.json` |",
    "| Reference template (`worker/`) | Reusable Cloudflare Worker + D1 template | Not deployed as a second live database |",
    "| Community config (`leaderboard.config.yaml`) | `startups` topic, `Ascendus` Hero Agent, March intake, April reveal | `90`-day raw purge, `C = 3.0`, `m = 10`, `24`-month decay, `top-public` |",
    "| Dual-spec MCP (`mcp/`) | `https://coloradostartups.org/mcp/ascendus` (`io.github.Colorado-Startups/ascendus`) | `2026-07-28` + `2025-06-18`, offline `mcp/stdio-server.ts` |",
    "| Automated wiki mirror | `.github/workflows/wiki.yml` | Mirrors `docs/wiki/` on every push to `main` touching `docs/wiki/**` |",
    "| `#rate-karma` quest hook | `karma-startups` (`karma_startups` in D1) | Verified Colorado Startups account required; one active rating per startup per account, updatable anytime at `coloradostartups.org/leaderboard/rate/#rate-karma` |",
    "",
    "## 🎯 Project Board & Trackers",
    "",
    "| Tracker | Link |",
    "| --- | --- |",
    "| Board `#22` | [Startup Leaderboard Project Board](https://github.com/orgs/Colorado-Startups/projects/22) |",
    "| Issue `#6` | [March 2027 verified $220K+ cash-comp headcount intake cycle](https://github.com/Colorado-Startups/startup-leaderboard/issues/6) |",
    "| Issue `#7` | [Publish Bayesian 7-criteria Startup Karma once N >= 5 quorum is met](https://github.com/Colorado-Startups/startup-leaderboard/issues/7) |",
    "| Verification and 90-day purge runbook | [ops/runbooks/promote-submissions.md](https://github.com/Colorado-Startups/website/blob/main/ops/runbooks/promote-submissions.md) |",
    "| All Issues | [Repository Issues](https://github.com/Colorado-Startups/startup-leaderboard/issues) |",
    "| Live leaderboard | [coloradostartups.org/leaderboard/](https://coloradostartups.org/leaderboard/) |",
    "| Upstream engine | [Leaderbeard Wiki](https://github.com/Colorado-Startups/leaderbeard/wiki) |",
    "",
  ];

  return lines.join("\n");
}

export function renderWikiSidebar(
  payload: LeaderboardPayload,
  stats: LeaderboardStats,
): string {
  const sectorCount = Object.keys(stats.sectors).length;
  const lines: string[] = [
    "# 🚀 Startup Leaderboard (`Ascendus`)",
    "",
    `${stats.companies} companies across ${sectorCount} sectors (\`${payload.latest_edition}\`, unranked).`,
    "",
    "## 🧭 Navigate",
    "- [🏠 Home](Home)",
    "- [📊 Dual-Pillar Scoring](Dual-Pillar-Scoring)",
    "- [🤖 Ascendus MCP](Ascendus-MCP)",
    "- [🎯 Project board #22](https://github.com/orgs/Colorado-Startups/projects/22)",
    "- [🐛 Issues](https://github.com/Colorado-Startups/startup-leaderboard/issues)",
    "- [📦 Code and docs](https://github.com/Colorado-Startups/startup-leaderboard)",
    "- [🌐 Live leaderboard](https://coloradostartups.org/leaderboard/)",
    "- [🔌 Ascendus MCP](https://coloradostartups.org/connect/#ascendus)",
    "",
    "## 🏛️ Ecosystem Hubs",
    "- [🏔️ Website](https://github.com/Colorado-Startups/website/wiki)",
    "- [🧔 Leaderbeard Engine](https://github.com/Colorado-Startups/leaderbeard/wiki)",
    "- [💎 Investor Leaderboard](https://github.com/Colorado-Startups/investor-leaderboard/wiki)",
    "- [🏅 Sponsor Leaderboard](https://github.com/Colorado-Startups/sponsor-leaderboard/wiki)",
    "- [🧑‍🏫 Mentor Leaderboard](https://github.com/Colorado-Startups/mentor-leaderboard/wiki)",
    "- [🛠️ Contributor Leaderboard](https://github.com/Colorado-Startups/contributor-leaderboard/wiki)",
    "- [📅 Events](https://github.com/Colorado-Startups/events/wiki)",
    "- [🧭 Resources](https://github.com/Colorado-Startups/resources/wiki)",
    "- [🪙 Perks](https://github.com/Colorado-Startups/perks/wiki)",
    "- [🏰 Guildalf Community](https://github.com/Colorado-Startups/guildalf/wiki)",
    "",
  ];

  return lines.join("\n");
}

export function writeOrCheckWiki(root: string, checkOnly: boolean): string[] {
  const payload = loadJson<LeaderboardPayload>(path.join(root, "dist", "startups.json"));
  const stats = loadJson<LeaderboardStats>(path.join(root, "dist", "stats.json"));
  const lock = loadJson<ProductLock>(path.join(root, "product.lock"));

  const outputs: ReadonlyArray<readonly [string, string]> = [
    [path.join(root, "docs", "wiki", "Home.md"), renderWikiHome(payload, stats, lock)],
    [path.join(root, "docs", "wiki", "_Sidebar.md"), renderWikiSidebar(payload, stats)],
  ];

  const findings: string[] = [];
  for (const [filePath, wanted] of outputs) {
    const rel = path.relative(root, filePath).split(path.sep).join("/");
    if (checkOnly) {
      if (!fs.existsSync(filePath)) {
        findings.push(`${rel}: missing; run node scripts/generate_wiki.ts`);
      } else if (readText(filePath).replace(/\r\n/g, "\n") !== wanted) {
        findings.push(`${rel}: stale; run node scripts/generate_wiki.ts`);
      }
    } else {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, wanted, "utf8");
    }
  }
  return findings;
}

export function main(argv: readonly string[]): number {
  const args = argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    console.log("  node scripts/generate_wiki.ts          write docs/wiki/Home.md and docs/wiki/_Sidebar.md");
    console.log("  node scripts/generate_wiki.ts --check  verify generated wiki files are current");
    return 2;
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.dirname(here);
  const checkOnly = args.length === 1 && args[0] === "--check";

  try {
    const findings = writeOrCheckWiki(root, checkOnly);
    for (const finding of findings) {
      console.log(`wiki: ${finding}`);
    }
    if (findings.length > 0) {
      console.log(`wiki: ${findings.length} finding(s)`);
      return 1;
    }
    const action = checkOnly ? "current" : "built";
    console.log(`wiki: clean; generated wiki files ${action}`);
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`wiki: could not check: ${message} (infrastructure, not a finding)`);
    return 2;
  }
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exitCode = main(process.argv);
}
