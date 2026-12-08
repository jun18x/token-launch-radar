// Token Launch Radar — the model library (radar-2).
//
// One sealed DefiLlama snapshot in, one ranked board and one dashboard dataset out. Everything the
// board claims is fitted from the snapshot's own figures at run time; no protocol name is ever
// special-cased, and the same code scores every row:
//
//   VALUE   A log-log comps curve fitted on the protocols whose token already trades:
//             log(market cap) = intercept + slope x log(TVL)      (ordinary least squares, n = 128)
//           Leave-one-out on those 128, the curve's median miss is a 3.40x factor, against 5.09x for
//           the market's median cap/TVL multiple and 4.99x for per-category medians, so the curve is
//           the value model and the two simpler claims are printed as its beaten baselines.
//   ODDS    An empirical cohort rate: of the dated protocols that are neither exchanges nor
//           versioned pools (n = 532), the share that already records a token, read by age bucket
//           and shrunk bucket -> global and (age bucket x category) cell -> bucket (empirical
//           Bayes). Leave-one-out Brier 0.213 against the base rate's 0.250, log loss 0.615 against
//           0.693, AUC 0.79. It is a cohort share, never a launch date: the snapshot holds no launch
//           dates, so none is claimed.
//   RANK    expected value = implied value x launch odds. A seeded bootstrap (200 refits of both
//           models) gives each row a rank range, so the board shows how much of its order is signal
//           and how much is noise.
//
// The board ranks every protocol the snapshot leaves rankable: it records no token and is not a
// wrapped, staked or bridged product of one that trades (the watchlist's own rule, applied at every
// size, not only above the $50M floor). The watchlist's 40 are a subset and are all covered.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** The model's version label: the dashboard names it and the board carries it. */
export const MODEL_VERSION = 'radar-2';

/** A whole day count from `listedAt` to `asOf`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories that are a wrapped, staked or bridged product of another protocol by construction. */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** A whole word that marks a wrapped or staked product in a name. */
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;

/** Names that begin with an exchange's name are that exchange's product, not a launch of their own. */
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/**
 * Why a protocol is not ranked, or null when it is rankable. The watchlist's own rule, applied to
 * every protocol in the snapshot whatever its size: the board exists to find launches, and a wrapped
 * or staked product of a token that trades (WBTC, Binance staked ETH, USDT0) has no launch of its own.
 */
export function exclusionReason(p: SnapshotProtocol): string | null {
  if (!isPreToken(p)) return 'token already trades';
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return 'wrapped, staked or bridged product category';
  if (VERSIONED.test(p.name)) return 'versioned pool of another protocol';
  if (PRODUCT_WORD.test(p.name)) return 'wrapped or staked product by name';
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x))) return 'an exchange product by name';
  return null;
}

/** Whether the board may rank this protocol. */
export function isRankable(p: SnapshotProtocol): boolean {
  return exclusionReason(p) === null;
}

// ---------------------------------------------------------------------------
// The value model: a log-log comps curve over the protocols that already trade.
// ---------------------------------------------------------------------------

/** A fitted log-log curve and its honest leave-one-out report. */
export interface ValueFit {
  n: number;
  intercept: number;
  slope: number;
  /** Median leave-one-out miss of the curve, as a factor (3.40 reads "typically within 3.4x"). */
  loo_median_factor: number;
  /** The same figure for the beaten baselines, printed so the choice of model is checkable. */
  baseline_multiple_factor: number;
  baseline_category_factor: number;
  /** The live set's median market-cap / TVL multiple, for the dashboard's context line. */
  median_multiple: number;
}

/** Ordinary least squares of y on x. */
function ols(xs: number[], ys: number[]): { intercept: number; slope: number } {
  const n = xs.length;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i]! - mx) * (ys[i]! - my);
    sxx += (xs[i]! - mx) * (xs[i]! - mx);
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  return { intercept: my - slope * mx, slope };
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

/** The protocols the curve is fitted on: a token that trades and a real market cap and TVL. */
export function valueFitSet(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
}

