/** Same-origin edge relay to the independently deployed DEX agent service. */
export const config = { runtime: 'edge' };
export default async function handler(request: Request): Promise<Response> {
  const configured = process.env.AGENTS_BACKEND_URL;
  if (!configured) return Response.json({ error: 'Agent service is not configured' }, { status: 503 });
  const backend = new URL(configured);
  if (backend.protocol !== 'https:' || backend.username || backend.password) return Response.json({ error: 'Invalid agent service configuration' }, { status: 503 });
  const incoming = new URL(request.url);
  const path = incoming.pathname;
  if (!path.startsWith('/api/agents/') || /%|\.\./.test(path)) return new Response(null, { status: 404 });
  const destination = path === '/api/agents/metadata' ? '/.well-known/oauth-protected-resource/api/agents/mcp' : path;
  const headers = new Headers();
  for (const name of ['authorization', 'content-type', 'accept', 'origin', 'mcp-protocol-version']) { const value = request.headers.get(name); if (value) headers.set(name, value); }
  try {
    const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
    if (body && body.byteLength > 65536) return Response.json({ error: 'Request too large' }, { status: 413 });
    const response = await fetch(new URL(destination, backend), { method: request.method, headers, ...(body ? { body } : {}), redirect: 'error', signal: AbortSignal.timeout(175000) });
    const outgoing = new Headers(response.headers);
    outgoing.set('Cache-Control', 'no-store'); outgoing.delete('set-cookie');
    return new Response(response.body, { status: response.status, headers: outgoing });
  } catch { return Response.json({ error: 'Agent service unavailable' }, { status: 503 }); }
}
