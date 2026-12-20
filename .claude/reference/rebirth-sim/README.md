# rebirth-sim

Planning-phase simulation for `.claude/systems/rebirth-v2-plan.md` (sections 4-5.1). Nothing here touches `src/`; it only reads the live
shop and regrade tables from `src/utils/constants.js`, so it needs `node_modules` (`npm ci --ignore-scripts`).

| File | What it is |
|---|---|
| `rebirth_sim.js`, `rebirth_solve.js` | Original single-scenario scripts (`sim`, `roi`, `climb`). Unchanged. |
| `model_v2.js` | Candidate-parameter evaluator: `evaluate(params, {N, profiles})`, `bonusAt`, `fullIncome`. |
| `tune.js` | Scoring against targets, grid + coordinate search, and `--eval` tables. |

## Run

```
node model_v2.js --selftest          # invariants (more cost => longer climb, bigger bonus => shorter payback, factor => longer climb, ...)
node model_v2.js --validate          # reproduces the plan's 5.1 cost-shape table (#1 109, #5 89, #11 79, #15 96, #20 123)
node tune.js                         # grid (72k sets, ~45 s) + refinement, prints the best 5 with metric tables
node tune.js --eval '{}'             # full 25-row tables for the plan's v1 defaults
node tune.js --eval '{"costBase":1.07,"bonusMode":"compound","bonusStep":0.09}' --all-profiles
node tune.js --ceiling 3.0 --top 8   # tighter inflation ceiling, more finalists
```

## Parameters (defaults = the plan's v1)

| Param | Default | Meaning |
|---|---|---|
| `bonusFirst` | 0.20 | Total rebirth bonus after rebirth #1 (0.20 = +20%). |
| `bonusStep` | 0.15 | `additive`: points added per rebirth after #1. `compound`: per-rebirth growth ratio of `(1 + bonus)`. |
| `bonusMode` | additive | `additive` (the plan) or `compound` (added by the harness, see findings). |
| `bonusCap` | 1.7 | Bonus where the step growth stops (1.7 = +170%). |
| `bonusTail` | 0.03 | Extra bonus points per rebirth past the cap. |
| `bonusAppliesToGroup` | true | The bonus also multiplies raid/bounty/heist potato payouts (not Tower/Spud Keep, the profile's `flat` income). |
| `costBase` | 1.05 | Shop and regrade cost multiplier is `costBase ^ n` for the nth rebirth. |
| `recoveryFloor` | 0.25 | Floor of the recovery factor on group payouts. |
| `recoveryMode` | multi | `multi` = `clamp(currentWorkMulti / referenceWorkMulti, floor, 1)`; `progress` = `floor + (1 - floor) x share of the (unscaled) re-max bill paid`; `none` = no factor. |
| `alpha` | 0.5 | `ramp` group model only: group income = `G x powerRatio^alpha`. |
| `groupThrottleShare` | 0.7 | `pooled` group model only: share of group income behind the factor (the rest is Tower/Spud Keep/World Boss style income the factor does not touch). |

## Profiles

All keep sweet buffs through the rebirth (guild/merc 300 work and 375M passive, solo/casual 200 and 250M). `flat` is power-independent Tower/Spud Keep income.

- `guild{3,6,10,15}B/{constant,pooled,ramp}`: 440 works/day, group income `G` per day at full power and at bonus 0.
  - `constant`: group income ignores own power; the recovery factor throttles all of it (the plan's model).
  - `pooled`: same, but only `groupThrottleShare` of it sits behind the factor.
  - `ramp`: income follows power, `G x ratio^alpha`; the recovery factor is not applied (it would double count).
- `merc4B`: 4B/day at full power. Reward per tier is fixed (rank multiplier persists); success rate is `0.4 + 0.6 x powerRatio`; the factor scales win and loss amounts together.
- `solo`: no group income, 0.1B/day flat. `casual`: 80 works/day, no group, 0.02B/day flat.

## Metrics (per profile, n = 1..25)

`climb` days to full re-max (greedy cheapest-next purchases, pity-adjusted expected regrade cost, same tables as `rebirth_sim.js`); `rel1` = climb / the profile's own
first rebirth climb; `rel0` = climb / a from-scratch first climb with no sweet buffs; `payback` = income forgone during the climb (versus the maxed account before the
rebirth) / extra maxed income per day from the new bonus step; `incMult` / `cumMult` = maxed income after / before this rebirth and versus never rebirthing; `cumDays`.

Rebirth eligibility in the code is "everything maxed" (`rebirthFactory`), so the repeat-rebirth exploit (rebirth the instant you are eligible) is exactly `cumDays`:
there is no cheaper entry condition to farm. The exploit summary lists days and maxed-income multiplier at 10 and 25 rebirths.

## Targets and weights

Documented at the top of `tune.js` (`TARGETS`): climb 85-130 d for n=1..10 and 70-160 d for n=11..20 (10B guild, all three group models, weight 10); payback 90-240 d for n=1..10 (weight 6);
6B/15B guild looser bands (1.5 each); solo/casual/merc `rel1` no worse than 2x the 10B guild's `rel1` for n=2..10 (4); `1 + bonus` at n=25 under `--ceiling` (default 3.5, weight 8); 10 back-to-back
rebirths >= 600 d for the 10B guild (8). Score is the weighted sum of relative band violations; 0 means every target is met.

## Limits of the model

- Income is a constant per profile (works/day x expected yield, passive, a fixed group income `G`). Real group income grows with power and guild level and is an input here, not simulated.
- No Tower, World Boss, companion, event, or starch trading dynamics. Starch capacity is only a purchase; sweet buffs are fixed per profile.
- Greedy cheapest-next buying with no idle cash; expected-value regrade costs (pity-adjusted), no variance, so no lucky/unlucky climbs.
- `recoveryFloor` only bites when the carried ratio `(1 + sweetWork) / (600 + sweetWork)` is below it; with 200-400 sweet that ratio is already 0.33-0.5.
- Payback is measured against stat plus group income at full power; it understates the bonus's value to bank capacity and raid power, and overstates it where the bonus lifts nothing (solo flat income).
- The bonus is assumed to lift group income uniformly; the actual lever touches only raid/bounty/heist payouts.
