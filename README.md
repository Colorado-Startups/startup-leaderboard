# Colorado Startup Leaderboard

```mermaid
flowchart LR
  A["🏢 115 verified companies"] --> B["🌱 March private intake"]
  B --> C["✅ Verification"]
  C --> D["🏆 April verified reveal"]
  E["⭐ Community ratings"] --> F["🧮 Bayesian smoothing<br/>m = 10"]
  F --> G["🎖️ Fan Favorites"]
  H["📚 Open company directory"] --> I["🤖 Ascendus MCP"]
  D --> I
  G --> I

  classDef blue fill:#dbeafe,stroke:#2563eb,color:#111827;
  classDef green fill:#dcfce7,stroke:#16a34a,color:#111827;
  classDef amber fill:#fef3c7,stroke:#d97706,color:#111827;
  classDef pink fill:#fce7f3,stroke:#db2777,color:#111827;
  class A,B,C blue;
  class D,E,F green;
  class G,H amber;
  class I pink;
```

## 🏆 Official tracks

The April 2027 verified edition will rank companies in Startup (`< 50 FTE`) and Growth (`>= 50 FTE`) peer tiers by past-year employees paid strictly over `$220,000/yr` in total pre-tax cash compensation (salary, cash bonuses, and cash proceeds from company stock sold that year; unsold or paper equity excluded). That threshold is `2x` SmartAsset's Denver single-adult comfortable-living salary (`$108,992/yr`, 50/30/20 rule), rounded.

| Track | 🌱 March intake | ✅ Verification | 🏆 Early April reveal | Public display |
| --- | --- | --- | --- | --- |
| 💵 Cash-Comp Headcount (`cash-comp`, primary) | Private submission (`>= 1` qualifying employee, open through March 31, 2027) | Payroll records, accountant attestation, or first-party financial records | Ranked by employees paid over `$220,000/yr` pre-tax cash in Startup (`< 50 FTE`) and Growth (`>= 50 FTE`); tie-break by total `fte_headcount` descending, then `legal_name` A to Z | `high_comp_range` only (`1-4`, `5-14`, `15-49`, `50-149`, `150-plus`); raw records purged 90 days post-publish |
| Legacy compatibility tracks (`revenue-growth`, `funding-growth`) | Superseded for April 2027 | Preserved for older rows and reference worker compatibility | Superseded by `cash-comp` | Optional legacy range fields accepted by `validateEdition()` |
| Fan Favorites | Nominate and rate Colorado companies | Verified Colorado Startups account required (one active rating per startup per account, updatable anytime) plus Cloudflare Turnstile | Community-rated ranking after Bayesian smoothing (`C = 3.0`, `m = 10`, 24-month decay, `N >= 5`, `top-public`) | Seven criterion scores plus an overall score (`#rate-karma`, `karma-startups` / `karma_startups`) |

### Verified edition entry schema (`kind: ranked`)

Upstream `startup-leaderboard` uses `kind: ranked` with positive integer `rank` values (`website/scripts/leaderboard/sync-startups.mjs` translates `ranked` to website `kind: verified`). Honoree editions (`kind: honorees`) remain strictly unranked and reject all ranking and metric fields.

| Field | Required on `ranked` | Allowed values | Notes |
| --- | --- | --- | --- |
| `company` | Yes | Existing company `id` | Unique per `(company, group)` pair |
| `group` | Yes | String, 1 to 60 chars | Board group (for example `Overall`) |
| `rank` | Yes | Positive integer (`>= 1`) | Computed locally from verified records |
| `tier` | Optional | `startup`, `growth` | Startup (`< 50 FTE`), Growth (`>= 50 FTE`) |
| `high_comp_range` | Optional | `1-4`, `5-14`, `15-49`, `50-149`, `150-plus` | Public cash-comp headcount range only; never exact counts |
| `track` | Optional | `cash-comp`, `revenue`, `funding`, `fan-favorite` | Use `cash-comp` for April 2027 verified entries |
| `revenue_range` | Optional (legacy) | `under-1m`, `1m-5m`, `5m-20m`, `20m-100m`, `over-100m` | Backwards-compatible legacy range |
| `growth_pct` | Optional (legacy) | Finite number | Backwards-compatible legacy field |
| `funding_growth_pct` | Optional (legacy) | Finite number | Backwards-compatible legacy field |
| `funding_range` | Optional (legacy) | Non-empty string, up to 60 chars | Backwards-compatible legacy field |

