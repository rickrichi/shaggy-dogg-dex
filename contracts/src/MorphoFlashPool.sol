// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import "./Interfaces.sol";

interface IMorphoFlashLoan {
    function flashLoan(address token, uint256 assets, bytes calldata data) external;
}

/**
 * @title MorphoFlashPool
 * @notice Morpho's fee-free flash loans behind the part of Aave v3's pool interface that
 * AtomicFlashArbitrageRouter uses. A router whose admin sets this contract as its `aavePool`
 * borrows without a fee and needs no other change.
 * @dev Stateless, ownerless and permissionless. It holds tokens only inside a loan. As on Aave, the
 * borrower approves this contract for the amount owed and is told who asked for the loan.
 */
contract MorphoFlashPool {
    /// Morpho charges nothing for flash loans.
    uint128 public constant FLASHLOAN_PREMIUM_TOTAL = 0;

    IMorphoFlashLoan public immutable morpho;

    error InvalidMorpho();
    error OnlyMorpho();
    error LoanRejected();
    error TokenCallFailed(address token);

    constructor(address _morpho) {
        if (_morpho.code.length == 0) revert InvalidMorpho();
        morpho = IMorphoFlashLoan(_morpho);
    }

    /// @notice Same arguments and callback as Aave's Pool.flashLoanSimple; the premium is always 0.
    function flashLoanSimple(
        address receiver,
        address asset,
        uint256 amount,
        bytes calldata params,
        uint16
    ) external {
        morpho.flashLoan(asset, amount, abi.encode(receiver, asset, msg.sender, params));
    }

    /// @notice Morpho calls back only the contract that asked for the loan, so `data` is always the
    /// data encoded above.
    function onMorphoFlashLoan(uint256 amount, bytes calldata data) external {
        if (msg.sender != address(morpho)) revert OnlyMorpho();
        (address receiver, address asset, address initiator, bytes memory params) =
            abi.decode(data, (address, address, address, bytes));
        _call(asset, abi.encodeCall(IERC20.transfer, (receiver, amount)));
        if (!IFlashLoanSimpleReceiver(receiver).executeOperation(asset, amount, 0, initiator, params)) {
            revert LoanRejected();
        }
        _call(asset, abi.encodeWithSelector(0x23b872dd, receiver, address(this), amount)); // transferFrom
        // Morpho takes exactly `amount` straight after this returns, which uses the approval up.
        _call(asset, abi.encodeCall(IERC20.approve, (address(morpho), amount)));
    }

    /// @notice Where the loanable tokens sit (an aToken on Aave): Morpho's own balance here.
    function getReserveAToken(address) external view returns (address) {
        return address(morpho);
    }

    function _call(address token, bytes memory data) private {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || token.code.length == 0 || (ret.length != 0 && !abi.decode(ret, (bool)))) {
            revert TokenCallFailed(token);
        }
    }
}
