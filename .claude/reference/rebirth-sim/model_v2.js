'use strict';
// Rebirth v2 candidate-parameter evaluator. Planning-phase tool, reads live shop/regrade tables from src/utils/constants.js.
// Deterministic: expected values only (pity-adjusted expected regrade cost, same as rebirth_sim.js), no randomness.
//   node model_v2.js --selftest        sanity invariants
//   node model_v2.js --validate        reproduces the plan's section-5.1 table for 10B/day (see README)
// Used by tune.js. See README.md for the parameter meanings and the limits of the model.
const c = require('../../../src/utils/constants');

const byId = Object.fromEntries(c.shops.map(s => [s.shopId, s.items]));
function expAttempts(p0, inc) { let surv = 1, e = 0; for (let k = 0; ; k++) { const p = Math.min(1, p0 + k * inc); e += surv; surv *= (1 - p); if (p >= 1 || surv < 1e-12) break; } return e; }
const reg = tiers => tiers.map(t => ({ cost: t.cost * expAttempts(t.chance, t.failStackIncrease), inc: t.increase }));
const R = { work: reg(c.workRegradeTiers), passive: reg(c.passiveRegradeTiers), bank: reg(c.bankRegradeTiers) };

const YIELD = 1800;      // expected potatoes per /work as a multiple of the multiplier (same constant as rebirth_sim.js)
const STAT_EFF = 0.95;   // same poison/loss haircut rebirth_sim.js applies to /work
const MAX_WORK = 100 + 500;            // work shop max + work regrade max (raw multiplier of a maxed account, excluding sweet buffs)
const MAX_PASSIVE = 60e6 + 600e6;      // passive shop max + passive regrade max
const TOTAL_BASE = [...byId.workShop, ...byId.passiveIncomeShop, ...byId.bankShop, ...byId.starchShop].reduce((a, t) => a + t.cost, 0)
  + [...R.work, ...R.passive, ...R.bank].reduce((a, t) => a + t.cost, 0); // unscaled re-max bill, denominator for 'progress'

const DEFAULTS = {
  bonusFirst: 0.20,
  bonusStep: 0.15,
  bonusCap: 1.7,
  bonusTail: 0.03,
  bonusAppliesToGroup: true,
  bonusMode: 'additive',      // 'additive': +step points per rebirth (the plan). 'compound': (1+bonus) grows by x(1+step) per rebirth, so step is a per-rebirth growth ratio
  costBase: 1.05,
  recoveryFloor: 0.25,
  recoveryMode: 'multi',      // 'multi' | 'progress' | 'none'
  alpha: 0.5,                 // ramp-mode exponent: group income = G * powerRatio^alpha
  groupThrottleShare: 0.7     // pooled mode only: share of group income that sits behind the recovery factor (raids/bounties vs Tower/Spud Keep/World Boss)
};

function toNumber(x, d = 0) { const v = Number(x); return Number.isFinite(v) ? v : d; }
function norm(p) { return { ...DEFAULTS, ...(p || {}) }; }

// Total rebirth bonus (fraction, 0.2 = +20%) after n rebirths.
function bonusAt(n, P) {
  P = norm(P);
  if (n <= 0) return 0;
  if (P.bonusStep <= 0) return P.bonusFirst + P.bonusTail * (n - 1);
  const cap = Math.max(P.bonusCap, P.bonusFirst);
  if (P.bonusMode === 'compound') {
    const raw = (1 + P.bonusFirst) * Math.pow(1 + P.bonusStep, n - 1) - 1;
    if (raw <= cap) return raw;
    const nCap = 1 + Math.ceil(Math.log((1 + cap) / (1 + P.bonusFirst)) / Math.log(1 + P.bonusStep));
    return cap + P.bonusTail * Math.max(0, n - nCap);
  }
  const raw = P.bonusFirst + P.bonusStep * (n - 1);
  if (raw <= cap) return raw;
  const nCap = 1 + Math.ceil((cap - P.bonusFirst) / P.bonusStep);   // first rebirth whose uncapped bonus reaches the cap
  return cap + P.bonusTail * Math.max(0, n - nCap);
}
const costMultAt = (n, P) => Math.pow(norm(P).costBase, n);

