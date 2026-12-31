import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from latency_attribution_report import (
    DEFAULT_JOURNAL,
    RUNTIME_FILES,
    analyze_journal,
    classify_attribution,
    journal_provenance,
    parse_journal,
    parse_provenance,
    render_markdown,
    write_report,
)


class LatencyAttributionReportTest(unittest.TestCase):
    def test_three_attribution_categories_are_strict_and_never_invent_hashes(self):
        self.assertEqual(
            classify_attribution({"userTxHashes": ["0xabc"], "matchedBy": None}),
            "Transaction-identified",
        )
        self.assertEqual(
            classify_attribution({"userTxHashes": [], "matchedBy": "post-state"}),
            "Post-state-matched",
        )
        self.assertEqual(
            classify_attribution({"userTxHashes": [], "matchedBy": None}),
            "Unresolved",
        )

    def test_analyze_journal_correlates_stages_bid_lowering_and_renders_markdown(self):
        rows = [
            {
                "t": "2026-12-31T00:10:00.000Z",
                "type": "backrun",
                "hash": "0xh1",
                "opportunityId": "opp-1",
                "pair": "WETH/USDC",
                "simMs": 120.5,
            },
            {
                "t": "2026-12-31T00:10:00.550Z",
                "type": "backrun_plan",
                "hash": "0xh1",
                "opportunityId": "opp-1",
            },
            {
                "t": "2026-12-31T00:10:00.500Z",
                "type": "backrun_bid_lowered",
                "hash": "0xh1",
            },
            {
                "t": "2026-12-31T00:10:01.000Z",
                "type": "backrun_bundle",
                "hash": "0xh1",
                "opportunityId": "opp-1",
                "ok": True,
                "multihop": False,
                "submittedAt": 1798675800562.0,
                "relayMs": 430.0,
                "sendMs": 442.0,
                "revalidations": 0,
                "firstBlock": 101,
                "validatedAtBlock": 100,
                "feeReferenceBlock": 100,
                "builders": 14,
            },
            {
                "t": "2026-12-31T00:10:15.000Z",
                "type": "backrun_hint_kind",
                "hash": "0xh1",
                "opportunityId": "opp-1",
                "shape": "1tx:TSCL",
            },
            {
                "t": "2026-12-31T00:10:30.000Z",
                "type": "backrun_miss_audit",
                "hash": "0xh1",
                "opportunityId": "opp-1",
                "pair": "WETH/USDC",
                "userTxHashes": [],
                "matchedBy": "post-state",
                "sendLagMs": -1250,
                "outcome": "would_have_reverted",
            },
        ]
        summary = {
            "startedAt": "2026-12-31T00:04:02.000Z",
            "updatedAt": "2026-12-31T00:20:00.000Z",
            "backrun": {
                "sessionTotals": {"swapHints": 100, "skippedBusy": 10, "bundlesSent": 1},
                "hintLanding": {"opaqueSkips": 4},
                "risk": {"paused": False, "realizedLossWei": "0", "dailyLossLimitWei": "50000000000000000"},
                "sessionMevShareRouting": {
                    "measurementScope": "relay_config_acknowledgement_only",
                    "scopedAttempts": 1,
                    "scopedConfigAcknowledged": 1,
                    "fallbackCount": 0,
                    "confirmedInclusions": 0,
                },
            },
        }
        report = analyze_journal(rows, summary=summary)
        self.assertEqual(report["submissionCount"], 1)
        self.assertEqual(report["bidLoweredCount"], 1)
        self.assertEqual(report["attribution"], {"Post-state-matched": 1})
        self.assertEqual(report["stages"]["candToPlanMs"]["p50"], 550.0)
        self.assertEqual(report["stages"]["planToSubmitMs"]["p50"], 12.0)
        self.assertEqual(report["stages"]["relayMs"]["p50"], 430.0)

        md = render_markdown(report)
        self.assertIn("Post-state-matched", md)
        self.assertIn("opp-1", md)
        self.assertIn("550.0 ms", md)

    def test_each_run_writes_its_own_markdown_and_json_and_never_overwrites(self):
        report = analyze_journal([], provenance={"runtime": {"sha256": {RUNTIME_FILES[0]: "ab" * 32}}})
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "REPORT.md"
            report["generatedAt"] = "2026-12-31T00:54:31.522030Z"
            md, js = write_report(report, output)
            self.assertEqual((md.name, js.name), ("REPORT_20261231T005431Z.md", "REPORT_20261231T005431Z.json"))
            self.assertIn("ab" * 32, md.read_text(encoding="utf-8"))
            self.assertEqual(json.loads(js.read_text(encoding="utf-8")), report)
            with self.assertRaises(FileExistsError):
                write_report(report, output)
            report["generatedAt"] = "2026-12-31T00:54:32Z"
            write_report(report, output)
            self.assertEqual(len(list(Path(tmp).iterdir())), 4)

    def test_parse_provenance_reads_runtime_hashes_and_journal_size(self):
        def stat(path, size):
            return f"{path} {size} 8 81a4 0 0 801 1 1 0 0 1798675000 1798675384 1798675384 0 4096"

        lines = ["cid sha256:img 2026-12-31T00:03:55.200858541Z"]
        lines += [f"{str(i) * 64}  {p}" for i, p in enumerate(RUNTIME_FILES)]
        lines += [stat(p, 10) for p in RUNTIME_FILES] + [stat(DEFAULT_JOURNAL, 1320022239)]
        runtime, size = parse_provenance("\n".join(lines), DEFAULT_JOURNAL)
        self.assertEqual(size, 1320022239)
        self.assertEqual(runtime["sha256"], {p: str(i) * 64 for i, p in enumerate(RUNTIME_FILES)})
        self.assertEqual(runtime["modifiedAt"][RUNTIME_FILES[0]], "2026-12-31T00:03:04Z")
        with self.assertRaises(ValueError):
            parse_provenance("\n".join(lines[:-1]), DEFAULT_JOURNAL)

    def test_journal_range_is_hashed_and_reports_incomplete_coverage(self):
        raw = b'tial"}\n{"t":"2026-01-02"}\nnot json\n{"t":"2026-01-03"}\n{"t":"2026-0'
        rows, malformed = parse_journal(raw, start=100)
        self.assertEqual([r["t"] for r in rows], ["2026-01-02", "2026-01-03"])
        self.assertEqual(malformed, 1)
        prov = journal_provenance(raw, rows, malformed, "j", 100, "2026-01-01")
        self.assertEqual(prov["sha256"], hashlib.sha256(raw).hexdigest())
        self.assertEqual(prov["endByte"], 100 + len(raw))
        self.assertFalse(prov["coversFullWindow"])
        self.assertTrue(journal_provenance(raw, rows, malformed, "j", 100, "2026-01-03")["coversFullWindow"])
        self.assertTrue(journal_provenance(raw, rows, malformed, "j", 0, "2026-01-01")["coversFullWindow"])


if __name__ == "__main__":
    unittest.main()
