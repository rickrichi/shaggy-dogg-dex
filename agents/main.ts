import { serve } from '@hono/node-server';

import { ConsoleAccess } from './access.js';
import { createAgentApp } from './app.js';
import { DexCapabilities } from './capabilities.js';
import { configSchema } from './config.js';
import { PlanStore } from './plans.js';

const config = configSchema.parse(process.env);
const store = new PlanStore(config.AGENTS_DB_PATH);
const app = createAgentApp(new DexCapabilities(config, new ConsoleAccess(config), store));
const server = serve({ fetch: app.fetch, port: config.AGENTS_PORT, hostname: '127.0.0.1' }, () => console.log(`Lumsian DEX agent service listening on 127.0.0.1:${config.AGENTS_PORT}`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { server.close(() => { store.db.close(); process.exit(0); }); });
