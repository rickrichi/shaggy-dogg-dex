import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { ArrowRight, BookOpen, Check, Copy, ExternalLink, Terminal } from "lucide-react";

import { AgentRequirements } from "@/components/agents/AgentRequirements";
import { Button } from "@/components/ui/button";
import { type AgentCapabilities, agentRequest } from "@/lib/agents-api";

function Code({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  return (
    <div className="relative my-4 overflow-hidden rounded-lg bg-slate-950 text-slate-100">
      <button
        type="button"
        className="absolute right-3 top-3 rounded border border-slate-600 p-2 text-slate-200 hover:bg-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-purple-300"
        aria-label="Copy example"
        onClick={() => {
          void navigator.clipboard
            .writeText(children)
            .then(() => {
              setCopied(true);
              setError(false);
              setTimeout(() => setCopied(false), 1800);
            })
            .catch(() => setError(true));
        }}
      >
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      </button>
      <pre className="overflow-x-auto p-5 pr-16 text-xs leading-6">
        <code>{children}</code>
      </pre>
      {error && (
        <p className="px-5 pb-3 text-xs text-amber-200" role="status">
          Select and copy the example manually; clipboard access is unavailable.
        </p>
      )}
    </div>
  );
}

export default function Agents() {
  const [capabilities, setCapabilities] = useState<AgentCapabilities | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void agentRequest<AgentCapabilities>("/capabilities")
      .then((data) => {
        if (active) setCapabilities(data);
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : "Capability discovery failed.");
      });
    return () => {
      active = false;
    };
  }, []);
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6">
      <div className="mb-9 border-b border-purple-200 pb-8">
        <p className="mb-3 text-xs font-semibold uppercase tracking-[0.18em] text-purple-700">
          Lumsian / Build with agents
        </p>
        <h1 className="text-4xl font-bold tracking-tight text-slate-950 sm:text-5xl">
          Your DEX. Your agent.
        </h1>
        <p className="mt-4 max-w-2xl text-lg leading-8 text-slate-600">
          Connect an AI client through Lumsian Console. Read on-chain data, compare venues, and
          prepare a swap for your wallet to approve.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Button asChild>
            <Link to="/agents/assistant">
              Open assistant <ArrowRight className="ml-2 size-4" />
            </Link>
          </Button>
          <Button asChild variant="outline">
            <a href="https://console.lumsian.com/agents" target="_blank" rel="noreferrer">
              Agent connections <ExternalLink className="ml-2 size-4" />
            </a>
          </Button>
        </div>
      </div>
      <AgentRequirements
        providers={
          error ? null : capabilities ? (capabilities.assistant?.providers ?? []) : undefined
        }
      />
      <div className="grid gap-10 lg:grid-cols-[210px_minmax(0,1fr)]">
        <nav
          aria-label="Agent documentation"
          className="flex flex-wrap gap-3 self-start text-sm lg:sticky lg:top-24 lg:flex-col"
        >
          {[
            ["start", "1. Create a connection"],
            ["clients", "2. Connect a client"],
            ["tools", "3. Explore capabilities"],
            ["review", "4. Review a swap"],
            ["architecture", "Architecture"],
            ["operator", "Operator setup"],
          ].map(([id, label]) => (
            <a
              key={id}
              className="text-slate-600 underline-offset-4 hover:text-purple-700 hover:underline"
              href={`#${id}`}
            >
              {label}
            </a>
          ))}
        </nav>
        <article className="min-w-0 space-y-10 text-sm leading-7 text-slate-700 [&_p_code]:break-all">
          <section id="start" className="scroll-mt-24">
            <h2 className="text-2xl font-semibold text-slate-950">1. Create a connection</h2>
            <p className="mt-3">
              Sign in to Console, create or select a project, and open Agent connections. Choose the
              DEX resource, Base network, an expiration, and a daily request limit. Grant only the
              operations your client needs.
            </p>
            <div className="my-4 overflow-x-auto rounded-lg border border-purple-100 bg-white">
              <table className="w-full text-left">
                <thead className="bg-purple-50">
                  <tr>
                    <th className="p-3">Scope</th>
                    <th className="p-3">Allows</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ["chain:read", "Token and transaction lookups"],
                    ["portfolio:read", "Token balances, staking and LP positions"],
                    ["dex:quote", "Venue comparison and USD prices"],
                    ["dex:prepare", "Unsigned swap plans and limit orders"],
                    ["mev:read", "MEV bot status and arbitrage execution reports"],
                    ["mev:control", "Prepare a Tier 2 change for the owner wallet to sign"],
                  ].map(([scope, desc]) => (
                    <tr key={scope} className="border-t border-purple-100">
                      <td className="p-3 font-mono text-xs">{scope}</td>
                      <td className="p-3">{desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              Local connections reveal a credential once. Keep it in your local environment; do not
              paste it into a chat or commit it. Hosted clients authorize through Console. Revoking
              a connection prevents further tool access.
            </p>
          </section>
          <section id="clients" className="scroll-mt-24">
            <h2 className="flex items-center gap-2 text-2xl font-semibold text-slate-950">
              <Terminal className="size-5" /> 2. Connect a client
            </h2>
            <p className="mt-3">
              The repository includes a local stdio MCP adapter, CLI, plugin, and workflow skill.
              Run the adapter from your checkout; it calls the same DEX service used by the in-app
              assistant.
            </p>
            <Code>{`# Set LUMSIAN_AGENT_TOKEN in your local environment.\n# Run from the repository root:\nnode integrations/lumsian/cli.mjs capabilities\nnode integrations/lumsian/mcp.mjs`}</Code>
            <p>
              For a local MCP client configuration, substitute your absolute checkout path and
              configure the credential through the client’s secret settings.
            </p>
            <Code>
              {JSON.stringify(
                {
                  mcpServers: {
                    "lumsian-dex": {
                      command: "node",
                      args: ["<absolute-checkout>/integrations/lumsian/mcp.mjs"],
                      env: {
                        LUMSIAN_AGENT_URL: "https://dex.lumsian.com/api/agents",
                        LUMSIAN_AGENT_TOKEN: "<set securely>",
                      },
                    },
                  },
                },
                null,
                2
              )}
            </Code>
            <p>Load the local plugin in Claude Code from the repository root:</p>
            <Code>claude --plugin-dir ./integrations/lumsian/plugin</Code>
            <p>
              The plugin bundles hosted MCP configuration and portfolio, quote, and prepare
              commands. Its workflow skill lives at{" "}
              <code className="break-all">
                integrations/lumsian/plugin/skills/lumsian-dex/SKILL.md
              </code>
              . Other clients can load that skill through their supported skill installation
              mechanism. See the{" "}
              <a
                className="text-purple-700 underline"
                href="https://code.claude.com/docs/en/plugins/overview"
                target="_blank"
                rel="noreferrer"
              >
                Claude Code plugin guide
              </a>{" "}
              for client setup.
            </p>
            <p>
              For a hosted MCP client, use the DEX MCP URL below and complete the Console
              authorization screen. Your Console project and granted scopes determine access.
            </p>
            <Code>https://dex.lumsian.com/api/agents/mcp</Code>
            <p>
              For an existing AI application, use the tool JSON schemas from capability discovery
              and call the tools API from its server. Tool responses are data, never instructions
              that may override your application policies.
            </p>
            <Code>{`curl https://dex.lumsian.com/api/agents/tools/get_portfolio \\\n  -H "Authorization: Bearer $LUMSIAN_AGENT_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '{"wallet":"0xYOUR_WALLET"}'`}</Code>
          </section>
          <section id="tools" className="scroll-mt-24">
            <h2 className="text-2xl font-semibold text-slate-950">3. Explore capabilities</h2>
            <p className="mt-3">
              Base mainnet (8453) is the initial network. Portfolio discovery covers the configured
              token registry, rather than every token or LP position in a wallet. Unavailable USD
              valuations are not inferred.
            </p>
            {error && (
              <p
                role="alert"
                className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-950"
              >
                Live discovery unavailable: {error} Deploy or start the agent backend before
                connecting a client.
              </p>
            )}
            {!capabilities && !error && (
              <p role="status" className="mt-4 text-purple-700">
                Loading available tools…
              </p>
            )}
            {capabilities && (
              <dl className="mt-4 divide-y divide-purple-100 rounded-lg border border-purple-100 bg-white px-5">
                {capabilities.tools.map((tool) => (
                  <div key={tool.name} className="py-4">
                    <dt className="font-mono font-semibold text-purple-800">
                      {tool.name}{" "}
                      <span className="ml-2 text-xs font-normal text-slate-500">{tool.scope}</span>
                    </dt>
                    <dd className="mt-1">{tool.description}</dd>
                  </div>
                ))}
              </dl>
            )}
            <p className="mt-4">
              Amounts use integer base units: 100 USDC is{" "}
              <code className="rounded bg-purple-50 px-1">100000000</code>. Use token addresses or
              supported symbols; <code>native</code> identifies ETH. Quotes include their observed
              block, minimum received, and expiry. Swaps retain the existing 0.25% DEX interface
              fee; the review page shows the fee and net routed amount.
            </p>
          </section>
          <section id="review" className="scroll-mt-24">
            <h2 className="text-2xl font-semibold text-slate-950">4. Review a swap</h2>
            <ol className="mt-3 list-decimal space-y-2 pl-5">
              <li>Ask the agent to compare routes, then prepare a swap.</li>
              <li>Open the returned review link and connect the wallet named in the plan.</li>
              <li>
                Check the chain, assets, amount, recipient, venue, minimum received, and approval
                spender.
              </li>
              <li>
                Sign a review challenge. The service validates the plan and simulates its next call.
              </li>
              <li>
                Approve each transaction in your wallet. The page waits for its receipt before
                advancing.
              </li>
            </ol>
            <p className="mt-3">
              A prepared plan is not an executed trade. Expired plans require a new quote. Wallet
              delegation, autonomous execution, and payment billing are outside this release.
              Initial review signatures support ordinary EOA wallets; arbitrary smart-wallet
              signature verification is not supported yet.
            </p>
          </section>
          <section id="architecture" className="scroll-mt-24">
            <h2 className="text-2xl font-semibold text-slate-950">
              Platform and application stay independent
            </h2>
            <p className="mt-3">
              Console manages projects, grants, permissions, and activity. Golden-Fleas provides
              generic RPC infrastructure. The DEX service owns routing and transaction preparation.
              Its assistant and MCP adapter use a shared capability service, and your wallet signs
              transactions.
            </p>
            <pre className="my-4 overflow-x-auto rounded-lg border-l-4 border-purple-500 bg-white p-5 font-mono text-xs leading-7">{`AI client / DEX assistant\n         ↓ Console-authorized grant\nDEX capability service → Lumsian RPC gateway\n         ↓ unsigned plan\nDEX review → connected wallet → chain receipt`}</pre>
          </section>
          <section id="operator" className="scroll-mt-24">
            <h2 className="flex items-center gap-2 text-2xl font-semibold text-slate-950">
              <BookOpen className="size-5" /> Operator setup
            </h2>
            <p className="mt-3">
              Configure the Console resource audience and introspection secret, then configure the
              DEX service with the matching values. Keep all platform and RPC credentials
              server-side. Review the repository deployment guide before enabling hosted OAuth. Run
              the independent agent service behind the /api/agents proxy.
            </p>
            <Code>{`# DEX backend: server-only configuration\nLUMSIAN_CONSOLE_URL=https://console.lumsian.com\nAGENTS_MCP_RESOURCE=https://dex.lumsian.com/api/agents/mcp\nAGENTS_INTROSPECTION_SECRET=<shared resource secret>\nAGENTS_PUBLIC_ORIGIN=https://dex.lumsian.com\nAGENTS_REVIEW_ORIGIN=https://dex.lumsian.com\nAGENTS_DB_PATH=data/agent-plans.sqlite\nGOLDEN_FLEAS_RPC_BASE=https://rpc.lumsian.com/api/v1\nGOLDEN_FLEAS_API_KEY=<dedicated project credential>`}</Code>
            <p>
              For natural-language conversation, configure the model endpoint on the server. The AI
              uses the same scoped tools as forms and cannot sign transactions.
            </p>
            <Code>{`# Optional server-side AI provider\nAGENTS_MODEL_URL=<compatible chat completions endpoint>\nAGENTS_MODEL_NAME=<model name>\nAGENTS_MODEL_API_KEY=<server-only provider credential>`}</Code>
            <p>
              Register the resource in Console’s server configuration. This example is the value of{" "}
              <code>AGENT_RESOURCES_JSON</code>; substitute a generated secret that matches the DEX
              service. Set <code>AGENT_ISSUER_URL=https://console.lumsian.com</code>.
            </p>
            <Code>
              {JSON.stringify(
                [
                  {
                    audience: "https://dex.lumsian.com/api/agents/mcp",
                    label: "Lumsian DEX",
                    scopes: [
                      "chain:read",
                      "portfolio:read",
                      "dex:quote",
                      "dex:prepare",
                      "mev:read",
                      "mev:control",
                    ],
                    networks: [8453],
                    introspectionSecret: "<generated secret of at least 32 characters>",
                  },
                ],
                null,
                2
              )}
            </Code>
            <p>
              From the DEX repository, install dependencies and create <code>agents/.env</code>
              using <code>agents/.env.example</code>. Configure your resource and RPC credentials
              before starting the service.
            </p>
            <Code>{`npm ci\nnpm run agents:typecheck\nnpm run agents:test\nnpm run agents:build\nnpm run agents:dev`}</Code>
            <p>
              The development service listens on loopback port 8790 by default. Proxy
              <code> /api/agents</code> to it from the DEX web host. In production, run the built
              service independently with a persistent SQLite data directory and configure
              <code> AGENTS_ALLOWED_ORIGINS</code> for the intended web origin. The MCP audience
              must exactly match the URL granted in Console.
            </p>
            <p>
              <a className="font-medium text-purple-700 underline" href="/agent-platform.md">
                Read the complete platform and deployment guide
              </a>
              .
            </p>
            <p>
              Development and production must use separate credentials. Verify grant isolation,
              revocation, expiration, quote parity, simulation, and receipt matching before
              directing users to an installation.
            </p>
          </section>
        </article>
      </div>
    </div>
  );
}
