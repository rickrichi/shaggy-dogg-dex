import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildMetaMaskDappLink,
  buildMetaMaskWcDeepLink,
  buildMetaMaskWcUniversalLink,
  isUserCancel,
  WalletConnect,
} from "./WalletConnect";

const wallet = vi.hoisted(() => ({
  account: {} as {
    isConnected?: boolean;
    address?: `0x${string}`;
    chain?: { id: number; name: string };
    connector?: { id: string };
  },
  disconnect: vi.fn(),
  connect: vi.fn(),
  connectors: [] as Array<{
    id: string;
    name: string;
    type: string;
    getProvider: ReturnType<typeof vi.fn>;
    emitter?: {
      on?: ReturnType<typeof vi.fn>;
      off?: ReturnType<typeof vi.fn>;
    };
  }>,
}));

vi.mock("wagmi", () => ({
  useAccount: () => wallet.account,
  useBalance: () => ({}),
  useConnect: () => ({ ...wallet, isPending: false }),
  useDisconnect: () => ({ disconnect: wallet.disconnect }),
  useSwitchChain: () => ({ switchChain: vi.fn() }),
  useEnsName: () => ({}),
  useEnsAvatar: () => ({}),
}));

beforeEach(() => {
  wallet.account = { isConnected: false };
  wallet.connectors = [];
  wallet.connect.mockReset();
});

const connector = (id: string, provider: unknown, type = "injected") => ({
  id,
  name: id === "injected" ? "Injected" : id === "walletConnect" ? "WalletConnect" : "MetaMask",
  type,
  getProvider: vi.fn().mockResolvedValue(provider),
});

async function selectMetaMask() {
  const user = userEvent.setup();
  render(<WalletConnect />);
  await user.click(screen.getByRole("button", { name: "Connect Wallet" }));
  await user.click(screen.getByRole("button", { name: /MetaMask Browser Extension/ }));
}

describe("MetaMask extension connection", () => {
  beforeEach(() => {
    wallet.connectors = [];
    wallet.connect.mockReset();
  });

  it("uses the announced MetaMask provider even without window.ethereum", async () => {
    const generic = connector("injected", { isCoinbaseWallet: true });
    const legacy = connector("metaMask", undefined);
    const announced = connector("io.metamask", { request: vi.fn() });
    wallet.connectors = [generic, legacy, connector("metaMaskSDK", {}, "metaMask"), announced];

    await selectMetaMask();

    await waitFor(() => {
      expect(wallet.connect).toHaveBeenCalledWith(
        { connector: announced },
        expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) })
      );
    });
    expect(generic.getProvider).not.toHaveBeenCalled();
  });

  it("uses the targeted legacy MetaMask connector ahead of another wallet", async () => {
    const generic = connector("injected", { isCoinbaseWallet: true });
    const legacy = connector("metaMask", { isMetaMask: true });
    wallet.connectors = [generic, legacy];

    await selectMetaMask();

    await waitFor(() => {
      expect(wallet.connect).toHaveBeenCalledWith({ connector: legacy }, expect.any(Object));
    });
  });

  it("shows browser guidance without reopening the page or connecting another wallet", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    wallet.connectors = [
      connector("injected", { isCoinbaseWallet: true }),
      connector("metaMask", undefined),
      connector("metaMaskSDK", {}, "metaMask"),
    ];

    await selectMetaMask();

    expect(
      await screen.findByText(/MetaMask is not available in this browser window/)
    ).toBeVisible();
    expect(wallet.connect).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Open in Default Browser" })
    ).not.toBeInTheDocument();
  });

  it("shows provider lookup failures and permits another attempt", async () => {
    const legacy = connector("metaMask", undefined);
    legacy.getProvider.mockRejectedValue(new Error("Extension unavailable"));
    wallet.connectors = [legacy];

    await selectMetaMask();

    expect(await screen.findByText("Extension unavailable")).toBeVisible();
    expect(screen.getByRole("button", { name: /MetaMask Browser Extension/ })).toBeEnabled();
    expect(wallet.connect).not.toHaveBeenCalled();
  });

  it("displays a rejected connection without closing the wallet picker", async () => {
    wallet.connectors = [connector("metaMask", { isMetaMask: true })];
    wallet.connect.mockImplementation((_args, callbacks) => {
      callbacks.onError(new Error("User rejected the request"));
    });

    await selectMetaMask();

    expect(await screen.findByText("User rejected the request")).toBeVisible();
    expect(screen.getByRole("dialog")).toBeVisible();
  });
});

