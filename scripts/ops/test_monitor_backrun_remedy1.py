import unittest

from monitor_backrun_remedy1 import CORE_FIVE_FALLBACK, evaluate_triggers


class Remedy1MonitorTest(unittest.TestCase):
    def _base_summary(self, *, started="2026-12-30T11:00:00.000Z", updated="2026-12-30T12:00:00.000Z", bundles=0, worth=0):
        return {
            "startedAt": started,
            "updatedAt": updated,
            "backrun": {
                "sessionTotals": {"bundlesSent": bundles, "worthSending": worth, "profitableBeforeGas": 50, "skippedBusy": 100},
                "sessionExecution": {"accepted": bundles, "landed": 0, "reverted": 0},
                "risk": {
                    "paused": False,
                    "dailyLossLimitWei": "50000000000000000",
                    "realizedLossWei": "0",
                    "maxConsecutiveFailures": 5,
                    "consecutiveFailures": 0,
                },
                "sessionMissAudit": {"total": 0, "outcomes": {}},
            },
        }

    def test_waiting_before_first_submission(self):
        rep = evaluate_triggers(self._base_summary(), [])
        self.assertFalse(rep["triggerA"]["fired"])
        self.assertFalse(rep["triggerB"]["fired"])
        self.assertEqual(rep["verdict"], "MONITORING_WAITING_FOR_FIRST_SUBMISSION")
        self.assertEqual(rep["documentedPrivacyFallback"], CORE_FIVE_FALLBACK)

    def test_trigger_a_verifies_scoped_acceptance_and_detects_fallback(self):
        ok_rep = evaluate_triggers(
            self._base_summary(bundles=1, worth=1),
            [{"ok": True, "builders": 14, "bundleHash": "0xaa", "relayMs": 110}],
        )
        self.assertTrue(ok_rep["triggerA"]["fired"])
        self.assertEqual(ok_rep["triggerA"]["scopedAcceptedInJournal"], 1)
        self.assertIn("TRIGGER_A_FIRST_SUBMISSION_VERIFIED", ok_rep["verdict"])

        fb_rep = evaluate_triggers(
            self._base_summary(bundles=1, worth=1),
            [{"ok": True, "buildersFallback": {"error": "unknown builder", "httpStatus": 400}}],
        )
        self.assertTrue(fb_rep["triggerA"]["fired"])
        self.assertEqual(fb_rep["triggerA"]["fallbacksInJournal"], 1)
        self.assertIn("TRIGGER_A_FALLBACK_DETECTED", fb_rep["verdict"])

    def test_trigger_b_fires_at_12h_with_zero_worth_sending(self):
        rep = evaluate_triggers(
            self._base_summary(started="2026-12-30T00:00:00.000Z", updated="2026-12-30T12:30:00.000Z", bundles=0, worth=0),
            [],
        )
        self.assertFalse(rep["triggerA"]["fired"])
        self.assertTrue(rep["triggerB"]["fired"])
        self.assertIn("TRIGGER_B_12H_ZERO_WORTH_SENDING", rep["verdict"])


if __name__ == "__main__":
    unittest.main()
