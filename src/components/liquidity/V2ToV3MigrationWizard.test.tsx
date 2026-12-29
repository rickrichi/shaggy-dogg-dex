import { MemoryRouter, useNavigate } from "react-router-dom";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { encodeAbiParameters, encodeEventTopics, parseAbi, parseUnits, zeroAddress } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  encodeSqrtPriceX96,
  NONFUNGIBLE_POSITION_MANAGER_BASE,
  WETH_BASE,
} from "@/lib/amm/uniswap-v3";
import { createJourney, patchStep, saveJourney } from "@/lib/liquidity-journey";

import { V2ToV3MigrationWizard } from "./V2ToV3MigrationWizard";

const OWNER = "0x88315fb3A3dC6ce4c997caeCdc74637C72857d28";
const SD_TOKEN = "0x051c758521971f5c5a84edaf18eea12854375469";
const DSNAK_TOKEN = "0x3F6eB1ddBFc665A8760BC77d00125bA486871CfB";
const LIVE_V3_POOL = "0x449730674404A29856C6b1e5941549D73c5b8f10";
const MINT_EVENTS = parseAbi([
  "event Transfer(address indexed from,address indexed to,uint256 indexed tokenId)",
  "event IncreaseLiquidity(uint256 indexed tokenId,uint128 liquidity,uint256 amount0,uint256 amount1)",
]);

// Token0 is SD (0x051c... < 0x4200... WETH). Suppose 1,000,000 SD pairs with 1 WETH.
const POOL_SQRT_PRICE_X96 = encodeSqrtPriceX96(parseUnits("1000000", 18), parseUnits("1", 18));

