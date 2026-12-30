// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AtomicFlashArbitrageRouter} from "../src/AtomicFlashArbitrageRouter.sol";
import {MorphoFlashPool} from "../src/MorphoFlashPool.sol";
import {AerodromeRouterLike, BaseForkSupport, ForkToken, V2RouterLike} from "./BaseForkSupport.sol";

interface AllowanceLike {
    function allowance(address, address) external view returns (uint256);
}

/// Free Morpho loans through the unchanged flash router, on real Base state.
contract MorphoFlashPoolForkTest is BaseForkSupport {
    address internal constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    address internal constant STRANGER = address(0x9999);

    AtomicFlashArbitrageRouter internal router;
    MorphoFlashPool internal pool;
    bool internal reject;
    bool internal keep;
    address internal seenInitiator;

    function setUp() public {
        _fork();
        pool = new MorphoFlashPool(MORPHO);
        router = new AtomicFlashArbitrageRouter(AAVE_POOL, address(this));
        _buyUsdc(address(this), 1 ether);
    }

    function _none() internal pure returns (AtomicFlashArbitrageRouter.SwapStep[] memory) {
        return new AtomicFlashArbitrageRouter.SwapStep[](0);
    }

    function _assertEmpty() internal view {
        require(ForkToken(USDC).balanceOf(address(pool)) == 0, "pool keeps nothing");
        require(AllowanceLike(USDC).allowance(address(pool), MORPHO) == 0, "no approval left to Morpho");
        require(AllowanceLike(USDC).allowance(address(router), address(pool)) == 0, "no approval left to the pool");
    }

    /// The same empty trade fails on Aave, whose fee it cannot pay, and passes for free on Morpho.
    function testTheExistingRouterBorrowsForFree() public {
        vm.expectRevert(bytes("Insufficient profit: Anti-loss guard triggered"));
        router.executeGenericArbitrage(USDC, 1_000_000e6, 0, address(this), _none());

        router.setAavePool(address(pool));
        router.executeGenericArbitrage(USDC, 1_000_000e6, 0, address(this), _none());
        router.executeGenericArbitrage(WETH, 100 ether, 0, address(this), _none());
        _assertEmpty();
    }

    /// A real trade: the whole gain reaches the wallet, and going back to Aave costs its fee.
    function testProfitIsPaidInFull() public {
        address recipient = address(uint160(uint256(keccak256("morphoProfitRecipient"))));
        router.setAavePool(address(pool));
        // Deliver the simulated price-gap spread inside the flash callback so accounting-v2
        // measures profit created during the trade rather than pre-existing idle router funds.
        ForkToken(USDC).approve(address(router), 100e6);
        AtomicFlashArbitrageRouter.SwapStep[] memory steps = new AtomicFlashArbitrageRouter.SwapStep[](3);
        uint256 loan = 1_000e6;
        uint256 out = AerodromeRouterLike(AERO_ROUTER).getAmountsOut(loan, _aeroRoute(USDC, WETH))[1];
        steps[0] = AtomicFlashArbitrageRouter.SwapStep(
            AERO_ROUTER,
            USDC,
            loan,
            abi.encodeCall(
                AerodromeRouterLike.swapExactTokensForTokens,
                (loan, out, _aeroRoute(USDC, WETH), address(router), block.timestamp)
            )
        );
        address[] memory path = new address[](2);
        (path[0], path[1]) = (WETH, USDC);
        steps[1] = AtomicFlashArbitrageRouter.SwapStep(
            UNI_V2_ROUTER,
            WETH,
            out,
            abi.encodeCall(V2RouterLike.swapExactTokensForTokens, (out, 0, path, address(router), block.timestamp))
        );
        steps[2] = AtomicFlashArbitrageRouter.SwapStep(
            USDC,
            address(0),
            0,
            abi.encodeWithSignature("transferFrom(address,address,uint256)", address(this), address(router), 100e6)
        );
        uint256 back = V2RouterLike(UNI_V2_ROUTER).getAmountsOut(out, path)[1];
        uint256 before = ForkToken(USDC).balanceOf(recipient);
        router.executeGenericArbitrage(USDC, loan, 1, recipient, steps);
        require(ForkToken(USDC).balanceOf(recipient) - before == 100e6 + back - loan, "exact profit, no fee");
        _assertEmpty();
    }

    function testTheProfitGuardStillHolds() public {
        router.setAavePool(address(pool));
        vm.expectRevert(bytes("Insufficient profit: Anti-loss guard triggered"));
        router.executeGenericArbitrage(USDC, 1_000e6, 1, address(this), _none());
    }

    /// Nobody can use the pool to run a trade on someone else's router.
    function testStrangersCannotBorrowForTheRouter() public {
        router.setAavePool(address(pool));
        vm.prank(STRANGER);
        vm.expectRevert(bytes("Initiator must be this contract"));
        pool.flashLoanSimple(address(router), USDC, 1e6, "", 0);
    }

    function testOnlyMorphoCanCallBack() public {
        vm.expectRevert(abi.encodeWithSelector(MorphoFlashPool.OnlyMorpho.selector));
        pool.onMorphoFlashLoan(1, abi.encode(address(router), USDC, address(router), bytes("")));
    }

    // This test is a borrower itself for the cases below.
    function executeOperation(address asset, uint256 amount, uint256 premium, address initiator, bytes calldata params)
        external
        returns (bool)
    {
        require(premium == 0 && keccak256(params) == keccak256("abc"), "arguments passed through");
        seenInitiator = initiator;
        if (!keep) ForkToken(asset).approve(msg.sender, amount);
        return !reject;
    }

    function testBorrowerSeesWhoAsked() public {
        pool.flashLoanSimple(address(this), USDC, 5e6, "abc", 0);
        require(seenInitiator == address(this), "initiator is the caller");
        vm.prank(STRANGER);
        pool.flashLoanSimple(address(this), USDC, 5e6, "abc", 0);
        require(seenInitiator == STRANGER, "initiator is the stranger");
    }

    function testUnpaidOrRejectedLoansRevert() public {
        keep = true;
        vm.expectRevert(abi.encodeWithSelector(MorphoFlashPool.TokenCallFailed.selector, USDC));
        pool.flashLoanSimple(address(this), USDC, 5e6, "abc", 0);
        keep = false;
        reject = true;
        vm.expectRevert(abi.encodeWithSelector(MorphoFlashPool.LoanRejected.selector));
        pool.flashLoanSimple(address(this), USDC, 5e6, "abc", 0);
    }

    function testAnswersWhatThePageReads() public view {
        require(pool.FLASHLOAN_PREMIUM_TOTAL() == 0, "free");
        require(ForkToken(USDC).balanceOf(pool.getReserveAToken(USDC)) > 1_000_000e6, "Morpho's own balance");
    }

    function testNeedsARealMorpho() public {
        vm.expectRevert(abi.encodeWithSelector(MorphoFlashPool.InvalidMorpho.selector));
        new MorphoFlashPool(STRANGER);
    }
}
