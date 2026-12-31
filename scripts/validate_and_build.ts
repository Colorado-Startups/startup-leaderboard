#!/usr/bin/env node
/**
 * Validate the Leaderboard data and build the public JSON bundles.
 *
 *   node scripts/validate_and_build.ts              validate and write dist/startups.json and dist/stats.json
 *   node scripts/validate_and_build.ts --check      validate and require the dist files to be current
 *   node scripts/validate_and_build.ts --self-test  run fixture and scoring self-tests
 *
 * The script uses only built-in Node modules. The YAML subset it reads is the repository's data contract:
 * flat company maps, a string list under sources, flat notes, and edition entries as small maps.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export type YamlScalar = string | number | boolean;

export interface CompanyRecord {
  id?: string;
  name?: string;
  website?: string;
  hq_city?: string;
  sector?: string;
  description?: string;
  sources?: unknown;
  founded_year?: unknown;
  corridor?: unknown;
  edition_groups?: string[];
  website_host?: string;
  note?: string;
  address?: unknown;
  lat?: unknown;
  lon?: unknown;
  geo_source?: unknown;
  [key: string]: unknown;
}

export interface EditionEntry {
  company?: unknown;
  group?: unknown;
  rank?: unknown;
  tier?: unknown;
  high_comp_range?: unknown;
  growth_pct?: unknown;
  revenue_range?: unknown;
  funding_growth_pct?: unknown;
  funding_range?: unknown;
  track?: unknown;
  [key: string]: unknown;
}

export interface EditionRecord {
  id?: unknown;
  title?: unknown;
  kind?: unknown;
  published?: unknown;
  summary?: unknown;
  method?: unknown;
  entries?: EditionEntry[];
  [key: string]: unknown;
}

export interface CriterionDef {
  id: string;
  label: string;
  weight: number;
}

export interface RatingTierDef {
  id: string;
  label: string;
  mascot?: string;
  min: number;
  max: number;
  public_default: boolean;
}

export interface RubricTrack {
  id: string;
  name?: string;
  kind?: string;
  criteria?: CriterionDef[];
  rating?: {
    scale_min?: number;
    scale_max?: number;
    verification?: string[];
    minimum_verified_ratings?: number;
    recency_decay_half_life_months?: number;
    visibility_default?: string;
    bayesian_smoothing?: {
      formula?: string;
      v?: string;
      R?: string;
      C?: number;
      m?: number;
    };
    tiers?: RatingTierDef[];
  };
  [key: string]: unknown;
}

export interface RubricDoc {
  schema_version?: number;
  name?: string;
  publisher?: string;
  tracks?: RubricTrack[];
  [key: string]: unknown;
}

export interface SeedDoc {
  edition?: unknown;
  status?: unknown;
  min_ratings?: unknown;
  criteria?: unknown;
  entries?: unknown;
  [key: string]: unknown;
}

export interface DataBundle {
  companies: Record<string, CompanyRecord>;
  editions: Record<string, EditionRecord>;
  notes: Record<string, YamlScalar>;
  rubric: RubricDoc;
  fan_seed: SeedDoc;
}

export interface LeaderboardPayload {
  schema_version: number;
  dataset: string;
  publisher: string;
  latest_edition: string;
  latest_edition_status: string;
  april_verified_edition: string;
  companies: CompanyRecord[];
  editions: EditionRecord[];
  notes: Record<string, YamlScalar>;
  tracks: RubricTrack[];
  fan_favorites: SeedDoc;
}

export interface LeaderboardStats {
  schema_version: number;
  dataset: string;
  companies: number;
  companies_with_founded_year: number;
  editions: number;
  edition_entries: number;
  distinct_edition_companies: number;
  sources: number;
  sectors: Record<string, number>;
  headquarters: Record<string, number>;
  fan_favorite_entries: number;
  fan_favorite_status: unknown;
  minimum_verified_ratings: unknown;
}

export const REQUIRED_COMPANY_KEYS: ReadonlySet<string> = new Set([
  "id",
  "name",
  "website",
  "hq_city",
  "sector",
  "description",
  "sources",
]);

export const OPTIONAL_COMPANY_KEYS: ReadonlySet<string> = new Set([
  "founded_year",
  "corridor",
  "address",
  "lat",
  "lon",
  "geo_source",
  "entity_kind",
]);

export const ENTITY_KINDS: readonly string[] = ["organization", "individual"];
export const DEFAULT_CLAIM_URL = "https://coloradostartups.org/account/#claims";

export const CORRIDOR_SLUGS: readonly string[] = [
  "photon-mountain",
  "fluxon-ridge",
  "plasma-prairie",
  "neuron-basin",
  "graviton-upland",
  "therma-mesa",
  "zeolite-plateau",
  "elsewhere",
];

export const BANNED_SOURCE_HOSTS: ReadonlySet<string> = new Set([
  "crunchbase.com",
  "pitchbook.com",
  "cbinsights.com",
  "tracxn.com",
  "zoominfo.com",
  "owler.com",
  "apollo.io",
  "rocketreach.co",
  "linkedin.com",
  "wikipedia.org",
]);

export const PRESS_RELEASE_HOSTS: ReadonlySet<string> = new Set([
  "accesswire.com",
  "businesswire.com",
  "einpresswire.com",
  "globenewswire.com",
  "newswire.com",
  "prnewswire.com",
  "prweb.com",
]);

export const CURATED_PRESS_RELEASE_URLS: ReadonlySet<string> = new Set([
  "https://www.mhi.com/news/241015.html",
]);

export const APPROVED_PUBLIC_GEO_HOSTS: ReadonlySet<string> = new Set([
  "sec.gov",
  "adviserinfo.sec.gov",
  "sbir.gov",
  "sba.gov",
  "oedit.colorado.gov",
  "aurorachamber.org",
  "myenglewoodchamber.org",
  "denverchamber.org",
  "boulderchamber.com",
]);

const FORBIDDEN_TERMS: readonly string[] = [
  "vo" + "te",
  "vo" + "tes",
  "vo" + "ting",
  "vo" + "ter",
  "vo" + "ters",
  "ball" + "ot",
  "ball" + "ots",
];

export const FORBIDDEN_WORDS = new RegExp(`\\b(${FORBIDDEN_TERMS.join("|")})\\b`, "i");
export const COLORADO_ABBREVIATION = new RegExp(`\\b${"C"}${"O"}\\b`);
const DASHES: readonly string[] = ["\u2014", "\u2013"];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KEY_VALUE = /^([A-Za-z0-9_-]+):\s*(.*)$/;

export const DENVER_COMFORTABLE_LIVING_USD = 108_992;
export const CASH_COMP_THRESHOLD_USD = 220_000;
export const MIN_HIGH_COMP_EMPLOYEES = 1;
export const GROWTH_TIER_MIN_FTE = 50;

export const HIGH_COMP_RANGES: readonly string[] = [
  "1-4",
  "5-14",
  "15-49",
  "50-149",
  "150-plus",
];

export const REVENUE_RANGES: readonly string[] = [
  "under-1m",
  "1m-5m",
  "5m-20m",
  "20m-100m",
  "over-100m",
];

export const EDITION_TIERS: readonly string[] = ["startup", "growth"];

export const EDITION_TRACKS: readonly string[] = [
  "cash-comp",
  "revenue",
  "funding",
  "fan-favorite",
];

export const VERIFIED_ENTRY_KEYS: ReadonlySet<string> = new Set([
  "tier",
  "high_comp_range",
  "growth_pct",
  "revenue_range",
  "funding_growth_pct",
  "funding_range",
  "track",
]);

function isIsoDate(raw: unknown): boolean {
  if (typeof raw !== "string" || !DATE_PATTERN.test(raw)) return false;
  const [y, m, d] = raw.split("-").map(Number);
  if (y === undefined || m === undefined || d === undefined) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export const EXPECTED_CRITERIA: readonly string[] = [
  "product_innovation",
  "customer_traction",
  "founder_grit",
  "colorado_impact",
  "team_culture",
  "market_ambition",
  "momentum",
];

export const EXPECTED_WEIGHTS: readonly number[] = [0.2, 0.2, 0.15, 0.15, 0.1, 0.1, 0.1];
export const EXPECTED_TIER_IDS: readonly string[] = [
  "peak-backer",
  "basecamp-ally",
  "trail-partner",
  "rocky-path",
  "greedy-goblin",
];
export const RANKING_KEYS: ReadonlySet<string> = new Set(["rank", "position", "place", "order", "score"]);

export const UNIFIED_MIN_PUBLIC_RATINGS = 5;
export const UNIFIED_BAYESIAN_M = 10;
export const UNIFIED_PRIOR_C = 3.0;
export const UNIFIED_DECAY_HALF_LIFE_MONTHS = 24;
export const UNIFIED_VISIBILITY_DEFAULT = "top-public";

function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r?\n$/, "").split(/\r?\n/);
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function yamlScalar(raw: string): YamlScalar {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === "string" || typeof parsed === "number" || typeof parsed === "boolean") {
        return parsed;
      }
      return value.slice(1, -1);
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replaceAll("''", "'");
  }
  if (/^-?\d+(?:\.\d+)?$/.test(value)) {
    return value.includes(".") ? Number.parseFloat(value) : Number.parseInt(value, 10);
  }
  if (value.toLowerCase() === "true") return true;
  if (value.toLowerCase() === "false") return false;
  return value;
}

export function parseCompanyYaml(text: string, filePath: string): [CompanyRecord, string[]] {
  const data: CompanyRecord = {};
  const errors: string[] = [];
  let currentList: string | null = null;
  const seen = new Set<string>();
  const lines = splitLines(text);

  for (let index = 0; index < lines.length; index += 1) {
    const number = index + 1;
    const line = lines[index] ?? "";
    if (!line.trim() || line.trimStart().startsWith("#")) {
      continue;
    }
    if (line.includes("\t")) {
      errors.push(`${filePath}:${number}: tabs are not valid indentation`);
      continue;
    }
    if (line.startsWith("  - ")) {
      if (currentList !== "sources") {
        errors.push(`${filePath}:${number}: a list item is outside sources`);
        continue;
      }
      if (!Array.isArray(data.sources)) {
        data.sources = [];
      }
      (data.sources as YamlScalar[]).push(yamlScalar(line.slice(4)));
      continue;
    }
    if (line.startsWith(" ")) {
      errors.push(`${filePath}:${number}: unexpected indentation`);
      continue;
    }
    const match = KEY_VALUE.exec(line);
    if (!match) {
      errors.push(`${filePath}:${number}: expected key: value`);
      continue;
    }
    const key = match[1] ?? "";
    const raw = match[2] ?? "";
    if (seen.has(key)) {
      errors.push(`${filePath}:${number}: duplicate key ${key}`);
    }
    seen.add(key);
    currentList = null;
    if (raw === "") {
      if (key === "sources") {
        data[key] = [];
        currentList = key;
      } else {
        data[key] = "";
      }
    } else {
      data[key] = yamlScalar(raw);
    }
  }
  return [data, errors];
}

export function parseEditionYaml(text: string, filePath: string): [EditionRecord, string[]] {
  const data: EditionRecord = { entries: [] };
  const errors: string[] = [];
  let inEntries = false;
  let current: EditionEntry | null = null;
  const seen = new Set<string>();
  const lines = splitLines(text);

  for (let index = 0; index < lines.length; index += 1) {
    const number = index + 1;
    const line = lines[index] ?? "";
    if (!line.trim() || line.trimStart().startsWith("#")) {
      continue;
    }
    if (line.includes("\t")) {
      errors.push(`${filePath}:${number}: tabs are not valid indentation`);
      continue;
    }
    if (line.startsWith("  - ")) {
      if (!inEntries) {
        errors.push(`${filePath}:${number}: a list item is outside entries`);
        continue;
      }
      current = {};
      data.entries?.push(current);
      const rest = line.slice(4).trim();
      if (rest) {
        const match = KEY_VALUE.exec(rest);
        if (!match) {
          errors.push(`${filePath}:${number}: expected an inline entry key`);
        } else {
          const key = match[1] ?? "";
          const raw = match[2] ?? "";
          current[key] = yamlScalar(raw);
        }
      }
      continue;
    }
    if (line.startsWith("    ")) {
      if (!inEntries || current === null) {
        errors.push(`${filePath}:${number}: entry detail without an entry`);
        continue;
      }
      const match = KEY_VALUE.exec(line.trim());
      if (!match) {
        errors.push(`${filePath}:${number}: expected key: value in entry`);
        continue;
      }
      const key = match[1] ?? "";
      const raw = match[2] ?? "";
      if (Object.hasOwn(current, key)) {
        errors.push(`${filePath}:${number}: duplicate entry key ${key}`);
      }
      current[key] = yamlScalar(raw);
      continue;
    }
    if (line.startsWith(" ")) {
      errors.push(`${filePath}:${number}: unexpected indentation`);
      continue;
    }
    const match = KEY_VALUE.exec(line);
    if (!match) {
      errors.push(`${filePath}:${number}: expected key: value`);
      continue;
    }
    const key = match[1] ?? "";
    const raw = match[2] ?? "";
    if (seen.has(key)) {
      errors.push(`${filePath}:${number}: duplicate key ${key}`);
    }
    seen.add(key);
    inEntries = key === "entries";
    if (key !== "entries") {
      data[key] = yamlScalar(raw);
    }
  }
  return [data, errors];
}

export function parseNotesYaml(text: string, filePath: string): [Record<string, YamlScalar>, string[]] {
  const notes: Record<string, YamlScalar> = {};
  const errors: string[] = [];
  const lines = splitLines(text);

  for (let index = 0; index < lines.length; index += 1) {
    const number = index + 1;
    const line = lines[index] ?? "";
    if (!line.trim() || line.trimStart().startsWith("#")) {
      continue;
    }
    if (line.startsWith(" ")) {
      errors.push(`${filePath}:${number}: notes must stay flat`);
      continue;
    }
    const match = KEY_VALUE.exec(line);
    if (!match) {
      errors.push(`${filePath}:${number}: expected key: value`);
      continue;
    }
    const key = match[1] ?? "";
    const raw = match[2] ?? "";
    if (Object.hasOwn(notes, key)) {
      errors.push(`${filePath}:${number}: duplicate note key ${key}`);
    }
    notes[key] = yamlScalar(raw);
  }
  return [notes, errors];
}

function tryParseUrl(rawUrl: string): URL | null {
  if (!/^https?:\/\//i.test(rawUrl)) return null;
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function hasInvalidPortSyntax(rawUrl: string): boolean {
  const match = /^https:\/\/([^/?#]+)/i.exec(rawUrl);
  if (!match) return false;
  const authority = match[1] ?? "";
  const colonIdx = authority.lastIndexOf(":");
  if (colonIdx === -1) return false;
  const portText = authority.slice(colonIdx + 1);
  if (!/^\d+$/.test(portText)) return true;
  const port = Number.parseInt(portText, 10);
  return port < 0 || port > 65535;
}

export function normalizedHost(rawUrl: string): string {
  const parsed = tryParseUrl(rawUrl);
  if (!parsed) return "";
  let host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (host.startsWith("www.")) {
    host = host.slice(4);
  }
  return host;
}

function hostIsOrIsUnder(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function textFindings(text: string, filePath: string): string[] {
  const findings: string[] = [];
  const lines = splitLines(text);
  for (let index = 0; index < lines.length; index += 1) {
    const number = index + 1;
    const line = lines[index] ?? "";
    if (DASHES.some((dash) => line.includes(dash))) {
      findings.push(`${filePath}:${number}: em and en dashes are not allowed`);
    }
    if (FORBIDDEN_WORDS.test(line)) {
      findings.push(`${filePath}:${number}: use rate, rating, rater or nominate`);
    }
    if (COLORADO_ABBREVIATION.test(line)) {
      findings.push(`${filePath}:${number}: write Colorado, not the postal abbreviation`);
    }
  }
  return findings;
}

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function readText(filePath: string): string {
  const raw = fs.readFileSync(filePath);
  try {
    return UTF8_DECODER.decode(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${filePath}: invalid UTF-8 (${message})`);
  }
}

export function loadJson<T = unknown>(filePath: string): T {
  return JSON.parse(readText(filePath)) as T;
}

export function validateCompany(data: CompanyRecord, filePath: string): string[] {
  const findings: string[] = [];
  const allowed = new Set<string>([...REQUIRED_COMPANY_KEYS, ...OPTIONAL_COMPANY_KEYS]);
  const keys = Object.keys(data);
  const missing = [...REQUIRED_COMPANY_KEYS].filter((k) => !Object.hasOwn(data, k)).sort(compareCodeUnits);
  const unknown = keys.filter((k) => !allowed.has(k)).sort(compareCodeUnits);

  if (missing.length > 0) {
    findings.push(`${filePath}: missing required key(s): ${missing.join(", ")}`);
  }
  if (unknown.length > 0) {
    findings.push(`${filePath}: unknown key(s): ${unknown.join(", ")}`);
  }

  const baseName = path.basename(filePath);
  const ext = path.extname(baseName);
  const expectedId = ext ? baseName.slice(0, -ext.length) : baseName;
  if (data.id !== expectedId) {
    findings.push(
      `${filePath}: id must match the filename, found ${JSON.stringify(data.id)}, expected ${JSON.stringify(expectedId)}`,
    );
  }

  for (const key of ["id", "name", "website", "hq_city", "sector", "description", "corridor"] as const) {
    if (Object.hasOwn(data, key) && typeof data[key] !== "string") {
      findings.push(`${filePath}: ${key} must be a string`);
    }
  }

  if (typeof data.corridor === "string" && !CORRIDOR_SLUGS.includes(data.corridor)) {
    findings.push(`${filePath}: corridor must be one of: ${CORRIDOR_SLUGS.join(", ")}`);
  }

  if (Object.hasOwn(data, "entity_kind")) {
    if (typeof data.entity_kind !== "string" || !ENTITY_KINDS.includes(data.entity_kind)) {
      findings.push(`${filePath}: entity_kind must be one of: ${ENTITY_KINDS.join(", ")}`);
    }
  }

  const website = typeof data.website === "string" ? data.website : "";
  let websiteHost = "";
  if (typeof data.website === "string") {
    const parsedWebsite = tryParseUrl(website);
    if (!parsedWebsite) {
      if (hasInvalidPortSyntax(website)) {
        findings.push(`${filePath}: website has an invalid port`);
      } else {
        findings.push(`${filePath}: website must be an https URL`);
      }
    } else if (parsedWebsite.protocol !== "https:" || !parsedWebsite.host) {
      findings.push(`${filePath}: website must be an https URL`);
    } else {
      websiteHost = normalizedHost(website);
    }
  }

  if (typeof data.description === "string" && !data.description.endsWith(".")) {
    findings.push(`${filePath}: description must end with a period`);
  }

  if (Object.hasOwn(data, "founded_year")) {
    const year = data.founded_year;
    if (typeof year !== "number" || !Number.isInteger(year) || year < 1800 || year > 2100) {
      findings.push(`${filePath}: founded_year must be an integer from 1800 through 2100`);
    }
  }

  if (Object.hasOwn(data, "address")) {
    const addr = data.address;
    if (typeof addr !== "string" || !addr.trim() || addr.length > 200) {
      findings.push(`${filePath}: address must be a non-empty string up to 200 characters`);
    }
  }
  if (Object.hasOwn(data, "lat") !== Object.hasOwn(data, "lon")) {
    findings.push(`${filePath}: lat and lon must appear together`);
  }
  if (Object.hasOwn(data, "lat") && Object.hasOwn(data, "lon")) {
    const lat = data.lat;
    const lon = data.lon;
    if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) {
      findings.push(`${filePath}: lat must be a number from -90 through 90`);
    }
    if (typeof lon !== "number" || !Number.isFinite(lon) || lon < -180 || lon > 180) {
      findings.push(`${filePath}: lon must be a number from -180 through 180`);
    }
  }
  if (Object.hasOwn(data, "geo_source")) {
    findings.push(
      ...validateApprovedSourceUrl(
        data.geo_source,
        "geo_source",
        websiteHost,
        filePath,
        "geo_source must be first-party or an approved official source",
        true,
      ),
    );
  }

  const sources = data.sources;
  if (!Array.isArray(sources) || sources.length === 0) {
    findings.push(`${filePath}: sources must be a non-empty list`);
  } else {
    for (let i = 0; i < sources.length; i += 1) {
      findings.push(
        ...validateApprovedSourceUrl(
          sources[i],
          `source ${i + 1}`,
          websiteHost,
          filePath,
          `source ${i + 1} must be first-party, an approved press release or an official public record`,
        ),
      );
    }
  }
  return findings;
}

function validateApprovedSourceUrl(
  value: unknown,
  label: string,
  websiteHost: string,
  filePath: string,
  unapprovedMessage: string,
  allowPublicGeoHosts = false,
): string[] {
  const findings: string[] = [];
  if (typeof value !== "string") {
    return [`${filePath}: ${label} must be an https URL`];
  }
  const parsed = tryParseUrl(value);
  if (!parsed) {
    if (hasInvalidPortSyntax(value)) {
      return [`${filePath}: ${label} has an invalid port`];
    }
    return [`${filePath}: ${label} must be an https URL`];
  }
  if (parsed.protocol !== "https:") {
    return [`${filePath}: ${label} must be an https URL`];
  }
  const host = normalizedHost(value);
  for (const domain of BANNED_SOURCE_HOSTS) {
    if (hostIsOrIsUnder(host, domain)) {
      findings.push(`${filePath}: ${label} uses banned aggregator host ${domain}`);
      break;
    }
  }
  const firstParty = websiteHost.length > 0 && hostIsOrIsUnder(host, websiteHost);
  const urlPath = parsed.pathname.toLowerCase();
  const officialRecord = host === "sec.gov" || (host === "oedit.colorado.gov" && urlPath.includes("/press-release/"));
  const approvedPublicGeo =
    allowPublicGeoHosts && [...APPROVED_PUBLIC_GEO_HOSTS].some((d) => hostIsOrIsUnder(host, d));
  const approvedPublication =
    PRESS_RELEASE_HOSTS.has(host) || officialRecord || approvedPublicGeo || CURATED_PRESS_RELEASE_URLS.has(value);
  if (!firstParty && !approvedPublication) {
    findings.push(`${filePath}: ${unapprovedMessage}`);
  }
  return findings;
}

export function validateEdition(data: EditionRecord, filePath: string, companyIds: ReadonlySet<string>): string[] {
  const findings: string[] = [];
  for (const key of ["id", "title", "kind", "published", "summary", "method", "entries"] as const) {
    if (!Object.hasOwn(data, key)) {
      findings.push(`${filePath}: missing required key ${key}`);
    }
  }
  if (Object.hasOwn(data, "id") && (typeof data.id !== "string" || !SLUG_PATTERN.test(data.id))) {
    findings.push(`${filePath}: id must be a lowercase slug`);
  }
  if (
    Object.hasOwn(data, "title") &&
    (typeof data.title !== "string" || data.title.length < 1 || data.title.length > 120)
  ) {
    findings.push(`${filePath}: title must be a string between 1 and 120 characters`);
  }
  if (data.kind !== "honorees" && data.kind !== "ranked") {
    findings.push(`${filePath}: kind must be honorees or ranked`);
  }
  if (!isIsoDate(data.published)) {
    findings.push(`${filePath}: published must be a valid YYYY-MM-DD calendar date`);
  }
  if (Object.hasOwn(data, "summary") && (typeof data.summary !== "string" || data.summary.length > 400)) {
    findings.push(`${filePath}: summary must be a string up to 400 characters`);
  }
  if (Object.hasOwn(data, "method") && (typeof data.method !== "string" || data.method.length > 1200)) {
    findings.push(`${filePath}: method must be a string up to 1200 characters`);
  }
  const entries = data.entries;
  if (!Array.isArray(entries) || entries.length === 0) {
    findings.push(`${filePath}: entries must be a non-empty list`);
    return findings;
  }
  const seenPairs = new Set<string>();
  for (let i = 0; i < entries.length; i += 1) {
    const index = i + 1;
    const where = `${filePath}: entry ${index}`;
    const entry: unknown = entries[i];
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      findings.push(`${where}: must be a map`);
      continue;
    }
    const entryObj = entry as EditionEntry;
    const company = entryObj.company;
    if (typeof company !== "string" || !companyIds.has(company)) {
      findings.push(`${where}: unknown company ${JSON.stringify(company)}`);
    }
    const group = entryObj.group;
    if (typeof group !== "string" || group.length < 1 || group.length > 60) {
      findings.push(`${where}: group must be a non-empty string up to 60 characters`);
    }
    const pairKey = `${String(company)}\0${String(group)}`;
    if (seenPairs.has(pairKey)) {
      findings.push(`${where}: duplicate company and group pair`);
    }
    seenPairs.add(pairKey);

    const entryKeys = Object.keys(entryObj);
    if (data.kind === "honorees") {
      const restrictedKeys = entryKeys
        .filter((k) => RANKING_KEYS.has(k) || VERIFIED_ENTRY_KEYS.has(k))
        .sort(compareCodeUnits);
      const allowed = new Set<string>(["company", "group", ...RANKING_KEYS, ...VERIFIED_ENTRY_KEYS]);
      const unknown = entryKeys.filter((k) => !allowed.has(k)).sort(compareCodeUnits);
      if (unknown.length > 0) {
        findings.push(`${where}: unknown key(s): ${unknown.join(", ")}`);
      }
      if (restrictedKeys.length > 0) {
        findings.push(
          `${where}: honorees editions are unranked, so ranking and verified metric fields are not allowed`,
        );
      }
    } else if (data.kind === "ranked") {
      const allowed = new Set<string>(["company", "group", "rank", ...VERIFIED_ENTRY_KEYS]);
      const unknown = entryKeys.filter((k) => !allowed.has(k)).sort(compareCodeUnits);
      if (unknown.length > 0) {
        findings.push(`${where}: unknown key(s): ${unknown.join(", ")}`);
      }
      if (
        typeof entryObj.rank !== "number" ||
        !Number.isInteger(entryObj.rank) ||
        entryObj.rank <= 0
      ) {
        findings.push(`${where}: ranked editions need a positive integer rank`);
      }
      if (
        Object.hasOwn(entryObj, "tier") &&
        (typeof entryObj.tier !== "string" || !EDITION_TIERS.includes(entryObj.tier))
      ) {
        findings.push(`${where}: tier must be one of: ${EDITION_TIERS.join(", ")}`);
      }
      if (
        Object.hasOwn(entryObj, "high_comp_range") &&
        (typeof entryObj.high_comp_range !== "string" ||
          !HIGH_COMP_RANGES.includes(entryObj.high_comp_range))
      ) {
        findings.push(
          `${where}: high_comp_range must be one of: ${HIGH_COMP_RANGES.join(", ")}`,
        );
      }
      if (
        Object.hasOwn(entryObj, "growth_pct") &&
        (typeof entryObj.growth_pct !== "number" || !Number.isFinite(entryObj.growth_pct))
      ) {
        findings.push(`${where}: growth_pct must be a finite number`);
      }
      if (
        Object.hasOwn(entryObj, "revenue_range") &&
        (typeof entryObj.revenue_range !== "string" ||
          !REVENUE_RANGES.includes(entryObj.revenue_range))
      ) {
        findings.push(
          `${where}: revenue_range must be one of: ${REVENUE_RANGES.join(", ")}`,
        );
      }
      if (
        Object.hasOwn(entryObj, "funding_growth_pct") &&
        (typeof entryObj.funding_growth_pct !== "number" ||
          !Number.isFinite(entryObj.funding_growth_pct))
      ) {
        findings.push(`${where}: funding_growth_pct must be a finite number`);
      }
      if (
        Object.hasOwn(entryObj, "funding_range") &&
        (typeof entryObj.funding_range !== "string" ||
          entryObj.funding_range.trim().length < 1 ||
          entryObj.funding_range.length > 60)
      ) {
        findings.push(`${where}: funding_range must be a non-empty string up to 60 characters`);
      }
      if (
        Object.hasOwn(entryObj, "track") &&
        (typeof entryObj.track !== "string" || !EDITION_TRACKS.includes(entryObj.track))
      ) {
        findings.push(`${where}: track must be one of: ${EDITION_TRACKS.join(", ")}`);
      }
    }
  }
  return findings;
}

export function validateRubric(doc: RubricDoc): string[] {
  const findings: string[] = [];
  const tracks = doc.tracks;
  if (!Array.isArray(tracks)) {
    return ["rubric/tracks.json: tracks must be a list"];
  }
  const byId = new Map<string, RubricTrack>();
  for (const track of tracks) {
    if (track && typeof track === "object" && typeof track.id === "string") {
      byId.set(track.id, track);
    }
  }
  for (const trackId of ["cash-comp", "revenue-growth", "funding-growth", "fan-favorites"] as const) {
    if (!byId.has(trackId)) {
      findings.push(`rubric/tracks.json: missing track ${trackId}`);
    }
  }

  const cashComp = byId.get("cash-comp");
  if (cashComp) {
    const benchmark = (cashComp["benchmark"] ?? {}) as Record<string, unknown>;
    const eligibility = (cashComp["eligibility"] ?? {}) as Record<string, unknown>;
    const publication = (cashComp["publication"] ?? {}) as Record<string, unknown>;
    if (benchmark["denver_comfortable_living_usd"] !== DENVER_COMFORTABLE_LIVING_USD) {
      findings.push(
        `rubric/tracks.json: cash-comp benchmark.denver_comfortable_living_usd must be ${DENVER_COMFORTABLE_LIVING_USD}`,
      );
    }
    if (benchmark["cash_comp_threshold_usd"] !== CASH_COMP_THRESHOLD_USD) {
      findings.push(
        `rubric/tracks.json: cash-comp benchmark.cash_comp_threshold_usd must be ${CASH_COMP_THRESHOLD_USD}`,
      );
    }
    if (cashComp["minimum_qualifying_employees"] !== MIN_HIGH_COMP_EMPLOYEES) {
      findings.push(
        `rubric/tracks.json: cash-comp minimum_qualifying_employees must be ${MIN_HIGH_COMP_EMPLOYEES}`,
      );
    }
    if (eligibility["growth_tier_min_fte"] !== GROWTH_TIER_MIN_FTE) {
      findings.push(
        `rubric/tracks.json: cash-comp eligibility.growth_tier_min_fte must be ${GROWTH_TIER_MIN_FTE}`,
      );
    }
    if (!isDeepStrictEqual(eligibility["tiers"], EDITION_TIERS)) {
      findings.push(
        `rubric/tracks.json: cash-comp eligibility.tiers must be ${JSON.stringify(EDITION_TIERS)}`,
      );
    }
    if (!isDeepStrictEqual(publication["high_comp_ranges"], HIGH_COMP_RANGES)) {
      findings.push(
        `rubric/tracks.json: cash-comp publication.high_comp_ranges must be ${JSON.stringify(HIGH_COMP_RANGES)}`,
      );
    }
  }

  const fan = byId.get("fan-favorites");
  const criteria = fan?.criteria;
  if (!Array.isArray(criteria) || criteria.length !== 7) {
    findings.push("rubric/tracks.json: fan-favorites must define exactly 7 criteria");
  } else {
    const ids = criteria
      .filter((c): c is CriterionDef => Boolean(c) && typeof c === "object")
      .map((c) => c.id);
    if (ids.length !== EXPECTED_CRITERIA.length || ids.some((id, i) => id !== EXPECTED_CRITERIA[i])) {
      findings.push("rubric/tracks.json: criteria ids or order do not match the official rubric");
    }
    const rawWeights: number[] = [];
    for (const c of criteria) {
      if (c && typeof c === "object" && typeof c.weight === "number" && Number.isFinite(c.weight)) {
        rawWeights.push(c.weight);
      }
    }
    if (rawWeights.length === 7) {
      const total = rawWeights.reduce((sum, w) => sum + w, 0);
      if (Math.abs(total - 1.0) > 1e-12) {
        findings.push(`rubric/tracks.json: criteria weights sum to ${total}, not 1.00`);
      }
      if (rawWeights.some((w, i) => w !== EXPECTED_WEIGHTS[i])) {
        findings.push("rubric/tracks.json: criteria weights do not match the official rubric");
      }
    } else {
      findings.push("rubric/tracks.json: every criterion weight must be numeric");
    }
  }

  const rating = fan?.rating ?? {};
  const bayesian = rating.bayesian_smoothing ?? {};
  if (rating.minimum_verified_ratings !== UNIFIED_MIN_PUBLIC_RATINGS) {
    findings.push(`rubric/tracks.json: minimum_verified_ratings must be ${UNIFIED_MIN_PUBLIC_RATINGS}`);
  }
  if (bayesian.m !== UNIFIED_BAYESIAN_M) {
    findings.push(`rubric/tracks.json: bayesian_smoothing.m must be ${UNIFIED_BAYESIAN_M}`);
  }
  if (bayesian.C !== UNIFIED_PRIOR_C) {
    findings.push(`rubric/tracks.json: bayesian_smoothing.C must be ${UNIFIED_PRIOR_C.toFixed(1)}`);
  }
  if (rating.recency_decay_half_life_months !== UNIFIED_DECAY_HALF_LIFE_MONTHS) {
    findings.push(`rubric/tracks.json: recency_decay_half_life_months must be ${UNIFIED_DECAY_HALF_LIFE_MONTHS}`);
  }
  if (rating.visibility_default !== UNIFIED_VISIBILITY_DEFAULT) {
    findings.push(`rubric/tracks.json: visibility_default must be ${UNIFIED_VISIBILITY_DEFAULT}`);
  }
  if (rating.scale_min !== 1 || rating.scale_max !== 5) {
    findings.push("rubric/tracks.json: ratings must use a 1 to 5 scale");
  }
  if (
    !Array.isArray(rating.verification) ||
    rating.verification.length !== 2 ||
    rating.verification[0] !== "Verified Colorado Startups account" ||
    rating.verification[1] !== "Cloudflare Turnstile"
  ) {
    findings.push(
      'rubric/tracks.json: rating.verification must be ["Verified Colorado Startups account", "Cloudflare Turnstile"]',
    );
  }
  const tiers = rating.tiers;
  if (!Array.isArray(tiers) || tiers.length !== 5) {
    findings.push("rubric/tracks.json: fan-favorites.rating.tiers must define 5 tiers");
  } else {
    const tierIds = tiers.map((t) => t?.id);
    if (tierIds.some((id, i) => id !== EXPECTED_TIER_IDS[i])) {
      findings.push("rubric/tracks.json: tier ids or order do not match the official tier rubric");
    }
    const publicFlags = tiers.map((t) => t?.public_default);
    const expectedFlags = [true, true, true, false, false];
    if (publicFlags.some((flag, i) => flag !== expectedFlags[i])) {
      findings.push("rubric/tracks.json: top-public tier defaults must be true for top 3 and false for bottom 2");
    }
  }
  return findings;
}

export function validateSeed(doc: SeedDoc, rubric: RubricDoc): string[] {
  const findings: string[] = [];
  if (doc.edition !== "2026-honorees") {
    findings.push("data/fan-favorites/2026-seed.json: edition must be 2026-honorees");
  }
  if (doc.status !== "collecting") {
    findings.push("data/fan-favorites/2026-seed.json: status must be collecting");
  }
  if (doc.min_ratings !== UNIFIED_MIN_PUBLIC_RATINGS) {
    findings.push(`data/fan-favorites/2026-seed.json: min_ratings must be ${UNIFIED_MIN_PUBLIC_RATINGS}`);
  }
  if (!Array.isArray(doc.entries) || doc.entries.length !== 0) {
    findings.push("data/fan-favorites/2026-seed.json: the initial entries list must be empty");
  }
  const fan = (rubric.tracks ?? []).find((track) => track.id === "fan-favorites");
  if (!isDeepStrictEqual(doc.criteria, fan?.criteria)) {
    findings.push("data/fan-favorites/2026-seed.json: criteria must match rubric/tracks.json");
  }
  return findings;
}

export function bayesianScore(
  verifiedCount: number,
  companyMean: number,
  globalMean: number = UNIFIED_PRIOR_C,
  minimum: number = UNIFIED_BAYESIAN_M,
): number {
  if (minimum <= 0) {
    throw new Error("minimum must be positive");
  }
  if (verifiedCount < 0) {
    throw new Error("verified_count cannot be negative");
  }
  return (
    (verifiedCount / (verifiedCount + minimum)) * companyMean +
    (minimum / (verifiedCount + minimum)) * globalMean
  );
}

export function readData(root: string): [DataBundle, string[]] {
  const findings: string[] = [];
  const companies: Record<string, CompanyRecord> = {};
  const companyDir = path.join(root, "data", "companies");
  const companyFiles = fs.readdirSync(companyDir).sort(compareCodeUnits);

  for (const name of companyFiles) {
    if (!name.endsWith(".yaml")) continue;
    const fullPath = path.join(companyDir, name);
    const rel = path.relative(root, fullPath).split(path.sep).join("/");
    const text = readText(fullPath);
    findings.push(...textFindings(text, rel));
    const [data, errors] = parseCompanyYaml(text, rel);
    findings.push(...errors);
    findings.push(...validateCompany(data, rel));
    const key = typeof data.id === "string" && data.id.length > 0 ? data.id : name.slice(0, -5);
    if (Object.hasOwn(companies, key)) {
      findings.push(`${rel}: duplicate company id ${JSON.stringify(data.id)}`);
    }
    companies[key] = data;
  }

  const hosts = new Map<string, string[]>();
  for (const company of Object.values(companies)) {
    if (typeof company.website === "string") {
      const parsed = tryParseUrl(company.website);
      if (parsed && parsed.protocol === "https:") {
        const host = normalizedHost(company.website);
        const list = hosts.get(host) ?? [];
        list.push(typeof company.id === "string" ? company.id : "");
        hosts.set(host, list);
      }
    }
  }
  for (const [host, ids] of [...hosts.entries()].sort((a, b) => compareCodeUnits(a[0], b[0]))) {
    if (ids.length > 1) {
      const sortedIds = [...ids].sort(compareCodeUnits);
      findings.push(`data/companies: duplicate website host ${host}: ${sortedIds.join(", ")}`);
    }
  }

  const companyIds = new Set<string>(Object.keys(companies));
  const editions: Record<string, EditionRecord> = {};
  const editionDir = path.join(root, "data", "editions");
  const editionFiles = fs.readdirSync(editionDir).sort(compareCodeUnits);

  for (const name of editionFiles) {
    if (!name.endsWith(".yaml")) continue;
    const fullPath = path.join(editionDir, name);
    const rel = path.relative(root, fullPath).split(path.sep).join("/");
    const text = readText(fullPath);
    findings.push(...textFindings(text, rel));
    const [data, errors] = parseEditionYaml(text, rel);
    findings.push(...errors);
    findings.push(...validateEdition(data, rel, companyIds));
    const editionId = typeof data.id === "string" && data.id.length > 0 ? data.id : name.slice(0, -5);
    if (Object.hasOwn(editions, editionId)) {
      findings.push(`${rel}: duplicate edition id ${JSON.stringify(editionId)}`);
    } else {
      editions[editionId] = data;
    }
  }

  const notesPath = path.join(root, "data", "notes.yaml");
  const notesText = readText(notesPath);
  findings.push(...textFindings(notesText, "data/notes.yaml"));
  const [notes, noteErrors] = parseNotesYaml(notesText, "data/notes.yaml");
  findings.push(...noteErrors);
  for (const companyId of Object.keys(notes).sort(compareCodeUnits)) {
    if (!companyIds.has(companyId)) {
      findings.push(`data/notes.yaml: unknown company ${JSON.stringify(companyId)}`);
    }
  }

  const rubric = loadJson<RubricDoc>(path.join(root, "rubric", "tracks.json"));
  findings.push(...validateRubric(rubric));
  const seed = loadJson<SeedDoc>(path.join(root, "data", "fan-favorites", "2026-seed.json"));
  findings.push(...validateSeed(seed, rubric));

  return [{ companies, editions, notes, rubric, fan_seed: seed }, findings];
}

export function buildPayload(data: DataBundle): LeaderboardPayload {
  const groups = new Map<string, Set<string>>();
  for (const edition of Object.values(data.editions)) {
    for (const entry of edition.entries ?? []) {
      if (typeof entry.company === "string" && typeof entry.group === "string") {
        const set = groups.get(entry.company) ?? new Set<string>();
        set.add(entry.group);
        groups.set(entry.company, set);
      }
    }
  }

  const companies: CompanyRecord[] = [];
  for (const companyId of Object.keys(data.companies).sort(compareCodeUnits)) {
    const rawCompany = data.companies[companyId];
    if (!rawCompany) continue;
    const company: CompanyRecord = { ...rawCompany };
    company.edition_groups = [...(groups.get(companyId) ?? [])].sort(compareCodeUnits);
    company.website_host = typeof company.website === "string" ? normalizedHost(company.website) : "";
    company.claim_url = `${DEFAULT_CLAIM_URL.replace("#claims", "")}?claim=startup&target=${encodeURIComponent(companyId)}#claims`;
    if (Object.hasOwn(data.notes, companyId)) {
      company.note = String(data.notes[companyId]);
    }
    companies.push(company);
  }

  const editions: EditionRecord[] = Object.keys(data.editions)
    .sort(compareCodeUnits)
    .map((key) => data.editions[key])
    .filter((item): item is EditionRecord => item !== undefined);

  return {
    schema_version: 1,
    dataset: "colorado-startup-leaderboard",
    publisher: "Colorado Startups",
    latest_edition: "2026-honorees",
    latest_edition_status: "unranked honorees",
    april_verified_edition:
      "The April 2027 verified edition will rank companies in Startup (< 50 FTE) and Growth (>= 50 FTE) peer tiers by past-year employees paid strictly over $220,000/yr in pre-tax cash compensation (salary, cash bonuses, and cash proceeds from company stock sold that year; unsold equity excluded), published as ranges only.",
    companies,
    editions,
    notes: data.notes,
    tracks: data.rubric.tracks ?? [],
    fan_favorites: data.fan_seed,
  };
}

export function buildStats(data: DataBundle, payload: LeaderboardPayload): LeaderboardStats {
  const sectorCounts = new Map<string, number>();
  const cityCounts = new Map<string, number>();
  let sourceCount = 0;
  let foundedCount = 0;

  for (const company of payload.companies) {
    const sector = String(company.sector ?? "");
    const city = String(company.hq_city ?? "");
    sectorCounts.set(sector, (sectorCounts.get(sector) ?? 0) + 1);
    cityCounts.set(city, (cityCounts.get(city) ?? 0) + 1);
    if (Array.isArray(company.sources)) {
      sourceCount += company.sources.length;
    }
    if (Object.hasOwn(company, "founded_year")) {
      foundedCount += 1;
    }
  }

  let editionEntries = 0;
  const listed = new Set<string>();
  for (const edition of payload.editions) {
    const entries = edition.entries ?? [];
    editionEntries += entries.length;
    for (const entry of entries) {
      if (typeof entry.company === "string") {
        listed.add(entry.company);
      }
    }
  }

  const sortedSectors: Record<string, number> = {};
  for (const [k, v] of [...sectorCounts.entries()].sort((a, b) => compareCodeUnits(a[0], b[0]))) {
    sortedSectors[k] = v;
  }
  const sortedCities: Record<string, number> = {};
  for (const [k, v] of [...cityCounts.entries()].sort((a, b) => compareCodeUnits(a[0], b[0]))) {
    sortedCities[k] = v;
  }

  return {
    schema_version: 1,
    dataset: "colorado-startup-leaderboard",
    companies: payload.companies.length,
    companies_with_founded_year: foundedCount,
    editions: payload.editions.length,
    edition_entries: editionEntries,
    distinct_edition_companies: listed.size,
    sources: sourceCount,
    sectors: sortedSectors,
    headquarters: sortedCities,
    fan_favorite_entries: Array.isArray(data.fan_seed.entries) ? data.fan_seed.entries.length : 0,
    fan_favorite_status: data.fan_seed.status,
    minimum_verified_ratings: data.fan_seed.min_ratings,
  };
}

function sortKeysDeep(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => sortKeysDeep(item));
  }
  if (node !== null && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(node).sort(compareCodeUnits)) {
      out[key] = sortKeysDeep((node as Record<string, unknown>)[key]);
    }
    return out;
  }
  return node;
}

export function canonicalJson(doc: unknown): string {
  return `${JSON.stringify(sortKeysDeep(doc), null, 2)}\n`;
}

export function validateTree(root: string): [LeaderboardPayload, LeaderboardStats, string[]] {
  const [data, findings] = readData(root);
  const payload = buildPayload(data);
  const stats = buildStats(data, payload);
  return [payload, stats, findings];
}

export function writeOrCheck(
  root: string,
  payload: LeaderboardPayload,
  stats: LeaderboardStats,
  checkOnly: boolean,
): string[] {
  const outputs: ReadonlyArray<readonly [string, string]> = [
    [path.join(root, "dist", "startups.json"), canonicalJson(payload)],
    [path.join(root, "dist", "stats.json"), canonicalJson(stats)],
  ];
  const findings: string[] = [];
  for (const [filePath, wanted] of outputs) {
    const rel = path.relative(root, filePath).split(path.sep).join("/");
    if (checkOnly) {
      if (!fs.existsSync(filePath)) {
        findings.push(`${rel}: missing; run node scripts/validate_and_build.ts`);
      } else if (readText(filePath).replace(/\r\n/g, "\n") !== wanted) {
        findings.push(`${rel}: stale; run node scripts/validate_and_build.ts`);
      }
    } else {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, wanted, "utf8");
    }
  }
  return findings;
}

export function validateAndMaybeWrite(
  root: string,
  checkOnly: boolean,
): [LeaderboardPayload, LeaderboardStats, string[]] {
  const [payload, stats, findings] = validateTree(root);
  if (checkOnly || findings.length === 0) {
    findings.push(...writeOrCheck(root, payload, stats, checkOnly));
  }
  return [payload, stats, findings];
}

interface SelfTestRecord {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export function selfTest(): number {
  const checks: SelfTestRecord[] = [];
  const record = (name: string, ok: boolean, detail = ""): void => {
    checks.push({ name, ok, detail });
  };

  const score = bayesianScore(10, 4.0, 3.0, 10);
  record("Bayesian midpoint", Math.abs(score - 3.5) < 0.000001, `score ${score}`);
  record("Bayesian zero ratings", Math.abs(bayesianScore(0, 5.0, 3.2, 10) - 3.2) < 0.000001);
  record(
    "Bayesian many ratings",
    Math.abs(bayesianScore(100, 4.0, 3.0, 10) - ((100 / 110) * 4.0 + (10 / 110) * 3.0)) < 0.000001,
  );

  const companyText =
    'id: sample\nname: "Sample"\nwebsite: "https://sample.example.com"\nhq_city: "Denver"\nsector: "Software"\ndescription: "Builds sample software."\nsources:\n  - "https://sample.example.com"\n';
  const [parsed, errors] = parseCompanyYaml(companyText, "sample.yaml");
  record(
    "company parser",
    errors.length === 0 &&
      parsed.id === "sample" &&
      Array.isArray(parsed.sources) &&
      parsed.sources.length === 1 &&
      parsed.sources[0] === "https://sample.example.com",
    JSON.stringify(errors),
  );
  record("company validator clean", validateCompany(parsed, "sample.yaml").length === 0);

  let corridorOk = true;
  for (const slug of CORRIDOR_SLUGS) {
    const corridorCompany: CompanyRecord = { ...parsed, corridor: slug };
    corridorOk = corridorOk && validateCompany(corridorCompany, "sample.yaml").length === 0;
  }
  record("locked corridor slugs allowed", corridorOk);

  const unknownCorridor: CompanyRecord = { ...parsed, corridor: "front-range" };
  record(
    "unknown corridor rejection",
    validateCompany(unknownCorridor, "sample.yaml").some((item) => item.includes("corridor must be one of")),
  );

  const banned: CompanyRecord = { ...parsed, sources: ["https://www.crunchbase.com/organization/sample"] };
  record(
    "banned source rejection",
    validateCompany(banned, "sample.yaml").some((item) => item.includes("banned aggregator")),
  );

  const noPeriod: CompanyRecord = { ...parsed, description: "Missing a period" };
  record(
    "period guard",
    validateCompany(noPeriod, "sample.yaml").some((item) => item.includes("period")),
  );

  const noAuthority: CompanyRecord = {
    ...parsed,
    website: "https:sample.example.com",
    sources: ["https:sample.example.com"],
  };
  const noAuthorityFindings = validateCompany(noAuthority, "sample.yaml");
  record(
    "missing authority delimiter rejected",
    noAuthorityFindings.some((item) => item.includes("website must be an https URL")) &&
      noAuthorityFindings.some((item) => item.includes("source 1 must be an https URL")),
  );

  const editionText =
    'id: test\ntitle: "Test"\nkind: honorees\npublished: "2026-01-01"\nsummary: "A test."\nmethod: "A test method."\nentries:\n  - company: sample\n    rank: 1\n';
  const [edition] = parseEditionYaml(editionText, "test.yaml");
  record(
    "unranked guard",
    validateEdition(edition, "test.yaml", new Set(["sample"])).some((item) => item.includes("unranked")),
  );

  const validCashCompEdition: EditionRecord = {
    id: "2027-verified",
    title: "2027 Verified",
    kind: "ranked",
    published: "2027-04-06",
    summary: "Verified cash-comp headcount edition.",
    method: "Verified against private payroll records.",
    entries: [
      {
        company: "sample",
        group: "Overall",
        rank: 1,
        tier: "startup",
        high_comp_range: "1-4",
        track: "cash-comp",
      },
    ],
  };
  record(
    "ranked cash-comp edition valid",
    validateEdition(validCashCompEdition, "2027-verified.yaml", new Set(["sample"])).length === 0,
  );

  const invalidRangeEdition: EditionRecord = {
    ...validCashCompEdition,
    entries: [
      {
        company: "sample",
        group: "Overall",
        rank: 1,
        tier: "startup",
        high_comp_range: "2-3",
        track: "cash-comp",
      },
    ],
  };
  record(
    "invalid high_comp_range rejected",
    validateEdition(invalidRangeEdition, "2027-verified.yaml", new Set(["sample"])).some((item) =>
      item.includes("high_comp_range"),
    ),
  );

  const zeroRankEdition: EditionRecord = {
    ...validCashCompEdition,
    entries: [
      {
        company: "sample",
        group: "Overall",
        rank: 0,
        tier: "startup",
        high_comp_range: "1-4",
        track: "cash-comp",
      },
    ],
  };
  record(
    "non-positive rank rejected",
    validateEdition(zeroRankEdition, "2027-verified.yaml", new Set(["sample"])).some((item) =>
      item.includes("integer rank"),
    ),
  );

  const honoreesWithRange: EditionRecord = {
    id: "test",
    title: "Test",
    kind: "honorees",
    published: "2026-01-01",
    summary: "A test.",
    method: "A test method.",
    entries: [{ company: "sample", group: "Overall", high_comp_range: "1-4" }],
  };
  record(
    "honorees with high_comp_range rejected",
    validateEdition(honoreesWithRange, "test.yaml", new Set(["sample"])).some((item) =>
      item.includes("unranked"),
    ),
  );

  let bad = 0;
  for (const item of checks) {
    if (!item.ok) bad += 1;
    const status = item.ok ? "ok   " : "WRONG";
    const suffix = item.ok || !item.detail ? "" : ` (${item.detail})`;
    console.log(`validate self-test: ${status} ${item.name}${suffix}`);
  }
  console.log(`validate self-test: ${checks.length - bad} of ${checks.length} cases behave`);
  return bad > 0 ? 1 : 0;
}

export function main(argv: readonly string[]): number {
  const args = argv.slice(2);
  if (args.length === 1 && args[0] === "--self-test") {
    return selfTest();
  }
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    console.log("  node scripts/validate_and_build.ts              validate and write dist/startups.json and dist/stats.json");
    console.log("  node scripts/validate_and_build.ts --check      validate and require the dist files to be current");
    console.log("  node scripts/validate_and_build.ts --self-test  run fixture and scoring self-tests");
    return 2;
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.dirname(here);
  const checkOnly = args.length === 1 && args[0] === "--check";

  try {
    const [payload, , findings] = validateAndMaybeWrite(root, checkOnly);
    for (const finding of findings) {
      console.log(`validate: ${finding}`);
    }
    if (findings.length > 0) {
      console.log(`validate: ${findings.length} finding(s)`);
      return 1;
    }
    const action = checkOnly ? "current" : "built";
    console.log(
      `validate: clean; dist bundles ${action} (${payload.companies.length} companies, ${payload.editions.length} edition)`,
    );
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`validate: could not check: ${message} (infrastructure, not a finding)`);
    return 2;
  }
}

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exitCode = main(process.argv);
}
