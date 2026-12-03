/**
 * Vercel Edge handler for swap quotes (`/api/quote`).
 *
 * Mirrors `server/src/routes/quotes.ts`: uses 0x Swap API v2 (`/swap/allowance-holder/quote`
 * with `0x-version: v2` and `slippageBps`) when `AGGREGATOR_API_KEY` is configured, and falls
 * back to canonical Base Mainnet Uniswap V3 `QuoterV2` + `SwapRouter02` calldata otherwise so
 * quotes succeed with zero Render cold-start dependency.
 *
 * @runtime edge
 */
import { createPublicClient, encodeFunctionData, formatUnits, type Hex, http, parseAbi } from 'viem'
import { base } from 'viem/chains'
import { z } from 'zod'

export const config = { runtime: 'edge' }

const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform((a) => `0x${a.slice(2).toLowerCase()}` as Hex)
const QuoteReq = z.object({
  chainId: z.number().int().positive(),
  sellToken: Address,
  buyToken: Address,
  sellAmount: z.string().regex(/^\d+$/).optional(),
  buyAmount: z.string().regex(/^\d+$/).optional(),
  takerAddress: Address.optional(),
  slippageBps: z.number().int().min(1).max(500).default(50),
}).refine((v) => (v.sellAmount ? !v.buyAmount : !!v.buyAmount),
  { path: ['sellAmount'], message: 'Provide exactly one of sellAmount or buyAmount' })

type QuoteInput = z.infer<typeof QuoteReq>

interface QuoteData {
  to: string
  data: string
  value: string
  allowanceTarget?: string
  buyAmount: string
  sellAmount: string
  gas?: string
  gasPrice?: string
  sources?: Array<{ name: string; proportion: string }>
}

const BASE_WETH: Hex = '0x4200000000000000000000000000000000000006'
const NATIVE_SENTINEL: Hex = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
const BASE_V3_QUOTER_V2: Hex = '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a'
const BASE_V3_SWAP_ROUTER_02: Hex = '0x2626664c2603336E57B271c5C0b26F421741e481'
const BASE_FEE_TIERS = [100, 500, 3000, 10000] as const

const QUOTER_V2_ABI = parseAbi([
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
  'function quoteExactOutputSingle((address tokenIn, address tokenOut, uint256 amount, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountIn, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
])

const SWAP_ROUTER_02_ABI = parseAbi([
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) external payable returns (uint256 amountOut)',
])

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

function baseRpcClient() {
  const gfKey = process.env.GOLDEN_FLEAS_API_KEY
  const gfBase = (process.env.GOLDEN_FLEAS_RPC_BASE ?? 'https://rpc.lumsian.com/api/v1').replace(/\/+$/, '')
  if (gfKey) {
    return createPublicClient({
      chain: base,
      transport: http(`${gfBase}/base`, { fetchOptions: { headers: { Authorization: `Bearer ${gfKey}` } } }),
    })
  }
  return createPublicClient({ chain: base, transport: http(process.env.BASE_RPC_URL ?? 'https://mainnet.base.org') })
}

function normalizeBaseToken(token: Hex): { wrapped: Hex; isNative: boolean } {
  if (token === NATIVE_SENTINEL) return { wrapped: BASE_WETH, isNative: true }
  return { wrapped: token, isNative: false }
}

