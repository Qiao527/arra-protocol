# Event bonds: economics and risk

For an investor deciding whether event bonds are worth the risk, and for a sponsor deciding whether they are worth the price.

**Status.** The bond contracts are not deployed to any public network and have not been audited. There are no customers, no issued bonds and no track record. Every portfolio below is made up. Issuing real event bonds would need a special-purpose vehicle, counsel and eligible investors.

**Reproducing the numbers.** Every simulated or calculated figure comes from one command, and "table N" refers to its output:

```
cd offchain && node scripts/risk-report.js
```

Unless a line says otherwise: 200,000 trials, seed 1, a 180-day term, and returns for the whole term, not per year. Sampling error is small next to the uncertainty in the inputs: about ±0.03 points on a 2% probability.

## 1. The short version

- An investor in one bond earns a rate `c` if the event does not happen, and loses the principal but keeps `c` if it does. If the chance of the event is `p`, the expected return is `c − p`. Everything depends on whether `p` is right.
- One bond is all-or-nothing. Thirty unrelated ones are not, but thirty related ones still are.
- In the example portfolio, senior is not paid in full in 0.02% of trials. With the same prices and worse assumptions, that rises to between 0.6% and 15%. The 0.02% describes the model, not the world.
- Full collateral removes the risk that a counterparty can't pay. It does not make a loss less likely.
- At the parameters used here an event bond is **not** the cheapest cover for an event that already has a liquid prediction market. It is for events that have none, or for sizes the market can't fill.

## 2. Who pays, and why

The sponsor is someone who owes money if an event happens: a club that promised a title bonus, a promoter who must refund tickets, a brand that promised customers their money back. The sponsor pays a premium, and investors put up the full payout in advance.

The sponsor pays more than the average loss, knowingly. At a 5% probability the reference rate below is 13%, so protection on $1,000,000 costs $136,500 with the fee, against an expected payout of $50,000. That is rational only when the loss would hurt more than its average suggests, for example when it would force the sponsor to cut spending because outside money is slow or expensive (Froot, Scharfstein & Stein, 1993). A sponsor that can absorb the loss should not buy.

**Precedent.** In 2003 Golden Goal Finance Ltd sold $260 million of bonds covering cancellation of FIFA's 2006 World Cup. Credit Suisse First Boston arranged four tranches. The largest, $210 million, paid 1.50 points over Libor and was rated A3 by Moody's. The trigger was that no final could be held by 31 August 2007 [1, 2]. RMS, which modelled the risk, said the bond cost FIFA less than its cheapest insurance option [3]. The final was played. One successful deal shows that the format can work. It does not show that there is a market, and we found no evidence of a regular one since.

**The larger relative.** Catastrophe bonds, which do the same for hurricanes and earthquakes, had almost $65.6 billion outstanding at 30 June 2026, and $25.6 billion was issued in 2025 [4].

**The nearest substitute.** In 2026 a third-party firm hedged a college coach's bonus with five Kalshi block trades that cost $662,050 and paid up to $3 million if the team won the title [5]. (One outlet gives $662,500. The trades covered successive rounds, so the ratio is not the price of the title alone.) On two other sports bonuses, reported prices were 6% on Kalshi against 12% to 13% over the counter, and 2% against 7% to 8% [6].

| Reported price on Kalshi, taken as the probability | Reported over-the-counter quote | Reference rate, no time cost | Reference rate, 180 days |
| --- | --- | --- | --- |
| 6% | 12% to 13% | 12.25% | 14.50% |
| 2% | 7% to 8% | 5.75% | 7.75% |

(Table 2.) So the reference rate lands near what reinsurers were reported to charge, and well above the prediction market. A sponsor whose event trades there, in the size it needs, should use it. The case for a bond is an event nobody trades, a payout larger than the market can fill, or a payout that must be locked up in advance for a named beneficiary.

## 3. How the auction sets the price

The sponsor names the principal it wants, the least it will accept, and the most it will pay, and escrows that maximum plus the fee. Investors bid an amount and a rate in steps of 0.25 points, with the money attached. At the close, the contract fills bids from the lowest rate up until the issue is full. Everyone filled earns the last rate reached, and bids at that rate share what is left pro rata. US Treasury auctions use the same uniform-price rule. If the bids don't cover the whole issue, it clears at the lowest rate whose bids reach the sponsor's minimum, and higher bids are refunded. If they don't reach the minimum, the auction fails and everyone is refunded.

