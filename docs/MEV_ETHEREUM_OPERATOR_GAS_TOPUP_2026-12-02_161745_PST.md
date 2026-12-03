# MEV Ethereum Operator Hot-Wallet Gas Warning Audit & Mainnet Top-Up

**Timestamp:** `2026-12-02 16:17:45 PST (UTC-8)` (`2026-12-03T00:17:45Z`)  
**Production Dashboard:** `https://dex.lumsian.com/mev`  
**Live Telemetry Endpoint:** `https://dex.lumsian.com/api/mev/arb/summary`  
**Owner & Funding Wallet (`ShaggyDogg`):** `0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98`  
**Operator Hot Wallet:** `0x804E445427A0B867278a838C2d81a93A3A3200Be`  
**Top-Up Transaction:** [`0xab6b17655cdf61536208cb8b5f981f2c7d71ebb32e9b51b3382df55b7da74f41`](https://etherscan.io/tx/0xab6b17655cdf61536208cb8b5f981f2c7d71ebb32e9b51b3382df55b7da74f41)

---

## 1. Summary

The `/mev` dashboard surfaced a `"low"` operator-gas warning for the Ethereum arbitrage/backrun worker because the operator hot wallet (`0x804E445427A0B867278a838C2d81a93A3A3200Be`) held `0.007188 ETH` (`7,187,871,270,606,393 wei`), slightly below `DEFAULT_OPERATOR_GAS.warnWei` (`0.0075 ETH`).

An audit of `aave-mev` (`src/arb/operatorGas.ts`, `src/arb/main.ts`, `src/arb/backrun.ts`) confirmed that the warning was purely observational and was not blocking submissions at current Ethereum base fees (~`0.07–0.17 gwei`). Rather than lowering the warning threshold, `0.003 ETH` was sent from the Owner wallet (`0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98`) on Ethereum Mainnet (block `26545950`), bringing the operator balance to **`0.010188 ETH`** and automatically clearing the warning on the bot's next 5-minute poll (`2026-12-03T00:16:33.701Z`).

---

## 2. Diagnostic Findings

1. **Observational Monitor Only (`D:\aave-mev\src\arb\operatorGas.ts`):**
   - `checkOperatorGas()` polls `eth_getBalance` every 5 minutes per live chain and classifies balances against `DEFAULT_OPERATOR_GAS`:
     - `warnWei`: `7,500,000,000,000,000` (`0.0075 ETH`) → `"low"`
     - `minWei`: `5,000,000,000,000,000` (`0.0050 ETH`) → `"below_minimum"`
   - It logs state transitions and populates `chains[].operatorGas` in `/api/mev/arb/summary`, which `/mev` renders directly. It never gates or suppresses bundle/transaction signing.
2. **Real Builder Admission Ceiling (`D:\aave-mev\src\arb\backrun.ts`):**
   - Ethereum builders drop signed transactions whose sender cannot cover `gasLimit × maxFeePerGas` upfront.
   - Blind backrun sends sign with `420,000` gas at `2 × baseFee`. At recent Ethereum base fees (`~0.07 gwei` typical, `~0.17 gwei` peak over 1,025 blocks), worst-case upfront balance requirement was `~0.00014 ETH` (`~50×` covered by `0.007188 ETH`; builders would only drop sends above `~8.5 gwei` base fee).
   - No active gas drain was occurring (Ethereum private bundles revert/drop at zero gas cost when not included).
3. **Threshold Retention Decision:**
   - Kept `warnWei = 0.0075 ETH` unchanged so the dashboard continues to provide early notice ahead of L1 base-fee spikes.

---

## 3. Mainnet Top-Up Transaction

| Field | Value |
| :--- | :--- |
| **Network** | Ethereum Mainnet (`chainId: 1`) |
| **Tx Hash** | `0xab6b17655cdf61536208cb8b5f981f2c7d71ebb32e9b51b3382df55b7da74f41` |
| **Status** | `success` (Block `26545950`, `2026-12-03T00:13:47.000Z`) |
| **From (Owner)** | `0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98` |
| **To (Operator EOA)** | `0x804E445427A0B867278a838C2d81a93A3A3200Be` |
| **Value Transferred** | `0.003 ETH` (`3,000,000,000,000,000 wei`) |
| **Gas Used / Price** | `21,000` gas @ `2.069838815 gwei` (`0.000043466615115 ETH` fee) |

---

## 4. Live Telemetry Verification (`/api/mev/arb/summary`)

### Before Top-Up Poll (`2026-12-03T00:11:33.830Z`)
```json
{
  "address": "0x804E445427A0B867278a838C2d81a93A3A3200Be",
  "minWei": "5000000000000000",
  "warnWei": "7500000000000000",
  "level": "low",
  "balanceWei": "7187871270606393",
  "checkedAt": "2026-12-03T00:11:33.83Z"
}
```

### After Top-Up Poll (`2026-12-03T00:16:33.701Z`)
- **Ethereum (`level: "ok"`, `0.010188 ETH`):**
  ```json
  {
    "address": "0x804E445427A0B867278a838C2d81a93A3A3200Be",
    "minWei": "5000000000000000",
    "warnWei": "7500000000000000",
    "level": "ok",
    "balanceWei": "10187871270606393",
    "checkedAt": "2026-12-03T00:16:33.701Z"
  }
  ```
- **Base (`level: "ok"`, `0.057589 ETH`):**
  ```json
  {
    "address": "0x804E445427A0B867278a838C2d81a93A3A3200Be",
    "minWei": "5000000000000000",
    "warnWei": "7500000000000000",
    "level": "ok",
    "balanceWei": "57589311698393120",
    "checkedAt": "2026-12-03T00:16:33.63Z"
  }
  ```
