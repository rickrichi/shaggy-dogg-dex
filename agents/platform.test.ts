import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { decodeFunctionData } from 'viem';
import { generatePrivateKey,privateKeyToAccount } from 'viem/accounts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SWAP_FEE_ROUTER_ABI, swapFeeRouterFor } from '../src/lib/amm/swap-fee.js';

import { ConsoleAccess } from './access.js';
import { createAgentApp } from './app.js';
import { runAssistant } from './assistant.js';
import { DexCapabilities } from './capabilities.js';
import { configSchema } from './config.js';
import { AgentError } from './contracts.js';
import { PlanStore } from './plans.js';

import type { Hex,PublicClient } from 'viem';

const owner = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey());
const credential = `lag_${'x'.repeat(43)}`;
const config = configSchema.parse({ AGENTS_INTROSPECTION_SECRET: 's'.repeat(32), GOLDEN_FLEAS_API_KEY: 'gf_live_test_only_credential' });
const grant = { active: true as const, connectionId: 'connection', projectId: 'project', audience: config.AGENTS_MCP_RESOURCE, scopes: ['chain:read', 'portfolio:read', 'dex:quote', 'dex:prepare'], networks: [8453], expiresAt: new Date(Date.now() + 60000).toISOString() };
const stores: PlanStore[] = [];
function fixture() {
  const store = new PlanStore(':memory:'); stores.push(store);
  const access = { check: vi.fn(async () => grant) };
  const client = {
    getChainId: vi.fn(async () => 8453),
    getBlockNumber: vi.fn(async () => 100n),
    multicall: vi.fn(async ({ contracts }: { contracts: Array<{ functionName: string }> }) => contracts.map(c => ({ status: 'success', result: c.functionName === 'balanceOf' ? 42n : [100000000n, 100000000n, 0n, 0n] }))),
    getBalance: vi.fn(async () => 1000000000000000000n),
    readContract: vi.fn(async () => 0n),
    call: vi.fn(async () => ({ data: '0x' })),
    getTransaction: vi.fn(), getTransactionReceipt: vi.fn(), getBlock: vi.fn(),
  };
  const service = new DexCapabilities(config, access, store, client as unknown as PublicClient);
  return { store, access, client, service, app: createAgentApp(service) };
}
const swap = { wallet: owner.address, sellToken: 'ETH', buyToken: 'USDC', sellAmount: '10000000000000000' };
afterEach(() => { for (const s of stores.splice(0)) s.db.close(); });
describe('Console access validation', () => {
  it('fails closed when Console is unavailable, denies wrong audience and preserves quota errors', async () => {
    await expect(new ConsoleAccess(config, vi.fn(async () => { throw new Error('offline'); })).check(credential)).rejects.toMatchObject({ status: 503 });
    await expect(new ConsoleAccess(config, vi.fn(async () => Response.json({ ...grant, audience: 'wrong' }))).check(credential)).rejects.toMatchObject({ status: 403 });
    await expect(new ConsoleAccess(config, vi.fn(async () => new Response(null, { status: 429 }))).check(credential)).rejects.toMatchObject({ status: 429 });
  });
});
describe('DEX capability and wallet boundaries', () => {
  it('requires correct capability scope before performing reads and reports partial portfolio coverage', async () => {
    const f = fixture();
    const output = await f.service.tool('get_portfolio', { wallet: owner.address }, credential) as { complete: boolean };
    expect(output.complete).toBe(false);
    expect(f.access.check).toHaveBeenCalledWith(credential, { scope: 'portfolio:read', action: 'get_portfolio', consume: true });
    f.access.check.mockRejectedValueOnce(new Error('denied')); f.client.getBalance.mockClear();
    await expect(f.service.tool('get_portfolio', { wallet: owner.address }, credential)).rejects.toThrow('denied');
    expect(f.client.getBalance).not.toHaveBeenCalled();
  });
  it('uses existing fee router and actual shared routing; prevents arbitrary venues, tokens and slippage', async () => {
    const f = fixture();
    const prepared = await f.service.tool('prepare_swap', swap, credential) as { id: string };
    const plan = f.store.get(prepared.id);
    expect(plan.summary.interfaceFeeAmount).toBe('25000000000000');
    expect(plan.summary.netSellAmount).toBe('9975000000000000');
    expect(plan.calls.at(-1)?.to).toBe(swapFeeRouterFor(8453));
    const decoded = decodeFunctionData({ abi: SWAP_FEE_ROUTER_ABI, data: plan.calls.at(-1)!.data });
    expect(decoded.functionName).toBe('swap'); expect(decoded.args?.[1]).toBe(BigInt(swap.sellAmount));
    await expect(f.service.tool('prepare_swap', { ...swap, slippageBps: 101 }, credential)).rejects.toThrow();
    await expect(f.service.tool('prepare_swap', { ...swap, venue: 'arbitrary-router' }, credential)).rejects.toThrow('No executable');
    await expect(f.service.tool('prepare_swap', { ...swap, buyToken: 'UNKNOWN' }, credential)).rejects.toThrow('Unknown');
  });
  it('requires signed, one-use owner challenge and rejects expired plans for validation', async () => {
    const f = fixture(); const { id } = await f.service.tool('prepare_swap', swap, credential) as { id: string };
    const plan = f.store.get(id); const auth = f.store.challenge(plan, owner.address, config.AGENTS_REVIEW_ORIGIN);
    await expect(f.service.validate(id, { wallet: owner.address, message: auth.message, signature: await stranger.signMessage({ message: auth.message }) })).rejects.toThrow('Invalid review');
    const signature = await owner.signMessage({ message: auth.message });
    expect((await f.service.validate(id, { wallet: owner.address, message: auth.message, signature })).simulation.ok).toBe(true);
    await expect(f.service.validate(id, { wallet: owner.address, message: auth.message, signature })).rejects.toThrow('already used');
    plan.expiresAt = new Date(0).toISOString(); f.store.save(plan);
    const expiredAuth = f.store.challenge(plan, owner.address, config.AGENTS_REVIEW_ORIGIN);
    await expect(f.service.validate(id, { wallet: owner.address, message: expiredAuth.message, signature: await owner.signMessage({ message: expiredAuth.message }) })).rejects.toThrow('expired');
  });
  it('matches receipts against exact sender, calldata, target, value, success and validity window', async () => {
    const f = fixture(); const { id } = await f.service.tool('prepare_swap', swap, credential) as { id: string };
    let plan = f.store.get(id);
    const auth = f.store.challenge(plan, owner.address, config.AGENTS_REVIEW_ORIGIN);
    await f.service.validate(id, { wallet: owner.address, message: auth.message, signature: await owner.signMessage({ message: auth.message }) });
    plan = f.store.get(id); const expected = plan.calls[0]!; const hash = `0x${'a'.repeat(64)}` as Hex;
    f.client.getTransaction.mockResolvedValue({ from: owner.address, to: expected.to, input: '0xdead', value: BigInt(expected.value) });
    f.client.getTransactionReceipt.mockResolvedValue({ status: 'success', blockNumber: 101n });
    f.client.getBlock.mockResolvedValue({ timestamp: BigInt(Math.ceil(Date.now() / 1000)) });
    const signed = async () => { const a = f.store.challenge(f.store.get(id), owner.address, config.AGENTS_REVIEW_ORIGIN); return { wallet: owner.address, message: a.message, signature: await owner.signMessage({ message: a.message }), hash }; };
    await expect(f.service.receipt(id, await signed())).rejects.toThrow('does not match');
    f.client.getTransaction.mockResolvedValue({ from: owner.address, to: expected.to, input: expected.data, value: BigInt(expected.value) });
    expect((await f.service.receipt(id, await signed())).status).toBe('submitted');
    expect(f.store.get(id).transactionHashes).toEqual([hash]);
  });
  it('enforces HTTP origin/host checks, validates JSON arguments and advertises OAuth metadata', async () => {
    const f = fixture();
    expect((await f.app.request('http://evil.example/api/agents/capabilities')).status).toBe(403);
    expect((await f.app.request('http://localhost:8790/api/agents/capabilities', { headers: { origin: 'https://evil.example' } })).status).toBe(403);
    const meta = await (await f.app.request('http://localhost:8790/.well-known/oauth-protected-resource/api/agents/mcp')).json();
    expect(meta.resource).toBe(config.AGENTS_MCP_RESOURCE);
    expect((await f.app.request('http://localhost:8790/api/agents/tools/prepare_swap', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...swap, slippageBps: 500 }) })).status).toBe(400);
  });
  it('does not misreport a receipt provider outage as a pending transaction', async () => {
    const f = fixture();
    const hash = `0x${'b'.repeat(64)}` as Hex;
    f.client.getTransaction.mockResolvedValue({ from: owner.address, to: owner.address, value: 0n });
    f.client.getTransactionReceipt.mockRejectedValue(new Error('RPC offline'));
    await expect(f.service.tool('get_transaction', { hash }, credential)).rejects.toMatchObject({ status: 503 });
    f.client.getChainId.mockResolvedValue(1);
    await expect(f.service.tool('get_token', { token: 'USDC' }, credential)).rejects.toMatchObject({ status: 503 });
  });
  it('supports an actual MCP client initialize/list/call lifecycle', async () => {
    const f = fixture();
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost:8790/api/agents/mcp'), { requestInit: { headers: { authorization: `Bearer ${credential}` } }, fetch: async (input, init) => f.app.fetch(new Request(input, init)) });
    const client = new Client({ name: 'integration-test', version: '1.0.0' });
    await client.connect(transport);
    expect((await client.listTools()).tools.map(t => t.name)).toContain('prepare_swap');
    const result = await client.callTool({ name: 'get_token', arguments: { token: 'USDC' } });
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result)).toContain('USDC');
    await client.close();
  });
  it('uses model tools through server permissions and returns review results without signing', async () => {
    const f = fixture();
    f.service.config.AGENTS_MODEL_URL = 'https://model.example/chat/completions'; f.service.config.AGENTS_MODEL_NAME = 'test-model';
    const model = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'one', type: 'function', function: { name: 'get_token', arguments: '{"token":"USDC"}' } }] } }] })).mockResolvedValueOnce(Response.json({ choices: [{ message: { role: 'assistant', content: 'USDC uses 6 decimals.' } }] }));
    const output = await runAssistant(f.service, credential, { messages: [{ role: 'user', content: 'What are the USDC decimals?' }] }, model);
    expect(output.results[0]?.tool).toBe('get_token'); expect(output.message).toContain('6 decimals'); expect(model).toHaveBeenCalledTimes(2);
    delete f.service.config.AGENTS_MODEL_URL; delete f.service.config.AGENTS_MODEL_NAME;
  });
  it('runs Claude through the native Messages API with tool_use/tool_result turns', async () => {
    const f = fixture();
    f.service.config.AGENTS_ANTHROPIC_API_KEY = 'anthropic-test-key';
    const model = vi.fn()
      .mockResolvedValueOnce(Response.json({ content: [{ type: 'text', text: 'Checking.' }, { type: 'tool_use', id: 'toolu_1', name: 'get_token', input: { token: 'USDC' } }], stop_reason: 'tool_use' }))
      .mockResolvedValueOnce(Response.json({ content: [{ type: 'text', text: 'USDC uses 6 decimals.' }], stop_reason: 'end_turn' }));
    const output = await runAssistant(f.service, credential, { provider: 'claude', messages: [{ role: 'user', content: 'USDC decimals?' }] }, model);
    expect(output).toMatchObject({ provider: 'claude', model: 'claude-opus-5-5', message: 'USDC uses 6 decimals.' });
    const [url, init] = model.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers).toMatchObject({ 'x-api-key': 'anthropic-test-key', 'anthropic-version': '2023-06-01' });
    const first = JSON.parse(String(init.body));
    expect(first.system).toContain('Lumsian DEX assistant');
    expect(first.tools[0]).toHaveProperty('input_schema'); expect(first.tools[0].input_schema).not.toHaveProperty('$schema');
    const second = JSON.parse(String((model.mock.calls[1] as [string, RequestInit])[1].body));
    expect(second.messages.at(-1).content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_1' });
    delete f.service.config.AGENTS_ANTHROPIC_API_KEY;
  });
  it('runs ChatGPT and Gemini through their chat-completions endpoints and lets the caller choose', async () => {
    const f = fixture();
    Object.assign(f.service.config, { AGENTS_OPENAI_API_KEY: 'openai-test-key', AGENTS_OPENAI_MODEL: 'openai-test-model', AGENTS_GEMINI_API_KEY: 'gemini-test-key', AGENTS_GEMINI_MODEL: 'gemini-test-model' });
    const answer = () => Response.json({ choices: [{ message: { role: 'assistant', content: 'Hello.' } }] });
    const model = vi.fn(async () => answer());
    await runAssistant(f.service, credential, { provider: 'chatgpt', messages: [{ role: 'user', content: 'hi' }] }, model);
    const [openaiUrl, openaiInit] = model.mock.calls[0] as unknown as [string, RequestInit];
    expect(openaiUrl).toBe('https://api.openai.com/v1/chat/completions');
    expect(JSON.parse(String(openaiInit.body))).toMatchObject({ model: 'openai-test-model', max_completion_tokens: 1200, reasoning_effort: 'none' });
    expect(openaiInit.headers).toMatchObject({ authorization: 'Bearer openai-test-key' });
    const gemini = await runAssistant(f.service, credential, { provider: 'gemini', messages: [{ role: 'user', content: 'hi' }] }, model);
    const [geminiUrl, geminiInit] = model.mock.calls[1] as unknown as [string, RequestInit];
    expect(geminiUrl).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(String(geminiInit.body)).not.toContain('additionalProperties');
    expect(gemini).toMatchObject({ provider: 'gemini', model: 'gemini-test-model' });
    await expect(runAssistant(f.service, credential, { provider: 'claude', messages: [{ role: 'user', content: 'hi' }] }, model)).rejects.toMatchObject({ status: 400 });
    for (const k of ['AGENTS_OPENAI_API_KEY', 'AGENTS_OPENAI_MODEL', 'AGENTS_GEMINI_API_KEY', 'AGENTS_GEMINI_MODEL'] as const) delete f.service.config[k];
    await expect(runAssistant(f.service, credential, { messages: [{ role: 'user', content: 'hi' }] }, model)).rejects.toMatchObject({ status: 503 });
  });
  it('points unauthenticated clients at metadata on the public MCP origin', async () => {
    const f = fixture();
    f.access.check.mockRejectedValueOnce(new AgentError('A Console agent connection credential is required', 401));
    const res = await f.app.request('http://localhost:8790/api/agents/tools/get_token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"token":"USDC"}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${new URL(config.AGENTS_MCP_RESOURCE).origin}/.well-known/oauth-protected-resource/api/agents/mcp"`);
  });
  it('answers malformed JSON with 400, not a service outage', async () => {
    const f = fixture();
    const res = await f.app.request('http://localhost:8790/api/agents/tools/get_token', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${credential}` }, body: '{\\"token\\":' });
    expect(res.status).toBe(400);
  });
  it('returns assistant replies whose tool results contain bigint values', async () => {
    const f = fixture();
    Object.assign(f.service.config, { AGENTS_OPENAI_API_KEY: 'openai-test-key', AGENTS_OPENAI_MODEL: 'openai-test-model' });
    const replies = [
      { choices: [{ message: { content: null, tool_calls: [{ id: 'call-1', function: { name: 'get_portfolio', arguments: JSON.stringify({ wallet: owner.address }) } }] } }] },
      { choices: [{ message: { content: 'You hold 1 ETH.' } }] },
    ];
    const modelFetch = vi.fn(async () => Response.json(replies.shift()));
    vi.stubGlobal('fetch', modelFetch);
    try {
      const res = await f.app.fetch(new Request('http://localhost:8790/api/agents/assistant', { method: 'POST', headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'What is in my wallet?' }], wallet: owner.address, provider: 'chatgpt' }) }));
      expect(res.status).toBe(200);
      const body = await res.json() as { message: string; results: Array<{ tool: string; data: { blockNumber: string } }> };
      expect(body.message).toBe('You hold 1 ETH.');
      expect(body.results[0]).toMatchObject({ tool: 'get_portfolio', data: { blockNumber: '100' } });
      expect(modelFetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      for (const k of ['AGENTS_OPENAI_API_KEY', 'AGENTS_OPENAI_MODEL'] as const) delete f.service.config[k];
    }
  });
  it('sends reasoning_effort "none" to ChatGPT unless the env line is blank', () => {
    const base = { AGENTS_INTROSPECTION_SECRET: 's'.repeat(32), GOLDEN_FLEAS_API_KEY: 'gf_live_test_only_credential' };
    expect(configSchema.parse(base).AGENTS_OPENAI_REASONING_EFFORT).toBe('none');
    expect(configSchema.parse({ ...base, AGENTS_OPENAI_REASONING_EFFORT: '' }).AGENTS_OPENAI_REASONING_EFFORT).toBeUndefined();
    expect(configSchema.parse({ ...base, AGENTS_OPENAI_REASONING_EFFORT: 'low' }).AGENTS_OPENAI_REASONING_EFFORT).toBe('low');
  });
  it('treats blank provider lines in the env file as not configured', () => {
    const parsed = configSchema.parse({ AGENTS_INTROSPECTION_SECRET: 's'.repeat(32), GOLDEN_FLEAS_API_KEY: 'gf_live_test_only_credential', AGENTS_ANTHROPIC_API_KEY: '', AGENTS_ANTHROPIC_MODEL: '', AGENTS_OPENAI_API_KEY: ' ', AGENTS_OPENAI_MODEL: 'openai-test-model', AGENTS_GEMINI_API_KEY: '', AGENTS_MODEL_URL: '' });
    expect(parsed.AGENTS_ANTHROPIC_API_KEY).toBeUndefined();
    expect(parsed.AGENTS_ANTHROPIC_MODEL).toBe('claude-opus-5-5');
    expect(parsed.AGENTS_OPENAI_API_KEY).toBeUndefined();
    expect(parsed.AGENTS_MODEL_URL).toBeUndefined();
  });
  it('lists configured providers without exposing keys', async () => {
    const f = fixture();
    Object.assign(f.service.config, { AGENTS_ANTHROPIC_API_KEY: 'secret-a', AGENTS_GEMINI_API_KEY: 'secret-g', AGENTS_GEMINI_MODEL: 'gemini-test-model' });
    const body = await (await f.app.request('http://localhost:8790/api/agents/capabilities')).text();
    expect(JSON.parse(body).assistant).toEqual({ configured: true, providers: [{ id: 'claude', label: 'Claude', model: 'claude-opus-5-5' }, { id: 'gemini', label: 'Gemini', model: 'gemini-test-model' }] });
    expect(body).not.toContain('secret-');
    delete f.service.config.AGENTS_ANTHROPIC_API_KEY; delete f.service.config.AGENTS_GEMINI_API_KEY; delete f.service.config.AGENTS_GEMINI_MODEL;
  });
});
