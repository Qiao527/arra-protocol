// Risk engine for Arra event bonds. Pure ESM with no imports, so the browser and Node run the same file.
//
//   clearAuction       where an auction clears; matches ArraBonds._clear to the micro-USDC
//   allocateBid        notes and refund for one bid; matches ArraBonds._allocation
//   simulatePortfolio  Monte Carlo of a pool of bonds through the ArraTranches waterfall
//   referenceRate      what a cat-bond-style investor might ask for one bond
//
// Units: money is US dollars as a JS number, `p` and all returns are fractions (0.05 = 5%), rates are
// basis points of principal for the whole term (never annualized), `juniorPct` is a percentage (20 = 20%).

export const BPS = 10_000;
export const TICK_BPS = 25; // ArraBonds.TICK_BPS
export const MAX_RATE_BPS = 5_000; // ArraBonds.MAX_RATE_BPS
export const MIN_BID = 1; // ArraBonds.MIN_BID, in USDC

const MICRO = 1e6;

// ---------------------------------------------------------------------------------------- auction

/**
 * Where an auction clears. Same walk as ArraBonds._clear: from the lowest rate up, fill each tick
 * until the issue is full; everyone filled earns the last tick's rate, and that tick fills pro rata.
 * Undersubscribed: stop at the lowest rate whose bids reach the minimum, and fill that tick whole.
 * Higher bids are refunded, so a token bid at the maximum rate can't set the rate for everyone.
 *
 * A bid the contract would have rejected (under 1 USDC, off-tick, or above the maximum rate) can't be
 * in the book, so it is skipped and counted in `rejected`. When `succeeds` is false the other fields
 * show where the walk ended, like ArraBonds.previewClearing; no notes are issued.
 *
 * @param bids [{ amount, rateBps }], amounts in dollars
 */
export function clearAuction({ principal, minPrincipal, maxRateBps, bids }) {
  const want = toMicro(principal);
  const min = toMicro(minPrincipal);
  if (!(want >= toMicro(MIN_BID))) throw new RangeError("principal must be at least 1 USDC");
  if (!(min > 0n && min <= want)) throw new RangeError("minPrincipal must be above 0 and at most principal");
  if (!isTick(maxRateBps) || maxRateBps > MAX_RATE_BPS) {
    throw new RangeError(`maxRateBps must be a multiple of ${TICK_BPS} between ${TICK_BPS} and ${MAX_RATE_BPS}`);
  }

  const demandAt = new Array(maxRateBps / TICK_BPS + 1).fill(0n);
  let totalBid = 0n;
  let rejected = 0;
  for (const b of bids) {
    const amount = Number.isFinite(b.amount) ? toMicro(b.amount) : 0n;
    if (amount < toMicro(MIN_BID) || !isTick(b.rateBps) || b.rateBps > maxRateBps) {
      rejected++;
      continue;
    }
    demandAt[b.rateBps / TICK_BPS] += amount;
    totalBid += amount;
  }

  const target = totalBid >= want ? want : min;
  let placed = 0n;
  let clearingRateBps = 0;
  let fill = 0n;
  let demand = 0n;
  for (let i = 1; i < demandAt.length; i++) {
    const d = demandAt[i];
    if (d === 0n) continue;
    clearingRateBps = i * TICK_BPS;
    demand = d;
    fill = d < want - placed ? d : want - placed;
    placed += fill;
    if (placed >= target) break;
  }

  return {
    succeeds: placed >= min,
    placed: toDollars(placed),
    clearingRateBps,
    marginalFill: toDollars(fill),
    marginalDemand: toDollars(demand),
    totalBid: toDollars(totalBid),
    rejected,
  };
}

/** Notes and refund for one bid, given clearAuction's result. Notes round down, money kept rounds up. */
export function allocateBid({ amount, rateBps }, clearing) {
  const a = toMicro(amount);
  if (!clearing.succeeds || rateBps > clearing.clearingRateBps) return { notes: 0, refund: toDollars(a) };
  if (rateBps < clearing.clearingRateBps) return { notes: toDollars(a), refund: 0 };
  const num = a * toMicro(clearing.marginalFill);
  const den = toMicro(clearing.marginalDemand);
  const notes = num / den;
  const kept = notes * den === num ? notes : notes + 1n;
  return { notes: toDollars(notes), refund: toDollars(a - kept) };
}