describe("MetaMask Mobile QR Code & Android login", () => {
  beforeEach(() => {
    wallet.connectors = [];
    wallet.connect.mockReset();
  });

  it("renders the inline QR code when WalletConnect emits display_uri and switches scan modes", async () => {
    const sampleUri = "wc:9f8e7d6c5b4a@2?relay-protocol=irn&symKey=1234567890abcdef";
    const listeners: Record<string, Array<(uri: string) => void>> = {};
    const wcProvider = {
      on: vi.fn((event: string, cb: (uri: string) => void) => {
        listeners[event] = listeners[event] ?? [];
        listeners[event]?.push(cb);
      }),
      removeListener: vi.fn(),
    };
    const wcConnector = connector("walletConnect", wcProvider, "walletConnect");
    wallet.connectors = [wcConnector];
    wallet.connect.mockImplementation(() => {
      listeners["display_uri"]?.forEach((cb) => cb(sampleUri));
    });

    const user = userEvent.setup();
    render(<WalletConnect />);

    await user.click(screen.getByRole("button", { name: "Connect Wallet" }));
    await user.click(screen.getByRole("button", { name: /MetaMask Mobile \(QR Code\)/ }));

    expect(await screen.findByText("MetaMask Mobile QR Login")).toBeVisible();
    const qrImg = await screen.findByRole("img", { name: "MetaMask Mobile QR Code" });
    expect(qrImg).toBeVisible();
    expect(qrImg.getAttribute("src")).toMatch(/^data:image\/svg\+xml;utf8,/);

    // Pair MetaMask App link should point to the MetaMask universal/deep link
    const pairLink = screen.getByRole("link", { name: /Pair MetaMask App/i });
    expect(pairLink).toHaveAttribute("href", buildMetaMaskWcUniversalLink(sampleUri));

    // Switch to Phone Camera mode and Open Swap on Phone mode
    await user.click(screen.getByRole("tab", { name: "Phone Camera" }));
    expect(
      screen.getByText(/Point your Android phone's native Camera app at this QR code/i)
    ).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Open Swap on Phone" }));
    expect(
      screen.getByText(/open dex\.lumsian\.com\/swap directly inside the MetaMask Mobile browser/i)
    ).toBeVisible();
  });

  it("opens directly to the QR login view when triggered from the /swap page event", async () => {
    const sampleUri = "wc:swap-direct-qr@2?relay-protocol=irn&symKey=abcdef";
    const wcProvider = {
      signer: { uri: sampleUri },
      on: vi.fn(),
      removeListener: vi.fn(),
    };
    const wcConnector = connector("walletConnect", wcProvider, "walletConnect");
    wallet.connectors = [wcConnector];

    render(<WalletConnect />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("shaggy:open-wallet-connect", { detail: { view: "qr" } })
      );
    });

    expect(await screen.findByText("MetaMask Mobile QR Login")).toBeVisible();
    expect(await screen.findByRole("img", { name: "MetaMask Mobile QR Code" })).toBeVisible();
    expect(wallet.connect).toHaveBeenCalledWith({ connector: wcConnector }, expect.any(Object));
  });

  it("formats MetaMask Mobile universal and deep links for Android", () => {
    const uri = "wc:abc@2?relay-protocol=irn&symKey=xyz";
    expect(buildMetaMaskWcUniversalLink(uri)).toBe(
      `https://metamask.app.link/wc?uri=${encodeURIComponent(uri)}`
    );
    expect(buildMetaMaskWcDeepLink(uri)).toBe(`metamask://wc?uri=${encodeURIComponent(uri)}`);
    expect(buildMetaMaskDappLink()).toMatch(
      /^https:\/\/metamask\.app\.link\/dapp\/dex\.lumsian\.com/
    );
  });
});

