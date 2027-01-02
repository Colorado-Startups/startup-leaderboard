# 🤖 Ascendus MCP

Ascendus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Startup Leaderboard data.

```mermaid
flowchart LR
  S1["MCP 2026-07-28 (server/discover)"] --> CORE["Shared Pure TypeScript mcp/core.ts"]
  S2["MCP 2025-06-18 (initialize)"] --> CORE
  CORE --> HTTP["Cloudflare Worker /mcp + /mcp/ascendus"]
  CORE --> STDIO["Offline Stdio Server (mcp/stdio-server.ts)"]
  CORE --> REG["MCP Registry (io.github.Colorado-Startups/ascendus)"]
  classDef mcp fill:#F5F3FF,stroke:#7C3AED,color:#4C1D95
  classDef edge fill:#EFF6FF,stroke:#2563EB,color:#1E3A8A
  class S1,S2,CORE mcp
  class HTTP,STDIO,REG edge
```

## 🔌 Protocol Support

| Spec revision | Handshake method | Transport |
| --- | --- | --- |
| `2026-07-28` | `server/discover` | Streamable HTTP (`POST /mcp`, `POST /mcp/ascendus`) and Stdio |
| `2025-06-18` (plus `2025-11-25`, `2025-03-26`, `2024-11-05`) | `initialize` | Streamable HTTP (`POST /mcp`, `POST /mcp/ascendus`) and Stdio |

## 🛠️ Five Read-Only Tools

| Tool | Purpose |
| --- | --- |
| `search_startups` | Filter verified directory companies by words, sector, city, corridor slug, or edition group |
| `top_growth` | Query honest status and verified standings for the primary April 2027 `$220,000/yr` pre-tax cash-comp headcount track (`cash-comp`, default) plus legacy `revenue-growth` and `funding-growth` tracks |
| `fan_favorites` | Query D1-backed 7-criteria Bayesian and 24-month decayed Fan Favorites standings |
| `startup_profile` | Fetch first-party profile, corridor, founded year, and sources for one company ID |
| `sector_stats` | Count verified Colorado companies by sector |

## 🗺️ Seven Locked Regions + Elsewhere

| Slug | Domain | Coverage |
| --- | --- | --- |
| `photon-mountain` | `photonmountain.co` | North and West Denver, Boulder, Golden, Arvada, and surrounding suburbs |
| `fluxon-ridge` | `fluxon-ridge.coloradostartups.org` | Colorado Springs, Fountain |
| `plasma-prairie` | `plasma-prairie.coloradostartups.org` | Fort Collins, Loveland, Windsor |
| `neuron-basin` | `neuron-basin.coloradostartups.org` | South and Central Denver, Fitzsimons / CU Anschutz (Aurora), Englewood, Lakewood, Littleton, and surrounding suburbs |
| `graviton-upland` | `graviton-upland.coloradostartups.org` | DIA / CASP through Aurora to Centennial Airport (Centennial, Lone Tree, and surrounding suburbs) |
| `therma-mesa` | `thermamesa.co` | Durango / Southwest Colorado |
| `zeolite-plateau` | `zeolite-plateau.coloradostartups.org` | Grand Junction / Fruita / Palisade |
| `elsewhere` | none | Colorado communities outside the 7 locked regions |

## 🏷️ Registry Identity

| Field | Value |
| --- | --- |
| Registry name | `io.github.Colorado-Startups/ascendus` |
| Remote Streamable HTTP URL | `https://coloradostartups.org/mcp/leaderbeard` |
| Auth model | OAuth 2.1 read-only, free Colorado Startups account (`/.well-known/oauth-protected-resource`) |
| Local stdio test | `node --test mcp/test-stdio.ts` |
