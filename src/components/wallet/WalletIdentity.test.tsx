import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WalletIdentity } from "./WalletIdentity";

const ens = vi.hoisted(() => ({ name: vi.fn(), avatar: vi.fn() }));

vi.mock("wagmi", () => ({ useEnsName: ens.name, useEnsAvatar: ens.avatar }));

const ADDRESS = "0x1234567890123456789012345678901234567890";

describe("wallet ENS identity", () => {
  beforeEach(() => {
    ens.name.mockReturnValue({ data: null });
    ens.avatar.mockReturnValue({ data: null });
  });

  it("resolves identity on Ethereum mainnet and preserves the address when ENS is unavailable", () => {
    render(<WalletIdentity address={ADDRESS} />);

    expect(screen.getByText("0x1234...7890")).toBeVisible();
    expect(screen.getByText(`Wallet address: ${ADDRESS}`)).toBeInTheDocument();
    expect(ens.name).toHaveBeenCalledWith(
      expect.objectContaining({ address: ADDRESS, chainId: 1 })
    );
    expect(ens.avatar).toHaveBeenCalledWith(
      expect.objectContaining({ chainId: 1, query: expect.objectContaining({ enabled: false }) })
    );
  });

  it("displays the ENS name and address, and falls back when the avatar image fails", () => {
    ens.name.mockReturnValue({ data: "shaggy.eth" });
    ens.avatar.mockReturnValue({ data: "https://example.com/avatar.png" });
    const { container } = render(<WalletIdentity address={ADDRESS} />);

    expect(screen.getByText("shaggy.eth")).toBeVisible();
    expect(screen.getByText("0x1234...7890")).toBeVisible();
    const avatar = container.querySelector("img")!;
    expect(avatar).toHaveAttribute("referrerpolicy", "no-referrer");
    fireEvent.error(avatar);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("shaggy.eth")).toBeVisible();
  });

  it("copies the full address even when an ENS name is displayed", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    ens.name.mockReturnValue({ data: "shaggy.eth" });
    render(<WalletIdentity address={ADDRESS} />);

    await user.click(screen.getByRole("button", { name: "Copy wallet address" }));

    expect(writeText).toHaveBeenCalledWith(ADDRESS);
    expect(screen.getByRole("status")).toHaveTextContent("Address copied");
  });

  it("keeps the wallet usable when clipboard access is denied", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Permission denied"));
    render(<WalletIdentity address={ADDRESS} />);

    await user.click(screen.getByRole("button", { name: "Copy wallet address" }));

    expect(screen.getByRole("status")).toHaveTextContent(
      `Copy unavailable. Wallet address: ${ADDRESS}`
    );
    expect(screen.getByText("0x1234...7890")).toBeVisible();
  });
});