async function quoteBaseUniswapV3(req: QuoteInput): Promise<QuoteData | null> {
  const client = baseRpcClient()
  const sell = normalizeBaseToken(req.sellToken)
  const buy = normalizeBaseToken(req.buyToken)
  if (sell.wrapped === buy.wrapped) return null

  if (req.sellAmount) {
    const amountIn = BigInt(req.sellAmount)
    const settled = await Promise.allSettled(
      BASE_FEE_TIERS.map(async (fee) => {
        const { result } = await client.simulateContract({
          address: BASE_V3_QUOTER_V2,
          abi: QUOTER_V2_ABI,
          functionName: 'quoteExactInputSingle',
          args: [{ tokenIn: sell.wrapped, tokenOut: buy.wrapped, amountIn, fee, sqrtPriceLimitX96: 0n }],
        })
        return { fee, amountOut: result[0], gasEstimate: result[3] }
      }),
    )
    let best: { fee: number; amountOut: bigint; gasEstimate: bigint } | null = null
    for (const r of settled) {
      if (r.status === 'fulfilled' && r.value.amountOut > 0n && (!best || r.value.amountOut > best.amountOut)) {
        best = r.value
      }
    }
    if (!best) return null
    const minOut = (best.amountOut * BigInt(10_000 - req.slippageBps)) / 10_000n
    const recipient = req.takerAddress ?? '0x0000000000000000000000000000000000000000'
    const calldata = encodeFunctionData({
      abi: SWAP_ROUTER_02_ABI,
      functionName: 'exactInputSingle',
      args: [{
        tokenIn: sell.wrapped,
        tokenOut: buy.wrapped,
        fee: best.fee,
        recipient,
        amountIn,
        amountOutMinimum: minOut,
        sqrtPriceLimitX96: 0n,
      }],
    })
    return {
      to: BASE_V3_SWAP_ROUTER_02,
      data: calldata,
      value: sell.isNative ? amountIn.toString() : '0',
      ...(sell.isNative ? {} : { allowanceTarget: BASE_V3_SWAP_ROUTER_02 }),
      buyAmount: best.amountOut.toString(),
      sellAmount: amountIn.toString(),
      gas: best.gasEstimate.toString(),
      sources: [{ name: `Uniswap_V3_${formatUnits(BigInt(best.fee), 4)}%`, proportion: '1' }],
    }
  }

  const amountOut = BigInt(req.buyAmount!)
  const settled = await Promise.allSettled(
    BASE_FEE_TIERS.map(async (fee) => {
      const { result } = await client.simulateContract({
        address: BASE_V3_QUOTER_V2,
        abi: QUOTER_V2_ABI,
        functionName: 'quoteExactOutputSingle',
        args: [{ tokenIn: sell.wrapped, tokenOut: buy.wrapped, amount: amountOut, fee, sqrtPriceLimitX96: 0n }],
      })
      return { fee, amountIn: result[0], gasEstimate: result[3] }
    }),
  )
  let best: { fee: number; amountIn: bigint; gasEstimate: bigint } | null = null
  for (const r of settled) {
    if (r.status === 'fulfilled' && r.value.amountIn > 0n && (!best || r.value.amountIn < best.amountIn)) {
      best = r.value
    }
  }
  if (!best) return null
  return {
    to: BASE_V3_SWAP_ROUTER_02,
    data: '0x',
    value: sell.isNative ? best.amountIn.toString() : '0',
    ...(sell.isNative ? {} : { allowanceTarget: BASE_V3_SWAP_ROUTER_02 }),
    buyAmount: amountOut.toString(),
    sellAmount: best.amountIn.toString(),
    gas: best.gasEstimate.toString(),
    sources: [{ name: `Uniswap_V3_${formatUnits(BigInt(best.fee), 4)}%`, proportion: '1' }],
  }
}