## 🧭 Current edition

| Edition | Status | Companies | Entries | Order |
| --- | ---: | ---: | ---: | --- |
| 2026 Honorees | Published and unranked | 115 | 127 | A to Z |

## 🗺️ 7 locked regions plus elsewhere

| Corridor | Domain | Coverage |
| --- | --- | --- |
| `photon-mountain` | `photonmountain.co` | North and West Denver, Boulder, Golden, Arvada, and surrounding suburbs |
| `fluxon-ridge` | `fluxon-ridge.coloradostartups.org` | Colorado Springs, Fountain |
| `plasma-prairie` | `plasma-prairie.coloradostartups.org` | Fort Collins, Loveland, Windsor |
| `neuron-basin` | `neuron-basin.coloradostartups.org` | South and Central Denver, Fitzsimons / CU Anschutz (Aurora), Englewood, Lakewood, Littleton, and surrounding suburbs |
| `graviton-upland` | `graviton-upland.coloradostartups.org` | DIA / CASP through Aurora to Centennial Airport (Centennial, Lone Tree, and surrounding suburbs) |
| `therma-mesa` | `thermamesa.co` | Durango / Southwest Colorado |
| `zeolite-plateau` | `zeolite-plateau.coloradostartups.org` | Grand Junction / Fruita / Palisade |
| `elsewhere` | none | Colorado communities outside the 7 locked regions |

## ⭐ 7 Fan Favorite criteria

| # | Criterion | Weight |
| ---: | --- | ---: |
| 1 | Product Magic & Craft | 20% |
| 2 | Real Customer Love | 20% |
| 3 | Founder Grit | 15% |
| 4 | World & Colorado Good | 15% |
| 5 | Dream Team Culture | 10% |
| 6 | Bold Bet | 10% |
| 7 | Shipping Velocity | 10% |

```text
Score = (v/(v+10))*R + (10/(v+10))*C

v = verified rating count (minimum 5 for public tiers in top-public mode; 24-month recency decay half-life)
R = company mean rating
C = 3.0 global prior mean
m = 10 Bayesian shrinkage weight
```

## 🤖 Ascendus MCP

Ascendus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Startup Leaderboard data.

| Property | Value |
| --- | --- |
| Remote MCP | `https://coloradostartups.org/mcp/leaderbeard` |
| Registry name | `io.github.Colorado-Startups/ascendus` |
| Access | Read-only |
| Key required | Free Colorado Startups account (OAuth 2.1) |
| Tools | `search_startups`, `top_growth`, `fan_favorites`, `startup_profile`, `sector_stats` |

### Connect cards

| App | Connect path | Use |
| --- | --- | --- |
| 🟣 Claude | Add the `Colorado-Startups/startup-leaderboard` marketplace, then enable the `ascendus` plugin | Claude loads the remote MCP and routing skill |
| 🔵 OpenCode | Add a remote MCP server named `ascendus` with the remote MCP URL | Ask for Colorado companies, sectors or Fan Favorites |
| 🟢 Devin | Add a remote MCP server named `ascendus` with the remote MCP URL | Use the five read-only tools in research sessions |
| 🟠 Zed | Add `ascendus` as an MCP or context server with the remote MCP URL | Ask the Agent Panel for startup profiles |
| 🟡 Goose | Add `ascendus` as a remote MCP extension with the remote MCP URL | Use search and sector statistics in Goose chats |
| ⚫ Copilot | Add an HTTP MCP server named `ascendus` with the remote MCP URL | Use the tools in Copilot agent mode |
| 🔴 Gemini | Add `ascendus` under MCP servers with the remote MCP URL | Use the read-only directory in Gemini sessions |

