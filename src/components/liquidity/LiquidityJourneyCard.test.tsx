import { MemoryRouter } from "react-router-dom";

import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WETH_BASE } from "@/lib/amm/uniswap-v3";
import { createJourney, type LiquidityJourney, patchStep } from "@/lib/liquidity-journey";

import { LiquidityJourneyCard } from "./LiquidityJourneyCard";

const OWNER = "0x88315fb3A3dC6ce4c997caeCdc74637C72857d28";
const DSNAK = "0x3F6eB1ddBFc665A8760BC77d00125bA486871CfB";
const WRAP_HASH = `0x${"1".repeat(64)}` as `0x${string}`;
const APPROVE_TOKEN_HASH = `0x${"2".repeat(64)}` as `0x${string}`;
const APPROVE_WETH_HASH = `0x${"3".repeat(64)}` as `0x${string}`;
const MINT_HASH = `0x${"4".repeat(64)}` as `0x${string}`;

function completedJourney(): LiquidityJourney {
  let j = createJourney({
    owner: OWNER,
    pairId: "dsnak-weth",
    feeTier: 10000,
    tokenAddress: DSNAK,
    tokenSymbol: "DSNAK",
    tokenDecimals: 18,
    tokenDesired: "997000",
    wethDesired: "0.000000072078016647",
  });
  j = patchStep(j, "wrap", { status: "confirmed", hash: WRAP_HASH });
  j = patchStep(j, "approve-token", { status: "confirmed", hash: APPROVE_TOKEN_HASH });
  j = patchStep(j, "approve-weth", { status: "confirmed", hash: APPROVE_WETH_HASH });
  j = patchStep(j, "mint", { status: "confirmed", hash: MINT_HASH });
  j.updatedAt = Date.parse("2026-12-22T07:10:31.573Z");
  j.attempts = [
    {
      step: "wrap",
      hash: WRAP_HASH,
      submittedAt: 1,
      status: "confirmed",
      feeWei: "1208785941061",
      feeComplete: true,
    },
    {
      step: "approve-token",
      hash: APPROVE_TOKEN_HASH,
      submittedAt: 2,
      status: "confirmed",
      feeWei: "1268551696765",
      feeComplete: true,
    },
    {
      step: "approve-weth",
      hash: APPROVE_WETH_HASH,
      submittedAt: 3,
      status: "confirmed",
      feeWei: "307419795525",
      feeComplete: true,
    },
    {
      step: "mint",
      hash: MINT_HASH,
      submittedAt: 4,
      status: "confirmed",
      feeWei: "4105654860818",
      feeComplete: true,
    },
  ];
  j.mint = {
    tokenId: "7013659",
    token0: DSNAK,
    token1: WETH_BASE,
    amount0: "996999999997487167841314",
    amount1: "72078016647",
    blockNumber: "73651701",
    transactionHash: MINT_HASH,
  };
  return j;
}

describe("LiquidityJourneyCard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("displays the lasting confirmation card, all four journey steps, and exact tooltips", () => {
    render(
      <MemoryRouter>
        <LiquidityJourneyCard
          journey={completedJourney()}
          verified
          rechecking={false}
          storageError={false}
          onCheck={vi.fn()}
          onNew={vi.fn()}
          onResolve={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(
      screen.getByRole("heading", { name: /Liquidity added successfully — position #7013659/i })
    ).toBeTruthy();
    expect(screen.getByText("1. Wrap ETH")).toBeTruthy();
    expect(screen.getByText("2. Approve DSNAK")).toBeTruthy();
    expect(screen.getByText("3. Approve WETH")).toBeTruthy();
    expect(screen.getByText("4. Create position")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /Transaction/i })).toHaveLength(4);

    const wethValue = screen.getByTitle("0.000000072078016647");
    expect(wethValue.textContent).toBe("0.000000072078");
    const gasValue = screen.getByTitle("0.000006890412294169 ETH");
    expect(gasValue.textContent).toBe("0.00000689041 ETH");

    const viewLink = screen.getByRole("link", { name: "View position" });
    expect(viewLink.getAttribute("href")).toBe("/liquidity?version=positions&position=7013659");
    expect(
      (screen.getByRole("button", { name: "Start another deposit" }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("exports a Markdown receipt with the expected filename on Download receipt", async () => {
    let capturedBlob: Blob | undefined;
    let capturedDownload = "";
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
      capturedBlob = obj as Blob;
      return "blob:shaggy-receipt";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      capturedDownload = this.download;
    });

    render(
      <MemoryRouter>
        <LiquidityJourneyCard
          journey={completedJourney()}
          verified
          rechecking={false}
          storageError={false}
          onCheck={vi.fn()}
          onNew={vi.fn()}
          onResolve={vi.fn()}
        />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole("button", { name: /Download receipt/i }));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(capturedDownload).toBe("liquidity-7013659-2026-12-22T07-10-31-573Z.md");
    expect(capturedBlob?.type).toBe("text/markdown;charset=utf-8");
    const text = await capturedBlob!.text();
    expect(text).toContain("# Liquidity transaction receipt");
    expect(text).toContain("Position NFT: 7013659");
    expect(text).toContain("Actual WETH deposited: 0.000000072078016647");
    expect(text).toContain("Total recorded gas cost: 0.000006890412294169 ETH");
  });

  it("requires explicit verification before resetting a saved mint and resolves ambiguous steps", () => {
    const onResolve = vi.fn();
    const unverified = render(
      <MemoryRouter>
        <LiquidityJourneyCard
          journey={completedJourney()}
          verified={false}
          rechecking={false}
          storageError={false}
          onCheck={vi.fn()}
          onNew={vi.fn()}
          onResolve={onResolve}
        />
      </MemoryRouter>
    );
    expect(
      (screen.getByRole("button", { name: "Start another deposit" }) as HTMLButtonElement).disabled
    ).toBe(true);
    unverified.unmount();

    const ambiguous = patchStep(
      createJourney({
        owner: OWNER,
        pairId: "dsnak-weth",
        feeTier: 10000,
        tokenAddress: DSNAK,
        tokenSymbol: "DSNAK",
        tokenDecimals: 18,
        tokenDesired: "997000",
        wethDesired: "0.000000072078016647",
      }),
      "mint",
      { status: "ambiguous", error: "Wallet request interrupted." }
    );

    render(
      <MemoryRouter>
        <LiquidityJourneyCard
          journey={ambiguous}
          verified={false}
          rechecking={false}
          storageError={false}
          onCheck={vi.fn()}
          onNew={vi.fn()}
          onResolve={onResolve}
        />
      </MemoryRouter>
    );

    const items = screen.getAllByRole("listitem");
    const mintItem = items[3]!;
    expect(within(mintItem).getByText("Check wallet activity")).toBeTruthy();
    fireEvent.click(
      within(mintItem).getByRole("button", { name: "I checked: no transaction was sent" })
    );
    expect(onResolve).toHaveBeenCalledWith("mint");
  });
});
