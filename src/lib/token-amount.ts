import { formatUnits } from "viem";

/** Keep six meaningful fractional digits for dust balances; never round a positive amount to zero. */
export function formatTokenAmount(raw: bigint, decimals: number): string {
  const exact = formatUnits(raw, decimals);
  const negative = exact.startsWith("-");
  const unsigned = negative ? exact.slice(1) : exact;
  const [whole = "0", fraction = ""] = unsigned.split(".");
  const first = fraction.search(/[1-9]/);
  const digits = whole === "0" && first >= 0 ? first + 6 : 4;
  const displayedFraction = fraction.slice(0, digits).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${displayedFraction ? `.${displayedFraction}` : ""}`;
}
