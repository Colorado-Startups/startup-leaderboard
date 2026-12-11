// mcp/core.mjs: pure, dependency-free Ascendus MCP definitions and tool logic.
// Zero Node builtins or import.meta.url so both Node stdio and Cloudflare Workers
// (workerd) share one implementation cleanly.

export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const SERVER_INFO = {
  name: "ascendus",
  title: "Ascendus by Colorado Startups",
  version: "1.0.0",
};
export const INSTRUCTIONS =
  "Ascendus is an AI agent run by Colorado Startups. It is read-only and answers only from Colorado Startup Leaderboard data.";

export const CORRIDORS = [
  { id: "photon-mountain", domain: "photonmountain.co", coverage: "Boulder, Golden, Arvada, Denver" },
  { id: "space-peak", domain: "spacepeak.co", coverage: "Colorado Springs, Fountain" },
  { id: "fusion-canyon", domain: "fusioncanyon.co", coverage: "Fort Collins, Loveland, Windsor" },
  { id: "genome-basin", domain: "genomebasin.co", coverage: "Fitzsimons / CU Anschutz (Aurora life sciences)" },
  { id: "aero-plateau", domain: "aeroplateau.co", coverage: "DIA / CASP through Aurora to Centennial Airport (Centennial, Englewood, Lone Tree)" },
  { id: "therma-mesa", domain: "thermamesa.co", coverage: "Durango / Southwest Colorado" },
  { id: "elsewhere", domain: "", coverage: "Colorado communities outside the 6 locked regions" },
];
const corridorIds = CORRIDORS.map((corridor) => corridor.id);
const corridorDescription = `Exact corridor slug. ${CORRIDORS.map((corridor) => `${corridor.id}: ${corridor.coverage}${corridor.domain ? ` (${corridor.domain})` : ""}`).join("; ")}.`;

