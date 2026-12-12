#!/usr/bin/env node
/**
 * The repository's text checks, defined once. CI calls this file; anyone may run it before a commit.
 *
 *   node tools/checks.ts              check the tracked and new files of this repository
 *   node tools/checks.ts --self-test  seeded trees that must pass and must fail
 *
 * Checks:
 *   json     every *.json parses
 *   dash     no em dash and no en dash in any text file (house rule: a spaced en dash reads as an em dash)
 *   email    no email address in a text file, except reserved example domains (contact data never enters git)
 *   term     use rate, rating, rater and nominate; use Colorado rather than its postal abbreviation
 *   private  no file at a path this repository never holds, and no JSON key that starts with cs_ or is evidence: raw
 *            financial submissions, rating submissions and account records stay outside this public repository
 * Exit 0: clean. Exit 1: a finding. Exit 2: could not check (infrastructure, not a finding).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DASHES: readonly string[] = ["\u2014", "\u2013"];
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
const EXAMPLE_DOMAINS = /(^|\.)(example\.(com|org|net)|[a-z0-9-]+\.invalid)$/;
const ELECTION_TERMS: readonly string[] = [
  ...["te", "tes", "ting", "ter", "ters"].map((suffix) => "vo" + suffix),
  "ball" + "ot",
  "ball" + "ots",
];
const ELECTION_WORDS = new RegExp(`\\b(${ELECTION_TERMS.join("|")})\\b`, "i");
const COLORADO_POSTAL = new RegExp(`\\b${"C"}${"O"}\\b`);

const PRIVATE_NAMES: ReadonlySet<string> = new Set([
  "accounts.registry.json",
  "llc-restart.json",
  "keys.toml",
  "signins.toml",
  "recommendations.md",
  "no-promote.json",
]);

const PRIVATE_DIRS: ReadonlySet<string> = new Set([
  "local",
  "applications",
  "financial-submissions",
  "rating-submissions",
  "private",
]);

export class CannotCheck extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CannotCheck";
  }
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r?\n$/, "").split(/\r?\n/);
}

function walkFiles(dir: string, root: string, acc: string[]): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((a: fs.Dirent, b: fs.Dirent) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, root, acc);
    } else if (entry.isFile()) {
      acc.push(path.relative(root, full).split(path.sep).join("/"));
    }
  }
}

export function listFiles(root: string): string[] {
  if (fs.existsSync(path.join(root, ".git"))) {
    try {
      const stdout = execFileSync(
        "git",
        ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        { encoding: "utf8" },
      );
      return stdout.split("\0").filter((entry: string) => entry.length > 0);
    } catch {
      throw new CannotCheck("git ls-files failed");
    }
  }
  const found: string[] = [];
  walkFiles(root, root, found);
  return found;
}

export function privateKeys(node: unknown, where: string): string[] {
  const out: string[] = [];
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      out.push(...privateKeys(node[i], `${where}[${i}]`));
    }
    return out;
  }
  if (node !== null && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith("cs_") || k === "evidence") {
        out.push(`${where}.${k}`);
      }
      out.push(...privateKeys(v, `${where}.${k}`));
    }
  }
  return out;
}

export function check(root: string): string[] {
  const out: string[] = [];
  for (const rel of listFiles(root)) {
    const parts = rel.split("/");
    const fileName = parts[parts.length - 1] ?? "";
    const parentDirs = parts.slice(0, -1);
    if (PRIVATE_NAMES.has(fileName) || parentDirs.some((dir) => PRIVATE_DIRS.has(dir))) {
      out.push(`private: ${rel} is a path that stays in the private repository`);
    }
    const fullPath = path.join(root, rel);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    const raw = fs.readFileSync(fullPath);
    if (raw.subarray(0, 8000).includes(0)) {
      continue;
    }
    const text = raw.toString("utf8");
    if (rel.endsWith(".json")) {
      try {
        const doc: unknown = JSON.parse(text);
        for (const keyPath of privateKeys(doc, "$")) {
          out.push(`private: ${rel} has the key ${keyPath}`);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        out.push(`json: ${rel} does not parse (${message})`);
      }
    }

    const lines = splitLines(text);
    for (let index = 0; index < lines.length; index += 1) {
      const lineNumber = index + 1;
      const line = lines[index] ?? "";
      if (DASHES.some((dash) => line.includes(dash))) {
        out.push(`dash: ${rel}:${lineNumber} has an em or en dash; use a comma, semicolon, period or parentheses`);
      }
      if (ELECTION_WORDS.test(line)) {
        out.push(`term: ${rel}:${lineNumber} uses election wording; use rate, rating, rater or nominate`);
      }
      if (COLORADO_POSTAL.test(line)) {
        out.push(`term: ${rel}:${lineNumber} uses the Colorado postal abbreviation; write Colorado`);
      }
      EMAIL.lastIndex = 0;
      let match: RegExpExecArray | null = EMAIL.exec(line);
      while (match !== null) {
        const domain = (match[1] ?? "").toLowerCase();
        if (!EXAMPLE_DOMAINS.test(domain)) {
          out.push(`email: ${rel}:${lineNumber} has an email address; contact data stays out of git`);
        }
        match = EMAIL.exec(line);
      }
    }
  }
  return out;
}

interface SelfTestCase {
  readonly name: string;
  readonly tree: Readonly<Record<string, string | Uint8Array>>;
  readonly want: string | null;
}

export function selfTest(): number {
  const cases: readonly SelfTestCase[] = [
    { name: "a clean tree passes", tree: { "README.md": "Plain text.\n", "a.json": '{"x": 1}\n' }, want: null },
    { name: "an em dash is found", tree: { "README.md": "one \u2014 two\n" }, want: "dash" },
    { name: "an en dash is found", tree: { "README.md": "one \u2013 two\n" }, want: "dash" },
    { name: "an email address is found", tree: { "README.md": `write to someone${"@"}company.co\n` }, want: "email" },
    { name: "an example.com address is allowed", tree: { "README.md": "a@example.com and b@test.invalid\n" }, want: null },
    { name: "election wording is found", tree: { "README.md": `Please ${"vo"}te\n` }, want: "term" },
    { name: "the Colorado postal abbreviation is found", tree: { "README.md": `Denver, ${"C"}${"O"}\n` }, want: "term" },
    { name: "JSON that does not parse is found", tree: { "a.json": "{nope\n" }, want: "json" },
    { name: "a cs_ key is found", tree: { "a.json": '{"rows": [{"id": "x", "cs_status": "open"}]}\n' }, want: "private" },
    { name: "an evidence key is found, nested", tree: { "a.json": '{"rows": [{"t": {"evidence": []}}]}\n' }, want: "private" },
    { name: "a key that only contains cs_ passes", tree: { "a.json": '{"docs_url": "x"}\n' }, want: null },
    { name: "a private file name is found", tree: { "catalog/keys.toml": "x\n" }, want: "private" },
    { name: "a private folder is found", tree: { "applications/aws.md": "draft\n" }, want: "private" },
    { name: "a local/ folder is found", tree: { "local/notes.md": "x\n" }, want: "private" },
    { name: "a binary file is skipped", tree: { "logo.png": Buffer.from("\0\u2014", "utf8") }, want: null },
  ];

  let bad = 0;
  for (const testCase of cases) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "checks-selftest-"));
    let found: string[] = [];
    try {
      for (const [rel, content] of Object.entries(testCase.tree)) {
        const target = path.join(tmpDir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (typeof content === "string") {
          fs.writeFileSync(target, content, "utf8");
        } else {
          fs.writeFileSync(target, content);
        }
      }
      found = check(tmpDir);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    const ok =
      testCase.want === null
        ? found.length === 0
        : found.length > 0 && found.every((finding) => finding.startsWith(`${testCase.want}:`));
    if (!ok) bad += 1;
    const status = ok ? "ok   " : "WRONG";
    const suffix = ok ? "" : ` (found ${JSON.stringify(found)})`;
    console.log(`self-test: ${status} ${testCase.name}${suffix}`);
  }
  console.log(`self-test: ${cases.length - bad} of ${cases.length} cases behave`);
  return bad > 0 ? 1 : 0;
}

export function main(argv: readonly string[]): number {
  try {
    const args = argv.slice(2);
    if (args.length === 1 && args[0] === "--self-test") {
      return selfTest();
    }
    if (args.length > 0) {
      console.log("  node tools/checks.ts              check the tracked and new files of this repository");
      console.log("  node tools/checks.ts --self-test  seeded trees that must pass and must fail");
      return 2;
    }
    const here = path.dirname(fileURLToPath(import.meta.url));
    const root = path.dirname(here);
    const out = check(root);
    for (const line of out) {
      console.log(`checks: ${line}`);
    }
    console.log(out.length === 0 ? "checks: clean" : `checks: ${out.length} finding(s)`);
    return out.length > 0 ? 1 : 0;
  } catch (err) {
    if (err instanceof CannotCheck) {
      console.log(`checks: could not check: ${err.message} (infrastructure, not a finding)`);
      return 2;
    }
    throw err;
  }
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exitCode = main(process.argv);
}