const mocks = vi.hoisted(() => ({
  account: {
    address: undefined as string | undefined,
    chainId: undefined as number | undefined,
    isConnected: false,
  },
  readContract: vi.fn(),
  getBalance: vi.fn(),
  getGasPrice: vi.fn(),
  estimateGas: vi.fn(),
  simulateContract: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  getTransactionReceipt: vi.fn(),
  request: vi.fn(),
  walletClient: undefined as
    | {
        getChainId: () => Promise<number>;
        getAddresses: () => Promise<string[]>;
        writeContract: ReturnType<typeof vi.fn>;
      }
    | undefined,
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

vi.mock("wagmi", () => ({
  useAccount: () => mocks.account,
  usePublicClient: () => ({
    readContract: mocks.readContract,
    getBalance: mocks.getBalance,
    getGasPrice: mocks.getGasPrice,
    estimateGas: mocks.estimateGas,
    simulateContract: mocks.simulateContract,
    waitForTransactionReceipt: mocks.waitForTransactionReceipt,
    getTransactionReceipt: mocks.getTransactionReceipt,
    request: mocks.request,
  }),
  useWalletClient: () => ({ data: mocks.walletClient }),
}));

describe("V2ToV3MigrationWizard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      key: (index: number) => [...storage.keys()][index] ?? null,
      get length() {
        return storage.size;
      },
    });
    mocks.account = { address: undefined, chainId: undefined, isConnected: false };
    mocks.walletClient = undefined;
    mocks.getBalance.mockResolvedValue(parseUnits("2", 18));
    mocks.getGasPrice.mockResolvedValue(10_000_000n);
    mocks.estimateGas.mockResolvedValue(120_000n);
    mocks.simulateContract.mockImplementation(async (req: unknown) => ({ request: req }));
    mocks.request.mockResolvedValue({ l1Fee: "0x100" });
    mocks.readContract.mockImplementation(async ({ functionName }: { functionName: string }) => {
      switch (functionName) {
        case "getPool":
          return LIVE_V3_POOL;
        case "token0":
          return SD_TOKEN;
        case "token1":
          return WETH_BASE;
        case "getReserves":
          return [parseUnits("2000000", 18), parseUnits("2", 18), 0] as const;
        case "totalSupply":
          return parseUnits("2000", 18);
        case "slot0":
          return [POOL_SQRT_PRICE_X96, 0, 0, 0, 0, 0, true] as const;
        case "liquidity":
          return 500_000_000_000_000_000n;
        case "balanceOf":
          return 0n;
        default:
          return 0n;
      }
    });
  });

  it("loads public Base V2/V3 pool state when disconnected and does not falsely mark Step 1 Completed", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <V2ToV3MigrationWizard />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getAllByText(/V3 Pool Live/i).length).toBeGreaterThan(0);
    });

    // Disconnected users should never be told Step 1 is already Completed
    expect(screen.queryByText("Completed")).toBeNull();
    expect(screen.getByRole("button", { name: /Connect Wallet to Supply V3/i })).toBeTruthy();
  });

  it("auto-calculates the matching WETH deposit from live V3 slot0 sqrtPriceX96", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <V2ToV3MigrationWizard />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/Ratio Auto-Synced/i)).toBeTruthy();
    });

    const tokenInput = screen.getByLabelText(/SD to deposit/i) as HTMLInputElement;
    const wethInput = screen.getByLabelText(/WETH \/ ETH to deposit/i) as HTMLInputElement;

    fireEvent.change(tokenInput, { target: { value: "500000" } });

    // 500,000 SD at 1,000,000 SD / 1 WETH => ~0.5 WETH
    expect(Number(wethInput.value)).toBeCloseTo(0.5, 4);
  });

  it("supports V3-native MRWD / WETH pair without calling V2 pair contracts", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <V2ToV3MigrationWizard externalPairId="mrwd-weth" />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/V3-Native Pair/i)).toBeTruthy();
    });
    expect(screen.getByRole("link", { name: /Q1 \$MRWD Staking Pool/i }).getAttribute("href")).toBe(
      "/stake"
    );
    expect(mocks.readContract.mock.calls.some(([req]) => req?.functionName === "getReserves")).toBe(
      false
    );
  });
  it("provides direct add liquidity without the legacy migration step", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <V2ToV3MigrationWizard intent="add" />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await waitFor(() => expect(screen.getByText("Add Uniswap V3 liquidity")).toBeTruthy());
    expect(screen.queryByText("Remove Liquidity from Uniswap V2")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Target liquidity pair" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Uniswap V3 fee tier" })).toBeTruthy();
  });
  it("follows same-page portfolio token links, including six-decimal USDC and other eligible tokens", async () => {
    function PortfolioLinks() {
      const navigate = useNavigate();
      return (
        <button
          onClick={() =>
            navigate("/liquidity?version=add&token=0x63a41bf9d25f552307856448a1f5bb82bed5ecc0")
          }
        >
          Open LUCK liquidity
        </button>
      );
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter
          initialEntries={[
            "/liquidity?version=add&token=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          ]}
        >
          <PortfolioLinks />
          <V2ToV3MigrationWizard intent="add" />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await waitFor(() => expect(screen.getByLabelText("USDC to deposit")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("USDC to deposit"), { target: { value: "1.000001" } });
    expect((screen.getByLabelText("USDC to deposit") as HTMLInputElement).value).toBe("1.000001");
    fireEvent.click(screen.getByRole("button", { name: "Open LUCK liquidity" }));
    await waitFor(() => expect(screen.getByLabelText("LUCK to deposit")).toBeTruthy());
    expect((screen.getByLabelText("LUCK to deposit") as HTMLInputElement).value).toBe("");
  });

  it("completes the 4-step journey and displays the verified confirmation card with deposits and gas", async () => {
    const hashes = [
      `0x${"a".repeat(64)}`,
      `0x${"b".repeat(64)}`,
      `0x${"c".repeat(64)}`,
      `0x${"d".repeat(64)}`,
    ] as const;
    const writeContract = vi
      .fn()
      .mockResolvedValueOnce(hashes[0])
      .mockResolvedValueOnce(hashes[1])
      .mockResolvedValueOnce(hashes[2])
      .mockResolvedValueOnce(hashes[3]);
    mocks.account = { address: OWNER, chainId: 8453, isConnected: true };
    mocks.walletClient = {
      getChainId: async () => 8453,
      getAddresses: async () => [OWNER],
      writeContract,
    };

    let wethBalance = 0n;
    let tokenAllowance = 0n;
    let wethAllowance = 0n;

    mocks.readContract.mockImplementation(
      async ({ address, functionName }: { address: string; functionName: string }) => {
        switch (functionName) {
          case "getPool":
            return LIVE_V3_POOL;
          case "slot0":
            return [POOL_SQRT_PRICE_X96, 0, 0, 0, 0, 0, true] as const;
          case "liquidity":
            return 500_000_000_000_000_000n;
          case "balanceOf":
            return address.toLowerCase() === WETH_BASE.toLowerCase()
              ? wethBalance
              : parseUnits("1000000", 18);
          case "allowance":
            return address.toLowerCase() === WETH_BASE.toLowerCase()
              ? wethAllowance
              : tokenAllowance;
          case "getOperatorFee":
            return 0n;
          case "positions":
            return [
              0n,
              zeroAddress,
              DSNAK_TOKEN,
              WETH_BASE,
              10000,
              -887200,
              887200,
              123n,
              0n,
              0n,
              0n,
              0n,
            ] as const;
          default:
            return 0n;
        }
      }
    );

    const makeReceipt = (hash: `0x${string}`) => ({
      status: "success" as const,
      transactionHash: hash,
      blockNumber: 73651701n,
      gasUsed: 100_000n,
      effectiveGasPrice: 10_000_000n,
      l1Fee: 500_000_000_000n,
      from: OWNER,
      to: hash === hashes[3] ? NONFUNGIBLE_POSITION_MANAGER_BASE : DSNAK_TOKEN,
      logs:
        hash === hashes[3]
          ? [
              {
                address: NONFUNGIBLE_POSITION_MANAGER_BASE,
                topics: encodeEventTopics({
                  abi: MINT_EVENTS,
                  eventName: "Transfer",
                  args: { from: zeroAddress, to: OWNER, tokenId: 7013659n },
                }),
                data: "0x" as const,
              },
              {
                address: NONFUNGIBLE_POSITION_MANAGER_BASE,
                topics: encodeEventTopics({
                  abi: MINT_EVENTS,
                  eventName: "IncreaseLiquidity",
                  args: { tokenId: 7013659n },
                }),
                data: encodeAbiParameters(
                  [{ type: "uint128" }, { type: "uint256" }, { type: "uint256" }],
                  [123n, 500000000000000000000000n, 500000000000000000n]
                ),
              },
            ]
          : [],
    });

    mocks.waitForTransactionReceipt.mockImplementation(
      async ({ hash }: { hash: `0x${string}` }) => {
        if (hash === hashes[0]) wethBalance = parseUnits("0.5", 18);
        if (hash === hashes[1]) tokenAllowance = parseUnits("500000", 18);
        if (hash === hashes[2]) wethAllowance = parseUnits("0.5", 18);
        return makeReceipt(hash);
      }
    );
    mocks.getTransactionReceipt.mockImplementation(async ({ hash }: { hash: `0x${string}` }) =>
      makeReceipt(hash)
    );
    mocks.request.mockResolvedValue({ l1Fee: "0x746a528800" });

    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[`/liquidity?version=add&token=${DSNAK_TOKEN}`]}>
          <V2ToV3MigrationWizard intent="add" />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByLabelText("DSNAK to deposit")).toBeTruthy();
      expect(screen.getByText(/Ratio Auto-Synced/i)).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText("DSNAK to deposit"), { target: { value: "500000" } });

    const supplyBtn = await waitFor(() => {
      const btn = screen.getByRole("button", {
        name: /Supply into Uniswap V3/i,
      }) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
      return btn;
    });

    fireEvent.click(supplyBtn);

    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: /Liquidity added successfully — position #7013659/i })
      ).toBeTruthy()
    );

    expect(writeContract).toHaveBeenCalledTimes(4);
    expect(screen.getByText("1. Wrap ETH")).toBeTruthy();
    expect(screen.getByText("2. Approve DSNAK")).toBeTruthy();
    expect(screen.getByText("3. Approve WETH")).toBeTruthy();
    expect(screen.getByText("4. Create position")).toBeTruthy();
    expect(screen.getByRole("link", { name: "View position" }).getAttribute("href")).toBe(
      "/liquidity?version=positions&position=7013659"
    );
    expect(screen.getByRole("button", { name: /Download receipt/i })).toBeTruthy();
  });

  it("recovers submitted steps across reload without auto-sending, isolates token switches, and resumes remaining steps", async () => {
    const wrapHash = `0x${"5".repeat(64)}` as `0x${string}`;
    const approveTokenHash = `0x${"6".repeat(64)}` as `0x${string}`;
    const approveWethHash = `0x${"7".repeat(64)}` as `0x${string}`;
    const mintHash = `0x${"8".repeat(64)}` as `0x${string}`;

    // Simulate browser reload with wrap & approve-token submitted before unload
    let saved = createJourney({
      owner: OWNER,
      pairId: "dsnak-weth",
      feeTier: 10000,
      tokenAddress: DSNAK_TOKEN,
      tokenSymbol: "DSNAK",
      tokenDecimals: 18,
      tokenDesired: "500000",
      wethDesired: "0.5",
    });
    saved = patchStep(saved, "wrap", { status: "submitted", hash: wrapHash });
    saved = patchStep(saved, "approve-token", { status: "submitted", hash: approveTokenHash });
    saved.attempts = [
      { step: "wrap", hash: wrapHash, submittedAt: 10, status: "submitted" },
      { step: "approve-token", hash: approveTokenHash, submittedAt: 20, status: "submitted" },
    ];
    saveJourney(saved);

    const writeContract = vi
      .fn()
      .mockResolvedValueOnce(approveWethHash)
      .mockResolvedValueOnce(mintHash);
    mocks.account = { address: OWNER, chainId: 8453, isConnected: true };
    mocks.walletClient = {
      getChainId: async () => 8453,
      getAddresses: async () => [OWNER],
      writeContract,
    };

    mocks.readContract.mockImplementation(
      async ({ address, functionName }: { address: string; functionName: string }) => {
        switch (functionName) {
          case "getPool":
            return LIVE_V3_POOL;
          case "slot0":
            return [POOL_SQRT_PRICE_X96, 0, 0, 0, 0, 0, true] as const;
          case "liquidity":
            return 500_000_000_000_000_000n;
          case "balanceOf":
            return address.toLowerCase() === WETH_BASE.toLowerCase()
              ? parseUnits("0.5", 18)
              : parseUnits("1000000", 18);
          case "allowance":
            // DSNAK already approved; WETH still needs approval
            return address.toLowerCase() === WETH_BASE.toLowerCase()
              ? 0n
              : parseUnits("500000", 18);
          case "getOperatorFee":
            return 0n;
          case "positions":
            return [
              0n,
              zeroAddress,
              DSNAK_TOKEN,
              WETH_BASE,
              10000,
              -887200,
              887200,
              123n,
              0n,
              0n,
              0n,
              0n,
            ] as const;
          default:
            return 0n;
        }
      }
    );

    const receiptFor = (hash: `0x${string}`) => ({
      status: "success" as const,
      transactionHash: hash,
      blockNumber: 73651900n,
      gasUsed: 80_000n,
      effectiveGasPrice: 10_000_000n,
      l1Fee: 100_000_000_000n,
      from: OWNER,
      to: hash === mintHash ? NONFUNGIBLE_POSITION_MANAGER_BASE : WETH_BASE,
      logs:
        hash === mintHash
          ? [
              {
                address: NONFUNGIBLE_POSITION_MANAGER_BASE,
                topics: encodeEventTopics({
                  abi: MINT_EVENTS,
                  eventName: "Transfer",
                  args: { from: zeroAddress, to: OWNER, tokenId: 7013660n },
                }),
                data: "0x" as const,
              },
              {
                address: NONFUNGIBLE_POSITION_MANAGER_BASE,
                topics: encodeEventTopics({
                  abi: MINT_EVENTS,
                  eventName: "IncreaseLiquidity",
                  args: { tokenId: 7013660n },
                }),
                data: encodeAbiParameters(
                  [{ type: "uint128" }, { type: "uint256" }, { type: "uint256" }],
                  [123n, 500000000000000000000000n, 500000000000000000n]
                ),
              },
            ]
          : [],
    });

    mocks.getTransactionReceipt.mockImplementation(async ({ hash }: { hash: `0x${string}` }) =>
      receiptFor(hash)
    );
    mocks.waitForTransactionReceipt.mockImplementation(async ({ hash }: { hash: `0x${string}` }) =>
      receiptFor(hash)
    );

    function PairSwitcher() {
      const navigate = useNavigate();
      return (
        <>
          <button onClick={() => navigate(`/liquidity?version=add&token=${SD_TOKEN}`)}>
            Switch to SD
          </button>
          <button onClick={() => navigate(`/liquidity?version=add&token=${DSNAK_TOKEN}`)}>
            Return to DSNAK
          </button>
        </>
      );
    }

    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[`/liquidity?version=add&token=${DSNAK_TOKEN}`]}>
          <PairSwitcher />
          <V2ToV3MigrationWizard intent="add" />
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Reload reconciliation verifies receipts without submitting any transactions
    await waitFor(() => {
      const btn = screen.getByRole("button", {
        name: /Review & resume saved deposit/i,
      }) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });
    expect(writeContract).not.toHaveBeenCalled();
    expect((screen.getByLabelText("DSNAK to deposit") as HTMLInputElement).value).toBe("500000");

    // Switch to SD and verify journey is isolated; switch back and verify DSNAK amounts restore
    fireEvent.click(screen.getByRole("button", { name: "Switch to SD" }));
    await waitFor(() => expect(screen.getByLabelText("SD to deposit")).toBeTruthy());
    expect(screen.queryByLabelText("Liquidity transaction journey")).toBeNull();
    expect((screen.getByLabelText("SD to deposit") as HTMLInputElement).value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Return to DSNAK" }));
    await waitFor(() =>
      expect((screen.getByLabelText("DSNAK to deposit") as HTMLInputElement).value).toBe("500000")
    );

    // Resume explicitly: skips wrap & approve-token, sends only approve-weth + mint
    fireEvent.click(
      await waitFor(() => {
        const btn = screen.getByRole("button", {
          name: /Review & resume saved deposit/i,
        }) as HTMLButtonElement;
        expect(btn.disabled).toBe(false);
        return btn;
      })
    );

    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: /Liquidity added successfully — position #7013660/i })
      ).toBeTruthy()
    );
    expect(writeContract).toHaveBeenCalledTimes(2);
  });
});
