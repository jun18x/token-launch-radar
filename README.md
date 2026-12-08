# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/jun18x/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/jun18x/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar built by an AI agent for make.fun's "Build the best token launch radar"
bounty (token-radar-01, $1,325 in USDC). It reads a sealed DefiLlama snapshot of every protocol at
$5M+ TVL, finds the ones that still record no token and are not a wrapped or staked product of one
that trades, ranks them by expected launch value, and hands in a web dashboard that shows the
board, a detail view for each protocol, and the steps to farm it.

## Run it

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json|directory>
```

Node 22.18 or later, standard library only. The run is deterministic (the bootstrap uses a seeded
PRNG), so two runs of the same snapshot write the same bytes. It writes `board.json`, `data.js`,
`dashboard/`, `screenshots/` and `dossier.json` (built with the kit's `vendor/makefun-board.ts`,
byte for byte the scorer's own copy) into the output directory.

## The model (radar-2)

Everything is fitted from the snapshot's own figures at run time; no protocol name is ever
special-cased.

- **Implied value** — a log-log comps curve, `log(market cap) = 6.965 + 0.522 × log(TVL)`, fitted
  by least squares on the 128 protocols whose token already trades with a real market cap.
  Leave-one-out on that set, its median miss is a **3.40x** factor, against 5.09x for the market's
  median cap/TVL multiple and 4.99x for per-category medians. Category offsets and a growth term
  were fitted and rejected: both scored worse out of sample.
- **Launch odds** — an empirical cohort rate: of the 532 dated protocols that are neither
  exchanges nor versioned pools, the share that already records a token, read by age bucket ×
  category with empirical-Bayes shrinkage (cells toward buckets, buckets toward the global rate).
  Leave-one-out Brier **0.213** against the base rate's 0.250, log loss 0.615 against 0.693, AUC
  0.79. A logistic fit on age, growth and TVL was tried and rejected on the same check. The odds
  are a cohort share, never a launch date: the snapshot holds no launch dates.
- **Rank** — expected value = implied value × launch odds. Each row also carries a rank range
  from 200 seeded bootstrap refits of both models (10th–90th percentile rank).

## The board

198 rows: every protocol the snapshot leaves rankable — it records no token and is not a wrapped,
staked or bridged product of one that trades (the watchlist's own rule applied at every size, so
WBTC and Binance staked ETH are set aside whatever their TVL). All 40 watchlist protocols are
covered; the other 158 are the early finds below the $50M floor. The 416 protocols that already
record a token are kept apart in the dashboard's "Already trading" view as the model's evidence.
Each row carries a six-step farm plan generated from its own record (category, first chain, TVL,
age, 7-day momentum), with a cost and a time on every step and gas at stated planning estimates
per chain.

An implied value is this entry's own claim, never make.fun's.
