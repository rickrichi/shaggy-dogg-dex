export function settings(env = process.env) {
  const url = new URL(env.LUMSIAN_AGENT_URL || 'https://dex.lumsian.com/api/agents');
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) throw new Error('LUMSIAN_AGENT_URL must be HTTPS or loopback HTTP without credentials');
  const token = env.LUMSIAN_AGENT_TOKEN;
  if (!/^lag_[A-Za-z0-9_-]{43}$/.test(token || '')) throw new Error('Set LUMSIAN_AGENT_TOKEN to a restricted Console connection credential');
  return { base: url.href.replace(/\/$/, ''), token };
}
export async function request(path, args, env = process.env) {
  const { base, token } = settings(env);
  const response = await fetch(`${base}${path}`, { method: args === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(args === undefined ? {} : { body: JSON.stringify(args) }), signal: AbortSignal.timeout(45000), redirect: 'error' });
  const body = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${typeof body.error === 'string' ? body.error : 'Request failed'}`);
  return body;
}
