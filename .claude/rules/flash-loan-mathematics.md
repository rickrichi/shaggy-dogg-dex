---
description: Mathematical principles, strategy evaluation, risk optimization, and execution safeguards for flash-loan systems.
paths:
  - "**/*flash*"
  - "**/*Flash*"
  - "**/*arbitrage*"
  - "**/*Arbitrage*"
  - "**/*liquidation*"
  - "**/*Liquidation*"
  - "**/*executor*"
  - "**/*Executor*"
  - "**/*route*"
  - "**/*Route*"
---

# Flash-Loan Mathematics and Risk-Adjusted Strategy Rules

## 1. Purpose and governing principle

A flash loan is temporary, uncollateralized liquidity that must be
borrowed, used, and repaid within one atomic blockchain transaction. The
loan itself does not generate economic value. Profit must come from a
strategy such as arbitrage, liquidation, refinancing, collateral
restructuring, or another operation that creates or captures value
greater than every associated cost.

The system must optimize **risk-adjusted economic value captured per
transaction**, not the amount borrowed.

The governing principle is:

$$
\text{Net Economic Value} = \text{Value Captured} -
\text{All Costs}
$$

Never treat a quoted spread, gross revenue, borrowed principal, or
simulated profit as realized profit.

## 2. Notation

Use consistent units and token decimals throughout all calculations.

| Symbol | Meaning |
| --- | --- |
| $Q$ or $L$ | Flash-loan principal / borrowed amount |
| $f$ | Flash-loan fee rate |
| $F(Q)$ | Flash-loan fee |
| $R(Q)$ | Total proceeds or revenue from the strategy, denominated in the same numeraire as $Q$ |
| $G(Q)$ | Gas expenditure, converted into the numeraire |
| $S(Q)$ | Adverse slippage / price-impact cost |
| $C(Q)$ | Other protocol, routing, builder, or execution costs |
| $N(Q)$ | Net profit in a successful execution |
| $P_{\min}$ | Minimum acceptable net profit |
| $p_s$ | Probability of successful execution |
| $p_f$ | Probability of failure, $1-p_s$ |
| $L_f$ | Economic cost of a failed attempt |
| $EV$ | Expected value |
| $\sigma$ | Standard deviation of transaction profit |
| $CVaR_\alpha$ | Conditional Value at Risk at confidence level $\alpha$ |
| $\lambda$ | Risk-aversion coefficient |
| $Q_{\max}$ | Maximum usable liquidity |
| $s_{\max}$ | Maximum permitted slippage |

All amounts compared or added must be converted into the same numeraire,
such as USDC. Do not mix token units, raw integer units, and dollar
values.

Operational conversion of a raw on-chain amount $a$ of a token with
$d$ decimals at price $P$ (numeraire per whole token):

$$
V=\frac{a\cdot P}{10^{d}}
$$

Keep $a$ as an exact integer until this final conversion; compare
amounts of the same token in raw units.

## 3. Flash-loan fee and repayment

For a fee rate (f):

$$
F(Q)=Qf
$$

Required repayment:

$$
\boxed{R_{\text{repay}}=Q+F(Q)=Q(1+f)}
$$

The atomic repayment invariant is:

$$
\boxed{B_{\text{repay}} \ge Q+F(Q)}
$$

where $B_{\text{repay}}$ is the actual token balance available
to the lender at repayment time.

Use the exact fee calculation and rounding rules of the selected lender.
Do not assume all lenders use the same fee or rounding convention.

Operational form for Aave V3, whose `percentMul` rounds half up, with
$f_{\text{bps}}$ read live from `FLASHLOAN_PREMIUM_TOTAL()` at the quoted
block:

$$
\boxed{F(Q)=\left\lfloor\frac{Q\cdot f_{\text{bps}}+5000}{10000}\right\rfloor}
$$

A transaction that cannot satisfy the lender's repayment requirement
must revert. The system must not count borrowed principal as revenue.

## 4. Core net-profit equation

If (R(Q)) is total strategy proceeds after trading, including recovery
of the borrowed principal, successful-execution net profit is:

$$
\boxed{
N(Q)=R(Q)-Q-F(Q)-G(Q)-S(Q)-C(Q)
}
$$

The basic profitability condition is:

$$
N(Q)>0
$$

A production strategy should require a configured safety margin:

$$
\boxed{N(Q)\ge P_{\min}}
$$

Avoid double-counting costs. If gas, slippage, or fees are already
included in (R(Q)) or another cost term, they must not be subtracted a
second time.

