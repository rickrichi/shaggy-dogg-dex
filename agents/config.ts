import { z } from 'zod';

const endpoint = z.string().url().refine(raw => {
  const u = new URL(raw);
  return !u.username && !u.password && !u.search && !u.hash && (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)));
}, 'Use HTTPS or loopback HTTP, without credentials/query/fragment');
// A blank KEY= line in an env file means "not set", not an invalid empty value.
const unset = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const optionalText = z.preprocess(unset, z.string().min(1).optional());
export const configSchema = z.object({
  AGENTS_PORT: z.coerce.number().int().positive().default(8790),
  AGENTS_PUBLIC_ORIGIN: endpoint.default('http://localhost:8790'),
  AGENTS_REVIEW_ORIGIN: endpoint.default('http://localhost:5173'),
  AGENTS_MCP_RESOURCE: endpoint.default('http://localhost:8790/api/agents/mcp'),
  LUMSIAN_CONSOLE_URL: endpoint.default('https://console.lumsian.com'),
  AGENTS_INTROSPECTION_SECRET: z.string().min(32),
  GOLDEN_FLEAS_API_KEY: z.string().min(20),
  GOLDEN_FLEAS_RPC_BASE: endpoint.default('https://rpc.lumsian.com/api/v1'),
  // Public MEV summaries (the /mev page's source) for get_mev_status.
  AGENTS_MEV_URL: endpoint.default('https://dex.lumsian.com/api/mev'),
  AGENTS_DB_PATH: z.string().default('data/agents.sqlite'),
  AGENTS_ALLOWED_ORIGINS: z.string().default('http://localhost:5173,http://localhost:8790'),
  // Natural-language assistant providers. Each is offered when its server-only key (and model) is set.
  AGENTS_ANTHROPIC_API_KEY: optionalText,
  AGENTS_ANTHROPIC_MODEL: z.preprocess(unset, z.string().min(1).default('claude-opus-5-5')),
  AGENTS_OPENAI_API_KEY: optionalText,
  AGENTS_OPENAI_MODEL: optionalText,
  // OpenAI reasoning models only accept function tools on /v1/chat/completions with reasoning_effort
  // "none". A blank line omits the parameter, for models that do not accept it.
  AGENTS_OPENAI_REASONING_EFFORT: z.string().default('none').transform(v => (v.trim() === '' ? undefined : v.trim())),
  AGENTS_GEMINI_API_KEY: optionalText,
  AGENTS_GEMINI_MODEL: optionalText,
  // Optional fourth choice: any chat-completions-compatible server.
  AGENTS_MODEL_URL: z.preprocess(unset, endpoint.optional()),
  AGENTS_MODEL_NAME: optionalText,
  AGENTS_MODEL_API_KEY: optionalText,
});
export type AgentConfig = z.infer<typeof configSchema>;