| Book ($1,000,000 wanted, $500,000 minimum, 20% maximum rate) | Bid | Placed | Clearing rate | Fill at that rate | Premium |
| --- | --- | --- | --- | --- | --- |
| Five bids, 8% to 15% | $1,500,000 | $1,000,000 | 12.00% | $200,000 of $400,000 | $120,000 |
| Only the three lowest | $800,000 | $550,000 | 9.50% | $300,000 of $300,000 | $52,250 |
| Those three plus $1 at 20% | $800,001 | $550,000 | 9.50% | $300,000 of $300,000 | $52,250 |

(Table 4. The third row is there because an earlier version of the contract cleared a short book at the highest rate bid, so that $1 would have moved everyone to 20%. Now it moves nothing.)

**Why this removes the order-book limit.** Arra's promo cover is priced by walking a prediction market's order book, and hedged there, so a large cover pays the price of the worst contract it has to buy and stops when the book runs out. A bond is not hedged anywhere. The bidders' own money is the payout, so its size is limited by how much capital wants the risk at a rate the sponsor will pay. That is a different limit, not the absence of one: with no bidders there is no bond.

**Where the auction is weak.**

- **The last bid needed sets the rate for everyone.** That is what one price for all means. When bids only just cover the issue, a small bid at a high rate can be the one that completes it, and then it prices the whole issue. The sponsor's real protection is its maximum rate, so it should be one the sponsor would be content to pay.
- **A short book buys less cover than was bid.** In the second row $800,000 was offered and $550,000 was placed, because the sponsor said $500,000 would do. A sponsor that wants more should set a higher minimum, and accept that the auction may fail.
- **Large bidders shade.** With one price for all, a bidder that wants a lot has a reason to ask a higher rate, or for less, than it really wants (Ausubel et al., 2014). Few bidders means a poor price.
- **Bids are public and final.** A bidder can't withdraw if news breaks before the close, so the sensible time to bid is the last minute.

## 4. What an investor is paid for

If the event happens the whole principal goes, so the expected loss equals `p`. A rate above that has to pay for two more things: bearing an all-or-nothing outcome, and locking up money that earns nothing meanwhile.

```
rate = p  +  s·σ + ½·a·(principal / W)·σ²  +  y·days/365        σ² = p(1 − p)
```

The result is rounded up to the auction's 0.25-point step. The multiple is (rate − time cost) ÷ expected loss, the figure cat-bond investors compare.

| Probability | Expected loss | Risk load | Time cost | Rate | Multiple | Sponsor pays on $1M, with 5% fee |
| --- | --- | --- | --- | --- | --- | --- |
| 1% | 1.00% | 2.53% | 2.12% | 5.75% | 3.6× | $60,375 |
| 2% | 2.00% | 3.58% | 2.12% | 7.75% | 2.8× | $81,375 |
| 3% | 3.00% | 4.38% | 2.12% | 9.75% | 2.5× | $102,375 |
| 5% | 5.00% | 5.64% | 2.12% | 13.00% | 2.2× | $136,500 |
| 8% | 8.00% | 7.08% | 2.12% | 17.25% | 1.9× | $181,125 |
| 12% | 12.00% | 8.55% | 2.12% | 22.75% | 1.7× | $238,875 |
| 20% | 20.00% | 10.64% | 2.12% | 33.00% | 1.5× | $346,500 |

(Table 1.) The reference rate is a guide, not a quote. The auction sets the real rate, and no auction has tested this formula.

**The parameters are judgement calls.**

| Symbol | Default | Where it comes from |
| --- | --- | --- |
| `s` (`sharpe` in the code), return asked per unit of standard deviation | 0.25 | Chosen so the multiple is about 2.5× at a 2.75% expected loss, close to 2026 cat-bond issuance (2.4× so far this year [7]). Event bonds are new, illiquid and unmodelled, so investors may well ask for more. |
| `a`, relative risk aversion | 4 | Judgement. |
| `W`, capital of the investors who might buy | $50 million | Judgement. It makes a large single bond dearer per dollar than a small one. |
| `y`, yield given up on locked USDC | 4.30% a year | The three-month T-bill yielded 4.34% on 3 December 2026 [8]. Cat-bond collateral earns a money-market return for its investors. Arra's earns nothing today, so the sponsor pays for it. |

