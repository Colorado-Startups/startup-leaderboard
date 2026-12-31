# 📊 Dual-Pillar Scoring

Ascendus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Startup Leaderboard data.

```mermaid
flowchart LR
  L1["Layer 1: Verified Startup Directory (A to Z, unranked)"] --> Q["2D Proof ($220K+ Cash-Comp) x Startup Karma Standings"]
  L2["Layer 2: Past-Year $220,000/yr Pre-Tax Cash-Comp Headcount (March -> April, 90d purge)"] --> Q
  L3["Layer 3: Startup Karma (7 criteria, C=3.0, m=10, 24m decay, N>=5 top-public)"] --> Q
  classDef blue fill:#DBEAFE,stroke:#2563EB,color:#1E3A8A
  classDef green fill:#DCFCE7,stroke:#16A34A,color:#14532D
  class L1,L2,L3 blue
  class Q green
```

## 💰 Pillar 1: Past-Year $220,000/yr Pre-Tax Cash-Comp Headcount

| Rule | Policy |
| --- | --- |
| Metric (`high_comp_employees_over_220k`) | Employees paid strictly over `$220,000/yr` in total pre-tax cash compensation during the reporting year (salary, cash bonuses, and cash proceeds from company stock sold that year; unsold or paper equity excluded) |
| Benchmark | `2x` SmartAsset's Denver single-adult comfortable-living salary (`$108,992/yr`, 50/30/20 rule), rounded to `$220,000/yr` |
| Eligibility floor | Minimum `1` qualifying employee (`0`, negative, fractional, and non-finite counts return `null`) |
| Peer tiers | Startup (`< 50 FTE`) and Growth (`>= 50 FTE`) |
| Tie-break | Total `fte_headcount` high to low, then `legal_name` A to Z |
| Public display | `high_comp_range` only (`1-4`, `5-14`, `15-49`, `50-149`, `150-plus`) with `track: "cash-comp"`; never exact headcounts |
| Legacy compatibility | Older `revenue_range` (`under-1m` to `over-100m`), `growth_pct`, `funding_growth_pct`, `funding_range`, and `track` values (`revenue`, `funding`, `fan-favorite`) remain accepted by `validateEdition()` |
| Intake window | March via private Cloudflare D1 intake (`coloradostartups.org/leaderboard/nominate/`); nominations remain open through March 31, 2027 |
| Reveal month | Early April 2027 after maintainer verification of private D1 submissions using the local Wrangler/Cloudflare OAuth script ([`review-submissions.mjs`](https://github.com/Colorado-Startups/website/blob/main/scripts/leaderboard/review-submissions.mjs)) |
| Raw retention | All 12 sensitive payload fields (including `high_comp_employees_over_220k` and `fte_headcount`) purge `90` days post-publish; unclaimed rows sweep at `180` days ([`promote-submissions.md`](https://github.com/Colorado-Startups/website/blob/main/ops/runbooks/promote-submissions.md)) |
| Git boundary | Zero raw payroll records, financial sheets, exact headcounts, or contact details enter git |

## ⭐ Pillar 2: Startup Karma (7 Criteria)

| Parameter | Value | Purpose |
| --- | ---: | --- |
| Prior Mean (`C`) | `3.00` | Fixed midpoint so hidden caution rows never shift public standings |
| Shrinkage Weight (`m`) | `10` | Dampens small sample spikes |
| Recency Half-Life | `24` months | Exponential decay (`0.5^(months/24)`) keeps scores current |
| Public Quorum (`N`) | `5` | Minimum account-verified ratings required before any tier publishes |
| Visibility Mode | `top-public` | Top `3` tiers publish; `< 2.80` tiers stay member-gated |
| Rate Anchor & Quest Hook | `#rate-karma` | `karma-startups` (`karma_startups` in D1) at `coloradostartups.org/leaderboard/rate/#rate-karma`; verified Colorado Startups account required (one active rating per startup per account, updatable anytime, guarded by Cloudflare Turnstile) |

### Seven Startup Karma Criteria (`sum = 1.00`)

| Criterion ID | Label | 1 to 5 Scale | Weight |
| --- | --- | --- | ---: |
| `product_innovation` | Product Magic & Craft | 1: Vaporware · 5: Users would riot if it vanished | `0.20` |
| `customer_traction` | Real Customer Love | 1: Just LinkedIn hype · 5: Word-of-mouth wildfire | `0.20` |
| `founder_grit` | Founder Grit | 1: Folds at first bump · 5: Ships through thin air | `0.15` |
| `colorado_impact` | World & Colorado Good | 1: Net drain · 5: Lifts the whole state | `0.15` |
| `team_culture` | Dream Team Culture | 1: Burnout factory · 5: Friends beg to work here | `0.10` |
| `market_ambition` | Bold Bet | 1: Tiny copycat · 5: Category-defining swing | `0.10` |
| `momentum` | Shipping Velocity | 1: Stuck in neutral · 5: Shipping every week | `0.10` |

### Five Karma Tiers

| Tier ID | Label | Mascot | Score range | Public in `top-public` |
| --- | --- | --- | --- | --- |
| `peak-backer` | Rocket Titan | Titan | `4.30` to `5.00` | Yes |
| `basecamp-ally` | Builder Dwarf | Dwarf | `3.60` to `4.29` | Yes |
| `trail-partner` | Tinker Gnome | Gnome | `2.80` to `3.59` | Yes |
| `rocky-path` | Bug Gremlin | Gremlin | `2.00` to `2.79` | No (member-gated) |
| `greedy-goblin` | Hype Goblin | Goblin | `1.00` to `1.99` | No (member-gated) |
