// Prints every simulated or calculated table in docs/BONDS.md, as markdown.
//   cd offchain && node scripts/risk-report.js
// Same inputs and seed, same output. The portfolio below is made up: no such bonds exist.
import { clearAuction, normalCdf, normalQuantile, referenceRate, REFERENCE_DEFAULTS, simulatePortfolio } from "../src/bonds/risk.js";

const TRIALS = 200_000;
const SEED = 1;
const TERM_DAYS = 180;
const JUNIOR_PCT = 25;
const COUPON_BPS = 350;
const BASE = { rhoGroup: 0.3, rhoGlobal: 0.05 };

const pct = (x, d = 1) => `${(x * 100).toFixed(d).replace(/^-(0\.?0*)$/, "$1")}%`;
const bps = (x) => pct(x / 10_000, 2);
const usd = (x) => `$${Math.round(x).toLocaleString("en-US")}`;
/** Rare events: fewer than 20 hits is too few to print a number for. */
const rare = (x) => (x * TRIALS < 20 ? "under 0.01%" : pct(x, 2));
const heading = (s) => console.log(`\n### ${s}\n`);
function table(head, rows) {
  console.log(`| ${head.join(" | ")} |\n| ${head.map(() => "---").join(" | ")} |`);
  for (const r of rows) console.log(`| ${r.join(" | ")} |`);
}
const simulate = (positions, over = {}) =>
  simulatePortfolio({ positions, juniorPct: JUNIOR_PCT, seniorCouponBps: COUPON_BPS, ...BASE, trials: TRIALS, seed: SEED, ...over });

// ---------------------------------------------------------------- the example portfolio

/** 30 bonds, $10M, ten risk groups of three. Rates are the reference rate, i.e. auctions that clear there. */
const PROBABILITIES = [0.02, 0.03, 0.04, 0.05, 0.06, 0.08, 0.1, 0.03, 0.05, 0.12];
const base = Array.from({ length: 30 }, (_, i) => {
  const principal = 10_000_000 / 30;
  const p = PROBABILITIES[(i * 3 + Math.floor(i / 10)) % 10];
  return { id: i, principal, p, rateBps: referenceRate({ p, principal, termDays: TERM_DAYS }).rateBps, group: `group-${i % 10}` };
});
const mean = (f) => base.reduce((s, x) => s + f(x), 0) / base.length;
const scaled = (k) => base.map((x) => ({ ...x, p: Math.min(1, x.p * k) })); // the truth is worse than the price assumed
const oneGroup = (list) => list.map((x) => ({ ...x, group: "everything" }));

console.log(`Trials ${TRIALS.toLocaleString("en-US")}, seed ${SEED}. Term ${TERM_DAYS} days. Returns are for the term, not annualized.`);
console.log(`Reference-rate parameters: ${JSON.stringify(REFERENCE_DEFAULTS)}`);

heading("1. Reference rate for one bond ($1M, 180 days)");
table(
  ["Probability", "Expected loss", "Risk load", "Time cost", "Rate", "Multiple", "Sponsor pays on $1M, with 5% fee"],
  [0.01, 0.02, 0.03, 0.05, 0.08, 0.12, 0.2].map((p) => {
    const r = referenceRate({ p, principal: 1_000_000, termDays: TERM_DAYS });
    return [pct(p, 0), bps(r.expectedLossBps), bps(r.riskLoadBps), bps(r.timeCostBps), bps(r.rateBps), `${r.multiple.toFixed(1)}×`, usd(100 * r.rateBps * 1.05)];
  }),
);

heading("2. The same formula against two reported quotes for sports-bonus cover");
table(
  ["Reported price on Kalshi, taken as the probability", "Reported over-the-counter quote", "Reference rate, no time cost", "Reference rate, 180 days"],
  [
    [0.06, "12% to 13%"],
    [0.02, "7% to 8%"],
  ].map(([p, quote]) => {
    const at = (over) => bps(referenceRate({ p, principal: 1_000_000, termDays: TERM_DAYS, ...over }).rateBps);
    return [pct(p, 0), quote, at({ collateralYieldBps: 0 }), at({})];
  }),
);