// ---- profiles ----------------------------------------------------------------------------------------------------------
// group.kind: 'guild' (raid payouts, equal split), 'merc' (bounty/heist, per-tier reward x persistent rank multiplier,
// success depends on own power), 'none'. flat = Tower/Spud Keep style income independent of power, never throttled, never lifted by the bonus.
function makeProfiles() {
  const out = {};
  for (const G of [3e9, 6e9, 10e9, 15e9]) {
    for (const mode of ['constant', 'pooled', 'ramp']) {
      const name = `guild${G / 1e9}B/${mode}`;
      out[name] = { name, works: 440, sweetWork: 300, sweetPassive: 375e6, group: { kind: 'guild', G, mode }, flat: 0.1e9 };
    }
  }
  out['merc4B'] = { name: 'merc4B', works: 440, sweetWork: 300, sweetPassive: 375e6, group: { kind: 'merc', G: 4e9, mode: 'pooled' }, flat: 0.1e9 };
  out['solo'] = { name: 'solo', works: 440, sweetWork: 200, sweetPassive: 250e6, group: { kind: 'none' }, flat: 0.1e9 };
  out['casual'] = { name: 'casual', works: 80, sweetWork: 200, sweetPassive: 250e6, group: { kind: 'none' }, flat: 0.02e9 };
  return out;
}
const PROFILES = makeProfiles();
const KEY_PROFILES = ['guild10B/constant', 'guild10B/pooled', 'guild10B/ramp', 'merc4B', 'solo', 'casual'];

const MERC_SUCC = ratio => 0.4 + 0.6 * ratio;   // a weak merc still clears low-tier bounties; full power = 1

function statIncome(prof, workMulti, passive, bonus) {
  return prof.works * YIELD * workMulti * (1 + bonus) * STAT_EFF + passive * (1 + bonus);
}
function groupIncome(prof, ratio, factor, bonus, P) {
  const g = prof.group;
  if (g.kind === 'none') return 0;
  const gB = P.bonusAppliesToGroup ? 1 + bonus : 1;
  if (g.kind === 'merc') return g.G * MERC_SUCC(ratio) * gB * factor;  // factor scales win AND loss amounts, so EV scales by it
  if (g.mode === 'ramp') return g.G * Math.pow(ratio, P.alpha) * gB;   // income already follows power; the factor would double count, so it is not applied
  const share = g.mode === 'pooled' ? P.groupThrottleShare : 1;
  return g.G * gB * (1 - share * (1 - factor));
}
// Income of a fully maxed, full-power account at rebirth bonus `bonus`.
function fullIncome(prof, bonus, P) {
  P = norm(P);
  return statIncome(prof, MAX_WORK + prof.sweetWork, MAX_PASSIVE + prof.sweetPassive, bonus) + groupIncome(prof, 1, 1, bonus, P) + prof.flat;
}

