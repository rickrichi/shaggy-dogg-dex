// src/lib/analytics-ssr.ts
// SSR no-op helper retained for compatibility after retiring the `/api/analytics` backend queue.

export async function flushAnalyticsForRequest(
  _fetcher?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): Promise<void> {
  // Analytics dispatches client-side to GA4 / Mixpanel only.
}