heading("3. How much the judgement calls matter (5% probability)");
const at5 = (over) => referenceRate({ p: 0.05, principal: 1_000_000, termDays: TERM_DAYS, ...over });
table(
  ["Change", "Rate", "Multiple"],
  [
    ["Defaults", {}],
    ["Risk load at 2024 cat-bond levels (sharpe 0.45)", { sharpe: 0.45 }],
    ["Risk load a third lower (sharpe 0.17)", { sharpe: 0.17 }],
    ["Principal $10M instead of $1M", { principal: 10_000_000 }],
    ["Principal $25M instead of $1M", { principal: 25_000_000 }],
    ["Collateral earns the T-bill rate (time cost 0)", { collateralYieldBps: 0 }],
    ["Two-year term", { termDays: 730 }],
  ].map(([label, over]) => [label, bps(at5(over).rateBps), `${at5(over).multiple.toFixed(1)}×`]),
);

heading("4. Clearing an auction ($1,000,000 wanted, $500,000 minimum, 20% maximum rate)");
const book = [
  { amount: 250_000, rateBps: 800 },
  { amount: 300_000, rateBps: 950 },
  { amount: 250_000, rateBps: 1_100 },
  { amount: 400_000, rateBps: 1_200 },
  { amount: 300_000, rateBps: 1_500 },
];
const thin = book.slice(0, 3);
const clear = (bids) => clearAuction({ principal: 1_000_000, minPrincipal: 500_000, maxRateBps: 2_000, bids });
table(
  ["Book", "Bid", "Placed", "Clearing rate", "Fill at that rate", "Premium"],
  [
    ["Five bids, 8% to 15%", book],
    ["Only the three lowest", thin],
    ["Those three plus $1 at 20%", [...thin, { amount: 1, rateBps: 2_000 }]],
  ].map(([label, bids]) => {
    const c = clear(bids);
    return [label, usd(c.totalBid), usd(c.placed), bps(c.clearingRateBps), `${usd(c.marginalFill)} of ${usd(c.marginalDemand)}`, usd((c.placed * c.clearingRateBps) / 10_000)];
  }),
);

heading("5. One bond against many (every bond: 5% probability, 13% rate, equal size)");
const equal = (n, group) => Array.from({ length: n }, (_, i) => ({ id: i, principal: 1_000_000, p: 0.05, rateBps: 1_300, group: group ?? `g${i}` }));
table(
  ["Bonds", "Expected return", "Std dev, correlation 0", "Std dev, correlation 0.05", "Std dev, correlation 0.3", "Chance of a loss (0.05)", "Worst 1 in 100 (0.05)"],
  [1, 5, 10, 30, 100].map((n) => {
    const run = (rho) => simulate(equal(n), { juniorPct: 0, rhoGlobal: rho, rhoGroup: rho });
    const [zero, low, high] = [0, 0.05, 0.3].map(run);
    return [n, pct(0.13 - 0.05), pct(zero.stdev), pct(low.stdev), pct(high.stdev), pct(low.probLoss), pct(low.senior.p1)];
  }),
);