How much they matter at a 5% probability (table 3):

| Change | Rate | Multiple |
| --- | --- | --- |
| Defaults | 13.00% | 2.2× |
| Risk load at 2024 cat-bond levels (sharpe 0.45) | 17.25% | 3.0× |
| Risk load a third lower (sharpe 0.17) | 11.25% | 1.8× |
| Principal $10M instead of $1M | 14.50% | 2.5× |
| Principal $25M instead of $1M | 17.50% | 3.1× |
| Collateral earns the T-bill rate (time cost 0) | 10.75% | 2.1× |
| Two-year term | 19.25% | 2.1× |

**What multiples have been.** New cat bonds averaged 3.71× expected loss in 2024, 3.0× in 2025 and 2.4× in 2026 to date [7]. A World Bank study of about 250 bonds put the long-run average at 2.69× (Lane & Mahul, 2008). The multiple falls as the risk becomes more likely, which the formula reproduces. Two old results warn against reading a high multiple as easy money. Reinsurance for the largest catastrophes has been priced far above expected loss for reasons that include scarce capital, not only risk (Froot, 2001). And price depends on how losses are distributed, not just on their average (Lane, 2000).

**The number that matters is not in the table.** A 2.2× multiple means the investor still breaks even, after the time cost, if the true probability is 2.2 times the estimate. Hurricane models rest on long storm records. A title bonus can borrow a betting market. A one-off event may have nothing better than an informed guess, and an investor there should ask for a multiple that covers being wrong.

## 5. One bond is all-or-nothing. When does pooling help?

Every bond here has a 5% probability and a 13% rate, in equal sizes (table 5):

| Bonds | Expected return | Std dev, correlation 0 | Std dev, correlation 0.05 | Std dev, correlation 0.3 | Chance of a loss (0.05) | Worst 1 in 100 (0.05) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 8.0% | 21.9% | 22.0% | 21.8% | 5.1% | -87.0% |
| 5 | 8.0% | 9.7% | 10.0% | 11.5% | 22.0% | -27.0% |
| 10 | 8.0% | 6.9% | 7.3% | 9.5% | 9.5% | -17.0% |
| 30 | 8.0% | 4.0% | 4.6% | 7.8% | 8.8% | -7.0% |
| 100 | 8.0% | 2.2% | 3.2% | 7.1% | 1.8% | -2.0% |

- Pooling never changes the expected return. It narrows the range around it, and it can't rescue a bond bought at too low a rate.
- A small pool loses money *more often* than one bond, and loses less each time. With five bonds, a single trigger costs more than all the premium.
- Correlation puts a floor under the risk. With none, the standard deviation keeps falling as bonds are added. At 0.3 it is 7.8% with thirty bonds and still 7.1% with a hundred.
- Thirty independent bonds do not exist yet. A real first pool might hold three to five, and the second row is the one to look at.

## 6. Senior and junior

`ArraTranches` pools bonds and splits the result. Senior is paid first, up to its principal plus a fixed coupon. Junior takes the first losses and keeps whatever is left.

**The example portfolio.** $10,000,000 in 30 equal bonds, in 10 risk groups of 3, fully invested. Probabilities run from 2% to 12% and average 5.8%. Rates run from 7.75% to 22.50% and average 13.73%, which assumes that every auction clears at the reference rate and every probability is right. Junior is 25% of the pool, and the senior coupon is 3.50% for the 180 days.

**First, with no probabilities at all** (table 7):

| Bonds triggered, of 30 | Pool return | Senior return | Junior return |
| --- | --- | --- | --- |
| 0 | 13.7% | 3.5% | 44.4% |
| 2 | 7.1% | 3.5% | 17.7% |
| 4 | 0.4% | 3.5% | -8.9% |
| 6 | -6.3% | 3.5% | -35.6% |
| 8 | -12.9% | 3.5% | -62.3% |
| 10 | -19.6% | 3.5% | -88.9% |
| 11 | -22.9% | 2.7% | -100.0% |
| 12 | -26.3% | -1.7% | -100.0% |
| 15 | -36.3% | -15.0% | -100.0% |
| 20 | -52.9% | -37.3% | -100.0% |

