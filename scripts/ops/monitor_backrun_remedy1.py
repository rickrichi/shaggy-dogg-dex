"""Read-only Remedy #1 verification monitor (Trigger A: first submission; Trigger B: 12h check).

Inspects live mev-authority summary telemetry and optional remote journal tail without
modifying any production configuration, risk guards, or containers.
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone

SUMMARY_URL = "https://dex.lumsian.com/api/mev/arb/summary"
CORE_FIVE_FALLBACK = "flashbots,Titan,beaverbuild.org,Quasar,rsync"


def fetch_summary(url: str = SUMMARY_URL) -> dict:
    with urllib.request.urlopen(url, timeout=15) as resp:
        return json.load(resp)


def fetch_post_restart_journal(started_at: str, project: str, instance: str, zone: str) -> list[dict]:
    gcloud_bin = shutil.which("gcloud.cmd") or shutil.which("gcloud") or "gcloud"
    raw = subprocess.check_output(
        [
            gcloud_bin, "compute", "ssh", instance,
            f"--project={project}", f"--zone={zone}", "--quiet",
            "--command=docker exec mev-authority tail -n 5000 /app/data/arb-ethereum/arb-backrun.jsonl",
        ],
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    allowed_fields = (
        "t", "type", "hash", "opportunityId", "pair", "firstBlock", "lastBlock",
        "ok", "bundleHash", "builders", "buildersFallback", "relayMs", "sendMs", "error", "routing",
    )
    out: list[dict] = []
    for line in raw.splitlines():
        try:
            e = json.loads(line)
        except json.JSONDecodeError:
            continue
        if e.get("t", "") >= started_at and e.get("type") in ("backrun_bundle", "backrun_blind_bundle"):
            out.append({k: e[k] for k in allowed_fields if k in e})
    return out


def evaluate_triggers(summary: dict, journal_bundles: list[dict] | None = None, hours_threshold: float = 12.0) -> dict:
    started_at = summary.get("startedAt")
    updated_at = summary.get("updatedAt") or datetime.now(timezone.utc).isoformat()
    uptime_hours = 0.0
    if started_at and updated_at:
        t0 = datetime.fromisoformat(started_at.replace("Z", "+00:00"))
        t1 = datetime.fromisoformat(updated_at.replace("Z", "+00:00"))
        uptime_hours = round(max(0.0, (t1 - t0).total_seconds()) / 3600.0, 2)

    backrun = summary.get("backrun") or {}
    totals = backrun.get("sessionTotals") or {}
    exec_ = backrun.get("sessionExecution") or {}
    risk = backrun.get("risk") or {}
    miss = backrun.get("sessionMissAudit") or {}

    bundles_sent = int(totals.get("bundlesSent") or 0)
    worth_sending = int(totals.get("worthSending") or 0)
    trigger_a_fired = bundles_sent > 0 or bool(journal_bundles)
    trigger_b_fired = uptime_hours >= hours_threshold and worth_sending == 0

    fallbacks = [b for b in (journal_bundles or []) if b.get("buildersFallback")]
    accepted_scoped = [b for b in (journal_bundles or []) if b.get("ok") and b.get("builders") and not b.get("buildersFallback")]

    if trigger_a_fired:
        verdict = (
            "TRIGGER_A_FALLBACK_DETECTED: inspect buildersFallback and consider Core-5 fallback"
            if fallbacks
            else "TRIGGER_A_FIRST_SUBMISSION_VERIFIED: scoped builders accepted with zero fallback"
            if accepted_scoped
            else "TRIGGER_A_SUBMISSION_OBSERVED: inspect bundle entries"
        )
    elif trigger_b_fired:
        verdict = "TRIGGER_B_12H_ZERO_WORTH_SENDING: audit economic eligibility pipeline, not builder routing"
    else:
        verdict = "MONITORING_WAITING_FOR_FIRST_SUBMISSION"

    return {
        "checkedAt": datetime.now(timezone.utc).isoformat(),
        "startedAt": started_at,
        "uptimeHours": uptime_hours,
        "verdict": verdict,
        "triggerA": {
            "fired": trigger_a_fired,
            "bundlesSent": bundles_sent,
            "accepted": exec_.get("accepted", 0),
            "landed": exec_.get("landed", 0),
            "reverted": exec_.get("reverted", 0),
            "scopedAcceptedInJournal": len(accepted_scoped),
            "fallbacksInJournal": len(fallbacks),
            "recentBundles": (journal_bundles or [])[-5:],
        },
        "triggerB": {
            "fired": trigger_b_fired,
            "thresholdHours": hours_threshold,
            "profitableBeforeGas": totals.get("profitableBeforeGas", 0),
            "worthSending": worth_sending,
            "skippedBusy": totals.get("skippedBusy", 0),
        },
        "option1Protections": {
            "paused": risk.get("paused"),
            "dailyLossLimitWei": risk.get("dailyLossLimitWei"),
            "realizedLossWei": risk.get("realizedLossWei"),
            "maxConsecutiveFailures": risk.get("maxConsecutiveFailures"),
            "consecutiveFailures": risk.get("consecutiveFailures"),
        },
        "sessionMissAudit": miss,
        "documentedPrivacyFallback": CORE_FIVE_FALLBACK,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--with-journal", action="store_true", help="Also inspect recent mev-authority journal tail via SSH")
    parser.add_argument("--project", default="gen-lang-client-0684646719")
    parser.add_argument("--instance", default="market-data")
    parser.add_argument("--zone", default="us-central1-a")
    parser.add_argument("--hours-threshold", type=float, default=12.0)
    args = parser.parse_args()

    summary = fetch_summary()
    journal_bundles: list[dict] | None = None
    if args.with_journal and summary.get("startedAt"):
        journal_bundles = fetch_post_restart_journal(summary["startedAt"], args.project, args.instance, args.zone)

    report = evaluate_triggers(summary, journal_bundles, hours_threshold=args.hours_threshold)
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