heading("6. The example portfolio");
const r = simulate(base);
table(
  ["Input", "Value"],
  [
    ["Pool", `${usd(r.invested)} in 30 equal bonds, 10 risk groups of 3, fully invested`],
    ["Trigger probabilities", `${pct(Math.min(...base.map((x) => x.p)), 0)} to ${pct(Math.max(...base.map((x) => x.p)), 0)}, average ${pct(mean((x) => x.p))}`],
    ["Rates", `${bps(Math.min(...base.map((x) => x.rateBps)))} to ${bps(Math.max(...base.map((x) => x.rateBps)))}, average ${bps(mean((x) => x.rateBps))} (the reference rate for each bond)`],
    ["Tranches", `junior ${JUNIOR_PCT}%, senior ${100 - JUNIOR_PCT}% with a ${bps(COUPON_BPS)} coupon for the term`],
    ["Correlation", `${BASE.rhoGroup} inside a group, ${BASE.rhoGlobal} across groups`],
  ],
);
console.log();
table(
  ["Result over 180 days", "Pool", "Senior", "Junior"],
  [
    ["Size", usd(r.invested), usd(r.senior.size), usd(r.junior.size)],
    ["Expected return", pct(r.expected), pct(r.senior.expected, 2), pct(r.junior.expected)],
    ["Standard deviation", pct(r.stdev), "–", pct(r.junior.stdev)],
    ["Chance of losing money", pct(r.probLoss), rare(r.senior.probPrincipalLoss), pct(r.junior.probLoss)],
    ["Chance of not being paid in full", "–", rare(r.senior.probImpaired), "–"],
    ["Chance of losing everything", "–", "–", rare(r.junior.probWipeout)],
    ["5th / 50th / 95th percentile", "–", "–", `${pct(r.junior.p5, 0)} / ${pct(r.junior.p50, 0)} / ${pct(r.junior.p95, 0)}`],
    ["Worst of the 200,000 trials", pct(simulate(base, { juniorPct: 0 }).senior.worst), pct(r.senior.worst), "-100.0%"],
  ],
);

heading("7. How many bonds have to trigger (arithmetic, no probabilities)");
const bestCase = 1 + mean((x) => x.rateBps) / 10_000;
const due = (1 - JUNIOR_PCT / 100) * (1 + COUPON_BPS / 10_000);
const cushion = bestCase - due;
table(
  ["Bonds triggered, of 30", "Pool return", "Senior return", "Junior return"],
  [0, 2, 4, 6, 8, 10, 11, 12, 15, 20].map((k) => {
    const total = bestCase - k / 30;
    const senior = Math.min(total, due);
    return [k, pct(total - 1), pct(senior / 0.75 - 1), pct((total - senior) / 0.25 - 1)];
  }),
);
console.log(`\nSenior is paid in full until ${pct(cushion)} of the pool's principal is lost (${(cushion * 30).toFixed(1)} of 30 bonds).`);

heading("8. What correlation does to senior (chance it is not paid in full)");
const groups = [0, 0.3, 0.6, 0.9];
table(
  ["Across groups ↓ / inside a group →", ...groups.map((g) => g.toFixed(1))],
  [0, 0.05, 0.2, 0.4, 0.6].map((g) => [
    g.toFixed(2),
    ...groups.map((inside) => (inside < g ? "–" : rare(simulate(base, { rhoGroup: inside, rhoGlobal: g }).senior.probImpaired))),
  ]),
);
const joint = (p, rho) => {
  // Two bonds of probability p: chance both trigger, from the bivariate normal (Plackett's integral).
  const h = normalQuantile(p);
  const f = (x) => Math.exp((-h * h) / (1 + x)) / (2 * Math.PI * Math.sqrt(1 - x * x));
  const n = 2_000;
  let s = f(0) + f(rho);
  for (let i = 1; i < n; i++) s += f((i * rho) / n) * (i % 2 ? 4 : 2);
  return normalCdf(h) ** 2 + (s * rho) / n / 3;
};
console.log(`\nTwo 5% bonds both trigger with probability ${[0, 0.05, 0.3, 0.6, 0.9].map((x) => `${pct(joint(0.05, x), 2)} at correlation ${x}`).join(", ")}.`);

