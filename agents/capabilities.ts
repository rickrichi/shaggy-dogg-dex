import { concat, createPublicClient, encodeFunctionData, erc20Abi, formatUnits, getAddress, hashTypedData, http, isAddress, parseUnits, toHex, TransactionNotFoundError, TransactionReceiptNotFoundError, verifyMessage } from 'viem';
import { base } from 'viem/chains';

import { getTokensForChain } from '../src/config/tokens.js';
import { quoteSmartRoutes, routeSwapCall } from '../src/lib/amm/smart-routing.js';
import { splitSwapFee, swapFeeRouterFor, withSwapFee } from '../src/lib/amm/swap-fee.js';
import { buildLimitOrder, COW_NATIVE_BUY_TOKEN, COW_SETTLEMENT, COW_VAULT_RELAYER, cowDomain, cowOrderUrl, minBuyAmount, ORDER_TYPES, PARTNER_FEE_BPS } from '../src/lib/limit/cow.js';

import { AgentError, limitInput, priceInput, swapInput, toolDefinitions } from './contracts.js';
import { arbExecution, mevStatus, prepareTier2 } from './mev.js';
import { discoverPositions } from './positions.js';

import type { Address, Chain, Hex, PublicClient } from 'viem';
import type { Token } from '../src/config/tokens.js';
import type { ConsoleAccess } from './access.js';
import type { AgentConfig } from './config.js';
import type { ToolName } from './contracts.js';
import type { MevBot } from './mev.js';
import type { PlanStore } from './plans.js';
import type { LimitOrderPlan, Plan, PlanCall } from './plans.js';

