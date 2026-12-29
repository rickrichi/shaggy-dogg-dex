// Cross-DEX arbitrage sizing on idealized constant-product pools (x·y = k): swap output, the
// buy-on-A / sell-on-B route, its analytic optimal input and the screening gates. A screening and
// sizing model only: the bots accept a trade on a simulation of the exact transaction on real
// chain state, and the executor enforces the minimum profit on-chain.

export interface CpPool {
  reserveIn: number;
  reserveOut: number;
  /** Fee fraction, 0 ≤ fee < 1 (0.003 = 0.30%). */
  fee: number;
}

/** O(q) = R_out · γq / (R_in + γq), γ = 1 − f. Throws on a non-positive amount or reserve, or a fee outside [0, 1). */
export function swapOut(amountIn: number, pool: CpPool): number {
  if (!(amountIn > 0) || !(pool.reserveIn > 0) || !(pool.reserveOut > 0))
    throw new RangeError("amount and reserves must be positive");
  if (!(pool.fee >= 0 && pool.fee < 1)) throw new RangeError("fee must be in [0, 1)");
  const afterFee = amountIn * (1 - pool.fee);
  return (pool.reserveOut * afterFee) / (pool.reserveIn + afterFee);
}

/** Spend q of Y in pool A (Y→X), sell the X in pool B (X→Y); returns Y out. */
export function routeQuote(q: number, aYtoX: CpPool, bXtoY: CpPool): number {
  return swapOut(swapOut(q, aYtoX), bXtoY);
}

/** Π_net(q) = Y(q) − q − costs (costs already converted into Y). */
export function netProfit(q: number, aYtoX: CpPool, bXtoY: CpPool, costsInY = 0): number {
  return routeQuote(q, aYtoX, bXtoY) - q - costsInY;
}

/** Y(q) = Aq / (B + Cq) with A = y_B γ_B x_A γ_A, B = x_B y_A, C = γ_A (x_B + γ_B x_A). */
export function routeCoefficients(aYtoX: CpPool, bXtoY: CpPool) {
  const ga = 1 - aYtoX.fee;
  const gb = 1 - bXtoY.fee;
  const xa = aYtoX.reserveOut;
  const ya = aYtoX.reserveIn;
  const xb = bXtoY.reserveIn;
  const yb = bXtoY.reserveOut;
  return { A: yb * gb * xa * ga, B: xb * ya, C: ga * (xb + gb * xa) };
}

/**
 * q* = (√(AB/(1 + λ)) − B) / C when A > (1 + λ)B, else 0. λ is the proportional financing cost
 * (flash-loan premium as a fraction); λ = 0 gives (√(AB) − B) / C.
 */
export function optimalInput(aYtoX: CpPool, bXtoY: CpPool, financing = 0): number {
  const { A, B, C } = routeCoefficients(aYtoX, bXtoY);
  const m = 1 + financing;
  if (!(A > m * B)) return 0;
  return (Math.sqrt((A * B) / m) - B) / C;
}

/** Π_max = (√A − √((1 + λ)B))² / C − K: the continuous profit ceiling at q*, for ranking. */
export function maxProfitBound(aYtoX: CpPool, bXtoY: CpPool, financing = 0, fixedCosts = 0) {
  const { A, B, C } = routeCoefficients(aYtoX, bXtoY);
  const m = 1 + financing;
  if (!(A > m * B)) return -fixedCosts;
  return (Math.sqrt(A) - Math.sqrt(m * B)) ** 2 / C - fixedCosts;
}

/** Marginal spread P_B/P_A − 1 needed before fixed costs: (1 + λ)/(αβ) − 1. */
export function breakEvenSpread(feeA: number, feeB: number, financing = 0): number {
  return (1 + financing) / ((1 - feeA) * (1 - feeB)) - 1;
}

/**
 * Compose independent constant-product hops: R_n(q) = A_n q / (B_n + C_n q), with
 * A_i = a_i A_{i−1}, B_i = b_i B_{i−1}, C_i = b_i C_{i−1} + c_i A_{i−1}, where hop i is
 * F_i(q) = a_i q / (b_i + c_i q), a_i = γ_i·out_i, b_i = in_i, c_i = γ_i. Each pool used once.
 */
export function composeRoute(pools: CpPool[]) {
  let A = 1;
  let B = 1;
  let C = 0;
  for (const p of pools) {
    const g = 1 - p.fee;
    const a = g * p.reserveOut;
    const b = p.reserveIn;
    [A, B, C] = [a * A, b * B, b * C + g * A];
  }
  return { A, B, C };
}

/** Optimal input for an N-hop cycle (same formula as two pools, with the composed A, B, C). */
export function optimalRouteInput(pools: CpPool[], financing = 0): number {
  const { A, B, C } = composeRoute(pools);
  const m = 1 + financing;
  if (pools.length === 0 || !(A > m * B) || !(C > 0)) return 0;
  return (Math.sqrt((A * B) / m) - B) / C;
}

/** Walk q through each hop in order. */
export function quoteRoute(q: number, pools: CpPool[]): number {
  return pools.reduce((amount, p) => swapOut(amount, p), q);
}

export interface RateEdge {
  from: string;
  to: string;
  /** Marginal conversion rate r = γ·y/x. */
  rate: number;
}

/**
 * Bellman–Ford on weights w = −ln r: returns a token cycle whose rate product exceeds 1 (a
 * marginally profitable loop), or null. A candidate generator only: size, fees and gas decide.
 */