heading("9. Where the structure fails");
// A bad regime the copula cannot express: one draw in 33, every probability is six times higher. The other
// draws are a little better than priced, so each bond's average probability is exactly what the price assumed.
const BAD = { chance: 0.03, factor: 6 };
const good = scaled((1 - BAD.chance * BAD.factor) / (1 - BAD.chance));
const mix = (a, b) => {
  const m = (x, y) => (1 - BAD.chance) * x + BAD.chance * y;
  const pick = (t, keys) => Object.fromEntries(keys.map((k) => [k, m(a[t][k], b[t][k])]));
  return {
    expected: m(a.expected, b.expected),
    senior: { ...pick("senior", ["expected", "probImpaired", "probPrincipalLoss"]), p1: null },
    junior: pick("junior", ["expected", "probWipeout"]),
  };
};
const cases = [
  ["Base case", base, {}],
  ["Same average probabilities, but one draw in 33 is a bad regime with six times the risk", null, {}],
  ["Correlation across groups 0.4 instead of 0.05", base, { rhoGroup: 0.4, rhoGlobal: 0.4 }],
  ["Group labels wrong: all 30 share one cause at 0.6", oneGroup(base), { rhoGroup: 0.6 }],
  ["Probabilities twice what the price assumed", scaled(2), {}],
  ["Probabilities doubled and correlation across groups 0.4", scaled(2), { rhoGroup: 0.4, rhoGlobal: 0.4 }],
  ["Probabilities tripled and correlation across groups 0.4", scaled(3), { rhoGroup: 0.4, rhoGlobal: 0.4 }],
];
table(
  ["Case", "Pool expected", "Senior expected", "Senior not paid in full", "Senior loses principal", "Senior, worst 1 in 100", "Junior expected", "Junior wiped out"],
  cases.map(([label, positions, over]) => {
    const x = positions ? simulate(positions, over) : mix(simulate(good), simulate(scaled(BAD.factor)));
    return [label, pct(x.expected), pct(x.senior.expected, 2), rare(x.senior.probImpaired), rare(x.senior.probPrincipalLoss), x.senior.p1 === null ? "–" : pct(x.senior.p1), pct(x.junior.expected), rare(x.junior.probWipeout)];
  }),
);

console.log(`\nT-bills at ${bps(REFERENCE_DEFAULTS.collateralYieldBps)} a year would earn ${bps((REFERENCE_DEFAULTS.collateralYieldBps * TERM_DAYS) / 365)} over the same ${TERM_DAYS} days.`);

heading("10. Junior thickness under the base case and under stress (probabilities doubled, correlation across groups 0.4)");
table(
  ["Junior share", "Base: senior not paid in full", "Stress: senior not paid in full", "Base: junior expected", "Stress: junior expected"],
  [10, 15, 20, 25, 35, 50].map((juniorPct) => {
    const a = simulate(base, { juniorPct });
    const b = simulate(scaled(2), { juniorPct, rhoGroup: 0.4, rhoGlobal: 0.4 });
    return [`${juniorPct}%`, rare(a.senior.probImpaired), rare(b.senior.probImpaired), pct(a.junior.expected), pct(b.junior.expected)];
  }),
);

heading("11. Idle cash (base case; money that did not win an auction earns nothing)");
table(
  ["Share of the pool invested", "Pool expected", "Senior not paid in full", "Junior expected"],
  [1, 0.8, 0.6, 0.4].map((f) => {
    const list = base.map((x) => ({ ...x, principal: x.principal * f }));
    if (f < 1) list.push({ id: "cash", principal: 10_000_000 * (1 - f), p: 0, rateBps: 0, group: "cash" });
    const x = simulate(list);
    return [pct(f, 0), pct(x.expected), rare(x.senior.probImpaired), pct(x.junior.expected)];
  }),
);

heading("12. Fee income and the volume a business needs (arithmetic)");
const averageRate = 0.13;
table(
  ["Fee, share of premium", "Income per $100M placed", "Volume for $2M a year of costs", "Volume for $5M a year", "Volume for $15M a year"],
  [0.05, 0.1].map((fee) => [pct(fee, 0), usd(1e8 * averageRate * fee), ...[2e6, 5e6, 15e6].map((cost) => `${usd(cost / (averageRate * fee) / 1e6)}M`)]),
);
console.log(`\nAssumes an average clearing rate of ${pct(averageRate, 0)}; costs are round illustrative numbers.`);