<details>
<summary>🟣 Claude connect card</summary>

```bash
claude mcp add --transport http ascendus https://coloradostartups.org/mcp/leaderbeard
```

</details>

<details>
<summary>🔵 OpenCode connect card</summary>

```bash
opencode mcp add ascendus --url https://coloradostartups.org/mcp/leaderbeard
```

`opencode.jsonc`:

```jsonc
{
  "mcp": {
    "servers": {
      "ascendus": {
        "type": "remote",
        "url": "https://coloradostartups.org/mcp/leaderbeard"
      }
    }
  }
}
```

</details>

<details>
<summary>🟢 Devin connect card</summary>

```bash
devin mcp add -s user ascendus https://coloradostartups.org/mcp/leaderbeard
```

```json
{
  "mcpServers": {
    "ascendus": {
      "url": "https://coloradostartups.org/mcp/leaderbeard"
    }
  }
}
```

</details>

<details>
<summary>🟠 Zed connect card</summary>

```json
{
  "context_servers": {
    "ascendus": {
      "url": "https://coloradostartups.org/mcp/leaderbeard"
    }
  }
}
```

</details>

<details>
<summary>🟡 Goose connect card</summary>

```yaml
extensions:
  ascendus:
    name: Ascendus
    type: streamable_http
    uri: https://coloradostartups.org/mcp/leaderbeard
    enabled: true
    timeout: 300
```

</details>

<details>
<summary>⚫ Copilot connect card</summary>

VS Code uses `servers`:

```json
{
  "servers": {
    "ascendus": {
      "type": "http",
      "url": "https://coloradostartups.org/mcp/leaderbeard"
    }
  }
}
```

Copilot Global uses `~/.copilot/mcp-config.json` with `mcpServers`:

```json
{
  "mcpServers": {
    "ascendus": {
      "type": "http",
      "url": "https://coloradostartups.org/mcp/leaderbeard"
    }
  }
}
```

</details>

<details>
<summary>🔴 Gemini connect card</summary>

```bash
gemini mcp add --transport http --scope user ascendus https://coloradostartups.org/mcp/leaderbeard
```

```json
{
  "mcpServers": {
    "ascendus": {
      "httpUrl": "https://coloradostartups.org/mcp/leaderbeard"
    }
  }
}
```

</details>

### Generic MCP configuration

| Mode | Configuration |
| --- | --- |
| Remote | HTTP URL |
| Offline local | Node stdio runner reading `dist/startups.json` |

```json
{
  "mcpServers": {
    "ascendus": {
      "type": "http",
      "url": "https://coloradostartups.org/mcp/leaderbeard"
    }
  }
}
```

```json
{
  "mcpServers": {
    "ascendus": {
      "type": "stdio",
      "command": "node",
      "args": ["mcp/stdio-server.ts"]
    }
  }
}
```

## 🗺️ Open directory guide

This directory combines a Caruso-inspired focus on local company leadership with an Endeavor-inspired focus on founder ambition, evidence and community impact.

| Open practice | What it means here |
| --- | --- |
| 🌐 Open company records | One YAML file per company in `data/companies/` |
| 🔎 Verifiable facts | Every fact links first-party company pages or press releases over HTTPS |
| 🚫 No closed aggregators | Crunchbase, PitchBook, CB Insights, Tracxn, ZoomInfo, Owler, Apollo, RocketReach, LinkedIn and Wikipedia are not accepted sources |
| 🧮 Open ranking math | `rubric/tracks.json` publishes the weights and Bayesian formula |
| 🤝 Open corrections | Issues and pull requests propose additions, updates and fixes |
| 🛡️ Privacy boundary | Raw financial submissions, rating submissions and contact data never enter git |

