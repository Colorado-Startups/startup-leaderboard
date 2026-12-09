#!/usr/bin/env python3
"""Unit tests for the Leaderboard validator and bundle builder."""
import json
import os
import shutil
import sys
import tempfile
import unittest
from decimal import Decimal

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

import validate_and_build as vb  # noqa: E402


def company_text(company_id, host):
    return (
        f'id: {company_id}\n'
        f'name: "{company_id.title()}"\n'
        f'website: "https://{host}"\n'
        'hq_city: "Denver"\n'
        'sector: "Software"\n'
        'description: "Builds sample software."\n'
        'sources:\n'
        f'  - "https://{host}"\n'
    )


class LeaderboardTests(unittest.TestCase):
    def test_real_tree_validates(self):
        payload, stats, findings = vb.validate_tree(ROOT)
        self.assertEqual([], findings)
        self.assertEqual(115, len(payload["companies"]))
        self.assertEqual(115, stats["companies"])
        self.assertEqual(1, stats["editions"])
        self.assertGreaterEqual(stats["sources"], 115)

    def test_locked_corridor_slugs_are_allowed(self):
        expected = [
            "photon-mountain",
            "space-peak",
            "fusion-canyon",
            "genome-basin",
            "aero-plateau",
            "therma-mesa",
            "elsewhere",
        ]
        self.assertEqual(expected, list(vb.CORRIDOR_SLUGS))
        text = company_text("sample", "sample.example.com")
        data, errors = vb.parse_company_yaml(text, "sample.yaml")
        self.assertEqual([], errors)
        for slug in expected:
            data["corridor"] = slug
            self.assertEqual([], vb.validate_company(data, "sample.yaml"), slug)

    def test_unknown_corridor_is_rejected(self):
        text = company_text("sample", "sample.example.com")
        data, errors = vb.parse_company_yaml(text, "sample.yaml")
        self.assertEqual([], errors)
        data["corridor"] = "front-range"
        findings = vb.validate_company(data, "sample.yaml")
        self.assertTrue(any("corridor must be one of" in finding for finding in findings))

    def test_corridor_lineup_is_synced_across_public_surfaces(self):
        slugs = list(vb.CORRIDOR_SLUGS)
        domains = [
            "photonmountain.co",
            "spacepeak.co",
            "fusioncanyon.co",
            "genomebasin.co",
            "aeroplateau.co",
            "thermamesa.co",
        ]
        paths = [
            os.path.join(ROOT, "README.md"),
            os.path.join(ROOT, "mcp", "stdio-server.mjs"),
            os.path.join(ROOT, "plugins", "ascendus", "skills", "ascendus", "SKILL.md"),
            os.path.join(ROOT, ".github", "ISSUE_TEMPLATE", "submit-startup.yml"),
        ]
        for path in paths:
            with open(path, encoding="utf-8") as handle:
                text = handle.read()
            for slug in slugs:
                self.assertIn(slug, text, f"{path}: {slug}")
            for domain in domains:
                self.assertIn(domain, text, f"{path}: {domain}")

    def test_banned_source_rejection(self):
        text = company_text("sample", "sample.example.com")
        data, errors = vb.parse_company_yaml(text, "sample.yaml")
        self.assertEqual([], errors)
        for host in sorted(vb.BANNED_SOURCE_HOSTS):
            data["sources"] = [f"https://www.{host}/company/sample"]
            findings = vb.validate_company(data, "sample.yaml")
            self.assertTrue(any("banned aggregator" in finding for finding in findings), host)

    def test_source_policy_rejects_news_articles_and_accepts_press_records(self):
        text = company_text("sample", "sample.example.com")
        data, errors = vb.parse_company_yaml(text, "sample.yaml")
        self.assertEqual([], errors)
        data["sources"] = ["https://news.example.net/articles/sample-profile"]
        findings = vb.validate_company(data, "sample.yaml")
        self.assertTrue(any("must be first-party" in finding for finding in findings))
        data["sources"] = [
            "https://sample.example.com/news/sample-release",
            "https://www.prnewswire.com/news-releases/sample-release-000000000.html",
            "https://www.sec.gov/Archives/edgar/data/0000000000/000000000000000000/formd.htm",
        ]
        self.assertEqual([], vb.validate_company(data, "sample.yaml"))

    def test_unranked_honorees_guard(self):
        edition = {
            "id": "test",
            "title": "Test",
            "kind": "honorees",
            "published": "2026-01-01",
            "summary": "A test.",
            "method": "A test method.",
            "entries": [{"company": "sample", "group": "Overall", "rank": 1}],
        }
        findings = vb.validate_edition(edition, "test.yaml", {"sample"})
        self.assertTrue(any("unranked" in finding for finding in findings))

    def test_ranked_edition_requires_integer_rank(self):
        edition = {
            "id": "test",
            "title": "Test",
            "kind": "ranked",
            "published": "2026-01-01",
            "summary": "A test.",
            "method": "A test method.",
            "entries": [{"company": "sample", "group": "Overall", "rank": "1"}],
        }
        findings = vb.validate_edition(edition, "test.yaml", {"sample"})
        self.assertTrue(any("integer rank" in finding for finding in findings))

    def test_duplicate_website_host_rejection(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.make_minimal_tree(tmp, duplicate_hosts=True)
            _, findings = vb.read_data(tmp)
        self.assertTrue(any("duplicate website host" in finding for finding in findings))

    def test_minimal_tree_without_duplicate_hosts_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.make_minimal_tree(tmp, duplicate_hosts=False)
            _, findings = vb.read_data(tmp)
        self.assertEqual([], findings)

    def test_duplicate_edition_id_rejection(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.make_minimal_tree(tmp, duplicate_hosts=False)
            duplicate_edition = (
                'id: test\n'
                'title: "Copied test"\n'
                'kind: honorees\n'
                'published: "2026-01-02"\n'
                'summary: "A copied test."\n'
                'method: "A copied test method."\n'
                'entries:\n'
                '  - company: first\n'
                '    group: Overall\n'
            )
            with open(os.path.join(tmp, "data", "editions", "copy.yaml"), "w", encoding="utf-8") as handle:
                handle.write(duplicate_edition)
            _, findings = vb.read_data(tmp)
        self.assertTrue(any("duplicate edition id" in finding for finding in findings))

    def test_explicit_443_host_normalization(self):
        self.assertEqual(vb.normalized_host("https://example.com"), vb.normalized_host("https://example.com:443"))
        self.assertEqual("example.com", vb.normalized_host("https://www.example.com:443"))
        text = company_text("sample", "sample.example.com")
        data, errors = vb.parse_company_yaml(text, "sample.yaml")
        self.assertEqual([], errors)
        data["website"] = "https://sample.example.com:443"
        data["sources"] = ["https://sample.example.com:443/news/sample-release"]
        self.assertEqual([], vb.validate_company(data, "sample.yaml"))

    def test_invalid_source_port_rejected(self):
        text = company_text("sample", "sample.example.com")
        data, errors = vb.parse_company_yaml(text, "sample.yaml")
        self.assertEqual([], errors)
        data["sources"] = ["https://sample.example.com:443x/news"]
        findings = vb.validate_company(data, "sample.yaml")
        self.assertTrue(any("invalid port" in finding for finding in findings))

    def test_validation_failure_does_not_overwrite_dist(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.make_minimal_tree(tmp, duplicate_hosts=False)
            company_path = os.path.join(tmp, "data", "companies", "first.yaml")
            with open(company_path, encoding="utf-8") as handle:
                text = handle.read()
            with open(company_path, "w", encoding="utf-8") as handle:
                handle.write(text.replace('description: "Builds sample software."', 'description: "Builds sample software"'))
            os.makedirs(os.path.join(tmp, "dist"))
            for name in ("startups.json", "stats.json"):
                with open(os.path.join(tmp, "dist", name), "w", encoding="utf-8") as handle:
                    handle.write('{"sentinel": true}\n')
            _, _, findings = vb.validate_and_maybe_write(tmp, check_only=False)
            self.assertTrue(any("period" in finding for finding in findings))
            for name in ("startups.json", "stats.json"):
                with open(os.path.join(tmp, "dist", name), encoding="utf-8") as handle:
                    self.assertEqual('{"sentinel": true}\n', handle.read())

    def test_seven_criteria_weights_sum_to_one(self):
        rubric = vb.load_json(os.path.join(ROOT, "rubric", "tracks.json"), parse_float=Decimal)
        fan = next(track for track in rubric["tracks"] if track["id"] == "fan-favorites")
        self.assertEqual(7, len(fan["criteria"]))
        self.assertEqual(vb.EXPECTED_CRITERIA, [item["id"] for item in fan["criteria"]])
        self.assertEqual(Decimal("1.00"), sum((item["weight"] for item in fan["criteria"]), Decimal("0")))
        self.assertEqual([], vb.validate_rubric(rubric))

    def test_wrong_weight_sum_rejected(self):
        rubric = vb.load_json(os.path.join(ROOT, "rubric", "tracks.json"), parse_float=Decimal)
        fan = next(track for track in rubric["tracks"] if track["id"] == "fan-favorites")
        fan["criteria"][0]["weight"] = Decimal("0.21")
        findings = vb.validate_rubric(rubric)
        self.assertTrue(any("not 1.00" in finding for finding in findings))

    def test_rubric_validator_accepts_ordinary_json_numbers(self):
        rubric = vb.load_json(os.path.join(ROOT, "rubric", "tracks.json"))
        self.assertEqual([], vb.validate_rubric(rubric))

    def test_bayesian_smoothing_math(self):
        self.assertAlmostEqual(3.5, vb.bayesian_score(10, 4.0, 3.0, 10))
        self.assertAlmostEqual(3.2, vb.bayesian_score(0, 5.0, 3.2, 10))
        expected = (100 / 110) * 4.0 + (10 / 110) * 3.0
        self.assertAlmostEqual(expected, vb.bayesian_score(100, 4.0, 3.0, 10))
        self.assertGreater(vb.bayesian_score(100, 4.0, 3.0, 10), vb.bayesian_score(1, 4.0, 3.0, 10))
        with self.assertRaises(ValueError):
            vb.bayesian_score(1, 4.0, 3.0, 0)

    def test_company_id_must_match_filename(self):
        text = company_text("sample", "sample.example.com")
        data, errors = vb.parse_company_yaml(text, "other.yaml")
        self.assertEqual([], errors)
        findings = vb.validate_company(data, "other.yaml")
        self.assertTrue(any("id must match" in finding for finding in findings))

    def test_description_period_guard(self):
        text = company_text("sample", "sample.example.com").replace("Builds sample software.", "Builds sample software")
        data, errors = vb.parse_company_yaml(text, "sample.yaml")
        self.assertEqual([], errors)
        findings = vb.validate_company(data, "sample.yaml")
        self.assertTrue(any("period" in finding for finding in findings))

    def test_unknown_edition_company_rejected(self):
        edition = {
            "id": "test",
            "title": "Test",
            "kind": "honorees",
            "published": "2026-01-01",
            "summary": "A test.",
            "method": "A test method.",
            "entries": [{"company": "missing", "group": "Overall"}],
        }
        findings = vb.validate_edition(edition, "test.yaml", {"sample"})
        self.assertTrue(any("unknown company" in finding for finding in findings))

    def test_seed_matches_rubric_and_starts_empty(self):
        rubric = vb.load_json(os.path.join(ROOT, "rubric", "tracks.json"), parse_float=Decimal)
        seed = vb.load_json(os.path.join(ROOT, "data", "fan-favorites", "2026-seed.json"), parse_float=Decimal)
        self.assertEqual([], vb.validate_seed(seed, rubric))
        self.assertEqual([], seed["entries"])
        self.assertEqual("collecting", seed["status"])

    def test_dist_bundles_are_current(self):
        payload, stats, findings = vb.validate_tree(ROOT)
        findings += vb.write_or_check(ROOT, payload, stats, check_only=True)
        self.assertEqual([], findings)

    def test_payload_shape_for_mcp(self):
        payload, _, findings = vb.validate_tree(ROOT)
        self.assertEqual([], findings)
        self.assertIn("companies", payload)
        self.assertIn("tracks", payload)
        self.assertIn("fan_favorites", payload)
        first = payload["companies"][0]
        for key in ("id", "name", "website", "website_host", "hq_city", "sector", "description", "sources", "edition_groups"):
            self.assertIn(key, first)
        self.assertEqual("unranked honorees", payload["latest_edition_status"])
        self.assertIn("will rank companies", payload["april_verified_edition"])

    def test_forbidden_terms_detector(self):
        prohibited = "vo" + "te"
        other_prohibited = "ball" + "ot"
        self.assertTrue(vb.FORBIDDEN_WORDS.search(prohibited))
        self.assertTrue(vb.FORBIDDEN_WORDS.search(other_prohibited))
        self.assertFalse(vb.FORBIDDEN_WORDS.search("rate rating rater nominate favorite"))

    def test_colorado_abbreviation_detector(self):
        abbreviation = "C" + "O"
        findings = vb.text_findings("Denver, " + abbreviation + "\n", "x.md")
        self.assertTrue(any("Colorado" in finding for finding in findings))
        self.assertEqual([], vb.text_findings("Denver, Colorado\n", "x.md"))

    def test_server_registry_metadata(self):
        server = vb.load_json(os.path.join(ROOT, "server.json"))
        self.assertEqual("io.github.Colorado-Startups/ascendus", server["name"])
        self.assertEqual("Ascendus by Colorado Startups", server["title"])
        self.assertEqual("1.0.0", server["version"])
        self.assertLessEqual(len(server["description"]), 100)
        self.assertIn("AI agent run by Colorado Startups", server["description"])
        self.assertEqual("https://github.com/Colorado-Startups/startup-leaderboard", server["repository"]["url"])
        self.assertEqual("github", server["repository"]["source"])
        self.assertEqual("streamable-http", server["remotes"][0]["type"])
        self.assertEqual("https://coloradostartups.org/mcp/ascendus", server["remotes"][0]["url"])

    def test_plugin_metadata_has_no_email_keys(self):
        paths = [
            os.path.join(ROOT, ".claude-plugin", "marketplace.json"),
            os.path.join(ROOT, "plugins", "ascendus", ".claude-plugin", "plugin.json"),
            os.path.join(ROOT, "plugins", "ascendus", ".mcp.json"),
        ]

        def keys(node):
            if isinstance(node, dict):
                return set(node) | {child for value in node.values() for child in keys(value)}
            if isinstance(node, list):
                return {child for value in node for child in keys(value)}
            return set()

        for path in paths:
            self.assertNotIn("email", keys(vb.load_json(path)), path)

    def test_skill_discloses_agent_and_lists_five_tools(self):
        with open(os.path.join(ROOT, "plugins", "ascendus", "skills", "ascendus", "SKILL.md"), encoding="utf-8") as handle:
            skill = handle.read()
        self.assertIn("Ascendus is an AI agent run by Colorado Startups.", skill)
        for tool in ("search_startups", "top_growth", "fan_favorites", "startup_profile", "sector_stats"):
            self.assertIn(tool, skill)

    def make_minimal_tree(self, tmp, duplicate_hosts):
        os.makedirs(os.path.join(tmp, "data", "companies"))
        os.makedirs(os.path.join(tmp, "data", "editions"))
        os.makedirs(os.path.join(tmp, "data", "fan-favorites"))
        os.makedirs(os.path.join(tmp, "rubric"))
        second_host = "duplicate.example.com" if duplicate_hosts else "second.example.com"
        files = {
            os.path.join(tmp, "data", "companies", "first.yaml"): company_text("first", "duplicate.example.com"),
            os.path.join(tmp, "data", "companies", "second.yaml"): company_text("second", second_host),
            os.path.join(tmp, "data", "editions", "test.yaml"): (
                'id: test\n'
                'title: "Test"\n'
                'kind: honorees\n'
                'published: "2026-01-01"\n'
                'summary: "A test."\n'
                'method: "A test method."\n'
                'entries:\n'
                '  - company: first\n'
                '    group: Overall\n'
                '  - company: second\n'
                '    group: Overall\n'
            ),
            os.path.join(tmp, "data", "notes.yaml"): "",
        }
        for path, text in files.items():
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(text)
        shutil.copy(os.path.join(ROOT, "rubric", "tracks.json"), os.path.join(tmp, "rubric", "tracks.json"))
        shutil.copy(os.path.join(ROOT, "data", "fan-favorites", "2026-seed.json"), os.path.join(tmp, "data", "fan-favorites", "2026-seed.json"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
