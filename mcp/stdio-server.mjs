#!/usr/bin/env node
// Ascendus is an AI agent run by Colorado Startups.
// Optional offline stdio MCP runner for dist/startups.json. No package dependencies.
// Corridors: photon-mountain (photonmountain.co), space-peak (spacepeak.co), fusion-canyon (fusioncanyon.co), genome-basin (genomebasin.co), aero-plateau (aeroplateau.co), therma-mesa (thermamesa.co), elsewhere.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createHandlers, handleRpcMessage } from "./core.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataPath = process.env.ASCENDUS_DATA || path.resolve(here, "..", "dist", "startups.json");

let dataset = null;
let datasetError = null;

function loadDataset() {
  if (dataset || datasetError) return;
  try {
    dataset = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  } catch {
    datasetError = `Could not read ${dataPath}. Run python3 -I scripts/validate_and_build.py first.`;
  }
}

const handlers = createHandlers(() => {
  loadDataset();
  return datasetError ? { error: datasetError } : dataset;
});

function handleLine(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } })}\n`);
    return;
  }
  const out = handleRpcMessage(message, handlers);
  if (out) process.stdout.write(`${out}\n`);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split(/\r?\n/);
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    handleLine(line);
  }
});
process.stdin.on("end", () => {
  if (!buffer.trim()) return;
  handleLine(buffer);
});