export const TOOLS = [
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
    description: "Read verified growth ranking status for revenue-growth or funding-growth.",
    inputSchema: {
      type: "object",
      properties: {
        track: { type: "string", enum: ["revenue-growth", "funding-growth"], default: "revenue-growth" },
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

function clampLimit(value, fallback = 10) {
  const number = Number.isInteger(value) ? value : fallback;
  return Math.max(1, Math.min(25, number));
}

function compactCompany(company) {
  return {
    id: company.id,
    name: company.name,
    website: company.website,
    hq_city: company.hq_city,
    sector: company.sector,
    ...(company.corridor ? { corridor: company.corridor } : {}),
    edition_groups: company.edition_groups || [],
  };
}

function markdownTable(headers, rows) {
  if (!rows.length) return "No rows.";
  const line = headers.join(" | ");
  const divider = headers.map(() => "---").join(" | ");
  return `| ${line} |\n| ${divider} |\n${rows.map((row) => `| ${row.join(" | ")} |`).join("\n")}`;
}

function result(payload, text) {
  return {
    content: [{ type: "text", text: text || JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function failure(message) {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

export function createHandlers(getData) {
  const withData = (fn) => (args = {}) => {
    const data = typeof getData === "function" ? getData() : getData;
    if (!data || data.error) return failure(data?.error || "Dataset unavailable.");
    return fn(data, args);
  };

  return {
    search_startups: withData((data, args) => {
      const query = String(args.query || "").trim().toLowerCase();
      const sector = String(args.sector || "").trim().toLowerCase();
      const city = String(args.city || "").trim().toLowerCase();
      const corridor = String(args.corridor || "").trim().toLowerCase();
      const group = String(args.group || "").trim().toLowerCase();
      const limit = clampLimit(args.limit, 10);
      const matches = (data.companies || [])
        .filter((company) => {
          const haystack = [company.id, company.name, company.description, company.sector, company.hq_city, company.corridor || ""].join(" ").toLowerCase();
          if (query && !haystack.includes(query)) return false;
          if (sector && company.sector.toLowerCase() !== sector) return false;
          if (city && company.hq_city.toLowerCase() !== city) return false;
          if (corridor && String(company.corridor || "").toLowerCase() !== corridor) return false;
          if (group && !(company.edition_groups || []).some((item) => item.toLowerCase() === group)) return false;
          return true;
        })
        .slice(0, limit)
        .map(compactCompany);
      const rows = matches.map((company) => [company.name, company.hq_city, company.corridor || "not published", company.sector, company.id]);
      return result({ count: matches.length, companies: matches }, markdownTable(["Company", "Headquarters", "Corridor", "Sector", "ID"], rows));
    }),

    top_growth: withData((data, args) => {
      const track = args.track === "funding-growth" ? "funding-growth" : "revenue-growth";
      const limit = clampLimit(args.limit, 10);
      const allRankings = data.growth_rankings && typeof data.growth_rankings === "object" ? data.growth_rankings : {};
      const rankings = Array.isArray(allRankings[track]) ? allRankings[track].slice(0, limit) : [];
      const published = rankings.length > 0;
      const message = published
        ? `Showing ${rankings.length} verified ${track} rows.`
        : "The April verified edition will rank companies by 3-year revenue and funding growth. No verified growth ranking is published yet.";
      const text = published
        ? markdownTable(["Rank", "Company", "Growth"], rankings.map((entry, index) => [String(entry.rank || index + 1), entry.name || entry.company, String(entry.growth_percentage ?? "")]))
        : `${message}\n\n| Track | Status |\n| --- | --- |\n| ${track} | collecting private verification |`;
      return result({ track, status: published ? "published" : "not_yet_published", rankings, message }, text);
    }),

    fan_favorites: withData((data, args) => {
      const limit = clampLimit(args.limit, 10);
      const favorites = data.fan_favorites || { entries: [], status: "collecting", min_ratings: 10 };
      const entries = (favorites.entries || []).slice(0, limit);
      const message = entries.length
        ? markdownTable(["Company", "Score", "Verified ratings"], entries.map((entry) => [entry.name || entry.company, String(entry.score ?? ""), String(entry.verified_ratings ?? "")]))
        : `Fan Favorites is collecting verified ratings. The minimum is ${favorites.min_ratings || 10} verified ratings.`;
      return result({ edition: favorites.edition, status: favorites.status, min_ratings: favorites.min_ratings, entries }, message);
    }),

    startup_profile: withData((data, args) => {
      const id = String(args.id || "").trim();
      if (!id) return failure("startup_profile needs an id.");
      const company = (data.companies || []).find((item) => item.id === id);
      if (!company) return failure(`No company with id ${id} is in the directory.`);
      const rows = [
        ["Name", company.name],
        ["Headquarters", company.hq_city],
        ["Corridor", company.corridor || "not published"],
        ["Sector", company.sector],
        ["Website", company.website],
        ["Edition groups", (company.edition_groups || []).join(", ") || "not listed"],
        ["Founded year", company.founded_year ? String(company.founded_year) : "not published"],
      ];
      if (company.note) rows.push(["Public note", company.note]);
      const text = `${markdownTable(["Field", "Value"], rows)}\n\n${company.description}\n\nSources:\n${(company.sources || []).map((source) => `- ${source}`).join("\n")}`;
      return result({ company }, text);
    }),

    sector_stats: withData((data, args) => {
      const wanted = String(args.sector || "").trim().toLowerCase();
      const counts = new Map();
      for (const company of data.companies || []) {
        if (wanted && company.sector.toLowerCase() !== wanted) continue;
        counts.set(company.sector, (counts.get(company.sector) || 0) + 1);
      }
      const sectors = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([sector, count]) => ({ sector, companies: count }));
      const rows = sectors.map((sector) => [sector.sector, String(sector.companies)]);
      return result({ sectors }, markdownTable(["Sector", "Companies"], rows));
    }),
  };
}

export function negotiateProtocolVersion(requested) {
  return SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0];
}

export function handleRpcMessage(message, handlers, fallbackMessage = "The local Ascendus runner could not complete the read-only request.") {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC message." } });
  }
  const { id, method, params } = message;
  if (method === "notifications/initialized" || method === "notifications/cancelled") return null;
  if (id === undefined) return null;
  if (method === "initialize") {
    const requested = params && typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    return JSON.stringify({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: negotiateProtocolVersion(requested),
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      },
    });
  }
  if (method === "ping") return JSON.stringify({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") return JSON.stringify({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  if (method === "tools/call") {
    const name = message.params?.name;
    const args = params && typeof params.arguments === "object" && params.arguments !== null ? params.arguments : {};
    const handler = typeof name === "string" && Object.hasOwn(handlers, name) ? handlers[name] : null;
    if (!handler) {
      return JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool ${name}.` } });
    }
    try {
      return JSON.stringify({ jsonrpc: "2.0", id, result: handler(args) });
    } catch {
      return JSON.stringify({ jsonrpc: "2.0", id, result: failure(fallbackMessage) });
    }
  }
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
}