/** Fit the curve and grade it leave-one-out against its two baselines, all on the fit set. */
export function fitValueModel(fitSet: SnapshotProtocol[]): ValueFit {
  const xs = fitSet.map((p) => Math.log(p.tvl_usd));
  const ys = fitSet.map((p) => Math.log(p.mcap_usd!));
  const { intercept, slope } = ols(xs, ys);
  const n = xs.length;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  let sxx = 0;
  for (const x of xs) sxx += (x - mx) * (x - mx);
  // Exact leave-one-out residuals for OLS, from the hat matrix: e_loo = e / (1 - h).
  const looErr: number[] = [];
  const multErr: number[] = [];
  const catErr: number[] = [];
  const multiples = fitSet.map((p) => p.mcap_usd! / p.tvl_usd);
  for (let i = 0; i < n; i++) {
    const e = ys[i]! - (intercept + slope * xs[i]!);
    const h = 1 / n + ((xs[i]! - mx) * (xs[i]! - mx)) / sxx;
    looErr.push(Math.abs(e / (1 - h)));
    const restMult = multiples.filter((_, j) => j !== i);
    multErr.push(Math.abs(Math.log(fitSet[i]!.mcap_usd! / (fitSet[i]!.tvl_usd * median(restMult)))));
    const peers = fitSet.filter((q, j) => j !== i && q.category === fitSet[i]!.category).map((q) => q.mcap_usd! / q.tvl_usd);
    if (peers.length >= 3) catErr.push(Math.abs(Math.log(fitSet[i]!.mcap_usd! / (fitSet[i]!.tvl_usd * median(peers)))));
  }
  return {
    n,
    intercept,
    slope,
    loo_median_factor: Math.exp(median(looErr)),
    baseline_multiple_factor: Math.exp(median(multErr)),
    baseline_category_factor: Math.exp(median(catErr)),
    median_multiple: median(multiples),
  };
}

/** The curve's implied market value for a TVL, in whole dollars, at least 1. */
export function impliedFdv(fit: ValueFit, tvlUsd: number): number {
  return Math.max(1, Math.round(Math.exp(fit.intercept + fit.slope * Math.log(Math.max(1, tvlUsd)))));
}

// ---------------------------------------------------------------------------
// The launch-odds model: an empirical cohort rate with empirical-Bayes shrinkage.
// ---------------------------------------------------------------------------

/** Age bucket edges in days: [0,180) [180,365) [365,730) [730,1100) [1100,inf). */
export const AGE_EDGES = [180, 365, 730, 1100];
export const AGE_LABELS = ['under 6 months', '6-12 months', '1-2 years', '2-3 years', 'over 3 years'];

/** Prior strengths of the shrinkage: a cell borrows 12 from its bucket, a bucket 20 from the global. */
const CELL_PRIOR = 12;
const BUCKET_PRIOR = 20;

/** One age bucket's cohort record. */
export interface CohortBucket {
  label: string;
  n: number;
  with_token: number;
  rate: number;
}

/** The fitted cohort model and its leave-one-out report. */
export interface OddsModel {
  n: number;
  global_rate: number;
  buckets: CohortBucket[];
  loo_brier: number;
  loo_log_loss: number;
  base_brier: number;
  base_log_loss: number;
  auc: number;
  /** "bucket|category" -> the cell's raw counts, for the detail view's cohort line. */
  cells: Map<string, { n: number; with_token: number }>;
  /** The fitted counts, kept so a prediction is the same arithmetic the fit used. */
  counts: CohortCounts;
}

/** The cohort the odds are read from: dated, not an exchange, not a versioned pool. */
export function oddsCohort(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => p.listed_at !== null && p.category !== 'CEX' && !VERSIONED.test(p.name));
}

const hasToken = (p: SnapshotProtocol): boolean => p.gecko_id !== null || p.symbol !== null;

function bucketIndex(age: number): number {
  for (let i = 0; i < AGE_EDGES.length; i++) if (age < AGE_EDGES[i]!) return i;
  return AGE_EDGES.length;
}