// ---- one climb ---------------------------------------------------------------------------------------------------------
// Greedy cheapest-next purchases to a full re-max. Returns {days, integral} where integral = total income earned over the climb,
// so forgone = fullPrev*days - integral without re-running the climb per prior-bonus.
function climbOnce(prof, bonus, costMult, P, { isFirst = false, sweetOverride = null } = {}) {
  P = norm(P);
  const sw = sweetOverride || { w: prof.sweetWork, p: prof.sweetPassive };
  const ref = MAX_WORK + sw.w;
  const st = { w: 0, p: 0, b: 0, s: 0, rw: 0, rp: 0, rb: 0 };
  let workBase = 1, passiveBase = 0, regW = 0, regP = 0, cash = 0, days = 0, integral = 0, spentBase = 0;
  const factor = ratio => {
    if (isFirst || P.recoveryMode === 'none') return 1;
    if (P.recoveryMode === 'progress') return Math.min(1, P.recoveryFloor + (1 - P.recoveryFloor) * (spentBase / TOTAL_BASE));
    return Math.min(1, Math.max(P.recoveryFloor, ratio));
  };
  const income = () => {
    const wm = workBase + sw.w + regW;
    const ratio = Math.min(1, wm / ref);
    return statIncome(prof, wm, passiveBase + sw.p + regP, bonus) + groupIncome(prof, ratio, factor(ratio), bonus, P) + prof.flat;
  };
  for (let guard = 0; guard < 500; guard++) {
    const swp = byId.workShop[st.w], spp = byId.passiveIncomeShop[st.p], sbp = byId.bankShop[st.b], ssp = byId.starchShop[st.s];
    const o = [];
    if (swp) o.push({ base: swp.cost, go: () => { workBase = swp.amount; st.w++; } });
    if (spp) o.push({ base: spp.cost, go: () => { passiveBase = spp.amount; st.p++; } });
    if (sbp) o.push({ base: sbp.cost, go: () => { st.b++; } });
    if (ssp) o.push({ base: ssp.cost, go: () => { st.s++; } });
    if (!swp && R.work[st.rw]) o.push({ base: R.work[st.rw].cost, go: () => { regW += R.work[st.rw].inc; st.rw++; } });
    if (!spp && R.passive[st.rp]) o.push({ base: R.passive[st.rp].cost, go: () => { regP += R.passive[st.rp].inc; st.rp++; } });
    if (!sbp && R.bank[st.rb]) o.push({ base: R.bank[st.rb].cost, go: () => { st.rb++; } });
    if (!o.length) break;
    o.sort((a, b) => a.base - b.base);
    const x = o[0], cost = x.base * costMult;
    if (cash < cost) {
      const inc = income();
      const dt = (cost - cash) / inc;
      days += dt; integral += inc * dt; cash = cost;
    }
    cash -= cost; spentBase += x.base; x.go();
  }
  return { days, integral };
}

const climbCache = new Map();
function cachedClimb(prof, n, P) {
  const b = bonusAt(n, P), cm = costMultAt(n, P);
  // Key only on the parameters this profile's income actually reads, so the tuner's grid reuses climbs across irrelevant axes.
  const g = prof.group, parts = [prof.name, n, b.toFixed(9), cm.toFixed(9)];
  if (g.kind !== 'none') parts.push(P.bonusAppliesToGroup);
  if (g.kind === 'guild' && g.mode === 'ramp') parts.push(P.alpha);
  else if (g.kind !== 'none') parts.push(P.recoveryMode, P.recoveryMode === 'none' ? '' : P.recoveryFloor, g.mode === 'pooled' ? P.groupThrottleShare : '');
  const key = parts.join('|');
  let v = climbCache.get(key);
  if (!v) { v = climbOnce(prof, b, cm, P); climbCache.set(key, v); }
  return v;
}
const firstCache = new Map();
function firstClimb(prof, P) {
  const key = [prof.name, P.alpha, P.groupThrottleShare, P.bonusAppliesToGroup].join('|');
  let v = firstCache.get(key);
  if (!v) { v = climbOnce(prof, 0, 1, P, { isFirst: true, sweetOverride: { w: 0, p: 0 } }); firstCache.set(key, v); }
  return v;
}

