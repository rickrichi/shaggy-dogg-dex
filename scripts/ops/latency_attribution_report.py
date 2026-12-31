#!/usr/bin/env python3
"""Read-only GCE journal/API collector that writes a per-stage latency & attribution report.

Reads live post-restart rows from `/app/data/arb-ethereum/arb-backrun.jsonl` and
`https://dex.lumsian.com/api/mev/arb/summary` without modifying production, and writes
a Markdown report plus a JSON snapshot to disk. Every run gets its own UTC-stamped file
pair, so earlier baselines are never overwritten. Each report records the SHA-256 of the
production bundles and of the exact journal byte range it was computed from.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shlex
import shutil
import subprocess
import sys
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_SUMMARY_URL = "https://dex.lumsian.com/api/mev/arb/summary"
DEFAULT_PROJECT = "gen-lang-client-0684646719"
DEFAULT_ZONE = "us-central1-a"
DEFAULT_HOST = "market-data"
DEFAULT_CONTAINER = "mev-authority"
DEFAULT_JOURNAL = "/app/data/arb-ethereum/arb-backrun.jsonl"
RUNTIME_FILES = ("/app/services/arb/dist/arb.mjs", "/app/services/arb/dist/arb-worker.mjs")
DEFAULT_TAIL_BYTES = 32 * 1024 * 1024
DEFAULT_REPORT_PATH = (
    Path(__file__).resolve().parents[2] / "research" / "operations" / "REMEDY2_LATENCY_ATTRIBUTION_REPORT.md"
)


def parse_iso_ms(ts: str | None) -> float | None:
    if not ts or not isinstance(ts, str):
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp() * 1000.0
    except ValueError:
        return None


def pct_stats(values: list[float]) -> dict[str, Any]:
    clean = sorted(v for v in values if v is not None)
    if not clean:
        return {"n": 0, "min": None, "p50": None, "p95": None, "max": None}
    n = len(clean)
    return {
        "n": n,
        "min": round(clean[0], 1),
        "p50": round(clean[n // 2], 1),
        "p95": round(clean[min(n - 1, int(n * 0.95))], 1),
        "max": round(clean[-1], 1),
    }


def classify_attribution(audit: dict[str, Any]) -> str:
    """Three explicit attribution categories; never invents hashes or overclaims state matches."""
    user_txs = audit.get("userTxHashes") or []
    if isinstance(user_txs, list) and len(user_txs) > 0:
        return "Transaction-identified"
    if audit.get("matchedBy") == "post-state":
        return "Post-state-matched"
    return "Unresolved"


def analyze_journal(
    rows: list[dict[str, Any]],
    summary: dict[str, Any] | None = None,
    since: str | None = None,
    provenance: dict[str, Any] | None = None,
) -> dict[str, Any]:
    cutoff = since or (summary.get("startedAt") if isinstance(summary, dict) else None) or ""
    filtered = [r for r in rows if (r.get("t") or "") >= cutoff]

    by_opp: dict[str, dict[str, dict[str, Any]]] = {}
    by_hash_lowered: dict[str, list[dict[str, Any]]] = {}
    for r in filtered:
        opp = r.get("opportunityId")
        tp = r.get("type")
        if isinstance(opp, str) and isinstance(tp, str):
            by_opp.setdefault(opp, {})[tp] = r
        h = r.get("hash")
        if isinstance(h, str) and tp == "backrun_bid_lowered":
            by_hash_lowered.setdefault(h, []).append(r)

    bundles = [r for r in filtered if r.get("type") == "backrun_bundle"]
    attribution_counts: Counter[str] = Counter()
    outcome_counts: Counter[str] = Counter()
    shape_counts: Counter[str] = Counter()
    submissions: list[dict[str, Any]] = []

    for b in bundles:
        opp = b.get("opportunityId")
        group = by_opp.get(opp, {}) if isinstance(opp, str) else {}
        cand = group.get("backrun") or group.get("backrun_multihop_candidate") or {}
        plan = group.get("backrun_plan") or {}
        rdec = group.get("route_decision") or {}
        audit = group.get("backrun_miss_audit") or {}
        kind = group.get("backrun_hint_kind") or {}
        lows = by_hash_lowered.get(b.get("hash"), []) if isinstance(b.get("hash"), str) else []

        t_cand = parse_iso_ms(cand.get("t"))
        t_plan = parse_iso_ms(plan.get("t") or rdec.get("t"))
        t_sub = float(b["submittedAt"]) if b.get("submittedAt") is not None else None
        t_ack = parse_iso_ms(b.get("t"))

        first_blk = int(b["firstBlock"]) if b.get("firstBlock") is not None else None
        val_blk = int(b["validatedAtBlock"]) if b.get("validatedAtBlock") is not None else None
        fee_blk = int(b["feeReferenceBlock"]) if b.get("feeReferenceBlock") is not None else None

        attribution = classify_attribution(audit)
        attribution_counts[attribution] += 1
        outcome = str(audit.get("outcome") or "pending")
        outcome_counts[outcome] += 1
        shape = str(kind.get("shape") or ("mempool" if b.get("via") == "mempool" else "unknown"))
        shape_counts[shape] += 1

        relay_ms = float(b["relayMs"]) if b.get("relayMs") is not None else None
        send_ms = float(b["sendMs"]) if b.get("sendMs") is not None else None

        submissions.append({
            "t": b.get("t"),
            "opportunityId": opp,
            "via": b.get("via") or "mev-share",
            "ok": bool(b.get("ok")),
            "multihop": bool(b.get("multihop")),
            "pair": cand.get("pair") or audit.get("pair"),
            "shape": shape,
            "venuesCount": len(audit.get("hintedPosts") or []),
            "simMs": round(float(cand["simMs"]), 1) if cand.get("simMs") is not None else None,
            "candToPlanMs": round(t_plan - t_cand, 1) if (t_plan is not None and t_cand is not None) else None,
            "planToSubmitMs": round(t_sub - t_plan, 1) if (t_sub is not None and t_plan is not None) else None,
            "submitToAckWallMs": round(t_ack - t_sub, 1) if (t_ack is not None and t_sub is not None) else None,
            "relayMs": round(relay_ms, 1) if relay_ms is not None else None,
            "sendMs": round(send_ms, 1) if send_ms is not None else None,
            "revalidations": int(b.get("revalidations") or 0),
            "firstMinusValBlk": (first_blk - val_blk) if (first_blk is not None and val_blk is not None) else None,
            "firstMinusFeeBlk": (first_blk - fee_blk) if (first_blk is not None and fee_blk is not None) else None,
            "pricedBlocks": b.get("pricedBlocks"),
            "builders": b.get("builders"),
            "buildersFallback": bool(b.get("buildersFallback")),
            "bidLowered": len(lows) > 0,
            "sendLagMs": audit.get("sendLagMs"),
            "attribution": attribution,
            "auditOutcome": outcome,
        })

    two_leg_sims = [float(r["simMs"]) for r in filtered if r.get("type") == "backrun" and r.get("simMs") is not None]
    three_leg_sims = [float(r["simMs"]) for r in filtered if r.get("type") == "backrun_multihop_candidate" and r.get("simMs") is not None]
    hash_counts = Counter(
        r.get("hash")
        for r in filtered
        if r.get("type") in ("backrun", "backrun_multihop_candidate") and isinstance(r.get("hash"), str)
    )

    slow = [s for s in submissions if s["relayMs"] is not None and s["relayMs"] >= 1000.0]
    fast = [s for s in submissions if s["relayMs"] is not None and s["relayMs"] < 1000.0]

    br = (summary or {}).get("backrun") or {}
    session_totals = br.get("sessionTotals") or {}
    routing = br.get("sessionMevShareRouting") or {}
    latency_summary = br.get("latencyMs") or {}
    risk = br.get("risk") or {}

    return {
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "sessionStartedAt": cutoff or None,
        "summaryUpdatedAt": (summary or {}).get("updatedAt"),
        "provenance": provenance,
        "journalRowsAnalyzed": len(filtered),
        "submissionCount": len(submissions),
        "sessionTotals": session_totals,
        "opaqueSkips": (br.get("hintLanding") or {}).get("opaqueSkips"),
        "risk": risk,
        "mevShareRouting": {
            "measurementScope": routing.get("measurementScope"),
            "scopedAttempts": routing.get("scopedAttempts"),
            "scopedConfigAcknowledged": routing.get("scopedConfigAcknowledged"),
            "fallbackCount": routing.get("fallbackCount"),
            "confirmedInclusions": routing.get("confirmedInclusions"),
        },
        "summaryLatencyMs": latency_summary,
        "stages": {
            "simMsTwoLeg": pct_stats(two_leg_sims),
            "simMsThreeLeg": pct_stats(three_leg_sims),
            "candToPlanMs": pct_stats([s["candToPlanMs"] for s in submissions if s["candToPlanMs"] is not None]),
            "planToSubmitMs": pct_stats([s["planToSubmitMs"] for s in submissions if s["planToSubmitMs"] is not None]),
            "relayMs": pct_stats([s["relayMs"] for s in submissions if s["relayMs"] is not None]),
        },
        "routeFanout": {
            "uniqueEvaluatedHints": len(hash_counts),
            "hintsWithMultipleRoutes": sum(1 for c in hash_counts.values() if c > 1),
        },
        "bidLoweredCount": sum(1 for s in submissions if s["bidLowered"]),
        "slowVsFast": {
            "slowCount": len(slow),
            "slowRelayMs": pct_stats([s["relayMs"] for s in slow if s["relayMs"] is not None]),
            "slowSimMs": pct_stats([s["simMs"] for s in slow if s["simMs"] is not None]),
            "slowRevalidationsPositive": sum(1 for s in slow if s["revalidations"] > 0),
            "fastCount": len(fast),
            "fastRelayMs": pct_stats([s["relayMs"] for s in fast if s["relayMs"] is not None]),
            "fastSimMs": pct_stats([s["simMs"] for s in fast if s["simMs"] is not None]),
            "fastRevalidationsPositive": sum(1 for s in fast if s["revalidations"] > 0),
        },
        "attribution": dict(attribution_counts),
        "auditOutcomes": dict(outcome_counts),
        "hintShapes": dict(shape_counts),
        "submissions": submissions,
    }


def render_markdown(report: dict[str, Any]) -> str:
    st = report["sessionTotals"]
    swap_hints = st.get("swapHints") or 0
    skipped_busy = st.get("skippedBusy") or 0
    busy_pct = f"{(skipped_busy / swap_hints * 100):.1f}%" if swap_hints else "N/A"
    sub_n = report["submissionCount"]
    bid_low = report["bidLoweredCount"]
    bid_low_pct = f"{(bid_low / sub_n * 100):.1f}%" if sub_n else "N/A"

    stages = report["stages"]
    fan = report["routeFanout"]
    svf = report["slowVsFast"]
    lat = report["summaryLatencyMs"]
    send_lat = lat.get("send") or {}
    stage_lat = lat.get("stages") or {}
    ev_loop = lat.get("eventLoopMs") or {}
    routing = report["mevShareRouting"]
    risk = report["risk"]

    prov = report.get("provenance") or {}
    runtime = prov.get("runtime") or {}
    journal = prov.get("journal") or {}

    def fmt_ms(v: Any) -> str:
        return "—" if v is None else f"{v} ms"

    lines = [
        "# Remedy #2 Per-Stage Latency & Transaction Attribution Report",
        "",
        f"- **Generated (UTC):** `{report['generatedAt']}`",
        f"- **Live Session Started (UTC):** `{report['sessionStartedAt']}` | **Summary Updated:** `{report['summaryUpdatedAt']}`",
        f"- **Production State:** Live & untouched (`paused={risk.get('paused')}`, `realizedLossWei={risk.get('realizedLossWei')}`, `dailyLossLimitWei={risk.get('dailyLossLimitWei')}`)",
        f"- **Journal Rows Analyzed:** `{report['journalRowsAnalyzed']}` | **Live Submissions Correlated:** `{sub_n}`",
        *[f"- **Runtime SHA-256:** `{path}` = `{digest}`" for path, digest in (runtime.get("sha256") or {}).items()],
        f"- **Runtime files unmodified since session start (by mtime):** `{runtime.get('unmodifiedSinceSessionStart')}`",
        f"- **Container:** `{runtime.get('containerId')}` | **Image:** `{runtime.get('imageId')}` | **Started:** `{runtime.get('containerStartedAt')}`",
        f"- **Journal SHA-256:** `{journal.get('sha256')}` (`{journal.get('path')}`, bytes `{journal.get('startByte')}`–`{journal.get('endByte')}`, end exclusive)",
        f"- **Journal rows read:** `{journal.get('rowsRead')}` (`{journal.get('firstRowAt')}` → `{journal.get('lastRowAt')}`) | **Malformed:** `{journal.get('malformedRows')}` | **Covers full window:** `{journal.get('coversFullWindow')}`",
        "",
        "---",
        "",
        "## 1. Queue, Routing & Operational Health",
        "",
        "| Metric | Current Window |",
        "|---|---:|",
        f"| `swapHints` (`withSwapData` / `poolOnly`) | `{swap_hints}` (`{st.get('withSwapData')}` / `{st.get('poolOnly')}`) |",
        f"| `skippedBusy` (busy-drop rate / swapHint) | `{skipped_busy}` (**{busy_pct}**) |",
        f"| `opaqueSkips` (Remedy #2 concurrency cap) | `{report.get('opaqueSkips')}` |",
        f"| `simulated` / `profitableBeforeGas` / `worthSending` / `bundlesSent` | `{st.get('simulated')}` / `{st.get('profitableBeforeGas')}` / `{st.get('worthSending')}` / `{st.get('bundlesSent')}` |",
        f"| MEV-Share `scopedConfigAcknowledged` / `scopedAttempts` | `{routing.get('scopedConfigAcknowledged')}` / `{routing.get('scopedAttempts')}` (`measurementScope={routing.get('measurementScope')}`) |",
        f"| MEV-Share `fallbackCount` / `confirmedInclusions` | `{routing.get('fallbackCount')}` / `{routing.get('confirmedInclusions')}` |",
        "",
        "---",
        "",
        "## 2. Per-Stage Latency Breakdown (Monotonic & Wall-Clock)",
        "",
        "### Aggregate Summary Stages (`summary.backrun.latencyMs`)",
        f"- End-to-end `send` (hint arrival → relay ack, `n={send_lat.get('samples')}`): **p50 `{fmt_ms(send_lat.get('p50'))}`**, **p95 `{fmt_ms(send_lat.get('p95'))}`**",
        f"- `prepMs`: p50 `{fmt_ms((stage_lat.get('prepMs') or {}).get('p50'))}` / p95 `{fmt_ms((stage_lat.get('prepMs') or {}).get('p95'))}`",
        f"- `simMs` (all samples): p50 `{fmt_ms((stage_lat.get('simMs') or {}).get('p50'))}` / p95 `{fmt_ms((stage_lat.get('simMs') or {}).get('p95'))}`",
        f"- `signingMs`: p50 `{fmt_ms((stage_lat.get('signingMs') or {}).get('p50'))}` / p95 `{fmt_ms((stage_lat.get('signingMs') or {}).get('p95'))}`",
        f"- `relayMs`: p50 `{fmt_ms((stage_lat.get('relayMs') or {}).get('p50'))}` / p95 `{fmt_ms((stage_lat.get('relayMs') or {}).get('p95'))}`",
        f"- `eventLoopMs`: p50 `{fmt_ms(ev_loop.get('p50'))}` / p99 `{fmt_ms(ev_loop.get('p99'))}` / max `{fmt_ms(ev_loop.get('max'))}`",
        "",
        "### Journal-Correlated Stage Breakdown",
        "",
        "| Stage | Clock Basis | `n` | p50 | p95 | Max |",
        "|---|---|---:|---:|---:|---:|",
        f"| `simMs` (2-leg candidates) | Monotonic (`performance.now`) | `{stages['simMsTwoLeg']['n']}` | `{fmt_ms(stages['simMsTwoLeg']['p50'])}` | `{fmt_ms(stages['simMsTwoLeg']['p95'])}` | `{fmt_ms(stages['simMsTwoLeg']['max'])}` |",
        f"| `simMs` (3-leg multihop candidates) | Monotonic (`performance.now`) | `{stages['simMsThreeLeg']['n']}` | `{fmt_ms(stages['simMsThreeLeg']['p50'])}` | `{fmt_ms(stages['simMsThreeLeg']['p95'])}` | `{fmt_ms(stages['simMsThreeLeg']['max'])}` |",
        f"| `candToPlanMs` (`candidate.t → plan.t`: preflight + `verifySignedPlan`) | Wall-clock delta | `{stages['candToPlanMs']['n']}` | `{fmt_ms(stages['candToPlanMs']['p50'])}` | `{fmt_ms(stages['candToPlanMs']['p95'])}` | `{fmt_ms(stages['candToPlanMs']['max'])}` |",
        f"| `planToSubmitMs` (`plan.t → submittedAt`: revalidate + sign) | Wall-clock delta | `{stages['planToSubmitMs']['n']}` | `{fmt_ms(stages['planToSubmitMs']['p50'])}` | `{fmt_ms(stages['planToSubmitMs']['p95'])}` | `{fmt_ms(stages['planToSubmitMs']['max'])}` |",
        f"| `relayMs` (HTTP POST → relay ack) | Monotonic (`performance.now`) | `{stages['relayMs']['n']}` | `{fmt_ms(stages['relayMs']['p50'])}` | `{fmt_ms(stages['relayMs']['p95'])}` | `{fmt_ms(stages['relayMs']['max'])}` |",
        "",
        "### Upstream Latency Drivers",
        f"- **Bid-lowering retry rate (`verifySignedPlan` 2nd pass):** **`{bid_low} / {sub_n}` ({bid_low_pct})** of submitted bundles triggered `backrun_bid_lowered`, adding sequential RPC simulations inside `candToPlanMs`.",
        f"- **Concurrent route fan-out:** `{fan['hintsWithMultipleRoutes']} / {fan['uniqueEvaluatedHints']}` evaluated hints priced multiple routes concurrently over the shared RPC client.",
        f"- **Slow (`relayMs >= 1000 ms`, `n={svf['slowCount']}`) vs Fast (`< 1000 ms`, `n={svf['fastCount']}`):** Slow group `relayMs` p50 `{fmt_ms(svf['slowRelayMs']['p50'])}`, `simMs` p50 `{fmt_ms(svf['slowSimMs']['p50'])}`, `revalidations > 0` in `{svf['slowRevalidationsPositive']}` submissions vs Fast group `relayMs` p50 `{fmt_ms(svf['fastRelayMs']['p50'])}`, `simMs` p50 `{fmt_ms(svf['fastSimMs']['p50'])}`, `revalidations > 0` in `{svf['fastRevalidationsPositive']}` submissions.",
        "",
        "### Timestamp Instrumentation Gap Audit",
        "- **Logged per opportunity:** `candidateCreatedAt` (`backrun`/`backrun_multihop_candidate` `.t`), `simMs` (monotonic), `preflightCompletedAt` (`backrun_plan` `.t`), `relayPostedAt` (`submittedAt`), `relayAcknowledgedAt` (`backrun_bundle` `.t`), `relayMs` (monotonic), `sendMs` (monotonic), `sendLagMs` (against target block timestamp when matched).",
        "- **Aggregated only (not yet written per opportunity in journal):** `hintReceivedAt` (`receivedAt`), `prepStartedAt`/`prepCompletedAt` (`prepMs`), `signingMs`.",
        "",
        "---",
        "",
        "## 3. Explicit 3-Category Transaction Attribution",
        "",
        "| Attribution Category | Count | Share |",
        "|---|---:|---:|",
    ]
    for cat in ("Transaction-identified", "Post-state-matched", "Unresolved"):
        c = report["attribution"].get(cat, 0)
        pct = f"{(c / sub_n * 100):.1f}%" if sub_n else "0.0%"
        lines.append(f"| **{cat}** | `{c}` | `{pct}` |")

    lines.extend([
        "",
        f"- **Audit outcomes:** `{json.dumps(report['auditOutcomes'])}`",
        f"- **Hint shapes:** `{json.dumps(report['hintShapes'])}`",
        "",
        "---",
        "",
        "## 4. Per-Submission Correlated Timeline",
        "",
        "| Opportunity | Via | Shape | Pair | Legs | `simMs` | `cand→plan` | `plan→sub` | `relayMs` | Reval | BidLowered | `sendLagMs` | Attribution | Outcome |",
        "|---|---|---|---|---:|---:|---:|---:|---:|---:|---|---:|---|---|",
    ])

    for s in report["submissions"]:
        legs = "3-leg" if s["multihop"] else "2-leg"
        lag = "—" if s["sendLagMs"] is None else f"{s['sendLagMs']} ms"
        lines.append(
            f"| `{s['opportunityId']}` | `{s['via']}` | `{s['shape']}` | `{s['pair']}` | {legs} | "
            f"{fmt_ms(s['simMs'])} | {fmt_ms(s['candToPlanMs'])} | {fmt_ms(s['planToSubmitMs'])} | "
            f"{fmt_ms(s['relayMs'])} | {s['revalidations']} | {str(s['bidLowered']).lower()} | "
            f"{lag} | {s['attribution']} | `{s['auditOutcome']}` |"
        )

    lines.append("")
    return "\n".join(lines)


def fetch_summary(url: str) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": "remedy2-latency-report"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def run_remote(command: str, host: str, project: str, zone: str) -> bytes:
    gcloud = shutil.which("gcloud.cmd") or shutil.which("gcloud")
    if not gcloud:
        raise RuntimeError("gcloud CLI not found in PATH")
    proc = subprocess.run(
        [gcloud, "compute", "ssh", host, f"--project={project}", f"--zone={zone}", "--quiet", f"--command={command}"],
        capture_output=True,
        timeout=120,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"remote read failed ({proc.returncode}): {proc.stderr.decode('utf-8', 'replace').strip()}")
    return proc.stdout


def provenance_command(container: str, journal_path: str) -> str:
    # `stat -t` rather than a %-format: gcloud.cmd goes through cmd.exe, which expands %...%.
    c = shlex.quote(container)
    files = " ".join(RUNTIME_FILES)
    return (
        f"sudo docker inspect -f '{{{{.Id}}}} {{{{.Image}}}} {{{{.State.StartedAt}}}}' {c}"
        f" && sudo docker exec {c} sha256sum {files}"
        f" && sudo docker exec {c} stat -t {files} {shlex.quote(journal_path)}"
    )


def parse_provenance(stdout: str, journal_path: str) -> tuple[dict[str, Any], int]:
    """Return runtime identity and the journal size in bytes."""
    lines = [line.split() for line in stdout.splitlines() if line.strip()]
    n = len(RUNTIME_FILES)
    if len(lines) != 2 * n + 2 or len(lines[0]) != 3:
        raise ValueError("unexpected provenance output from host")
    hashes = {path: digest for digest, path in lines[1:n + 1]}
    # stat -t: name size blocks mode uid gid dev inode links major minor atime mtime ...
    stats = {fields[0]: fields for fields in lines[n + 1:]}
    if set(hashes) != set(RUNTIME_FILES) or set(stats) != {*RUNTIME_FILES, journal_path}:
        raise ValueError("unexpected provenance output from host")
    container_id, image_id, started_at = lines[0]
    return {
        "containerId": container_id,
        "imageId": image_id,
        "containerStartedAt": started_at,
        "sha256": hashes,
        "modifiedAt": {
            path: datetime.fromtimestamp(int(stats[path][12]), timezone.utc).isoformat().replace("+00:00", "Z")
            for path in RUNTIME_FILES
        },
    }, int(stats[journal_path][1])


def journal_command(container: str, journal_path: str, start: int, end: int) -> str:
    c, j = shlex.quote(container), shlex.quote(journal_path)
    return f"sudo docker exec {c} tail -c +{start + 1} {j} | head -c {end - start}"


def parse_journal(raw: bytes, start: int) -> tuple[list[dict[str, Any]], int]:
    """Parse a journal byte range; the cut-off lines at either edge are not counted as malformed."""
    lines = raw.split(b"\n")
    lines.pop()  # empty after a final newline, otherwise a row still being written
    if start > 0 and lines:
        lines.pop(0)
    rows: list[dict[str, Any]] = []
    malformed = 0
    for line in lines:
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except ValueError:
            malformed += 1
            continue
        if isinstance(row, dict):
            rows.append(row)
        else:
            malformed += 1
    return rows, malformed


def journal_provenance(
    raw: bytes, rows: list[dict[str, Any]], malformed: int, path: str, start: int, cutoff: str | None
) -> dict[str, Any]:
    first = rows[0].get("t") if rows else None
    return {
        "path": path,
        "startByte": start,
        "endByte": start + len(raw),
        "sha256": hashlib.sha256(raw).hexdigest(),
        "rowsRead": len(rows),
        "malformedRows": malformed,
        "firstRowAt": first,
        "lastRowAt": rows[-1].get("t") if rows else None,
        "coversFullWindow": start == 0 or bool(cutoff and first and first < cutoff),
    }


def report_paths(output: Path, generated_at: str) -> tuple[Path, Path]:
    stamp = datetime.fromisoformat(generated_at.replace("Z", "+00:00")).strftime("%Y%m%dT%H%M%SZ")
    base = output.with_name(f"{output.stem}_{stamp}")
    return base.with_name(base.name + ".md"), base.with_name(base.name + ".json")


def write_report(report: dict[str, Any], output: Path) -> tuple[Path, Path]:
    md_path, json_path = report_paths(output, report["generatedAt"])
    md_path.parent.mkdir(parents=True, exist_ok=True)
    # "x" refuses to replace an existing report.
    for path, text in ((json_path, json.dumps(report, indent=2) + "\n"), (md_path, render_markdown(report))):
        with path.open("x", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
    return md_path, json_path


def positive_int(value: str) -> int:
    n = int(value)
    if n <= 0:
        raise argparse.ArgumentTypeError("must be positive")
    return n


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate Remedy #2 per-stage latency & attribution report.")
    parser.add_argument("--summary-url", default=DEFAULT_SUMMARY_URL)
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--project", default=DEFAULT_PROJECT)
    parser.add_argument("--zone", default=DEFAULT_ZONE)
    parser.add_argument("--container", default=DEFAULT_CONTAINER)
    parser.add_argument("--journal", default=DEFAULT_JOURNAL)
    parser.add_argument("--tail-bytes", type=positive_int, default=DEFAULT_TAIL_BYTES)
    parser.add_argument("--since", default=None, help="ISO-8601 UTC cutoff (defaults to summary.startedAt)")
    parser.add_argument(
        "--output", type=Path, default=DEFAULT_REPORT_PATH,
        help="report name; a UTC stamp is added and a .json file is written beside the .md",
    )
    args = parser.parse_args()

    summary = fetch_summary(args.summary_url)
    cutoff = args.since or summary.get("startedAt")
    stdout = run_remote(provenance_command(args.container, args.journal), args.host, args.project, args.zone)
    runtime, size = parse_provenance(stdout.decode("utf-8"), args.journal)
    session_ms = parse_iso_ms(summary.get("startedAt"))
    runtime["unmodifiedSinceSessionStart"] = (
        all(parse_iso_ms(t) <= session_ms for t in runtime["modifiedAt"].values()) if session_ms is not None else None
    )

    start = max(0, size - args.tail_bytes)
    raw = run_remote(journal_command(args.container, args.journal, start, size), args.host, args.project, args.zone)
    if len(raw) != size - start:
        raise RuntimeError(f"journal read returned {len(raw)} bytes, expected {size - start}")
    rows, malformed = parse_journal(raw, start)
    journal = journal_provenance(raw, rows, malformed, args.journal, start, cutoff)
    if not journal["coversFullWindow"]:
        print("warning: journal range starts after the window does; rerun with a larger --tail-bytes", file=sys.stderr)

    report = analyze_journal(rows, summary=summary, since=args.since, provenance={"runtime": runtime, "journal": journal})
    md_path, json_path = write_report(report, args.output)

    print(json.dumps({
        "written": str(md_path),
        "jsonWritten": str(json_path),
        "runtimeSha256": runtime["sha256"][RUNTIME_FILES[0]],
        "journalSha256": journal["sha256"],
        "coversFullWindow": journal["coversFullWindow"],
        "submissions": report["submissionCount"],
        "attribution": report["attribution"],
        "bidLoweredCount": report["bidLoweredCount"],
        "candToPlanP50Ms": report["stages"]["candToPlanMs"]["p50"],
        "relayP50Ms": report["stages"]["relayMs"]["p50"],
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