Senior is paid in full until 36.1% of the pool's principal is lost, about 11 bonds of 30. This table is arithmetic and holds whatever one believes about correlation. The model only answers how likely each row is.

**Then with probabilities** (table 6). Latent correlation is 0.3 inside a risk group and 0.05 across groups. Those are assumptions. There is no data to estimate them from.

| Result over 180 days | Pool | Senior | Junior |
| --- | --- | --- | --- |
| Size | $10,000,000 | $7,500,000 | $2,500,000 |
| Expected return | 7.9% | 3.50% | 21.3% |
| Standard deviation | 5.2% | – | 20.8% |
| Chance of losing money | 5.8% | under 0.01% | 12.9% |
| Chance of not being paid in full | – | 0.02% | – |
| Chance of losing everything | – | – | 0.02% |
| 5th / 50th / 95th percentile | – | – | -22% / 31% / 44% |
| Worst of the 200,000 trials | -32.9% | -10.6% | -100.0% |

Compare the senior coupon with what else the money could do: T-bills would earn about 2.12% over the same 180 days. Senior is paid roughly 1.4 points for the risk in the next section.

**Idle cash costs junior.** The manager can lose auctions, and money that wins nothing earns nothing, while senior's coupon is owed on all of senior's money. With 60% of the pool invested, junior's expected return falls from 21.3% to 8.5%. With 40% it is 2.2% (table 11).

## 7. When senior fails

**What correlation does.** Chance that senior is not paid in full, same portfolio and same prices (table 8):

| Across groups ↓ / inside a group → | 0.0 | 0.3 | 0.6 | 0.9 |
| --- | --- | --- | --- | --- |
| 0.00 | under 0.01% | under 0.01% | under 0.01% | 0.04% |
| 0.05 | – | 0.02% | 0.06% | 0.17% |
| 0.20 | – | 0.59% | 0.73% | 1.04% |
| 0.40 | – | – | 2.50% | 2.80% |
| 0.60 | – | – | 4.24% | 4.44% |

Correlation *across* groups does most of the damage. Correlation inside a group is contained by the size of the group.

**Where the structure breaks** (table 9). Prices stay as in the base case, because investors have already paid them; only the truth changes.

| Case | Pool expected | Senior expected | Senior not paid in full | Senior loses principal | Senior, worst 1 in 100 | Junior expected | Junior wiped out |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Base case | 7.9% | 3.50% | 0.02% | under 0.01% | 3.5% | 21.3% | 0.02% |
| Same average probabilities, but one draw in 33 is a bad regime with six times the risk | 7.9% | 3.34% | 1.43% | 1.10% | – | 21.8% | 1.43% |
| Correlation across groups 0.4 instead of 0.05 | 7.9% | 3.17% | 2.33% | 1.77% | -10.6% | 22.2% | 2.33% |
| Group labels wrong: all 30 share one cause at 0.6 | 7.9% | 2.58% | 4.21% | 3.54% | -32.8% | 23.9% | 4.21% |
| Probabilities twice what the price assumed | 2.1% | 3.47% | 0.62% | 0.27% | 3.5% | -1.9% | 0.62% |
| Probabilities doubled and correlation across groups 0.4 | 2.2% | 2.19% | 7.85% | 6.31% | -32.8% | 2.0% | 7.85% |
| Probabilities tripled and correlation across groups 0.4 | -3.6% | 0.57% | 15.28% | 12.71% | -46.1% | -16.3% | 15.28% |

