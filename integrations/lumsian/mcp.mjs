#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { request } from './client.mjs';

const server = new Server({ name: 'lumsian-dex-local', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => {
  const { tools } = await request('/capabilities');
  return { tools: tools.map(({ scope: _, ...tool }) => tool) };
});
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    const { data } = await request(`/tools/${encodeURIComponent(params.name)}`, params.arguments || {});
    return { content: [{ type: 'text', text: JSON.stringify(data) }] };
  } catch (error) { return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : 'Lumsian tool failed' }] }; }
});
await server.connect(new StdioServerTransport());
