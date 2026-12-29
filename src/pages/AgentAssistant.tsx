import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { ArrowRight, Bot, ExternalLink, KeyRound } from "lucide-react";
import { useAccount } from "wagmi";

import { AgentRequirements } from "@/components/agents/AgentRequirements";
import { Button } from "@/components/ui/button";
import {
  agentAssistant,
  type AgentCapabilities,
  type AgentModelProvider,
  agentRequest,
} from "@/lib/agents-api";

const actions = [
  { name: "get_portfolio", label: "Inspect a portfolio", scope: "portfolio:read" },
  { name: "get_token", label: "Look up a token", scope: "chain:read" },
  { name: "get_swap_quotes", label: "Compare swap venues", scope: "dex:quote" },
  { name: "prepare_swap", label: "Prepare a swap", scope: "dex:prepare" },
  { name: "get_transaction", label: "Explain a transaction", scope: "chain:read" },
] as const;
const fieldClass =
  "mt-1 w-full rounded-lg border border-purple-200 bg-white px-3 py-2.5 font-normal text-slate-900 focus:border-purple-500 focus:outline-none focus:ring-2 focus:ring-purple-100";

function planLink(value: unknown): string | null {
  if (Array.isArray(value)) return value.map(planLink).find((item) => item !== null) ?? null;
  if (!value || typeof value !== "object") return null;
  const item = value as { id?: unknown; reviewUrl?: unknown; plan?: unknown; data?: unknown };
  if (typeof item.id === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(item.id))
    return `/agents/review/${item.id}`;
  if (typeof item.reviewUrl === "string") {
    try {
      const url = new URL(item.reviewUrl, window.location.origin);
      if (
        url.origin === window.location.origin &&
        /^\/agents\/review\/[A-Za-z0-9_-]+$/.test(url.pathname)
      )
        return url.pathname;
    } catch {
      /* no valid review link */
    }
  }
  return item.plan ? planLink(item.plan) : item.data ? planLink(item.data) : null;
}