function parseZeroExV2Response(j: Record<string, unknown>): QuoteData {
  const tx = (typeof j['transaction'] === 'object' && j['transaction'] !== null ? j['transaction'] : {}) as Record<string, unknown>
  const issues = (typeof j['issues'] === 'object' && j['issues'] !== null ? j['issues'] : {}) as Record<string, unknown>
  const allowance = (typeof issues['allowance'] === 'object' && issues['allowance'] !== null ? issues['allowance'] : {}) as Record<string, unknown>
  const route = (typeof j['route'] === 'object' && j['route'] !== null ? j['route'] : {}) as Record<string, unknown>

  const data: QuoteData = {
    to: String(tx['to'] ?? j['to'] ?? ''),
    data: String(tx['data'] ?? j['data'] ?? ''),
    value: String(tx['value'] ?? j['value'] ?? '0'),
    buyAmount: String(j['buyAmount'] ?? '0'),
    sellAmount: String(j['sellAmount'] ?? '0'),
  }

  const spender = allowance['spender'] ?? j['allowanceTarget']
  if (typeof spender === 'string' && spender) data.allowanceTarget = spender

  const gas = tx['gas'] ?? j['gas']
  if (typeof gas === 'string' || typeof gas === 'number') data.gas = String(gas)

  const gasPrice = tx['gasPrice'] ?? j['gasPrice']
  if (typeof gasPrice === 'string' || typeof gasPrice === 'number') data.gasPrice = String(gasPrice)

  if (Array.isArray(route['fills']) && route['fills'].length > 0) {
    data.sources = (route['fills'] as Array<Record<string, unknown>>).map((f) => ({
      name: String(f['source'] ?? 'unknown'),
      proportion: typeof f['proportionBps'] === 'string' || typeof f['proportionBps'] === 'number'
        ? String(Number(f['proportionBps']) / 10_000)
        : '1',
    }))
  } else if (Array.isArray(j['sources']) && j['sources'].length > 0) {
    data.sources = j['sources'] as Array<{ name: string; proportion: string }>
  }

  return data
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') {
    return jsonResponse({ success: false, error: 'method_not_allowed: use POST /api/quote' }, 405)
  }

  let parsedBody: unknown
  try {
    parsedBody = await req.json()
  } catch {
    return jsonResponse({ success: false, error: 'invalid_json' }, 400)
  }

  const checked = QuoteReq.safeParse(parsedBody)
  if (!checked.success) {
    return jsonResponse({ success: false, error: checked.error.issues[0]?.message ?? 'invalid_request' }, 400)
  }
  const input = checked.data

  const baseUrl = (process.env.AGGREGATOR_URL ?? 'https://api.0x.org').replace(/\/+$/, '')
  const apiKey = process.env.AGGREGATOR_API_KEY
  const isDefaultZeroEx = /(^https?:\/\/)?api\.0x\.org$/i.test(baseUrl)

  if (isDefaultZeroEx && !apiKey) {
    if (input.chainId === base.id) {
      try {
        const onchain = await quoteBaseUniswapV3(input)
        if (!onchain) return jsonResponse({ success: false, error: 'no_route_found', chainId: input.chainId }, 404)
        return jsonResponse({ success: true, data: onchain })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return jsonResponse({ success: false, error: `onchain_quote_failed:${msg.slice(0, 160)}`, chainId: input.chainId }, 502)
      }
    }
    return jsonResponse({ success: false, error: 'aggregator_api_key_unconfigured', chainId: input.chainId }, 503)
  }

  if (!input.sellAmount) {
    return jsonResponse({ success: false, error: 'buyAmount_unsupported_in_0x_v2', chainId: input.chainId }, 400)
  }

  const url = new URL(`${baseUrl}/swap/allowance-holder/quote`)
  url.searchParams.set('chainId', String(input.chainId))
  url.searchParams.set('sellToken', input.sellToken)
  url.searchParams.set('buyToken', input.buyToken)
  url.searchParams.set('sellAmount', input.sellAmount)
  url.searchParams.set('slippageBps', String(input.slippageBps))
  if (input.takerAddress) url.searchParams.set('taker', input.takerAddress)

  const headers: Record<string, string> = { accept: 'application/json', '0x-version': 'v2' }
  if (apiKey) headers['0x-api-key'] = apiKey

  try {
    const r = await fetch(url, { headers, cache: 'no-store' })
    if (!r.ok) {
      const body = await r.text().catch(() => '')
      return jsonResponse({ success: false, error: `upstream_${r.status}${body ? `:${body}` : ''}`, chainId: input.chainId }, 502)
    }
    const j = (await r.json()) as Record<string, unknown>
    return jsonResponse({ success: true, data: parseZeroExV2Response(j) })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return jsonResponse({ success: false, error: `upstream_unreachable:${msg.slice(0, 160)}`, chainId: input.chainId }, 502)
  }
}
