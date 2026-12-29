import { AgentError } from './contracts.js';

import type { AgentConfig } from './config.js';
import type { Grant } from './contracts.js';

export class ConsoleAccess {
  constructor(private readonly config: AgentConfig, private readonly request: typeof fetch = fetch) {}
  async check(token: string, options: { scope?: string; action?: string; consume?: boolean } = {}): Promise<Grant> {
    if (!/^lag_[A-Za-z0-9_-]{43}$/.test(token)) throw new AgentError('A Console agent connection credential is required', 401);
    let res: Response;
    try {
      res = await this.request(`${this.config.LUMSIAN_CONSOLE_URL.replace(/\/$/, '')}/api/v1/agent-access/introspect`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-lumsian-service-token': this.config.AGENTS_INTROSPECTION_SECRET },
        body: JSON.stringify({ audience: this.config.AGENTS_MCP_RESOURCE, network: 8453, ...options }),
      });
    } catch { throw new AgentError('Console authorization service unavailable', 503); }
    if (!res.ok) throw new AgentError(res.status === 429 ? 'Daily agent request limit reached' : res.status === 403 ? 'Capability or network not granted' : res.status === 401 ? 'Connection expired or revoked' : 'Console authorization service unavailable', [401, 403, 429].includes(res.status) ? res.status : 503);
    const grant = await res.json() as Grant;
    if (grant.active !== true || grant.audience !== this.config.AGENTS_MCP_RESOURCE || !grant.networks.includes(8453) || (options.scope && !grant.scopes.includes(options.scope))) throw new AgentError('Invalid Console authorization response', 403);
    return grant;
  }
}
