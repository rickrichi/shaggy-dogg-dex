import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';

import { assistantInput, publicProviders, runAssistant } from './assistant.js';
import { AgentError, json, toolDefinitions } from './contracts.js';

import type { DexCapabilities } from './capabilities.js';
import type { ToolName } from './contracts.js';

export function createAgentApp(service: DexCapabilities) {
  const app = new Hono();
  const config = service.config;
  const allowedOrigins = config.AGENTS_ALLOWED_ORIGINS.split(',').map(o => o.trim());
  const allowedHosts = new Set([new URL(config.AGENTS_PUBLIC_ORIGIN).host, new URL(config.AGENTS_REVIEW_ORIGIN).host, new URL(config.AGENTS_MCP_RESOURCE).host]);
  // RFC 9728: protected-resource metadata lives on the resource's own origin, so clients that
  // connected to the public MCP URL are not sent to the backend's internal hostname.
  const resource = new URL(config.AGENTS_MCP_RESOURCE);
  const resourceMetadataUrl = `${resource.origin}/.well-known/oauth-protected-resource${resource.pathname}`;
  const rate = new Map<string, { count: number; expires: number }>();
  app.use('*', secureHeaders());
  app.use('*', bodyLimit({ maxSize: 65536 }));
  app.use('*', cors({ origin: origin => allowedOrigins.includes(origin) ? origin : undefined, allowHeaders: ['Authorization', 'Content-Type', 'MCP-Protocol-Version'], exposeHeaders: ['WWW-Authenticate'], allowMethods: ['GET', 'POST', 'OPTIONS'] }));
  app.use('*', async (c, next) => {
    if (!allowedHosts.has(new URL(c.req.url).host)) return c.json({ error: 'Unrecognized host' }, 403);
    const origin = c.req.header('origin');
    if (origin && !allowedOrigins.includes(origin)) return c.json({ error: 'Origin not allowed' }, 403);
    c.header('Cache-Control', 'no-store');
    const now = Date.now();
    for (const [key, bucket] of rate) if (bucket.expires <= now) rate.delete(key);
    // Global ceiling also bounds public review/challenge traffic without trusting spoofable IP headers.
    const key = c.req.path.includes('/plans/') ? c.req.path.split('/').slice(0, 5).join('/') : 'service';
    const bucket = rate.get(key) ?? { count: 0, expires: now + 60000 };
    rate.set(key, bucket);
    if (++bucket.count > (key === 'service' ? 600 : 60)) return c.json({ error: 'Request limit reached' }, 429);
    await next();
    return;
  });
  app.onError((error, c) => {
    // Malformed JSON bodies (SyntaxError from c.req.json) are client errors, not outages.
    const invalid = error instanceof z.ZodError || error instanceof SyntaxError;
    const status = error instanceof AgentError ? error.status : invalid ? 400 : 503;
    // Unexpected failures reach clients only as a generic 503, so record what actually failed.
    if (!(error instanceof AgentError) && !invalid) console.error('agent service: unexpected error', `${error.name}: ${error.message}`);
    if (status === 401 || status === 403) c.header('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadataUrl}"${status === 403 ? ', error="insufficient_scope"' : ''}`);
    return c.newResponse(json({ error: error instanceof AgentError ? error.message : invalid ? 'Invalid tool arguments or review request' : 'Capability temporarily unavailable' }), status as 400, { 'content-type': 'application/json' });
  });
  const definitions = Object.entries(toolDefinitions).map(([name, d]) => ({ name, scope: d.scope, description: d.description, inputSchema: z.toJSONSchema(d.schema, { io: 'input' }) }));
  app.get('/api/agents/capabilities', c => c.json({ chainId: 8453, tools: definitions, execution: 'wallet-review', coverage: 'Registered Base tokens; no indexed portfolio discovery, delegated execution or billing', interfaceFeeBps: 25, assistant: { configured: publicProviders(config).length > 0, providers: publicProviders(config) } }));
  const metadata = { resource: config.AGENTS_MCP_RESOURCE, authorization_servers: [config.LUMSIAN_CONSOLE_URL], scopes_supported: [...new Set(definitions.map(d => d.scope))], bearer_methods_supported: ['header'] };
  app.get('/.well-known/oauth-protected-resource', c => c.json(metadata));
  app.get('/.well-known/oauth-protected-resource/api/agents/mcp', c => c.json(metadata));
  const credential = (header?: string) => header?.startsWith('Bearer ') ? header.slice(7) : '';
  // The reply carries raw tool results, which hold bigint values: serialize with json(), not c.json().
  app.post('/api/agents/assistant', async c => c.newResponse(json(await runAssistant(service, credential(c.req.header('authorization')), assistantInput.parse(await c.req.json()))), 200, { 'content-type': 'application/json' }));
  app.post('/api/agents/tools/:name', async c => {
    const name = c.req.param('name');
    if (!Object.hasOwn(toolDefinitions, name)) throw new AgentError('Unknown tool', 404);
    return c.body(json({ data: await service.tool(name as ToolName, await c.req.json(), credential(c.req.header('authorization'))) }), 200, { 'content-type': 'application/json' });
  });
  app.get('/api/agents/plans/:id', c => c.body(json(service.publicPlan(service.store.get(c.req.param('id')))), 200, { 'content-type': 'application/json' }));
  const ownerSchema = z.object({ wallet: z.string().regex(/^0x[0-9a-fA-F]{40}$/) }).strict();
  const reviewSchema = z.object({ wallet: z.string().regex(/^0x[0-9a-fA-F]{40}$/), message: z.string().max(2048), signature: z.custom<`0x${string}`>(v => typeof v === 'string' && /^0x[0-9a-fA-F]{130}$/.test(v)) }).strict();
  app.post('/api/agents/plans/:id/challenge', async c => {
    const { wallet } = ownerSchema.parse(await c.req.json());
    return c.json(service.store.challenge(service.store.get(c.req.param('id')), wallet, config.AGENTS_REVIEW_ORIGIN));
  });
  app.post('/api/agents/plans/:id/validate', async c => c.body(json(await service.validate(c.req.param('id'), reviewSchema.parse(await c.req.json()))), 200, { 'content-type': 'application/json' }));
  app.post('/api/agents/plans/:id/receipt', async c => c.body(json(await service.receipt(c.req.param('id'), reviewSchema.extend({ hash: z.custom<`0x${string}`>(v => typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v)) }).parse(await c.req.json()))), 200, { 'content-type': 'application/json' }));
  app.post('/api/agents/plans/:id/order', async c => c.body(json(await service.recordOrder(c.req.param('id'), reviewSchema.extend({ orderUid: z.custom<`0x${string}`>(v => typeof v === 'string' && /^0x[0-9a-fA-F]{112}$/.test(v)) }).parse(await c.req.json()))), 200, { 'content-type': 'application/json' }));
  app.post('/api/agents/mcp', async c => {
    const token = credential(c.req.header('authorization'));
    const grant = await service.access.check(token);
    const server = new Server({ name: 'lumsian-dex', version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: definitions.filter(d => grant.scopes.includes(d.scope)).map(({ scope: _, ...d }) => d) }));
    server.setRequestHandler(CallToolRequestSchema, async request => {
      try {
        const name = request.params.name;
        if (!Object.hasOwn(toolDefinitions, name)) throw new AgentError('Unknown tool');
        const data = await service.tool(name as ToolName, request.params.arguments ?? {}, token);
        return { content: [{ type: 'text' as const, text: json(data) }] };
      } catch (e) { return { isError: true, content: [{ type: 'text' as const, text: e instanceof AgentError ? e.message : 'Tool failed; check arguments and service availability' }] }; }
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(c.req.raw);
      const body = await response.text();
      return new Response(body || null, { status: response.status, headers: response.headers });
    } finally { await server.close(); }
  });
  app.get('/api/agents/mcp', c => c.json({ error: 'Stateless MCP supports POST requests' }, 405));
  return app;
}