const isTick = (r) => Number.isInteger(r) && r > 0 && r % TICK_BPS === 0;
const toMicro = (usd) => BigInt(Math.round(usd * MICRO));
const toDollars = (micro) => Number(micro) / MICRO;

// -------------------------------------------------------------------------------------- portfolio

/**
 * Simulate a pool of event bonds through the ArraTranches waterfall.
 *
 * Each trial decides which triggers happen, using a one-period Gaussian copula: a trigger happens when
 * a latent standard normal falls below the p-quantile. Two bonds in the same group have latent
 * correlation max(rhoGroup, rhoGlobal); two bonds in different groups have rhoGlobal.
 * A bond returns +rate if its trigger does not happen and -(1 - rate) if it does. The pool then pays
 * senior first, up to its principal plus coupon, and junior takes the rest.
 *
 * Returns are over the whole term. The top-level ones are fractions of `invested`; each tranche's are
 * fractions of that tranche's own `size`. The same seed gives the same draws whatever the rates,
 * probabilities, correlations or tranche sizes, so moving one input moves the result smoothly.
 *
 * Not modelled: voided events, mutually exclusive events, uncertainty about p. Model idle cash as a
 * position with p = 0 and rateBps = 0.
 */
export function simulatePortfolio({
  positions,
  juniorPct,
  seniorCouponBps,
  rhoGroup = 0.3,
  rhoGlobal = 0.05,
  trials = 20_000,
  seed = 1,
}) {
  check(positions, juniorPct, seniorCouponBps, rhoGroup, rhoGlobal, trials);
  const n = positions.length;
  const principal = new Float64Array(n);
  const threshold = new Float64Array(n);
  const groupOf = new Int32Array(n);
  const groupIndex = new Map();
  let invested = 0;
  let bestCase = 0; // what the pool collects if nothing happens
  positions.forEach((x, i) => {
    const group = x.group ?? `#${i}`; // no group: on its own
    if (!groupIndex.has(group)) groupIndex.set(group, groupIndex.size);
    groupOf[i] = groupIndex.get(group);
    principal[i] = x.principal;
    threshold[i] = normalQuantile(x.p);
    invested += x.principal;
    bestCase += x.principal * (1 + x.rateBps / BPS);
  });

  const rhoSame = Math.max(rhoGroup, rhoGlobal);
  const wGlobal = Math.sqrt(rhoGlobal);
  const wGroup = Math.sqrt(rhoSame - rhoGlobal);
  const wOwn = Math.sqrt(1 - rhoSame);

  // What the pool ends up with in each trial. A trigger costs the pool exactly that bond's principal.
  const totals = new Float64Array(trials);
  const factor = new Float64Array(groupIndex.size);
  const normal = normalSource(seed);
  for (let t = 0; t < trials; t++) {
    const global = wGlobal * normal();
    for (let g = 0; g < factor.length; g++) factor[g] = global + wGroup * normal();
    let lost = 0;
    for (let i = 0; i < n; i++) {
      if (factor[groupOf[i]] + wOwn * normal() < threshold[i]) lost += principal[i];
    }
    totals[t] = bestCase - lost;
  }
  totals.sort(); // both tranches are monotone in the pool total, so one sort gives every percentile

  const juniorSize = (invested * juniorPct) / 100;
  const seniorSize = invested - juniorSize;
  const due = seniorSize * (1 + seniorCouponBps / BPS);
  // ArraTranches.close: with no junior, senior takes everything.
  const toSenior = (total) => (juniorSize === 0 ? total : Math.min(total, due));
  const poolReturn = (total) => total / invested - 1;
  const seniorReturn = (total) => (seniorSize > 0 ? toSenior(total) / seniorSize - 1 : 0);
  const juniorReturn = (total) => (juniorSize > 0 ? (total - toSenior(total)) / juniorSize - 1 : 0);
  const at = (q) => totals[Math.max(0, Math.ceil(q * trials) - 1)];
  const share = (test) => totals.reduce((k, x) => k + (test(x) ? 1 : 0), 0) / trials;
  const eps = invested * 1e-12; // float noise must not count as a loss

  const pool = moments(totals, poolReturn);
  const senior = moments(totals, seniorReturn);
  const junior = moments(totals, juniorReturn);

  return {
    invested,
    expected: pool.mean,
    stdev: pool.stdev,
    probLoss: share((x) => x < invested - eps),
    senior: {
      size: seniorSize,
      expected: senior.mean,
      probImpaired: seniorSize > 0 ? share((x) => toSenior(x) < due - eps) : 0, // less than principal + coupon
      probPrincipalLoss: seniorSize > 0 ? share((x) => toSenior(x) < seniorSize - eps) : 0,
      expectedLoss: seniorSize > 0 ? totals.reduce((s, x) => s + Math.max(0, due - toSenior(x)), 0) / trials / seniorSize : 0,
      p1: seniorReturn(at(0.01)),
      worst: seniorReturn(totals[0]),
    },
    junior: {
      size: juniorSize,
      expected: junior.mean,
      stdev: junior.stdev,
      probLoss: juniorSize > 0 ? share((x) => x - toSenior(x) < juniorSize - eps) : 0,
      probWipeout: juniorSize > 0 ? share((x) => x - toSenior(x) <= eps) : 0,
      p5: juniorReturn(at(0.05)),
      p50: juniorReturn(at(0.5)),
      p95: juniorReturn(at(0.95)),
    },
    histogram: histogramOf(totals, poolReturn),
    trials,
    seed,
  };
}

