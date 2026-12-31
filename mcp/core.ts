// mcp/core.ts: pure, dependency-free Ascendus MCP definitions and tool logic.
// Zero Node builtins or import.meta.url so both Node stdio and Cloudflare Workers
// (workerd) share one implementation cleanly.

export const SERVER_ID = "io.github.Colorado-Startups/ascendus" as const;
export const DISCLOSURE = "Ascendus is an AI-powered Hero Agent run by Colorado Startups." as const;

export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2026-07-28",
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

export const SERVER_INFO = {
  id: SERVER_ID,
  name: "ascendus",
  title: "Ascendus by Colorado Startups",
  version: "1.0.1",
  description: DISCLOSURE,
} as const;

export const INSTRUCTIONS =
  "Ascendus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Startup Leaderboard data." as const;

export interface CorridorInfo {
  readonly id: string;
  readonly domain: string;
  readonly coverage: string;
}

export const CORRIDORS: readonly CorridorInfo[] = [
  {
    id: "photon-mountain",
    domain: "photonmountain.co",
    coverage: "North and West Denver, Boulder, Golden, Arvada, and surrounding suburbs",
  },
  { id: "fluxon-ridge", domain: "fluxon-ridge.coloradostartups.org", coverage: "Colorado Springs, Fountain" },
  { id: "plasma-prairie", domain: "plasma-prairie.coloradostartups.org", coverage: "Fort Collins, Loveland, Windsor" },
  {
    id: "neuron-basin",
    domain: "neuron-basin.coloradostartups.org",
    coverage: "South and Central Denver, Fitzsimons / CU Anschutz (Aurora), Englewood, Lakewood, Littleton, and surrounding suburbs",
  },
  {
    id: "graviton-upland",
    domain: "graviton-upland.coloradostartups.org",
    coverage: "DIA / CASP through Aurora to Centennial Airport (Centennial, Lone Tree, and surrounding suburbs)",
  },
  { id: "therma-mesa", domain: "thermamesa.co", coverage: "Durango / Southwest Colorado" },
  { id: "zeolite-plateau", domain: "zeolite-plateau.coloradostartups.org", coverage: "Grand Junction / Fruita / Palisade" },
  { id: "elsewhere", domain: "", coverage: "Colorado communities outside the 7 locked regions" },
];

const corridorIds = CORRIDORS.map((corridor) => corridor.id);
const corridorDescription = `Exact corridor slug. ${CORRIDORS.map((corridor) => `${corridor.id}: ${corridor.coverage}${corridor.domain ? ` (${corridor.domain})` : ""}`).join("; ")}.`;

export interface CompanyEntry {
  readonly id: string;
  readonly name: string;
  readonly website: string;
  readonly hq_city: string;
  readonly sector: string;
  readonly description?: string;
  readonly corridor?: string;
  readonly founded_year?: number;
  readonly edition_groups?: readonly string[];
  readonly sources?: readonly string[];
  readonly note?: string;
}

export interface GrowthRankingEntry {
  readonly rank?: number;
  readonly id?: string;
  readonly name?: string;
  readonly company?: string;
  readonly display_range?: string;
  readonly growth_percentage?: number | string | null;
  readonly growth_percentile?: number | null;
}

export interface FanFavoriteEntry {
  readonly id?: string;
  readonly name?: string;
  readonly company?: string;
  readonly score?: number;
  readonly decayed_mean?: number;
  readonly verified_ratings?: number;
  readonly tier?: string;
  readonly criteria_averages?: Readonly<Record<string, number>>;
}

export interface FanFavoritesBundle {
  readonly edition?: string;
  readonly status?: string;
  readonly min_ratings?: number;
  readonly visibility_mode?: string;
  readonly entries?: readonly FanFavoriteEntry[];
}

export interface StartupsBundle {
  readonly error?: string;
  readonly companies?: readonly CompanyEntry[];
  readonly growth_rankings?: Readonly<Record<string, readonly GrowthRankingEntry[]>>;
  readonly fan_favorites?: FanFavoritesBundle;
}