interface CohortCounts {
  globalTok: number;
  globalN: number;
  bucketTok: number[];
  bucketN: number[];
  cellTok: Map<string, number>;
  cellN: Map<string, number>;
}

function countCohort(rows: { age: number; category: string | null; token: boolean }[]): CohortCounts {
  const c: CohortCounts = {
    globalTok: 0,
    globalN: 0,
    bucketTok: AGE_LABELS.map(() => 0),
    bucketN: AGE_LABELS.map(() => 0),
    cellTok: new Map(),
    cellN: new Map(),
  };
  for (const r of rows) {
    const b = bucketIndex(r.age);
    const key = `${b}|${r.category ?? ''}`;
    c.globalN++;
    c.bucketN[b]!++;
    c.cellN.set(key, (c.cellN.get(key) ?? 0) + 1);
    if (r.token) {
      c.globalTok++;
      c.bucketTok[b]!++;
      c.cellTok.set(key, (c.cellTok.get(key) ?? 0) + 1);
    }
  }
  return c;
}

function rateFromCounts(c: CohortCounts, age: number | null, category: string | null): number {
  const global = c.globalTok / c.globalN;
  if (age === null) return global;
  const b = bucketIndex(age);
  const bucketRate = (c.bucketTok[b]! + BUCKET_PRIOR * global) / (c.bucketN[b]! + BUCKET_PRIOR);
  const key = `${b}|${category ?? ''}`;
  const cellN = c.cellN.get(key) ?? 0;
  const cellTok = c.cellTok.get(key) ?? 0;
  return (cellTok + CELL_PRIOR * bucketRate) / (cellN + CELL_PRIOR);
}

/** Fit the cohort model on the snapshot and grade it leave-one-out. */
export function fitOddsModel(snapshot: Snapshot): OddsModel {
  const cohort = oddsCohort(snapshot);
  const rows = cohort.map((p) => ({ age: ageDays(snapshot.as_of, p.listed_at)!, category: p.category, token: hasToken(p) }));
  const counts = countCohort(rows);
  const global = counts.globalTok / counts.globalN;
  const buckets: CohortBucket[] = AGE_LABELS.map((label, i) => ({
    label,
    n: counts.bucketN[i]!,
    with_token: counts.bucketTok[i]!,
    rate: (counts.bucketTok[i]! + BUCKET_PRIOR * global) / (counts.bucketN[i]! + BUCKET_PRIOR),
  }));
  const cells = new Map<string, { n: number; with_token: number }>();
  for (const [key, n] of counts.cellN) cells.set(key, { n, with_token: counts.cellTok.get(key) ?? 0 });
  // Leave-one-out: refit the counts without each protocol in turn (cheap: counts, not searches).
  let brier = 0;
  let logLoss = 0;
  let baseBrier = 0;
  let baseLogLoss = 0;
  const scored: { p: number; y: number }[] = [];
  for (let i = 0; i < rows.length; i++) {
    const rest = rows.filter((_, j) => j !== i);
    const rc = countCohort(rest);
    const r = rows[i]!;
    const pHat = Math.min(1 - 1e-6, Math.max(1e-6, rateFromCounts(rc, r.age, r.category)));
    const y = r.token ? 1 : 0;
    brier += (pHat - y) * (pHat - y);
    logLoss += -(y * Math.log(pHat) + (1 - y) * Math.log(1 - pHat));
    baseBrier += (global - y) * (global - y);
    baseLogLoss += -(y * Math.log(global) + (1 - y) * Math.log(1 - global));
    scored.push({ p: rateFromCounts(counts, r.age, r.category), y });
  }
  const pos = scored.filter((s) => s.y === 1).map((s) => s.p);
  const neg = scored.filter((s) => s.y === 0).map((s) => s.p);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return {
    n: rows.length,
    global_rate: global,
    buckets,
    loo_brier: brier / rows.length,
    loo_log_loss: logLoss / rows.length,
    base_brier: baseBrier / rows.length,
    base_log_loss: baseLogLoss / rows.length,
    auc: wins / (pos.length * neg.length),
    cells,
    counts,
  };
}

