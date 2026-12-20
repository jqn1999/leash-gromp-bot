# Rebirth v2 — design plan (planning phase, nothing here is built)

Status: **ABANDONED 2026-12-20** (user decision): `/rebirth` was removed from the bot instead. This document is kept as the record of the design work and why it was dropped (see section 16). Opened 2026-11-17 by direct instruction ("rebirth is coming up, any ideas on things to finish ironing
out the system?"). No code has changed. Current shipped behavior is documented in
[economy-and-work.md](economy-and-work.md#rebirth-prestige-reset). Web parity (`financial-project`'s `/gromp`) is part of every
item below, per the repo's sibling-repo rule; each shipped item gets a numbered entry in that repo's
`NOTES_GROMP_WEB_INTEGRATION.md`.

## 1. Problem statement

Players rebirth and keep `sweetPotatoBuffs` (Tower, World Boss, Sweet Potato encounters). Three things follow:

1. **The early re-climb is fast.** Shop tiers fall quickly because multi and passive are already high (a day or two). Note the
   shops are only about 1% of the total cost; the real driver of climb speed is group income (section 5).
2. **Other players can fund the re-climb.** `/give` (30% tax), the companion market (5% tax), `/rob` against a rich friend, and
   guild bank withdrawals all move wealth into a freshly reset account.
3. **Mercenaries and guilds keep their rank/level multipliers.** A Rank 8 merc earns x6.7 on every low-tier bounty at tiny power,
   and `handlePotatoSplit` pays guild raid rewards as an **equal split**, so a power-30 rebirther collects the same share as the
   guild's strongest member.

Also open: a few things survive the reset that shouldn't (starches, pending pools), and rebirth's reward is small next to its
cost (section 5).

## 2. Decisions already made (locked)

| Topic | Decision |
|---|---|
| Starches | **Reset to 0** on rebirth (they are currently kept, and `maxStarches` already resets to the starting capacity). |
| Pending pools | `spudKeepPendingPotatoes` and `towerPendingPotatoes` are **forfeited** at rebirth. The `/rebirth` confirm warns about the amounts before committing. |
| Companions | **Persist** (they stay tradeable via the NPC sale and the market). |
| Merc / guild membership | Kept. Merc rank, wins, notoriety, guild level and raid count are **not** reset. |
| Climb length | **About 3 months per rebirth** for a top player (decided 2026-11-17). |
| Cost multiplier | **Multiplicative (exponential) in rebirth count** (decided 2026-11-17, replacing the earlier linear `1 + 0.10n`), applied to shop **and** regrade costs. Proposed base **1.05** (see 5.1); 1.10 is too steep. |
| Merc/guild rebirthers | Stay in their guild / keep rank and level. They are kept "in the same boat" by **reward scaling**, not demotion (section 4). |
| Mercenary safehouses | Purchased **slots and their capacity are kept** (no re-buying). Safehouse **balances are forfeited** at rebirth, and usable capacity is **clamped by bank capacity level** while recovering (decided 2026-11-17, section 6.1); gains are clamped by the multi factor. |
| Rebirth Vow scope | Blocks `/give`, being paid on companion market sales, guild bank withdrawals, and `/rob` as the robber. The NPC companion sale stays allowed. |

## 3. Rebirth Vow

An automatic state after a rebirth (not opt-in, not a challenge mode). Anti-abuse only.

- **Blocked while vowed:** receiving potatoes or starches via `/give`; proceeds from a companion **market** sale (seller side);
  guild bank withdrawals; `/rob` as the robber (or, if we would rather keep rob open, cap what a vowed robber can win).
- **Open while vowed:** `/work`, bounties, heists, raids, Tower, guild membership, buying with your own potatoes, the **NPC**
  companion sale (30-50% of the market floor, so it cannot launder value).
- **Duration is progress-based, not a timer.** A timer is trivially waited out by a friend holding the funds. The Vow ends when
  the recovery factor (section 4) reaches 1, which happens no later than the next rebirth eligibility.
- **Why transfers out and back are not a concern:** a round trip through an alt already costs about 51% in tax each way
  combined (30% + 30% compounding), so only the climb itself needs protecting.

### Data model
- `rebirthVow: { active: boolean, referenceWorkMulti: number, referenceBankCapacity: number, startedAt: number }` written by `computeRebirthState`, or fold
  `referenceWorkMulti` into one field and derive `active` from the recovery factor so there is nothing to clear.
- Prefer deriving "vowed" as `recoveryFactor < 1` so it cannot get stuck on.

### Enforcement points (each needs a fresh read, not the command-time snapshot)
`give.js` (recipient), companion market purchase (the seller's payout), `guildBank` withdraw, `rob.js` (robber). Web: the same four
in `gromp-economy`, `gromp-companions`, `gromp-guilds`. Use the same "check at write time" discipline as the 2026-11-17 `/rob`
cooldown fix.

## 4. Recovery factor (merc and guild rebirthers)

Goal: a merc or guild rebirther progresses at roughly the pace a non-merc rebirther does, without demoting rank or level and
without letting a guild rebirther coast on raids.

```
reference   = workMultiplierAmount at the moment of rebirth        (stored)
recovery    = clamp(currentWorkMultiplierAmount / reference, FLOOR, 1)
```

- `FLOOR` about 0.25 so group content still feels worth doing at power 1.
- Because `sweetPotatoBuffs` persist, the starting ratio is not near 0 (for a 615 multi with 215 sweet, it starts near 0.35).
- A normal re-climb restores the ratio to 1, so the factor disappears on its own and never gets stuck.

**Applies to (potato amounts only):**
- Bounty win **and** loss amounts (scale the penalty by the same factor so risk/reward is unchanged; scaling only rewards would
  make bounties negative EV for a weak rebirther).
- A guild raid payout **share** for the rebirther (win and loss). The withheld part goes to the **guild bank**, not to the other
  members, so nobody has an incentive to push a rebirther out.
- Heist already scales with power; no change.

**Does not apply to:** merc rank and win counts, notoriety, guild level and raid count, stat rewards, Tower, Spud Keep.

**Display:** "Rebirth Recovery: 38%" on `/bounty-board`, raid result embeds and `/profile`.

### Why group income needs a throttle at all
A guild raid's tier is chosen from **team** power and the reward is an equal split, so a rebirther's payout does not depend on their
own power. Merc bounty and heist rewards are fixed per tier and multiplied by rank. Income from these sources therefore passes
through a rebirth untouched, while income from `/work`, passive and Tower falls with power. Solo and non-guild rebirthers feel the
reset; guild and merc rebirthers mostly do not. The throttle ties group payouts to the rebirther's own rebuilt power so everyone
re-climbs at roughly the same pace.

### Options considered
| Option | Verdict |
|---|---|
| **A. Recovery factor on group potato payouts** (this section) | **Recommended.** Progress-based, ends on its own, no demotion, no timer to wait out. |
| B. Flat "rebirth fatigue" reward penalty that decays over time | Rejected: a timer is waited out and ignores how fast the player re-climbs. |
| C. Reset or reduce merc rank / guild level, or remove from the guild | Rejected by the user. |
| D. Power-gate every payout for everyone (reward scales with own power vs team power) | Bigger redesign; would also stop fresh accounts riding strong guilds. Worth a later look, out of scope here. |
| E. Make rebirthers unavailable for raids (no payout) | Too blunt; also punishes the guild. |

### Factor definition (choose one)
- **`multi` (proposed default):** `recovery = clamp(currentWorkMulti / referenceWorkMulti, floor, 1)`. Simple. It recovers early
  because the work regrades are the cheapest tiers, so the throttle fades after roughly the first third of the climb.
- **`progress` (stronger):** `recovery = floor + (1 - floor) x (share of the re-max bill already paid)`. Fades only as the player
  nears max; needs a stored spend counter or a derivation from shop/regrade state.

Measured effect on a 10B/day player (with the proposed bonus and cost settings in 5.1): no throttle 84 d, `multi` 115 d,
`progress` (floor .25) 147 d. At 3B/day: 228 d, 295 d, 355 d. A floor of 0.25 vs 0.5 on `multi` changes little because the factor
starts near 0.25 anyway for a 200-sweet account.

### Open questions
- `multi` vs `progress` (the former lands a 10B/day rebirth near the 3-month goal; the latter overshoots to about 5 months).
- Raw `workMultiplierAmount` vs the developed multiplier (rebirth bonus, companion, buffs) as the ratio; raw is simpler.
- Should the floor be lower for guilds (equal-split raids are the worse leak) than for bounties?
- Alt-guild trick: a vowed player leaves and re-joins later. Guild switch already has a cooldown; confirm it covers this.
- Apply the factor to Tower and Spud Keep? Proposed no (Tower is already power-gated; Spud Keep resolves on a fixed clock).

## 5. Cost and reward balance (numbers)

**Correction (2026-11-17).** The first version of this section modelled a solo player (work + passive only) and projected 856-2,339
days to a full re-max. The user pointed out that real top players approach maxed regrades about 3 months in, so that model was
off by an order of magnitude. It left out **group income** (guild raids, Tower, bounties, Spud Keep, World Boss), which is most
of a top player's earnings. The numbers below replace it. Scripts: `.claude/reference/rebirth-sim/rebirth_sim.js` and
`rebirth_solve.js` (read live values from `constants.js`).

**Calibration from a real record (digbaron).** `totalEarnings` 281B over at least 75 days, about 3.75B/day. His shop and
regrade progress implies about **248B of expected spend, 25% of the ~1.0T re-max cost** (work regrades 199B, passive 29B, bank
11B, shops 9.5B), so almost all his earnings went into progression. At his multiplier (~615) and passive (440M/day), `/work`
plus passive is only about 0.7B/day, so **roughly 80% of his income is group income (~3B/day)**.

**Cost structure.** Shops total about 9.6B; expected regrade cost is about 458B (work) + 458B (passive) + 83B (bank), roughly
**1.0T**. Shops are about 1% of the climb in cost and under 5% in time.

**Model.** 440 `/work` per day, about 1,800 x multiplier per work across all scenarios (regular 87% x1000, large, golden, metal,
minus poison), passive per day, plus a constant group income per day that does **not** depend on the player's own power
(raids pay an equal split, merc/guild multipliers persist). Greedy purchases, expected regrade cost with pity.

| Group income/day | First climb (no sweet buffs) | Rebirther, sweet 200 / 250M passive | Rebirther, sweet 400 / 500M |
|---|---|---|---|
| 0 (solo) | 1,854 d | 943 d | 668 d |
| 1B | 615 d | 480 d | 399 d |
| 3B | 276 d | 245 d | 222 d |
| 6B | 151 d | 142 d | 134 d |
| 10B | 95 d | 91 d | 87 d |
| 15B | 64 d | 63 d | 61 d |

**Findings**
1. **"About 3 months" corresponds to roughly 10B/day of group income.** That is consistent with digbaron's trajectory (3.75B/day
   average and rising as raids and power scale).
2. **Sweet buffs are not the main accelerant; group income is.** At 3B/day a buffed rebirther re-climbs in 245 d vs 276 d for a
   first climb; at 10B/day it is 91 d vs 95 d. The kept buffs mostly erase the shop phase (a day or two either way).
3. **Group income survives a rebirth untouched** (equal raid split, level and rank multipliers). So a merc or guild rebirther
   re-climbs at essentially the speed of their first climb, with no real cost for resetting their power. This makes the recovery
   factor (section 4) the primary lever, not a side feature.
4. **A rebirther without group income** (solo player) is the slow case: 668-943 d. Rebirth is nearly free for guild members and
   very expensive for solo players, which is the reverse of what we want if anything.

**Reward vs cost (payback).** Payback = stat income forgone during the re-climb / extra stat income per day from the new bonus
step (work + passive only, so it understates the benefit; the bonus also lifts bank capacity and raid power).

| Group income/day | Rebirth | Climb | Payback at today's steps | Bonus needed for a 180-day payback |
|---|---|---|---|---|
| 3B | #1 (0 -> 5%) | 245 d | 1,285 d | 20% |
| 3B | #2 (5 -> 14.5%) | 239 d | 620 d | 26% |
| 6B | #1 | 142 d | 731 d | 15% |
| 10B | #1 | 91 d | 465 d | 11% |
| 10B | #2 | 90 d | 226 d | 16% |
| 10B | #5 (34 -> 43%) | 88 d | 298 d | 48% |

### Revised recommendations
1. **Recovery factor first** (section 4). Because group income is what drives the climb, throttling the rebirther's group payouts
   is what actually makes the re-climb take as long as the cost implies. Without it, rebirth for guild members is a 3-month, no-risk
   loop.
2. **Raise the reward.** At 10B/day the first step only needs about +11% to pay back in 180 days, at 3B/day about +20%; today it is
   5%. A first step of 10-15% and later steps of 8-12 points, with the cap moved past 100% (or a slow tail so rebirth #12+ still
   means something), fits the top of the income range.
3. **A cost multiplier is now reasonable, and should target regrades.** The climb is about 90-250 days, so scaling regrade
   costs by roughly x1.25-x1.5 per rebirth makes later climbs 4-6 months. It scales time linearly, so pair it with the bigger
   bonus. A shop-only multiplier does nothing for pace (shops are about 1% of the cost).
4. **Get real data before fixing numbers.** The model's group-income term is one constant. Pull `totalEarnings` over time for
   the top ~20 accounts (or log daily deltas for a week) to see the real income distribution and growth.

### 5.1 Proposed parameter set (v1, to be audited)

Goal from the user: about 3 months per rebirth, cost multiplier keyed to rebirth count, guild and merc rebirthers kept in the same
boat as everyone else. Three coupled changes:

1. **Rebirth bonus raised and extended to group payouts.** Today the live bonus lifts only work multi, passive and bank capacity,
   which is about 20% of a top player's income, so a 5% step is worth almost nothing to them (payback in years). Proposal: first
   rebirth **+20%**, **+15 points per rebirth** after, cap raised (about +170% at rebirth #11, or a slow tail beyond). It also
   multiplies Bounty, Heist and guild raid potato payouts (the throttled share included).
2. **Cost multiplier** `1.05 ^ rebirthCount` on every shop tier and regrade tier (x1.05 at #1, x1.71 at #11, x4.3 at #30). Decided multiplicative on 2026-11-17.
3. **Recovery factor** (section 4, `multi` definition, floor 0.25) on group payouts for guild and merc rebirthers.

Cost-shape comparison at 10B/day (bonus +20% then +15/step, capped at +170% at #11; days per rebirth):

| Shape | #1 | #5 | #11 | #15 | #20 | #30 |
|---|---|---|---|---|---|---|
| Linear 1 + 0.10n (rejected) | 115 | 104 | 97 | 116 | 139 | 185 |
| **Exponential 1.05^n (chosen)** | 109 | 89 | 79 | 96 | 123 | 200 |
| Exponential 1.10^n | 115 | 112 | 132 | 193 | 311 | 807 |

1.05 keeps climbs near 90-120 days through about #20 and becomes a soft ceiling around #30; 1.10 makes later rebirths impractical
(311 d at #20). The bonus stops growing at the cap, so add the slow tail (or a second layer) or the post-#11 climbs lengthen.
The per-income table below was computed with the earlier linear multiplier; re-run it for 1.05^n before freezing numbers.

Why these three together: the bonus (more income) and the cost multiplier (more cost) roughly cancel, so the climb length stays
flat across rebirths instead of falling from 115 d to 58 d; the factor keeps group players from re-climbing faster than their
first climb.

Days to a full re-max per rebirth (440 works/day, 200/250M sweet buffs):

| Group income/day | #1 | #2 | #3 | #5 | #8 | #11 |
|---|---|---|---|---|---|---|
| 0 (solo, work + passive only) | 908 | 880 | 858 | 825 | 792 | 770 |
| 1B | 536 | 520 | 507 | 487 | 468 | 455 |
| 3B | 295 | 286 | 279 | 268 | 257 | 250 |
| 6B | 176 | 171 | 166 | 160 | 154 | 149 |
| **10B** | **115** | **111** | **108** | **104** | **100** | **97** |
| 15B | 80 | 77 | 75 | 72 | 70 | 68 |

The same settings **without** the factor: 10B/day 84 -> 71 d, 3B/day 228 -> 193 d. Without the bonus extension the cost multiplier
alone makes later climbs longer and the payback hopeless, so do not ship the multiplier by itself.

Caveats: income is modelled as a constant, whereas it grows with power and guild level in reality; "group income" lumps raids,
Tower, bounties and Spud Keep (the factor would only touch raids and bounties/heists, so the real effect is a bit smaller);
extending the bonus to group payouts raises top-player income by 20% at #1 up to +170% at #11 and is an **inflation lever that
needs a balance-auditor pass** before it ships.

### Open questions
- Target payback window (180 days is a placeholder) and target climb length (3 months today; 4-6 months with a cost multiplier?).
- Whether the cost multiplier keys off rebirth count or off carried sweet-buff level (finding 2 says sweet buffs barely change
  pace, so rebirth count is simpler).
- Whether the bonus should lift raid and bounty power (it already multiplies raid power through `getMemberRaidPower`).
- Solo players (finding 4): consider a solo-friendly bonus or a lower cost multiplier for accounts with little group income.

## 6. Forfeits and carry-over

- `computeRebirthState` additionally sets `starches: 0`, `spudKeepPendingPotatoes: 0`, `towerPendingPotatoes: 0`, and stores
  `rebirthVow.referenceWorkMulti`.
- `/rebirth` confirm embed lists what is lost: potatoes, bank, starches, pending pools (with their current amounts), and base
  stats; and what is kept: companions, sweet buffs, rank/level, rebirth bonus.
- Check other pools that should follow the same rule: safehouse storage (merc), `towerPendingPotatoes`, any festival token
  balance (probably kept), potions (kept).

### 6.1 Mercenary safehouses

Facts from the code: `computeRebirthState` writes only `potatoes`, `bankStored`, the three stat bases, `maxStarches`,
`sweetPotatoBuffs`, `regrades` and `rebirthCount`, so `userDetails.safehouses` (slots **and their stored balances**) survives
today. Slot capacity is a static table (`Safehouse.SLOTS`, up to 500M across six slots); "Main Safehouse" is just the personal
bank, which already resets.

Decisions and proposal:
- **Keep the purchased slots and their capacity** (decided): a merc does not re-buy safehouses.
- **Forfeit safehouse balances at rebirth** (proposed, same reasoning as `bankStored`: it is the same currency in another pool;
  otherwise up to 500M potatoes can be stashed and carried through the reset).
- **Storage clamp: decided 2026-11-17, option B.** Gains stay clamped by the multi-based recovery factor (section 4). Merc
  **storage** is clamped by bank capacity level:
  `usableSafehouseCapacity = slotCapacity x clamp(currentBankCapacity / referenceBankCapacity, floor 0.25, 1)`.
  - `referenceBankCapacity` is stored at rebirth (`rebirthVow.referenceBankCapacity`, next to `referenceWorkMulti`).
  - Once the bank-capacity regrade is maxed (the "Unlimited" case) the ratio counts as 1.
  - It tracks what safehouses supplement: a non-merc rebirther's protection regrows as their bank does, so a merc's kept space
    opens at the same pace. Option A (reuse the multi factor) was rejected because the multi ratio recovers after roughly the first
    third of the climb, long before the bank has regrown.
  - Magnitude: safehouses total at most 500M against bank capacities in the billions (sweet bank buffs persist), so the clamp mainly
    bites for players with little bank buff.
  - Deposits above the clamped capacity are refused with a message; the clamp never strands existing potatoes (balances are
    forfeited at rebirth anyway).
  - Touch points: `safehouseFactory.getSlotDefinition`/`getTotalCapacity`/`getTotalRemainingSpace`/`splitDepositRandomly` read
    capacity, so the clamp lives in one helper those call; the web `gromp-mercenary` safehouse logic needs the same.

## 7. Ancient Potato and Work Chain (side question, 2026-11-17)

Today Ancient only picks among `REGRADE_TRACKS` (work multi, passive, bank), so it can never grant a Work Chain shop upgrade or
chain regrade. Options: (a) add Work Chain as a fourth track in the random pool (dilutes the stat tracks, and a chain step is
worth far less than a late stat step); (b) **recommended:** add it as a fallback tier between the stat tracks and the potato
payout, so a player with all three stat tracks maxed gets a free chain shop upgrade, then a free chain regrade, then potatoes.
Work Chain survives rebirth, so this interacts with nothing in this plan.

## 8. Work breakdown

1. Spec freeze: numbers for the reward steps, shop multiplier, recovery floor (this doc, section 5).
2. `rebirthFactory`: forfeits, reference multi, pool zeroing, preview data. Tests.
3. Vow enforcement at the four trade points + fresh-read checks. Tests per point (including the "queued previews" class of bug).
4. Recovery factor helper + application at Bounty, guild raid split (guild bank sink), displays. Tests.
5. Reward/cost changes in `constants.js` (+ docs).
6. Migration: existing rebirthers (no `referenceWorkMulti`) default to no vow and factor 1.
7. Web parity for every item, source-reading drift tests, notes entries.
8. Balance audit pass (balance-auditor) once numbers are in.

## 9. Risks

- Trade restrictions feel harsh for weeks; the progress-based end condition is the mitigation, plus a clear message.
- The recovery factor depends on a single stat; edge cases (huge sweet buffs gained mid-climb) end the Vow early, which is fine.
- Guild payout redirect needs the guild bank write to be part of the same raid write path (avoid a second write that can fail).
- Existing players mid-rebirth when this ships: define behavior explicitly (no retroactive vow).

## 10. Design loop state (orchestrated review rounds, started 2026-12-20)

The plan is being hardened by repeated rounds of: adversarial abuse audit (balance-auditor), harness-based tuning (developer + model),
player-feel review (product-owner), then an architect pass, then a fresh audit, until no CRITICAL/HIGH findings remain and the targets in
`.claude/reference/rebirth-sim/` pass (cap: 4 rounds). Paused after round 1 to save tokens; resume from here.

**Round 1 status**
- Player-feel review (product-owner): DONE, summarized below.
- Abuse audit (balance-auditor, code-grounded): DONE, recorded in section 11.
- Simulation + tuning harness v2 (developer): DONE, results in section 12 (`model_v2.js`, `tune.js`, `README.md`).
  Check `git status` for uncommitted files there and run `node .claude/reference/rebirth-sim/model_v2.js --selftest` before trusting it.

**Player-feel review: findings to fold into the design**
- Framing: a maxed player has nothing left to buy; rebirth is the one sink that makes 3-10B/day matter again. Messaging says that, not "you lose everything".
- Boring zone: with the `multi` recovery factor the Vow/throttle ends about a third of the way through the climb, leaving the last two months a
  flat regrade grind. Fix with a climb-progress view and milestones at 25/50/75/100% of the re-max bill paid (cosmetic; names "Sprouting, Rooted, Tall
  Stalk, Harvest Home"). The "share of the re-max bill paid" derivation is the same one the `progress` factor needs: build once.
- Completion-based rewards: grant titles when the re-max FINISHES, via a lazy `rebirthsCompleted` counter set when `checkRebirthEligibility` first
  passes after a rebirth (Achievements' lazy-resolve precedent). Titles proposed: "the Twice-Sown" (1), "Keeper of the Third Furrow" (3), "Orchardmaster of
  Eleven Harvests" (11), "Eternal Hearth-Tender" (20), "Elder of the Thirtieth Field" (30). Achievements `eleven_harvests`, `rebirth_20`, `rebirth_30`.
  Existing: `reborn_spud` (#1), `cycle_of_harvest` (#5), `serial_rebirther`.
- Tier glyph on profile, leaderboards, raid/world embeds, guild roster and Big Events: 🌱 (1-4), 🌿 (5-10), 🌳 (11-19), 🌾 (20+). A rebirth leaderboard
  (rebirthCount, then fastest completed climb via `records.climbDays`) as the counterweight to dropping to the bottom of the potato board.
- `/rebirth` confirm must show: forfeits with amounts (potatoes, bank, safehouse balances, starches with sell value, Spud Keep and Tower pending, base stats),
  what is kept, the Vow (blocked and open actions), starting recovery %, bonus X to Y (and that it lifts group payouts), cost multiplier X to Y, a projected
  climb in days from the player's own last climb times the cost multiplier (red banner and a second "I understand" button when over about 150 days), and the guild
  impact. Add `/rebirth status` (progress bar, days remaining, recovery %, Vow state, next milestone); every Vow refusal names the cause and the ratio.
- Messaging: call it "the Reborn's Oath", say it ends on its own with no timer; announce a rebirthing member and the withheld raid potatoes going to the guild
  bank in the guild feed; patch note that existing rebirthers are not retroactively Vowed and their bonus is re-scaled, not removed.
- Market: block market LISTING while Vowed and auto-cancel existing listings at rebirth (companion returned), instead of only blocking proceeds. Needs the audit's view.
- Social cost not yet priced: a rebirther in a raid lowers team power and can drop the guild a tier.
- Optional, after v2: opt-in Ironman ("Vow of the Bare Furrow": `progress` factor, also blocks the NPC companion sale and guild bank shop buys, cosmetic prize
  only: gilded badge, title "the Bare-Furrowed", "hardcore" leaderboard flag). Recommendation: no bonus attached in v1 (inflation lever). Festival shop Reborn tier,
  cosmetic only.
- Product owner's ranked changes: (1) progress view + milestones, (2) completion-based rewards, (3) honest projected-climb and guild-impact lines with a solo guard,
  (4) block market listing while Vowed, (5) rebirth leaderboard + tier glyph.

**Next round (not started)**
1. Record the audit report and harness output above. 2. Round 2: tune with `tune.js` (targets: top-guild climb about 85-130 d for n=1..10, payback 90-240 d,
repeat-rebirth exploit for 10 rebirths at least 600 d, solo not punished more than about 2x relative to their own first climb); apply audit mitigations and the feel
items; architect pass for the technical design (data model, touch points, web parity). 3. Round 3: fresh audit against the revised design plus a release-reviewer
check of the numbers. Stop when no CRITICAL/HIGH remain.

## 11. Round 1 abuse audit (code-grounded; fold into round 2)

| # | Sev | Channel (code) | Problem | Mitigation |
|---|---|---|---|---|
| 1 | CRITICAL | `/rps` (`games/rps.js` callback) | Untaxed zero-sum wager: no cooldown, no cap, not covered by the Vow. A friend loses on purpose, balances double each round; 100% round-trip retention in any amount, which breaks the plan's "round trips cost ~51%" argument. | Extend the Vow to `/rps` (either party vowed); tax winnings like `/give` (30%) or bet cap + cooldown. |
| 2 | CRITICAL | `/rob` (`rob.js`) | Tax-free transfer of 25-50% of the target's liquid potatoes; a poor robber's chance is ~0.25, a failed rob fines only the robber's tiny balance and is never credited to the target. A colluding friend with a huge liquid stack is robbed hourly (~9% expected per attempt, unbounded). | Keep the robber vowed until ALL eligibility checks pass; cap a robber's win at a multiple of their own current work gain. |
| 3 | HIGH | Vow end `currentWorkMulti/reference = 1` | Real tiers: ratio 0.40 after shops, 0.57 at 49.5B spent, 0.75 at 199B, 0.88 at 339B, 1.00 only after the last work tier (+100 at 0.5%, 5B/try): the Vow ends at ~458B, 46% of the ~1.0T bill, leaving ~540B of funding window; the end date is luck-driven. Also `statGrantAdds` credits raw and sweet together, so Metal King (+2/+6/+12), Stat Bounty (+0.2), Tower and Sweet raise the raw multi and end the Vow with no regrade progress. | Decouple the Vow from the throttle: the Vow ends when all 7 `checkRebirthEligibility` checks pass. Measure progress on the resettable part only: `spendable = raw - sweet` (a constant 600 at rebirth). |
| 4 | HIGH | Companion market (`validateListingRequest`) | Min price 50k-25M, NO maximum; tax 5%. A friend lists a Common at 100B and the pre-rebirth player buys it; ~10% round trip at any size, the cheapest laundering route after #1/#2. | Cap listing price (~40x the floor x level multiplier); Vow check on the seller. |
| 5 | HIGH | Two market payout paths (`companionMarket.js attemptBuy`, `companionBuy.js:70`, plus web `doBuy`) | Both remove the listing under `updateStatFieldsWithLock` BEFORE paying `listing.sellerId`. A Vow check placed after that destroys the escrowed companion. | Check the Vow BEFORE the lock write, in all three places; never refuse after escrow release. |
| 6 | HIGH | "Withheld share goes to the guild bank" | `guildBank.js` withdraw needs only leader/co-leader: a rebirther leading a solo/alt guild withdraws it once the Vow ends (treasury interest compounds meanwhile, bank caps at 2.5B). Direct-payout mode gives `remainingBankSpace` 0, so where it goes is undefined. | Send the withheld share to a sink (house account or Spud Keep pot), not the guild bank. |
| 7 | HIGH | Live-read constants (`getRebirthBonusPercent`) | Raising the bonus and keying cost to `rebirthCount` changes every existing rebirther at merge. The bonus is already inside raid/bounty POWER (`raidFactory.js:71`, tier choice); also applying it to payouts double-dips (x2.7 each at #11, Mochi x1.2 more). | Pick ONE lever (power OR payout); gate behind a migration snapshotting existing counts. |
| 8 | MED | Throttle on raw multi (includes sweet) | Sweet-heavy players start ~0.39, sweet-light players sit at the 0.25 floor; bounty tier selection already depends on power, so the throttle double-penalizes. | Use `spendable / 600`; throttle bounty REWARDS only, not tier selection. |
| 9 | MED | Raid loss side (`removeFromBankOrPurse`) | If the rebirther's loss share is scaled down, either members cover the gap (reason to kick) or money is created. | Decide: void the difference (recommended). |
| 10 | MED | Web parity | `gromp-economy` has `give`, `rob`, `coinflip`; `gromp-companions` has market `buy`. A bot-only Vow is bypassed via the web. | Ship the Vow to both in one release. |
| 11 | LOW | Carry-over fields | `computeRebirthState` writes only the listed fields: `safehouses` balances, `additionalSafehouseStorage`, `activePotion` all survive. Pending pools can be collected just before rebirth (cash is wiped anyway); the real leak is timing (rebirth right after the 8pm cron, then collect); a `SET 0` can race a cron `ADD`. | Forfeit safehouse balances as planned; atomic writes for the pools. |
| 12 | LOW | Small | Starch `/give` tax applies and capacity resets to 250; guild bank capped 2.5B; `kick.js:76` sets no switch timer; Ancient free steps skip the cost multiplier; `/bet` only matters in admin events. | None now. |

**Plan assumptions the audit found false or unverified:** "the factor fades after about the first third" (false: ~0.4 after shops, 1.0 only after the last +100 tier,
luck-driven); "round trips cost ~51%" (false, #1/#2/#4); "merc rebirther keeps full bounty rewards" (partly false, #8); "starts near 0.35" (true only with sweet 215);
"catch-up could boost a reset account" (verified NOT: `getCatchUpBonus` reads `totalEarnings`, untouched by rebirth; alts do get catch-up); "guild switch cooldown covers
the alt-guild trick" (moot: the factor is per user and follows them); "forfeiting pending pools is a cost" (cosmetic, #11).

**Fix first (auditor's ranking):** 1) close `/rps` (Vow, tax, cooldown); 2) close `/rob` (vowed until eligible, capped win); 3) redefine the Vow end condition and progress
metric (#3, #8), decoupled from the throttle; 4) cap market listing prices and check the Vow before escrow release on both bot paths and web; 5) send withheld raid shares to a
sink, and resolve #7 (retroactive bonus/cost change and the double-dip) before merging constants.

**Design consequences for round 2:** (a) the Vow is a separate flag that ends only at full eligibility; (b) the throttle uses `spendable = raw - sweet` over 600 and scales
bounty rewards/raid share, not tier selection; (c) the bonus feeds EITHER power OR payouts, not both (the harness's `bonusAppliesToGroup` should be re-evaluated against this);
(d) withheld raid share goes to a sink; (e) the Vow's blocked list gains `/rps` and market LISTING; (f) migration for existing rebirthers.

## 12. Round 1 harness results (`.claude/reference/rebirth-sim/model_v2.js`, `tune.js`)

Run: `node model_v2.js --selftest` (16 checks pass), `node model_v2.js --validate` (reproduces the 5.1 cost-shape table exactly), `node tune.js` (~45 s, 72,000 sets),
`node tune.js --eval '{json}' [--all-profiles]`. Added parameter `bonusMode: 'additive'|'compound'`; `constant` and `pooled` group models differ only in
`groupThrottleShare` (default 0.7). The scoring weights, the 3.5x inflation ceiling and the 4B/day merc profile are the developer's choices, not the plan's.

**Plan v1 defaults (10B guild member, constant model), score 67.1 (0 = all targets met)**

| Rebirth | 1 | 3 | 5 | 10 | 11 | 15 | 20 | 25 |
|---|---|---|---|---|---|---|---|---|
| Climb (days) | 101 | 89 | 82 | 74 | 73 | 85 | 103 | 126 |
| Payback (days) | 56 | 141 | 172 | 251 | 268 | 1991 | 2547 | 3258 |

Pooled model payback: 11 d at #1, 146 d at #10. Ramp model payback: 0 d at #1. Solo: 797 d climb at #1, 608 at #10. 10 back-to-back rebirths: 832 d; 25: 2290 d with income x3.10.

**Findings the harness makes about the plan**
1. Additive +15-point steps make payback grow linearly (56 d at #1 to 268 at #11): v1 misses the 90-240 d payback target.
2. The slow +0.03 tail makes rebirth #12+ pointless (payback 1700+ d). Compound `(1+bonus)` growth of about 8-10% per rebirth fixes the payback shape.
3. A 20% first step lifted onto group payouts makes rebirth #1 nearly free for guild members (payback 11 d pooled, 0 d ramp). The tuner prefers a first step of about 10%.
4. v1 climbs are not flat: 73 d at #11 (below the ~85 d target) then 126 d by #25; a `costBase` of about 1.06-1.08 flattens them.
5. The 5.1 per-income table is stale (computed with the rejected linear multiplier: #1 reads 115 d vs 109 d correct).
6. `recoveryFloor` is nearly dead: with ~300 sweet work buffs the carried ratio already starts near 0.33, so floors 0.15-0.45 score almost the same.
7. Repeat-rebirth is not fast: eligibility means everything is maxed, so rebirthing the instant you qualify is just honest back-to-back play (832 d for 10 vs the 600 d target).

**Tuner best sets (compound bonus; #1-#4 `multi` factor, #5 `progress`)**

| # | bonusFirst | bonusStep | bonusCap | bonusTail | costBase | floor | alpha | Score |
|---|---|---|---|---|---|---|---|---|
| 1 | 0.10 | 0.09 | 2.1 | 0.035 | 1.075 | 0.45 | 0.8 | 0.31 |
| 2 | 0.10 | 0.09 | 2.0 | 0.04 | 1.075 | 0.15 | 0.8 | 0.31 |
| 3 | 0.10 | 0.10 | 2.2 | 0.025 | 1.08 | 0.40 | 0.8 | 0.34 |
| 4 | 0.10 | 0.08 | 1.2 | 0.09 | 1.06 | 0.60 | 0.7 | 0.38 |
| 5 | 0.125 | 0.11 | 2.2 | 0.02 | 1.075 | 0.45 | 1.1 | 2.08 |

For #1: 10 rebirths take 1058 d with income x2.38; 25 take 3116 d with income x3.46. The inflation ceiling is the binding constraint on every set.

**Open question from the developer:** should the recovery factor apply to the `ramp` group model? Left off there (it would double count).

## 13. Round 2 reconciliation list (the next session starts here)

The harness and the audit disagree with the v1 plan in compatible ways; reconcile these before freezing numbers:
1. Bonus shape: compound growth, first step about 10% (not 20%), tail keeps #12+ worthwhile. Re-run the tuner with the audit's constraint below.
2. Audit #7 vs harness: the harness lifts the bonus onto group payouts (`bonusAppliesToGroup`); the audit says the bonus already feeds raid/bounty POWER and applying it to payouts too
   double-dips (x2.7 each at #11, Mochi x1.2 more). Choose ONE lever, then re-tune. Quick test: `--eval` with `bonusAppliesToGroup:false`.
3. `costBase` about 1.075 (not 1.05) per the tuner; re-check against 1 above.
4. Redefine the Vow end (all 7 eligibility checks) and the throttle metric (`spendable = raw - sweet` over 600) per audit #3/#8; the harness's `recoveryFloor` knob then matters
   more, so re-run it with that metric (`model_v2.js` currently uses the multi ratio).
5. Add to the Vow: `/rps`, market listing, and a `/rob` win cap (audit #1, #2, #4, #5); sink for withheld raid share (audit #6); migration for existing rebirthers (audit #7).
6. Then: architect pass for the technical design, a fresh audit, a release-reviewer check; fold in the product-owner items in section 10.

## 14. Round 2, step 1: which lever does the rebirth bonus pull (harness result, 2026-12-20)

Compared with `tune.js --eval` on the tuned shape (compound bonus, 10 guild member): **A = stats only** (`bonusAppliesToGroup:false`: bonus lifts work/passive/bank, the original plan) vs
**B = stats + group payouts** (`bonusAppliesToGroup:true`). The harness does NOT model power (tier odds / success chance), so the audit's double-dip question is not covered by these numbers.

| | A: stats only (best of 48 re-tuned sets) | B: stats + payouts (tuned set #1: 10% first, +9% compound, cost 1.075) |
|---|---|---|
| Score (0 = all targets met) | 570 (payback target missed badly) | 0.31 |
| Guild payback at #1 / #5 / #10 | 596 / 741 / 1,633 d | 205 / 225 / 211 d (constant model); 106 / 121 / ~125 d (pooled) |
| Income gained per rebirth at max | x1.03, falling to x1.015 | about x1.09, steady through #13 |
| Climb per rebirth | 106 d at #1, 122 d at #10 | 112 d at #1, 100 d at #10, 98 d at #11 |
| 10 back-to-back rebirths | 1,144 d, income x1.30 | 1,058 d, income x2.38 |
| Solo, 10 rebirths | 5,971 d, income x2.97 | similar (stat income only for solos) |

**Reading:** the stat lever is the right one for SOLO players (it lifts all their income) and the wrong one for guild/merc players, for whom it touches only ~20% of income, so rebirth never
pays back (payback 600-1,600 d even with a 210% bonus). The payout lever fixes payback at a modest first step (10%), keeps climbs near 100 d, and leaves the repeat-rebirth cost high
(about 1,000 d for 10 rebirths). Payouts are also the visible lever for players ("+X% on raid, bounty and heist winnings").

**Open (needs a raid/bounty power model before freezing):** keep the rebirth % inside team/bounty POWER (existing rebirthers unchanged, top players are success-capped so it adds ~nothing there,
mid-tier guilds get a bonus tier/odds lift on top of the payout lift) or remove it from power (clean single lever, but it lowers power for existing rebirthers and needs a migration check).

## 15. Decision: the rebirth bonus lifts work multi / passive / bank ONLY (2026-12-20, user)

The user chose stats only: no payout increase. Section 14's option A. Consequences found with the harness (`bonusAppliesToGroup:false`, 48-set + 72-set searches):

- **With the recovery throttle ON** (floor .45), no parameter set meets the payback target: the best scores 570; guild payback is 596 d at #1 and 1,633 d at #10 even with a 210% bonus, because the bonus touches only
  ~20% of a guild/merc player's income and the throttle then cuts their group income during the climb. Rebirth would be a net loss for guild/merc players; it would effectively be a solo-only feature.
- **With the throttle OFF** (floor 1.0) the best set found is: compound bonus, first +50%, +10 points per step (cap 300%, tail 2%), cost base 1.02. Score 140 (the remaining miss is guild payback 0 d at #1:
  rebirth is free for guild players because group income survives the reset).

  | (10B guild / merc 4B / solo / casual) | #1 | #5 | #10 |
  |---|---|---|---|
  | Guild climb (d) | 86 | 86 | 84 |
  | Guild payback (d) | 0 | 161 | 159 |
  | Merc climb (d) | 191 | 178 | 156 |
  | Solo climb (d) | 629 | 475 | 331 |
  | Casual climb (d) | 1001 | 745 | 514 |

  After 10 rebirths: guild 859 d, income x1.37; merc 1,753 d, x1.75; solo 4,674 d, x3.38; casual 7,341 d, x3.49. After 25: x1.47 / x1.96 / x4.06 / x4.20. Inflation: +326% total bonus.
- **Two-sided effect:** stats-only lifts solos far more than guild/merc players (x3.4 vs x1.4 after 10 rebirths) and shrinks solo climbs by about half (629 d to 331 d), eroding "not trivial to repeat" for them, while guild players gain
  little. A smaller bonus (e.g. +30% first, +8% step) cuts that inflation but also cuts the guild gain.

**Open decision (user):** keep the recovery throttle (guild/merc "same boat", but rebirth stops being worth it for them) or drop it (guild/merc rebirth cheaply about every 3 months for a modest permanent gain, treating rebirth as the
sink for income that has nothing left to buy; not "same boat" as solos). The harness favours dropping it. Vow, forfeits, safehouse clamp and the abuse mitigations in section 11 are unaffected either way. If the throttle is dropped,
section 4's recovery factor and the safehouse storage clamp (which reuses the recovery ratio) need rethinking: the clamp could stand alone on bank capacity.

## 16. Outcome: rebirth removed (2026-12-20)

After the orchestrated review rounds (abuse audit, harness tuning, player-feel review) the user chose to remove rebirth rather than ship a version. Reasons, from this document's own findings:
the bonus lever could not satisfy both guild/merc and solo players (stats-only: guild payback 600-1,600 d with the throttle on, solos x3.4 income and halved climbs with a bonus large enough to matter
to guilds; payouts: double-dips with power and inflates top income); the Vow needed to cover `/give`, `/rps`, `/rob`, market listing and payouts, guild bank withdrawals, safehouses and more, on both
the bot and web, and the audit still found CRITICAL holes (`/rps`, `/rob`) and HIGH ones (market price cap, two payout paths, guild bank sink); and the prize (about x1.4 income after 10 rebirths for guild players
over ~860 days) was small next to that surface. Existing rebirthers keep their bonus. The audit's `/rps`, `/rob` and market findings stand independent of rebirth and remain worth fixing if wealth laundering to
alts matters. The harness (`.claude/reference/rebirth-sim/`) is kept for reference.
