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

/** q* = (√(AB) − B) / C when A > B; 0 when the route has no positive gross-profit optimum. */
export function optimalInput(aYtoX: CpPool, bXtoY: CpPool): number {
  const { A, B, C } = routeCoefficients(aYtoX, bXtoY);
  if (!(A > B)) return 0;
  return (Math.sqrt(A * B) - B) / C;
}

/** Marginal spot price of X in Y on each pool (y/x), for the displayed spread. */
export function spotPrices(aYtoX: CpPool, bXtoY: CpPool) {
  const buy = aYtoX.reserveIn / aYtoX.reserveOut;
  const sell = bXtoY.reserveOut / bXtoY.reserveIn;
  return { buy, sell, spread: sell / buy - 1 };
}

/** Best gross profit over an evenly spaced grid of inputs in (0, max] (a bounded search). */
export function gridBest(aYtoX: CpPool, bXtoY: CpPool, max: number, steps = 2000) {
  let best = { q: 0, gross: 0 };
  if (!(max > 0)) return best;
  for (let i = 1; i <= steps; i++) {
    const q = (max * i) / steps;
    const gross = routeQuote(q, aYtoX, bXtoY) - q;
    if (gross > best.gross) best = { q, gross };
  }
  return best;
}

export interface RouteCosts {
  gas: number;
  builder: number;
  financing: number;
  other: number;
}

export interface RouteGates {
  minProfit: number;
  maxInput: number;
}

export interface RouteEvaluation {
  /** Analytic optimum before the size cap. */
  optimal: number;
  /** Size actually evaluated: min(q*, max input). */
  size: number;
  capped: boolean;
  output: number;
  gross: number;
  costs: number;
  net: number;
  send: boolean;
  reason: string;
}

/** Size with q*, cap at the maximum input, then require net profit above the minimum (manual §7). */
export function evaluateRoute(
  aYtoX: CpPool,
  bXtoY: CpPool,
  costs: RouteCosts,
  gates: RouteGates
): RouteEvaluation {
  const totalCosts = costs.gas + costs.builder + costs.financing + costs.other;
  const optimal = optimalInput(aYtoX, bXtoY);
  const empty = { optimal, size: 0, capped: false, output: 0, gross: 0, costs: totalCosts };
  if (!(optimal > 0))
    return { ...empty, net: -totalCosts, send: false, reason: "no profitable size: A ≤ B" };
  if (!(gates.maxInput > 0))
    return { ...empty, net: -totalCosts, send: false, reason: "maximum input must be positive" };
  const capped = optimal > gates.maxInput;
  const size = capped ? gates.maxInput : optimal;
  const output = routeQuote(size, aYtoX, bXtoY);
  const gross = output - size;
  const net = gross - totalCosts;
  const send = net > gates.minProfit;
  return {
    optimal,
    size,
    capped,
    output,
    gross,
    costs: totalCosts,
    net,
    send,
    reason: send
      ? "clears the minimum: simulate the exact transaction before sending"
      : net > 0
        ? "net profit below the minimum"
        : "costs exceed gross profit",
  };
}