/** The launch odds for one protocol under the fitted model (the global rate when its age is unknown). */
export function launchOdds(model: OddsModel, age: number | null, category: string | null): number {
  return rateFromCounts(model.counts, age, category);
}

/** The cohort cell one protocol is read against: its age bucket and category counts. */
export function cohortCell(model: OddsModel, age: number | null, category: string | null): { bucket: string; n: number; with_token: number } {
  if (age === null) return { bucket: 'age unknown', n: model.n, with_token: Math.round(model.global_rate * model.n) };
  const b = bucketIndex(age);
  const cell = model.cells.get(`${b}|${category ?? ''}`);
  return { bucket: AGE_LABELS[b]!, n: cell?.n ?? 0, with_token: cell?.with_token ?? 0 };
}

// ---------------------------------------------------------------------------
// Farm plans: derived from each protocol's own record, costed chain by chain.
// ---------------------------------------------------------------------------

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/**
 * Planning estimates for one simple transaction's gas, in dollars, by the chain DefiLlama names.
 * Stated in the dashboard's method view as estimates a farmer sizes a position with, never quotes:
 * the snapshot carries no gas data, so the plan says what it assumes.
 */
const GAS_USD: Record<string, number> = {
  Ethereum: 6.0, Base: 0.06, Binance: 0.35, Arbitrum: 0.25, Solana: 0.01, Optimism: 0.2,
  Polygon: 0.02, Avalanche: 0.3, 'zkSync Era': 0.15, Linea: 0.12, Scroll: 0.12, Mantle: 0.05,
  Sui: 0.01, Aptos: 0.01, Tron: 1.2, TON: 0.05, Sonic: 0.1, Berachain: 0.1, Monad: 0.05,
  Unichain: 0.05, Bitcoin: 1.5,
};
const GAS_DEFAULT = 0.5;

const gasOf = (chain: string): number => GAS_USD[chain] ?? GAS_DEFAULT;
const money = (n: number): string => (n >= 100 ? `$${Math.round(n)}` : `$${n.toFixed(2)}`);

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 500;
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 250_000_000) return 150;
  if (p.tvl_usd >= 50_000_000) return 100;
  return 50;
}

/** How many weeks to stay active, from the protocol's age: younger protocols get a longer window. */
function holdWeeksFor(age: number | null): number {
  if (age === null) return 8;
  if (age < 180) return 12;
  if (age < 365) return 10;
  if (age < 730) return 8;
  return 6;
}