const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const BASE_WETH = '0x4200000000000000000000000000000000000006';
/** keccak256("ArbSkipped(address,uint8,uint256)") from ArbExecutorV6. */
const ARB_SKIPPED_TOPIC = '0x9cc71d794f23c2c14975cbf69fb36d5e2c347cd8a8eab5f190a88ed44259686c';
const SKIP_REASONS = ['None', 'Expired', 'NoSpread', 'ExpectedTooLow'];
const SKIP_MEANING = [
  'No reason recorded.',
  'The transaction landed after its target block (observed = the block it landed in); the opportunity was priced for an earlier block.',
  'No price gap left between the pools when it executed: someone else closed the spread first or the price moved.',
  'The gap still existed but was too small for the required profit (observed = the best expected output).',
];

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
    // MEV tools read the bot hosts, not Base, so an RPC outage must not block them.
    if (!definition.scope.startsWith('mev:') && await this.client.getChainId() !== 8453) throw new AgentError('RPC network does not match Base mainnet', 503);
    switch (name) {
      case 'get_token': return { chainId: 8453, token: this.token((parsed as { token: string }).token), source: 'DEX token registry' };
      case 'get_portfolio': return this.portfolio((parsed as { wallet: string }).wallet);
      case 'get_transaction': return this.transaction((parsed as { hash: Hex }).hash);
      case 'get_swap_quotes': return this.quotes(swapInput.parse(parsed));
      case 'prepare_swap': return this.prepare(swapInput.parse(parsed));
      case 'prepare_limit_order': return this.prepareLimit(limitInput.parse(parsed));
      case 'get_prices': return this.prices(priceInput.parse(parsed));
      case 'get_mev_status': return mevStatus(this.config, (parsed as { bot: MevBot }).bot);
      case 'get_arb_execution': return this.arbReport(parsed as { part: 'all' | 'base' | 'ethereum' | 'backrun'; submissions: number; status?: string; diagnose: boolean });
      case 'prepare_mev_tier2': return prepareTier2(this.config, (parsed as { enabled: boolean }).enabled);
      case 'get_positions': return discoverPositions(this.client, (parsed as { wallet: string }).wallet);
    }
  }
  /** The arbitrage report, optionally with Base submissions checked on-chain (Base is the chain this RPC reads). */
  async arbReport(input: { part: 'all' | 'base' | 'ethereum' | 'backrun'; submissions: number; status?: string; diagnose: boolean }) {
    const report = await arbExecution(this.config, input);
    const base = report.parts.base as { submissions: { newestFirst: Array<Record<string, unknown> | null> } } | undefined;
    if (!input.diagnose || !base) return report;
    const rows = base.submissions.newestFirst.filter((r): r is Record<string, unknown> => !!r && typeof r.tx === 'string' && /^0x[0-9a-fA-F]{64}$/.test(r.tx)).slice(0, 10);
    const checked = [];
    for (let i = 0; i < rows.length; i += 3) {
      checked.push(...await Promise.all(rows.slice(i, i + 3).map(async row => {
        try {
          const t = await this.transaction(row.tx as Hex);
          const skip = (t as { arbSkipped?: Array<{ reason: string }> }).arbSkipped?.[0];
          const late = t.blockNumber !== null && typeof row.block === 'string' ? Number(t.blockNumber - BigInt(row.block)) : null;
          return { tx: row.tx, botStatus: row.status, onChain: t.status, outcome: skip ? `skipped: ${skip.reason}` : t.status === 'reverted' ? `reverted (replay ${(t as { revertDiagnosis?: { replay: string } }).revertDiagnosis?.replay ?? 'n/a'})` : t.status === 'success' ? 'executed' : 'pending', sentForBlock: row.block ?? null, landedBlock: t.blockNumber, blocksLate: late, feePaidEth: t.feePaidEth };
        } catch (e) { return { tx: row.tx, botStatus: row.status, outcome: 'lookup failed', error: e instanceof AgentError ? e.message : 'unavailable' }; }
      })));
    }
    const tally: Record<string, number> = {};
    for (const c of checked) tally[c.outcome] = (tally[c.outcome] ?? 0) + 1;
    const lates = checked.map(c => ('blocksLate' in c ? c.blocksLate : null)).filter((v): v is number => typeof v === 'number').sort((a, b) => a - b);
    const fees = checked.reduce((sum, c) => sum + ('feePaidEth' in c && c.feePaidEth ? Number(c.feePaidEth) : 0), 0);
    return { ...report, baseDiagnosis: { checked: checked.length, outcomes: tally, blocksLate: lates.length ? { min: lates[0], median: lates[Math.floor(lates.length / 2)], max: lates.at(-1) } : null, feesPaidEth: fees.toFixed(12), transactions: checked, note: 'Base blocks are about 2 seconds. "skipped: Expired" means the executor guard refused a trade that landed after its target block; the fee is all it cost.' } };
  }
  private async bestOut(sell: Token, buy: Token, amount: bigint) {
    if (sell.address.toLowerCase() === buy.address.toLowerCase()) return amount;
    try { return (await quoteSmartRoutes(this.client, sell, buy, amount)).best?.output ?? null; } catch { return null; }
  }
  /** USDC for selling `amount`: direct, else through WETH (tokens whose only pool pairs with WETH). */
  private async usdcFor(token: Token, amount: bigint) {
    const usdc = this.token(BASE_USDC), weth = this.token(BASE_WETH);
    const direct = await this.bestOut(token, usdc, amount);
    if (direct !== null || token.kind === 'native' || token.address.toLowerCase() === weth.address.toLowerCase()) return direct === null ? null : { out: direct, via: 'USDC' };
    const wethOut = await this.bestOut(token, weth, amount);
    const out = wethOut === null ? null : await this.bestOut(weth, usdc, wethOut);
    return out === null ? null : { out, via: 'WETH' };
  }
  /**
   * Price of one whole token in USDC, scaled by 1e18 for sub-cent tokens. Quoting a whole token
   * misprices high-value tokens (1 cbBTC exhausts thin pools), so probe small amounts first and
   * grow until the quote is large enough to be precise.
   */
  private async unitPrice(token: Token) {
    const d = BigInt(token.decimals);
    let last: { probe: bigint; out: bigint; via: string } | null = null;
    for (const exp of [d - 3n, d, d + 3n, d + 6n]) {
      if (exp < 0n) continue;
      const probe = 10n ** exp, q = await this.usdcFor(token, probe);
      if (q === null || q.out === 0n) continue;
      last = { probe, ...q };
      if (q.out >= 1_000_000n) break; // at least $1 quoted: precise enough
    }
    return last && { priceE18: last.out * 10n ** d * 10n ** 12n / last.probe, via: last.via };
  }
  async prices(input: ReturnType<typeof priceInput.parse>) {
    const items = input.tokens.map(item => {
      const token = this.token(item.token);
      if (item.units !== undefined && (item.units.split('.')[1]?.length ?? 0) > token.decimals) throw new AgentError(`${token.symbol} has ${token.decimals} decimals; units "${item.units}" has more`, 400);
      return { token, amount: item.units !== undefined ? parseUnits(item.units, token.decimals) : item.amount === undefined ? undefined : BigInt(item.amount) };
    });
    const blockNumber = await this.client.getBlockNumber();
    const priced: Array<{ token: Token } & Record<string, unknown>> = [];
    // A few tokens at a time keeps a 25-token request within RPC rate limits.
    for (let i = 0; i < items.length; i += 4) {
      priced.push(...await Promise.all(items.slice(i, i + 4).map(async ({ token, amount }) => {
        const unit = await this.unitPrice(token);
        if (!unit) return { token, amount: amount ?? null, error: 'No USDC or WETH route on the DEX venues' };
        const base = { token, amount: amount ?? null, ...(amount === undefined ? {} : { pricedUnits: `${formatUnits(amount, token.decimals)} ${token.symbol}` }), unitPriceUsd: formatUnits(unit.priceE18, 18), pricedVia: unit.via };
        if (amount === undefined) return base;
        const markUsdcE18 = amount * unit.priceE18 / 10n ** BigInt(token.decimals);
        const sale = amount === 0n ? { out: 0n } : await this.usdcFor(token, amount);
        return { ...base, markValueUsd: formatUnits(markUsdcE18, 18), markE18: markUsdcE18, ...(sale === null ? { saleValueError: 'No quote for selling this amount' } : { saleValueUsd: formatUnits(sale.out, 6), saleE18: sale.out * 10n ** 12n }) };
      })));
    }
    const sum = (key: 'markE18' | 'saleE18') => priced.reduce((s, p) => s + ((p as Record<string, unknown>)[key] as bigint | undefined ?? 0n), 0n);
    const anyAmount = items.some(i => i.amount !== undefined);
    return { chainId: 8453, blockNumber, observedAt: new Date().toISOString(), quoteToken: 'USDC', basis: 'unitPriceUsd comes from small live DEX quotes into USDC (or through WETH); markValueUsd = amount × unit price; saleValueUsd = what selling that whole amount would return now, including price impact. USDC treated as USD; interface fee excluded.', prices: priced.map(({ markE18: _m, saleE18: _s, ...p }: Record<string, unknown>) => p), ...(anyAmount ? { totalMarkValueUsd: formatUnits(sum('markE18'), 18), totalSaleValueUsd: formatUnits(sum('saleE18'), 18) } : {}), unpriced: priced.filter(p => 'error' in p).map(p => p.token.symbol), source: 'Shared DEX smart routing via Lumsian RPC' };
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
    const feeWei = receipt ? receipt.gasUsed * receipt.effectiveGasPrice : null;
    // ArbExecutorV6 soft-fail guard (D:/aave-mev contracts): a skipped trade succeeds on-chain with only this event.
    const skips = (receipt?.logs ?? []).filter(l => l.topics[0] === ARB_SKIPPED_TOPIC && l.topics.length >= 3).map(l => {
      const code = Number(BigInt(l.topics[2]!));
      return { executor: l.address, quote: getAddress(`0x${l.topics[1]!.slice(26)}`), reason: SKIP_REASONS[code] ?? `code ${code}`, observed: l.data.length >= 66 ? BigInt(l.data.slice(0, 66)) : null, meaning: SKIP_MEANING[code] ?? 'Unknown skip reason.' };
    });
    const diagnosis = receipt?.status === 'reverted' && tx.to ? await this.replayRevert(tx, receipt.blockNumber) : undefined;
    return { chainId: 8453, hash, status: receipt?.status ?? 'pending', from: tx.from, to: tx.to, value: tx.value, blockNumber: receipt?.blockNumber ?? null, transactionIndex: receipt?.transactionIndex ?? null, gasUsed: receipt?.gasUsed ?? null, feePaidWei: feeWei, feePaidEth: feeWei === null ? null : formatUnits(feeWei, 18), ...(diagnosis ? { revertDiagnosis: diagnosis } : {}), ...(skips.length ? { arbSkipped: skips, note: 'Succeeded on-chain but did not trade: the arbitrage executor’s soft-fail guard re-checked the trade and skipped it, spending only the guard’s gas. Bots may count these as reverted.' } : {}), source: 'Lumsian RPC', observedAt: new Date().toISOString() };
  }
  /**
   * Replays a reverted call on the state before its block. Success there means the trade was valid
   * until something earlier in the same block changed the state (typically a competitor taking the
   * opportunity first); a revert there means the call would have failed anyway, with its reason.
   */
  private async replayRevert(tx: { from: Address; to: Address | null; input: Hex; value: bigint; gas: bigint }, blockNumber: bigint) {
    const atBlock = blockNumber - 1n;
    try {
      await this.client.call({ account: tx.from, to: tx.to!, data: tx.input, value: tx.value, gas: tx.gas, blockNumber: atBlock });
      return { replayedAtBlock: atBlock, replay: 'succeeded', meaning: 'The call works on the state before its block, so the opportunity was real when sent. Something earlier in the same block changed that state first, most likely a competing transaction (lost race), or the price moved within the block.' };
    } catch (e) {
      const err = e as { shortMessage?: string; details?: string; cause?: { data?: unknown; reason?: string; shortMessage?: string } };
      const reason = err.cause?.reason ?? err.details ?? err.cause?.shortMessage ?? err.shortMessage ?? 'unknown';
      const historical = /missing trie node|header not found|state.*not available|pruned/i.test(String(reason));
      if (historical) return { replayedAtBlock: atBlock, replay: 'unavailable', meaning: 'The RPC no longer keeps state for that block, so the revert cannot be replayed.' };
      return { replayedAtBlock: atBlock, replay: 'reverted', reason: String(reason).slice(0, 300), ...(typeof err.cause?.data === 'string' ? { revertData: err.cause.data.slice(0, 202) } : {}), meaning: 'The call also fails on the state before its block, so it would have reverted even without competition: the trade itself was not executable (for example stale prices, a too-tight minimum, or a contract check).' };
    }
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
  /** Exact-amount approval calls so `spender` may pull `amount` (reset to zero first, as some tokens require). */
  private async approvalCalls(token: Token, wallet: Address, spender: Address, amount: bigint): Promise<PlanCall[]> {
    if (token.kind !== 'erc20') return [];
    const allowance = await this.client.readContract({ address: token.address, abi: erc20Abi, functionName: 'allowance', args: [wallet, spender] });
    if (allowance >= amount) return [];
    return [
      ...(allowance > 0n ? [{ to: token.address, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, 0n] }), value: '0', kind: 'approval' as const }] : []),
      { to: token.address, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] }), value: '0', kind: 'approval' as const },
    ];
  }
  async prepareLimit(input: ReturnType<typeof limitInput.parse>) {
    const sell = this.token(input.sellToken), buy = this.token(input.buyToken), wallet = getAddress(input.wallet);
    if (sell.kind !== 'erc20') throw new AgentError('Limit orders sell ERC-20 tokens; use WETH instead of ETH');
    if (sell.address.toLowerCase() === buy.address.toLowerCase()) throw new AgentError('Select different tokens');
    const sellAmount = BigInt(input.sellAmount);
    const buyAmount = minBuyAmount(sellAmount, sell.decimals, input.limitPrice, buy.decimals);
    if (buyAmount <= 0n) throw new AgentError('Limit price is too small for this amount');
    const validTo = Math.floor(Date.now() / 1000) + input.expiryHours * 3600;
    const order = buildLimitOrder({ sellToken: sell.address, buyToken: buy.kind === 'native' ? COW_NATIVE_BUY_TOKEN : buy.address, owner: wallet, sellAmount, buyAmount, validTo });
    let market: bigint | null = null;
    try { market = (await quoteSmartRoutes(this.client, sell, buy, sellAmount)).best?.output ?? null; } catch { market = null; }
    const balance = await this.client.readContract({ address: sell.address, abi: erc20Abi, functionName: 'balanceOf', args: [wallet] });
    const calls = await this.approvalCalls(sell, wallet, COW_VAULT_RELAYER, sellAmount);
    // The review window is short; the signed order itself stays open on CoW until validTo.
    const expiresAt = new Date(Math.min(validTo * 1000, Date.now() + 3600000)).toISOString();
    const plan = this.store.create<LimitOrderPlan>({
      kind: 'limit_order', wallet, chainId: 8453, expiresAt, status: 'prepared',
      summary: { sellToken: sell, buyToken: buy, sellAmount: sellAmount.toString(), minimumBuyAmount: buyAmount.toString(), limitPrice: input.limitPrice, marketAmountOut: market?.toString() ?? null, validTo, partnerFeeBps: PARTNER_FEE_BPS, spender: COW_VAULT_RELAYER, settlement: COW_SETTLEMENT },
      order: { ...order, sellAmount: order.sellAmount.toString(), buyAmount: order.buyAmount.toString(), feeAmount: order.feeAmount.toString() },
      calls, simulation: { ok: false, reason: 'Not simulated' }, transactionHashes: [], createdAt: new Date().toISOString(),
    });
    plan.simulation = calls.length ? await this.simulate(plan) : { ok: true }; this.store.save(plan);
    const premiumBps = market && market > 0n ? Number((buyAmount - market) * 10000n / market) : null;
    return {
      ...this.publicPlan(plan),
      orderExpiresAt: new Date(validTo * 1000).toISOString(),
      limitVsMarket: premiumBps === null ? 'No current DEX quote to compare' : `${(premiumBps / 100).toFixed(2)}% ${premiumBps >= 0 ? 'above' : 'below'} the current DEX quote`,
      ...(balance < sellAmount ? { warning: `Wallet holds ${formatUnits(balance, sell.decimals)} ${sell.symbol}, less than the order sells; CoW will not fill it until the balance covers it.` } : {}),
      reviewUrl: `${this.config.AGENTS_REVIEW_ORIGIN}/agents/review-order/${plan.id}`,
    };
  }
  /** CoW order UID = EIP-712 order digest ‖ owner ‖ validTo, so it proves which order was signed. */
  orderUid(plan: LimitOrderPlan): Hex {
    const o = plan.order;
    const digest = hashTypedData({ domain: cowDomain(8453), types: ORDER_TYPES, primaryType: 'Order', message: { ...o, sellAmount: BigInt(o.sellAmount), buyAmount: BigInt(o.buyAmount), feeAmount: BigInt(o.feeAmount) } });
    return concat([digest, plan.wallet, toHex(o.validTo, { size: 4 })]).toLowerCase() as Hex;
  }
  async recordOrder(id: string, body: { wallet: string; message: string; signature: Hex; orderUid: Hex }, request: typeof fetch = fetch) {
    const plan = this.store.get(id);
    if (plan.kind !== 'limit_order') throw new AgentError('Not a limit-order plan', 400);
    // The review window may close after CoW accepted the order; the UID match below is the proof, so recording still works.
    await this.verifyReview(plan, body, true);
    if (plan.transactionHashes.length !== plan.calls.length) throw new AgentError('Complete the approval transactions first', 409);
    if (body.orderUid.toLowerCase() !== this.orderUid(plan)) throw new AgentError('Order does not match the approved plan', 409);
    let response: Response;
    try { response = await request(`https://api.cow.fi/base/api/v1/orders/${body.orderUid}`, { redirect: 'error', signal: AbortSignal.timeout(10000) }); }
    catch { throw new AgentError('CoW Protocol did not answer; retry recording the order', 503); }
    if (response.status === 404) throw new AgentError('CoW Protocol has not accepted this order', 409);
    if (!response.ok) throw new AgentError(`CoW Protocol answered HTTP ${response.status}; retry recording the order`, 503);
    this.store.recordOrder(plan, body.orderUid.toLowerCase() as Hex);
    return { ...this.publicPlan(plan), cowOrderUrl: cowOrderUrl(8453, body.orderUid) };
  }
  publicPlan(plan: Plan) { const { validatedAt: _, validatedStep: __, ...publicPlan } = plan; return publicPlan; }
  async simulate(plan: Plan) {
    const call = plan.calls[plan.transactionHashes.length];
    if (!call) return { ok: false, reason: 'Plan already completed' };
    try { await this.client.call({ account: plan.wallet, to: call.to, data: call.data, value: BigInt(call.value) }); return { ok: true }; }
    catch { return { ok: false, reason: 'Next transaction could not be simulated. Check balance, allowance and RPC availability.' }; }
  }
  async verifyReview(plan: Plan, body: { wallet: string; message: string; signature: Hex }, allowExpired = false) {
    this.store.assertActive(plan, body.wallet, allowExpired);
    if (!isAddress(body.wallet) || !await verifyMessage({ address: plan.wallet, message: body.message, signature: body.signature })) throw new AgentError('Invalid review signature', 403);
    this.store.consumeChallenge(plan.id, body.wallet, body.message);
  }
  async validate(id: string, body: { wallet: string; message: string; signature: Hex }) {
    const plan = this.store.get(id); await this.verifyReview(plan, body);
    if (await this.client.getChainId() !== 8453) throw new AgentError('RPC network does not match Base mainnet', 503);
    if (plan.kind === 'limit_order') {
      plan.simulation = plan.calls[plan.transactionHashes.length] ? await this.simulate(plan) : await this.orderReady(plan);
      plan.validatedAt = Date.now(); plan.validatedStep = plan.transactionHashes.length;
      this.store.save(plan); return this.publicPlan(plan);
    }
    const q = await this.quoted(swapInput.parse({ wallet: plan.wallet, sellToken: plan.summary.sellToken.address, buyToken: plan.summary.buyToken.address, sellAmount: plan.summary.sellAmount, slippageBps: plan.summary.slippageBps, venue: plan.summary.venue }));
    if (q.quotes[0]!.output < BigInt(plan.summary.minimumAmountOut)) throw new AgentError('Price moved beyond approved minimum; prepare a new swap', 409);
    plan.simulation = await this.simulate(plan);
    plan.validatedAt = Date.now(); plan.validatedStep = plan.transactionHashes.length;
    this.store.save(plan); return this.publicPlan(plan);
  }
  /** Before the order signature: CoW pulls the sell amount at fill time, so balance and allowance must cover it. */
  private async orderReady(plan: LimitOrderPlan) {
    const token = plan.summary.sellToken.address as Address, amount = BigInt(plan.summary.sellAmount); // ERC-20 only, checked at preparation
    const [allowance, balance] = await Promise.all([
      this.client.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [plan.wallet, COW_VAULT_RELAYER] }),
      this.client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [plan.wallet] }),
    ]);
    if (allowance < amount) return { ok: false, reason: 'CoW vault relayer allowance is below the sell amount.' };
    if (balance < amount) return { ok: false, reason: 'Wallet balance is below the sell amount.' };
    return { ok: true };
  }
  async receipt(id: string, body: { wallet: string; message: string; signature: Hex; hash: Hex }) {
    const plan = this.store.get(id); await this.verifyReview(plan, body, true);
    if (await this.client.getChainId() !== 8453) throw new AgentError('RPC network does not match Base mainnet', 503);
    if (!plan.simulation.ok || plan.validatedStep !== plan.transactionHashes.length || !plan.validatedAt) throw new AgentError('Validate this plan before sending', 409);
    const expected = plan.calls[plan.transactionHashes.length];
    if (!expected) throw new AgentError('No transaction remains in this plan', 409);
    const [tx, receipt] = await Promise.all([this.client.getTransaction({ hash: body.hash }), this.client.getTransactionReceipt({ hash: body.hash })]);
    const block = await this.client.getBlock({ blockNumber: receipt.blockNumber });
    if (receipt.status !== 'success' || tx.from.toLowerCase() !== plan.wallet.toLowerCase() || tx.to?.toLowerCase() !== expected.to.toLowerCase() || tx.input.toLowerCase() !== expected.data.toLowerCase() || tx.value !== BigInt(expected.value) || Number(block.timestamp) * 1000 < Date.parse(plan.createdAt) - 1000 || Number(block.timestamp) * 1000 > Date.parse(plan.expiresAt)) throw new AgentError('Receipt does not match the approved plan', 409);
    this.store.addReceipt(plan, body.hash); return this.publicPlan(plan);
  }
}