Operational on-chain form: the executor must enforce, in the borrowed
asset's raw units, with $B_{\text{final}}$ its balance after the last
swap and before repayment:

$$
\boxed{B_{\text{final}}\ge Q+F(Q)+P_{\min}}
$$

where $P_{\min}$ here is the minimum profit in the borrowed asset, set
off-chain to cover $G$ and $C$ plus the required margin. Realized
transaction profit is then $B_{\text{final}}-Q-F(Q)$, and realized net
profit subtracts the gas actually paid.

## 5. DEX arbitrage

### 5.1 Price discrepancy

For the same asset on two venues:

-   (P_A): buy price on venue A
-   (P_B): sell price on venue B

Absolute price difference:

$$
\Delta P=P_B-P_A
$$

Relative discrepancy:

$$
D=\frac{P_B-P_A}{P_A}
$$

Percentage discrepancy:

$$
D_{\%}=100\frac{P_B-P_A}{P_A}
$$

A positive price discrepancy is only a preliminary signal. It is not
proof of profitability because executable prices depend on pool depth,
fees, trade size, and state at execution.

### 5.2 Simplified no-price-impact example

For an initial amount (Q), ignoring price impact:

$$
A_{\text{bought}}=\frac{Q}{P_A}
$$

$$
R_{\text{sale}}=A_{\text{bought}}P_B
$$

$$
N_{\text{gross}}=R_{\text{sale}}-Q
$$

Then subtract flash-loan fees, DEX fees, gas, slippage, and other costs
to obtain net profit.

### 5.3 Minimum spread approximation

If (c) represents aggregate proportional costs and $G+P_{\min}$
represents fixed costs plus the required profit threshold, a simplified
minimum spread is:

$$
\boxed{
D_{\min}\approx c+\frac{G+P_{\min}}{Q}
}
$$

This is an approximation only. Exact calculations must use actual swap
quotes or pool-state math and must include price impact and fee
compounding.

### 5.4 Exact route-based calculation

For a route with two swaps:

$$
A_1=\operatorname{SwapOut}_A(Q)
$$

$$
R_2=\operatorname{SwapOut}_B(A_1)
$$

$$
N(Q)=R_2-Q-F(Q)-G(Q)-C(Q)
$$

Any adverse execution loss not already reflected in the actual swap
output must be accounted for without double-counting.

Operational form for a route of $n$ hops over pools $p_1,\dots,p_n$,
each quoted at the exact amount it will receive, from the same block:

$$
A_0=Q,\qquad A_i=\operatorname{SwapOut}_{p_i}(A_{i-1}),\qquad
\boxed{N(Q)=A_n-Q-F(Q)-G(Q)-C(Q)}
$$

## 6. Constant-product AMM mathematics

For a constant-product pool:

$$
\boxed{xy=k}
$$

where (x) and (y) are token reserves and (k) is the invariant, subject
to the AMM's fee and implementation rules.

For a Uniswap V2-style pool with a 0.3% swap fee:

$$
\boxed{
\text{AmountOut}
=
\frac{997\cdot\text{AmountIn}\cdot\text{ReserveOut}}
{1000\cdot\text{ReserveIn}+997\cdot\text{AmountIn}}
}
$$

This formula is specific to the stated fee convention. Do not apply it
unchanged to pools with different fees, different invariant functions,
concentrated liquidity, hooks, or other AMM designs.

General integer form for a constant-product pool with fee $\phi$ in
parts per million ($\phi=3000$ reproduces the 0.3% formula above):

$$
\boxed{
\text{AmountOut}=\left\lfloor
\frac{\text{AmountIn}\,(10^6-\phi)\,\text{ReserveOut}}
{10^6\,\text{ReserveIn}+\text{AmountIn}\,(10^6-\phi)}
\right\rfloor
}
$$

Stable-swap pools use a different invariant (for example
$x^3y+xy^3=k$ for Solidly-style stable pools such as Aerodrome stable);
quote them with their own math or the venue's on-chain quoter.

The execution price changes with trade size. Use reserve-aware or
pool-specific quote math, not spot price alone.

For concentrated-liquidity pools, compute output using current price,
active liquidity, tick boundaries, fee tier, and any applicable
pool-specific behavior.

## 7. Two-DEX arbitrage

Let:

-   (E_A(Q)): asset amount obtained by swapping (Q) on DEX A
-   (U_B(E_A)): numeraire amount received when selling that asset on DEX
    B

Then:

