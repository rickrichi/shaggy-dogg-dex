import { z } from 'zod';

const endpoint = z.string().url().refine(raw => {
  const u = new URL(raw);
  return !u.username && !u.password && !u.search && !u.hash && (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)));
}, 'Use HTTPS or loopback HTTP, without credentials/query/fragment');
export const configSchema = z.object({
  AGENTS_PORT: z.coerce.number().int().positive().default(8790),
  AGENTS_PUBLIC_ORIGIN: endpoint.default('http://localhost:8790'),
  AGENTS_REVIEW_ORIGIN: endpoint.default('http://localhost:5173'),
  AGENTS_MCP_RESOURCE: endpoint.default('http://localhost:8790/api/agents/mcp'),
  LUMSIAN_CONSOLE_URL: endpoint.default('https://console.lumsian.com'),
  AGENTS_INTROSPECTION_SECRET: z.string().min(32),
  GOLDEN_FLEAS_API_KEY: z.string().min(20),
  GOLDEN_FLEAS_RPC_BASE: endpoint.default('https://rpc.lumsian.com/api/v1'),
  AGENTS_DB_PATH: z.string().default('data/agents.sqlite'),
  AGENTS_ALLOWED_ORIGINS: z.string().default('http://localhost:5173,http://localhost:8790'),
  // Natural-language assistant providers. Each is offered when its server-only key (and model) is set.
  AGENTS_ANTHROPIC_API_KEY: z.string().min(1).optional(),
  AGENTS_ANTHROPIC_MODEL: z.string().min(1).default('claude-opus-5-5'),
  AGENTS_OPENAI_API_KEY: z.string().min(1).optional(),
  AGENTS_OPENAI_MODEL: z.string().min(1).optional(),
  AGENTS_GEMINI_API_KEY: z.string().min(1).optional(),
  AGENTS_GEMINI_MODEL: z.string().min(1).optional(),
  // Optional fourth choice: any chat-completions-compatible server.
  AGENTS_MODEL_URL: endpoint.optional(),
  AGENTS_MODEL_NAME: z.string().min(1).optional(),
  AGENTS_MODEL_API_KEY: z.string().min(1).optional(),
});
export type AgentConfig = z.infer<typeof configSchema>;
