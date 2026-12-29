import { ExternalLink } from "lucide-react";

import type { AgentModelProvider } from "@/lib/agents-api";

interface AgentRequirementsProps {
  /** Models the agent service offers; undefined while loading, null when it could not be reached. */
  providers: AgentModelProvider[] | null | undefined;
}

/**
 * What a visitor needs before using the agent pages. Informational only: nothing on the page is
 * gated behind it.
 */
export function AgentRequirements({ providers }: AgentRequirementsProps) {
  const models =
    providers === undefined
      ? "Checking which models this site offers…"
      : providers === null
        ? "The agent service could not be reached, so available models are unknown right now."
        : providers.length
          ? `Available here: ${providers.map((p) => p.label).join(", ")}.`
          : "No AI model is enabled on this site yet; the structured tools still work.";
  return (
    <section
      aria-labelledby="agent-requirements"
      className="mb-8 rounded-xl border border-purple-100 bg-white p-6 shadow-sm"
    >
      <h2 id="agent-requirements" className="font-semibold text-slate-950">
        What you need
      </h2>
      <ol className="mt-4 list-decimal space-y-3 pl-5 text-sm leading-6 text-slate-700">
        <li>
          <strong>A Lumsian Console account.</strong> Sign up at{" "}
          <a
            className="font-medium text-purple-700 underline"
            href="https://console.lumsian.com"
            target="_blank"
            rel="noreferrer"
          >
            console.lumsian.com
            <ExternalLink className="ml-1 inline size-3" />
          </a>{" "}
          and create a project.
        </li>
        <li>
          <strong>An agent connection credential.</strong> In{" "}
          <a
            className="font-medium text-purple-700 underline"
            href="https://console.lumsian.com/agents"
            target="_blank"
            rel="noreferrer"
          >
            Console → Agent connections
            <ExternalLink className="ml-1 inline size-3" />
          </a>
          , create a connection for the Lumsian DEX on Base and grant the scopes you need:{" "}
          <code>chain:read</code>, <code>portfolio:read</code>, <code>dex:quote</code> and, to
          prepare swaps and limit orders, <code>dex:prepare</code>. Copy the <code>lag_…</code>{" "}
          credential; it is shown only once.
        </li>
        <li>
          <strong>A Base wallet, only to trade.</strong> Looking up tokens, balances and quotes
          needs no wallet. A prepared swap is signed in your own wallet on Base mainnet (chain
          8453), which needs ETH on Base for gas. Never paste a private key or seed phrase into this
          page or an AI chat.
        </li>
        <li>
          <strong>For AI conversation, nothing extra.</strong> Choose Claude, ChatGPT or Gemini in
          the assistant. {models} You can instead connect your own AI client over MCP at{" "}
          <code className="break-all">https://dex.lumsian.com/api/agents/mcp</code>.
        </li>
      </ol>
    </section>
  );
}
