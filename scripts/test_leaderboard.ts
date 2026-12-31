#!/usr/bin/env node
/**
 * Unit tests for the Leaderboard validator and bundle builder.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BANNED_SOURCE_HOSTS,
  CASH_COMP_THRESHOLD_USD,
  COLORADO_ABBREVIATION,
  CORRIDOR_SLUGS,
  DENVER_COMFORTABLE_LIVING_USD,
  EDITION_TIERS,
  EDITION_TRACKS,
  EXPECTED_CRITERIA,
  FORBIDDEN_WORDS,
  GROWTH_TIER_MIN_FTE,
  HIGH_COMP_RANGES,
  MIN_HIGH_COMP_EMPLOYEES,
  REVENUE_RANGES,
  bayesianScore,
  canonicalJson,
  loadJson,
  normalizedHost,
  parseCompanyYaml,
  parseEditionYaml,
  readData,
  textFindings,
  validateAndMaybeWrite,
  validateCompany,
  validateEdition,
  validateRubric,
  validateSeed,
  validateTree,
  writeOrCheck,
  type EditionRecord,
  type RubricDoc,
  type SeedDoc,
} from "./validate_and_build.ts";

import {
  BAYESIAN_SHRINKAGE_M,
  DECAY_HALF_LIFE_MONTHS,
  DEFAULT_VISIBILITY_MODE,
  RATING_MIN_PUBLIC,
  RATING_TIERS,
} from "../worker/src/tiers.ts";

import { writeOrCheckWiki, type ProductLock } from "./generate_wiki.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);

function titleCase(value: string): string {
  return value.length === 0 ? value : `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

function companyText(companyId: string, host: string): string {
  return [
    `id: ${companyId}`,
    `name: "${titleCase(companyId)}"`,
    `website: "https://${host}"`,
    'hq_city: "Denver"',
    'sector: "Software"',
    'description: "Builds sample software."',
    "sources:",
    `  - "https://${host}"`,
    "",
  ].join("\n");
}

function makeMinimalTree(tmpDir: string, duplicateHosts: boolean): void {
  fs.mkdirSync(path.join(tmpDir, "data", "companies"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "data", "editions"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "data", "fan-favorites"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "rubric"), { recursive: true });

  const secondHost = duplicateHosts ? "duplicate.example.com" : "second.example.com";
  const files: Readonly<Record<string, string>> = {
    [path.join(tmpDir, "data", "companies", "first.yaml")]: companyText("first", "duplicate.example.com"),
    [path.join(tmpDir, "data", "companies", "second.yaml")]: companyText("second", secondHost),
    [path.join(tmpDir, "data", "editions", "test.yaml")]: [
      "id: test",
      'title: "Test"',
      "kind: honorees",
      'published: "2026-01-01"',
      'summary: "A test."',
      'method: "A test method."',
      "entries:",
      "  - company: first",
      "    group: Overall",
      "  - company: second",
      "    group: Overall",
      "",
    ].join("\n"),
    [path.join(tmpDir, "data", "notes.yaml")]: "",
  };

  for (const [filePath, text] of Object.entries(files)) {
    fs.writeFileSync(filePath, text, "utf8");
  }
  fs.copyFileSync(path.join(ROOT, "rubric", "tracks.json"), path.join(tmpDir, "rubric", "tracks.json"));
  fs.copyFileSync(
    path.join(ROOT, "data", "fan-favorites", "2026-seed.json"),
    path.join(tmpDir, "data", "fan-favorites", "2026-seed.json"),
  );
}

function withTempDir(fn: (tmpDir: string) => void): void {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leaderboard-test-"));
  try {
    fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function collectKeys(node: unknown, acc: Set<string> = new Set()): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectKeys(item, acc);
    }
    return acc;
  }
  if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      acc.add(key);
      collectKeys(value, acc);
    }
  }
  return acc;
}

test("test_real_tree_validates", () => {
  const [payload, stats, findings] = validateTree(ROOT);
  assert.deepEqual(findings, []);
  assert.equal(payload.companies.length, 115);
  assert.equal(stats.companies, 115);
  assert.equal(stats.editions, 1);
  assert.ok(stats.sources >= 115);
});

test("test_locked_corridor_slugs_are_allowed", () => {
  const expected: readonly string[] = [
    "photon-mountain",
    "fluxon-ridge",
    "plasma-prairie",
    "neuron-basin",
    "graviton-upland",
    "therma-mesa",
    "zeolite-plateau",
    "elsewhere",
  ];
  assert.deepEqual([...CORRIDOR_SLUGS], [...expected]);
  const text = companyText("sample", "sample.example.com");
  const [data, errors] = parseCompanyYaml(text, "sample.yaml");
  assert.deepEqual(errors, []);
  for (const slug of expected) {
    data.corridor = slug;
    assert.deepEqual(validateCompany(data, "sample.yaml"), [], slug);
  }
});

test("test_unknown_corridor_is_rejected", () => {
  const text = companyText("sample", "sample.example.com");
  const [data, errors] = parseCompanyYaml(text, "sample.yaml");
  assert.deepEqual(errors, []);
  data.corridor = "front-range";
  const findings = validateCompany(data, "sample.yaml");
  assert.ok(findings.some((finding) => finding.includes("corridor must be one of")));
});

test("test_corridor_lineup_is_synced_across_public_surfaces", () => {
  const slugs = [...CORRIDOR_SLUGS];
  const domains: readonly string[] = [
    "photonmountain.co",
    "fluxon-ridge.coloradostartups.org",
    "plasma-prairie.coloradostartups.org",
    "neuron-basin.coloradostartups.org",
    "graviton-upland.coloradostartups.org",
    "thermamesa.co",
    "zeolite-plateau.coloradostartups.org",
  ];
  const paths: readonly string[] = [
    path.join(ROOT, "README.md"),
    path.join(ROOT, "mcp", "stdio-server.ts"),
    path.join(ROOT, "plugins", "ascendus", "skills", "ascendus", "SKILL.md"),
    path.join(ROOT, ".github", "ISSUE_TEMPLATE", "submit-startup.yml"),
  ];
  for (const filePath of paths) {
    const text = fs.readFileSync(filePath, "utf8");
    for (const slug of slugs) {
      assert.ok(text.includes(slug), `${filePath}: ${slug}`);
    }
    for (const domain of domains) {
      assert.ok(text.includes(domain), `${filePath}: ${domain}`);
    }
  }
});

test("test_banned_source_rejection", () => {
  const text = companyText("sample", "sample.example.com");
  const [data, errors] = parseCompanyYaml(text, "sample.yaml");
  assert.deepEqual(errors, []);
  for (const host of [...BANNED_SOURCE_HOSTS].sort()) {
    data.sources = [`https://www.${host}/company/sample`];
    const findings = validateCompany(data, "sample.yaml");
    assert.ok(
      findings.some((finding) => finding.includes("banned aggregator")),
      host,
    );
  }
});

test("test_source_policy_rejects_news_articles_and_accepts_press_records", () => {
  const text = companyText("sample", "sample.example.com");
  const [data, errors] = parseCompanyYaml(text, "sample.yaml");
  assert.deepEqual(errors, []);
  data.sources = ["https://news.example.net/articles/sample-profile"];
  const findings = validateCompany(data, "sample.yaml");
  assert.ok(findings.some((finding) => finding.includes("must be first-party")));

  data.sources = [
    "https://sample.example.com/news/sample-release",
    "https://www.prnewswire.com/news-releases/sample-release-000000000.html",
    "https://www.sec.gov/Archives/edgar/data/0000000000/000000000000000000/formd.htm",
  ];
  assert.deepEqual(validateCompany(data, "sample.yaml"), []);
});

test("test_unranked_honorees_guard", () => {
  const edition: EditionRecord = {
    id: "test",
    title: "Test",
    kind: "honorees",
    published: "2026-01-01",
    summary: "A test.",
    method: "A test method.",
    entries: [{ company: "sample", group: "Overall", rank: 1 }],
  };
  const findings = validateEdition(edition, "test.yaml", new Set(["sample"]));
  assert.ok(findings.some((finding) => finding.includes("unranked")));
});

test("test_cash_comp_constants_match_website_contract", () => {
  assert.equal(DENVER_COMFORTABLE_LIVING_USD, 108_992);
  assert.equal(CASH_COMP_THRESHOLD_USD, 220_000);
  assert.equal(MIN_HIGH_COMP_EMPLOYEES, 1);
  assert.equal(GROWTH_TIER_MIN_FTE, 50);
  assert.deepEqual([...HIGH_COMP_RANGES], ["1-4", "5-14", "15-49", "50-149", "150-plus"]);
  assert.deepEqual([...REVENUE_RANGES], ["under-1m", "1m-5m", "5m-20m", "20m-100m", "over-100m"]);
  assert.deepEqual([...EDITION_TIERS], ["startup", "growth"]);
  assert.deepEqual([...EDITION_TRACKS], ["cash-comp", "revenue", "funding", "fan-favorite"]);
});

test("test_ranked_edition_validates_cash_comp_and_legacy_fields", () => {
  const companyIds = new Set(["a", "b", "c", "d", "e", "legacy"]);
  const yaml = [
    "id: 2027-verified",
    'title: "2027 Verified"',
    "kind: ranked",
    'published: "2027-04-06"',
    'summary: "Verified past-year cash-comp headcount edition."',
    'method: "Verified against private payroll records."',
    "entries:",
    "  - company: a",
    "    group: Overall",
    "    rank: 1",
    "    tier: startup",
    "    high_comp_range: 1-4",
    "    track: cash-comp",
    "  - company: b",
    "    group: Overall",
    "    rank: 2",
    "    tier: startup",
    "    high_comp_range: 5-14",
    "    track: cash-comp",
    "  - company: c",
    "    group: Overall",
    "    rank: 3",
    "    tier: startup",
    "    high_comp_range: 15-49",
    "    track: cash-comp",
    "  - company: d",
    "    group: Overall",
    "    rank: 1",
    "    tier: growth",
    "    high_comp_range: 50-149",
    "    track: cash-comp",
    "  - company: e",
    "    group: Overall",
    "    rank: 2",
    "    tier: growth",
    "    high_comp_range: 150-plus",
    "    track: cash-comp",
    "  - company: legacy",
    "    group: Legacy",
    "    rank: 1",
    "    tier: growth",
    "    revenue_range: 5m-20m",
    "    growth_pct: 42.5",
    "    funding_growth_pct: 12.5",
    '    funding_range: "$5M to $20M"',
    "    track: revenue",
    "",
  ].join("\n");
  const [edition, errors] = parseEditionYaml(yaml, "2027-verified.yaml");
  assert.deepEqual(errors, []);
  assert.deepEqual(validateEdition(edition, "2027-verified.yaml", companyIds), []);

  for (const track of ["revenue", "funding", "fan-favorite"] as const) {
    const withTrack: EditionRecord = {
      ...edition,
      entries: [{ company: "a", group: "Overall", rank: 1, track }],
    };
    assert.deepEqual(validateEdition(withTrack, "2027-verified.yaml", companyIds), [], track);
  }
});

test("test_ranked_and_honorees_editions_reject_invalid_fields_and_metadata", () => {
  const companyIds = new Set(["sample"]);
  const baseRanked: EditionRecord = {
    id: "2027-verified",
    title: "2027 Verified",
    kind: "ranked",
    published: "2027-04-06",
    summary: "Summary.",
    method: "Method.",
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

  for (const badRank of [0, -1, 1.5, "1", undefined]) {
    const e: EditionRecord = {
      ...baseRanked,
      entries: [{ company: "sample", group: "Overall", rank: badRank }],
    };
    assert.ok(
      validateEdition(e, "2027-verified.yaml", companyIds).some((f) => f.includes("integer rank")),
      `bad rank ${String(badRank)}`,
    );
  }

  for (const badRange of ["2-3", "150+", 5]) {
    const e: EditionRecord = {
      ...baseRanked,
      entries: [{ company: "sample", group: "Overall", rank: 1, high_comp_range: badRange }],
    };
    assert.ok(
      validateEdition(e, "2027-verified.yaml", companyIds).some((f) => f.includes("high_comp_range")),
      `bad high_comp_range ${String(badRange)}`,
    );
  }

  for (const badTier of ["enterprise", "Startup"]) {
    const e: EditionRecord = {
      ...baseRanked,
      entries: [{ company: "sample", group: "Overall", rank: 1, tier: badTier }],
    };
    assert.ok(
      validateEdition(e, "2027-verified.yaml", companyIds).some((f) => f.includes("tier must be")),
      `bad tier ${badTier}`,
    );
  }

  for (const badTrack of ["unknown", "revenue-growth"]) {
    const e: EditionRecord = {
      ...baseRanked,
      entries: [{ company: "sample", group: "Overall", rank: 1, track: badTrack }],
    };
    assert.ok(
      validateEdition(e, "2027-verified.yaml", companyIds).some((f) => f.includes("track must be")),
      `bad track ${badTrack}`,
    );
  }

  const badRevenueRange: EditionRecord = {
    ...baseRanked,
    entries: [{ company: "sample", group: "Overall", rank: 1, revenue_range: "under-500k" }],
  };
  assert.ok(
    validateEdition(badRevenueRange, "2027-verified.yaml", companyIds).some((f) =>
      f.includes("revenue_range"),
    ),
  );

  for (const badPct of [Infinity, NaN, "42"]) {
    const eGrowth: EditionRecord = {
      ...baseRanked,
      entries: [{ company: "sample", group: "Overall", rank: 1, growth_pct: badPct }],
    };
    assert.ok(
      validateEdition(eGrowth, "2027-verified.yaml", companyIds).some((f) => f.includes("growth_pct")),
    );
    const eFunding: EditionRecord = {
      ...baseRanked,
      entries: [{ company: "sample", group: "Overall", rank: 1, funding_growth_pct: badPct }],
    };
    assert.ok(
      validateEdition(eFunding, "2027-verified.yaml", companyIds).some((f) =>
        f.includes("funding_growth_pct"),
      ),
    );
  }

  for (const badFundingRange of ["", "   ", "x".repeat(61)]) {
    const e: EditionRecord = {
      ...baseRanked,
      entries: [{ company: "sample", group: "Overall", rank: 1, funding_range: badFundingRange }],
    };
    assert.ok(
      validateEdition(e, "2027-verified.yaml", companyIds).some((f) => f.includes("funding_range")),
    );
  }

  const rawHeadcountKey: EditionRecord = {
    ...baseRanked,
    entries: [{ company: "sample", group: "Overall", rank: 1, high_comp_employees_over_220k: 12 }],
  };
  assert.ok(
    validateEdition(rawHeadcountKey, "2027-verified.yaml", companyIds).some((f) =>
      f.includes("unknown key(s): high_comp_employees_over_220k"),
    ),
  );

  for (const [key, val] of Object.entries({
    rank: 1,
    high_comp_range: "1-4",
    tier: "startup",
    track: "cash-comp",
    revenue_range: "1m-5m",
    growth_pct: 10,
    funding_range: "$1M to $5M",
  })) {
    const honorees: EditionRecord = {
      ...baseRanked,
      kind: "honorees",
      entries: [{ company: "sample", group: "Overall", [key]: val }],
    };
    assert.ok(
      validateEdition(honorees, "test.yaml", companyIds).some((f) => f.includes("unranked")),
      `honorees rejects ${key}`,
    );
  }

  assert.ok(
    validateEdition({ ...baseRanked, published: "2027-02-30" }, "2027-verified.yaml", companyIds).some((f) =>
      f.includes("valid YYYY-MM-DD"),
    ),
  );
  assert.ok(
    validateEdition({ ...baseRanked, id: "Bad Slug!" }, "2027-verified.yaml", companyIds).some((f) =>
      f.includes("id must be a lowercase slug"),
    ),
  );
  assert.ok(
    validateEdition(
      { ...baseRanked, entries: [{ company: "sample", group: "g".repeat(61), rank: 1 }] },
      "2027-verified.yaml",
      companyIds,
    ).some((f) => f.includes("group must be")),
  );
});

test("test_rubric_validator_enforces_cash_comp_track", () => {
  const rubric = loadJson<RubricDoc>(path.join(ROOT, "rubric", "tracks.json"));
  assert.deepEqual(validateRubric(rubric), []);

  const missingTrack: RubricDoc = {
    ...rubric,
    tracks: (rubric.tracks ?? []).filter((t) => t.id !== "cash-comp"),
  };
  assert.ok(validateRubric(missingTrack).some((f) => f.includes("missing track cash-comp")));

  const badThreshold = structuredClone(rubric);
  const cc1 = badThreshold.tracks?.find((t) => t.id === "cash-comp") as Record<string, unknown>;
  (cc1["benchmark"] as Record<string, unknown>)["cash_comp_threshold_usd"] = 100_000;
  assert.ok(validateRubric(badThreshold).some((f) => f.includes("cash_comp_threshold_usd")));

  const badMinFte = structuredClone(rubric);
  const cc2 = badMinFte.tracks?.find((t) => t.id === "cash-comp") as Record<string, unknown>;
  (cc2["eligibility"] as Record<string, unknown>)["growth_tier_min_fte"] = 100;
  assert.ok(validateRubric(badMinFte).some((f) => f.includes("growth_tier_min_fte")));

  const badRanges = structuredClone(rubric);
  const cc3 = badRanges.tracks?.find((t) => t.id === "cash-comp") as Record<string, unknown>;
  (cc3["publication"] as Record<string, unknown>)["high_comp_ranges"] = ["1-10", "11-plus"];
  assert.ok(validateRubric(badRanges).some((f) => f.includes("high_comp_ranges")));
});

test("test_ranked_edition_requires_integer_rank", () => {
  const edition: EditionRecord = {
    id: "test",
    title: "Test",
    kind: "ranked",
    published: "2026-01-01",
    summary: "A test.",
    method: "A test method.",
    entries: [{ company: "sample", group: "Overall", rank: "1" }],
  };
  const findings = validateEdition(edition, "test.yaml", new Set(["sample"]));
  assert.ok(findings.some((finding) => finding.includes("integer rank")));
});

test("test_duplicate_website_host_rejection", () => {
  withTempDir((tmpDir) => {
    makeMinimalTree(tmpDir, true);
    const [, findings] = readData(tmpDir);
    assert.ok(findings.some((finding) => finding.includes("duplicate website host")));
  });
});

test("test_minimal_tree_without_duplicate_hosts_passes", () => {
  withTempDir((tmpDir) => {
    makeMinimalTree(tmpDir, false);
    const [, findings] = readData(tmpDir);
    assert.deepEqual(findings, []);
  });
});

test("test_duplicate_edition_id_rejection", () => {
  withTempDir((tmpDir) => {
    makeMinimalTree(tmpDir, false);
    const duplicateEdition = [
      "id: test",
      'title: "Copied test"',
      "kind: honorees",
      'published: "2026-01-02"',
      'summary: "A copied test."',
      'method: "A copied test method."',
      "entries:",
      "  - company: first",
      "    group: Overall",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(tmpDir, "data", "editions", "copy.yaml"), duplicateEdition, "utf8");
    const [, findings] = readData(tmpDir);
    assert.ok(findings.some((finding) => finding.includes("duplicate edition id")));
  });
});

test("test_explicit_443_host_normalization", () => {
  assert.equal(normalizedHost("https://example.com"), normalizedHost("https://example.com:443"));
  assert.equal(normalizedHost("https://www.example.com:443"), "example.com");
  assert.equal(normalizedHost("https:example.com"), "");
  const text = companyText("sample", "sample.example.com");
  const [data, errors] = parseCompanyYaml(text, "sample.yaml");
  assert.deepEqual(errors, []);
  data.website = "https://sample.example.com:443";
  data.sources = ["https://sample.example.com:443/news/sample-release"];
  assert.deepEqual(validateCompany(data, "sample.yaml"), []);

  data.website = "https:sample.example.com";
  data.sources = ["https:sample.example.com/news/sample-release"];
  const missingDelimiterFindings = validateCompany(data, "sample.yaml");
  assert.ok(missingDelimiterFindings.some((finding) => finding.includes("website must be an https URL")));
  assert.ok(missingDelimiterFindings.some((finding) => finding.includes("source 1 must be an https URL")));
});

test("test_invalid_source_port_rejected", () => {
  const text = companyText("sample", "sample.example.com");
  const [data, errors] = parseCompanyYaml(text, "sample.yaml");
  assert.deepEqual(errors, []);
  data.sources = ["https://sample.example.com:443x/news"];
  const findings = validateCompany(data, "sample.yaml");
  assert.ok(findings.some((finding) => finding.includes("invalid port")));
});

test("test_validation_failure_does_not_overwrite_dist", () => {
  withTempDir((tmpDir) => {
    makeMinimalTree(tmpDir, false);
    const companyPath = path.join(tmpDir, "data", "companies", "first.yaml");
    const text = fs.readFileSync(companyPath, "utf8");
    fs.writeFileSync(
      companyPath,
      text.replace('description: "Builds sample software."', 'description: "Builds sample software"'),
      "utf8",
    );
    fs.mkdirSync(path.join(tmpDir, "dist"), { recursive: true });
    for (const name of ["startups.json", "stats.json"]) {
      fs.writeFileSync(path.join(tmpDir, "dist", name), '{"sentinel": true}\n', "utf8");
    }
    const [, , findings] = validateAndMaybeWrite(tmpDir, false);
    assert.ok(findings.some((finding) => finding.includes("period")));
    for (const name of ["startups.json", "stats.json"]) {
      assert.equal(fs.readFileSync(path.join(tmpDir, "dist", name), "utf8"), '{"sentinel": true}\n');
    }
  });

  withTempDir((tmpDir) => {
    makeMinimalTree(tmpDir, false);
    const companyPath = path.join(tmpDir, "data", "companies", "first.yaml");
    const rawBytes = fs.readFileSync(companyPath);
    fs.writeFileSync(companyPath, Buffer.concat([rawBytes, Buffer.from([0xe9])]));
    fs.mkdirSync(path.join(tmpDir, "dist"), { recursive: true });
    for (const name of ["startups.json", "stats.json"]) {
      fs.writeFileSync(path.join(tmpDir, "dist", name), '{"sentinel": true}\n', "utf8");
    }
    assert.throws(() => validateAndMaybeWrite(tmpDir, false), /first\.yaml.*invalid UTF-8/);
    for (const name of ["startups.json", "stats.json"]) {
      assert.equal(fs.readFileSync(path.join(tmpDir, "dist", name), "utf8"), '{"sentinel": true}\n');
    }
  });
});

test("test_seven_criteria_weights_sum_to_one", () => {
  const rubric = loadJson<RubricDoc>(path.join(ROOT, "rubric", "tracks.json"));
  const fan = (rubric.tracks ?? []).find((track) => track.id === "fan-favorites");
  if (!fan || !fan.criteria) {
    throw new Error("expected fan-favorites track with criteria");
  }
  assert.equal(fan.criteria.length, 7);
  assert.deepEqual(
    fan.criteria.map((item) => item.id),
    [...EXPECTED_CRITERIA],
  );
  const sumBps = fan.criteria.reduce((acc, item) => acc + Math.round(item.weight * 10000), 0);
  assert.equal(sumBps, 10000);
  assert.deepEqual(validateRubric(rubric), []);
});

test("test_wrong_weight_sum_rejected", () => {
  const rubric = loadJson<RubricDoc>(path.join(ROOT, "rubric", "tracks.json"));
  const fan = (rubric.tracks ?? []).find((track) => track.id === "fan-favorites");
  if (!fan?.criteria?.[0]) {
    throw new Error("expected fan-favorites first criterion");
  }
  fan.criteria[0].weight = 0.21;
  const findings = validateRubric(rubric);
  assert.ok(findings.some((finding) => finding.includes("not 1.00")));

  fan.criteria[0].weight = 0.20001;
  const subBasisFindings = validateRubric(rubric);
  assert.ok(subBasisFindings.some((finding) => finding.includes("not 1.00")));
  assert.ok(subBasisFindings.some((finding) => finding.includes("official rubric")));
});

test("test_rubric_validator_accepts_ordinary_json_numbers", () => {
  const rubric = loadJson<RubricDoc>(path.join(ROOT, "rubric", "tracks.json"));
  assert.deepEqual(validateRubric(rubric), []);
  const fan = (rubric.tracks ?? []).find((track) => track.id === "fan-favorites");
  assert.equal(fan?.rating?.minimum_verified_ratings, RATING_MIN_PUBLIC);
  assert.equal(fan?.rating?.bayesian_smoothing?.m, BAYESIAN_SHRINKAGE_M);
  assert.equal(fan?.rating?.bayesian_smoothing?.C, 3.0);
  assert.equal(fan?.rating?.recency_decay_half_life_months, DECAY_HALF_LIFE_MONTHS);
  assert.equal(fan?.rating?.visibility_default, DEFAULT_VISIBILITY_MODE);
  assert.deepEqual(fan?.rating?.verification, ["Verified Colorado Startups account", "Cloudflare Turnstile"]);
  assert.deepEqual(
    fan?.rating?.tiers?.map((tier) => ({
      id: tier.id,
      label: tier.label,
      mascot: tier.mascot,
      min: tier.min,
      max: tier.max,
      publicDefault: tier.public_default,
    })),
    RATING_TIERS,
  );

  const legacyRubric = structuredClone(rubric);
  const legacyFan = (legacyRubric.tracks ?? []).find((track) => track.id === "fan-favorites");
  if (!legacyFan?.rating) throw new Error("expected fan-favorites rating");
  legacyFan.rating.verification = ["Cloudflare Turnstile", "1-click email verification"];
  assert.ok(validateRubric(legacyRubric).some((finding) => finding.includes("rating.verification")));
});

test("test_bayesian_smoothing_math", () => {
  assert.ok(Math.abs(bayesianScore(10, 4.0, 3.0, 10) - 3.5) < 1e-9);
  assert.ok(Math.abs(bayesianScore(0, 5.0, 3.2, 10) - 3.2) < 1e-9);
  const expected = (100 / 110) * 4.0 + (10 / 110) * 3.0;
  assert.ok(Math.abs(bayesianScore(100, 4.0, 3.0, 10) - expected) < 1e-9);
  assert.ok(bayesianScore(100, 4.0, 3.0, 10) > bayesianScore(1, 4.0, 3.0, 10));
  assert.throws(() => bayesianScore(1, 4.0, 3.0, 0), /positive/);
});

test("test_company_id_must_match_filename", () => {
  const text = companyText("sample", "sample.example.com");
  const [data, errors] = parseCompanyYaml(text, "other.yaml");
  assert.deepEqual(errors, []);
  const findings = validateCompany(data, "other.yaml");
  assert.ok(findings.some((finding) => finding.includes("id must match")));
});

test("test_description_period_guard", () => {
  const text = companyText("sample", "sample.example.com").replace(
    "Builds sample software.",
    "Builds sample software",
  );
  const [data, errors] = parseCompanyYaml(text, "sample.yaml");
  assert.deepEqual(errors, []);
  const findings = validateCompany(data, "sample.yaml");
  assert.ok(findings.some((finding) => finding.includes("period")));
});

test("test_unknown_edition_company_rejected", () => {
  const edition: EditionRecord = {
    id: "test",
    title: "Test",
    kind: "honorees",
    published: "2026-01-01",
    summary: "A test.",
    method: "A test method.",
    entries: [{ company: "missing", group: "Overall" }],
  };
  const findings = validateEdition(edition, "test.yaml", new Set(["sample"]));
  assert.ok(findings.some((finding) => finding.includes("unknown company")));
});

test("test_seed_matches_rubric_and_starts_empty", () => {
  const rubric = loadJson<RubricDoc>(path.join(ROOT, "rubric", "tracks.json"));
  const seed = loadJson<SeedDoc>(path.join(ROOT, "data", "fan-favorites", "2026-seed.json"));
  assert.deepEqual(validateSeed(seed, rubric), []);
  assert.deepEqual(seed.entries, []);
  assert.equal(seed.status, "collecting");
  assert.equal(seed.min_ratings, 5);

  const rawCriteria = Array.isArray(seed.criteria)
    ? (seed.criteria as Array<{ id: string; label: string; weight: number; low_anchor?: string; high_anchor?: string }>)
    : [];
  const reorderedKeysSeed: SeedDoc = {
    ...seed,
    criteria: rawCriteria.map((item) => ({
      weight: item.weight,
      label: item.label,
      id: item.id,
      ...(item.low_anchor !== undefined ? { low_anchor: item.low_anchor } : {}),
      ...(item.high_anchor !== undefined ? { high_anchor: item.high_anchor } : {}),
    })),
  };
  assert.deepEqual(validateSeed(reorderedKeysSeed, rubric), []);

  const reorderedItemsSeed: SeedDoc = {
    ...seed,
    criteria: [...rawCriteria].reverse(),
  };
  assert.ok(validateSeed(reorderedItemsSeed, rubric).some((finding) => finding.includes("criteria must match")));

  const changedValueSeed: SeedDoc = {
    ...seed,
    criteria: rawCriteria.map((item, idx) => (idx === 0 ? { ...item, weight: 0.21 } : item)),
  };
  assert.ok(validateSeed(changedValueSeed, rubric).some((finding) => finding.includes("criteria must match")));
});

test("test_dist_bundles_are_current", () => {
  const [payload, stats, findings] = validateTree(ROOT);
  findings.push(...writeOrCheck(ROOT, payload, stats, true));
  assert.deepEqual(findings, []);

  withTempDir((tmpDir) => {
    makeMinimalTree(tmpDir, false);
    const [minPayload, minStats, minFindings] = validateTree(tmpDir);
    assert.deepEqual(minFindings, []);
    fs.mkdirSync(path.join(tmpDir, "dist"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "dist", "startups.json"),
      canonicalJson(minPayload).replace(/\n/g, "\r\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmpDir, "dist", "stats.json"),
      canonicalJson(minStats).replace(/\n/g, "\r\n"),
      "utf8",
    );
    assert.deepEqual(writeOrCheck(tmpDir, minPayload, minStats, true), []);

    fs.writeFileSync(
      path.join(tmpDir, "dist", "startups.json"),
      `\uFEFF${canonicalJson(minPayload)}`,
      "utf8",
    );
    const bomFindings = writeOrCheck(tmpDir, minPayload, minStats, true);
    assert.equal(bomFindings.length, 1);
    assert.ok(bomFindings[0]?.includes("dist/startups.json: stale"));
  });
});

test("test_payload_shape_for_mcp", () => {
  const [payload, , findings] = validateTree(ROOT);
  assert.deepEqual(findings, []);
  assert.ok(Array.isArray(payload.companies));
  assert.ok(Array.isArray(payload.tracks));
  assert.ok(payload.fan_favorites !== undefined);
  const first = payload.companies[0];
  assert.ok(first !== undefined);
  for (const key of [
    "id",
    "name",
    "website",
    "website_host",
    "hq_city",
    "sector",
    "description",
    "sources",
    "edition_groups",
    "claim_url",
  ]) {
    assert.ok(Object.hasOwn(first, key), key);
  }
  assert.equal(
    first.claim_url,
    `https://coloradostartups.org/account/?claim=startup&target=${encodeURIComponent(String(first.id))}#claims`,
  );
  assert.equal(payload.latest_edition_status, "unranked honorees");
  assert.ok(payload.april_verified_edition.includes("will rank companies"));
  assert.ok(payload.april_verified_edition.includes("$220,000/yr"));
  assert.ok(payload.april_verified_edition.includes("cash compensation"));
  assert.equal(payload.april_verified_edition.includes("Revenue + Fundraised Amount + Costs"), false);
});

test("test_forbidden_terms_detector", () => {
  const prohibited = "vo" + "te";
  const otherProhibited = "ball" + "ot";
  assert.ok(FORBIDDEN_WORDS.test(prohibited));
  assert.ok(FORBIDDEN_WORDS.test(otherProhibited));
  assert.equal(FORBIDDEN_WORDS.test("rate rating rater nominate favorite"), false);
});

test("test_colorado_abbreviation_detector", () => {
  const abbreviation = "C" + "O";
  const findings = textFindings(`Denver, ${abbreviation}\n`, "x.md");
  assert.ok(findings.some((finding) => finding.includes("Colorado")));
  assert.deepEqual(textFindings("Denver, Colorado\n", "x.md"), []);
  assert.ok(COLORADO_ABBREVIATION.test(`Denver, ${abbreviation}`));
});

interface ServerRegistryDoc {
  name: string;
  title: string;
  version: string;
  description: string;
  repository: { url: string; source: string };
  remotes: Array<{ type: string; url: string }>;
}

test("test_server_registry_metadata", () => {
  const server = loadJson<ServerRegistryDoc>(path.join(ROOT, "server.json"));
  assert.equal(server.name, "io.github.Colorado-Startups/ascendus");
  assert.equal(server.title, "Ascendus by Colorado Startups");
  assert.equal(server.version, "1.0.1");
  assert.ok(server.description.length <= 100);
  assert.ok(server.description.includes("AI-powered Hero Agent run by Colorado Startups"));
  assert.equal(server.repository.url, "https://github.com/Colorado-Startups/startup-leaderboard");
  assert.equal(server.repository.source, "github");
  assert.equal(server.remotes[0]?.type, "streamable-http");
  assert.equal(server.remotes[0]?.url, "https://coloradostartups.org/mcp/ascendus");
});

test("test_plugin_metadata_has_no_email_keys", () => {
  const paths: readonly string[] = [
    path.join(ROOT, ".claude-plugin", "marketplace.json"),
    path.join(ROOT, "plugins", "ascendus", ".claude-plugin", "plugin.json"),
    path.join(ROOT, "plugins", "ascendus", ".mcp.json"),
  ];
  for (const filePath of paths) {
    assert.equal(collectKeys(loadJson(filePath)).has("email"), false, filePath);
  }
});

test("test_skill_discloses_agent_and_lists_five_tools", () => {
  const skill = fs.readFileSync(
    path.join(ROOT, "plugins", "ascendus", "skills", "ascendus", "SKILL.md"),
    "utf8",
  );
  assert.ok(skill.includes("Ascendus is an AI-powered Hero Agent run by Colorado Startups."));
  for (const tool of ["search_startups", "top_growth", "fan_favorites", "startup_profile", "sector_stats"]) {
    assert.ok(skill.includes(tool), tool);
  }
});

test("test_optional_geo_fields_parse_and_validate", () => {
  const geoYaml = [
    companyText("geo-sample", "example.com"),
    'address: "100 Example St, Boulder, Colorado 80302"',
    "lat: 40.015",
    "lon: -105.2705",
    'geo_source: "https://example.com/contact/"',
    "",
  ].join("\n");
  const [data, errors] = parseCompanyYaml(geoYaml, "geo-sample.yaml");
  assert.deepEqual(errors, []);
  assert.equal(data.lat, 40.015);
  assert.equal(data.lon, -105.2705);
  assert.deepEqual(validateCompany(data, "geo-sample.yaml"), []);

  const badLat = { ...data, lat: 95 };
  assert.ok(validateCompany(badLat, "geo-sample.yaml").some((f) => f.includes("lat must be")));

  const minMaxBoundary = { ...data, lat: -90, lon: 180 };
  assert.deepEqual(validateCompany(minMaxBoundary, "geo-sample.yaml"), []);

  const maxMinBoundary = { ...data, lat: 90, lon: -180 };
  assert.deepEqual(validateCompany(maxMinBoundary, "geo-sample.yaml"), []);

  const badLon = { ...data, lon: -190 };
  assert.ok(validateCompany(badLon, "geo-sample.yaml").some((f) => f.includes("lon must be")));

  const whitespaceAddr = { ...data, address: "   " };
  assert.ok(validateCompany(whitespaceAddr, "geo-sample.yaml").some((f) => f.includes("address must be")));

  const overlongAddr = { ...data, address: "1".repeat(201) };
  assert.ok(validateCompany(overlongAddr, "geo-sample.yaml").some((f) => f.includes("address must be")));

  const unpaired = { ...data };
  delete unpaired.lon;
  assert.ok(validateCompany(unpaired, "geo-sample.yaml").some((f) => f.includes("lat and lon must appear together")));

  const lonWithoutLat = { ...data };
  delete lonWithoutLat.lat;
  assert.ok(validateCompany(lonWithoutLat, "geo-sample.yaml").some((f) => f.includes("lat and lon must appear together")));

  const invalidPortSource = { ...data, geo_source: "https://example.com:99999/contact/" };
  assert.ok(validateCompany(invalidPortSource, "geo-sample.yaml").some((f) => f.includes("geo_source has an invalid port")));

  const bannedSource = { ...data, geo_source: "https://www.crunchbase.com/organization/example" };
  assert.ok(validateCompany(bannedSource, "geo-sample.yaml").some((f) => f.includes("geo_source uses banned aggregator host")));

  const publicGeo = { ...data, geo_source: "https://www.sbir.gov/node/2384725" };
  assert.deepEqual(validateCompany(publicGeo, "geo-sample.yaml"), []);

  const publicInSources = { ...data, sources: ["https://www.sbir.gov/node/2384725"] };
  assert.ok(validateCompany(publicInSources, "geo-sample.yaml").some((f) => f.includes("source 1 must be first-party")));

  const offDomain = { ...data, geo_source: "https://other.invalid/contact/" };
  assert.ok(validateCompany(offDomain, "geo-sample.yaml").some((f) => f.includes("geo_source must be first-party")));
});

test("test_optional_entity_kind_validates", () => {
  const [data, errors] = parseCompanyYaml(companyText("kind-sample", "example.com"), "kind-sample.yaml");
  assert.deepEqual(errors, []);
  for (const valid of ["organization", "individual"]) {
    assert.deepEqual(validateCompany({ ...data, entity_kind: valid }, "kind-sample.yaml"), [], valid);
  }
  for (const invalid of ["nonprofit", "Organization", 123, true, null]) {
    assert.ok(
      validateCompany({ ...data, entity_kind: invalid }, "kind-sample.yaml").some((f) =>
        f.includes("entity_kind must be one of"),
      ),
      String(invalid),
    );
  }
});

test("test_wiki_files_are_current_and_complete", () => {
  assert.deepEqual(writeOrCheckWiki(ROOT, true), []);
  const lock = loadJson<ProductLock>(path.join(ROOT, "product.lock"));
  const shortCommit = lock.commit.slice(0, 7);

  for (const name of ["Home.md", "_Sidebar.md", "Dual-Pillar-Scoring.md", "Ascendus-MCP.md"]) {
    const filePath = path.join(ROOT, "docs", "wiki", name);
    assert.ok(fs.existsSync(filePath), `missing wiki file: ${name}`);
    const content = fs.readFileSync(filePath, "utf8");
    if (name !== "_Sidebar.md") {
      assert.ok(content.includes("Ascendus is a Hero Agent run by Colorado Startups. It is read-only, powered by AI, can make mistakes, and answers only from Colorado Startup Leaderboard data."), name);
    }
    assert.ok(!/3-year/i.test(content), `stale 3-year wording in ${name}`);
    assert.ok(
      !content.includes("Revenue + Fundraised Amount + Costs"),
      `stale economic activity wording in ${name}`,
    );
  }

  const dualPillar = fs.readFileSync(path.join(ROOT, "docs", "wiki", "Dual-Pillar-Scoring.md"), "utf8");
  for (const token of ["$220,000/yr", "1-4", "150-plus", "cash-comp", "< 50 FTE", ">= 50 FTE"]) {
    assert.ok(dualPillar.includes(token), `Dual-Pillar-Scoring.md missing ${token}`);
  }

  const home = fs.readFileSync(path.join(ROOT, "docs", "wiki", "Home.md"), "utf8");
  assert.ok(home.includes("115"));
  assert.ok(home.includes(shortCommit));
});

test("test_wiki_generator_is_deterministic_and_detects_staleness", () => {
  withTempDir((tmpDir) => {
    fs.mkdirSync(path.join(tmpDir, "dist"), { recursive: true });
    fs.copyFileSync(path.join(ROOT, "dist", "startups.json"), path.join(tmpDir, "dist", "startups.json"));
    fs.copyFileSync(path.join(ROOT, "dist", "stats.json"), path.join(tmpDir, "dist", "stats.json"));
    fs.copyFileSync(path.join(ROOT, "product.lock"), path.join(tmpDir, "product.lock"));

    assert.deepEqual(writeOrCheckWiki(tmpDir, false), []);
    const firstHome = fs.readFileSync(path.join(tmpDir, "docs", "wiki", "Home.md"), "utf8");
    const firstSidebar = fs.readFileSync(path.join(tmpDir, "docs", "wiki", "_Sidebar.md"), "utf8");

    assert.deepEqual(writeOrCheckWiki(tmpDir, false), []);
    assert.equal(fs.readFileSync(path.join(tmpDir, "docs", "wiki", "Home.md"), "utf8"), firstHome);
    assert.equal(fs.readFileSync(path.join(tmpDir, "docs", "wiki", "_Sidebar.md"), "utf8"), firstSidebar);
    assert.deepEqual(writeOrCheckWiki(tmpDir, true), []);

    fs.writeFileSync(path.join(tmpDir, "docs", "wiki", "Home.md"), `${firstHome}drift\n`, "utf8");
    const staleHome = writeOrCheckWiki(tmpDir, true);
    assert.equal(staleHome.length, 1);
    assert.ok(staleHome[0]?.includes("docs/wiki/Home.md: stale"));

    fs.writeFileSync(path.join(tmpDir, "docs", "wiki", "Home.md"), firstHome, "utf8");
    fs.writeFileSync(path.join(tmpDir, "docs", "wiki", "_Sidebar.md"), `${firstSidebar}drift\n`, "utf8");
    const staleSidebar = writeOrCheckWiki(tmpDir, true);
    assert.equal(staleSidebar.length, 1);
    assert.ok(staleSidebar[0]?.includes("docs/wiki/_Sidebar.md: stale"));
  });
});