$$
\boxed{
N_{\text{arb}}(Q)=U_B(E_A(Q))-Q-F(Q)-G(Q)-C(Q)
}
$$

The route is acceptable only if:

$$
N_{\text{arb}}(Q)\ge P_{\min}
$$

All swap fees and price impact must be included in the route outputs or
separately accounted for, but never both.

## 8. Liquidation

Liquidation captures value through protocol-defined incentives for
repaying eligible debt and receiving collateral.

### 8.1 Health factor

A simplified lending health factor is:

$$
\boxed{HF=\frac{C\cdot LT}{D}}
$$

where:

-   (C): collateral value, using the protocol's oracle valuation
-   (LT): applicable liquidation threshold
-   (D): debt value, including accrued interest as required by the
    protocol

A position is generally eligible for liquidation when:

$$
HF<1
$$

This is a simplified representation. Actual eligibility, debt selection,
close factors, isolation rules, e-mode, oracle behavior, and liquidation
mechanics are protocol-specific.

### 8.2 Liquidation incentive

If (X) is the debt repaid and (b) is a simplified liquidation bonus:

$$
V_{\text{collateral received}}=X(1+b)
$$

Simplified gross incentive:

$$
N_{\text{gross}}=Xb
$$

A more accurate net result values the actual collateral received at an
executable liquidation or sale price:

$$
\boxed{
N_{\text{liq}}=
V_{\text{collateral realized}}
-X-F(Q)-G-S-C
}
$$

Do not assume the bonus is pure profit. Include collateral sale fees,
market impact, oracle/execution differences, protocol close-factor
limits, and repayment costs.

## 9. Refinancing

Refinancing can create value by replacing expensive debt with cheaper
debt. The benefit is often future interest savings rather than immediate
cash proceeds.

### 9.1 Simple interest-savings approximation

Let:

-   (D): debt balance
-   (r_A): old annual rate
-   (r_B): new annual rate
-   (T): time in years

Then:

$$
S_{\text{interest}}=D(r_A-r_B)T
$$

This is a simplified constant-balance approximation. Actual protocols
may accrue interest continuously, per block, per second, or using
variable rates and changing debt balances.

### 9.2 Net present value

For savings (S_t) in period (t), discount rate (d), and initial
refinancing costs (C_0):

$$
\boxed{
NPV=\sum_{t=1}^{N}\frac{S_t}{(1+d)^t}-C_0
}
$$

Refinancing is economically attractive under this model when:

$$
NPV>0
$$

Account for variable-rate risk, collateral changes, liquidation risk,
migration costs, and the possibility that the new rate changes.

Do not represent future interest savings as immediate on-chain
transaction profit. Track immediate realized cash flows and projected
economic benefits separately.

## 10. Collateral swapping and position restructuring

Let:

-   (C_A): value of original collateral
-   (C_B): value of replacement collateral
-   (D): outstanding debt

Collateralization ratios:

$$
CR_A=\frac{C_A}{D}
$$

$$
CR_B=\frac{C_B}{D}
$$

A simplified health factor for the replacement collateral is:

$$
HF_B=\frac{C_B LT_B}{D}
$$

A migration must satisfy the protocol's health and collateral
constraints, with an explicit safety buffer:

$$
HF_B\ge HF_{\min}
$$

The economic cost of a collateral conversion can be represented as:

$$
C_{\text{swap}}=
V_{\text{old realized}}-V_{\text{new acquired}} +F+G+C
$$

Use consistent valuation timestamps and executable prices. A collateral
swap may create strategic value through improved risk, borrowing terms,
or capital efficiency, even if it does not generate immediate cash
profit.

## 11. Triangular arbitrage

For a cycle through three markets, define:

-   (R_1): output units of asset 2 per input unit of asset 1
-   (R_2): output units of asset 3 per input unit of asset 2
-   (R_3): output units of asset 1 per input unit of asset 3

The idealized cycle multiplier is:

$$
M=R_1R_2R_3
$$

Before costs, a theoretical opportunity exists when:

$$
M>1
$$

For fee rates (f_1,f_2,f_3), under a simplified constant-rate model:

$$
M_{\text{effective}}= R_1R_2R_3(1-f_1)(1-f_2)(1-f_3)
$$

The cycle is profitable before fixed costs only if:

$$
M_{\text{effective}}>1
$$

For initial capital (Q):

$$
\boxed{
N_{\text{tri}}=
Q(M_{\text{effective}}-1)-F-G-S-C
}
$$

Real AMM routes have size-dependent exchange rates. Recompute every leg
using the state resulting from the preceding leg; do not multiply static
spot prices and assume the result is executable.

