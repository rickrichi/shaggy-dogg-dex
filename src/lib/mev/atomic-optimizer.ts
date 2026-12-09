// Exact two-pool arbitrage optimizer in integer token base units (BigInt): Uniswap V2-style
// floor arithmetic, a loan premium rounded up, and branch-and-bound over the trade size with a
// certified upper bound from the concave continuous model. Reports a feasible size, its exact net
// profit and the most it can be below the true integer optimum, even when the search budget runs
// out. A model of independent constant-product pools with standard ERC-20s, not live state.

export interface IntPool {
  reserveIn: bigint;
  reserveOut: bigint;
  /** γ = feeNum / feeDen, e.g. 997 / 1000 for 0.30%. */
  feeNum: bigint;
  feeDen: bigint;
}

export function intPool(
  reserveIn: bigint,
  reserveOut: bigint,
  feeNum = 997n,
  feeDen = 1000n
): IntPool {
  if (!(reserveIn > 0n && reserveOut > 0n && feeNum > 0n && feeNum <= feeDen))
    throw new RangeError("invalid pool");
  return { reserveIn, reserveOut, feeNum, feeDen };
}

/** ⌊γq·out / (in + γq)⌋ in base units. */
export function intOut(p: IntPool, q: bigint): bigint {
  if (q < 0n) throw new RangeError("negative input");
  const x = q * p.feeNum;
  return (x * p.reserveOut) / (p.reserveIn * p.feeDen + x);
}

export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new RangeError("square root of negative integer");
  if (n < 2n) return n;
  let x = 1n << BigInt((n.toString(2).length + 1) >> 1);
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
}

/** Floor division that rounds toward −∞ for negative numerators too. */
function floorDiv(n: bigint, d: bigint): bigint {
  const q = n / d;
  return n % d !== 0n && n < 0n !== d < 0n ? q - 1n : q;
}

export interface OptimizeOptions {
  premiumNum?: bigint;
  premiumDen?: bigint;
  /** Stop refining once the bound is within this many base units of the best found. */
  tolerance?: bigint;
  maxNodes?: number;
}

export interface OptimizeResult {
  amount: bigint;
  output: bigint;
  net: bigint;
  upperBound: bigint;
  nodes: number;
  /** upperBound − net: the certified maximum shortfall from the integer optimum. */
  gap: bigint;
}

/** Exact net of trading q: out(out(q)) − q − ⌈q·premium⌉ − fixed; 0 for q = 0 (no trade). */
export function exactNet(
  first: IntPool,
  second: IntPool,
  q: bigint,
  fixed: bigint,
  premiumNum = 5n,
  premiumDen = 10_000n
): bigint {
  if (q === 0n) return 0n;
  const fee = (q * premiumNum + premiumDen - 1n) / premiumDen;
  return intOut(second, intOut(first, q)) - q - fee - fixed;
}

/** Max-heap keyed on the upper bound. */
class BoundHeap {
  private h: Array<[bigint, bigint, bigint]> = [];
  get size() {
    return this.h.length;
  }
  peek() {
    return this.h[0];
  }
  push(item: [bigint, bigint, bigint]) {
    const h = this.h;
    h.push(item);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (h[p]![0] >= h[i]![0]) break;
      [h[p], h[i]] = [h[i]!, h[p]!];
      i = p;
    }
  }
  pop() {
    const h = this.h;
    const top = h[0]!;
    const end = h.pop()!;
    if (h.length) {
      h[0] = end;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < h.length && h[l]![0] > h[m]![0]) m = l;
        if (r < h.length && h[r]![0] > h[m]![0]) m = r;
        if (m === i) break;
        [h[m], h[i]] = [h[i]!, h[m]!];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Best integer size in [0, cap] for buying on `first` (base → intermediate) and selling on
 * `second` (intermediate → base), net of the premium and fixed costs, with a certified bound.
 */
export function optimizeExact(
  first: IntPool,
  second: IntPool,
  cap: bigint,
  fixed: bigint,
  opts: OptimizeOptions = {}
): OptimizeResult {
  const pn = opts.premiumNum ?? 5n;
  const pd = opts.premiumDen ?? 10_000n;
  const tolerance = opts.tolerance ?? 10n;
  const maxNodes = opts.maxNodes ?? 50_000;
  if (cap < 0n || fixed < 0n || pn < 0n || tolerance < 0n || maxNodes < 0 || pd <= 0n)
    throw new RangeError("invalid parameters");

  const A = first.feeNum * second.feeNum * first.reserveOut * second.reserveOut;
  const B = first.feeDen * second.feeDen * first.reserveIn * second.reserveIn;
  const C = first.feeNum * (second.feeDen * second.reserveIn + second.feeNum * first.reserveOut);
  const mN = pd + pn; // m = mN / pd

  const none = { amount: 0n, output: 0n, net: 0n, upperBound: 0n, nodes: 0, gap: 0n };
  // A/B ≤ m: no size beats the premium even before fixed costs.
  if (cap === 0n || A * pd <= B * mN) return none;

  const net = (q: bigint) => exactNet(first, second, q, fixed, pn, pd);

  // Tangent of the concave Π(q) = Aq/(B + Cq) − m q − K at the midpoint, evaluated at the
  // better end of [lo, hi]: an upper bound on every integer in the interval.
  const bound = (lo: bigint, hi: bigint) => {
    const t = (lo + hi) / 2n;
    const den = B + C * t;
    const L = den * den * pd;
    const value = A * t * den * pd - mN * t * den * den - fixed * L; // ÷ L
    const slope = A * B * pd - mN * den * den; // ÷ L
    const edge = slope >= 0n ? hi : lo;
    return floorDiv(value + slope * (edge - t), L);
  };

  let seed = (isqrt((A * B * pd) / mN) - B) / C;
  if (seed < 1n) seed = 1n;
  if (seed > cap) seed = cap;

  let bestQ = 0n;
  let best = 0n;
  const consider = (q: bigint) => {
    const v = net(q);
    if (v > best) {
      bestQ = q;
      best = v;
    }
  };
  for (const q of new Set([1n, cap, seed, seed + 1n > cap ? cap : seed + 1n])) consider(q);

  const heap = new BoundHeap();
  let discarded = best;
  const push = (lo: bigint, hi: bigint) => {
    if (lo > hi) return;
    const ub = bound(lo, hi);
    if (ub > best + tolerance) heap.push([ub, lo, hi]);
    else if (ub > discarded) discarded = ub;
  };
  push(1n, cap);
  let nodes = 0;
  while (heap.size && heap.peek()![0] > best + tolerance && nodes < maxNodes) {
    const [, lo, hi] = heap.pop();
    nodes++;
    const mid = (lo + hi) / 2n;
    consider(mid);
    push(lo, mid - 1n);
    push(mid + 1n, hi);
  }
  let upper = best > discarded ? best : discarded;
  if (heap.size && heap.peek()![0] > upper) upper = heap.peek()![0];
  return {
    amount: bestQ,
    output: intOut(second, intOut(first, bestQ)),
    net: best,
    upperBound: upper,
    nodes,
    gap: upper - best,
  };
}
