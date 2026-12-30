import { useRef, useState } from "react";

import { toast } from "sonner";
import { toHex } from "viem";
import { useAccount, useSwitchChain } from "wagmi";

import { type Chain, httpsRpcs, preferredRpc } from "@/lib/chains/registry";

interface WalletProvider {
  request: (args: { method: string; params: readonly unknown[] }) => Promise<unknown>;
}

export function walletAddParameters(chain: Chain, selectedUrl: string | null) {
  if (!selectedUrl || !httpsRpcs(chain).some((rpc) => rpc.url === selectedUrl)) {
    throw new Error("Select a public HTTPS RPC before adding this network.");
  }
  return {
    chainId: toHex(chain.chainId),
    chainName: chain.name,
    nativeCurrency: chain.nativeCurrency,
    rpcUrls: [selectedUrl],
    ...(chain.explorers.length
      ? { blockExplorerUrls: chain.explorers.slice(0, 1).map((explorer) => explorer.url) }
      : {}),
  };
}

function walletError(error: unknown, fallbackMessage: string): string {
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  if (code === 4001) return "Network request cancelled in your wallet.";
  if (code === 4200 || code === -32601) return "Your wallet does not support adding networks.";
  return error instanceof Error ? error.message : fallbackMessage;
}

export function useAddEthereumChain() {
  const { isConnected, connector, chainId: currentChainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const [pendingChainId, setPendingChainId] = useState<number | null>(null);
  const [switchingChainId, setSwitchingChainId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  async function addChain(chain: Chain, selectedUrl: string | null = preferredRpc(chain)) {
    if (busy.current) return;
    setError(null);
    if (!isConnected || !connector) {
      window.dispatchEvent(new CustomEvent("shaggy:open-wallet-connect"));
      toast.info("Connect your wallet, then choose Add to wallet again.");
      return;
    }
    busy.current = true;
    setPendingChainId(chain.chainId);
    try {
      const params = walletAddParameters(chain, selectedUrl);
      const provider: unknown = await connector.getProvider();
      if (
        !provider ||
        typeof provider !== "object" ||
        !("request" in provider) ||
        typeof provider.request !== "function"
      ) {
        throw new Error("The connected wallet does not expose a network request provider.");
      }
      await (provider as WalletProvider).request({
        method: "wallet_addEthereumChain",
        params: [params],
      });
      toast.success(`${chain.name} network request accepted by your wallet.`);
    } catch (cause: unknown) {
      const message = walletError(cause, "The network could not be added to your wallet.");
      setError(message);
      toast.error(message);
    } finally {
      busy.current = false;
      setPendingChainId(null);
    }
  }

  async function switchNetwork(chainId: number, chainName?: string) {
    if (busy.current) return;
    setError(null);
    if (!isConnected) {
      window.dispatchEvent(new CustomEvent("shaggy:open-wallet-connect"));
      toast.info("Connect your wallet, then switch networks again.");
      return;
    }
    if (currentChainId === chainId) return;
    busy.current = true;
    setSwitchingChainId(chainId);
    try {
      await switchChainAsync({ chainId });
      toast.success(`Switched wallet to ${chainName ?? `chain ${chainId}`}.`);
    } catch (cause: unknown) {
      const message = walletError(cause, "Could not switch networks in your wallet.");
      setError(message);
      toast.error(message);
    } finally {
      busy.current = false;
      setSwitchingChainId(null);
    }
  }

  return {
    addChain,
    switchNetwork,
    pendingChainId,
    switchingChainId,
    currentChainId,
    error,
    isConnected,
  };
}
