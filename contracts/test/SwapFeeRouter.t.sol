// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SwapFeeRouter} from "../src/SwapFeeRouter.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface FeeVm {
    function createSelectFork(string calldata) external returns (uint256);
    function envOr(string calldata, string calldata) external returns (string memory);
    function deal(address, uint256) external;
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function expectRevert(bytes calldata) external;
    function expectRevert(bytes4) external;
}

abstract contract FeeTestBase {
    FeeVm internal constant vm = FeeVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address internal constant FEE_TO = address(0xFEE);
    address internal user = address(0xA11CE);

    function _eq(uint256 a, uint256 b, string memory why) internal pure {
        require(a == b, why);
    }
}

// ── Unit tests: mock tokens and routers ─────────────────────────────────────────────────────────

contract MockToken is ERC20 {
    constructor() ERC20("Mock", "MCK") {}
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// Burns 1% on every transfer: a fee-on-transfer token the router must refuse.
contract TaxToken is ERC20 {
    constructor() ERC20("Tax", "TAX") {}
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 tax = value / 100;
            super._update(from, address(0), tax);
            value -= tax;
        }
        super._update(from, to, value);
    }
}

/// Pulls `amount` of tokenIn from its caller and pays `out` of tokenOut to `to`; can refund ETH,
/// leave input unspent, or revert.
contract MockRouter {
    function swapTokens(address tokenIn, uint256 amount, address tokenOut, uint256 out, address to)
        external
    {
        IERC20(tokenIn).transferFrom(msg.sender, address(this), amount);
        MockToken(tokenOut).mint(to, out);
    }
    function swapEth(address tokenOut, uint256 out, address to, uint256 refund) external payable {
        MockToken(tokenOut).mint(to, out);
        if (refund > 0) {
            (bool ok,) = msg.sender.call{value: refund}("");
            require(ok, "refund");
        }
    }
    function fail() external pure {
        revert("router said no");
    }
    function allowanceOf(address token, address owner) external view returns (uint256) {
        return IERC20(token).allowance(owner, address(this));
    }
}

