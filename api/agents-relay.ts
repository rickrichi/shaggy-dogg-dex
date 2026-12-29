/**
 * Same-origin edge relay to the independently deployed DEX agent service.
 *
 * vercel.json rewrites every /api/agents/* path (and the OAuth protected-resource metadata paths)
 * here with `__path` set to the part after /api/agents/. A static function is used because this
 * project's Vercel routing treats `[...path]` like a single segment, so multi-segment paths such
 * as /api/agents/tools/get_token never reached a catch-all file.
 */
export const config = { runtime: 'edge' };

const SEGMENTS = /^[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/;

/** The backend path for a request, or null when the path is not an agent path. */
export function agentPath(requestUrl: string): string | null {
  const url = new URL(requestUrl);
  let rest = url.searchParams.get('__path');
  if (rest === null) {
    // Fallback if the platform passes the original URL rather than the rewritten one.
    if (/^\/\.well-known\/oauth-protected-resource(\/api\/agents\/mcp)?$/.test(url.pathname)) rest = 'metadata';
    else if (url.pathname.startsWith('/api/agents/')) rest = url.pathname.slice('/api/agents/'.length);
    else return null;
  }
  if (!SEGMENTS.test(rest) || rest.split('/').some((s) => s === '.' || s === '..')) return null;
  return rest === 'metadata' ? '/.well-known/oauth-protected-resource/api/agents/mcp' : `/api/agents/${rest}`;
}

export default async function handler(request: Request): Promise<Response> {
  const configured = process.env.AGENTS_BACKEND_URL;
  if (!configured) return Response.json({ error: 'Agent service is not configured' }, { status: 503 });
  const backend = new URL(configured);
  if (backend.protocol !== 'https:' || backend.username || backend.password) return Response.json({ error: 'Invalid agent service configuration' }, { status: 503 });
  const destination = agentPath(request.url);
  if (!destination) return new Response(null, { status: 404 });
  const headers = new Headers();
  for (const name of ['authorization', 'content-type', 'accept', 'origin', 'mcp-protocol-version']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();
    if (body && body.byteLength > 65536) return Response.json({ error: 'Request too large' }, { status: 413 });
    const response = await fetch(new URL(destination, backend), { method: request.method, headers, ...(body ? { body } : {}), redirect: 'manual', signal: AbortSignal.timeout(175000) });
    if (response.status >= 300 && response.status < 400) return Response.json({ error: 'Agent service unavailable' }, { status: 502 });
    const outgoing = new Headers(response.headers);
    outgoing.set('Cache-Control', 'no-store');
    outgoing.delete('set-cookie');
    return new Response(response.body, { status: response.status, headers: outgoing });
  } catch (error) {
    console.error('agent relay: backend request failed', error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    return Response.json({ error: 'Agent service unavailable' }, { status: 503 });
  }
}