export default function AgentAssistant() {
  const { address } = useAccount();
  const [action, setAction] = useState<string>("get_portfolio");
  const [token, setToken] = useState("");
  const [wallet, setWallet] = useState("");
  const [sellToken, setSellToken] = useState("USDC");
  const [buyToken, setBuyToken] = useState("WETH");
  const [amount, setAmount] = useState("1000000");
  const [slippage, setSlippage] = useState("50");
  const [lookupToken, setLookupToken] = useState("USDC");
  const [hash, setHash] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"tools" | "chat">("tools");
  const [chatConfigured, setChatConfigured] = useState<boolean | null>(null);
  const [discoveryUnavailable, setDiscoveryUnavailable] = useState(false);
  const [providers, setProviders] = useState<AgentModelProvider[]>([]);
  const [provider, setProvider] = useState("");
  const [messages, setMessages] = useState<
    Array<{ role: "user" | "assistant"; content: string; by?: string }>
  >([]);
  const [prompt, setPrompt] = useState("");
  useEffect(() => {
    if (address) setWallet(address);
  }, [address]);
  useEffect(() => {
    let active = true;
    void agentRequest<AgentCapabilities>("/capabilities")
      .then((capabilities) => {
        if (!active) return;
        const offered = capabilities.assistant?.providers ?? [];
        setChatConfigured(capabilities.assistant?.configured === true);
        setProviders(offered);
        setProvider(offered[0]?.id ?? "");
      })
      .catch(() => {
        if (active) {
          setChatConfigured(false);
          setDiscoveryUnavailable(true);
        }
      });
    return () => {
      active = false;
    };
  }, []);
  const swap = action === "get_swap_quotes" || action === "prepare_swap";
  const review = planLink(result);

  async function run() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const args = swap
        ? { wallet, sellToken, buyToken, sellAmount: amount, slippageBps: Number(slippage) }
        : action === "get_token"
          ? { token: lookupToken }
          : action === "get_transaction"
            ? { hash }
            : { wallet };
      const response = await agentRequest<{ data: unknown }>(
        `/tools/${action}`,
        args,
        token.trim()
      );
      setResult(response.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The request could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  async function chat() {
    if (!prompt.trim() || busy) return;
    const history = [...messages, { role: "user" as const, content: prompt.trim() }].slice(-20);
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const response = await agentAssistant<{
        message: string;
        results: Array<{ tool: string; data: unknown }>;
        provider?: string;
      }>(
        {
          messages: history.map(({ role, content }) => ({ role, content })),
          ...(wallet ? { wallet } : {}),
          ...(provider ? { provider } : {}),
        },
        token.trim()
      );
      const by = providers.find((p) => p.id === response.provider)?.label;
      setMessages([
        ...history,
        { role: "assistant", content: response.message, ...(by ? { by } : {}) },
      ]);
      setPrompt("");
      setResult(response.results.length ? response.results : null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The assistant could not respond.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6">
      <Link to="/agents" className="text-sm font-medium text-purple-700 hover:underline">
        ← Agent documentation
      </Link>
      <div className="mb-8 mt-6 flex items-start gap-4">
        <div className="rounded-xl bg-purple-100 p-3 text-purple-700">
          <Bot className="size-7" />
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.15em] text-purple-700">
            Base mainnet · 8453
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-950">
            DEX agent workspace
          </h1>
          <p className="mt-3 max-w-2xl text-slate-600">
            Run the same structured tools available to your AI client. Choose an action, inspect its
            result, and take prepared swaps to wallet review.
          </p>
        </div>
      </div>
      <AgentRequirements
        providers={chatConfigured === null ? undefined : discoveryUnavailable ? null : providers}
      />
      <div className="mb-6 flex flex-wrap gap-2" aria-label="Assistant mode">
        <Button
          variant={mode === "tools" ? "default" : "outline"}
          onClick={() => setMode("tools")}
          disabled={busy}
        >
          Structured tools
        </Button>
        <Button
          variant={mode === "chat" ? "default" : "outline"}
          onClick={() => setMode("chat")}
          disabled={busy}
        >
          AI conversation
        </Button>
      </div>
      <div className="grid items-start gap-7 md:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
        {mode === "chat" ? (
          <form
            className="space-y-5 rounded-xl border border-purple-100 bg-white p-6 shadow-sm"
            onSubmit={(e) => {
              e.preventDefault();
              void chat();
            }}
          >
            <h2 className="font-semibold text-slate-950">Ask your DEX assistant</h2>
            <p className="text-sm leading-6 text-slate-600">
              Choose Claude, ChatGPT or Gemini. The model can call only your permitted tools.
              Transactions still require review and a wallet signature.
            </p>
            {chatConfigured === null ? (
              <p role="status" className="text-sm text-slate-500">
                Checking assistant availability…
              </p>
            ) : (
              !chatConfigured && (
                <p
                  role="status"
                  className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"
                >
                  {discoveryUnavailable
                    ? "Assistant availability could not be checked. The capability service may be offline."
                    : "AI conversation is not configured on this deployment."}{" "}
                  Structured tools can be used when the service is available. See operator setup in
                  the documentation.
                </p>
              )
            )}
            <label className="block text-sm font-semibold text-slate-700">
              Connection credential
              <input
                type="password"
                className={fieldClass}
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="lag_…"
                required
              />
            </label>
            <p className="text-xs text-slate-500">
              Kept in this page’s memory. Never enter a private key.
            </p>
            {providers.length > 0 && (
              <label className="block text-sm font-semibold text-slate-700">
                AI model
                <select
                  className={fieldClass}
                  value={provider}
                  disabled={busy || providers.length === 1}
                  onChange={(e) => setProvider(e.target.value)}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label} · {p.model}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block text-sm font-semibold text-slate-700">
              Wallet context · optional
              <input
                className={fieldClass}
                value={wallet}
                onChange={(e) => setWallet(e.target.value)}
                pattern="0x[0-9a-fA-F]{40}"
                placeholder="0x…"
              />
            </label>
            <label className="block text-sm font-semibold text-slate-700">
              Your message
              <textarea
                className={`${fieldClass} min-h-32`}
                maxLength={4000}
                required
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Compare venues for swapping 1 USDC to WETH on Base."
              />
            </label>
            <Button
              type="submit"
              className="w-full"
              disabled={busy || !token.trim() || !prompt.trim() || chatConfigured !== true}
            >
              {busy ? "Assistant working…" : "Send message"}
            </Button>
            {messages.length > 0 && (
              <button
                type="button"
                className="text-sm text-purple-700 underline"
                disabled={busy}
                onClick={() => {
                  setMessages([]);
                  setResult(null);
                }}
              >
                Clear conversation
              </button>
            )}
          </form>
        ) : (
          <form
            className="space-y-5 rounded-xl border border-purple-100 bg-white p-6 shadow-sm"
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <label className="block text-sm font-semibold text-slate-700">
              Action
              <select
                className={fieldClass}
                value={action}
                disabled={busy}
                onChange={(e) => {
                  setAction(e.target.value);
                  setResult(null);
                }}
              >
                {actions.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-xs text-slate-500">
              Required scope: <code>{actions.find((item) => item.name === action)?.scope}</code>
            </p>
            <label className="block text-sm font-semibold text-slate-700">
              <span className="flex items-center gap-2">
                <KeyRound className="size-4" /> Connection credential
              </span>
              <input
                type="password"
                className={fieldClass}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="lag_…"
                autoComplete="off"
                required
              />
            </label>
            <p className="text-xs leading-5 text-slate-500">
              Kept in this page’s memory only. Create a restricted connection in{" "}
              <a
                href="https://console.lumsian.com/agents"
                target="_blank"
                rel="noreferrer"
                className="text-purple-700 underline"
              >
                Console
              </a>
              . Never enter a wallet private key.
            </p>
            {(swap || action === "get_portfolio") && (
              <label className="block text-sm font-semibold text-slate-700">
                Wallet
                <input
                  className={fieldClass}
                  value={wallet}
                  onChange={(e) => setWallet(e.target.value)}
                  placeholder="0x…"
                  pattern="0x[0-9a-fA-F]{40}"
                  required
                />
              </label>
            )}
            {swap && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-sm font-semibold text-slate-700">
                    Sell token
                    <input
                      className={fieldClass}
                      value={sellToken}
                      onChange={(e) => setSellToken(e.target.value)}
                      required
                    />
                  </label>
                  <label className="text-sm font-semibold text-slate-700">
                    Buy token
                    <input
                      className={fieldClass}
                      value={buyToken}
                      onChange={(e) => setBuyToken(e.target.value)}
                      required
                    />
                  </label>
                </div>
                <label className="block text-sm font-semibold text-slate-700">
                  Sell amount · base units
                  <input
                    className={fieldClass}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    inputMode="numeric"
                    pattern="[0-9]+"
                    required
                  />
                  <span className="mt-1 block text-xs font-normal text-slate-500">
                    1 USDC = 1000000 base units. Use “native” for ETH.
                  </span>
                </label>
                <label className="block text-sm font-semibold text-slate-700">
                  Slippage · basis points
                  <input
                    className={fieldClass}
                    type="number"
                    min="1"
                    max="100"
                    value={slippage}
                    onChange={(e) => setSlippage(e.target.value)}
                    required
                  />
                  <span className="mt-1 block text-xs font-normal text-slate-500">
                    50 bps = 0.50%. Agent requests are capped at 100 bps (1%).
                  </span>
                </label>
              </>
            )}
            {action === "get_token" && (
              <label className="block text-sm font-semibold text-slate-700">
                Token symbol or address
                <input
                  className={fieldClass}
                  value={lookupToken}
                  onChange={(e) => setLookupToken(e.target.value)}
                  required
                />
              </label>
            )}
            {action === "get_transaction" && (
              <label className="block text-sm font-semibold text-slate-700">
                Transaction hash
                <input
                  className={fieldClass}
                  value={hash}
                  onChange={(e) => setHash(e.target.value)}
                  pattern="0x[0-9a-fA-F]{64}"
                  required
                />
              </label>
            )}
            <Button className="w-full" disabled={busy || !token.trim()} type="submit">
              {busy
                ? "Requesting…"
                : action === "prepare_swap"
                  ? "Prepare unsigned swap"
                  : "Run tool"}
              <ArrowRight className="ml-2 size-4" />
            </Button>
          </form>
        )}
        <section
          aria-label="Tool result"
          className="min-w-0 rounded-xl border border-purple-100 bg-white p-6"
        >
          <h2 className="text-lg font-semibold text-slate-950">Result</h2>
          {mode === "chat" && messages.length > 0 && (
            <ol className="mt-5 space-y-5" aria-label="Conversation">
              {messages.map((message, index) => (
                <li
                  key={index}
                  className={`rounded-lg p-4 text-sm leading-7 ${message.role === "user" ? "border border-purple-100 bg-purple-50" : "border-l-2 border-purple-500 bg-slate-50"}`}
                >
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-purple-800">
                    {message.role === "user" ? "You" : (message.by ?? "Assistant")}
                  </p>
                  <p className="whitespace-pre-wrap break-words">{message.content}</p>
                </li>
              ))}
            </ol>
          )}
          {busy && (
            <p className="mt-4 text-sm text-purple-700" role="status">
              Reading live data. No transaction is being signed.
            </p>
          )}
          {error && (
            <p
              className="mt-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"
              role="alert"
            >
              {error}
            </p>
          )}
          {!busy && result === null && !error && (mode === "tools" || messages.length === 0) && (
            <div className="py-12 text-sm leading-7 text-slate-500">
              <p>
                {mode === "tools"
                  ? "Select a tool to inspect its live response."
                  : "Ask about a portfolio, token, transaction, or swap route."}
              </p>
              <p className="mt-3">
                Base mainnet is supported. Balances cover configured tokens; unknown valuations are
                not invented. Tool access follows your connection’s scopes.
              </p>
            </div>
          )}
          {result !== null && (
            <>
              <p className="mb-3 mt-4 text-xs text-slate-500" role="status">
                Tool response received. Inspect amounts and coverage before acting.
              </p>
              <pre className="max-h-[550px] overflow-auto rounded-lg bg-slate-950 p-4 text-xs leading-6 text-slate-100">
                {JSON.stringify(result, null, 2)}
              </pre>
              {review && (
                <Button asChild className="mt-5">
                  <Link to={review}>
                    Review in connected wallet <ExternalLink className="ml-2 size-4" />
                  </Link>
                </Button>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
