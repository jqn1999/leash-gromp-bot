'use strict';
// Rebirth v2 parameter tuner. Planning-phase tool; see README.md.
//   node tune.js                          grid + coordinate search, prints the best 5 parameter sets with metric tables
//   node tune.js --eval '{"costBase":1.07}'   full tables for one set (unspecified keys = the plan's v1 defaults)
//   node tune.js --eval '{}' --all-profiles   include the 3B/6B/15B guild variants in the tables
// Flags: --top K (default 5)  --ceiling X (max total bonus multiplier at n=25, default 3.5)  --no-refine
const M = require('./model_v2.js');
const { DEFAULTS, evaluate, bonusAt, norm } = M;

// ---- targets -----------------------------------------------------------------------------------------------------------
// Score = weighted sum of RELATIVE violations (0 inside a band; (distance outside the band) / (nearest band edge) outside),
// lower is better, 0 = every target met. A tiny pull toward band centres breaks ties between parameter sets that all meet every target.
const TARGETS = {
  // primary: a top guild member at 10B/day, scored under all three group-income models so a set cannot win by exploiting one model
  guildClimb:   { w: 10, profiles: ['guild10B/constant', 'guild10B/pooled', 'guild10B/ramp'], bands: [[1, 10, 85, 130], [11, 20, 70, 160]] }, // [fromN, toN, lo, hi] days
  guildPayback: { w: 6,  profiles: ['guild10B/constant', 'guild10B/pooled', 'guild10B/ramp'], bands: [[1, 10, 90, 240]] },                      // days
  // robustness to the income assumption: 6B and 15B constant-model guild members, loose bands, low weight
  guildLow:     { w: 1.5, profiles: ['guild6B/constant'],  bands: [[1, 10, 100, 260]] },
  guildHigh:    { w: 1.5, profiles: ['guild15B/constant'], bands: [[1, 10, 55, 150]] },
  // solo / casual / merc: climb relative to their own first climb must not exceed 2x the 10B guild member's same ratio (n = 2..10)
  relPunish:    { w: 4, profiles: ['solo', 'casual', 'merc4B'], vs: 'guild10B/constant', maxRatio: 2, fromN: 2, toN: 10 },
  // inflation ceiling on (1 + bonus) at n = 25
  inflation:    { w: 8, n: 25, ceiling: 3.5 },
  // repeat-rebirth exploit: 10 back-to-back rebirths by the 10B guild profile must take at least this many days (each model)
  exploit:      { w: 8, profiles: ['guild10B/constant', 'guild10B/pooled', 'guild10B/ramp'], n: 10, minDays: 600 },
  centerPull:   0.02
};
const SCORE_PROFILES = [...new Set([...TARGETS.guildClimb.profiles, ...TARGETS.guildLow.profiles, ...TARGETS.guildHigh.profiles, ...TARGETS.relPunish.profiles, 'guild10B/constant'])];

function bandViol(x, lo, hi) {
  if (!Number.isFinite(x)) return 10;                // never paid back / diverged
  if (x < lo) return (lo - x) / lo;
  if (x > hi) return (x - hi) / hi;
  return 0;
}
const centerDev = (x, lo, hi) => Number.isFinite(x) && x > 0 ? Math.abs(Math.log(x / Math.sqrt(lo * hi))) : 5;

function score(params, ceiling) {
  const P = norm(params);
  const ev = evaluate(P, { N: 20, profiles: SCORE_PROFILES });
  const br = {};   // breakdown per component
  const add = (k, v) => { br[k] = (br[k] || 0) + v; };
  for (const [k, field] of [['guildClimb', 'climb'], ['guildPayback', 'payback'], ['guildLow', 'climb'], ['guildHigh', 'climb']]) {
    const T = TARGETS[k];
    for (const name of T.profiles) for (const [a, b, lo, hi] of T.bands) for (let n = a; n <= b; n++) {
      const x = ev[name].rows[n - 1][field];
      add(k, T.w * bandViol(x, lo, hi) + TARGETS.centerPull * centerDev(x, lo, hi));
    }
  }
  {
    const T = TARGETS.relPunish;
    for (const name of T.profiles) for (let n = T.fromN; n <= T.toN; n++) {
      const r = ev[name].rows[n - 1].rel1 / ev[T.vs].rows[n - 1].rel1;
      if (r > T.maxRatio) add('relPunish', T.w * (r / T.maxRatio - 1));
    }
  }
  {
    const mult = 1 + bonusAt(TARGETS.inflation.n, P), cap = ceiling || TARGETS.inflation.ceiling;
    if (mult > cap) add('inflation', TARGETS.inflation.w * (mult / cap - 1));
  }
  {
    const T = TARGETS.exploit;
    for (const name of T.profiles) {
      const d = ev[name].rows[T.n - 1].cumDays;
      if (d < T.minDays) add('exploit', T.w * (T.minDays - d) / T.minDays);
    }
  }
  const total = Object.values(br).reduce((a, b) => a + b, 0);
  return { total, br };
}