Operational form: the executable cycle is the composition of exact
quotes, and the size-dependent multiplier is

$$
M(Q)=\frac{\operatorname{SwapOut}_{p_3}\big(\operatorname{SwapOut}_{p_2}(\operatorname{SwapOut}_{p_1}(Q))\big)}{Q},
\qquad
\boxed{N_{\text{tri}}(Q)=Q\big(M(Q)-1\big)-F(Q)-G-C}
$$

with $S$ already inside the quotes. Each pool may appear at most once in
a cycle, because a reused pool's state has already moved.

## 12. Gas cost

Let:

-   (g): gas units consumed
-   (p_g): gas price in ETH per gas unit
-   $P_{\text{ETH}}$: ETH price in the chosen numeraire

Then:

$$
\boxed{G=g\cdot p_g\cdot P_{\text{ETH}}}
$$

Use the network's actual fee model, including applicable base fee,
priority fee, L1 data fee, or other chain-specific charges.

Operational form on OP Stack chains such as Base, with base fee $b$,
priority fee $p_{\text{prio}}$, and L1 data fee $F_{L1}$ (in ETH) from the
`GasPriceOracle` predeploy for the exact signed transaction:

$$
\boxed{G=\big(g\,(b+p_{\text{prio}})+F_{L1}\big)\,P_{\text{ETH}}}
$$

Estimate gas for the exact transaction path. A failed transaction may
still consume gas even though its state changes are reverted.

## 13. Slippage and price impact

A simple adverse price-deviation measure is:

$$
s=\frac{|P_{\text{actual}}-P_{\text{expected}}|}
{P_{\text{expected}}}
$$

For a trade where the direction of adverse movement is known, calculate
slippage using the appropriate buy or sell convention. Do not use an
absolute difference if it would incorrectly classify favorable execution
as a loss.

A route-level slippage cost can be represented as:

$$
S_{\text{total}}=\sum_{i=1}^{n}S_i
$$

Execution must satisfy:

$$
s_{\text{route}}\le s_{\max}
$$

Prefer minimum-output constraints derived from actual route quotes. The
contract must enforce those constraints on-chain; an off-chain estimate
alone is not protection.

Operational form: for hop $i$ with exact quote $\hat{A}_i$ and tolerance
$s_{\text{bps}}$, the enforced minimum is

$$
m_i=\left\lfloor\frac{\hat{A}_i\,(10000-s_{\text{bps}})}{10000}\right\rfloor,
\qquad
\boxed{m_n\ge Q+F(Q)+P_{\min}}
$$

The final hop's minimum must never fall below the repayment-plus-profit
threshold, whatever tolerance the earlier hops use.

## 14. Loan-size optimization

The objective is to select the loan amount that maximizes net or
risk-adjusted value, not to maximize the borrowed principal.

Basic net-profit optimization:

$$
\boxed{
Q^*=\arg\max_Q N(Q)
}
$$

Subject to:

$$
0<Q\le Q_{\text{available}}
$$

$$
N(Q)\ge P_{\min}
$$

$$
s(Q)\le s_{\max}
$$

$$
B_{\text{final}}(Q)\ge Q+F(Q)
$$

For a smooth unconstrained interior optimum:

$$
N'(Q^*)=0
$$

and for a local maximum:

$$
N''(Q^*)<0
$$

### 14.1 Marginal net value

$$
\boxed{
MV(Q)=\frac{dN(Q)}{dQ}
}
$$

Expanding:

$$
MV(Q)=R'(Q)-1-F'(Q)-G'(Q)-S'(Q)-C'(Q)
$$

Interpretation:

-   $MV(Q)>0$: an incremental increase in loan size increases net
    profit.
-   (MV(Q)=0): the smooth objective is locally stationary.
-   $MV(Q)<0$: an incremental increase in loan size reduces net profit.

For constrained or discrete execution, the optimum may occur at a
constraint boundary or at a discrete candidate amount rather than where
the derivative is zero.

Operational form: evaluate a finite candidate set
$\mathcal{Q}\subset(0,Q_{\text{available}}]$, quoted exactly at one block,
and choose

$$
\boxed{Q^*=\arg\max_{Q\in\mathcal{Q}}\;N(Q)\quad\text{s.t. every constraint above}}
$$

If $Q^*$ is an interior grid point, refine between its neighbors; if it
is the largest candidate, extend the grid before concluding.

## 15. Execution probability and expected value

A transaction can be profitable in simulation but fail to execute
profitably on-chain.

