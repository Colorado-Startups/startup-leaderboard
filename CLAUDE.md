# Claude Code instructions

Claude Code follows [`AGENTS.md`](AGENTS.md). This file adds the Claude-specific operating view.

```mermaid
flowchart TD
  Q["❓ Task"] --> P["1️⃣ Plan small"]
  P --> D["2️⃣ Change data or docs"]
  D --> V["3️⃣ Validate"]
  V --> T["4️⃣ Test"]
  T --> R["5️⃣ Report exact output"]
  classDef blue fill:#dbeafe,stroke:#2563eb,color:#111827;
  classDef green fill:#dcfce7,stroke:#16a34a,color:#111827;
  class Q,P blue;
  class D,V,T green;
  class R blue;
```

## Priority order

| Priority | Source |
| ---: | --- |
| 1 | House rules and explicit user instructions |
| 2 | [`AGENTS.md`](AGENTS.md) |
| 3 | This file |

## Claude checklist

| Step | Required action |
| ---: | --- |
| 1 | Read `AGENTS.md` before editing |
| 2 | Keep changes small and public-safe |
| 3 | Rebuild `dist/` after data or rubric edits with `node scripts/validate_and_build.ts` |
| 4 | Run every gate in `AGENTS.md` before handoff |
| 5 | Report files changed, commands run, exact results and unfinished work |

## Data truth table

| Claim | Approved wording |
| --- | --- |
| Current edition | The 2026 Honorees edition is published, unranked and A to Z |
| Future growth edition | The April 2027 verified edition will rank companies in Startup (`< 50 FTE`) and Growth (`>= 50 FTE`) peer tiers by past-year employees paid strictly over `$220,000/yr` in pre-tax cash compensation, published as ranges only (`1-4`, `5-14`, `15-49`, `50-149`, `150-plus`; `track: "cash-comp"`) |
| Fan Favorites | Community ratings use seven weighted criteria, verification and Bayesian smoothing |
| Ascendus | Ascendus is an AI-powered Hero Agent run by Colorado Startups (read-only, powered by AI) |

## Stop conditions

| Stop when | Action |
| --- | --- |
| A task asks for contact data, credentials, private financials or raw rating submissions | Refuse that part and keep it out of git |
| A source is a banned aggregator or profile host | Remove it and ask for a first-party page or press release |
| A validation failure is unclear | Report the exact finding instead of weakening the gate |