### Reuse guide

| Step | Action | Output |
| ---: | --- | --- |
| 1 | Fork or copy the public data contract | `data/companies/` YAML records |
| 2 | Verify each company from first-party pages or press releases | HTTPS `sources` |
| 3 | Adapt the three tracks and seven criteria | `rubric/tracks.json` |
| 4 | Run the validator | `dist/startups.json` and `dist/stats.json` |
| 5 | Connect the MCP shape to a read-only endpoint | A local or remote directory agent |

## 📊 Data and build map

| Path | Role |
| --- | --- |
| `data/companies/` | 115 verified company YAML records |
| `data/editions/` | Edition membership and publication metadata |
| `data/fan-favorites/2026-seed.json` | Empty initial Fan Favorites aggregate |
| `rubric/tracks.json` | Machine-readable track rules |
| `scripts/validate_and_build.ts` | Strict Node 24 TypeScript validator and deterministic bundle builder |
| `dist/startups.json` | Public directory bundle used by the offline MCP runner |
| `dist/stats.json` | Public counts by sector and headquarters |
| `mcp/stdio-server.ts` | Optional offline dual-spec stdio MCP runner |
| `product.lock` | Pinned upstream `Colorado-Startups/leaderbeard` commit |
| `leaderboard.config.yaml` | Leaderbeard community configuration (`startups`, `Ascendus`) |
| `worker/` | Reusable Cloudflare Worker + D1 (D1 migrations `0001` to `0003`) + dual-spec `/mcp` reference template (not a second live Colorado Startups database; `coloradostartups.org` is the single live host syncing from `dist/startups.json`) |
| `plugins/ascendus/` | Ascendus plugin package |

### Live host vs. reference template

| Role | Host and resources | Data source |
| --- | --- | --- |
| Single live host | `https://coloradostartups.org` (`Colorado-Startups/website`, Worker `coloradostartups-site` + D1 `coloradostartups`) | Syncs canonical 115-company feed from `https://colorado-startups.github.io/startup-leaderboard/startups.json` |
| Reusable reference template | `worker/wrangler.jsonc` (placeholder zero-UUID `database_id`, local tests and community forks only) | Local `dist/startups.json` and `dist/stats.json`; forks replace `name`, `database_name`, `database_id`, and `SITE_URL` |

## ✅ Verify locally

```bash
npx tsc --noEmit
node tools/checks.ts --self-test
node tools/checks.ts
node scripts/validate_and_build.ts --self-test
node scripts/validate_and_build.ts --check
node --test scripts/test_leaderboard.ts
node --test mcp/test-stdio.ts
node --test worker/test/worker.test.ts
```

## 🧭 Project and contribution paths

| Destination | Link |
| --- | --- |
| Project Board `#22` | [Colorado Startups project 22](https://github.com/orgs/Colorado-Startups/projects/22) |
| Verification and 90-day purge runbook | [ops/runbooks/promote-submissions.md](https://github.com/Colorado-Startups/website/blob/main/ops/runbooks/promote-submissions.md) (local D1 script [`review-submissions.mjs`](https://github.com/Colorado-Startups/website/blob/main/scripts/leaderboard/review-submissions.mjs); nominations open through March 31, 2027) |
| Submit a startup | [Open the submit-startup form](https://github.com/Colorado-Startups/startup-leaderboard/issues/new?template=submit-startup.yml) |
| Update a startup | [Open the update-startup form](https://github.com/Colorado-Startups/startup-leaderboard/issues/new?template=update-startup.yml) |
| Contribution rules | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Agent rules | [AGENTS.md](AGENTS.md) |

## 📜 License map

| Material | License |
| --- | --- |
| Data and documentation | [CC0-1.0](LICENSE) |
| Scripts and MCP runner | [0BSD](LICENSES/0BSD.txt) |
