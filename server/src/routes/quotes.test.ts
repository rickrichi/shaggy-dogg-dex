import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { env } from '../env.js'

import { mountQuoteRoutes } from './quotes.js'

describe('quote routes (0x v2)', () => {
  const origUrl = env.AGGREGATOR_URL
  const origKey = env.AGGREGATOR_API_KEY

  afterEach(() => {
    ;(env as { AGGREGATOR_URL: string }).AGGREGATOR_URL = origUrl
    ;(env as { AGGREGATOR_API_KEY?: string }).AGGREGATOR_API_KEY = origKey
    vi.restoreAllMocks()
  })

  it('returns 405 on GET /api/quote instead of 404', async () => {
    const app = new Hono()
    mountQuoteRoutes(app)
    const res = await app.request('/api/quote')
    expect(res.status).toBe(405)
    expect(await res.json()).toEqual({
      success: false,
      error: 'method_not_allowed: use POST /api/quote',
    })
  })

  it('forwards POST /api/quote to 0x v2 /swap/allowance-holder/quote with 0x-version: v2 and slippageBps', async () => {
    ;(env as { AGGREGATOR_URL: string }).AGGREGATOR_URL = 'https://api.0x.org'
    ;(env as { AGGREGATOR_API_KEY?: string }).AGGREGATOR_API_KEY = 'test-0x-v2-api-key'

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          buyAmount: '1658250000',
          sellAmount: '1000000000000000000',
          transaction: {
            to: '0x0000000000001ff3684f28c67538d4d072c22734',
            data: '0xdeadbeef',
            value: '1000000000000000000',
            gas: '185000',
            gasPrice: '12000000',
          },
          issues: {
            allowance: {
              spender: '0x0000000000001ff3684f28c67538d4d072c22734',
            },
          },
          route: {
            fills: [{ source: 'Uniswap_V3', proportionBps: '10000' }],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )

    const app = new Hono()
    mountQuoteRoutes(app)
    const res = await app.request('/api/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chainId: 8453,
        sellToken: '0x4200000000000000000000000000000000000006',
        buyToken: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        sellAmount: '1000000000000000000',
        takerAddress: '0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98',
        slippageBps: 75,
      }),
    })

    expect(res.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [calledUrl, calledInit] = fetchSpy.mock.calls[0]!
    const parsedUrl = new URL(String(calledUrl))
    expect(parsedUrl.pathname).toBe('/swap/allowance-holder/quote')
    expect(parsedUrl.searchParams.get('slippageBps')).toBe('75')
    expect(parsedUrl.searchParams.get('taker')).toBe('0x9dc0a2e92cc1f08050d2c5f560a45229ccf47c98')
    expect(calledInit?.headers).toMatchObject({
      '0x-version': 'v2',
      '0x-api-key': 'test-0x-v2-api-key',
    })

    const body = await res.json()
    expect(body).toEqual({
      success: true,
      data: {
        to: '0x0000000000001ff3684f28c67538d4d072c22734',
        data: '0xdeadbeef',
        value: '1000000000000000000',
        allowanceTarget: '0x0000000000001ff3684f28c67538d4d072c22734',
        buyAmount: '1658250000',
        sellAmount: '1000000000000000000',
        gas: '185000',
        gasPrice: '12000000',
        sources: [{ name: 'Uniswap_V3', proportion: '1' }],
      },
    })
  })
})
