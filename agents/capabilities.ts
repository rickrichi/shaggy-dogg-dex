import { createPublicClient, encodeFunctionData, erc20Abi, formatUnits, getAddress, http, isAddress, TransactionNotFoundError, TransactionReceiptNotFoundError, verifyMessage } from 'viem';
import { base } from 'viem/chains';

import { getTokensForChain } from '../src/config/tokens.js';
import { quoteSmartRoutes, routeSwapCall } from '../src/lib/amm/smart-routing.js';
import { splitSwapFee, swapFeeRouterFor, withSwapFee } from '../src/lib/amm/swap-fee.js';

import { AgentError, swapInput, toolDefinitions } from './contracts.js';

import type { Address, Chain, Hex, PublicClient } from 'viem';
import type { Token } from '../src/config/tokens.js';
import type { ConsoleAccess } from './access.js';
import type { AgentConfig } from './config.js';
import type { ToolName } from './contracts.js';
import type { PlanStore } from './plans.js';
import type { PlanCall,SwapPlan } from './plans.js';

export class DexCapabilities {
  readonly client: PublicClient;
  readonly tokens = getTokensForChain(8453);
  constructor(readonly config: AgentConfig, readonly access: Pick<ConsoleAccess, 'check'>, readonly store: PlanStore, client?: PublicClient) {
    this.client = client ?? createPublicClient({ chain: base as Chain, transport: http(`${config.GOLDEN_FLEAS_RPC_BASE.replace(/\/$/, '')}/base`, { timeout: 12000, retryCount: 0, fetchOptions: { headers: { authorization: `Bearer ${config.GOLDEN_FLEAS_API_KEY}` } } }) });
  }
  token(input: string): Token {
    const matches = this.tokens.filter(t => t.address.toLowerCase() === input.toLowerCase() || t.symbol.toLowerCase() === input.toLowerCase());
    if (matches.length !== 1) throw new AgentError('Unknown or ambiguous Base token; use a registered contract address');
    return matches[0]!;
  }
  async tool(name: ToolName, input: unknown, credential: string) {
    const definition = toolDefinitions[name];
    if (!definition) throw new AgentError('Unknown tool', 404);
    const parsed = definition.schema.parse(input);
    await this.access.check(credential, { scope: definition.scope, action: name, consume: true });
    if (await this.client.getChainId() !== 8453) throw new AgentError('RPC network does not match Base mainnet', 503);
    switch (name) {
      case 'get_token': return { chainId: 8453, token: this.token((parsed as { token: string }).token), source: 'DEX token registry' };
      case 'get_portfolio': return this.portfolio((parsed as { wallet: string }).wallet);
      case 'get_transaction': return this.transaction((parsed as { hash: Hex }).hash);
      case 'get_swap_quotes': return this.quotes(swapInput.parse(parsed));
      case 'prepare_swap': return this.prepare(swapInput.parse(parsed));
    }
  }
  async portfolio(wallet: string) {
    const owner = getAddress(wallet), block = await this.client.getBlockNumber();
    const erc20s = this.tokens.filter(t => t.kind === 'erc20');
    const [native, balances] = await Promise.all([
      this.client.getBalance({ address: owner, blockNumber: block }),
      this.client.multicall({ blockNumber: block, allowFailure: true, contracts: erc20s.map(t => ({ address: t.address as Address, abi: erc20Abi, functionName: 'balanceOf' as const, args: [owner] as const })) }),
    ]);
    return { chainId: 8453, wallet: owner, blockNumber: block, observedAt: new Date().toISOString(), source: 'Lumsian RPC', coverage: 'Registered Base tokens only; excludes undiscovered tokens and LP/staking positions', complete: false, tokens: [
      { token: this.tokens.find(t => t.kind === 'native'), balance: native, formatted: formatUnits(native, 18) },
      ...balances.map((b, i) => b.status === 'success' ? { token: erc20s[i], balance: b.result, formatted: formatUnits(b.result as bigint, erc20s[i]!.decimals) } : { token: erc20s[i], balance: null, error: 'Balance unavailable' }),
    ] };
  }
  async transaction(hash: Hex) {
    let tx;
    try { tx = await this.client.getTransaction({ hash }); }
    catch (e) { if (e instanceof TransactionNotFoundError) throw new AgentError('Transaction not found on Base', 404); throw new AgentError('Transaction lookup temporarily unavailable', 503); }
    let receipt;
    try { receipt = await this.client.getTransactionReceipt({ hash }); }
    catch (e) { if (!(e instanceof TransactionReceiptNotFoundError)) throw new AgentError('Receipt lookup temporarily unavailable', 503); }
    return { chainId: 8453, hash, status: receipt?.status ?? 'pending', from: tx.from, to: tx.to, value: tx.value, blockNumber: receipt?.blockNumber ?? null, gasUsed: receipt?.gasUsed ?? null, source: 'Lumsian RPC', observedAt: new Date().toISOString() };
  }
  async quoted(input: ReturnType<typeof swapInput.parse>) {
    const sell = this.token(input.sellToken), buy = this.token(input.buyToken);
    if (sell.address.toLowerCase() === buy.address.toLowerCase()) throw new AgentError('Select different tokens');
    const amount = BigInt(input.sellAmount), split = splitSwapFee(amount);
    const result = await quoteSmartRoutes(this.client, sell, buy, split.net);
    const quotes = input.venue ? result.quotes.filter(q => q.route.venue === input.venue) : result.quotes;
    if (!quotes.length) throw new AgentError('No executable quote from the selected venues', 422);
    return { sell, buy, amount, split, result, quotes };
  }
  async quotes(input: ReturnType<typeof swapInput.parse>) {
    const q = await this.quoted(input);
    return { chainId: 8453, sellToken: q.sell, buyToken: q.buy, sellAmount: input.sellAmount, netSellAmount: q.split.net, interfaceFeeBps: 25, interfaceFeeAmount: q.split.fee, blockNumber: q.result.blockNumber, observedAt: new Date(q.result.observedAt).toISOString(), expiresAt: new Date(q.result.observedAt + 30000).toISOString(), quotes: q.quotes.map(item => ({ venue: item.route.venue, router: item.route.router, amountOut: item.output, minimumAmountOut: item.output * BigInt(10000 - input.slippageBps) / 10000n, route: item.route })), excludedVenues: [...new Set(q.result.excluded.map(q => q.route.venue))], source: 'Shared DEX smart routing via Lumsian RPC' };
  }
  async prepare(input: ReturnType<typeof swapInput.parse>) {
    const q = await this.quoted(input), best = q.quotes[0]!, wallet = getAddress(input.wallet);
    const minimum = best.output * BigInt(10000 - input.slippageBps) / 10000n;
    const expiresAt = new Date(Date.now() + 600000).toISOString();
    const venueCall = routeSwapCall(best.route, q.sell, q.buy, q.split.net, minimum, wallet, BigInt(Math.floor(Date.parse(expiresAt) / 1000)));
    const feeRouter = swapFeeRouterFor(8453);
    if (!feeRouter) throw new AgentError('Base interface fee router is not configured', 503);
    const swap = withSwapFee(feeRouter, venueCall, q.sell, q.amount);
    const calls: PlanCall[] = [];
    if (q.sell.kind === 'erc20') {
      const allowance = await this.client.readContract({ address: q.sell.address, abi: erc20Abi, functionName: 'allowance', args: [wallet, feeRouter] });
      if (allowance < q.amount) {
        if (allowance > 0n) calls.push({ to: q.sell.address, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [feeRouter, 0n] }), value: '0', kind: 'approval' });
        calls.push({ to: q.sell.address, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [feeRouter, q.amount] }), value: '0', kind: 'approval' });
      }
    }
    calls.push({ to: swap.address, data: encodeFunctionData(swap), value: (swap.value ?? 0n).toString(), kind: 'swap' });
    const plan = this.store.create({ wallet, chainId: 8453, expiresAt, status: 'prepared', summary: { sellToken: q.sell, buyToken: q.buy, sellAmount: input.sellAmount, quotedAmountOut: best.output.toString(), minimumAmountOut: minimum.toString(), venue: best.route.venue, slippageBps: input.slippageBps, interfaceFeeBps: 25, interfaceFeeAmount: q.split.fee.toString(), netSellAmount: q.split.net.toString(), spender: feeRouter }, calls, simulation: { ok: false, reason: 'Not simulated' }, transactionHashes: [], createdAt: new Date().toISOString() });
    plan.simulation = await this.simulate(plan); this.store.save(plan);
    return { ...this.publicPlan(plan), reviewUrl: `${this.config.AGENTS_REVIEW_ORIGIN}/agents/review/${plan.id}` };
  }
  publicPlan(plan: SwapPlan) { const { validatedAt: _, validatedStep: __, ...publicPlan } = plan; return publicPlan; }
  async simulate(plan: SwapPlan) {
    const call = plan.calls[plan.transactionHashes.length];
    if (!call) return { ok: false, reason: 'Plan already completed' };
    try { await this.client.call({ account: plan.wallet, to: call.to, data: call.data, value: BigInt(call.value) }); return { ok: true }; }
    catch { return { ok: false, reason: 'Next transaction could not be simulated. Check balance, allowance and RPC availability.' }; }
  }
  async verifyReview(plan: SwapPlan, body: { wallet: string; message: string; signature: Hex }, allowExpired = false) {
    this.store.assertActive(plan, body.wallet, allowExpired);
    if (!isAddress(body.wallet) || !await verifyMessage({ address: plan.wallet, message: body.message, signature: body.signature })) throw new AgentError('Invalid review signature', 403);
    this.store.consumeChallenge(plan.id, body.wallet, body.message);
  }
  async validate(id: string, body: { wallet: string; message: string; signature: Hex }) {
    const plan = this.store.get(id); await this.verifyReview(plan, body);
    if (await this.client.getChainId() !== 8453) throw new AgentError('RPC network does not match Base mainnet', 503);
    const q = await this.quoted(swapInput.parse({ wallet: plan.wallet, sellToken: plan.summary.sellToken.address, buyToken: plan.summary.buyToken.address, sellAmount: plan.summary.sellAmount, slippageBps: plan.summary.slippageBps, venue: plan.summary.venue }));
    if (q.quotes[0]!.output < BigInt(plan.summary.minimumAmountOut)) throw new AgentError('Price moved beyond approved minimum; prepare a new swap', 409);
    plan.simulation = await this.simulate(plan);
    plan.validatedAt = Date.now(); plan.validatedStep = plan.transactionHashes.length;
    this.store.save(plan); return this.publicPlan(plan);
  }
  async receipt(id: string, body: { wallet: string; message: string; signature: Hex; hash: Hex }) {
    const plan = this.store.get(id); await this.verifyReview(plan, body, true);
    if (await this.client.getChainId() !== 8453) throw new AgentError('RPC network does not match Base mainnet', 503);
    if (!plan.simulation.ok || plan.validatedStep !== plan.transactionHashes.length || !plan.validatedAt) throw new AgentError('Validate this plan before sending', 409);
    const expected = plan.calls[plan.transactionHashes.length]!;
    const [tx, receipt] = await Promise.all([this.client.getTransaction({ hash: body.hash }), this.client.getTransactionReceipt({ hash: body.hash })]);
    const block = await this.client.getBlock({ blockNumber: receipt.blockNumber });
    if (receipt.status !== 'success' || tx.from.toLowerCase() !== plan.wallet.toLowerCase() || tx.to?.toLowerCase() !== expected.to.toLowerCase() || tx.input.toLowerCase() !== expected.data.toLowerCase() || tx.value !== BigInt(expected.value) || Number(block.timestamp) * 1000 < Date.parse(plan.createdAt) - 1000 || Number(block.timestamp) * 1000 > Date.parse(plan.expiresAt)) throw new AgentError('Receipt does not match the approved plan', 409);
    this.store.addReceipt(plan, body.hash); return this.publicPlan(plan);
  }
}
