#!/usr/bin/env node
// Ascendus is an AI-powered Hero Agent run by Colorado Startups.
// Optional offline stdio dual-spec MCP runner (2026-07-28 + 2025-06-18) for dist/startups.json. Zero package dependencies.
// Corridors: photon-mountain (photonmountain.co), fluxon-ridge (fluxon-ridge.coloradostartups.org), plasma-prairie (plasma-prairie.coloradostartups.org), neuron-basin (neuron-basin.coloradostartups.org), graviton-upland (graviton-upland.coloradostartups.org), therma-mesa (thermamesa.co), zeolite-plateau (zeolite-plateau.coloradostartups.org), elsewhere.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createHandlers, handleRpcMessage, type StartupsBundle } from "./core.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataPath = process.env["ASCENDUS_DATA"] || path.resolve(here, "..", "dist", "startups.json");

let dataset: StartupsBundle | null = null;
let datasetError: string | null = null;

function loadDataset(): void {
  if (dataset || datasetError) return;
  try {
    dataset = JSON.parse(fs.readFileSync(dataPath, "utf8")) as StartupsBundle;
  } catch {
    datasetError = `Could not read ${dataPath}. Run node scripts/validate_and_build.ts first.`;
  }
}

const handlers = createHandlers(() => {
  loadDataset();
  return datasetError ? { error: datasetError } : (dataset ?? { error: "Dataset unavailable." });
});

function handleLine(line: string): void {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } })}\n`,
    );
    return;
  }
  const out = handleRpcMessage(message, handlers);
  if (out) process.stdout.write(`${out}\n`);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  const lines = buffer.split(/\r?\n/);
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.trim()) continue;
    handleLine(line);
  }
});
process.stdin.on("end", () => {
  if (!buffer.trim()) return;
  handleLine(buffer);
});