contract SwapFeeRouterUnitTest is FeeTestBase {
    SwapFeeRouter internal fr;
    MockRouter internal router;
    MockToken internal tin;
    MockToken internal tout;

    function setUp() public {
        router = new MockRouter();
        address[] memory rs = new address[](1);
        rs[0] = address(router);
        fr = new SwapFeeRouter(FEE_TO, rs);
        tin = new MockToken();
        tout = new MockToken();
        tin.mint(user, 1_000_000);
        vm.deal(user, 10 ether);
    }

    function test_split() public view {
        (uint256 fee, uint256 net) = fr.split(1_000_000);
        _eq(fee, 2_500, "fee is 0.25%");
        _eq(net, 997_500, "net");
        (fee, net) = fr.split(399);
        _eq(fee, 0, "rounds down");
        _eq(net, 399, "net small");
    }

    function test_tokenSwapPaysFeeAndForwardsNet() public {
        (uint256 fee, uint256 net) = fr.split(1_000_000);
        bytes memory data = abi.encodeCall(
            MockRouter.swapTokens, (address(tin), net, address(tout), 500, user)
        );
        vm.startPrank(user);
        tin.approve(address(fr), 1_000_000);
        fr.swap(address(tin), 1_000_000, address(router), data);
        vm.stopPrank();
        _eq(tin.balanceOf(FEE_TO), fee, "fee recipient paid");
        _eq(tin.balanceOf(address(router)), net, "router got net");
        _eq(tout.balanceOf(user), 500, "user got output");
        _eq(tin.balanceOf(address(fr)), 0, "nothing left");
        _eq(router.allowanceOf(address(tin), address(fr)), 0, "approval reset");
    }

    function test_routerCannotPullMoreThanNet() public {
        bytes memory data = abi.encodeCall(
            MockRouter.swapTokens, (address(tin), 1_000_000, address(tout), 500, user)
        );
        vm.startPrank(user);
        tin.approve(address(fr), 1_000_000);
        bool reverted;
        try fr.swap(address(tin), 1_000_000, address(router), data) {} catch {
            reverted = true;
        }
        vm.stopPrank();
        require(reverted, "router pulling more than the post-fee approval must revert");
    }

    function test_unspentInputReturnsToUser() public {
        (, uint256 net) = fr.split(1_000_000);
        bytes memory data = abi.encodeCall(
            MockRouter.swapTokens, (address(tin), net - 100, address(tout), 1, user)
        );
        vm.startPrank(user);
        tin.approve(address(fr), 1_000_000);
        fr.swap(address(tin), 1_000_000, address(router), data);
        vm.stopPrank();
        _eq(tin.balanceOf(address(fr)), 0, "nothing left");
        _eq(tin.balanceOf(user), 100, "leftover returned");
    }

    function test_ethSwapPaysFeeAndPassesRefund() public {
        (uint256 fee, uint256 net) = fr.split(1 ether);
        bytes memory data = abi.encodeCall(MockRouter.swapEth, (address(tout), 7, user, 0.1 ether));
        uint256 before = user.balance;
        vm.prank(user);
        fr.swap{value: 1 ether}(address(0), 1 ether, address(router), data);
        _eq(FEE_TO.balance, fee, "fee in ETH");
        _eq(address(router).balance, net - 0.1 ether, "router kept net minus refund");
        _eq(user.balance, before - 1 ether + 0.1 ether, "refund passed to user");
        _eq(address(fr).balance, 0, "no ETH left");
        _eq(tout.balanceOf(user), 7, "output");
    }

    function test_rejectsUnknownRouterWrongValueZeroAndTaxToken() public {
        MockRouter other = new MockRouter();
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(SwapFeeRouter.RouterNotAllowed.selector, address(other)));
        fr.swap(address(tin), 1, address(other), "");

        vm.prank(user);
        vm.expectRevert(SwapFeeRouter.WrongValue.selector);
        fr.swap{value: 1}(address(0), 2, address(router), "");

        vm.prank(user);
        vm.expectRevert(SwapFeeRouter.WrongValue.selector);
        fr.swap{value: 1}(address(tin), 1, address(router), "");

        vm.prank(user);
        vm.expectRevert(SwapFeeRouter.ZeroAmount.selector);
        fr.swap(address(tin), 0, address(router), "");

        TaxToken tax = new TaxToken();
        tax.mint(user, 1_000);
        vm.startPrank(user);
        tax.approve(address(fr), 1_000);
        vm.expectRevert(SwapFeeRouter.FeeOnTransferToken.selector);
        fr.swap(address(tax), 1_000, address(router), "");
        vm.stopPrank();
    }

    function test_bubblesRouterRevert() public {
        vm.startPrank(user);
        tin.approve(address(fr), 1_000);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "router said no"));
        fr.swap(address(tin), 1_000, address(router), abi.encodeCall(MockRouter.fail, ()));
        vm.stopPrank();
    }

    function test_constructorChecks() public {
        address[] memory none = new address[](0);
        vm.expectRevert(SwapFeeRouter.NoRouters.selector);
        new SwapFeeRouter(FEE_TO, none);
        address[] memory eoa = new address[](1);
        eoa[0] = address(0xB0B);
        vm.expectRevert(SwapFeeRouter.ZeroAddress.selector);
        new SwapFeeRouter(FEE_TO, eoa);
        address[] memory rs = new address[](1);
        rs[0] = address(router);
        vm.expectRevert(SwapFeeRouter.ZeroAddress.selector);
        new SwapFeeRouter(address(0), rs);
    }
}

// ── Fork tests: the real Base routers the /swap page uses ─────────────────────────────────────────

struct AeroRoute {
    address from;
    address to;
    bool stable;
    address factory;
}

