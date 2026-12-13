// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { SwapFeeRouter } from "../src/SwapFeeRouter.sol";

interface DeployVm {
    function envOr(string calldata, address) external returns (address);
    function startBroadcast() external;
    function stopBroadcast() external;
}

/// Deploys SwapFeeRouter on Base with the fee recipient and the eight venue routers the /swap page
/// uses (src/config/contracts.ts, src/lib/amm/smart-routing.ts AERODROME_ROUTER). No owner: these
/// are fixed for the contract's lifetime.
///
/// Dry run (no broadcast):
///   forge script script/DeploySwapFeeRouter.s.sol --rpc-url https://mainnet.base.org
/// Then set SWAP_FEE_ROUTER[8453] in src/lib/amm/swap-fee.ts to the deployed address after
/// checking feeRecipient() and routers() on chain.
contract DeploySwapFeeRouter {
    DeployVm internal constant vm =
        DeployVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address constant FEE_RECIPIENT = 0x9dC0a2E92cC1f08050D2c5F560A45229CcF47C98;

    function routers() public pure returns (address[] memory rs) {
        rs = new address[](8);
        rs[0] = 0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24; // Uniswap V2
        rs[1] = 0x2626664c2603336E57B271c5C0b26F421741e481; // Uniswap V3 SwapRouter02
        rs[2] = 0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43; // Aerodrome
        rs[3] = 0x8cFe327CEc66d1C090Dd72bd0FF11d690C33a2Eb; // PancakeSwap V2
        rs[4] = 0x6BDED42c6DA8FBf0d2bA55B2fa120C5e0c8D7891; // SushiSwap V2
        rs[5] = 0x327Df1E6de05895d2ab08513aaDD9313Fe505d86; // BaseSwap
        rs[6] = 0x678Aa4bF4E210cf2166753e054d5b7c31cc7fa86; // PancakeSwap V3
        rs[7] = 0xFB7eF66a7e61224DD6FcD0D7d9C3be5C8B049b9f; // SushiSwap V3
    }

    function run() external returns (SwapFeeRouter deployed) {
        address recipient = vm.envOr("SWAP_FEE_RECIPIENT", FEE_RECIPIENT);
        vm.startBroadcast();
        deployed = new SwapFeeRouter(recipient, routers());
        vm.stopBroadcast();
    }
}
