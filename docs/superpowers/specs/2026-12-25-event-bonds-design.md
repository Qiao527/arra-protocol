# Arra event bonds: design

Status: approach approved by the owner on 2026-12-25 ("option A"). They asked for full-speed parallel build, so this document doubles as the contract between the people and agents building it.

## Intent

Arra today covers a bar's game-day promo. The use is too narrow to attract large crypto-finance capital. Event bonds widen it: anyone who would owe money if an event happens (a club's title bonus, a festival's cancellation, a brand's refund promise) sells that risk to onchain investors as a fully collateralized bond. It is the catastrophe-bond model applied to events that are not natural disasters. The precedent is FIFA's $260M Golden Goal bond (2003), which covered cancellation of the 2006 World Cup.

Goal: an investor can click through a complete, honest, working product. Non-goals: real money, a mainnet launch, legal structuring, secondary trading UI. Anti-goal: anything that presents simulated activity as real.

## Approaches considered

- **A. Event-linked bonds (chosen).** Price comes from an investor auction, so capacity isn't limited by a prediction market's book depth. Reuses Arra's collateral, proof and public-verification ideas. Trade-off: likely a security, so it needs an SPV and eligible investors only.
- B. Onchain credit default protection. Larger market, but no public price, and defaults cluster.
- C. Onchain guarantees / letters of credit. Closest to today's Arra, smaller, already contested.

## Contracts (source of truth: `src/`)

| Contract | Job |
| --- | --- |
| `ArraEventOracle` | Content-addressed trigger terms. Settler majority vote, then a dispute window on every proposal, guardian veto, zkTLS proof can overrule settlers, timelocked config, `voidStale` so money is never stuck. |
| `ArraBonds` | Series lifecycle, uniform-price auction in 0.25% ticks, ERC-1155 notes, settlement, redemption. |
| `ArraTranches` | Portfolio of bonds split into senior and junior, limits fixed at deployment, waterfall at close. |

Money rules, per 1 USDC of notes with clearing rate `c`: not occurred → `1 + c`; occurred → `c` (principal goes to the beneficiary); void → `1` (premium and fee go back to the sponsor). USDC has 6 decimals; rates are bps of principal for the whole term, not annualized.

Lifecycle: `Pending → Auction → Active → Settled`, or `Failed` / `Cancelled`.

## Honesty rules (all surfaces)

1. The bond contracts are not deployed to any public network yet. Never say or imply they are.
2. Demo data is labelled as a demo wherever it appears. Sponsors are fictional (no real clubs, leagues, brands or people as customers, partners or investors).
3. No promised or "guaranteed" returns. Simulated returns state their assumptions next to the number.
4. No claim of audit, licence, rating, partnership or insurance. The product "would need" an SPV, counsel and eligible investors.
5. Market figures need a source link.

## Frontend

Existing visual system stays: `frontend/src/index.css` tokens, pale grey ground, black ink, paper documents, Inter / Source Serif / Geist Mono for hashes only. New CSS lives in `frontend/src/bonds/*.css` using those tokens. English UI. Works at 375px and 1440px, keyboard reachable, respects reduced motion.

Routes (hash router in `App.jsx`): `#/` home · `#/bonds` market · `#/b/<id>` one bond · `#/issue` propose a bond · `#/portfolio` tranches and risk lab · merchant product at `#/promise`, `#/verify`, `#/p/<id>`, `#/desk` (unchanged behaviour).

### Shared data layer: `frontend/src/bonds/desk.js`

`useDesk()` returns one shape for both sources:

```js
{
  mode: "demo" | "live",      // live when a bonds address is configured, else demo
  now,                        // unix seconds; the demo clock can be advanced
  me,                         // address acting in the app, or null
  usdc,                       // my balance, USDC float
  series: SeriesView[],
  stats: { protectionPlaced, openAuctions, activeSeries, paidOut, repaid },
  actions: { placeBid, closeAuction, settleBid, settleSeries, redeem, claim, createSeries, /* demo only: */ advance, resolve, reset },
}
```

```js
SeriesView = {
  id, name, sponsor, beneficiary, trigger, source, sector /* "Sports"|"Live events"|"Policy"|"Tech"|"Weather" */,
  riskGroup /* readable label */, principal, minPrincipal, placed, totalBid,
  maxRateBps, clearingRateBps /* 0 until cleared */, previewRateBps, feeBps,
  createdAt, auctionEnd, observeAfter, resolveBy, restricted,
  status /* "Pending"|"Auction"|"Active"|"Settled"|"Failed"|"Cancelled" */,
  outcome /* null|"Occurred"|"NotOccurred"|"Void" */,
  curve: [{ rateBps, amount }],   // only ticks with demand, ascending
  bids: [{ id, bidder, amount, rateBps, settled, notes, refund, mine }],
  myNotes, referenceP /* reference probability or null */, referenceSource,
}
```

All money is USDC as a JS number of dollars; the live adapter converts from 6-decimal units.

### Risk engine: `offchain/src/bonds/risk.js`

Pure ESM, no Node imports, so the browser imports the same file (`../../../offchain/src/bonds/risk.js`).

```js
simulatePortfolio({
  positions: [{ id, principal, rateBps, p, group }],  // p = probability the trigger happens
  juniorPct, seniorCouponBps,
  rhoGroup = 0.3, rhoGlobal = 0.05,                    // latent (Gaussian copula) correlations
  trials = 20000, seed = 1,
}) => {
  invested, expected, stdev, probLoss,                 // returns as fractions of `invested` over the term
  senior: { size, expected, probImpaired, expectedLoss, p1, worst },
  junior: { size, expected, stdev, probLoss, probWipeout, p5, p50, p95 },
  histogram: [{ from, to, share }],                    // pool return distribution
  trials, seed,
}
referenceRate({ p, principal, termDays, ... }) => { rateBps, expectedLossBps, riskLoadBps, multiple }
clearAuction({ principal, minPrincipal, maxRateBps, bids }) => { succeeds, placed, clearingRateBps, marginalFill, marginalDemand }  // must match ArraBonds exactly
```

## Offchain

`offchain/src/bonds/`: `chain.js` (clients, reads), `keeper.js` (close auctions, settle bids, vote with evidence, finalize or overturn, settle series, push claims), `api.js` (read-only JSON), `risk.js`. `script/e2e-bonds.sh` runs the whole lifecycle on anvil with no keys. ABIs in `offchain/abi/`.

## Known limits to state openly

Curator discretion over which series list; owner can veto until `resolveBy` and so force a void; ERC-1155 notes have no secondary venue; idle collateral earns nothing yet; no audit.