// ---- evaluation --------------------------------------------------------------------------------------------------------
// Per profile: rows for n = 1..N.
//   climb      days to a full re-max in the nth rebirth cycle (rebirth eligibility = everything maxed, so this is also the
//              repeat-rebirth exploit's per-cycle time: a player who rebirths the instant they are eligible waits exactly this long)
//   rel1       climb_n / climb_1 ("Nth cycle relative to the rebirther's first climb")
//   rel0       climb_n / the very first climb from scratch with no sweet buffs and no bonus
//   payback    forgone income during the climb / extra income per day at the maxed state from the new bonus step
//   incMult    maxed-state income after the rebirth / before it (this step);  cumMult vs never having rebirthed
//   cumDays    days spent on n back-to-back rebirths (the exploit curve)
function evaluate(params, { N = 25, profiles = KEY_PROFILES } = {}) {
  const P = norm(params);
  const out = {};
  for (const name of profiles) {
    const prof = PROFILES[name];
    const first0 = firstClimb(prof, P);
    const full0 = fullIncome(prof, 0, P);
    const rows = [];
    let cum = 0, climb1 = null;
    for (let n = 1; n <= N; n++) {
      const cl = cachedClimb(prof, n, P);
      const fullPrev = fullIncome(prof, bonusAt(n - 1, P), P), fullNew = fullIncome(prof, bonusAt(n, P), P);
      const uplift = fullNew - fullPrev;
      const forgone = Math.max(0, fullPrev * cl.days - cl.integral);
      if (climb1 === null) climb1 = cl.days;
      cum += cl.days;
      rows.push({
        n, bonus: bonusAt(n, P), costMult: costMultAt(n, P), climb: cl.days, rel1: cl.days / climb1, rel0: cl.days / first0.days,
        payback: uplift > 0 ? forgone / uplift : Infinity, incMult: fullNew / fullPrev, cumMult: fullNew / full0, cumDays: cum
      });
    }
    out[name] = { firstClimbDays: first0.days, rows };
  }
  return out;
}

// ---- self-check --------------------------------------------------------------------------------------------------------
function selftest() {
  let fails = 0;
  const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
  const ev = (p, prof = 'guild10B/constant', N = 6) => evaluate(p, { N, profiles: [prof] })[prof];
  const at = (e, n) => e.rows[n - 1];

  ok(JSON.stringify(ev({})) === JSON.stringify(ev({})), 'deterministic: identical params give identical output');
  ok(bonusAt(0) === 0 && Math.abs(bonusAt(1) - 0.2) < 1e-9 && Math.abs(bonusAt(2) - 0.35) < 1e-9, 'bonusAt: n=0 -> 0, n=1 -> first, n=2 -> first+step');
  let mono = true; for (let n = 1; n <= 40; n++) if (bonusAt(n + 1) < bonusAt(n)) mono = false;
  ok(mono, 'bonusAt is monotone through the cap into the tail');
  { let m2 = true; for (let n = 1; n <= 40; n++) if (bonusAt(n + 1, { bonusMode: 'compound', bonusStep: 0.08 }) < bonusAt(n, { bonusMode: 'compound', bonusStep: 0.08 })) m2 = false;
    ok(m2 && Math.abs(bonusAt(2, { bonusMode: 'compound', bonusStep: 0.1 }) - (1.2 * 1.1 - 1)) < 1e-9, 'compound bonus: monotone and (1+b2) = (1+first)*(1+step)'); }
  ok(Math.abs(bonusAt(11) - 1.7) < 1e-9 && bonusAt(12) > 1.7 && bonusAt(12) - bonusAt(11) <= 0.0301, 'bonus reaches the cap at #11 (plan: +170%) then grows by the tail only');

  for (const prof of ['guild10B/constant', 'guild10B/pooled', 'solo']) {
    const a = at(ev({ costBase: 1.0 }, prof), 5).climb, b = at(ev({ costBase: 1.05 }, prof), 5).climb, d = at(ev({ costBase: 1.10 }, prof), 5).climb;
    ok(a < b && b < d, `more cost => longer climb (${prof}, #5): ${a.toFixed(0)} < ${b.toFixed(0)} < ${d.toFixed(0)}`);
  }
  {
    const lo = at(ev({ bonusFirst: 0.1 }), 1), hi = at(ev({ bonusFirst: 0.4 }), 1);
    ok(hi.payback < lo.payback && hi.climb <= lo.climb, `bigger bonus => shorter payback (#1): ${lo.payback.toFixed(0)}d -> ${hi.payback.toFixed(0)}d`);
    const lo2 = at(ev({ bonusStep: 0.05 }), 4), hi2 = at(ev({ bonusStep: 0.25 }), 4);
    ok(hi2.payback < lo2.payback, `bigger step => shorter payback (#4): ${lo2.payback.toFixed(0)}d -> ${hi2.payback.toFixed(0)}d`);
  }
  for (const prof of ['guild10B/pooled', 'guild10B/constant', 'merc4B']) {
    const none = at(ev({ recoveryMode: 'none' }, prof), 3).climb, multi = at(ev({ recoveryMode: 'multi' }, prof), 3).climb, prog = at(ev({ recoveryMode: 'progress' }, prof), 3).climb;
    ok(none < multi && multi < prog, `recovery factor => longer climb than none (${prof}, #3): none ${none.toFixed(0)} < multi ${multi.toFixed(0)} < progress ${prog.toFixed(0)}`);
  }
  {
    const a = at(ev({ recoveryFloor: 0.1 }), 3).climb, b = at(ev({ recoveryFloor: 0.5 }), 3).climb;
    ok(a >= b, `a lower floor never shortens the climb: floor .1 -> ${a.toFixed(0)}d, floor .5 -> ${b.toFixed(0)}d`);
  }
  {
    const e = ev({}, 'guild10B/constant', 12);
    let inc = true; for (let i = 1; i < e.rows.length; i++) if (e.rows[i].cumDays <= e.rows[i - 1].cumDays) inc = false;
    ok(inc, 'exploit curve cumDays strictly increasing');
    const solo = ev({}, 'solo', 3), guild = ev({}, 'guild10B/constant', 3);
    ok(solo.rows[0].climb > guild.rows[0].climb, 'solo climbs slower than a 10B guild member');
  }
  {
    const p1 = at(ev({ bonusAppliesToGroup: true }), 1).payback, p0 = at(ev({ bonusAppliesToGroup: false }), 1).payback;
    ok(p1 < p0, `lifting group payouts by the bonus shortens payback for a guild profile: ${p0.toFixed(0)}d -> ${p1.toFixed(0)}d`);
  }
  console.log(fails ? `\n${fails} FAILED` : '\nall self-checks passed');
  return fails;
}