- **Double the probabilities and raise the correlation, and senior is impaired about one time in 13.** In the worst 1% of cases it loses a third of its principal or more. Its expected return, 2.19%, is then about the T-bill rate: no pay at all for the risk.
- **The pool's average hides it.** In the first four rows the pool's expected return is the same 7.9%. An investor watching averages would see nothing wrong.
- **Junior gains from correlation.** Its expected return rises from 21.3% to 23.9% in the wrong-labels case, because it can't lose more than it put in and senior carries the rest. A portfolio manager who holds junior is paid to be careless about correlation. Token balances are public, but a manager can hold junior through another wallet, so investors should ask.
- **A thicker junior helps, but it is not a cure.** At 35% junior the doubled-and-correlated case impairs senior 4.00% of the time instead of 7.85%. At 10% junior it is 18.10% (table 10).

### Why 2008 matters here

A collateralized debt obligation did the same thing with mortgages: pool, tranche, call the top safe. The top was safe only if the correlation and default estimates were right, and tranching magnified small errors in them, enough for a AAA security to default with reasonable likelihood (Coval, Jurek & Stafford, 2009a). Senior losses also arrived in the worst economic conditions, and investors were paid too little for that (2009b). The usual pricing tool was the Gaussian copula (Li, 2000), whose drawbacks for this job Donnelly & Embrechts (2010) set out. Its particular weakness is that extreme outcomes in different assets look almost independent.

**This document uses the same model.** We chose it because it is simple, fast and well understood, and its failure is the reason for the regime row above: with identical average probabilities, one bad state in 33 raises senior's failure rate about seventyfold. The base-case correlations describe ordinary conditions and would not have shown that. Read the 0.02% as "safe if the model is right", and use the table of triggered bonds for decisions.

What is different: a club's title and a week of rain share no obvious cause, while house prices shared one; each bond is fully funded; positions are public; and pools don't buy pools. What is not different: someone has to estimate the probabilities, and if one method is wrong it is wrong for every bond at once. A shared mistake is a common factor even when the events are independent.

**What the group caps fix.** A portfolio's limits are set at deployment and enforced on every bid: a maximum per series, per event and per risk group. If no group can exceed 10% of the pool, as in the example, three whole groups can fail together and senior is still paid in full. That holds with no model.

**What they don't fix.**

- A cause that crosses groups. A pandemic cancels matches, festivals and conferences, however they are labelled.
- A wrong label. The sponsor writes the group and the curator accepts it. The per-event cap stops a pool from buying one registered event twice under two labels, but the same real-world event worded differently registers as a different event. The curator's review is what catches that, not the code.
- Wrong probabilities.

## 8. Full collateral, compared with AIG

AIG sold protection on mortgage securities without posting initial collateral, setting aside reserves or hedging, according to the Financial Crisis Inquiry Commission [9]. When collateral calls came it could not meet them, and $182.3 billion of federal aid was authorized [10]. Buyers of protection had bought AIG's promise.

An event bond has no promise in it. The full principal sits in the contract before the cover starts, the premium is escrowed before bids open, and no role can move either. If the event happens the beneficiary is owed cash that is already there. The cost is capital: a dollar of cover ties up a dollar, where an insurer with thousands of policies might hold a fraction. That is why the time cost appears in the price, and why this structure will not suit frequent, small or long-dated risks.

Full collateral does not remove:

- **Collateral risk.** In 2008 four cat bonds were hit although no catastrophe had happened, because Lehman stood behind the return on their collateral, some of which was in riskier assets than investors expected [11]. Arra holds plain USDC, which avoids that arrangement and earns nothing. USDC itself fell to about $0.88 for a weekend in March 2023, when part of its reserves was stuck at Silicon Valley Bank [12].
- **Contract and oracle risk.** A bug, or a wrong result that nobody disputes in time, loses money whatever the collateral.

## 9. Sponsors who can cause the event, or who know more

| Problem | Example | What the design does | What is left |
| --- | --- | --- | --- |
| **The sponsor can cause the event** | A promoter with poor ticket sales finds a reason to cancel | The curator opens each auction and should refuse any trigger the sponsor controls. The trigger text and source are hashed and can't be edited | The contract can't measure influence. This rests on the curator's judgement |
| **The sponsor gains if it happens** | $5M of cover on a $1M bonus | The curator should check that the principal is no more than the real loss, and preferably less, so the sponsor keeps some of it | The contract pays the principal whatever the loss was, and enforces no retention |
| **The sponsor knows more** | A brand knows how many customers will claim | Triggers should be public facts from a public source. The sponsor's maximum rate is visible, and a high one is information | Investors should assume that sponsors come when cover looks cheap to them (Rothschild & Stiglitz, 1976) and bid accordingly |
| **An investor or insider can influence the event** | A player's agent holds notes that pay if the title is lost | A series can be restricted to approved wallets | Nothing onchain identifies who is behind an open series |
| **The outcome is reported wrongly** | Settlers collude or err | Quorum vote, a dispute window on every result, a guardian veto and, for Gemini markets, a proof that overrules the settlers | The owner can veto until the deadline and so force a void, which returns everyone's money and costs investors their premium |

