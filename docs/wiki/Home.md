# 🚀 Startup Leaderboard Wiki (`Ascendus`)

Ascendus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Startup Leaderboard data.

```mermaid
flowchart LR
  DIR["🏢 115 Verified Companies<br/>(A to Z, First-Party HTTPS)"] --> CFG["⚙️ leaderboard.config.yaml<br/>+ product.lock (Leaderbeard)"]
  IN["🌱 March Private D1 Intake<br/>Past-Year $220K+ Cash-Comp Headcount<br/>+ Verified Account & Turnstile Ratings"] -->|"Maintainer Verifies"| PUB["🏆 April Public Reveal<br/>Banded Ranges + 24m Decay Bayesian"]
  PUB --> PURGE["🧹 90-Day Worker Purge<br/>Raw Financials Deleted"]
  PUB --> WEB["🌐 coloradostartups.org/leaderboard/"]
  PUB --> MCP["🤖 Dual-Spec Ascendus /mcp<br/>2026-07-28 + 2025-06-18"]
  classDef priv fill:#FEF2F2,stroke:#DC2626,color:#7F1D1D
  classDef pub fill:#ECFDF5,stroke:#059669,color:#065F46
  classDef mcp fill:#F5F3FF,stroke:#7C3AED,color:#4C1D95
  class IN,PURGE priv
  class DIR,CFG,PUB,WEB pub
  class MCP mcp
```

## 📚 Wiki Pages

| Page | Covers |
| --- | --- |
| [Home](Home) | Dataset snapshot, regions, sectors, architecture guards, and Board `#22` links |
| [Dual-Pillar Scoring](Dual-Pillar-Scoring) | April 2027 `$220,000/yr` pre-tax cash-comp headcount (`Startup < 50 FTE` / `Growth >= 50 FTE`, ranges only) and 7-criteria Bayesian World Impact Karma |
| [Ascendus MCP](Ascendus-MCP) | Dual-spec `2026-07-28` (`server/discover`) and `2025-06-18` (`initialize`), stdio, and OIDC registry |

## 📊 Dataset Snapshot

| Metric | Value |
| --- | --- |
| Current edition | `2026-honorees` (unranked honorees, A to Z) |
| Verified companies | 115 |
| Edition entries | 127 (115 distinct companies) |
| First-party and official sources | 163 |
| Street-pinned coordinates | 73 / 115 |
| Companies with founded year | 31 / 115 |
| Fan Favorites | `collecting` (0 entries, quorum `N >= 5`) |
| Next verified reveal | The April 2027 verified edition will rank companies in Startup (< 50 FTE) and Growth (>= 50 FTE) peer tiers by past-year employees paid strictly over $220,000/yr in pre-tax cash compensation (salary, cash bonuses, and cash proceeds from company stock sold that year; unsold equity excluded), published as ranges only. |
| Upstream engine pin | `Colorado-Startups/leaderbeard@6690987` |

## 🗺️ Regions

| Corridor | Companies |
| --- | ---: |
| `photon-mountain` | 57 |
| `fluxon-ridge` | 7 |
| `plasma-prairie` | 3 |
| `neuron-basin` | 15 |
| `graviton-upland` | 7 |
| `therma-mesa` | 2 |
| `zeolite-plateau` | 2 |
| `elsewhere` | 10 |
| `unassigned` | 12 |

## 🏭 Sectors

| Sector | Companies |
| --- | ---: |
| Software | 16 |
| Health care | 15 |
| Consumer and retail | 10 |
| Space and aerospace | 10 |
| Materials and manufacturing | 7 |
| Energy and climate | 6 |
| Food and beverage | 5 |
| AI and data | 4 |
| Cybersecurity | 4 |
| Education | 4 |
| Fintech and insurance | 4 |
| Hardware and robotics | 4 |
| Quantum and photonics | 4 |
| Real estate and construction | 4 |
| Travel, hospitality and events | 4 |
| Life sciences | 3 |
| Logistics and mobility | 3 |
| Cloud and infrastructure | 2 |
| Defense and public safety | 2 |
| Media and entertainment | 2 |
| Nonprofit and community | 2 |

## 🏙️ Headquarters

Cities with 2 or more listed companies across 30 distinct headquarters.

| City | Companies |
| --- | ---: |
| Denver | 40 |
| Boulder | 31 |
| Colorado Springs | 6 |
| Centennial | 4 |
| Golden | 4 |
| Crested Butte | 2 |
| Edwards | 2 |
| Lakewood | 2 |
| Longmont | 2 |
| Westminster | 2 |

## 🏗️ Architecture & Guards

| Layer | Role | Guard |
| --- | --- | --- |
| Single live host | `coloradostartups.org` (`coloradostartups-site` Worker + `coloradostartups` D1) | Canonical feed published from `dist/startups.json` and `dist/stats.json` |
| Reference template (`worker/`) | Reusable Cloudflare Worker + D1 template | Not deployed as a second live database |
| Community config (`leaderboard.config.yaml`) | `startups` topic, `Ascendus` Hero Agent, March intake, April reveal | `90`-day raw purge, `C = 3.0`, `m = 10`, `24`-month decay, `top-public` |
| Dual-spec MCP (`mcp/`) | `https://coloradostartups.org/mcp/ascendus` (`io.github.Colorado-Startups/ascendus`) | `2026-07-28` + `2025-06-18`, offline `mcp/stdio-server.ts` |
| Automated wiki mirror | `.github/workflows/wiki.yml` | Mirrors `docs/wiki/` on every push to `main` touching `docs/wiki/**` |
| `#rate-karma` quest hook | `karma-startups` (`karma_startups` in D1) | Verified Colorado Startups account required; one active rating per startup per account, updatable anytime at `coloradostartups.org/leaderboard/rate/#rate-karma` |

## 🎯 Project Board & Trackers

| Tracker | Link |
| --- | --- |
| Board `#22` | [Startup Leaderboard Project Board](https://github.com/orgs/Colorado-Startups/projects/22) |
| Issue `#6` | [March 2027 verified $220K+ cash-comp headcount intake cycle](https://github.com/Colorado-Startups/startup-leaderboard/issues/6) |
| Issue `#7` | [Publish Bayesian 7-criteria Startup Karma once N >= 5 quorum is met](https://github.com/Colorado-Startups/startup-leaderboard/issues/7) |
| Verification and 90-day purge runbook | [ops/runbooks/promote-submissions.md](https://github.com/Colorado-Startups/website/blob/main/ops/runbooks/promote-submissions.md) |
| All Issues | [Repository Issues](https://github.com/Colorado-Startups/startup-leaderboard/issues) |
| Live leaderboard | [coloradostartups.org/leaderboard/](https://coloradostartups.org/leaderboard/) |
| Upstream engine | [Leaderbeard Wiki](https://github.com/Colorado-Startups/leaderbeard/wiki) |
