import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = path.join(root, "mcp", "stdio-server.ts");

interface RpcReply {
  readonly jsonrpc: string;
  readonly id: unknown;
  readonly result?: {
    readonly protocolVersion?: string;
    readonly supportedVersions?: readonly string[];
    readonly serverInfo?: { readonly id?: string; readonly name?: string };
    readonly instructions?: string;
    readonly tools?: ReadonlyArray<{
      readonly name: string;
      readonly inputSchema: {
        readonly properties: {
          readonly corridor?: {
            readonly enum?: readonly string[];
            readonly description?: string;
          };
        };
      };
    }>;
    readonly structuredContent?: {
      readonly disclosure?: string;
      readonly count?: number;
      readonly companies?: ReadonlyArray<{ readonly id?: string }>;
      readonly status?: string;
      readonly track?: string;
      readonly message?: string;
      readonly min_ratings?: number;
      readonly entries?: readonly unknown[];
    };
  };
  readonly error?: { readonly code: number; readonly message: string };
}

function roundTrip(messages: readonly Record<string, unknown>[]): Promise<RpcReply[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverPath], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`stdio server exited ${code}: ${stderr}`));
        return;
      }
      try {
        resolve(
          stdout.trim()
            ? (stdout
                .trim()
                .split(/\r?\n/)
                .map((line) => JSON.parse(line)) as RpcReply[])
            : [],
        );
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(`${messages.map((message) => JSON.stringify(message)).join("\n")}\n`);
  });
}

test("server/discover and initialize negotiate dual-spec 2026-07-28 + 2025-06-18", async () => {
  const responses = await roundTrip([
    { jsonrpc: "2.0", id: 0, method: "server/discover", params: {} },
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2026-07-28" } },
    { jsonrpc: "2.0", id: 3, method: "initialize", params: { protocolVersion: "2999-01-01" } },
    { jsonrpc: "2.0", id: 4, method: "initialize", params: {} },
  ]);
  assert.equal(responses.length, 5);
  assert.ok(responses[0]?.result?.supportedVersions?.includes("2026-07-28"));
  assert.ok(responses[0]?.result?.supportedVersions?.includes("2025-06-18"));
  assert.equal(responses[0]?.result?.serverInfo?.id, "io.github.Colorado-Startups/ascendus");
  assert.match(
    responses[0]?.result?.instructions ?? "",
    /Ascendus is a Hero Agent run by Colorado Startups\. It is read-only, powered by AI/,
  );

  assert.equal(responses[1]?.result?.protocolVersion, "2025-06-18");
  assert.equal(responses[2]?.result?.protocolVersion, "2026-07-28");
  assert.equal(responses[3]?.result?.protocolVersion, "2025-06-18");
  assert.equal(responses[4]?.result?.protocolVersion, "2025-06-18");
  assert.equal(responses[1]?.result?.serverInfo?.name, "ascendus");
});

test("tools/list exposes the five read-only tools", async () => {
  const [response] = await roundTrip([
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  ]);
  assert.deepEqual(
    response?.result?.tools?.map((tool) => tool.name),
    ["search_startups", "top_growth", "fan_favorites", "startup_profile", "sector_stats"],
  );
  const search = response?.result?.tools?.find((tool) => tool.name === "search_startups");
  assert.deepEqual(search?.inputSchema.properties.corridor?.enum, [
    "photon-mountain",
    "fluxon-ridge",
    "plasma-prairie",
    "neuron-basin",
    "graviton-upland",
    "therma-mesa",
    "zeolite-plateau",
    "elsewhere",
  ]);
  for (const text of [
    "photonmountain.co",
    "fluxon-ridge.coloradostartups.org",
    "plasma-prairie.coloradostartups.org",
    "neuron-basin.coloradostartups.org",
    "graviton-upland.coloradostartups.org",
    "thermamesa.co",
    "zeolite-plateau.coloradostartups.org",
  ]) {
    assert.ok(search?.inputSchema.properties.corridor?.description?.includes(text), text);
  }
});

test("search_startups returns a bounded company result with AI disclosure", async () => {
  const [response] = await roundTrip([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_startups", arguments: { limit: 1 } } },
  ]);
  assert.equal(
    response?.result?.structuredContent?.disclosure,
    "Ascendus is an AI-powered Hero Agent run by Colorado Startups.",
  );
  assert.equal(response?.result?.structuredContent?.count, 1);
  assert.equal(response?.result?.structuredContent?.companies?.length, 1);
  assert.ok(response?.result?.structuredContent?.companies?.[0]?.id);
});

test("fan_favorites reports collecting status", async () => {
  const [response] = await roundTrip([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fan_favorites", arguments: {} } },
  ]);
  assert.equal(response?.result?.structuredContent?.status, "collecting");
  assert.equal(response?.result?.structuredContent?.min_ratings, 5);
  assert.deepEqual(response?.result?.structuredContent?.entries, []);
});

test("top_growth defaults to cash-comp and preserves legacy track messages", async () => {
  const responses = await roundTrip([
    { jsonrpc: "2.0", id: 0, method: "tools/call", params: { name: "top_growth", arguments: {} } },
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "top_growth", arguments: { track: "cash-comp" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "top_growth", arguments: { track: "revenue-growth" } } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "top_growth", arguments: { track: "funding-growth" } } },
  ]);
  assert.equal(responses[0]?.result?.structuredContent?.track, "cash-comp");
  assert.match(responses[0]?.result?.structuredContent?.message ?? "", /\$220,000\/yr in pre-tax cash compensation/);
  assert.equal(responses[1]?.result?.structuredContent?.track, "cash-comp");
  assert.match(responses[1]?.result?.structuredContent?.message ?? "", /Startup \(< 50 FTE\) and Growth \(>= 50 FTE\)/);
  assert.equal(responses[2]?.result?.structuredContent?.track, "revenue-growth");
  assert.match(responses[2]?.result?.structuredContent?.message ?? "", /Legacy compatibility track superseded by cash-comp/);
  assert.equal(responses[3]?.result?.structuredContent?.track, "funding-growth");
  assert.match(responses[3]?.result?.structuredContent?.message ?? "", /Legacy compatibility track superseded by cash-comp/);
});