Trigger wording deserves as much care as price. The World Bank's pandemic bonds were criticized because their conditions delayed any payment until 12 weeks after the outbreak began [13]. A trigger that is exact and quick but doesn't match the sponsor's loss is poor cover.

Good candidates: the result is decided by many people the sponsor doesn't control, is reported by an independent source, and is close to the sponsor's real loss. A title bonus fits. A refund promise tied to a brand's own sales does not. Curation is the weakest link in this design. It is one party's discretion, and that party earns more when more bonds are sold.

## 10. Fees, and the volume a business needs

The protocol fee is a share of the premium, 5% in the deployment script and capped at 10% by the contract. The sponsor pays it on top of the rate, so it does not reduce the investor's return. It is refunded if the event is voided. At an average rate of 13% (table 12):

| Fee, share of premium | Income per $100M placed | Volume for $2M a year of costs | Volume for $5M a year | Volume for $15M a year |
| --- | --- | --- | --- | --- |
| 5% | $650,000 | $308M | $769M | $2,308M |
| 10% | $1,300,000 | $154M | $385M | $1,154M |

The costs are round illustrative numbers. A licensed business with counsel, risk staff and audits is not cheap, so $300 million to $800 million of bonds a year is roughly where fee income starts to carry one. That is 1% to 3% of the cat bonds issued in 2025, from a market that does not exist yet. The number of deals is the harder part: at $5 million each, $769 million is about 150 a year, each needing its own trigger, probability and curation.

## 11. Limits

