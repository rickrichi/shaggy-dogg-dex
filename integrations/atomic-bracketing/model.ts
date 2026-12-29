// Integer port of D:/atomic-order-flow-bracketing/engine. Model estimates only.
export interface Inputs {
  reserveWeth: bigint;
  reserveToken: bigint;
  targetIn: bigint;
  targetMinOut: bigint;
  capital: bigint;
  gasPriceWei: bigint;
  gasUnits: bigint;
  tipBps: bigint;
  minNetWei: bigint;
}

export function amountOut(q: bigint, x: bigint, y: bigint): bigint {
  if (q <= 0n || x <= 0n || y <= 0n) return 0n;
  return (q * 997n * y) / (x * 1000n + q * 997n);
}

export function simulate(i: Inputs, entry: bigint) {
  const tokens = amountOut(entry, i.reserveWeth, i.reserveToken);
  const x = i.reserveWeth + entry,
    y = i.reserveToken - tokens;
  const targetOut = amountOut(i.targetIn, x, y);
  const exit = amountOut(tokens, y - targetOut, x + i.targetIn);
  return { valid: targetOut >= i.targetMinOut, tokens, targetOut, exit, gross: exit - entry };
}

export function evaluate(i: Inputs) {
  if (
    Object.values(i).some((v) => v < 0n) ||
    i.reserveWeth === 0n ||
    i.reserveToken === 0n ||
    i.targetIn === 0n ||
    i.gasUnits === 0n ||
    i.tipBps > 10_000n
  )
    throw new RangeError("Invalid bracketing inputs");
  let lo = 0n,
    hi = i.capital;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if (simulate(i, mid).valid) lo = mid;
    else hi = mid - 1n;
  }
  let left = 0n,
    right = lo;
  // Heuristic search, as in the reference. Integer rounding can break unimodality;
  // this is not a certified global optimum. Inspect the final interval exactly.
  while (right - left > 1000n) {
    const a = left + (right - left) / 3n,
      b = right - (right - left) / 3n;
    if (simulate(i, a).gross < simulate(i, b).gross) left = a + 1n;
    else right = b - 1n;
  }
  let entry = 0n,
    gross = 0n;
  const consider = (q: bigint) => {
    const s = simulate(i, q);
    if (s.valid && s.gross > gross) {
      entry = q;
      gross = s.gross;
    }
  };
  consider(lo);
  for (let q = left; q <= right; q++) consider(q);
  const s = simulate(i, entry);
  const gas = i.gasUnits * i.gasPriceWei;
  const tip = gross > gas ? ((gross - gas) * i.tipBps) / 10_000n : 0n;
  const net = gross - gas - tip;
  return {
    feasible: entry > 0n && gross > gas && net >= i.minNetWei,
    entryWei: entry.toString(),
    tokenOut: s.tokens.toString(),
    targetOut: s.targetOut.toString(),
    grossWei: gross.toString(),
    gasWei: gas.toString(),
    tipWei: tip.toString(),
    netWei: net.toString(),
    exitFloorWei: (entry + gas + tip + i.minNetWei).toString(),
  };
}