Let:

-   (p_s): probability of success
-   (p_f=1-p_s): probability of failure
-   (N_s): net profit if successful
-   (L_f): cost of failure, including gas and other unrecovered costs

Then:

$$
\boxed{
EV=p_sN_s-p_fL_f
}
$$

If success is decomposed into conditional stages:

$$
p_s=P(I)\cdot P(E\mid I)\cdot P(R\mid I,E)
$$

where (I) is inclusion, (E) is the opportunity remaining
executable/profitable, and (R) is repayment and execution success.

Do not assume these events are independent. Use conditional
probabilities or a jointly calibrated model.

Model failed-transaction costs realistically. Atomic reversion generally
prevents the borrowed principal from becoming an ordinary unsecured
loss, but gas and other transaction costs can still be lost.

## 16. Risk-adjusted expected value

### 16.1 Mean-variance model

Let:

-   (EV(Q)): expected transaction profit
-   $\sigma(Q)$: standard deviation of transaction profit
-   $\lambda$: risk-aversion coefficient

A simple risk-adjusted objective is:

$$
\boxed{
J(Q)=EV(Q)-\lambda\sigma(Q)
}
$$

Optimization:

$$
Q^*=\arg\max_Q[EV(Q)-\lambda\sigma(Q)]
$$

This is a simplified mean-risk model. It penalizes dispersion but does
not specifically isolate extreme downside outcomes.

### 16.2 Conditional Value at Risk

Let (Loss) be the loss distribution and $\alpha$ a confidence
level, such as 95%.

$$
CVaR_\alpha=
E[Loss\mid Loss\ge VaR_\alpha]
$$

A downside-focused objective is:

$$
\boxed{
J(Q)=EV(Q)-\lambda CVaR_\alpha(Q)
}
$$

A production model should define whether loss includes failed gas,
adverse successful execution, operational costs, or other losses. Use a
consistent loss sign convention and a statistically meaningful sample.

A downside-risk constraint may also be imposed:

$$
CVaR_\alpha(Q)\le L_{\max}
$$

CVaR estimates must be calibrated from relevant data or a defensible
scenario model; do not insert arbitrary values and treat them as
measured risk.

## 17. Capital efficiency

A basic capital-efficiency measure is:

$$
\boxed{CE(Q)=\frac{N(Q)}{Q}}
$$

Expected capital efficiency can be expressed as:

$$
CE_{EV}(Q)=\frac{EV(Q)}{Q}
$$

A higher ratio means more value per borrowed unit, but it does not
necessarily mean greater absolute profit or lower risk.

A combined scoring function can be used when its weights are explicitly
calibrated:

$$
J(Q)=EV(Q)-\lambda CVaR_\alpha(Q)
+\mu\frac{EV(Q)}{Q}
$$

where $\mu$ controls the importance assigned to capital
efficiency.

Do not let a high ratio override minimum absolute profit, repayment,
liquidity, gas, slippage, or risk constraints.

## 18. Atomic execution and repayment invariants

A flash-loan transaction typically follows:

$$
T=T_{\text{borrow}}+T_{\text{execute}}+T_{\text{repay}}
$$

The transaction commits only if all required operations succeed.

A simplified commit indicator is:

$$
Commit=
\begin{cases}
1 & \text{all required conditions hold}\\
0 & \text{otherwise}
\end{cases}
$$

Repayment invariant:

$$
\boxed{B_{\text{repay}}\ge Q+F(Q)}
$$

If the repayment invariant or another required condition fails, the
transaction reverts and state changes are rolled back. The sender can
still pay gas for the failed transaction.

The executor must verify actual token balances and lender-specific
repayment requirements. A quote or predicted balance is not a repayment
guarantee.

## 19. Master risk-adjusted optimization problem

The consolidated objective is:

$$
\boxed{
\max_{Q,r}
\left[
EV(Q,r)-\lambda CVaR_\alpha(Q,r)
\right]
}
$$

where (r) is the selected route or strategy.

Subject to:

**Minimum expected profitability**

$$
EV(Q,r)\ge P_{\min}
$$

**Atomic repayment**

$$
B_{\text{final}}(Q,r)\ge Q+F(Q)
$$

**Available liquidity**

$$
Q\le Q_{\text{available}}(r)
$$

**Maximum slippage**

$$
s(Q,r)\le s_{\max}
$$

**Maximum gas**

$$
G(Q,r)\le G_{\max}
$$

**Minimum execution probability**

$$
p_s(Q,r)\ge p_{\min}
$$

