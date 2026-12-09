#!/usr/bin/env python3
"""Validate the Leaderboard data and build the public JSON bundles.

  python3 -I scripts/validate_and_build.py              validate and write dist/startups.json and dist/stats.json
  python3 -I scripts/validate_and_build.py --check      validate and require the dist files to be current
  python3 -I scripts/validate_and_build.py --self-test  run fixture and scoring self-tests

The script uses only the Python standard library. The YAML subset it reads is the repository's data contract:
flat company maps, a string list under sources, flat notes, and edition entries as small maps.
"""
import json
import os
import re
import sys
import tempfile
import urllib.parse
from decimal import Decimal

REQUIRED_COMPANY_KEYS = {"id", "name", "website", "hq_city", "sector", "description", "sources"}
OPTIONAL_COMPANY_KEYS = {"founded_year", "corridor"}
CORRIDOR_SLUGS = (
    "photon-mountain",
    "space-peak",
    "fusion-canyon",
    "genome-basin",
    "aero-plateau",
    "therma-mesa",
    "elsewhere",
)
BANNED_SOURCE_HOSTS = {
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
}
PRESS_RELEASE_HOSTS = {
    "accesswire.com",
    "businesswire.com",
    "einpresswire.com",
    "globenewswire.com",
    "newswire.com",
    "prnewswire.com",
    "prweb.com",
}
CURATED_PRESS_RELEASE_URLS = {"https://www.mhi.com/news/241015.html"}
FORBIDDEN_TERMS = [
    "vo" + "te",
    "vo" + "tes",
    "vo" + "ting",
    "vo" + "ter",
    "vo" + "ters",
    "ball" + "ot",
    "ball" + "ots",
]
FORBIDDEN_WORDS = re.compile(r"\b(" + "|".join(FORBIDDEN_TERMS) + r")\b", re.IGNORECASE)
COLORADO_ABBREVIATION = re.compile(r"\b" + "C" + "O" + r"\b")
DASHES = ("\u2014", "\u2013")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
KEY_VALUE = re.compile(r"^([A-Za-z0-9_-]+):\s*(.*)$")
EXPECTED_CRITERIA = [
    "product_innovation",
    "customer_traction",
    "founder_grit",
    "colorado_impact",
    "team_culture",
    "market_ambition",
    "momentum",
]
EXPECTED_WEIGHTS = [Decimal("0.20"), Decimal("0.20"), Decimal("0.15"), Decimal("0.15"), Decimal("0.10"), Decimal("0.10"), Decimal("0.10")]
RANKING_KEYS = {"rank", "position", "place", "order", "score"}


class ValidationError(Exception):
    """One or more data findings."""


def yaml_scalar(raw):
    """Read the scalar forms used by this repository's YAML files."""
    value = raw.strip()
    if len(value) >= 2 and value[0] == value[-1] == '"':
        try:
            return json.loads(value)
        except ValueError:
            return value[1:-1]
    if len(value) >= 2 and value[0] == value[-1] == "'":
        return value[1:-1].replace("''", "'")
    if re.fullmatch(r"-?\d+", value):
        return int(value)
    if value.lower() == "true":
        return True
    if value.lower() == "false":
        return False
    return value