/** The category's two qualifying actions, in words a farmer can follow. */
function actionsFor(p: SnapshotProtocol, capital: number, chain: string): { core: string; second: string } {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') && !c.includes('uncollateral')) return {
    core: `Supply $${capital} of USDC to ${name} on ${chain} and leave the supply position open`,
    second: `Borrow a small amount against the supply (under 30% of its value) and repay it within the week, so the wallet shows both sides of the market`,
  };
  if (c.includes('cdp')) return {
    core: `Deposit $${capital} of collateral into a ${name} vault on ${chain} and mint a small amount of its stablecoin against it`,
    second: `Repay part of the minted amount and top the collateral back up, keeping the vault active and safely above liquidation`,
  };
  if (c.includes('dex') || c.includes('liquidity')) return {
    core: `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open`,
    second: `Make one swap a week through ${name}'s own interface, in the pool the wallet already provides to`,
  };
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('interest rate')) return {
    core: `Deposit $${capital} of USDC as margin on ${name} and open one small hedged position`,
    second: `Roll or resize the hedge once a week so the account keeps a live trading record without directional risk`,
  };
  if (c.includes('curator') || c.includes('allocator') || c.includes('indexes')) return {
    core: `Deposit $${capital} into a ${name} vault on ${chain} and keep the vault shares in the wallet`,
    second: `Move a small part of the position between two of ${name}'s vaults once a month, so the wallet follows the curator's allocations`,
  };
  if (c.includes('rwa') || c.includes('stablecoin') || c.includes('dual-token')) return {
    core: `Mint or deposit $${capital} of the protocol's yield-bearing asset through ${name} on ${chain} and hold it`,
    second: `Redeem a small slice and mint again once a month, so the wallet shows both directions of the asset's flow`,
  };
  if (c.includes('basis') || c.includes('leveraged')) return {
    core: `Open the protocol's base position with $${capital} through ${name} on ${chain} and keep it funded`,
    second: `Rebalance the position once a week to the size the protocol's own page recommends`,
  };
  if (c.includes('prediction')) return {
    core: `Fund $${capital} on ${name} and take one position in a liquid market`,
    second: `Settle or roll the position when its market closes and take the next one, keeping a continuous record`,
  };
  if (c.includes('restak') || c.includes('staking')) return {
    core: `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt token`,
    second: `Claim and restake the rewards once a month so the position compounds in the same wallet`,
  };
  if (c.includes('insurance')) return {
    core: `Buy $${capital} of cover from ${name} on ${chain} and keep the policy for its full term`,
    second: `Renew the cover when it lapses, or move it to the pool the protocol is currently promoting`,
  };
  if (c.includes('chain')) return {
    core: `Bridge $${capital} of USDC to ${chain} and make the wallet's first transactions in ${name}'s own apps`,
    second: `Use one native app on ${chain} each week (a swap or a deposit), so the wallet reads as an early user of the chain`,
  };
  return {
    core: `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open`,
    second: `Make one more qualifying action each week in ${name}'s own interface, such as a deposit, a swap or a vote`,
  };
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time, all derived from the
 * protocol's own record (category, first chain, TVL, age, 7-day momentum) — never a hand-written
 * list of names. A falling TVL sizes the position down in step 2 and says so.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const gas = gasOf(chain);
  const capital = capitalFor(p);
  const weeks = holdWeeksFor(age);
  const { core, second } = actionsFor(p, capital, chain);
  const falling = p.change_7d !== null && p.change_7d <= -25;
  const coreText = falling
    ? `${core}. Size down: the protocol's TVL fell ${Math.abs(p.change_7d!).toFixed(0)}% in the last 7 days, so start at half size and add only if it stabilises`
    : core;
  return [
    {
      text: `Open a fresh wallet that holds only the funds you plan to farm ${p.name} with, and keep its seed phrase offline`,
      cost: `under ${money(gas * 2)} of gas for its first transactions`,
      time: '10 minutes',
    },
    {
      text: coreText,
      cost: `$${capital} of capital and about ${money(gas * 2)} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: second,
      cost: `about ${money(gas * 2)} of gas each time`,
      time: '10 minutes, then weekly',
    },
    {
      text: `Stay active for at least ${weeks} weeks, repeating one qualifying action a week, so the activity spans more than one snapshot of the protocol's records`,
      cost: `about ${money(gas * 2)} of gas a week, ${money(gas * 2 * weeks)} over the window, with the $${capital} still in the position`,
      time: `${weeks} weeks`,
    },
    {
      text: `Check ${p.name}'s own points or rewards page from the link the protocol itself publishes, and claim only from that link; never pay a fee to claim`,
      cost: 'nothing to check; a claim fee is a scam sign',
      time: '10 minutes',
    },
    {
      text: `Keep a farm log (wallet, dates, every transaction) and unwind the position if no token or points programme is announced by the end of the window`,
      cost: `about ${money(gas * 2)} of gas to exit`,
      time: '15 minutes',
    },
  ];
}

