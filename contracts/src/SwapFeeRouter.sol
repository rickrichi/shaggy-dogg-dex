// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title SwapFeeRouter
/// @notice Takes a 0.25% interface fee on the input of a swap and forwards the rest to one of a fixed
///         set of DEX routers in the same transaction. The router call (built by the DEX front end)
///         carries its own recipient and minimum output, so the router still enforces the user's
///         slippage limit.
/// @dev No owner, no admin, no upgrade path: the fee, the recipient and the router allow-list are
///      fixed at deployment. The contract holds nothing between calls. It approves the router for
///      exactly the post-fee amount and resets that approval to zero, and it returns any input
///      tokens or ETH the router leaves or refunds to the caller. Fee-on-transfer input tokens are
///      rejected, because the router call is built for the exact post-fee amount.
contract SwapFeeRouter is ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Interface fee in basis points of the input amount (0.25%).
    uint256 public constant FEE_BIPS = 25;
    uint256 private constant BIPS = 10_000;

    /// @notice Receives the interface fee.
    address public immutable feeRecipient;

    /// @notice DEX routers this contract may call, fixed at deployment.
    mapping(address => bool) public isRouter;
    address[] private _routers;

    event Swapped(
        address indexed user,
        address indexed router,
        address indexed tokenIn,
        uint256 amountIn,
        uint256 fee
    );

    error ZeroAddress();
    error NoRouters();
    error RouterNotAllowed(address router);
    error ZeroAmount();
    error WrongValue();
    error FeeOnTransferToken();
    error FeeTransferFailed();
    error RefundFailed();

    constructor(address feeRecipient_, address[] memory routers_) {
        if (feeRecipient_ == address(0)) revert ZeroAddress();
        if (routers_.length == 0) revert NoRouters();
        feeRecipient = feeRecipient_;
        for (uint256 i; i < routers_.length; ++i) {
            address r = routers_[i];
            if (r == address(0) || r.code.length == 0) revert ZeroAddress();
            if (!isRouter[r]) {
                isRouter[r] = true;
                _routers.push(r);
            }
        }
    }

    /// @notice The allow-listed routers.
    function routers() external view returns (address[] memory) {
        return _routers;
    }

    /// @notice The fee charged on `amountIn`, and the amount the router call must spend.
    function split(uint256 amountIn) public pure returns (uint256 fee, uint256 net) {
        fee = (amountIn * FEE_BIPS) / BIPS;
        net = amountIn - fee;
    }

    /// @notice Swap through `router`, paying the interface fee on the input.
    /// @param tokenIn Input token, or address(0) for native ETH (then msg.value must equal amountIn).
    /// @param amountIn Total input including the fee.
    /// @param router An allow-listed DEX router.
    /// @param data The router call, built for `amountIn - fee` with the user as recipient.
    /// @return result The router call's return data.
    function swap(address tokenIn, uint256 amountIn, address router, bytes calldata data)
        external
        payable
        nonReentrant
        returns (bytes memory result)
    {
        if (!isRouter[router]) revert RouterNotAllowed(router);
        if (amountIn == 0) revert ZeroAmount();
        (uint256 fee, uint256 net) = split(amountIn);

        if (tokenIn == address(0)) {
            if (msg.value != amountIn) revert WrongValue();
            if (fee > 0) {
                (bool paid,) = feeRecipient.call{value: fee}("");
                if (!paid) revert FeeTransferFailed();
            }
            result = _call(router, net, data);
        } else {
            if (msg.value != 0) revert WrongValue();
            IERC20 token = IERC20(tokenIn);
            uint256 before = token.balanceOf(address(this));
            token.safeTransferFrom(msg.sender, address(this), amountIn);
            if (token.balanceOf(address(this)) - before != amountIn) revert FeeOnTransferToken();
            if (fee > 0) token.safeTransfer(feeRecipient, fee);
            token.forceApprove(router, net);
            result = _call(router, 0, data);
            token.forceApprove(router, 0);
            uint256 left = token.balanceOf(address(this));
            if (left > 0) token.safeTransfer(msg.sender, left);
        }

        // Routers refund unused ETH to their caller (this contract): pass it on.
        uint256 eth = address(this).balance;
        if (eth > 0) {
            (bool refunded,) = msg.sender.call{value: eth}("");
            if (!refunded) revert RefundFailed();
        }
        emit Swapped(msg.sender, router, tokenIn, amountIn, fee);
    }

    function _call(address router, uint256 value, bytes calldata data)
        private
        returns (bytes memory result)
    {
        bool ok;
        (ok, result) = router.call{value: value}(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(result, 32), mload(result))
            }
        }
    }

    /// @dev Accepts ETH refunds and WETH unwraps from routers during a swap.
    receive() external payable {}
}