export function findProfitableCycle(edges: RateEdge[]): string[] | null {
  const nodes = [...new Set(edges.flatMap((e) => [e.from, e.to]))];
  const dist = new Map(nodes.map((n) => [n, 0]));
  const prev = new Map<string, string>();
  let last: string | null = null;
  for (let i = 0; i < nodes.length; i++) {
    last = null;
    for (const e of edges) {
      if (!(e.rate > 0)) continue;
      const w = -Math.log(e.rate);
      const d = dist.get(e.from)! + w;
      if (d < dist.get(e.to)! - 1e-12) {
        dist.set(e.to, d);
        prev.set(e.to, e.from);
        last = e.to;
      }
    }
    if (last === null) return null;
  }
  if (last === null) return null;
  // Step back n times to land inside the cycle, then walk it.
  let v = last;
  for (let i = 0; i < nodes.length; i++) v = prev.get(v)!;
  const cycle = [v];
  for (let u = prev.get(v)!; u !== v; u = prev.get(u)!) cycle.push(u);
  cycle.push(v);
  return cycle.reverse();
}

export interface GasInput {
  /** Surplus after the loan fee, in USD. */
  surplusUsd: number;
  gasUnits: number;
  gasGwei: number;
  ethUsd: number;
  builderUsd: number;
}

/** C_gas = g·p·10⁻⁹·P_ETH; net = S − C_gas − b; break-even gas price = max(0, (S − b)/(g·10⁻⁹·P_ETH)). */
export function gasEconomics(p: GasInput) {
  const gasUsd = p.gasUnits * p.gasGwei * 1e-9 * p.ethUsd;
  const perGwei = p.gasUnits * 1e-9 * p.ethUsd;
  return {
    gasUsd,
    netUsd: p.surplusUsd - gasUsd - p.builderUsd,
    breakEvenGwei: perGwei > 0 ? Math.max(0, (p.surplusUsd - p.builderUsd) / perGwei) : NaN,
  };
}

/** Marginal spot price of X in Y on each pool (y/x), for the displayed spread. */
export function spotPrices(aYtoX: CpPool, bXtoY: CpPool) {
  const buy = aYtoX.reserveIn / aYtoX.reserveOut;
  const sell = bXtoY.reserveOut / bXtoY.reserveIn;
  return { buy, sell, spread: sell / buy - 1 };
}

/**
 * Best profit before fixed costs, R(q) − (1 + λ)q, over an evenly spaced grid of inputs in
 * (0, max] (a bounded search used to check the closed form).
 */
export function gridBest(aYtoX: CpPool, bXtoY: CpPool, max: number, steps = 2000, financing = 0) {
  let best = { q: 0, gross: 0 };
  if (!(max > 0)) return best;
  for (let i = 1; i <= steps; i++) {
    const q = (max * i) / steps;
    const gross = routeQuote(q, aYtoX, bXtoY) - (1 + financing) * q;
    if (gross > best.gross) best = { q, gross };
  }
  return best;
}

export interface RouteCosts {
  gas: number;
  builder: number;
  other: number;
  /** Proportional financing cost λ (flash-loan premium as a fraction of q). */
  financingRate?: number;
}

export interface RouteGates {
  minProfit: number;
  maxInput: number;
}

export interface RouteEvaluation {
  /** Analytic optimum before the size cap (financing-aware). */
  optimal: number;
  /** Size actually evaluated: min(q*, max input). */
  size: number;
  capped: boolean;
  output: number;
  gross: number;
  /** λ·size. */
  financingCost: number;
  /** Fixed costs K plus the financing cost. */
  costs: number;
  net: number;
  /** Continuous ceiling Π_max at the unconstrained optimum. */
  upperBound: number;
  send: boolean;
  reason: string;
}

/**
 * Size with the financing-aware q*, cap at the maximum input, then require net profit
 * Π = R(q) − (1 + λ)q − K above the minimum.
 */
export function evaluateRoute(
  aYtoX: CpPool,
  bXtoY: CpPool,
  costs: RouteCosts,
  gates: RouteGates
): RouteEvaluation {
  const lambda = costs.financingRate ?? 0;
  const fixed = costs.gas + costs.builder + costs.other;
  const optimal = optimalInput(aYtoX, bXtoY, lambda);
  const upperBound = maxProfitBound(aYtoX, bXtoY, lambda, fixed);
  const empty = {
    optimal,
    size: 0,
    capped: false,
    output: 0,
    gross: 0,
    financingCost: 0,
    costs: fixed,
    upperBound,
  };
  if (!(optimal > 0))
    return {
      ...empty,
      net: -fixed,
      send: false,
      reason: "no profitable size: spread below the break-even",
    };
  if (!(gates.maxInput > 0))
    return { ...empty, net: -fixed, send: false, reason: "maximum input must be positive" };
  const capped = optimal > gates.maxInput;
  const size = capped ? gates.maxInput : optimal;
  const output = routeQuote(size, aYtoX, bXtoY);
  const gross = output - size;
  const financingCost = lambda * size;
  const net = gross - financingCost - fixed;
  const send = net > gates.minProfit;
  return {
    optimal,
    size,
    capped,
    output,
    gross,
    financingCost,
    costs: fixed + financingCost,
    net,
    upperBound,
    send,
    reason: send
      ? "clears the minimum: simulate the exact transaction before sending"
      : net > 0
        ? "net profit below the minimum"
        : "costs exceed gross profit",
  };
}