/** A step as one board string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text}. Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

// ---------------------------------------------------------------------------
// The board, the bootstrap rank ranges, and the dashboard's dataset.
// ---------------------------------------------------------------------------

/** One row of board.json: the ranked board's row, with the model's working shown as extra keys. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: null;
  listed_at: string | null;
  gecko_id: null;
  symbol: null;
  token_status: 'pre-token';
  watchlist: boolean;
  age_days: number | null;
  /** The ranking claim: implied value x launch odds, whole dollars. */
  implied_value_usd: number;
  /** The comps curve's implied market value before the odds are applied. */
  fdv_implied_usd: number;
  launch_odds: number;
  cohort: { bucket: string; n: number; with_token: number };
  rank_p10: number;
  rank_p90: number;
  farm_steps: string[];
}

/** A live peer shown in a detail view: a protocol of the same category whose token trades. */
export interface Peer {
  name: string;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

/** The dashboard's view of one row: the board row plus its farm plan as steps and its live peers. */
export interface RadarRow extends Omit<BoardRow, 'farm_steps'> {
  farm_steps: FarmStep[];
  peers: Peer[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
  multiple: number | null;
}

/** Everything the dashboard renders, from the snapshot. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: {
    value: ValueFit;
    odds: { n: number; global_rate: number; loo_brier: number; loo_log_loss: number; base_brier: number; base_log_loss: number; auc: number; buckets: CohortBucket[] };
    bootstrap_runs: number;
  };
  counts: {
    protocols: number;
    watchlist: number;
    board: number;
    live: number;
    live_no_mcap: number;
    excluded: Record<string, number>;
  };
  rows: RadarRow[];
  live: LiveRow[];
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A deterministic PRNG (mulberry32): the bootstrap must write the same bytes on both runs. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BOOTSTRAP_RUNS = 200;

/**
 * Rank ranges by bootstrap: resample the value fit set and the odds cohort with replacement,
 * refit both models, re-score the board and record where each protocol lands. The 10th and 90th
 * percentile ranks are the board's honest error bars.
 */
function rankRanges(
  snapshot: Snapshot,
  scored: { p: SnapshotProtocol; age: number | null }[],
): Map<string, { p10: number; p90: number }> {
  const fitSet = valueFitSet(snapshot);
  const cohort = oddsCohort(snapshot);
  const cohortRows = cohort.map((p) => ({ age: ageDays(snapshot.as_of, p.listed_at)!, category: p.category, token: hasToken(p) }));
  const rand = mulberry32(20261114);
  const seen = new Map<string, number[]>();
  for (const s of scored) seen.set(s.p.slug, []);
  for (let run = 0; run < BOOTSTRAP_RUNS; run++) {
    const fitSample = fitSet.map(() => fitSet[Math.floor(rand() * fitSet.length)]!);
    const fit = fitValueModelLite(fitSample);
    const cohortSample = cohortRows.map(() => cohortRows[Math.floor(rand() * cohortRows.length)]!);
    const counts = countCohort(cohortSample);
    const evs = scored.map((s) => ({
      slug: s.p.slug,
      ev: impliedFdv(fit, s.p.tvl_usd) * rateFromCounts(counts, s.age, s.p.category),
      fdv: impliedFdv(fit, s.p.tvl_usd),
    }));
    evs.sort((a, b) => b.ev - a.ev || b.fdv - a.fdv || (a.slug < b.slug ? -1 : 1));
    evs.forEach((e, i) => seen.get(e.slug)!.push(i + 1));
  }
  const out = new Map<string, { p10: number; p90: number }>();
  for (const [slug, ranks] of seen) {
    const sorted = [...ranks].sort((a, b) => a - b);
    out.set(slug, {
      p10: sorted[Math.floor(0.1 * sorted.length)]!,
      p90: sorted[Math.min(sorted.length - 1, Math.floor(0.9 * sorted.length))]!,
    });
  }
  return out;
}

/** The curve fit without its leave-one-out report: the bootstrap refits this, 200 times. */
function fitValueModelLite(fitSet: SnapshotProtocol[]): ValueFit {
  const xs = fitSet.map((p) => Math.log(p.tvl_usd));
  const ys = fitSet.map((p) => Math.log(p.mcap_usd!));
  const { intercept, slope } = ols(xs, ys);
  return { n: fitSet.length, intercept, slope, loo_median_factor: 0, baseline_multiple_factor: 0, baseline_category_factor: 0, median_multiple: 0 };
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const valueFit = fitValueModel(valueFitSet(snapshot));
  const odds = fitOddsModel(snapshot);
  const watch = new Set(snapshot.watchlist);
  const chosen = snapshot.protocols.filter(isRankable);
  const scored = chosen.map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const fdv = impliedFdv(valueFit, p.tvl_usd);
    const o = launchOdds(odds, age, p.category);
    return { p, age, fdv, odds: o, ev: Math.max(1, Math.round(fdv * o)) };
  });
  scored.sort((a, b) => b.ev - a.ev || b.fdv - a.fdv || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  const ranges = rankRanges(snapshot, scored);
  const fitSet = valueFitSet(snapshot);
  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: null,
    listed_at: s.p.listed_at,
    gecko_id: null,
    symbol: null,
    token_status: 'pre-token',
    watchlist: watch.has(s.p.slug),
    age_days: s.age,
    implied_value_usd: s.ev,
    fdv_implied_usd: s.fdv,
    launch_odds: round4(s.odds),
    cohort: cohortCell(odds, s.age, s.p.category),
    rank_p10: ranges.get(s.p.slug)!.p10,
    rank_p90: ranges.get(s.p.slug)!.p90,
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
  // Live peers for each row's detail view: the same category's trading protocols nearest in TVL.
  const rows: RadarRow[] = board.map((row) => {
    const peers = fitSet
      .filter((q) => q.category === row.category)
      .sort((a, b) => Math.abs(Math.log(a.tvl_usd) - Math.log(row.tvl_usd)) - Math.abs(Math.log(b.tvl_usd) - Math.log(row.tvl_usd)))
      .slice(0, 3)
      .map((q) => ({ name: q.name, tvl_usd: q.tvl_usd, mcap_usd: q.mcap_usd!, multiple: round4(q.mcap_usd! / q.tvl_usd) }));
    const { farm_steps: _steps, ...rest } = row;
    return { ...rest, farm_steps: farmSteps(rowAsProtocol(snapshot, row.slug), row.age_days), peers };
  });
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || (a.slug < b.slug ? -1 : 1))
    .slice(0, 48)
    .map((p) => ({
      slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!, change_7d: p.change_7d, multiple: p.tvl_usd > 0 ? round4(p.mcap_usd! / p.tvl_usd) : null,
    }));
  const excluded: Record<string, number> = {};
  let liveNoMcap = 0;
  for (const p of snapshot.protocols) {
    if (!isPreToken(p) && (p.mcap_usd === null || p.mcap_usd <= 0)) liveNoMcap++;
    const reason = exclusionReason(p);
    if (reason !== null && reason !== 'token already trades') excluded[reason] = (excluded[reason] ?? 0) + 1;
  }
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model: {
      value: valueFit,
      odds: {
        n: odds.n, global_rate: round4(odds.global_rate), loo_brier: round4(odds.loo_brier),
        loo_log_loss: round4(odds.loo_log_loss), base_brier: round4(odds.base_brier),
        base_log_loss: round4(odds.base_log_loss), auc: round4(odds.auc), buckets: odds.buckets,
      },
      bootstrap_runs: BOOTSTRAP_RUNS,
    },
    counts: {
      protocols: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      board: board.length,
      live: snapshot.protocols.filter((p) => !isPreToken(p)).length,
      live_no_mcap: liveNoMcap,
      excluded,
    },
    rows,
    live,
  };
  return { board, radar };
}

/** A board row's snapshot record, for rebuilding its farm plan as steps. */
function rowAsProtocol(snapshot: Snapshot, slug: string): SnapshotProtocol {
  return snapshot.protocols.find((p) => p.slug === slug)!;
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not an object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, values and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) return 'all rows share one implied value';
  const protoSlugs = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) {
    if (!protoSlugs.has(r.slug)) return `${r.slug} is not in the snapshot`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