// Reproduces the plan's section-5.1 cost-shape table (10B/day constant group income, sweet 200/250M, +20%/+15 pts capped at +170%, no tail,
// 1.05^n, multi factor floor .25): plan says #1 109, #5 89, #11 79, #15 96, #20 123. (The plan's per-income table above it is stale: it was computed
// with the rejected linear multiplier, as the plan itself notes.) flat income is zeroed so the comparison is like for like.
function validate() {
  PROFILES.__validate = { ...PROFILES['guild10B/constant'], name: '__validate', sweetWork: 200, sweetPassive: 250e6, flat: 0 };
  const e = evaluate({ bonusTail: 0 }, { N: 20, profiles: ['__validate'] }).__validate.rows;
  console.log('plan 5.1 cost-shape table, 1.05^n:  #1 109  #5 89  #11 79  #15 96  #20 123');
  console.log('model_v2 on the same inputs:        ' + [1, 5, 11, 15, 20].map(n => `#${n} ${e[n - 1].climb.toFixed(0)}`).join('  '));
  delete PROFILES.__validate;
}

module.exports = { DEFAULTS, PROFILES, KEY_PROFILES, bonusAt, costMultAt, fullIncome, climbOnce, evaluate, norm, toNumber, selftest, validate, TOTAL_BASE };

if (require.main === module) {
  if (process.argv.includes('--selftest')) process.exit(selftest() ? 1 : 0);
  else if (process.argv.includes('--validate')) validate();
  else console.log('usage: node model_v2.js --selftest | --validate   (tuning: node tune.js)');
}