// ---- printing ----------------------------------------------------------------------------------------------------------
const f0 = x => Number.isFinite(x) ? x.toFixed(0) : 'inf';
const pad = (s, w) => String(s).padStart(w);
function printTable(name, e, rowsWanted) {
  console.log(`  ${name}   (first climb from scratch, no sweet buffs: ${f0(e.firstClimbDays)} d)`);
  console.log('   n | bonus  cost x | climb d  rel1  rel0 | payback d | incMult cumMult | cumDays');
  for (const r of e.rows) {
    if (rowsWanted && !rowsWanted.includes(r.n)) continue;
    console.log(`  ${pad(r.n, 2)} | ${pad((r.bonus * 100).toFixed(0) + '%', 5)} ${pad(r.costMult.toFixed(2), 6)} | ${pad(f0(r.climb), 7)} ${pad(r.rel1.toFixed(2), 5)} ${pad(r.rel0.toFixed(2), 5)} | ${pad(f0(r.payback), 9)} | ${pad(r.incMult.toFixed(3), 7)} ${pad(r.cumMult.toFixed(2), 7)} | ${pad(f0(r.cumDays), 7)}`);
  }
}
function paramLine(P) {
  return Object.entries(P).filter(([k]) => k !== 'groupThrottleShare' || P.groupThrottleShare !== DEFAULTS.groupThrottleShare || true).map(([k, v]) => `${k}=${typeof v === 'number' ? +v.toFixed(4) : v}`).join(' ');
}
function exploitSummary(ev, P) {
  const lines = [];
  for (const name of Object.keys(ev)) {
    const r = ev[name].rows;
    if (!['guild10B/constant', 'guild10B/pooled', 'guild10B/ramp', 'merc4B', 'solo', 'casual'].includes(name)) continue;
    lines.push(`   ${name.padEnd(18)} 10 rebirths: ${pad(f0(r[9].cumDays), 6)} d, income x${r[9].cumMult.toFixed(2)} | 25 rebirths: ${pad(f0(r[24].cumDays), 6)} d, income x${r[24].cumMult.toFixed(2)}`);
  }
  console.log(`  Repeat-rebirth exploit (rebirth the instant eligible; eligibility = full re-max, so this is also honest back-to-back play):\n${lines.join('\n')}`);
  console.log(`  Inflation: total rebirth bonus after 25 rebirths = +${(bonusAt(25, P) * 100).toFixed(0)}% (x${(1 + bonusAt(25, P)).toFixed(2)} on stat income and, if bonusAppliesToGroup, group payouts)`);
}
function report(label, params, ceiling, { full = false, allProfiles = false } = {}) {
  const P = norm(params);
  const s = score(P, ceiling);
  console.log(`\n=== ${label} ===`);
  console.log(' params: ' + paramLine(P));
  console.log(` score: ${s.total.toFixed(3)}  (0 = every target met)  breakdown: ` + (Object.entries(s.br).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ') || 'none'));
  const names = allProfiles ? Object.keys(M.PROFILES) : M.KEY_PROFILES;
  const ev = evaluate(P, { N: 25, profiles: names });
  const rows = full ? null : [1, 2, 3, 5, 8, 10, 15, 20, 25];
  for (const name of names) {
    if (!full && !M.KEY_PROFILES.includes(name)) continue;
    printTable(name, ev[name], rows);
  }
  if (allProfiles) {
    console.log('  climb days by profile (n = 1 3 5 10 15 20 25)');
    for (const name of names) if (!M.KEY_PROFILES.includes(name)) console.log(`   ${name.padEnd(18)} ` + [1, 3, 5, 10, 15, 20, 25].map(n => pad(f0(ev[name].rows[n - 1].climb), 5)).join(' '));
  }
  exploitSummary(ev, P);
}

// ---- search ------------------------------------------------------------------------------------------------------------
const GRID = {
  bonusMode: ['additive', 'compound'],
  bonusFirst: [0.10, 0.15, 0.20, 0.30, 0.40],
  bonusStep: null,   // mode-dependent, filled below: additive = points per rebirth, compound = per-rebirth growth ratio of (1+bonus)
  bonusCap: [1.2, 1.7, 2.2],
  bonusTail: [0, 0.02, 0.03, 0.05],
  costBase: [1.02, 1.03, 1.05, 1.07, 1.10],
  recoveryFloor: [0.15, 0.25, 0.40],
  recoveryMode: ['multi', 'progress'],
  alpha: [0.3, 0.5, 0.8, 1.0]
};
const STEPS = { additive: [0.05, 0.08, 0.10, 0.15, 0.20], compound: [0.02, 0.04, 0.06, 0.08, 0.12] };
const REFINE = { bonusFirst: 0.025, bonusStep: 0.01, bonusCap: 0.1, bonusTail: 0.005, costBase: 0.005, recoveryFloor: 0.05, alpha: 0.1 };

function cartesian(grid) {
  const keys = Object.keys(grid);
  const out = [];
  (function rec(i, cur) {
    if (i === keys.length) { out.push({ ...cur }); return; }
    const vals = keys[i] === 'bonusStep' ? STEPS[cur.bonusMode] : grid[keys[i]];
    for (const v of vals) { cur[keys[i]] = v; rec(i + 1, cur); }
  })(0, {});
  return out;
}
function refine(start, ceiling) {
  let best = { ...start }, bs = score(best, ceiling).total;
  for (let sweep = 0; sweep < 12; sweep++) {
    let improved = false;
    for (const [k, d] of Object.entries(REFINE)) for (const sign of [1, -1]) {
      const cand = { ...best, [k]: Math.max(0, +(best[k] + sign * d).toFixed(4)) };
      if (k === 'costBase' && cand.costBase < 1) continue;
      const sc = score(cand, ceiling).total;
      if (sc < bs - 1e-9) { best = cand; bs = sc; improved = true; }
    }
    if (!improved) break;
  }
  return { params: best, total: bs };
}

function main() {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const ceiling = Number(opt('--ceiling', TARGETS.inflation.ceiling));
  const evalArg = opt('--eval', null);
  if (evalArg !== null) {
    let p; try { p = JSON.parse(evalArg); } catch (e) { console.error('--eval needs a JSON object of parameter overrides'); process.exit(2); }
    report('eval', p, ceiling, { full: true, allProfiles: args.includes('--all-profiles') });
    return;
  }
  const top = Number(opt('--top', 5));
  const t0 = Date.now();
  const cands = cartesian(GRID).map(g => ({ ...DEFAULTS, ...g }));
  const scored = cands.map(p => ({ params: p, total: score(p, ceiling).total })).sort((a, b) => a.total - b.total);
  console.log(`grid: ${cands.length} candidates scored in ${((Date.now() - t0) / 1000).toFixed(1)} s; ceiling x${ceiling} on (1+bonus) at n=25`);
  const q = (x, d) => Math.round(x / d);
  const sigOf = r => [r.params.bonusMode, r.params.recoveryMode, q(r.params.bonusFirst, 0.1), q(r.params.bonusStep, r.params.bonusMode === 'compound' ? 0.04 : 0.05), q(r.params.costBase, 0.02), q(r.params.recoveryFloor, 0.3)].join('|');
  // Take the best grid point of each distinct "family" (so the finalists are not five near-copies of one optimum), refine each, re-rank.
  const fam = new Set(), seeds = [];
  for (const r of scored) { const s = sigOf(r); if (!fam.has(s)) { fam.add(s); seeds.push(r); } if (seeds.length >= 14) break; }
  const finalists = args.includes('--no-refine') ? seeds : seeds.map(c => refine(c.params, ceiling));
  const seen = new Set(), best = [];
  for (const r of finalists.sort((a, b) => a.total - b.total)) {
    const s = sigOf(r); if (seen.has(s)) continue; seen.add(s); best.push(r);
    if (best.length >= top) break;
  }
  console.log(`\nplan v1 defaults, for reference:`);
  const v1 = score(DEFAULTS, ceiling);
  console.log(`  score ${v1.total.toFixed(3)}: ` + Object.entries(v1.br).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', '));
  best.forEach((b, i) => report(`BEST #${i + 1}`, b.params, ceiling));
}

module.exports = { TARGETS, score };
if (require.main === module) main();
