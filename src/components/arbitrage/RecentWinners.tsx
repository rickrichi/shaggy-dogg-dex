import { useEffect, useRef, useState } from "react";

import { ExternalLink, Trophy } from "lucide-react";
import { type Address, createPublicClient } from "viem";
import { base } from "viem/chains";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { UNISWAP_V3_QUOTER_V2_BASE } from "@/config/contracts";
import { liveEthUsd } from "@/lib/amm/gas-cost";
import {
  BACKFILL_BLOCKS,
  mergeWinners,
  MIN_WINNER_USD,
  nextRanges,
  scanWinners,
  type Winner,
} from "@/lib/amm/recent-winners";
import { createBaseReadTransport } from "@/lib/base-rpc";

import type { TriangularCandidate } from "@/lib/amm/bot-market-snapshot";

const CLIENT = createPublicClient({ chain: base, transport: createBaseReadTransport() });
const SCAN_EVERY_MS = 10_000;
const SHOW = 15;
const STORE = "shaggy_dogg_arbitrage:recent-winners";

const isWinner = (value: unknown): value is Winner => {
  const w = value as Partial<Winner> | null;
  return (
    typeof w === "object" &&
    w !== null &&
    typeof w.hash === "string" &&
    /^0x[0-9a-f]{64}$/i.test(w.hash) &&
    [w.block, w.atMs, w.swaps, w.netUsd].every(
      (n) => typeof n === "number" && Number.isFinite(n)
    ) &&
    [w.tokens, w.symbols].every((l) => Array.isArray(l) && l.every((s) => typeof s === "string"))
  );
};

function savedWinners(): Winner[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isWinner) : [];
  } catch {
    return [];
  }
}

const age = (ms: number) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return minutes < 1
    ? "just now"
    : minutes < 60
      ? `${minutes}m ago`
      : `${Math.floor(minutes / 60)}h ago`;
};

interface RecentWinnersProps {
  weth: Address;
  usdc: Address;
  /** The middle coins this page searches, to mark the winners it covers. */
  candidates: readonly TriangularCandidate[];
}

/** Trades by anyone on Base that really made money, so it is clear where profit is being found. */
export function RecentWinners({ weth, usdc, candidates }: RecentWinnersProps) {
  const [winners, setWinners] = useState<Winner[]>(savedWinners);
  const [scan, setScan] = useState({ blocks: 0, behind: Number(BACKFILL_BLOCKS), failed: false });
  const [now, setNow] = useState(() => Date.now());
  const scannedTo = useRef<bigint | null>(null);
  const symbols = useRef(
    new Map<string, string>([
      [weth.toLowerCase(), "WETH"],
      [usdc.toLowerCase(), "USDC"],
      ...candidates.map((c): [string, string] => [c.address.toLowerCase(), c.symbol]),
    ])
  );

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      // A hidden tab catches up when it is opened again.
      if (!document.hidden) {
        try {
          const [head, ethUsd] = await Promise.all([
            CLIENT.getBlockNumber({ cacheTime: 0 }),
            liveEthUsd(CLIENT, UNISWAP_V3_QUOTER_V2_BASE, weth, usdc),
          ]);
          if (!ethUsd) throw new Error("ETH price unavailable");
          // One range at a time: a range that fails is asked for again on the next pass.
          for (const range of nextRanges(head, scannedTo.current)) {
            const read = () => scanWinners(CLIENT, range, ethUsd, symbols.current);
            // Some of the gateway's providers refuse this request; a retry usually gets another.
            const result = await read().catch(read).catch(read);
            if (stopped) return;
            scannedTo.current = result.scannedTo;
            const at = Date.now();
            setNow(at);
            setWinners((old) => mergeWinners(old, result.winners, at));
            setScan((old) => ({
              blocks: old.blocks + Number(range[1] - range[0]) + 1,
              behind: Number(head - result.scannedTo),
              failed: false,
            }));
          }
        } catch {
          if (!stopped) setScan((old) => ({ ...old, failed: true }));
        }
      }
      if (!stopped) timer = setTimeout(() => void run(), SCAN_EVERY_MS);
    };
    void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [weth, usdc]);

  useEffect(() => {
    try {
      localStorage.setItem(STORE, JSON.stringify(winners));
    } catch {
      /* storage blocked: the list still works until the page closes */
    }
  }, [winners]);

  const known = new Set(candidates.map((c) => c.address.toLowerCase()));
  const money = new Set([weth.toLowerCase(), usdc.toLowerCase()]);
  const covered = (winner: Winner) =>
    winner.tokens.every((token) => money.has(token) || known.has(token));

  return (
    <Card className="border-emerald-100 shadow-sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-xl text-gray-900">
          <Trophy className="size-5 text-emerald-600" />
          Recent Winners on Base
        </CardTitle>
        <CardDescription>
          Trades already made by other traders and bots that kept at least $
          {MIN_WINNER_USD.toFixed(2)} after gas. They show where profit is being found; each one is
          already taken.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-slate-500" role="status">
          {scan.failed
            ? "Base data is unavailable right now; trying again in a few seconds."
            : scan.blocks === 0
              ? "Reading the last five minutes of Base trades..."
              : `${scan.blocks.toLocaleString()} blocks checked this visit${
                  scan.behind > 100 ? "; still catching up" : "; watching live"
                }. Winners from the last 24 hours stay on this list in this browser.`}
        </p>
        {winners.length === 0 ? (
          <p className="text-sm text-slate-600">No winners found yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-4">Profit after gas</th>
                  <th className="py-1 pr-4">Coins</th>
                  <th className="py-1 pr-4">Swaps</th>
                  <th className="py-1 pr-4">On your coin list</th>
                  <th className="py-1 pr-4">When</th>
                  <th className="py-1">Proof</th>
                </tr>
              </thead>
              <tbody>
                {winners.slice(0, SHOW).map((winner) => (
                  <tr key={winner.hash} className="border-t border-slate-100">
                    <td className="py-1.5 pr-4 font-mono font-bold text-emerald-700">
                      +${winner.netUsd.toFixed(2)}
                    </td>
                    <td className="py-1.5 pr-4">
                      {winner.symbols.slice(0, 5).join(" · ")}
                      {winner.symbols.length > 5 && ` +${winner.symbols.length - 5} more`}
                    </td>
                    <td className="py-1.5 pr-4">
                      {winner.swaps}
                      {winner.swaps === 3 && winner.symbols.length === 3 && " (triangle)"}
                    </td>
                    <td className="py-1.5 pr-4">{covered(winner) ? "Yes" : "No"}</td>
                    <td className="whitespace-nowrap py-1.5 pr-4 text-slate-500">
                      {age(now - winner.atMs)}
                    </td>
                    <td className="py-1.5">
                      <a
                        href={`https://basescan.org/tx/${winner.hash}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-purple-700 hover:underline"
                      >
                        View <ExternalLink className="size-3" />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
