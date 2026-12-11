# Leaderboard Engine Blueprint (`$99` Store Kit & Open Engine)

**Bundle IDs:** `org.coloradostartups.ascendusapp` (Startups) & `org.coloradostartups.venturusapp` (Investors)
**Private Companion:** `Colorado-Startups/startup-leaderboard-pro` | **Public Engine:** `Colorado-Startups/startup-leaderboard`

```mermaid
flowchart LR
  OSS["1. Colorado-Startups/startup-leaderboard<br/>OSS Schemas + Worker + D1"] --> APP["Leaderboard Engine App<br/>$99 Mac & Windows Store"]
  APP -->|"Quest 1-2"| GH["Buyer GitHub Repo<br/>data/*.yaml + blueprints/leaderboard-engine.yaml"]
  APP -->|"Quest 3-4 · PKCE"| CF["Buyer $0 Cloudflare Worker + D1<br/>Directory + Bayesian Tiers + 24m Decay"]
  APP -->|"Quest 5 · Keyless"| AI["8 Allowed AI Desktop Apps<br/>Streamable HTTP /mcp"]
```

## Five-Quest Onboarding Loop

| Quest | Action | Result | Cost |
| ---: | --- | --- | ---: |
| 1 | Fork `startup-leaderboard` to GitHub | Schema validation and directory bundle ready | `$0` |
| 2 | Curate sourced company or investor records | Public directory compiled with zero private figures in git | `$0` |
| 3 | Deploy Cloudflare Worker + D1 (`npx wrangler deploy --cwd worker`) | Live directory, JSON bundles, and verified rating storage | `$0` Free Tier |
| 4 | Enable 5-tier visibility policy (optional: `npx wrangler secret put REBUILD_WEBHOOK_URL --cwd worker`) | Top 3 tiers public at 5 verified ratings (`m = 10` Bayesian, 24-month decay) + weekly Monday cron refresh | `$0` Free Tier |
| 5 | Copy `/mcp` URL into AI Desktop App | Keyless 5-tool read-only directory queries | `$0` |

## Founder Rating Tier Rubric (`7` Criteria, `1` to `5` Scale)

| Tier | Score Range | Default Visibility (`top-public`) |
| --- | --- | --- |
| `Peak Backer` | `4.30` to `5.00` | Public once `N >= 5` |
| `Basecamp Ally` | `3.60` to `4.29` | Public once `N >= 5` |
| `Trail Partner` | `2.80` to `3.59` | Public once `N >= 5` |
| `Rocky Path` | `2.00` to `2.79` | Gated to verified founders |
| `Greedy Goblin` | `1.00` to `1.99` | Gated to verified founders |
