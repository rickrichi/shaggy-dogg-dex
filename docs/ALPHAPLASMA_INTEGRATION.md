# AlphaPlasma wallet integration

The reusable wallet examples in `D:/alphaplasma-dex_library` have been adapted to
Shaggy's React/Vite application. The application does not import files from that
directory at runtime and does not need Next.js or additional dependencies.

## Included features

- `src/components/wallet/WalletIdentity.tsx` adapts the ENS identity example in
  `alphaplasma-amm-j/Docs/WAGMI/account.tsx`. It resolves names and avatars through
  Ethereum mainnet even when the wallet uses Base, retains an address fallback,
  handles failed avatar images, and copies the full wallet address. Failed ENS
  requests do not prevent wallet use. Disconnecting unmounts the identity queries.
- `src/wagmi.ts` registers the Safe connector from `src/lib/safe-app.ts`, adapting
  the example in
  `alphaplasma-amm-j/Docs/WAGMI/config.ts`. The Safe SDK accepts messages only from
  `https://app.safe.global`. The provider handshake has a two-second timeout.
- `src/components/WalletConnect.tsx` offers **Connect Safe** when the Safe provider
  is available. Wagmi's existing reconnect-on-mount behavior can connect a hosting
  Safe automatically. Disconnect is respected through the connector's
  `shimDisconnect` setting. The picker supports reconnecting manually afterward.
  Safe accounts display a badge and omit unsupported network-switch and
  `wallet_watchAsset` actions. A non-Base Safe shows guidance for Base features.
- `src/index.css` adapts selected radius, shadow, transition, and responsive type
  values from `Globals.css`. The styles apply only to wallet components, use the
  existing light/dark theme, and respect reduced-motion preferences. AlphaPlasma's
  global reset and overlapping Tailwind utility names were not copied.

The balance display reports loading or unavailable states instead of showing a
zero balance when a balance has not been retrieved.

## Safe App hosting and use

`public/manifest.json` supplies Safe App metadata and the existing app icon.
`vercel.json` enables CORS for this public manifest. Its content security policy
allows framing only by `https://app.safe.global`; the previous conflicting
`X-Frame-Options: DENY` header has been removed. Vite's production preview uses
the same frame allowlist. The SDK accepts messages from that origin only. The
Vercel hosting changes take effect after deployment.

After deploying, open your Safe at `https://app.safe.global`, choose **Apps**, add
the deployed DEX URL as a custom app, and open it. For Base features, use a Safe on
Base. If a wallet is not already connected, Wagmi attempts to connect the hosting
Safe. The wallet picker also provides **Connect Safe**. A listing in Safe's public
directory is separate from this integration.

Normal browser and desktop connections continue to use the existing MetaMask,
Coinbase, and WalletConnect options. Safe's native connector requires the Safe App
iframe context. Live Safe transaction execution requires separate validation with
an actual Safe; the automated checks do not sign or submit transactions.

## Validation

```sh
npx vitest run src/components/WalletConnect.test.tsx src/components/wallet/WalletIdentity.test.tsx src/lib/safe-app.test.ts src/lib/safe-app-hosting.test.ts
npm run type-check
npm run build
```

The wallet tests cover ENS fallback and copy behavior, failed avatar loads, Safe
provider availability and connection errors, and existing MetaMask/QR behavior.
Connector integration tests exercise the installed Safe SDK and provider against
an emulated iframe parent, covering connection, disconnect/reconnect, and rejection
of lookalike origins. Hosting tests verify the frame allowlist and the manifest's
CORS and icon setup.

## Source material not imported

The source maps in AlphaPlasma's `.next` cache preserve balance, network-switch,
and RainbowKit button examples. Shaggy already implements those capabilities, so
duplicate components and generated Next.js assets were not imported. The
directory-tree document names Solidity contracts but does not include their
source files. `Cloud-Reown.mp4` was not added to the application.

References: [Wagmi ENS name](https://wagmi.sh/react/api/hooks/useEnsName),
[Wagmi ENS avatar](https://wagmi.sh/react/api/hooks/useEnsAvatar),
[Wagmi Safe connector](https://wagmi.sh/react/api/connectors/safe), and
[Safe App hosting requirements](https://help.safe.global/articles/1158568108-how-to-build-a-safe-app-and-get-it-listed-in-safewallet).
