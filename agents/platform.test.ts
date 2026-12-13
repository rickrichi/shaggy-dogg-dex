// @vitest-environment node -- server code: happy-dom's browser Request drops the Origin header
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
import type { LimitOrderPlan, SwapPlan } from './plans.js';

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
    const plan = f.store.get(prepared.id) as SwapPlan;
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
  it('prices tokens from small probe quotes and reports mark and sale values separately', async () => {
    const f = fixture();
    // Every V3 venue quotes 100 USDC (1e8) whatever the amount: the 0.001 ETH probe is already
    // over $1, so the unit price is 100 / 0.001 = 100000, and selling 2 ETH still returns only 100.
    const out = await f.service.tool('get_prices', { tokens: [{ token: 'ETH', amount: '2000000000000000000' }, { token: 'USDC', amount: '5000000' }] }, credential) as { prices: Array<Record<string, unknown>>; totalMarkValueUsd: string; totalSaleValueUsd: string; unpriced: string[] };
    expect(f.access.check).toHaveBeenCalledWith(credential, { scope: 'dex:quote', action: 'get_prices', consume: true });
    expect(out.prices[0]).toMatchObject({ unitPriceUsd: '100000', markValueUsd: '200000', saleValueUsd: '100' });
    expect(out.prices[1]).toMatchObject({ unitPriceUsd: '1', markValueUsd: '5', saleValueUsd: '5' });
    expect(out).toMatchObject({ totalMarkValueUsd: '200005', totalSaleValueUsd: '105', unpriced: [] });
    expect(out.prices[0]).not.toHaveProperty('markE18');
    await expect(f.service.tool('get_prices', { tokens: [] }, credential)).rejects.toThrow();
  });
  it('prices decimal token units as other tools report them and echoes what it priced', async () => {
    const f = fixture();
    // The 2026-12-09 failure: 0.05593 WETH from get_positions, converted to base units by the model
    // with three zeros too many, priced as 55.93 WETH. Units need no conversion.
    const out = await f.service.tool('get_prices', { tokens: [{ token: 'ETH', units: '0.002' }, { token: 'USDC', units: '5' }] }, credential) as { prices: Array<Record<string, unknown>> };
    expect(out.prices[0]).toMatchObject({ amount: 2000000000000000n, pricedUnits: '0.002 ETH', markValueUsd: '200' });
    expect(out.prices[1]).toMatchObject({ amount: 5000000n, pricedUnits: '5 USDC', markValueUsd: '5' });
    const raw = await f.service.tool('get_prices', { tokens: [{ token: 'ETH', amount: '2000000000000000' }] }, credential) as { prices: Array<Record<string, unknown>> };
    expect(raw.prices[0]).toMatchObject({ pricedUnits: '0.002 ETH', markValueUsd: '200' });
    await expect(f.service.tool('get_prices', { tokens: [{ token: 'ETH', units: '1', amount: '1' }] }, credential)).rejects.toThrow();
    await expect(f.service.tool('get_prices', { tokens: [{ token: 'USDC', units: '1.0000001' }] }, credential)).rejects.toThrow('USDC has 6 decimals');
    await expect(f.service.tool('get_prices', { tokens: [{ token: 'ETH', units: '1e3' }] }, credential)).rejects.toThrow();
  });
  it('reports staking and LP positions under portfolio:read and flags failed reads as incomplete', async () => {
    const f = fixture();
    f.client.multicall.mockImplementation(async ({ contracts }: { contracts: Array<{ functionName: string }> }) => contracts.map(() => ({ status: 'failure' })) as never);
    const out = await f.service.tool('get_positions', { wallet: owner.address }, credential) as { staking: unknown[]; liquidity: unknown[]; proStaking: unknown; complete: boolean };
    expect(f.access.check).toHaveBeenCalledWith(credential, { scope: 'portfolio:read', action: 'get_positions', consume: true });
    expect(out).toMatchObject({ staking: [], liquidity: [], proStaking: null, complete: false });
  });
  it('reads MEV status under mev:read, newest entries first, without needing the Base RPC', async () => {
    const f = fixture();
    const recent = Array.from({ length: 12 }, (_, i) => ({ t: `2026-12-0${(i % 9) + 1}T00:00:0${i % 10}Z`, block: String(i) }));
    const hostFetch = vi.fn(async () => new Response(JSON.stringify({ updatedAt: new Date().toISOString(), healthy: 12, total: 12, recent })));
    vi.stubGlobal('fetch', hostFetch);
    try {
      const out = await f.service.tool('get_mev_status', {}, credential) as { bot: string; stale: boolean; summary: { healthy: number; recent: unknown[] } };
      expect(f.access.check).toHaveBeenCalledWith(credential, { scope: 'mev:read', action: 'get_mev_status', consume: true });
      expect(hostFetch).toHaveBeenCalledWith('https://dex.lumsian.com/api/mev/authority/summary', expect.objectContaining({ redirect: 'error' }));
      expect(f.client.getChainId).not.toHaveBeenCalled();
      expect(out).toMatchObject({ bot: 'overview', stale: false, summary: { healthy: 12 } });
      expect(out.summary.recent).toHaveLength(6);
      expect(out.summary.recent[0]).toMatchObject({ t: '2026-12-09T00:00:08Z' });
      expect(out.summary.recent[5]).toBe('… 7 more older entries omitted');
      await expect(f.service.tool('get_mev_status', { bot: 'not-a-bot' }, credential)).rejects.toThrow();
    } finally { vi.unstubAllGlobals(); }
  });
  it('prepares a CoW limit order and records only the exact signed order CoW accepted', async () => {
    const f = fixture();
    const big = 10n ** 30n;
    f.client.readContract.mockImplementation((async ({ functionName }: { functionName: string }) => (functionName === 'allowance' || functionName === 'balanceOf' ? big : 0n)) as never);
    await expect(f.service.tool('prepare_limit_order', { wallet: owner.address, sellToken: 'ETH', buyToken: 'USDC', sellAmount: '1000', limitPrice: '2000' }, credential)).rejects.toThrow(/WETH/);
    const prepared = await f.service.tool('prepare_limit_order', { wallet: owner.address, sellToken: 'WETH', buyToken: 'USDC', sellAmount: '1000000000000000000', limitPrice: '2000.5', expiryHours: 48 }, credential) as { id: string; kind: string; calls: unknown[]; reviewUrl: string; order: { buyAmount: string; receiver: string } };
    expect(f.access.check).toHaveBeenCalledWith(credential, { scope: 'dex:prepare', action: 'prepare_limit_order', consume: true });
    expect(prepared).toMatchObject({ kind: 'limit_order', calls: [], order: { buyAmount: '2000500000', receiver: owner.address } });
    expect(prepared.reviewUrl).toMatch(/\/agents\/review-order\//);
    const sign = async () => { const { message } = f.store.challenge(f.store.get(prepared.id), owner.address, 'http://localhost:5173'); return { wallet: owner.address, message, signature: await owner.signMessage({ message }) }; };
    await f.service.validate(prepared.id, await sign());
    const plan = f.store.get(prepared.id) as LimitOrderPlan;
    const uid = f.service.orderUid(plan);
    expect(uid).toHaveLength(2 + 112);
    expect(uid.endsWith(plan.order.validTo.toString(16).padStart(8, '0'))).toBe(true);
    const cow = vi.fn(async () => new Response('{}', { status: 200 }));
    await expect(f.service.recordOrder(prepared.id, { ...(await sign()), orderUid: `0x${'1'.repeat(112)}` }, cow)).rejects.toThrow('Order does not match the approved plan');
    expect(cow).not.toHaveBeenCalled();
    await expect(f.service.recordOrder(prepared.id, { ...(await sign()), orderUid: uid }, vi.fn(async () => new Response('', { status: 404 })))).rejects.toThrow('not accepted');
    const recorded = await f.service.recordOrder(prepared.id, { ...(await sign()), orderUid: uid }, cow) as { status: string; orderUid: string; cowOrderUrl: string };
    expect(cow).toHaveBeenCalledWith(`https://api.cow.fi/base/api/v1/orders/${uid}`, expect.anything());
    expect(recorded).toMatchObject({ status: 'submitted', orderUid: uid });
    expect(recorded.cowOrderUrl).toContain(uid);
  });
  it('reports arbitrage execution and diagnoses Base submissions the executor guard skipped', async () => {
    const f = fixture();
    const tx = `0x${'a'.repeat(64)}` as Hex;
    const summary = { updatedAt: new Date().toISOString(), chains: [{ chain: 'base', mode: 'live', lastBlockAt: new Date().toISOString(),
      execution: { attempts: 118, reverted: 115, landed: 3, notIncluded: 0, realizedLossWei: '779256364949044' },
      risk: { paused: false, dailyLossLimitWei: '0', realizedLossWei: '0', consecutiveFailures: 0, maxConsecutiveFailures: 1000 },
      submissions: [{ t: '2026-12-07T15:35:54Z', block: '100', tx, status: 'reverted', pair: 'WETH/USDC' }] }] };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(summary)));
    f.client.getTransaction.mockResolvedValue({ from: owner.address, to: owner.address, value: 0n, input: '0x', gas: 400000n } as never);
    f.client.getTransactionReceipt.mockResolvedValue({ status: 'success', blockNumber: 111n, transactionIndex: 84, gasUsed: 31000n, effectiveGasPrice: 10n,
      logs: [{ address: '0x52fd2973b490a2c810e090967501f1effea3eae6', topics: ['0x9cc71d794f23c2c14975cbf69fb36d5e2c347cd8a8eab5f190a88ed44259686c', `0x${'0'.repeat(24)}833589fcd6edb6e08f4c7c32d4f71b54bda02913`, `0x${'0'.repeat(63)}1`], data: `0x${(111).toString(16).padStart(64, '0')}` }] } as never);
    try {
      const out = await f.service.tool('get_arb_execution', { part: 'base', diagnose: true }, credential) as unknown as { parts: { base: { lifetime: Record<string, unknown>; guardrails: Record<string, unknown> } }; baseDiagnosis: { outcomes: Record<string, number>; transactions: Array<Record<string, unknown>> } };
      expect(f.access.check).toHaveBeenCalledWith(credential, { scope: 'mev:read', action: 'get_arb_execution', consume: true });
      expect(out.parts.base.lifetime).toMatchObject({ revertRate: '97.5%', realizedLossEth: '0.000779256364949044' });
      expect(out.parts.base.guardrails).toMatchObject({ dailyLossLimit: 'disabled (0 = no daily loss limit)', consecutiveFailureLimit: '0 of 1000' });
      expect(out.baseDiagnosis.outcomes).toEqual({ 'skipped: Expired': 1 });
      expect(out.baseDiagnosis.transactions[0]).toMatchObject({ botStatus: 'reverted', onChain: 'success', blocksLate: 11, feePaidEth: '0.00000000000031' });
    } finally { vi.unstubAllGlobals(); }
  });
  it('replays an on-chain revert on the previous block to tell a lost race from a bad trade', async () => {
    const f = fixture();
    f.client.getTransaction.mockResolvedValue({ from: owner.address, to: owner.address, value: 0n, input: '0x1234', gas: 300000n } as never);
    f.client.getTransactionReceipt.mockResolvedValue({ status: 'reverted', blockNumber: 50n, transactionIndex: 3, gasUsed: 90000n, effectiveGasPrice: 1n, logs: [] } as never);
    f.client.call.mockResolvedValueOnce({ data: '0x' });
    const raced = await f.service.tool('get_transaction', { hash: `0x${'b'.repeat(64)}` }, credential) as { revertDiagnosis: Record<string, unknown> };
    expect(raced.revertDiagnosis).toMatchObject({ replayedAtBlock: 49n, replay: 'succeeded' });
    expect(f.client.call).toHaveBeenLastCalledWith(expect.objectContaining({ blockNumber: 49n, data: '0x1234' }));
    f.client.call.mockRejectedValueOnce(Object.assign(new Error('execution reverted'), { cause: { reason: 'Too little received' } }));
    const bad = await f.service.tool('get_transaction', { hash: `0x${'b'.repeat(64)}` }, credential) as { revertDiagnosis: Record<string, unknown> };
    expect(bad.revertDiagnosis).toMatchObject({ replay: 'reverted', reason: 'Too little received' });
  });
  it('prepares a Tier 2 change as a signing link and never calls the control endpoint', async () => {
    const f = fixture();
    const hostFetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ chains: [{ chain: 'base', tier2: { enabled: true, authorityEnabled: false, eligible: false, reason: 'burn-in', agreementRate: 0.5, samples: 10 } }] }));
    vi.stubGlobal('fetch', hostFetch);
    try {
      const out = await f.service.tool('prepare_mev_tier2', { enabled: true }, credential) as Record<string, unknown>;
      expect(f.access.check).toHaveBeenCalledWith(credential, { scope: 'mev:control', action: 'prepare_mev_tier2', consume: true });
      expect(hostFetch).toHaveBeenCalledTimes(1);
      expect(hostFetch.mock.calls[0]![0]).toBe('https://dex.lumsian.com/api/mev/arb/summary');
      expect(hostFetch.mock.calls[0]![1]).not.toHaveProperty('method');
      expect(out).toMatchObject({ currentlyEnabled: false, alreadyInRequestedState: false, reviewUrl: 'http://localhost:5173/mev?tier2=on' });
      expect(out.warning).toMatch(/burn-in/);
    } finally { vi.unstubAllGlobals(); }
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
  it('streams assistant replies to clients that accept NDJSON, starting before the model answers', async () => {
    const f = fixture();
    Object.assign(f.service.config, { AGENTS_OPENAI_API_KEY: 'openai-test-key', AGENTS_OPENAI_MODEL: 'openai-test-model' });
    let answer!: () => void;
    const modelReady = new Promise<void>(resolve => { answer = resolve; });
    const modelFetch = vi.fn(async () => { await modelReady; return Response.json({ choices: [{ message: { content: 'Hello.' } }] }); });
    vi.stubGlobal('fetch', modelFetch);
    const post = (body: unknown, accept = 'application/x-ndjson') => f.app.fetch(new Request('http://localhost:8790/api/agents/assistant', { method: 'POST', headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json', accept }, body: JSON.stringify(body) }));
    const parse = (text: string) => text.trim().split('\n').map(l => JSON.parse(l) as { type: string; data?: { message: string }; status?: number; message?: string });
    try {
      const res = await post({ messages: [{ role: 'user', content: 'Hi' }], provider: 'chatgpt' });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/x-ndjson');
      const reader = res.body!.getReader();
      const first = new TextDecoder().decode((await reader.read()).value);
      expect(parse(first)).toEqual([{ type: 'started' }]);
      expect(modelFetch).toHaveBeenCalledTimes(1);
      answer();
      let rest = '';
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += new TextDecoder().decode(chunk.value);
      expect(parse(rest).at(-1)).toMatchObject({ type: 'result', data: { message: 'Hello.', provider: 'chatgpt' } });

      const failed = parse(await (await post({ messages: [{ role: 'user', content: 'Hi' }], provider: 'gemini' })).text());
      expect(failed.at(-1)).toEqual({ type: 'error', status: 400, message: 'gemini is not configured on this deployment' });

      vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('socket hang up at 10.0.0.1'); }));
      const broken = await (await post({ messages: [{ role: 'user', content: 'Hi' }], provider: 'chatgpt' })).text();
      expect(parse(broken).at(-1)).toMatchObject({ type: 'error' });
      expect(broken).not.toContain('10.0.0.1');

      const invalid = await post({ messages: [] });
      expect(invalid.status).toBe(400);
      expect(invalid.headers.get('content-type')).toContain('application/json');

      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ choices: [{ message: { content: 'Plain.' } }] })));
      const plain = await post({ messages: [{ role: 'user', content: 'Hi' }], provider: 'chatgpt' }, 'application/json');
      expect(plain.headers.get('content-type')).toBe('application/json');
      expect(await plain.json()).toMatchObject({ message: 'Plain.' });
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
