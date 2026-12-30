# Inspect and configure positive-profit bidding

From PowerShell in `D:\shaggy-dogg-dex`:

```powershell
.\scripts\configure-positive-arbitrage.ps1
```

This uploads the small operational helper and runs an actual SSH command, equivalent to:

```powershell
gcloud compute ssh market-data --project=gen-lang-client-0684646719 --zone us-central1-a --command="sudo -n python3 /tmp/lumsian-positive-arbitrage.py --expected-runtime-sha256 6e2b7a6ea448142a428a07ec2c314735224af3b0f8c1e4d8372fcb5e124fd567 --max-consecutive-failures 5"
```

The default is a read-only plan. It reports numeric economic settings, compatibility with the
observed runtime hash, validation problems, and accepted versus landed submissions. It never
prints keys, credential-bearing URLs, or the environment file. The Python helper uses only
the standard library; it is operational tooling and is excluded from the web deployment.

## Applying explicit limits

Choose the following five integer amounts in wei (1 ETH = 10^18 wei):

| PowerShell parameter | Existing service setting | Meaning |
| --- | --- | --- |
| `-MinNetWeiEthereum` | `ARB_MIN_NET_WEI_ETHEREUM` | Minimum retained profit for direct Ethereum routes |
| `-MinNetWeiBase` | `ARB_MIN_NET_WEI_BASE` | Minimum retained profit for direct Base routes |
| `-BackrunMinNetWei` | `ARB_BACKRUN_MIN_NET_WEI` | Minimum retained backrun profit |
| `-MaxBribeWei` | `ARB_MAX_BRIBE_WEI` | Maximum builder bribe per opportunity |
| `-DailyLossLimitWei` | `ARB_DAILY_LOSS_LIMIT_WEI` | Realized-loss circuit-breaker threshold for each runtime risk guard |

Preview any proposed values by supplying them to the script without `-Apply`. Existing
bid fractions are preserved. The plan also proposes a five-failure circuit breaker,
validated against the deployed parser's supported range. The retained-profit floors are
the explicit reserve; unsupported extra safety settings are not written into this runtime.
No claim is made that these values maximize returns.

Applying requires all five amounts explicitly positive, plus `-Apply -RestartAuthority`.
There are no guessed spending limits. The restart flag explicitly acknowledges that
`mev-authority` also hosts other strategies. The host captures instance settings at startup;
editing its environment file and merely killing the arbitrage child would not reliably
activate the new settings. The script never starts a duplicate trader.

Application checks the runtime fingerprint and required configuration keys, locks the
configuration, creates a private backup, changes only the economic whitelist, and restarts
the shared container. It then verifies the arbitrage child's numeric environment. Failed
verification restores the previous configuration and restarts it. This cannot undo any
transactions already submitted by a live service. Keys, live confirmations, authorities,
borrow sizes, and persisted loss/failure counters are not changed or cleared.

If the runtime hash changes, inspect and validate that new build before passing its hash;
the fingerprint is a compatibility check, not an independent audit. Existing configuration
containing credentials must be owner-only before applying. The helper refuses to weaken
those file permissions.

## What positive means

The existing executor must simulate the exact route and retain the configured minimum after
lender/DEX fees, the conservative gas envelope, and the builder bid. A configured positive
floor does not create an opportunity, prove profitable inclusion, or protect against all
failed-transaction costs. The runtime's existing simulation and spending guards remain
necessary. A loss threshold also is not a global hard spending cap: guards track their own
realized losses, and already pending attempts may settle later.

At inspection on 2026-12-30 the live backrunner's session reported 777 accepted submissions
and zero landed submissions. Its daily loss threshold was zero (disabled), with a
1000-failure threshold. These are observations, not a performance forecast. A default plan
does not change them. Increasing the bid alone would not establish why those bundles missed.
