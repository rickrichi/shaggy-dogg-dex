import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { ARB_API_URL } from "@/config/crypto-arb";

const SETTINGS_KEY = "shaggy:kraken-triangle-scanner:v1";
const SCAN_INTERVAL_MS = 3500;
export interface KrakenTriangularRoute {
  id: string;
  asset: string;
  direction: "FORWARD" | "REVERSE";
  route: string;
  capitalUsdc: number;
  expectedUsdcOut: number;
  netProfitUsdc: number;
  netBps: number;
  netProfitPct: string;
  isProfitable: boolean;
  legs: Array<{ action: string; pair: string; price: number; vol: number }>;
}
interface ScannerState {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
  capital: number;
  setCapital: (capital: number) => void;
  opportunities: KrakenTriangularRoute[];
  scanning: boolean;
  error: string | null;
  lastSuccessAt: number | null;
  takerFee: number | null;
  scan: () => Promise<void>;
}
const ScannerContext = createContext<ScannerState | null>(null);
function readSettings() {
  try {
    const value = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
    return { enabled: value?.enabled === true, capital: value?.capital === 100 ? 100 : 25 };
  } catch {
    return { enabled: false, capital: 25 };
  }
}

// This provider outlives route components. It only issues read-only scan requests.
export function KrakenScannerProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState(readSettings);
  const [opportunities, setOpportunities] = useState<KrakenTriangularRoute[]>([]);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSuccessAt, setLastSuccessAt] = useState<number | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [takerFee, setTakerFee] = useState<number | null>(null);
  const setEnabled = useCallback((enabled: boolean) => setSettings((s) => ({ ...s, enabled })), []);
  const setCapital = useCallback(
    (capital: number) => setSettings((s) => ({ ...s, capital: capital === 100 ? 100 : 25 })),
    []
  );
  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* scanning still works if storage is blocked */
    }
  }, [settings]);

  const scan = useCallback(async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setScanning(true);
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(
        `${ARB_API_URL}/api/kraken/triangular/scan?capital_usdc=${settings.capital}`,
        {
          signal: controller.signal,
        }
      );
      if (!response.ok)
        throw new Error(
          response.status === 404
            ? "Kraken scanner service is unavailable on this site (404)."
            : `Kraken scan failed (HTTP ${response.status}).`
        );
      const result = await response.json();
      if (!Array.isArray(result?.opportunities))
        throw new Error("Kraken scanner returned an invalid response.");
      if (!controller.signal.aborted) {
        setOpportunities(result.opportunities);
        setTakerFee(
          typeof result.takerFee === "number" &&
            Number.isFinite(result.takerFee) &&
            result.takerFee >= 0 &&
            result.takerFee < 1
            ? result.takerFee
            : null
        );
        setLastSuccessAt(Date.now());
        setError(null);
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setOpportunities([]);
        setError(
          failure instanceof Error ? failure.message : "Kraken scanner could not be reached."
        );
      } else if (pending.current === controller) {
        setOpportunities([]);
        setError("Kraken scan timed out.");
      }
    } finally {
      clearTimeout(timeout);
      if (pending.current === controller) {
        pending.current = null;
        setScanning(false);
      }
    }
  }, [settings.capital]);

  useEffect(() => {
    // A changed budget must not display or accept a response priced at the previous budget.
    const controller = pending.current;
    pending.current = null;
    controller?.abort();
    setScanning(false);
    setOpportunities([]);
    setLastSuccessAt(null);
    setError(null);
  }, [settings.capital]);
  useEffect(() => {
    if (!settings.enabled) return;
    void scan();
    const interval = window.setInterval(() => void scan(), SCAN_INTERVAL_MS);
    return () => {
      window.clearInterval(interval);
      const controller = pending.current;
      pending.current = null;
      controller?.abort();
      setScanning(false);
    };
  }, [settings.enabled, scan]);
  useEffect(
    () => () => {
      const controller = pending.current;
      pending.current = null;
      controller?.abort();
    },
    []
  );

  const value = useMemo(
    () => ({
      ...settings,
      setEnabled,
      setCapital,
      opportunities,
      scanning,
      error,
      lastSuccessAt,
      takerFee,
      scan,
    }),
    [
      settings,
      setEnabled,
      setCapital,
      opportunities,
      scanning,
      error,
      lastSuccessAt,
      takerFee,
      scan,
    ]
  );
  return <ScannerContext.Provider value={value}>{children}</ScannerContext.Provider>;
}

export function useKrakenScanner() {
  const scanner = useContext(ScannerContext);
  if (!scanner) throw new Error("KrakenScannerProvider is missing");
  return scanner;
}