function check(positions, juniorPct, seniorCouponBps, rhoGroup, rhoGlobal, trials) {
  if (!positions?.length) throw new RangeError("positions must not be empty");
  for (const x of positions) {
    if (!(x.principal > 0 && x.principal < Infinity)) throw new RangeError("every position needs a principal above 0");
    if (!(x.p >= 0 && x.p <= 1)) throw new RangeError("p must be between 0 and 1");
    if (!(x.rateBps >= 0 && x.rateBps < Infinity)) throw new RangeError("rateBps must be 0 or more");
  }
  if (!(juniorPct >= 0 && juniorPct <= 100)) throw new RangeError("juniorPct must be between 0 and 100");
  if (juniorPct > 0 && juniorPct < 1) throw new RangeError("juniorPct is a percentage: pass 20 for 20%, not 0.2");
  if (!(seniorCouponBps >= 0 && seniorCouponBps < Infinity)) throw new RangeError("seniorCouponBps must be 0 or more");
  if (!(rhoGroup >= 0 && rhoGroup <= 1 && rhoGlobal >= 0 && rhoGlobal <= 1)) throw new RangeError("correlations must be between 0 and 1");
  if (!(Number.isInteger(trials) && trials > 0)) throw new RangeError("trials must be a positive integer");
}

function moments(totals, f) {
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < totals.length; i++) {
    const x = f(totals[i]);
    sum += x;
    sq += x * x;
  }
  const mean = sum / totals.length;
  return { mean, stdev: Math.sqrt(Math.max(0, sq / totals.length - mean * mean)) };
}

/** Bins of a round width, at most 24 of them. Zero is always an edge, so no bin mixes gains and losses. */
function histogramOf(sorted, f) {
  const lo = f(sorted[0]);
  const hi = f(sorted[sorted.length - 1]);
  const steps = [0.0025, 0.005, 0.01, 0.02, 0.025, 0.05, 0.1, 0.2, 0.25, 0.5];
  const bin = (x, step) => Math.floor(x / step + 1e-9);
  const step = steps.find((s) => bin(hi, s) - bin(lo, s) < 24) ?? (hi - lo) / 12;
  const first = bin(lo, step);
  const counts = new Array(bin(hi, step) - first + 1).fill(0);
  for (const x of sorted) counts[bin(f(x), step) - first]++;
  return counts.map((c, i) => ({ from: (first + i) * step, to: (first + i + 1) * step, share: c / sorted.length }));
}

// ---------------------------------------------------------------------------------- reference rate