export interface ToolDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Readonly<Record<string, unknown>>;
    readonly required?: readonly string[];
    readonly additionalProperties: false;
  };
}

export type ToolHandler = (args?: Record<string, unknown>) => Record<string, unknown>;
export type ToolHandlers = Readonly<Record<string, ToolHandler>>;

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: "search_startups",
    title: "Search startups",
    description: "Search Colorado Startup Leaderboard companies by words, sector, city, corridor or edition group.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to match in name, id, description, sector, headquarters city or corridor." },
        sector: { type: "string", description: "Exact sector name." },
        city: { type: "string", description: "Exact headquarters city string." },
        corridor: { type: "string", enum: corridorIds, description: corridorDescription },
        group: { type: "string", description: "Exact edition group such as Overall, Startup or Community Picks." },
        limit: { type: "integer", minimum: 1, maximum: 25, default: 10 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "top_growth",
    title: "Top growth status",
    description:
      "Read verified April 2027 ranking status for cash-comp (primary $220,000/yr pre-tax cash-comp headcount track) or legacy revenue-growth / funding-growth tracks.",
    inputSchema: {
      type: "object",
      properties: {
        track: {
          type: "string",
          enum: ["cash-comp", "revenue-growth", "funding-growth"],
          default: "cash-comp",
        },
        limit: { type: "integer", minimum: 1, maximum: 25, default: 10 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "fan_favorites",
    title: "Fan Favorites",
    description: "Read Fan Favorites standings when published, or collection status while ratings are open.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 25, default: 10 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "startup_profile",
    title: "Startup profile",
    description: "Read one company profile by exact leaderboard id.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Exact company id, such as crusoe." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "sector_stats",
    title: "Sector statistics",
    description: "Count Leaderboard companies by sector, optionally narrowed to one exact sector.",
    inputSchema: {
      type: "object",
      properties: {
        sector: { type: "string", description: "Exact sector name." },
      },
      additionalProperties: false,
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clampLimit(value: unknown, fallback = 10): number {
  const num = typeof value === "number" && Number.isInteger(value) ? value : fallback;
  return Math.max(1, Math.min(25, num));
}

function compactCompany(company: CompanyEntry) {
  return {
    id: company.id,
    name: company.name,
    website: company.website,
    hq_city: company.hq_city,
    sector: company.sector,
    ...(company.corridor ? { corridor: company.corridor } : {}),
    edition_groups: company.edition_groups ?? [],
  };
}

function markdownTable(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  if (!rows.length) return "No rows.";
  const line = headers.join(" | ");
  const divider = headers.map(() => "---").join(" | ");
  return `| ${line} |\n| ${divider} |\n${rows.map((row) => `| ${row.join(" | ")} |`).join("\n")}`;
}

function result(payload: Record<string, unknown>, text?: string): Record<string, unknown> {
  return {
    content: [{ type: "text", text: text || JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function failure(message: string): Record<string, unknown> {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

export function createHandlers(getData: StartupsBundle | (() => StartupsBundle)): ToolHandlers {
  const withData =
    (fn: (data: StartupsBundle, args: Record<string, unknown>) => Record<string, unknown>): ToolHandler =>
    (args = {}) => {
      const data = typeof getData === "function" ? getData() : getData;
      if (!data || data.error) return failure(data?.error || "Dataset unavailable.");
      return fn(data, args);
    };

  return {
    search_startups: withData((data, args) => {
      const query = String(args["query"] ?? "").trim().toLowerCase();
      const sector = String(args["sector"] ?? "").trim().toLowerCase();
      const city = String(args["city"] ?? "").trim().toLowerCase();
      const corridor = String(args["corridor"] ?? "").trim().toLowerCase();
      const group = String(args["group"] ?? "").trim().toLowerCase();
      const limit = clampLimit(args["limit"], 10);
      const matches = (data.companies ?? [])
        .filter((company) => {
          const haystack = [
            company.id,
            company.name,
            company.description ?? "",
            company.sector,
            company.hq_city,
            company.corridor ?? "",
          ]
            .join(" ")
            .toLowerCase();
          if (query && !haystack.includes(query)) return false;
          if (sector && company.sector.toLowerCase() !== sector) return false;
          if (city && company.hq_city.toLowerCase() !== city) return false;
          if (corridor && String(company.corridor ?? "").toLowerCase() !== corridor) return false;
          if (group && !(company.edition_groups ?? []).some((item) => item.toLowerCase() === group)) return false;
          return true;
        })
        .slice(0, limit)
        .map(compactCompany);
      const rows = matches.map((company) => [
        company.name,
        company.hq_city,
        company.corridor || "not published",
        company.sector,
        company.id,
      ]);
      return result(
        { disclosure: DISCLOSURE, count: matches.length, companies: matches },
        markdownTable(["Company", "Headquarters", "Corridor", "Sector", "ID"], rows),
      );
    }),

    top_growth: withData((data, args) => {
      const requestedTrack = args["track"];
      const track =
        requestedTrack === "revenue-growth" || requestedTrack === "funding-growth"
          ? requestedTrack
          : "cash-comp";
      const limit = clampLimit(args["limit"], 10);
      const allRankings =
        data.growth_rankings && typeof data.growth_rankings === "object" ? data.growth_rankings : {};
      const trackRows = allRankings[track];
      const rankings = Array.isArray(trackRows) ? trackRows.slice(0, limit) : [];
      const published = rankings.length > 0;
      const message = published
        ? `Showing ${rankings.length} verified ${track} rows.`
        : track === "funding-growth"
          ? "Legacy compatibility track superseded by cash-comp for the April 2027 verified edition. No verified funding-growth ranking is published yet."
          : track === "revenue-growth"
            ? "Legacy compatibility track superseded by cash-comp for the April 2027 verified edition. No verified revenue-growth ranking is published yet."
            : "The April 2027 verified edition will rank companies in Startup (< 50 FTE) and Growth (>= 50 FTE) peer tiers by past-year employees paid strictly over $220,000/yr in pre-tax cash compensation (high_comp_range in 1-4, 5-14, 15-49, 50-149, 150-plus). No verified ranking is published yet.";
      const text = published
        ? markdownTable(
            ["Rank", "Company", "Range", "Growth %"],
            rankings.map((entry, index) => [
              String(entry.rank ?? index + 1),
              entry.name ?? entry.company ?? "",
              entry.display_range ?? "not published",
              entry.growth_percentage !== null && entry.growth_percentage !== undefined
                ? String(entry.growth_percentage)
                : "not published",
            ]),
          )
        : `${message}\n\n| Track | Status |\n| --- | --- |\n| ${track} | collecting private verification |`;
      return result(
        {
          disclosure: DISCLOSURE,
          track,
          status: published ? "published" : "not_yet_published",
          rankings,
          message,
        },
        text,
      );
    }),

    fan_favorites: withData((data, args) => {
      const limit = clampLimit(args["limit"], 10);
      const favorites = data.fan_favorites ?? { entries: [], status: "collecting", min_ratings: 5 };
      const entries = (favorites.entries ?? []).slice(0, limit);
      const status = entries.length > 0 ? "published" : (favorites.status ?? "collecting");
      const minRatings = favorites.min_ratings ?? 5;
      const message = entries.length
        ? markdownTable(
            ["Company", "Bayesian Score", "Verified ratings", "Tier"],
            entries.map((entry) => [
              entry.name ?? entry.company ?? "",
              String(entry.score ?? ""),
              String(entry.verified_ratings ?? ""),
              entry.tier ?? "",
            ]),
          )
        : `Fan Favorites is collecting verified ratings. The minimum is ${minRatings} verified ratings.`;
      return result(
        {
          disclosure: DISCLOSURE,
          edition: favorites.edition,
          status,
          min_ratings: minRatings,
          entries,
        },
        message,
      );
    }),

    startup_profile: withData((data, args) => {
      const id = String(args["id"] ?? "").trim();
      if (!id) return failure("startup_profile needs an id.");
      const company = (data.companies ?? []).find((item) => item.id === id);
      if (!company) return failure(`No company with id ${id} is in the directory.`);
      const rows: [string, string][] = [
        ["Name", company.name],
        ["Headquarters", company.hq_city],
        ["Corridor", company.corridor || "not published"],
        ["Sector", company.sector],
        ["Website", company.website],
        ["Edition groups", (company.edition_groups ?? []).join(", ") || "not listed"],
        ["Founded year", company.founded_year ? String(company.founded_year) : "not published"],
      ];
      if (company.note) rows.push(["Public note", company.note]);
      const text = `${markdownTable(["Field", "Value"], rows)}\n\n${company.description ?? ""}\n\nSources:\n${(company.sources ?? []).map((source) => `- ${source}`).join("\n")}`;
      return result({ disclosure: DISCLOSURE, company }, text);
    }),

    sector_stats: withData((data, args) => {
      const wanted = String(args["sector"] ?? "").trim().toLowerCase();
      const counts = new Map<string, number>();
      for (const company of data.companies ?? []) {
        if (wanted && company.sector.toLowerCase() !== wanted) continue;
        counts.set(company.sector, (counts.get(company.sector) ?? 0) + 1);
      }
      const sectors = [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([sector, count]) => ({ sector, companies: count }));
      const rows = sectors.map((sector) => [sector.sector, String(sector.companies)]);
      return result({ disclosure: DISCLOSURE, sectors }, markdownTable(["Sector", "Companies"], rows));
    }),
  };
}

export function negotiateProtocolVersion(requested: unknown): string {
  return typeof requested === "string" &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : "2025-06-18";
}

function handleSingleMessage(
  message: unknown,
  handlers: ToolHandlers,
  fallbackMessage: string,
): Record<string, unknown> | null {
  if (!isRecord(message) || typeof message["method"] !== "string") {
    const id = isRecord(message) && message["id"] !== undefined ? message["id"] : null;
    return { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid JSON-RPC message." } };
  }

  const id = message["id"];
  const method = message["method"];
  const params = isRecord(message["params"]) ? message["params"] : {};

  if (method === "notifications/initialized" || method === "notifications/cancelled") return null;
  if (id === undefined) return null;

  if (method === "server/discover") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
        capabilities: { tools: { listChanged: false } },
        instructions: INSTRUCTIONS,
        serverInfo: SERVER_INFO,
        _meta: {
          "io.modelcontextprotocol/serverInfo": {
            name: SERVER_INFO.name,
            title: SERVER_INFO.title,
            version: SERVER_INFO.version,
            description: INSTRUCTIONS,
          },
        },
      },
    };
  }

  if (method === "initialize") {
    const requested = typeof params["protocolVersion"] === "string" ? params["protocolVersion"] : "";
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: negotiateProtocolVersion(requested),
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      },
    };
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  }

  if (method === "tools/call") {
    const name = params["name"];
    const args = isRecord(params["arguments"]) ? params["arguments"] : {};
    const handler = typeof name === "string" && Object.hasOwn(handlers, name) ? handlers[name] : undefined;
    if (!handler) {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool ${String(name)}.` } };
    }
    try {
      return { jsonrpc: "2.0", id, result: handler(args) };
    } catch {
      return { jsonrpc: "2.0", id, result: failure(fallbackMessage) };
    }
  }

  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

export function handleRpcPayload(
  payload: unknown,
  handlers: ToolHandlers,
  fallbackMessage = "The local Ascendus runner could not complete the read-only request.",
): Record<string, unknown> | Record<string, unknown>[] | null {
  if (!Array.isArray(payload)) {
    return handleSingleMessage(payload, handlers, fallbackMessage);
  }
  if (payload.length === 0) {
    return handleSingleMessage(null, handlers, fallbackMessage);
  }
  const replies = payload
    .map((item) => handleSingleMessage(item, handlers, fallbackMessage))
    .filter((item): item is Record<string, unknown> => item !== null);
  return replies.length > 0 ? replies : null;
}

export function handleRpcMessage(
  message: unknown,
  handlers: ToolHandlers,
  fallbackMessage = "The local Ascendus runner could not complete the read-only request.",
): string | null {
  const reply = handleRpcPayload(message, handlers, fallbackMessage);
  return reply === null ? null : JSON.stringify(reply);
}