interface V2Router {
    function swapExactETHForTokens(uint256, address[] calldata, address, uint256)
        external
        payable
        returns (uint256[] memory);
    function swapExactTokensForETH(uint256, uint256, address[] calldata, address, uint256)
        external
        returns (uint256[] memory);
}

interface AeroRouter {
    function swapExactETHForTokens(uint256, AeroRoute[] calldata, address, uint256)
        external
        payable
        returns (uint256[] memory);
}

interface SwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(ExactInputSingleParams calldata) external payable returns (uint256);
    function multicall(uint256 deadline, bytes[] calldata) external payable returns (bytes[] memory);
    function refundETH() external payable;
    function unwrapWETH9(uint256, address) external payable;
}

interface SushiV3Router {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(ExactInputSingleParams calldata) external payable returns (uint256);
    function multicall(bytes[] calldata) external payable returns (bytes[] memory);
    function refundETH() external payable;
}

/// Each venue router the /swap page uses on Base, called through SwapFeeRouter with the same call
/// shapes as src/lib/amm/smart-routing.ts. Forks Base at the latest block (BASE_FORK_RPC_URL,
/// default the public endpoint): skip with `--no-match-contract SwapFeeRouterBaseFork` offline.
contract SwapFeeRouterBaseForkTest is FeeTestBase {
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant WETH = 0x4200000000000000000000000000000000000006;
    address constant UNI_V2 = 0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24;
    address constant UNI_V3 = 0x2626664c2603336E57B271c5C0b26F421741e481;
    address constant AERO = 0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43;
    address constant AERO_FACTORY = 0x420DD381b31aEf6683db6B902084cB0FFECe40Da;
    address constant PANCAKE_V2 = 0x8cFe327CEc66d1C090Dd72bd0FF11d690C33a2Eb;
    address constant SUSHI_V2 = 0x6BDED42c6DA8FBf0d2bA55B2fa120C5e0c8D7891;
    address constant BASESWAP = 0x327Df1E6de05895d2ab08513aaDD9313Fe505d86;
    address constant PANCAKE_V3 = 0x678Aa4bF4E210cf2166753e054d5b7c31cc7fa86;
    address constant SUSHI_V3 = 0xFB7eF66a7e61224DD6FcD0D7d9C3be5C8B049b9f;
    uint256 constant IN = 0.01 ether;

    SwapFeeRouter internal fr;

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_FORK_RPC_URL", string("https://mainnet.base.org")));
        address[] memory rs = new address[](8);
        rs[0] = UNI_V2;
        rs[1] = UNI_V3;
        rs[2] = AERO;
        rs[3] = PANCAKE_V2;
        rs[4] = SUSHI_V2;
        rs[5] = BASESWAP;
        rs[6] = PANCAKE_V3;
        rs[7] = SUSHI_V3;
        fr = new SwapFeeRouter(FEE_TO, rs);
        vm.deal(user, 1 ether);
    }

    function _path() internal pure returns (address[] memory p) {
        p = new address[](2);
        p[0] = WETH;
        p[1] = USDC;
    }

    /// ETH in through `router`; checks the fee, the user's USDC and that nothing stays behind.
    function _ethIn(address router, bytes memory data) internal returns (uint256 got) {
        (uint256 fee,) = fr.split(IN);
        uint256 usdc0 = IERC20(USDC).balanceOf(user);
        uint256 fee0 = FEE_TO.balance;
        vm.prank(user);
        fr.swap{value: IN}(address(0), IN, router, data);
        got = IERC20(USDC).balanceOf(user) - usdc0;
        require(got > 0, "user received USDC");
        _eq(FEE_TO.balance - fee0, fee, "fee recipient got 0.25% in ETH");
        _eq(address(fr).balance, 0, "no ETH left in fee router");
        _eq(IERC20(USDC).balanceOf(address(fr)), 0, "no USDC left in fee router");
    }

    function _v2(address router) internal returns (uint256) {
        (, uint256 net) = fr.split(IN);
        net; // V2 ETH-in uses msg.value
        return _ethIn(
            router,
            abi.encodeCall(V2Router.swapExactETHForTokens, (1, _path(), user, block.timestamp + 600))
        );
    }

    function _uniLikeV3(address router, uint24 fee) internal returns (uint256) {
        (, uint256 net) = fr.split(IN);
        bytes[] memory calls = new bytes[](2);
        calls[0] = abi.encodeCall(
            SwapRouter02.exactInputSingle,
            (SwapRouter02.ExactInputSingleParams(WETH, USDC, fee, user, net, 1, 0))
        );
        calls[1] = abi.encodeCall(SwapRouter02.refundETH, ());
        return _ethIn(router, abi.encodeCall(SwapRouter02.multicall, (block.timestamp + 600, calls)));
    }

    function test_uniswapV2() public {
        _v2(UNI_V2);
    }

    function test_pancakeV2() public {
        _v2(PANCAKE_V2);
    }

    function test_sushiV2() public {
        _v2(SUSHI_V2);
    }

    function test_baseSwap() public {
        _v2(BASESWAP);
    }

    function test_aerodrome() public {
        AeroRoute[] memory r = new AeroRoute[](1);
        r[0] = AeroRoute(WETH, USDC, false, AERO_FACTORY);
        _ethIn(AERO, abi.encodeCall(AeroRouter.swapExactETHForTokens, (1, r, user, block.timestamp + 600)));
    }

    function test_uniswapV3() public {
        _uniLikeV3(UNI_V3, 500);
    }

    function test_pancakeV3() public {
        _uniLikeV3(PANCAKE_V3, 100);
    }

    function test_sushiV3() public {
        (, uint256 net) = fr.split(IN);
        bytes[] memory calls = new bytes[](2);
        calls[0] = abi.encodeCall(
            SushiV3Router.exactInputSingle,
            (SushiV3Router.ExactInputSingleParams(WETH, USDC, 500, user, block.timestamp + 600, net, 1, 0))
        );
        calls[1] = abi.encodeCall(SushiV3Router.refundETH, ());
        _ethIn(SUSHI_V3, abi.encodeCall(SushiV3Router.multicall, (calls)));
    }

    /// ERC-20 in, native ETH out (the other direction): fee in USDC, ETH paid to the user.
    function test_usdcToEthUniswapV2() public {
        uint256 usdc = _v2(UNI_V2);
        (uint256 fee, uint256 net) = fr.split(usdc);
        address[] memory p = new address[](2);
        p[0] = USDC;
        p[1] = WETH;
        uint256 eth0 = user.balance;
        uint256 fee0 = IERC20(USDC).balanceOf(FEE_TO);
        vm.startPrank(user);
        IERC20(USDC).approve(address(fr), usdc);
        fr.swap(
            USDC,
            usdc,
            UNI_V2,
            abi.encodeCall(V2Router.swapExactTokensForETH, (net, 1, p, user, block.timestamp + 600))
        );
        vm.stopPrank();
        require(user.balance > eth0, "user received ETH");
        _eq(IERC20(USDC).balanceOf(FEE_TO) - fee0, fee, "fee in USDC");
        _eq(IERC20(USDC).balanceOf(address(fr)), 0, "no USDC left");
        _eq(IERC20(USDC).allowance(address(fr), UNI_V2), 0, "approval reset");
    }

    /// The router's own minimum still protects the user: an impossible minimum reverts the whole swap.
    function test_routerMinimumStillEnforced() public {
        vm.prank(user);
        vm.expectRevert(bytes("UniswapV2Router: INSUFFICIENT_OUTPUT_AMOUNT"));
        fr.swap{value: IN}(
            address(0),
            IN,
            UNI_V2,
            abi.encodeCall(
                V2Router.swapExactETHForTokens, (type(uint128).max, _path(), user, block.timestamp + 600)
            )
        );
    }
}