**Downside-risk limit**

$$
CVaR_\alpha(Q,r)\le L_{\max}
$$

The selected transaction should maximize expected economic value after
downside-risk adjustment while satisfying every hard execution
constraint.

## 20. Strategy-specific sources of economic value

| Strategy | Source of value | Principal mathematical test |
| --- | --- | --- |
| DEX arbitrage | Price discrepancy | Executable route proceeds exceed principal and all costs |
| Liquidation | Liquidation incentive | Realizable collateral value exceeds debt repaid and all costs |
| Refinancing | Reduced future interest | Positive net present value of savings |
| Collateral swapping | Improved collateral efficiency or reduced risk | Benefit exceeds migration and execution costs |
| Triangular arbitrage | Inconsistent exchange-rate cycle | Effective cycle multiplier exceeds one after costs |
| Debt restructuring | Lower costs or improved position economics | Positive net present value and acceptable post-migration risk |

## 21. Production software architecture

Keep the mathematical responsibilities separate so each can be tested,
audited, and independently rejected.

| Component | Responsibility |
| --- | --- |
| Market and lending data | Obtain current pool, oracle, debt, fee, and liquidity state |
| Opportunity discovery | Identify candidate strategies |
| Strategy classifier | Identify arbitrage, liquidation, refinancing, or other value mechanism |
| Economic value model | Calculate gross and net value |
| Pool math / route simulator | Calculate executable swap outputs and price impact |
| Fee calculator | Calculate lender and protocol fees |
| Gas estimator | Estimate transaction-specific gas and network charges |
| Loan optimizer | Select candidate amount and route |
| Probability estimator | Estimate inclusion and execution probability |
| Risk engine | Estimate variance, downside scenarios, and CVaR |
| Revert prevention | Enforce repayment, output, deadline, and other invariants |
| Executor | Execute only validated transactions |
| Profit auditor | Reconcile actual on-chain balances, fees, gas, and realized profit |

### Required decision flow

1.  Read current on-chain and protocol state.
2.  Discover a candidate economic opportunity.
3.  Identify the source of value and strategy-specific constraints.
4.  Calculate executable outputs using actual pool/protocol math.
5.  Calculate all fees, gas, slippage, and other costs.
6.  Evaluate candidate loan sizes and routes.
7.  Estimate execution probability and downside risk.
8.  Reject candidates that fail any hard constraint.
9.  Simulate the exact transaction path.
10. Execute only after all validations pass.
11. Verify repayment and reconcile actual realized profit.

## 22. Final execution gate

The transaction is eligible for execution only when all conditions hold:

$$
\boxed{
EXECUTE=A\land B\land C\land D\land E\land F
}
$$

where:

-   (A): expected net value meets the configured threshold.
-   (B): lender repayment is guaranteed by enforceable transaction
    conditions.
-   (C): sufficient liquidity exists.
-   (D): slippage and minimum-output constraints pass.
-   (E): gas and execution-risk limits pass.
-   (F): exact-path simulation and protocol checks pass.

Otherwise:

$$
\boxed{REJECT}
$$

The off-chain optimizer proposes a transaction; the on-chain executor
must enforce critical safety invariants independently.

## 23. Accounting and model-integrity rules

-   Separate quoted, simulated, expected, and realized profit.
-   Record realized profit only after reconciling actual token balance
    changes and all costs.
-   Use exact token decimals and integer arithmetic for on-chain
    amounts.
-   Avoid floating-point arithmetic for contract-level token
    calculations.
-   Use explicit rounding rules consistent with the lender, token, and
    protocol.
-   Use current block state and account for state changes between quote
    and inclusion.
-   Do not assume a spot price is an executable price.
-   Do not double-count fees, gas, or slippage.
-   Treat future refinancing savings as projected value, not immediate
    realized profit.
-   Calibrate execution probabilities and downside-risk estimates
    against observed outcomes.
-   Enforce minimum output, deadline, repayment, and other critical
    invariants in the transaction itself.
-   Reject an opportunity when required data is stale, incomplete,
    inconsistent, or unavailable.
-   Never use a simulator result as proof that a live transaction will
    succeed.

## 24. Ultimate design principle

The system's objective is not to maximize the flash-loan principal.

It is to maximize:

$$
\boxed{
\text{Risk-adjusted economic value captured per transaction}
}
$$

In operational terms:

**Choose the route and loan size that produce the strongest defensible
expected net value, after costs and downside risk, while satisfying
strict atomic repayment and execution constraints.**
