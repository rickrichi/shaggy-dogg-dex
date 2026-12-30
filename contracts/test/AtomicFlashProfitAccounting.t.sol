// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AtomicFlashArbitrageRouter} from "../src/AtomicFlashArbitrageRouter.sol";

interface AccountingVm {
    function prank(address) external;
    function expectRevert(bytes calldata) external;
}

contract AccountingToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(allowance[from][msg.sender] >= amount, "allowance");
        allowance[from][msg.sender] -= amount;
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) private {
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}

contract AccountingPool {
    uint256 public premium = 1e6;

    function flashLoanSimple(address receiver, address asset, uint256 amount, bytes calldata params, uint16) external {
        AccountingToken token = AccountingToken(asset);
        require(token.transfer(receiver, amount));
        require(
            AtomicFlashArbitrageRouter(payable(receiver)).executeOperation(asset, amount, premium, msg.sender, params)
        );
        require(token.transferFrom(receiver, address(this), amount + premium));
    }
}

/// Deterministic swap substitute: no fork, RPC, signing or live funds.
contract AccountingVenue {
    function exchange(address asset, uint256 spend, uint256 received) external {
        AccountingToken token = AccountingToken(asset);
        require(token.transferFrom(msg.sender, address(this), spend));
        token.mint(msg.sender, received);
    }
}

contract AtomicFlashProfitAccountingTest {
    AccountingVm private constant vm = AccountingVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant LOAN = 1000e6;
    uint256 private constant RESERVE = 200e6;
    address private constant RECIPIENT = address(0xBEEF);
    AccountingToken private token;
    AccountingPool private pool;
    AccountingVenue private venue;
    AtomicFlashArbitrageRouter private router;

    function setUp() public {
        token = new AccountingToken();
        pool = new AccountingPool();
        venue = new AccountingVenue();
        router = new AtomicFlashArbitrageRouter(address(pool), address(this));
        token.mint(address(pool), 1_000_000e6);
    }

    function _run(uint256 returned, uint256 target) private {
        AtomicFlashArbitrageRouter.SwapStep[] memory steps = new AtomicFlashArbitrageRouter.SwapStep[](1);
        steps[0] = AtomicFlashArbitrageRouter.SwapStep(
            address(venue),
            address(token),
            LOAN,
            abi.encodeCall(AccountingVenue.exchange, (address(token), LOAN, returned))
        );
        router.executeGenericArbitrage(address(token), LOAN, target, RECIPIENT, steps);
    }

    function testIdleReservesCannotSubsidizeALosingRoute() public {
        token.mint(address(router), RESERVE);
        vm.expectRevert(bytes("Insufficient profit: Anti-loss guard triggered"));
        _run(LOAN - 10e6, 1e6);
        require(token.balanceOf(address(router)) == RESERVE, "reserve changed on revert");
        require(token.balanceOf(RECIPIENT) == 0, "false profit paid");
    }

    function testMinimumProfitCannotBeSatisfiedByIdleReserves() public {
        token.mint(address(router), RESERVE);
        uint256 returned = LOAN + pool.premium() + 1e6;
        vm.expectRevert(bytes("Insufficient profit: Anti-loss guard triggered"));
        _run(returned, 2e6);
    }

    function testOnlyNewProfitIsPaidAndLoanFeeIsRepaid() public {
        token.mint(address(router), RESERVE);
        uint256 poolBefore = token.balanceOf(address(pool));
        _run(LOAN + pool.premium() + 5e6, 5e6);
        require(token.balanceOf(RECIPIENT) == 5e6, "payout includes reserve");
        require(token.balanceOf(address(router)) == RESERVE, "idle reserve not preserved");
        require(token.balanceOf(address(pool)) == poolBefore + pool.premium(), "loan fee not repaid");
    }

    function testFreshRouterStillPaysRealProfit() public {
        _run(LOAN + pool.premium() + 5e6, 5e6);
        require(token.balanceOf(RECIPIENT) == 5e6, "incorrect fresh-router payout");
        require(token.balanceOf(address(router)) == 0, "unexpected remaining balance");
    }

    function _runTwoSteps(uint256 firstReturn, uint256 finalReturn) private {
        AtomicFlashArbitrageRouter.SwapStep[] memory steps = new AtomicFlashArbitrageRouter.SwapStep[](2);
        steps[0] = AtomicFlashArbitrageRouter.SwapStep(
            address(venue),
            address(token),
            LOAN,
            abi.encodeCall(AccountingVenue.exchange, (address(token), LOAN, firstReturn))
        );
        steps[1] = AtomicFlashArbitrageRouter.SwapStep(
            address(venue),
            address(token),
            firstReturn,
            abi.encodeCall(AccountingVenue.exchange, (address(token), firstReturn, finalReturn))
        );
        router.executeGenericArbitrage(address(token), LOAN, 5e6, RECIPIENT, steps);
    }

    function testIntermediateGainCannotHideFinalMultiPoolLoss() public {
        token.mint(address(router), RESERVE);
        vm.expectRevert(bytes("Insufficient profit: Anti-loss guard triggered"));
        _runTwoSteps(LOAN + 20e6, LOAN - 5e6);
        require(token.balanceOf(address(router)) == RESERVE, "multi-pool loss consumed reserve");
        require(token.balanceOf(address(venue)) == 0, "first step was not rolled back");
        require(token.balanceOf(RECIPIENT) == 0, "intermediate gain was paid as profit");
    }

    function testFinalMultiPoolProfitUsesWholeRouteNotPerLegDeltas() public {
        token.mint(address(router), RESERVE);
        _runTwoSteps(LOAN - 10e6, LOAN + pool.premium() + 5e6);
        require(token.balanceOf(RECIPIENT) == 5e6, "incorrect whole-route payout");
        require(token.balanceOf(address(router)) == RESERVE, "whole-route reserve changed");
    }

    function testRevertedTradeDoesNotPoisonNextLoanContext() public {
        vm.expectRevert(bytes("Insufficient profit: Anti-loss guard triggered"));
        _run(LOAN, 1e6);
        _run(LOAN + pool.premium() + 5e6, 5e6);
        _run(LOAN + pool.premium() + 5e6, 5e6);
        require(token.balanceOf(RECIPIENT) == 10e6, "subsequent loans failed");
    }

    function testCallbackCannotBeReplayedOutsideALoan() public {
        vm.prank(address(pool));
        vm.expectRevert(bytes("No active loan"));
        router.executeOperation(address(token), LOAN, 0, address(router), "");
    }

    function testAccountingVersionAdvertisesReservePreservation() public view {
        require(router.profitAccountingVersion() == 2, "wrong accounting version");
    }
}
