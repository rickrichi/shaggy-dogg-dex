// Execution-loop utilities only; importing this module never starts the trader.
export function createCoalescingRunner(task, scheduleFollowUp) {
  let running = false;
  let again = false;
  return async (...args) => {
    if (running) {
      again = true;
      return false;
    }
    running = true;
    try {
      await task(...args);
      return true;
    } finally {
      running = false;
      if (again) {
        again = false;
        scheduleFollowUp();
      }
    }
  };
}

export async function readProfitAccountingVersion(readVersion) {
  let version;
  try {
    version = Number(await readVersion());
  } catch (error) {
    // An absent legacy getter reverts or returns no ABI data. Network failures
    // must propagate instead of silently selecting the wrong accounting basis.
    if (error?.code === "CALL_EXCEPTION" && (!error.data || error.data === "0x")) return 1;
    if (error?.code === "BAD_DATA" && error.value === "0x") return 1;
    throw error;
  }
  if (version !== 1 && version !== 2)
    throw new Error("Unsupported router profit accounting version");
  return version;
}

export function realizedProfitUnits(reportedProfit, priorBalance, version) {
  if (
    typeof reportedProfit !== "bigint" ||
    typeof priorBalance !== "bigint" ||
    reportedProfit < 0n ||
    priorBalance < 0n
  )
    throw new Error("Profit and reserve must be nonnegative token-unit integers");
  if (version === 2) return reportedProfit;
  if (version === 1) return reportedProfit - priorBalance;
  throw new Error("Unsupported router profit accounting version");
}