- **Probabilities are inputs.** Nothing here estimates them, and every return above assumes they are right unless the row says otherwise.
- **Correlations are assumed.** So are the reference-rate parameters. There is no history of event bonds to fit.
- **The simulation leaves things out:** voided events (principal back, no premium, so many voids could leave senior's coupon short), events that exclude one another, probabilities that move during the term, and anything that goes wrong in the contracts, the oracle or USDC.
- **No exit.** Notes are transferable tokens with no venue to sell them on. Assume the money is locked until the event resolves.
- **Idle collateral earns nothing.** That costs the sponsor about 2 points of rate on a 180-day bond.
- **A barely filled auction is priced by its last bid** (section 3).
- **Curator, manager and owner have real discretion** over listing, over what a pool buys and at what rate, and over vetoes. They can't take the collateral. They can make poor or conflicted choices with it.
- **Legal form is unresolved.** The notes are likely to be securities.

## 12. Sources

Checked on 25 December 2026 through search results. The pages themselves could not be opened from the build environment, so read the original before quoting any of them.

1. Euromoney, "CSFB scores first with World Cup bond" (size, tranches, pricing, rating). https://www.euromoney.com/article/27bjsstsqxhkmh1b07xb2/csfb-scores-first-with-world-cup-bond/
2. Artemis deal directory, Golden Goal Finance Ltd. (trigger; one search result shows its size as $262 million). https://www.artemis.bm/deal-directory/golden-goal-finance-ltd/
3. Canadian Underwriter, "Terrorism risk cat bond prevails". https://www.canadianunderwriter.ca/insurance/terrorism-risk-cat-bond-prevails-1000054507/
4. Artemis, H1 2026 market records. https://www.artemis.bm/news/catastrophe-bond-market-records-that-were-broken-in-h1-2026/ Swiss Re puts the 30 June figure at $64.8 billion.
5. Insurance Business, on the Kalshi hedge of the coaching bonus. https://www.insurancebusinessmag.com/us/news/breaking-news/prediction-markets-are-becoming-a-cheaper-reinsurance-alternative-for-sports-bonus-risk-588946.aspx See also InGame, https://www.ingame.com/?p=53319
6. The Block and Bonus.com, on hedge prices against over-the-counter quotes. https://www.theblock.co/amp/post/389841/kalshi-inks-sports-hedging-deal-with-game-point-on-the-heels-of-over-1-billion-in-super-bowl-trading and https://www.bonus.com/news/kalshi-backed-hedge-covers-potential-3m-lsu-coaching-bonus-at-lower-reinsurance-cost/ Press reports; the parties have not published the quotes that we know of.
7. Artemis, reporting AM Best on loss multiples. https://www.artemis.bm/news/as-cat-bond-loss-multiples-tighten-am-best-urges-investors-towards-greater-selectivity/
8. Fedratecalc.com, a third-party site reporting Treasury data. https://fedratecalc.com/3-month-treasury-bill-rate/
9. Insurance Journal, "What the Financial Crisis Commission Concluded About AIG's Failure". https://www.insurancejournal.com/news/national/2011/01/27/182186.htm
10. US Government Accountability Office, GAO-11-616. https://www.gao.gov/products/gao-11-616 Amount authorized; disbursements peaked at $141.8 billion (Congressional Research Service, R42953, https://sgp.fas.org/crs/misc/R42953.pdf).
11. Artemis, "Lehman Brothers related cat bonds downgraded by S&P", https://www.artemis.bm/news/lehman-brothers-related-cat-bonds-downgraded-by-sp and Insurance Times, "Cat bonds must be reformed", https://www.insurancetimes.co.uk/cat-bonds-must-be-reformed/1374925.article
12. Federal Reserve, FEDS Notes, 17 December 2025. https://www.federalreserve.gov/econres/notes/feds-notes/in-the-shadow-of-bank-run-lessons-from-the-silicon-valley-bank-failure-and-its-impact-on-stablecoins-20251217.html
13. Center for Global Development, on the pandemic facility's insurance window. https://www.cgdev.org/blog/good-idea-executed-badly-why-world-bank-should-not-renew-pandemic-emergency-facility-insurance

Academic references. Publication details confirmed the same way; the summaries above follow the abstracts:

- Ausubel, L. M., Cramton, P., Pycia, M., Rostek, M., & Weretka, M. (2014). Demand reduction and inefficiency in multi-unit auctions. *Review of Economic Studies*, 81(4), 1366–1400. https://doi.org/10.1093/restud/rdu023
- Coval, J., Jurek, J., & Stafford, E. (2009a). The economics of structured finance. *Journal of Economic Perspectives*, 23(1), 3–26.
- Coval, J., Jurek, J., & Stafford, E. (2009b). Economic catastrophe bonds. *American Economic Review*, 99(3), 628–666.
- Donnelly, C., & Embrechts, P. (2010). The devil is in the tails: actuarial mathematics and the subprime mortgage crisis. *ASTIN Bulletin*, 40(1), 1–33.
- Froot, K. A. (2001). The market for catastrophe risk: a clinical examination. *Journal of Financial Economics*, 60, 529–571. https://doi.org/10.1016/S0304-405X(01)00052-6
- Lane, M. N. (2000). Pricing risk transfer transactions. *ASTIN Bulletin*, 30(2), 259–293. https://www.casact.org/library/astin/vol30no2/259.pdf
- Lane, M., & Mahul, O. (2008). Catastrophe risk pricing: an empirical analysis. World Bank Policy Research Working Paper 4765. https://openknowledge.worldbank.org/handle/10986/6900 (The 2.69 figure comes from a library catalogue record.)
- Li, D. X. (2000). On default correlation: a copula function approach. *Journal of Fixed Income*, 9(4), 43–54.
- Froot, Scharfstein & Stein (1993) and Rothschild & Stiglitz (1976): see [ECONOMICS.md](ECONOMICS.md).

Could not confirm, so not relied on:

- An average expected loss for 2026 cat-bond issuance of 2.67% (weighted) or 2.85% (unweighted). It appeared in one search and not in the next. The default risk load uses 2.75%.
- The coefficients of Lane's (2000) fitted price formula. Our load is in its spirit, not taken from it.
- Whether any event bond like Golden Goal's has been issued regularly since 2003.