describe("WalletConnect cancel detection", () => {
  it("treats a closed WalletConnect window or a declined request as a cancel", () => {
    expect(isUserCancel({ name: "UserRejectedRequestError", message: "x" })).toBe(true);
    expect(isUserCancel({ code: 4001 })).toBe(true);
    expect(
      isUserCancel(new Error("User rejected the request. Details: Connection request reset."))
    ).toBe(true);
    expect(isUserCancel(new Error("Project ID is invalid"))).toBe(false);
    expect(isUserCancel(null)).toBe(false);
  });
});

describe("Safe App wallet connection", () => {
  it("hides Safe when no Safe App provider is available", async () => {
    const safe = connector("safe", undefined, "safe");
    wallet.connectors = [safe];
    const user = userEvent.setup();
    render(<WalletConnect />);
    await user.click(screen.getByRole("button", { name: "Connect Wallet" }));

    await waitFor(() => expect(safe.getProvider).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /Connect Safe/ })).not.toBeInTheDocument();
  });

  it("connects the hosting Safe without selecting another connector", async () => {
    const safe = connector("safe", { request: vi.fn() }, "safe");
    const metamask = connector("metaMask", { isMetaMask: true });
    wallet.connectors = [metamask, safe];
    const user = userEvent.setup();
    render(<WalletConnect />);
    await user.click(screen.getByRole("button", { name: "Connect Wallet" }));
    await user.click(await screen.findByRole("button", { name: /Connect Safe/ }));

    expect(wallet.connect).toHaveBeenCalledWith({ connector: safe }, expect.any(Object));
  });

  it("keeps other wallet options usable after a failed Safe handshake", async () => {
    const safe = connector("safe", undefined, "safe");
    safe.getProvider.mockRejectedValue(new Error("Safe handshake timed out"));
    wallet.connectors = [safe, connector("metaMask", { isMetaMask: true })];

    await selectMetaMask();

    expect(wallet.connect).toHaveBeenCalledWith(
      { connector: expect.objectContaining({ id: "metaMask" }) },
      expect.any(Object)
    );
    expect(screen.queryByRole("button", { name: /Connect Safe/ })).not.toBeInTheDocument();
  });

  it("displays Safe connection failures in the wallet picker", async () => {
    wallet.connectors = [connector("safe", {}, "safe")];
    wallet.connect.mockImplementation((_args, callbacks) => {
      callbacks.onError(new Error("Safe connection rejected"));
    });
    const user = userEvent.setup();
    render(<WalletConnect />);
    await user.click(screen.getByRole("button", { name: "Connect Wallet" }));
    await user.click(await screen.findByRole("button", { name: /Connect Safe/ }));

    expect(await screen.findByText("Safe connection rejected")).toBeVisible();
    expect(screen.getByRole("dialog")).toBeVisible();
  });

  it("shows a Safe's fixed network and supports disconnect without unsupported wallet actions", async () => {
    wallet.account = {
      isConnected: true,
      address: "0x1234567890123456789012345678901234567890",
      chain: { id: 1, name: "Ethereum" },
      connector: { id: "safe" },
    };
    const user = userEvent.setup();
    render(<WalletConnect />);

    expect(screen.getByText("Safe")).toBeVisible();
    expect(screen.getByText("Open a Base Safe to use Base features.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Switch to Base" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ SD" })).not.toBeInTheDocument();
    expect(screen.getByText("Balance unavailable")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Disconnect wallet" }));
    expect(wallet.disconnect).toHaveBeenCalled();
  });
});
