// The bond risk engine against results that can be worked out without it: closed forms, a bivariate-normal
// integral, and a brute-force auction that shares no code with clearAuction.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allocateBid,
  clearAuction,
  normalCdf,
  normalQuantile,
  referenceRate,
  REFERENCE_DEFAULTS,
  simulatePortfolio,
} from "../src/bonds/risk.js";

const near = (actual, expected, tolerance, what) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: got ${actual}, expected ${expected} ± ${tolerance}`);

/** Allow 4.5 standard errors: wrong code fails, sampling noise does not (and the seed is fixed anyway). */
const seOfShare = (p, n) => 4.5 * Math.sqrt((p * (1 - p)) / n);

const N = 200_000;
const pool = (over) => ({ juniorPct: 25, seniorCouponBps: 400, trials: N, seed: 7, ...over });
const bonds = (n, over = {}) => Array.from({ length: n }, (_, i) => ({ id: i, principal: 100_000, rateBps: 1_000, p: 0.05, group: `g${i}`, ...over }));

// ------------------------------------------------------------------------------------- simulation

test("one bond: returns +rate or -(1 - rate), with the trigger's own probability", () => {
  const p = 0.08;
  const c = 0.15;
  const r = simulatePortfolio(pool({ positions: [{ id: "a", principal: 1_000_000, rateBps: 1_500, p, group: "g" }] }));
  assert.equal(r.invested, 1_000_000);
  near(r.probLoss, p, seOfShare(p, N), "probability of loss");
  near(r.expected, c - r.probLoss, 1e-9, "mean given the simulated frequency"); // exact: two outcomes only
  near(r.stdev, Math.sqrt(r.probLoss * (1 - r.probLoss)), 1e-9, "standard deviation");
  const used = r.histogram.filter((b) => b.share > 0);
  assert.equal(used.length, 2, "a single bond is all-or-nothing");
  near(used[0].from, -(1 - c), 0.051, "loss outcome");
  assert.ok(used[1].from <= c + 1e-9 && c < used[1].to + 1e-9, "gain outcome");
});

test("independent bonds: mean and variance match the closed form", () => {
  const positions = Array.from({ length: 30 }, (_, i) => ({
    id: i,
    principal: 50_000 * (1 + (i % 4)),
    rateBps: 500 + 25 * i,
    p: 0.02 + 0.005 * i,
    group: `g${i % 6}`,
  }));
  const invested = positions.reduce((s, x) => s + x.principal, 0);
  const mean = positions.reduce((s, x) => s + (x.principal / invested) * (x.rateBps / 1e4 - x.p), 0);
  const variance = positions.reduce((s, x) => s + (x.principal / invested) ** 2 * x.p * (1 - x.p), 0);
  const r = simulatePortfolio(pool({ positions, rhoGroup: 0, rhoGlobal: 0 }));
  near(r.expected, mean, 4.5 * Math.sqrt(variance / N), "mean");
  near(r.stdev / Math.sqrt(variance), 1, 0.015, "standard deviation ratio");
});

test("correlation 1 makes identical bonds behave like one bond", () => {
  for (const rho of [{ rhoGroup: 1, rhoGlobal: 1 }, { rhoGroup: 1, rhoGlobal: 0 }]) {
    const r = simulatePortfolio(pool({ positions: bonds(20, { group: "same" }), ...rho }));
    assert.equal(r.histogram.filter((b) => b.share > 0).length, 2, "all or nothing");
    near(r.probLoss, 0.05, seOfShare(0.05, N), "probability of loss");
    near(r.stdev, Math.sqrt(r.probLoss * (1 - r.probLoss)), 1e-9, "standard deviation of one bond");
  }
});

test("a group correlation of 1 does not leak into other groups", () => {
  // Two groups that each move as one, independent of each other: both fail with probability p².
  const p = 0.2;
  const positions = [...bonds(5, { p, group: "a" }), ...bonds(5, { p, group: "b" })];
  const r = simulatePortfolio(pool({ positions, rhoGroup: 1, rhoGlobal: 0 }));
  const outcomes = r.histogram.filter((b) => b.share > 0);
  assert.equal(outcomes.length, 3);
  [p * p, 2 * p * (1 - p), (1 - p) ** 2].forEach((q, i) => near(outcomes[i].share, q, seOfShare(q, N), `outcome ${i}`));
});

/**
 * P(X < h, Y < k) for standard normals with correlation rho, from Plackett's identity: the derivative
 * with respect to rho is the bivariate density at (h, k). Simpson's rule, so it shares nothing with the
 * simulator except normalCdf and normalQuantile, which are pinned to published values below.
 */
function bivariateNormalCdf(h, k, rho, steps = 2_000) {
  const density = (r) => Math.exp(-(h * h - 2 * h * k * r + k * k) / (2 * (1 - r * r))) / (2 * Math.PI * Math.sqrt(1 - r * r));
  const w = rho / steps;
  let s = density(0) + density(rho);
  for (let i = 1; i < steps; i++) s += density(i * w) * (i % 2 ? 4 : 2);
  return normalCdf(h) * normalCdf(k) + (s * w) / 3;
}

test("the bivariate-normal reference itself is right", () => {
  for (const rho of [-0.5, 0.1, 0.3, 0.8]) near(bivariateNormalCdf(0, 0, rho), 0.25 + Math.asin(rho) / (2 * Math.PI), 1e-10, `orthant ${rho}`);
});

test("joint default probability matches the bivariate normal, within and across groups", () => {
  const p1 = 0.05;
  const p2 = 0.12;
  const joint = (group2, rho) => {
    const positions = [
      { id: 1, principal: 100, rateBps: 0, p: p1, group: "a" },
      { id: 2, principal: 100, rateBps: 0, p: p2, group: group2 },
    ];
    const r = simulatePortfolio(pool({ positions, ...rho, trials: 400_000 }));
    return r.histogram[0].from < -0.99 ? r.histogram[0].share : 0; // both lost: return is -100%
  };
  const reference = (rho) => bivariateNormalCdf(normalQuantile(p1), normalQuantile(p2), rho);
  for (const [group2, rho, latent] of [
    ["a", { rhoGroup: 0.3, rhoGlobal: 0.05 }, 0.3], // same group: rhoGroup is the whole correlation
    ["b", { rhoGroup: 0.3, rhoGlobal: 0.05 }, 0.05], // different groups: only rhoGlobal
    ["a", { rhoGroup: 0.7, rhoGlobal: 0.2 }, 0.7],
    ["b", { rhoGroup: 0.7, rhoGlobal: 0.2 }, 0.2],
    ["a", { rhoGroup: 0.1, rhoGlobal: 0.4 }, 0.4], // a global factor reaches everyone, group or not
  ]) {
    const want = reference(latent);
    near(joint(group2, rho), want, seOfShare(want, 400_000), `rho ${latent}, group ${group2}`);
  }
});

test("normal CDF and quantile match published values", () => {
  near(normalCdf(1.959963984540054), 0.975, 1e-14, "Φ(1.96)");
  near(normalCdf(-3), 0.0013498980316300946, 1e-15, "Φ(-3)");
  near(normalQuantile(0.05), -1.6448536269514722, 1e-10, "5% quantile");
  assert.equal(normalQuantile(0), -Infinity);
  assert.equal(normalQuantile(1), Infinity);
});

test("waterfall: senior and junior always add up to the pool", () => {
  const positions = bonds(30).map((x, i) => ({ ...x, group: `g${i % 5}`, p: 0.02 + 0.01 * (i % 12) }));
  for (const juniorPct of [0, 1, 10, 25, 60, 100]) {
    for (const seniorCouponBps of [0, 400, 5_000]) {
      const r = simulatePortfolio(pool({ positions, juniorPct, seniorCouponBps, trials: 20_000, rhoGlobal: 0.3 }));
      const { senior, junior } = r;
      near(senior.size + junior.size, r.invested, 1e-6, "sizes");
      near(senior.size * senior.expected + junior.size * junior.expected, r.invested * r.expected, r.invested * 1e-12, "money");
      if (juniorPct > 0 && juniorPct < 100) {
        near(senior.expected, seniorCouponBps / 1e4 - senior.expectedLoss, 1e-12, "senior earns its coupon less its shortfall");
        assert.ok(senior.probPrincipalLoss <= senior.probImpaired);
        assert.ok(junior.probWipeout >= senior.probImpaired, "junior is gone before senior loses anything");
        assert.ok(senior.worst <= senior.p1 && senior.p1 <= seniorCouponBps / 1e4 + 1e-12);
      }
    }
  }
});

test("waterfall: the split of one known loss is the contract's", () => {
  // Ten equal bonds in one group with correlation 1 and p = 1: everything triggers, the pool keeps the premium.
  const r = simulatePortfolio(pool({ positions: bonds(10, { p: 1, rateBps: 2_000 }), trials: 10 }));
  near(r.expected, -0.8, 1e-12, "pool");
  near(r.senior.worst, 200_000 / 750_000 - 1, 1e-12, "senior takes all that is left"); // 20% of $1M over $750k
  assert.equal(r.junior.expected, -1);
  assert.equal(r.junior.probWipeout, 1);
  assert.equal(r.senior.probImpaired, 1);

  // p = 0: nothing triggers. Senior is capped at its coupon, junior gets the rest.
  const good = simulatePortfolio(pool({ positions: bonds(10, { p: 0, rateBps: 2_000 }), trials: 10 }));
  near(good.senior.expected, 0.04, 1e-12, "senior coupon");
  near(good.junior.expected, (1_200_000 - 780_000) / 250_000 - 1, 1e-12, "junior residual");
  assert.equal(good.senior.probImpaired, 0);
  assert.equal(good.junior.probLoss, 0);
});

test("same seed, same result; another seed, another sample of the same thing", () => {
  const input = { positions: bonds(30), juniorPct: 20, seniorCouponBps: 300 };
  const a = simulatePortfolio(input);
  assert.deepEqual(simulatePortfolio(input), a);
  assert.equal(a.trials, 20_000);
  assert.equal(a.seed, 1);
  const b = simulatePortfolio({ ...input, seed: 2 });
  assert.notEqual(b.expected, a.expected);
  near(b.expected, a.expected, 0.002, "seeds agree");
});

test("histogram: shares add to 1, bins touch, and none mixes gains with losses", () => {
  const { histogram } = simulatePortfolio(pool({ positions: bonds(30), trials: 20_000, rhoGlobal: 0.3 }));
  near(histogram.reduce((s, b) => s + b.share, 0), 1, 1e-12, "total share");
  assert.ok(histogram.length <= 24);
  histogram.forEach((b, i) => {
    assert.ok(!(b.from < -1e-12 && b.to > 1e-12), "zero is an edge");
    if (i) near(b.from, histogram[i - 1].to, 1e-12, "bins touch");
  });
});

test("raising p or lowering the rate never helps: same seed, same draws", () => {
  const at = (p, rateBps) => simulatePortfolio({ positions: bonds(30, { p, rateBps }), juniorPct: 20, seniorCouponBps: 300, trials: 5_000 });
  let last = Infinity;
  for (const p of [0, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1]) {
    const { expected } = at(p, 1_000);
    assert.ok(expected <= last, `p = ${p}`);
    last = expected;
  }
  near(at(0.05, 1_500).expected - at(0.05, 1_000).expected, 0.05, 1e-12, "500 bps more on every bond is 5% more, draw for draw");
});

test("nonsense inputs are refused, not simulated", () => {
  const ok = { positions: bonds(2), juniorPct: 20, seniorCouponBps: 300 };
  for (const bad of [{ positions: [] }, { positions: bonds(2, { p: 1.2 }) }, { positions: bonds(2, { principal: 0 }) }, { juniorPct: 0.2 }, { juniorPct: 120 }, { rhoGlobal: 1.1 }, { trials: 0 }]) {
    assert.throws(() => simulatePortfolio({ ...ok, ...bad }), RangeError);
  }
});

test("20,000 trials over 30 bonds is fast enough for a slider", () => {
  const input = { positions: bonds(30), juniorPct: 20, seniorCouponBps: 300 };
  simulatePortfolio(input);
  const times = [1, 2, 3, 4, 5].map((seed) => {
    const t = performance.now();
    simulatePortfolio({ ...input, seed });
    return performance.now() - t;
  });
  assert.ok(Math.min(...times) < 200, `best of five was ${Math.min(...times).toFixed(0)} ms`);
});

// ---------------------------------------------------------------------------------------- auction

const usd = (micro) => Number(micro) / 1e6;

test("auction: the textbook case, by hand", () => {
  // Want $1,000. $600 at 5% and $400 of the $600 at 7%; the 9% bid gets nothing.
  const bids = [
    { amount: 300, rateBps: 700 },
    { amount: 600, rateBps: 500 },
    { amount: 100, rateBps: 900 },
    { amount: 300, rateBps: 700 },
  ];
  const c = clearAuction({ principal: 1_000, minPrincipal: 500, maxRateBps: 2_000, bids });
  assert.deepEqual(c, { succeeds: true, placed: 1_000, clearingRateBps: 700, marginalFill: 400, marginalDemand: 600, totalBid: 1_300, rejected: 0 });
  assert.deepEqual(bids.map((b) => allocateBid(b, c).notes), [200, 600, 0, 200]);
});

test("auction: undersubscribed clears at the lowest rate that reaches the minimum; under it, it fails", () => {
  const bids = [{ amount: 400, rateBps: 500 }, { amount: 200, rateBps: 800 }];
  const c = clearAuction({ principal: 1_000, minPrincipal: 600, maxRateBps: 2_000, bids });
  assert.equal(c.succeeds, true);
  assert.equal(c.placed, 600);
  assert.equal(c.clearingRateBps, 800); // not maxRateBps
  assert.deepEqual([c.marginalFill, c.marginalDemand], [200, 200]);

  const failed = clearAuction({ principal: 1_000, minPrincipal: 600.000001, maxRateBps: 2_000, bids });
  assert.equal(failed.succeeds, false);
  assert.equal(failed.placed, 600); // like previewClearing
  assert.deepEqual(allocateBid(bids[0], failed), { notes: 0, refund: 400 });

  const empty = clearAuction({ principal: 1_000, minPrincipal: 1, maxRateBps: 2_000, bids: [] });
  assert.deepEqual([empty.succeeds, empty.placed, empty.clearingRateBps], [false, 0, 0]);
});

test("auction: a tick that fills the issue exactly stops the walk there", () => {
  const c = clearAuction({ principal: 1_000, minPrincipal: 1_000, maxRateBps: 2_000, bids: [{ amount: 1_000, rateBps: 25 }, { amount: 5_000, rateBps: 50 }] });
  assert.deepEqual([c.clearingRateBps, c.marginalFill, c.marginalDemand], [25, 1_000, 1_000]);
});

test("auction: bids the contract would refuse are left out and counted", () => {
  const good = { amount: 1_000, rateBps: 500 };
  const refused = [{ amount: 0.999999, rateBps: 25 }, { amount: 100, rateBps: 510 }, { amount: 100, rateBps: 0 }, { amount: 100, rateBps: 2_025 }, { amount: NaN, rateBps: 100 }];
  const c = clearAuction({ principal: 1_000, minPrincipal: 1, maxRateBps: 2_000, bids: [...refused, good] });
  assert.equal(c.rejected, refused.length);
  assert.equal(c.clearingRateBps, 500);
  assert.equal(c.totalBid, 1_000);
  for (const bad of [{ maxRateBps: 5_025 }, { maxRateBps: 110 }, { minPrincipal: 0 }, { minPrincipal: 1_001 }, { principal: 0.5, minPrincipal: 0.5 }]) {
    assert.throws(() => clearAuction({ principal: 1_000, minPrincipal: 1, maxRateBps: 2_000, bids: [], ...bad }), RangeError);
  }
});

test("auction: a $1 bid at the maximum rate can't move an undersubscribed auction", () => {
  // The first version of the contract cleared these at the highest rate bid: $1 took everyone from 11% to 20%.
  const book = [{ amount: 250_000, rateBps: 800 }, { amount: 300_000, rateBps: 950 }, { amount: 250_000, rateBps: 1_100 }];
  const at = (bids) => clearAuction({ principal: 1_000_000, minPrincipal: 500_000, maxRateBps: 2_000, bids });
  const before = at(book);
  assert.deepEqual([before.placed, before.clearingRateBps, before.marginalFill, before.marginalDemand], [550_000, 950, 300_000, 300_000]);
  const dollar = { amount: 1, rateBps: 2_000 };
  const after = at([...book, dollar]);
  assert.deepEqual({ ...after, totalBid: 0 }, { ...before, totalBid: 0 });
  assert.deepEqual(allocateBid(dollar, after), { notes: 0, refund: 1 });
  assert.deepEqual(allocateBid(book[2], after), { notes: 0, refund: 250_000 }); // above the clearing rate too
});

test("auction: the rule switches exactly when bids reach the principal", () => {
  const at = (last) => clearAuction({ principal: 1_000, minPrincipal: 500, maxRateBps: 2_000, bids: [{ amount: 600, rateBps: 500 }, { amount: last, rateBps: 900 }] });
  const full = at(400);
  assert.deepEqual([full.placed, full.clearingRateBps], [1_000, 900]);
  const short = at(399.999999);
  assert.deepEqual([short.placed, short.clearingRateBps, short.marginalFill], [600, 500, 600]);
});

/**
 * The definition, not the algorithm: the rate is the lowest one at which cumulative demand covers the
 * target, where the target is the whole issue if the bids cover it and the minimum if they don't.
 */
function bruteForce({ principal, minPrincipal, bids }) {
  const demandUpTo = (r) => bids.reduce((s, b) => (b.rateBps <= r ? s + b.micro : s), 0n);
  const rates = bids.map((b) => b.rateBps).sort((a, b) => a - b);
  const target = demandUpTo(Infinity) >= principal ? principal : minPrincipal;
  const rate = rates.find((r) => demandUpTo(r) >= target) ?? rates.at(-1) ?? 0;
  const below = demandUpTo(rate - 1);
  const at = demandUpTo(rate) - below;
  const placed = below + at < principal ? below + at : principal;
  return { succeeds: placed >= minPrincipal, placed, rate, fill: placed - below, demand: at };
}

test("auction: matches a brute-force reference on 5,000 random books, to the micro-USDC", () => {
  let x = 12345;
  const rand = (n) => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 8) % n;
  const seen = { full: 0, partial: 0, failed: 0, prorata: 0 };
  for (let k = 0; k < 5_000; k++) {
    const principal = BigInt(1_000_000 + rand(9_000_000) * (1 + rand(50)));
    const minPrincipal = 1n + (principal * BigInt(rand(100))) / 100n;
    const maxTicks = 1 + rand(200);
    const bids = Array.from({ length: rand(12) }, () => {
      const micro = BigInt(1_000_000 + rand(9_000_000) * (1 + rand(20)));
      return { micro, amount: usd(micro), rateBps: 25 * (1 + rand(Math.min(maxTicks, 1 + rand(200)))) };
    });
    const want = bruteForce({ principal, minPrincipal, bids });
    const got = clearAuction({ principal: usd(principal), minPrincipal: usd(minPrincipal), maxRateBps: maxTicks * 25, bids });
    assert.deepEqual(
      [got.succeeds, got.placed, got.clearingRateBps, got.marginalFill, got.marginalDemand],
      [want.succeeds, usd(want.placed), want.rate, usd(want.fill), usd(want.demand)],
      `book ${k}`,
    );
    seen[!want.succeeds ? "failed" : want.placed === principal ? "full" : "partial"]++;
    if (!want.succeeds) continue;

    // Rounding favours the contract: notes never exceed what was placed, money kept always covers notes.
    let notes = 0n;
    let kept = 0n;
    for (const b of bids) {
      const a = allocateBid(b, got);
      const n = BigInt(Math.round(a.notes * 1e6));
      const r = BigInt(Math.round(a.refund * 1e6));
      if (r > 0n && n > 0n) seen.prorata++;
      assert.ok(n + r === b.micro || n + r === b.micro - 1n, "a bid gets back everything but at most one micro-USDC");
      notes += n;
      kept += b.micro - r;
    }
    assert.ok(notes <= want.placed && kept >= want.placed, "solvent");
    assert.ok(want.placed - notes < BigInt(bids.length) && kept - want.placed < BigInt(bids.length), "dust only");
  }
  for (const [name, count] of Object.entries(seen)) assert.ok(count > 100, `${name} books were exercised (${count})`);
});

// --------------------------------------------------------------------------------- reference rate

test("reference rate: expected loss plus the documented load, rounded up to a tick", () => {
  const r = referenceRate({ p: 0.05, principal: 1_000_000, termDays: 365, sharpe: 0.2, riskAversion: 3, investorCapital: 30_000_000, collateralYieldBps: 300 });
  const variance = 0.05 * 0.95;
  const load = (0.2 * Math.sqrt(variance) + 0.5 * 3 * (1 / 30) * variance) * 1e4;
  assert.equal(r.expectedLossBps, 500);
  near(r.riskLoadBps, load, 1e-9, "load");
  assert.equal(r.timeCostBps, 300);
  const exact = 500 + load + 300;
  assert.equal(r.rateBps % 25, 0);
  assert.ok(r.rateBps >= exact && r.rateBps - exact < 25);
  near(r.multiple, (r.rateBps - 300) / 500, 1e-12, "multiple");
});

test("reference rate: behaves like a cat-bond price", () => {
  const at = (over) => referenceRate({ p: 0.03, principal: 1_000_000, termDays: 180, ...over });
  assert.ok(at({ p: 0.01 }).multiple > at({ p: 0.05 }).multiple, "rarer risks carry a higher multiple");
  assert.ok(at({ p: 0.01 }).rateBps < at({ p: 0.05 }).rateBps, "but cost less in total");
  assert.ok(at({ principal: 20_000_000 }).rateBps > at({}).rateBps, "one big all-or-nothing bond costs more per dollar");
  assert.ok(at({ termDays: 720 }).timeCostBps > at({}).timeCostBps, "locked money costs more for longer");
  assert.equal(at({ p: 0 }).multiple, null);
  assert.equal(at({ p: 0.5 }).issuable, false, "above the contract's 50% ceiling");
  // The default load is calibrated to 2026 cat-bond issuance: about 2.4-2.5 times expected loss at 2.7-2.85%.
  const load = REFERENCE_DEFAULTS.sharpe * Math.sqrt(0.0275 * 0.9725);
  near((0.0275 + load) / 0.0275, 2.45, 0.1, "multiple at the market's average expected loss");
});
