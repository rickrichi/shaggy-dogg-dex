import { useEffect, useRef, useState } from "react";

import { Check, Copy, Wallet } from "lucide-react";
import { useEnsAvatar, useEnsName } from "wagmi";
import { mainnet } from "wagmi/chains";

import { Button } from "@/components/ui/button";

import type { Address } from "viem";

// Adapted from AlphaPlasma's Docs/WAGMI/account.tsx. ENS identity always uses
// Ethereum mainnet, independently of the chain selected in the connected wallet.
export function WalletIdentity({ address }: { address: Address }) {
  const { data: ensName } = useEnsName({
    address,
    chainId: mainnet.id,
    query: { staleTime: 300_000, retry: false },
  });
  const { data: ensAvatar } = useEnsAvatar({
    name: ensName ?? undefined,
    chainId: mainnet.id,
    query: { enabled: Boolean(ensName), staleTime: 300_000, retry: false },
  });
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const resetCopyTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shortAddress = `${address.slice(0, 6)}...${address.slice(-4)}`;

  useEffect(() => {
    setCopied(false);
    setCopyFailed(false);
    return () => {
      if (resetCopyTimeout.current) clearTimeout(resetCopyTimeout.current);
    };
  }, [address]);

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setCopyFailed(false);
      if (resetCopyTimeout.current) clearTimeout(resetCopyTimeout.current);
      resetCopyTimeout.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyFailed(true);
    }
  };

  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-muted-foreground">
        {ensAvatar && ensAvatar !== failedAvatar ? (
          // Image load errors replace the decorative image; there are no interaction handlers.
          // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
          <img
            src={ensAvatar}
            alt=""
            className="size-full object-cover"
            referrerPolicy="no-referrer"
            onError={() => setFailedAvatar(ensAvatar)}
          />
        ) : (
          <Wallet className="size-4" aria-hidden="true" />
        )}
      </div>
      <div className="min-w-0 text-left" title={address}>
        <p className="wallet-account-name truncate font-semibold text-foreground">
          {ensName || shortAddress}
        </p>
        {ensName && <p className="text-[10px] text-muted-foreground">{shortAddress}</p>}
        <span className="sr-only">Wallet address: {address}</span>
        <span role="status" className="sr-only">
          {copied
            ? "Address copied"
            : copyFailed
              ? `Copy unavailable. Wallet address: ${address}`
              : ""}
        </span>
      </div>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => void copyAddress()}
        aria-label="Copy wallet address"
        title="Copy wallet address"
        className="size-7 shrink-0 p-0 text-muted-foreground"
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </Button>
    </div>
  );
}