/** Defaults for referenceRate. All four are judgement calls; docs/BONDS.md says where each comes from. */
export const REFERENCE_DEFAULTS = {
  sharpe: 0.25, // extra return asked per unit of standard deviation; reproduces 2026 cat-bond multiples
  riskAversion: 4, // relative risk aversion of the investors who might buy
  investorCapital: 50_000_000, // dollars those investors have for this kind of risk
  collateralYieldBps: 430, // yearly T-bill yield given up, because locked USDC earns nothing today
};

/**
 * A reference rate for one bond, priced the way catastrophe bonds are: expected loss plus a load for
 * risk. A guide for sponsors and bidders, not a quote; the auction sets the real rate.
 *
 *   expected loss = p                                  (the whole principal goes if the trigger happens)
 *   risk load     = sharpe·σ + ½·riskAversion·(principal / investorCapital)·σ²,   σ² = p(1 − p)
 *   time cost     = collateralYield · termDays / 365
 *   rate          = expected loss + risk load + time cost, rounded up to a 25 bps tick
 *
 * `multiple` is (rate − time cost) / expected loss, comparable with a cat bond's spread multiple.
 */
export function referenceRate({ p, principal, termDays, ...overrides }) {
  if (!(p >= 0 && p <= 1)) throw new RangeError("p must be between 0 and 1");
  if (!(principal > 0)) throw new RangeError("principal must be above 0");
  if (!(termDays >= 0)) throw new RangeError("termDays must be 0 or more");
  const k = { ...REFERENCE_DEFAULTS, ...overrides };
  const variance = p * (1 - p);
  const expectedLossBps = p * BPS;
  const riskLoadBps = (k.sharpe * Math.sqrt(variance) + 0.5 * k.riskAversion * (principal / k.investorCapital) * variance) * BPS;
  const timeCostBps = (k.collateralYieldBps * termDays) / 365;
  const exact = expectedLossBps + riskLoadBps + timeCostBps;
  const rateBps = Math.max(TICK_BPS, Math.ceil(exact / TICK_BPS - 1e-9) * TICK_BPS);
  return {
    rateBps,
    expectedLossBps,
    riskLoadBps,
    timeCostBps,
    multiple: p > 0 ? (rateBps - timeCostBps) / expectedLossBps : null,
    issuable: rateBps <= MAX_RATE_BPS, // the contract refuses anything above 50%
  };
}

// ---------------------------------------------------------------------------------------- numerics

/** Standard normal CDF, Marsaglia's series (2004). Absolute error near 1e-15, plenty for thresholds. */
export function normalCdf(x) {
  if (x < -8.5) return 0;
  if (x > 8.5) return 1;
  let sum = x;
  let last = 0;
  let term = x;
  for (let i = 3; sum !== last; i += 2) {
    last = sum;
    term *= (x * x) / i;
    sum += term;
  }
  return Math.min(1, Math.max(0, 0.5 + (sum * Math.exp(-0.5 * x * x)) / Math.sqrt(2 * Math.PI)));
}

/** Inverse of normalCdf by bisection. Called once per bond, so clarity beats speed. */
export function normalQuantile(p) {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  let lo = -8.5;
  let hi = 8.5;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (normalCdf(mid) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Seeded standard normals: sfc32 uniforms through Marsaglia's polar method. */
function normalSource(seed) {
  let a = 0x9e3779b9;
  let b = 0x243f6a88;
  let c = Math.floor(seed / 2 ** 32) | 0;
  let d = seed | 0;
  const uniform = () => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 2 ** 32;
  };
  for (let i = 0; i < 15; i++) uniform(); // mix the seed in
  let spare = 0;
  let hasSpare = false;
  return () => {
    if (hasSpare) {
      hasSpare = false;
      return spare;
    }
    let u;
    let v;
    let s;
    do {
      u = 2 * uniform() - 1;
      v = 2 * uniform() - 1;
      s = u * u + v * v;
    } while (s >= 1 || s === 0);
    const m = Math.sqrt((-2 * Math.log(s)) / s);
    spare = v * m;
    hasSpare = true;
    return u * m;
  };
}
