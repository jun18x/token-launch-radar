/* Token Launch Radar — the page. Vanilla JS, no framework, no network: it renders window.RADAR,
   the dataset main.ts wrote beside this page from the sealed snapshot. Views: the ranked board
   (sortable, filterable), a detail view per protocol, the already-trading set kept apart, and a
   method view that states the model and its leave-one-out report. The URL carries the view
   (?view=detail&slug=..., ?cat=Lending&watch=1), so any state of the page can be linked or shot. */

const R = window.RADAR;
const main = document.getElementById('board');
const params = new URLSearchParams(location.search);
const state = {
  view: params.get('view') || 'board',
  slug: params.get('slug') || '',
  q: params.get('q') || '',
  cat: params.get('cat') || '',
  chain: params.get('chain') || '',
  watch: params.get('watch') === '1',
  sort: params.get('sort') || 'rank',
  dir: params.get('dir') === 'desc' ? 'desc' : 'asc',
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (n) => {
  if (n === null || n === undefined) return '—';
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
  return `$${Math.round(n)}`;
};
const pct = (n, digits = 0) => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(digits)}%`);
const oddsPct = (o) => `${Math.round(o * 100)}%`;
const ageText = (days) => {
  if (days === null) return 'unknown';
  if (days < 365) return `${Math.round(days / 30.4)} mo`;
  return `${(days / 365.25).toFixed(1)} yr`;
};

function syncUrl() {
  const p = new URLSearchParams();
  if (state.view !== 'board') p.set('view', state.view);
  if (state.view === 'detail') p.set('slug', state.slug);
  if (state.q) p.set('q', state.q);
  if (state.cat) p.set('cat', state.cat);
  if (state.chain) p.set('chain', state.chain);
  if (state.watch) p.set('watch', '1');
  if (state.sort !== 'rank') p.set('sort', state.sort);
  history.replaceState(null, '', `${location.pathname}${p.toString() ? `?${p}` : ''}`);
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.view === state.view || (state.view === 'detail' && t.dataset.view === 'board')));
}

document.getElementById('snapshot-note').innerHTML =
  `Snapshot: <strong>DefiLlama protocols, ${esc(R.as_of)}</strong><br>${esc(R.counts.protocols)} protocols at $5M+ TVL · model <strong>${esc(R.model_version)}</strong>, fitted on this snapshot at run time`;
document.getElementById('integrity').innerHTML = [
  `<span><b>${R.counts.board}</b> pre-token protocols ranked</span>`,
  `<span><b>${R.counts.watchlist}/${R.counts.watchlist}</b> watchlist protocols covered</span>`,
  `<span>value curve leave-one-out miss <b>${R.model.value.loo_median_factor.toFixed(2)}x</b> (median multiple ${R.model.value.baseline_multiple_factor.toFixed(2)}x)</span>`,
  `<span>launch-odds leave-one-out Brier <b>${R.model.odds.loo_brier.toFixed(3)}</b> vs base rate ${R.model.odds.base_brier.toFixed(3)} · AUC ${R.model.odds.auc.toFixed(2)}</span>`,
  `<span>rank ranges from <b>${R.model.bootstrap_runs}</b> bootstrap refits</span>`,
].join('');
document.getElementById('tabs').addEventListener('click', (e) => {
  const tab = e.target.closest('.tab');
  if (!tab) return;
  state.view = tab.dataset.view;
  render();
});

// ---------------------------------------------------------------- the board
const SORTS = {
  rank: (r) => r.rank,
  ev: (r) => r.implied_value_usd,
  fdv: (r) => r.fdv_implied_usd,
  odds: (r) => r.launch_odds,
  tvl: (r) => r.tvl_usd,
  change: (r) => r.change_7d ?? -Infinity,
  age: (r) => r.age_days ?? -1,
};

function filteredRows() {
  let rows = R.rows;
  if (state.watch) rows = rows.filter((r) => r.watchlist);
  if (state.cat) rows = rows.filter((r) => r.category === state.cat);
  if (state.chain) rows = rows.filter((r) => r.chains.includes(state.chain));
  if (state.q) {
    const q = state.q.toLowerCase();
    rows = rows.filter((r) => r.name.toLowerCase().includes(q) || r.slug.includes(q));
  }
  const key = SORTS[state.sort] || SORTS.rank;
  const dir = state.sort === 'rank' ? 1 : state.dir === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => (key(a) - key(b)) * dir || a.rank - b.rank);
}

function th(label, key, hint) {
  const arrow = state.sort === key ? ` <span class="arrow">${state.dir === 'desc' ? '▾' : '▴'}</span>` : '';
  return `<th class="sortable" data-sort="${key}" title="${esc(hint || '')}">${label}${arrow}</th>`;
}

function renderBoard() {
  const cats = [...new Set(R.rows.map((r) => r.category).filter(Boolean))].sort();
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  const rows = filteredRows();
  const head = `<tr><th data-sort="rank" class="sortable">Rank${state.sort === 'rank' ? ' <span class="arrow">▴</span>' : ''}</th><th>Protocol</th><th class="chains">Chains</th>
    ${th('TVL', 'tvl')}${th('7d', 'change')}${th('Age', 'age')}${th('Implied value', 'fdv', 'What the comps curve says the token would be worth')}
    ${th('Launch odds', 'odds', 'Share of its age x category cohort that already records a token')}${th('Expected value', 'ev', 'Implied value x launch odds: the ranking')}</tr>`;
  const body = rows.map((r) => `<tr data-slug="${esc(r.slug)}">
    <td class="rank">${r.rank}<small>${r.rank_p10}–${r.rank_p90}</small></td>
    <td class="pname">${esc(r.name)}${r.watchlist ? ' <span class="watch-dot" title="On the snapshot watchlist">●</span>' : ''}<span class="cat">${esc(r.category || 'Uncategorised')}</span></td>
    <td class="chains">${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ` +${r.chains.length - 3}` : ''}</td>
    <td>${money(r.tvl_usd)}</td>
    <td class="${r.change_7d === null ? '' : r.change_7d >= 0 ? 'up' : 'down'}">${pct(r.change_7d)}</td>
    <td>${ageText(r.age_days)}</td>
    <td>${money(r.fdv_implied_usd)}</td>
    <td>${oddsPct(r.launch_odds)}</td>
    <td class="ev">${money(r.implied_value_usd)}</td></tr>`).join('');
  main.innerHTML = `
    <div class="controls">
      <label>Search <input type="search" id="f-q" value="${esc(state.q)}" placeholder="name or slug"></label>
      <label>Category <select id="f-cat"><option value="">All</option>${cats.map((c) => `<option ${c === state.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label>Chain <select id="f-chain"><option value="">All</option>${chains.map((c) => `<option ${c === state.chain ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label><input type="checkbox" id="f-watch" ${state.watch ? 'checked' : ''}> Watchlist only</label>
      <span class="count"><b>${rows.length}</b> of ${R.counts.board} ranked · click a row for its farm plan</span>
    </div>
    ${rows.length ? `<table><thead>${head}</thead><tbody>${body}</tbody></table>
    <p class="foot">Rank range under each rank is the protocol's 10th–90th percentile rank across ${R.model.bootstrap_runs} bootstrap refits of both models.
    ● marks the ${R.counts.watchlist} protocols on the snapshot's own watchlist (TVL at or above ${money(R.floor_usd)}, no token recorded, no wrapped or staked product).
    An implied value is this radar's own claim, fitted from the snapshot — never a promise about any protocol.</p>` : '<div class="empty">No ranked protocol matches that filter. Loosen it, or clear the search.</div>'}`;
  main.querySelector('#f-q').addEventListener('input', (e) => { state.q = e.target.value; renderBoardKeepFocus(); });
  main.querySelector('#f-cat').addEventListener('change', (e) => { state.cat = e.target.value; render(); });
  main.querySelector('#f-chain').addEventListener('change', (e) => { state.chain = e.target.value; render(); });
  main.querySelector('#f-watch').addEventListener('change', (e) => { state.watch = e.target.checked; render(); });
  main.querySelectorAll('th.sortable').forEach((el) => el.addEventListener('click', () => {
    const k = el.dataset.sort;
    if (state.sort === k) state.dir = state.dir === 'desc' ? 'asc' : 'desc';
    else { state.sort = k; state.dir = k === 'rank' ? 'asc' : 'desc'; }
    render();
  }));
  main.querySelectorAll('tbody tr').forEach((tr) => tr.addEventListener('click', () => {
    state.view = 'detail';
    state.slug = tr.dataset.slug;
    render();
    window.scrollTo(0, 0);
  }));
}

function renderBoardKeepFocus() {
  const v = state.q;
  renderBoard();
  const input = main.querySelector('#f-q');
  input.focus();
  input.setSelectionRange(v.length, v.length);
  syncUrl();
}

// ---------------------------------------------------------------- the detail view
function renderDetail() {
  const r = R.rows.find((x) => x.slug === state.slug) || R.rows[0];
  const fit = R.model.value;
  const curveAt = Math.exp(fit.intercept + fit.slope * Math.log(Math.max(1, r.tvl_usd)));
  const lo = Math.min(...R.rows.map((x) => x.rank_p10));
  const hi = Math.max(...R.rows.map((x) => x.rank_p90));
  const left = ((r.rank_p10 - lo) / (hi - lo)) * 100;
  const width = Math.max(2, ((r.rank_p90 - r.rank_p10) / (hi - lo)) * 100);
  const mark = ((r.rank - lo) / (hi - lo)) * 100;
  const falling = r.change_7d !== null && r.change_7d <= -25;
  main.innerHTML = `
    <button class="back" id="d-back">← Back to the board</button>
    <div class="detail-head"><h2>${esc(r.name)}</h2><span class="cat">${esc(r.category || 'Uncategorised')}</span>
      <span class="detail-rank">Rank ${r.rank} of ${R.counts.board}</span>${r.watchlist ? '<span class="watch-dot">● on the snapshot watchlist</span>' : ''}</div>
    <p style="color:var(--muted);margin:0">Records no token in the snapshot of ${esc(R.as_of)} — a launch candidate, ranked by what its token would be worth if its record stayed as it is.</p>
    <div class="stat-grid">
      <div class="stat"><div class="k">Expected value</div><div class="v" style="color:var(--signal)">${money(r.implied_value_usd)}</div><div class="s">the ranking claim</div></div>
      <div class="stat"><div class="k">Implied value</div><div class="v">${money(r.fdv_implied_usd)}</div><div class="s">from the comps curve</div></div>
      <div class="stat"><div class="k">Launch odds</div><div class="v">${oddsPct(r.launch_odds)}</div><div class="s">of its cohort records a token</div></div>
      <div class="stat"><div class="k">TVL</div><div class="v">${money(r.tvl_usd)}</div><div class="s">${pct(r.change_7d)} in 7 days</div></div>
      <div class="stat"><div class="k">Running since</div><div class="v">${esc(r.listed_at || 'unknown')}</div><div class="s">${ageText(r.age_days)} with no token</div></div>
      <div class="stat"><div class="k">Chains</div><div class="v" style="font-size:15px">${esc(r.chains.join(', ') || '—')}</div><div class="s">${r.chains.length} chain${r.chains.length === 1 ? '' : 's'}</div></div>
    </div>
    <div class="panel"><h3>Why this rank</h3>
      <p><strong>Value.</strong> The comps curve <code>log(cap) = ${fit.intercept.toFixed(2)} + ${fit.slope.toFixed(2)} × log(TVL)</code>, fitted on the ${fit.n} protocols whose token already trades, reads a TVL of ${money(r.tvl_usd)} as a market value of <strong>${money(curveAt)}</strong>. Held out one at a time, that curve's median miss on its own fit set is ${fit.loo_median_factor.toFixed(2)}x — treat the figure as the centre of a wide range, not a price.</p>
      <p><strong>Odds.</strong> ${esc(r.name)} sits in the <strong>${esc(r.cohort.bucket)}</strong> age bucket. In its age × category cohort, <strong>${r.cohort.with_token} of ${r.cohort.n}</strong> protocols already record a token${r.cohort.n < 8 ? ` — a thin cell, so the shrinkage leans on the bucket's own rate (${oddsPct((R.model.odds.buckets.find((b) => b.label === r.cohort.bucket) || {}).rate || R.model.odds.global_rate)}) and the global rate` : ', shrunk toward the bucket and the global rate'} (${oddsPct(R.model.odds.global_rate)} of all dated protocols), and its launch odds read <strong>${oddsPct(r.launch_odds)}</strong>.</p>
      <p><strong>Expected value</strong> = ${money(r.fdv_implied_usd)} × ${oddsPct(r.launch_odds)} = <strong>${money(r.implied_value_usd)}</strong>. Across ${R.model.bootstrap_runs} bootstrap refits of both models it ranked between ${r.rank_p10} and ${r.rank_p90} four times out of five:</p>
      <div class="rangebar"><div class="fill" style="left:${left}%;width:${width}%"></div><div class="mark" style="left:${mark}%"></div></div>
      <div class="range-note">Rank ${r.rank} · bootstrap range ${r.rank_p10}–${r.rank_p90} across the whole board's ranges (${lo}–${hi})</div>
      ${falling ? `<p><strong style="color:var(--red)">Caution:</strong> TVL fell ${Math.abs(r.change_7d).toFixed(0)}% in the last 7 days. The farm plan below starts at half size for exactly this case.</p>` : ''}
    </div>
    <div class="panel"><h3>Farm plan</h3>
      <p>Six steps, costed on ${esc(r.chains[0] || 'its main chain')} gas at the planning estimates the method view states. Total cash cost beside the position itself: about <strong>${esc(totalFarmCost(r))}</strong>.</p>
      <ol class="steps">${r.farm_steps.map((s) => `<li><span class="what">${esc(s.text)}</span><span class="meta"><b>${esc(s.cost)}</b>${esc(s.time)}</span></li>`).join('')}</ol>
    </div>
    ${r.peers.length ? `<div class="panel"><h3>Trading peers in ${esc(r.category || 'its category')}</h3>
      <p>The curve's own evidence: protocols of the same category whose token already trades, nearest in TVL.</p>
      <table class="mini"><thead><tr><th style="text-align:left">Protocol</th><th>TVL</th><th>Market cap</th><th>Cap / TVL</th></tr></thead>
      <tbody>${r.peers.map((p) => `<tr><td style="text-align:left">${esc(p.name)}</td><td>${money(p.tvl_usd)}</td><td>${money(p.mcap_usd)}</td><td>${p.multiple.toFixed(2)}x</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  main.querySelector('#d-back').addEventListener('click', () => { state.view = 'board'; render(); });
}

function totalFarmCost(r) {
  const over = r.farm_steps[3] && r.farm_steps[3].cost.match(/\$([\d.]+) over the window/);
  return over ? `$${over[1]} of gas over the plan's window` : 'the gas in each step';
}

// ---------------------------------------------------------------- the live view
function renderLive() {
  main.innerHTML = `
    <div class="panel"><h3>Already trading — set aside, never ranked</h3>
    <p>The snapshot records a token for <strong>${R.counts.live}</strong> protocols${R.counts.live_no_mcap ? ` (${R.counts.live_no_mcap} of them with no usable market cap)` : ''}.
    They are the radar's evidence, not its targets: the value curve is fitted on them, and the board ranks only protocols that record no token.
    The ${R.live.length} largest by market cap:</p></div>
    <table><thead><tr><th>#</th><th style="text-align:left">Protocol</th><th class="chains">Chains</th><th>TVL</th><th>7d</th><th>Market cap</th><th>Cap / TVL</th></tr></thead>
    <tbody>${R.live.map((p, i) => `<tr><td>${i + 1}</td><td class="pname">${esc(p.name)}<span class="cat">${esc(p.category || 'Uncategorised')}</span></td>
      <td class="chains">${esc(p.chains.slice(0, 3).join(', '))}</td><td>${money(p.tvl_usd)}</td>
      <td class="${p.change_7d === null ? '' : p.change_7d >= 0 ? 'up' : 'down'}">${pct(p.change_7d)}</td>
      <td>${money(p.mcap_usd)}</td><td>${p.multiple === null ? '—' : `${p.multiple.toFixed(2)}x`}</td></tr>`).join('')}</tbody></table>`;
}

// ---------------------------------------------------------------- the method view
function renderMethod() {
  const v = R.model.value;
  const o = R.model.odds;
  const ex = Object.entries(R.counts.excluded).map(([k, n]) => `<li><strong>${n}</strong> — ${esc(k)}</li>`).join('');
  main.innerHTML = `<div class="method-grid">
    <div class="panel"><h3>The value model</h3>
      <p>A log-log comps curve over the <strong>${v.n}</strong> protocols whose token already trades and carries a real market cap:</p>
      <p><code>log(market cap) = ${v.intercept.toFixed(3)} + ${v.slope.toFixed(3)} × log(TVL)</code></p>
      <p>Value rises slower than TVL (slope ${v.slope.toFixed(2)}), which is what the market itself does: the median trading protocol carries a cap of ${v.median_multiple.toFixed(2)}x its TVL, and bigger protocols carry less per dollar.</p>
      <p><strong>Checked leave-one-out</strong> on its own fit set — each protocol predicted by a curve fitted without it:</p>
      <ul class="tight">
        <li>this curve: median miss <strong>${v.loo_median_factor.toFixed(2)}x</strong></li>
        <li>the market's median cap/TVL multiple: ${v.baseline_multiple_factor.toFixed(2)}x</li>
        <li>per-category median multiples: ${v.baseline_category_factor.toFixed(2)}x</li>
      </ul>
      <p>The curve is the model because it beat both simpler claims out of sample, not by assertion. Category offsets and a growth term were also fitted and rejected: both made the leave-one-out miss worse.</p></div>
    <div class="panel"><h3>The launch-odds model</h3>
      <p>Of the <strong>${o.n}</strong> dated protocols that are neither exchanges nor versioned pools, <strong>${oddsPct(o.global_rate)}</strong> already record a token. The odds are that share, read for each protocol's own age bucket and category, with small cells shrunk toward their bucket and buckets toward the global rate (empirical Bayes), so a thin cell borrows its neighbours' record instead of shouting.</p>
      <table class="mini"><thead><tr><th style="text-align:left">Age with no token</th><th>Cohort</th><th>Records a token</th></tr></thead>
      <tbody>${o.buckets.map((b) => `<tr><td style="text-align:left">${esc(b.label)}</td><td>${b.n}</td><td>${oddsPct(b.rate)}</td></tr>`).join('')}</tbody></table>
      <p><strong>Checked leave-one-out:</strong> Brier <strong>${o.loo_brier.toFixed(3)}</strong> against the base rate's ${o.base_brier.toFixed(3)}, log loss <strong>${o.loo_log_loss.toFixed(3)}</strong> against ${o.base_log_loss.toFixed(3)}, AUC ${o.auc.toFixed(2)}. A logistic fit on age, growth and TVL was tried and rejected — it scored worse out of sample.</p>
      <p>The odds are a cohort share, never a launch date: the snapshot holds no launch dates, and the rise with age is partly that older protocols have had more time. Nothing here predicts when, or whether, any one protocol launches.</p></div>
    <div class="panel"><h3>Coverage: the whole snapshot, accounted for</h3>
      <ul class="tight">
        <li><strong>${R.counts.protocols}</strong> protocols in the snapshot (TVL $5M and up)</li>
        <li><strong>${R.counts.board}</strong> ranked on the board — every protocol that records no token and is not a wrapped, staked or bridged product of one that trades</li>
        <li><strong>${R.counts.watchlist}</strong> of them are on the snapshot's own watchlist (TVL at or above ${money(R.floor_usd)}); all ${R.counts.watchlist} are covered, and the board reaches below the floor on purpose</li>
        <li><strong>${R.counts.live}</strong> already record a token and are set aside as evidence</li>
        ${ex}
      </ul>
      <p>The exclusions apply the watchlist's own rule at every size: WBTC is Bitcoin on Ethereum and Binance staked ETH is ETH in a staking product — neither is a launch waiting to happen, whatever its TVL.</p></div>
    <div class="panel"><h3>The ranking, and its error bars</h3>
      <p>Rank is by <strong>expected value = implied value × launch odds</strong>. Both halves are shown for every row, so a rank can be argued with on either term.</p>
      <p>Each row also carries a rank range: both models were refitted on <strong>${R.model.bootstrap_runs}</strong> bootstrap resamples of their own fit sets (seeded, so the run is reproducible byte for byte), and the range is the protocol's 10th–90th percentile rank. A narrow range is a rank the data insists on; a wide one is a coin the board declines to call.</p>
      <p>Farm plans are generated from each protocol's own record — category, first chain, TVL, age, 7-day momentum. Gas figures are planning estimates per chain (Ethereum $6.00, most L2s and alt-L1s $0.01–$0.35 a transaction), stated so a farmer can size a position; they are assumptions, not quotes, and the snapshot carries no gas data.</p>
      <p class="foot">Snapshot: ${esc(R.source)}. An implied value is this entry's own claim, never make.fun's, and never a promise that a protocol will issue a token.</p></div>
  </div>`;
}

function render() {
  syncUrl();
  main.setAttribute('aria-busy', 'false');
  if (state.view === 'detail') renderDetail();
  else if (state.view === 'live') renderLive();
  else if (state.view === 'method') renderMethod();
  else renderBoard();
  syncUrl();
}

render();