def parse_company_yaml(text, path):
    """Parse one company file and return (data, structural errors)."""
    data = {}
    errors = []
    current_list = None
    seen = set()
    for number, line in enumerate(text.splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if "\t" in line:
            errors.append(f"{path}:{number}: tabs are not valid indentation")
            continue
        if line.startswith("  - "):
            if current_list != "sources":
                errors.append(f"{path}:{number}: a list item is outside sources")
                continue
            data.setdefault("sources", []).append(yaml_scalar(line[4:]))
            continue
        if line.startswith(" "):
            errors.append(f"{path}:{number}: unexpected indentation")
            continue
        match = KEY_VALUE.match(line)
        if not match:
            errors.append(f"{path}:{number}: expected key: value")
            continue
        key, raw = match.groups()
        if key in seen:
            errors.append(f"{path}:{number}: duplicate key {key}")
        seen.add(key)
        current_list = None
        if raw == "":
            if key == "sources":
                data[key] = []
                current_list = key
            else:
                data[key] = ""
        else:
            data[key] = yaml_scalar(raw)
    return data, errors


def parse_edition_yaml(text, path):
    """Parse one edition file and return (data, structural errors)."""
    data = {"entries": []}
    errors = []
    in_entries = False
    current = None
    seen = set()
    for number, line in enumerate(text.splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if "\t" in line:
            errors.append(f"{path}:{number}: tabs are not valid indentation")
            continue
        if line.startswith("  - "):
            if not in_entries:
                errors.append(f"{path}:{number}: a list item is outside entries")
                continue
            current = {}
            data["entries"].append(current)
            rest = line[4:].strip()
            if rest:
                match = KEY_VALUE.match(rest)
                if not match:
                    errors.append(f"{path}:{number}: expected an inline entry key")
                else:
                    key, raw = match.groups()
                    current[key] = yaml_scalar(raw)
            continue
        if line.startswith("    "):
            if not in_entries or current is None:
                errors.append(f"{path}:{number}: entry detail without an entry")
                continue
            match = KEY_VALUE.match(line.strip())
            if not match:
                errors.append(f"{path}:{number}: expected key: value in entry")
                continue
            key, raw = match.groups()
            if key in current:
                errors.append(f"{path}:{number}: duplicate entry key {key}")
            current[key] = yaml_scalar(raw)
            continue
        if line.startswith(" "):
            errors.append(f"{path}:{number}: unexpected indentation")
            continue
        match = KEY_VALUE.match(line)
        if not match:
            errors.append(f"{path}:{number}: expected key: value")
            continue
        key, raw = match.groups()
        if key in seen:
            errors.append(f"{path}:{number}: duplicate key {key}")
        seen.add(key)
        in_entries = key == "entries"
        if key != "entries":
            data[key] = yaml_scalar(raw)
    return data, errors


def parse_notes_yaml(text, path):
    """Parse the flat public notes map."""
    notes = {}
    errors = []
    for number, line in enumerate(text.splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if line.startswith(" "):
            errors.append(f"{path}:{number}: notes must stay flat")
            continue
        match = KEY_VALUE.match(line)
        if not match:
            errors.append(f"{path}:{number}: expected key: value")
            continue
        key, raw = match.groups()
        if key in notes:
            errors.append(f"{path}:{number}: duplicate note key {key}")
        notes[key] = yaml_scalar(raw)
    return notes, errors


def normalized_host(url):
    """A lowercase host without a port, leading www or trailing dot."""
    host = (urllib.parse.urlparse(url).hostname or "").lower().rstrip(".")
    if host.startswith("www."):
        host = host[4:]
    return host


def port_is_valid(parsed):
    """Read parsed.port so malformed or out-of-range ports become validation findings."""
    try:
        parsed.port
    except ValueError:
        return False
    return True


def host_is_or_is_under(host, domain):
    return host == domain or host.endswith("." + domain)


def text_findings(text, path):
    findings = []
    for number, line in enumerate(text.splitlines(), 1):
        if any(dash in line for dash in DASHES):
            findings.append(f"{path}:{number}: em and en dashes are not allowed")
        if FORBIDDEN_WORDS.search(line):
            findings.append(f"{path}:{number}: use rate, rating, rater or nominate")
        if COLORADO_ABBREVIATION.search(line):
            findings.append(f"{path}:{number}: write Colorado, not the postal abbreviation")
    return findings


def load_json(path, parse_float=None):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle, parse_float=parse_float)


def read_text(path):
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def validate_company(data, path):
    findings = []
    allowed = REQUIRED_COMPANY_KEYS | OPTIONAL_COMPANY_KEYS
    missing = sorted(REQUIRED_COMPANY_KEYS - set(data))
    unknown = sorted(set(data) - allowed)
    if missing:
        findings.append(f"{path}: missing required key(s): {', '.join(missing)}")
    if unknown:
        findings.append(f"{path}: unknown key(s): {', '.join(unknown)}")
    expected_id = os.path.splitext(os.path.basename(path))[0]
    if data.get("id") != expected_id:
        findings.append(f"{path}: id must match the filename, found {data.get('id')!r}, expected {expected_id!r}")
    for key in ("id", "name", "website", "hq_city", "sector", "description", "corridor"):
        if key in data and not isinstance(data[key], str):
            findings.append(f"{path}: {key} must be a string")
    corridor = data.get("corridor")
    if isinstance(corridor, str) and corridor not in CORRIDOR_SLUGS:
        findings.append(f"{path}: corridor must be one of: {', '.join(CORRIDOR_SLUGS)}")
    website = data.get("website", "")
    if isinstance(website, str):
        parsed = urllib.parse.urlparse(website)
        if parsed.scheme != "https" or not parsed.netloc:
            findings.append(f"{path}: website must be an https URL")
        elif not port_is_valid(parsed):
            findings.append(f"{path}: website has an invalid port")
    description = data.get("description", "")
    if isinstance(description, str) and not description.endswith("."):
        findings.append(f"{path}: description must end with a period")
    if "founded_year" in data:
        year = data["founded_year"]
        if not isinstance(year, int) or isinstance(year, bool) or not 1800 <= year <= 2100:
            findings.append(f"{path}: founded_year must be an integer from 1800 through 2100")
    sources = data.get("sources")
    if not isinstance(sources, list) or not sources:
        findings.append(f"{path}: sources must be a non-empty list")
    else:
        for index, source in enumerate(sources, 1):
            parsed_source = urllib.parse.urlparse(source) if isinstance(source, str) else None
            if parsed_source is None or parsed_source.scheme != "https":
                findings.append(f"{path}: source {index} must be an https URL")
                continue
            if not port_is_valid(parsed_source):
                findings.append(f"{path}: source {index} has an invalid port")
                continue
            host = normalized_host(source)
            banned = next((domain for domain in BANNED_SOURCE_HOSTS if host_is_or_is_under(host, domain)), None)
            if banned:
                findings.append(f"{path}: source {index} uses banned aggregator host {banned}")
            website_host = normalized_host(website) if isinstance(website, str) and urllib.parse.urlparse(website).scheme == "https" else ""
            first_party = bool(website_host) and host_is_or_is_under(host, website_host)
            source_path = urllib.parse.urlparse(source).path.lower()
            official_record = host == "sec.gov" or (host == "oedit.colorado.gov" and "/press-release/" in source_path)
            approved_publication = host in PRESS_RELEASE_HOSTS or official_record or source in CURATED_PRESS_RELEASE_URLS
            if not first_party and not approved_publication:
                findings.append(f"{path}: source {index} must be first-party, an approved press release or an official public record")
    return findings


def validate_edition(data, path, company_ids):
    findings = []
    for key in ("id", "title", "kind", "published", "summary", "method", "entries"):
        if key not in data:
            findings.append(f"{path}: missing required key {key}")
    if data.get("kind") not in {"honorees", "ranked"}:
        findings.append(f"{path}: kind must be honorees or ranked")
    published = data.get("published")
    if not isinstance(published, str) or not DATE.match(published):
        findings.append(f"{path}: published must use YYYY-MM-DD")
    entries = data.get("entries")
    if not isinstance(entries, list) or not entries:
        findings.append(f"{path}: entries must be a non-empty list")
        return findings
    seen_pairs = set()
    for index, entry in enumerate(entries, 1):
        where = f"{path}: entry {index}"
        if not isinstance(entry, dict):
            findings.append(f"{where}: must be a map")
            continue
        company = entry.get("company")
        if company not in company_ids:
            findings.append(f"{where}: unknown company {company!r}")
        group = entry.get("group")
        if not isinstance(group, str) or not group:
            findings.append(f"{where}: group must be a non-empty string")
        pair = (company, group)
        if pair in seen_pairs:
            findings.append(f"{where}: duplicate company and group pair")
        seen_pairs.add(pair)
        ranking_keys = sorted(set(entry) & RANKING_KEYS)
        allowed = {"company", "group", "rank"} | (RANKING_KEYS if data.get("kind") == "honorees" else set())
        unknown = sorted(set(entry) - allowed)
        if unknown:
            findings.append(f"{where}: unknown key(s): {', '.join(unknown)}")
        if data.get("kind") == "honorees" and ranking_keys:
            findings.append(f"{where}: honorees editions are unranked, so ranking fields are not allowed")
        if data.get("kind") == "ranked" and (not isinstance(entry.get("rank"), int) or isinstance(entry.get("rank"), bool)):
            findings.append(f"{where}: ranked editions need an integer rank")
    return findings


def validate_rubric(doc):
    findings = []
    tracks = doc.get("tracks")
    if not isinstance(tracks, list):
        return ["rubric/tracks.json: tracks must be a list"]
    by_id = {track.get("id"): track for track in tracks if isinstance(track, dict)}
    for track_id in ("revenue-growth", "funding-growth", "fan-favorites"):
        if track_id not in by_id:
            findings.append(f"rubric/tracks.json: missing track {track_id}")
    fan = by_id.get("fan-favorites", {})
    criteria = fan.get("criteria")
    if not isinstance(criteria, list) or len(criteria) != 7:
        findings.append("rubric/tracks.json: fan-favorites must define exactly 7 criteria")
    else:
        ids = [criterion.get("id") for criterion in criteria if isinstance(criterion, dict)]
        if ids != EXPECTED_CRITERIA:
            findings.append("rubric/tracks.json: criteria ids or order do not match the official rubric")
        raw_weights = [criterion.get("weight") for criterion in criteria if isinstance(criterion, dict)]
        weights = []
        for weight in raw_weights:
            if isinstance(weight, Decimal):
                weights.append(weight)
            elif isinstance(weight, (int, float)) and not isinstance(weight, bool):
                weights.append(Decimal(str(weight)))
        if len(weights) == 7:
            total = sum(weights, Decimal("0"))
            if total != Decimal("1.00"):
                findings.append(f"rubric/tracks.json: criteria weights sum to {total}, not 1.00")
            if weights != EXPECTED_WEIGHTS:
                findings.append("rubric/tracks.json: criteria weights do not match the official rubric")
        else:
            findings.append("rubric/tracks.json: every criterion weight must be numeric")
    rating = fan.get("rating", {}) if isinstance(fan, dict) else {}
    bayesian = rating.get("bayesian_smoothing", {}) if isinstance(rating, dict) else {}
    if rating.get("minimum_verified_ratings") != 10 or bayesian.get("m") != 10:
        findings.append("rubric/tracks.json: minimum verified ratings and Bayesian m must both be 10")
    if rating.get("scale_min") != 1 or rating.get("scale_max") != 5:
        findings.append("rubric/tracks.json: ratings must use a 1 to 5 scale")
    return findings


def validate_seed(doc, rubric):
    findings = []
    if doc.get("edition") != "2026-honorees":
        findings.append("data/fan-favorites/2026-seed.json: edition must be 2026-honorees")
    if doc.get("status") != "collecting":
        findings.append("data/fan-favorites/2026-seed.json: status must be collecting")
    if doc.get("min_ratings") != 10:
        findings.append("data/fan-favorites/2026-seed.json: min_ratings must be 10")
    if doc.get("entries") != []:
        findings.append("data/fan-favorites/2026-seed.json: the initial entries list must be empty")
    fan = next((track for track in rubric.get("tracks", []) if track.get("id") == "fan-favorites"), {})
    if doc.get("criteria") != fan.get("criteria"):
        findings.append("data/fan-favorites/2026-seed.json: criteria must match rubric/tracks.json")
    return findings


def bayesian_score(verified_count, company_mean, global_mean, minimum=10):
    """Score = (v/(v+m))*R + (m/(v+m))*C."""
    if minimum <= 0:
        raise ValueError("minimum must be positive")
    if verified_count < 0:
        raise ValueError("verified_count cannot be negative")
    return (verified_count / (verified_count + minimum)) * company_mean + (minimum / (verified_count + minimum)) * global_mean


def read_data(root):
    """Read every public data file, returning (payload, findings)."""
    findings = []
    companies = {}
    company_dir = os.path.join(root, "data", "companies")
    for name in sorted(os.listdir(company_dir)):
        if not name.endswith(".yaml"):
            continue
        path = os.path.join(company_dir, name)
        rel = os.path.relpath(path, root)
        text = read_text(path)
        findings += text_findings(text, rel)
        data, errors = parse_company_yaml(text, rel)
        findings += errors
        findings += validate_company(data, rel)
        if data.get("id") in companies:
            findings.append(f"{rel}: duplicate company id {data.get('id')!r}")
        companies[data.get("id", name[:-5])] = data

    hosts = {}
    for company in companies.values():
        website = company.get("website")
        if isinstance(website, str) and urllib.parse.urlparse(website).scheme == "https":
            host = normalized_host(website)
            hosts.setdefault(host, []).append(company.get("id"))
    for host, ids in sorted(hosts.items()):
        if len(ids) > 1:
            findings.append(f"data/companies: duplicate website host {host}: {', '.join(sorted(ids))}")

    editions = {}
    edition_dir = os.path.join(root, "data", "editions")
    for name in sorted(os.listdir(edition_dir)):
        if not name.endswith(".yaml"):
            continue
        path = os.path.join(edition_dir, name)
        rel = os.path.relpath(path, root)
        text = read_text(path)
        findings += text_findings(text, rel)
        data, errors = parse_edition_yaml(text, rel)
        findings += errors
        findings += validate_edition(data, rel, set(companies))
        edition_id = data.get("id", name[:-5])
        if edition_id in editions:
            findings.append(f"{rel}: duplicate edition id {edition_id!r}")
        else:
            editions[edition_id] = data

    notes_path = os.path.join(root, "data", "notes.yaml")
    notes_text = read_text(notes_path)
    findings += text_findings(notes_text, "data/notes.yaml")
    notes, errors = parse_notes_yaml(notes_text, "data/notes.yaml")
    findings += errors
    for company_id in sorted(notes):
        if company_id not in companies:
            findings.append(f"data/notes.yaml: unknown company {company_id!r}")

    rubric = load_json(os.path.join(root, "rubric", "tracks.json"), parse_float=Decimal)
    findings += validate_rubric(rubric)
    seed = load_json(os.path.join(root, "data", "fan-favorites", "2026-seed.json"), parse_float=Decimal)
    findings += validate_seed(seed, rubric)
    return {"companies": companies, "editions": editions, "notes": notes, "rubric": rubric, "fan_seed": seed}, findings


def json_ready(node):
    """Convert Decimal values in loaded JSON to floats for bundle output."""
    if isinstance(node, Decimal):
        return float(node)
    if isinstance(node, dict):
        return {key: json_ready(value) for key, value in node.items()}
    if isinstance(node, list):
        return [json_ready(value) for value in node]
    return node


def build_payload(data):
    groups = {}
    for edition in data["editions"].values():
        for entry in edition.get("entries", []):
            groups.setdefault(entry.get("company"), set()).add(entry.get("group"))
    companies = []
    for company_id in sorted(data["companies"]):
        company = dict(data["companies"][company_id])
        company["edition_groups"] = sorted(groups.get(company_id, []))
        company["website_host"] = normalized_host(company["website"])
        if company_id in data["notes"]:
            company["note"] = data["notes"][company_id]
        companies.append(company)
    editions = [data["editions"][key] for key in sorted(data["editions"])]
    fan_seed = json_ready(data["fan_seed"])
    return {
        "schema_version": 1,
        "dataset": "colorado-startup-leaderboard",
        "publisher": "Colorado Startups",
        "latest_edition": "2026-honorees",
        "latest_edition_status": "unranked honorees",
        "april_verified_edition": "The April verified edition will rank companies by 3-year revenue and funding growth.",
        "companies": companies,
        "editions": editions,
        "notes": data["notes"],
        "tracks": json_ready(data["rubric"].get("tracks", [])),
        "fan_favorites": fan_seed,
    }


def build_stats(data, payload):
    sector_counts = {}
    city_counts = {}
    source_count = 0
    founded_count = 0
    for company in payload["companies"]:
        sector_counts[company["sector"]] = sector_counts.get(company["sector"], 0) + 1
        city_counts[company["hq_city"]] = city_counts.get(company["hq_city"], 0) + 1
        source_count += len(company["sources"])
        founded_count += int("founded_year" in company)
    edition_entries = sum(len(edition.get("entries", [])) for edition in payload["editions"])
    listed = {entry.get("company") for edition in payload["editions"] for entry in edition.get("entries", [])}
    return {
        "schema_version": 1,
        "dataset": "colorado-startup-leaderboard",
        "companies": len(payload["companies"]),
        "companies_with_founded_year": founded_count,
        "editions": len(payload["editions"]),
        "edition_entries": edition_entries,
        "distinct_edition_companies": len(listed),
        "sources": source_count,
        "sectors": dict(sorted(sector_counts.items())),
        "headquarters": dict(sorted(city_counts.items())),
        "fan_favorite_entries": len(data["fan_seed"].get("entries", [])),
        "fan_favorite_status": data["fan_seed"].get("status"),
        "minimum_verified_ratings": data["fan_seed"].get("min_ratings"),
    }


def canonical_json(doc):
    return json.dumps(doc, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def validate_tree(root):
    data, findings = read_data(root)
    payload = build_payload(data)
    stats = build_stats(data, payload)
    return payload, stats, findings


def validate_and_maybe_write(root, check_only):
    """Validate first, and never overwrite dist when validation has findings."""
    payload, stats, findings = validate_tree(root)
    if check_only or not findings:
        findings += write_or_check(root, payload, stats, check_only=check_only)
    return payload, stats, findings


def write_or_check(root, payload, stats, check_only):
    outputs = {
        os.path.join(root, "dist", "startups.json"): canonical_json(payload),
        os.path.join(root, "dist", "stats.json"): canonical_json(stats),
    }
    findings = []
    for path, wanted in outputs.items():
        rel = os.path.relpath(path, root)
        if check_only:
            if not os.path.exists(path):
                findings.append(f"{rel}: missing; run scripts/validate_and_build.py")
            elif read_text(path) != wanted:
                findings.append(f"{rel}: stale; run scripts/validate_and_build.py")
        else:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(wanted)
    return findings


def self_test():
    """Small executable proof of the parser, guards and Bayesian helper."""
    bad = 0
    checks = []

    def record(name, ok, detail=""):
        checks.append((name, ok, detail))

    score = bayesian_score(10, 4.0, 3.0, 10)
    record("Bayesian midpoint", abs(score - 3.5) < 0.000001, f"score {score}")
    record("Bayesian zero ratings", abs(bayesian_score(0, 5.0, 3.2, 10) - 3.2) < 0.000001)
    record("Bayesian many ratings", abs(bayesian_score(100, 4.0, 3.0, 10) - (100 / 110 * 4.0 + 10 / 110 * 3.0)) < 0.000001)

    company_text = 'id: sample\nname: "Sample"\nwebsite: "https://sample.example.com"\nhq_city: "Denver"\nsector: "Software"\ndescription: "Builds sample software."\nsources:\n  - "https://sample.example.com"\n'
    parsed, errors = parse_company_yaml(company_text, "sample.yaml")
    record("company parser", not errors and parsed["id"] == "sample" and parsed["sources"] == ["https://sample.example.com"], str(errors))
    record("company validator clean", validate_company(parsed, "sample.yaml") == [])

    corridor_ok = True
    for slug in CORRIDOR_SLUGS:
        corridor_company = dict(parsed)
        corridor_company["corridor"] = slug
        corridor_ok = corridor_ok and validate_company(corridor_company, "sample.yaml") == []
    record("locked corridor slugs allowed", corridor_ok)
    unknown_corridor = dict(parsed)
    unknown_corridor["corridor"] = "front-range"
    record("unknown corridor rejection", any("corridor must be one of" in item for item in validate_company(unknown_corridor, "sample.yaml")))

    banned = dict(parsed)
    banned["sources"] = ["https://www.crunchbase.com/organization/sample"]
    record("banned source rejection", any("banned aggregator" in item for item in validate_company(banned, "sample.yaml")))

    duplicate = dict(parsed)
    duplicate["description"] = "Missing a period"
    record("period guard", any("period" in item for item in validate_company(duplicate, "sample.yaml")))

    edition_text = 'id: test\ntitle: "Test"\nkind: honorees\npublished: "2026-01-01"\nsummary: "A test."\nmethod: "A test method."\nentries:\n  - company: sample\n    rank: 1\n'
    edition, errors = parse_edition_yaml(edition_text, "test.yaml")
    record("unranked guard", any("unranked" in item for item in validate_edition(edition, "test.yaml", {"sample"})))

    for name, ok, detail in checks:
        bad += not ok
        print(f"validate self-test: {'ok   ' if ok else 'WRONG'} {name}" + ("" if ok else f" ({detail})"))
    print(f"validate self-test: {len(checks) - bad} of {len(checks)} cases behave")
    return 1 if bad else 0


def main(argv):
    if argv[1:] == ["--self-test"]:
        return self_test()
    if argv[1:] not in ([], ["--check"]):
        print(__doc__.split("\n\n")[1])
        return 2
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    check_only = argv[1:] == ["--check"]
    try:
        payload, stats, findings = validate_and_maybe_write(root, check_only)
    except (OSError, ValueError, KeyError) as error:
        print(f"validate: could not check: {error} (infrastructure, not a finding)")
        return 2
    for finding in findings:
        print(f"validate: {finding}")
    if findings:
        print(f"validate: {len(findings)} finding(s)")
        return 1
    action = "current" if argv[1:] == ["--check"] else "built"
    print(f"validate: clean; dist bundles {action} ({len(payload['companies'])} companies, {len(payload['editions'])} edition)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
