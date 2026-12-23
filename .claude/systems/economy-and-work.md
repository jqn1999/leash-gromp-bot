# Economy & `/work`

Core loop: [src/commands/user/work.js](../../src/commands/user/work.js) +
[src/utils/workFactory.js](../../src/utils/workFactory.js), tunables in
[src/utils/constants.js](../../src/utils/constants.js) (`Work`, `Bank`, `Rob`, `shops`).

## `/work` flow

- Cooldown: `Work.WORK_TIMER_SECONDS = 300` (5 min), reduced 10% if the user's guild has the
  `workTimer` buff active (see [systems/guilds.md](guilds.md)).
- Base gain: `workGainAmount = max(serverTotal * Work.PERCENT_OF_TOTAL(.002), Work.MAX_BASE_WORK_GAIN(1000))` —
  scales with total server wealth (`dynamoHandler.getServerTotal()`), floored at 1000.
- A random `multiplier` in `[0.8, 1.2]` is rolled per call (`getRandomFromInterval`).
- Encounter selection: `workScenarios` (array of `{chance, ...}`, cumulative thresholds) is walked
  in order; first threshold `Math.random()` doesn't exceed wins, falling back to `regular` at
  `chance: 1`. Base cumulative chances: Golden `.001`, Poison `.011`, Large `.051`, Metal `.061`,
  Sweet `.081`, Companion `.096`, Taro `.116`, Ancient `.119`, Mimic `.129`, Golden Yam `.130`,
  Regular = remainder (~87%).
- These chances can be temporarily overridden by [eventFactory.js](../../src/utils/eventFactory.js)'s
  hourly special events — see [systems/raids-and-world-events.md](raids-and-world-events.md).
- Guild `workMulti` buff adds `userMultiplier * .10` to the effective multiplier for that call
  (`getGuildWorkMulti` in `workFactory.js`).

### Auto-recovery on a crashed scenario (2026-09-14, player-reported: "the embed didn't display")

`work.js`'s scenario-dispatch loop (the `for` loop that calls whichever matched scenario's
`action(...)`) is wrapped in a try/catch — mirrors `enter-tower.js`'s own "Auto-recovery" fix
exactly (see [tower.md](tower.md)). Before this, nothing wrapped the dispatch at all: if a
scenario's own handler threw for ANY reason (the reported case was a Mimic Potato kill, but
the fix isn't Mimic-specific — it wraps every scenario identically), the whole `/work` call
died silently. The deferred reply was never edited, so the player saw nothing at all — not
even an error — with no way to know their attempt didn't go through and no log entry pointing
at why.

On a catch: `console.error`s the real exception (a full stack trace, not just its message) so
a future recurrence can actually be root-caused, then tells the player plainly ("your /work
attempt hit an unexpected error and had to stop — sorry about that! Nothing was lost, so you
can run /work again right away") via `editReply`/`followUp`/`reply` depending on the
interaction's own state, matching `sendWorkResult`'s own fallback-chain pattern. Deliberately
scoped to just the dispatch loop, not the whole `performWork` body — everything AFTER it
(achievement/quest checks) only runs once the scenario's own result embed has already been
sent successfully, so a crash there is a different, much less severe failure mode (a missing
follow-up, not a missing result) that doesn't need the same treatment. No explicit "restore a
lock" step is needed the way Tower's own fix needed to reset `canEnterTower` — `/work` never
proactively flips a "block re-entry" flag before a scenario runs, so a crash here simply
leaves `workTimer` wherever it already was, and the player can just run `/work` again
immediately.

## Core gain formula

`calculateGainAmount(currentGain, maxGain, multiplier, userMultiplier)`:

```
gain = floor(min(currentGain, maxGain) * multiplier * userMultiplier * 0.95)
```

The dropped 5% (`gainAmount/.95*.05`) is paid to the bot's own account (`awsConfigurations.clientId`)
on **every** gain — the same 5%-cut pattern shows up again on bank deposits (below) and guild bank
deposits, except this one has no reply embed of its own to surface it in (`calculateGainAmount`
just returns a number to whichever `/work` handler called it). Briefly (2026-08-22, same day) this
paid out to a hardcoded personal account instead of the bot's — removed, then re-added pointed at
the bot's account per direct instruction: "make it so 5% goes to the bot account from works... what
was there before but with the bot id instead."

## Encounter types

| Encounter | Slice | Handler | Effect |
|---|---|---|---|
| Golden | 0–.001 | `handleGoldenPotato` | `calculateGainAmount(Work.MAX_GOLDEN_POTATO(500000), Work.MAX_GOLDEN_POTATO(500000), ...)` — pure potato reward, always the flat max base (2026-09-21, see below — no longer scaled/capped by `workGainAmount`) |
| Poison | .001–.011 | `handlePoisonPotato` | Same formula ×10, capped `Work.MAX_POISON_POTATO(10000)`, **negated** (a loss). Also sets cooldown to `Work.POISON_POTATO_TIMER_INCREASE_SECONDS(1800)` instead of the normal 300s — both the loss and the lockout are further reduced by `PoisonMitigation` based on how many times poison has already hit the same player this week (see below) |
| Large | .011–.051 | `handleLargePotato` | Formula ×10, capped `Work.MAX_LARGE_POTATO(10000)` |
| Metal | .051–.061 | `handleMetalPotato` | Internal 10% roll for success vs. failure — see below |
| Sweet | .061–.081 | `handleSweetPotato` | No potatoes — grants a permanent stat buff instead |
| Taro | .081–.101 | `handleTaroTrader` | No potatoes — grants **starches** instead |
| Regular | remainder | `handleRegularWork` | Formula uncapped multiplier, capped `Work.MAX_BASE_WORK_GAIN(1000)`; flavor mob from `regularWorkMobs` is cosmetic only |

**Golden Potato dropped its `workGainAmount` scaling (2026-09-21, direct instruction: "make it
so the amount is always 500k without the whole floor thing going on").** Every other encounter
in the table above still scales its base off `workGainAmount` (server-wealth-derived, floored at
`Work.MAX_BASE_WORK_GAIN`), but Golden's own base is now unconditionally
`Work.MAX_GOLDEN_POTATO` — root cause was a live underpay incident where a test account's
corrupted balance dragged the shared `economy.serverTotal` doc (read by both the bot and the
website's own port — see `financial-project`'s `gromp-economy/handler.ts`) hugely negative,
silently floor-clamping `workGainAmount` to 1000 for every player server-wide, which in turn
capped Golden Potato's pre-multiplier base at 100,000 instead of its real 500,000 ceiling (a
~5x underpay). Only `Golden` got this treatment, not the other server-wealth-scaled scenarios —
those remain vulnerable to the same class of corrupted-`serverTotal` issue if it recurs, which
wasn't in scope for this fix (see roadmap.md's own entry for the options considered and not yet
acted on: excluding test/admin accounts from the `serverTotal` sum, or flooring it at 0).

**`Work.MAX_LARGE_POTATO` briefly didn't exist (2026-08-22 evening–2026-08-23).** An edit adding
`ANCIENT_POTATO_PAYOUT_CHANCE` to the `Work` object in `constants.js` replaced the
`MAX_LARGE_POTATO: 10000` line instead of inserting alongside it. `calculateGainAmount`'s cap check
(`maxGain < currentGain ? maxGain : currentGain`) silently falls through to fully uncapped when
`maxGain` is `undefined` (`undefined < currentGain` is always `false`), so every Large Potato roll
in that window paid out uncapped — caught by a live player report (a 5x-multiplier player getting
286k from a single roll) rather than by the test suite, since no test exercised this cap at all
before this incident. Restored to the exact original value; regression-tested in
`workFactory.test.js`'s new `handleLargePotato` describe block.

### Poison Potato mitigation (bad-luck protection)

Player feedback: Poison Potato felt too punishing — mainly the lockout (a full **hour**, replacing
rather than stacking on the normal 300s cooldown, so a hit was really a 12x cooldown penalty on top
of the loss). Two changes, both in `workFactory.js`:

1. Base lockout cut 1hr → 30min (`Work.POISON_POTATO_TIMER_INCREASE_SECONDS`, now `1800`) — still 6x
   the normal cooldown, no longer a full hour of lost momentum.
2. **`PoisonMitigation`** (`constants.js`): both the loss and the (already-cut) lockout get
   progressively less painful the more times poison has already hit the *same player* in the current
   week, resetting fully every Monday:

   | Hit # this week | Reduction |
   |---|---|
   | 1st | 0% |
   | 2nd | -15% |
   | 3rd | -30% |
   | 4th | -45% |
   | 5th onward | -60% (capped — no exceptions, see below) |

   **A 10th-hit milestone used to jump this to -90%** for the rest of the week — first capped back to
   60% for a Prospector owner specifically (2026-09-23, direct instruction — a nerf: "make the
   maximum penalty reduction for mimic and poison when using prospector 60% instead of allowing
   90%"; reasoning: Prospector's own `specialEncounterMultiplierBonus` already widens Poison's
   encounter odds, so a Prospector owner reached the 10-hit weekly milestone far more easily than
   anyone else, and 90% on top of that was more than intended), **then removed entirely for every
   player the very next day (2026-09-24, direct instruction: "make everyone's max mimic and poison
   reduction 60%. no more 90% maxed reduction")**. `reduction` now caps at `MAX_REDUCTION` (60%)
   unconditionally — crossing the 10-hit threshold no longer changes it at all, for anyone.
   `workFactory.computePoisonMitigation`'s brief `hasProspector` parameter (added for the
   Prospector-only version) was removed again the next day along with `MILESTONE_REDUCTION` itself —
   there's nothing left for it to differentiate once every player behaves the same way. The milestone
   *achievement* (`totalPoisonMilestonesReached`, `milestoneJustReached`) is UNCHANGED throughout all
   of this — it still fires off the raw hit count alone, now purely a lifetime-progress trigger with
   no effect on `reduction` for any player.

   `workFactory.getCurrentWeekTag()` computes the current week lazily on every poison hit rather than
   depending on a cron to roll it over — self-contained from Quests'/Guild Contracts' own shared
   weekly rotation, since poison mitigation is purely personal and there's no shared pool to reset.
   `workFactory.computePoisonMitigation(poisonMitigation, now)` is the pure function that reads the
   user's `poisonMitigation: { weekTag, weeklyHitCount }` field, treats a `weekTag` mismatch as a fresh
   week (same tag-compare staleness pattern Quests uses for its own per-user baselines), and returns
   the reduction to apply plus the object to persist.

   **The week boundary is 8pm ET Monday, matching Quests/Guild Contracts/Mercenary weekly quests
   (fixed 2026-09-14, player reports things "looked off" between systems)** — those three only ever
   actually rotate once the shared 8pm ET cron fires and finds the calendar day is Monday (see
   [tower.md](tower.md)/`backgroundEvents.js`), so their week runs [Monday 8pm ET, next Monday 8pm ET),
   not [Monday 12am ET, ...). `getCurrentWeekTag` used to walk backward one raw millisecond-day at a
   time to the most recent REAL-MIDNIGHT Eastern Monday — a boundary a full ~20 hours earlier than the
   other three systems, so for most of every Monday a player's poison/mimic weekly counter had already
   reset to the new week while Quests/Guild Contracts/Mercenary weekly quests were still serving last
   week's content. Rewritten with the same calendar-integer arithmetic (Eastern date parts via `Intl`,
   `Date.UTC` purely as a calendar-math helper, never raw ms) `dailyStreakFactory.js`'s own
   `getStreakDayString` uses, for the same DST-safety reason. Deliberately still formatted via
   `toLocaleDateString` (not a zero-padded ISO string) so the fix only actually changes the computed
   tag during the specific Monday-before-8pm window it targets — every other moment of the week
   produces a byte-identical tag to before, so no unrelated player's stored `weekTag` goes stale just
   from this fix shipping.

   Reaching the 10th hit in one week (a real stretch of bad luck) unlocks the `toxic_tolerance`
   achievement — a **lifetime** `totalPoisonMilestonesReached` counter (distinct from the
   weekly-resetting `weeklyHitCount`, since achievements need a monotonic stat) increments exactly
   once per qualifying week, the moment `weeklyHitCount` first reaches 10, not on every hit past it.

   Fixed a latent bug in `dynamoHandler.calculateWorkTimerValue` while wiring this up: it computed the
   actual cooldown from an equality check (`cooldownTime === Work.POISON_POTATO_TIMER_INCREASE_SECONDS`
   ? use it : fall back to the default `WORK_TIMER_SECONDS`) instead of just using whatever
   `cooldownTime` was passed in — harmless while every caller only ever passed one of those two exact
   constants, but it would have silently discarded any reduced/variable poison lockout. Now just uses
   `cooldownTime` directly; behavior-preserving for every other existing caller.

   **2026-08-25 follow-up bug, player-reported**: `calculateWorkTimerValue` rolled a companion's
   `workCooldownSkipChance` (Fieldmouse/Spudsprite/Mochi) *unconditionally*, before ever looking at
   what `cooldownTime` it was even given — so a skip proc on a Poison Potato hit collapsed the real
   lockout down to "ready now" outright, on top of firing `work.js`'s `_cooldownSkippedByCompanion`
   auto-chain into an immediate extra `/work` call. That chained call's own normal
   `WORK_TIMER_SECONDS` write was the last one to land, so a poisoned player who also happened to
   proc a skip saw a bare 5-minute wait instead of the real (mitigated) lockout — the punishment
   silently vanished. Fixed by gating the skip roll on `cooldownTime === Work.WORK_TIMER_SECONDS`
   (dynamoHandler.js): only a genuinely standard-length cooldown is skippable now. Guinea Pig's
   immune poison branch still passes `WORK_TIMER_SECONDS` itself (see above — that hit was already
   designed to carry no lockout), so at the time this landed it was unaffected and stayed skippable
   exactly as before **(superseded 2026-09-07, see below — it no longer is)**; every other ordinary
   `/work` scenario is unaffected too, since they all already passed `WORK_TIMER_SECONDS`. 2 new
   tests in `dynamoHandler.test.js`'s `calculateWorkTimerValue` describe block (standard cooldown
   still skippable on a forced-low `Math.random` roll; an elevated Poison-style cooldown is never
   skipped on the same forced-low roll, and never sets `_cooldownSkippedByCompanion`). Full suite
   green (472/472, up from 470).

   **2026-09-07 follow-up, direct instruction ("make poison and mimics stop chained works")**: the
   `cooldownTime === Work.WORK_TIMER_SECONDS` gate above only ever distinguished cooldown *duration*,
   not whether the scenario should be chainable at all — and two loss/no-lockout scenarios genuinely
   need the standard duration while still being ineligible to chain: Guinea Pig's immune Poison
   branch (see directly above) and Mimic Potato (`handleMimicPotato` — always
   `WORK_TIMER_SECONDS`, no lockout of its own to elevate). Both could still roll a companion or
   World Boss `cooldownSkip` proc and auto-chain an extra `/work` call despite being loss-flavored,
   the exact class of bug the 2026-08-25 fix above was meant to close. Fixed by adding a second,
   independent `skippable` parameter: `calculateWorkTimerValue(userDetails, cooldownTime, skippable
   = true)` (dynamoHandler.js) — the skip-roll block now gates on `skippable && cooldownTime ===
   Work.WORK_TIMER_SECONDS`. `workFactory.js` now passes `skippable: false` explicitly at three
   call sites: Guinea Pig's immune Poison branch, the non-immune Poison branch (already
   structurally blocked by its elevated `lockoutSeconds` never numerically equaling
   `WORK_TIMER_SECONDS` under today's discrete mitigation tiers — passed `false` anyway for
   explicitness rather than relying on that coincidence), and `handleMimicPotato`. New tests: 1 in
   `dynamoHandler.test.js` (`skippable=false` blocks the roll even on a standard cooldown with a
   companion proc guaranteed via a forced-low `Math.random`) and 1 in `workFactory.test.js`
   (`handleMimicPotato` calls `calculateWorkTimerValue` with `skippable: false`); the 5 pre-existing
   `workFactory.test.js` assertions on Poison's call shape were updated to expect the new trailing
   argument. Full suite green (1117/1117).

   Guinea Pig's full poison immunity is unaffected and unchanged — an immune hit doesn't touch
   `poisonMitigation` at all (there's no loss/lockout to mitigate), so it doesn't build weekly-hit
   progress or count toward the milestone either.

   **Cooldown-skip overhaul (2026-09-05, direct instruction)** — every percent-based "reduce
   cooldown by X%" mechanic across the app is being converted into a "chance to skip the
   cooldown entirely, then auto-chain another attempt" mechanic, generalizing this exact
   `workCooldownSkipChance`/World Boss `cooldownSkip` pattern. For `/work` specifically, the
   guild's own selected `workTimer` buff (`guildBuffFactory`) and Spud Keep's holder-wide
   cooldown perk — both previously a deterministic `time -= cooldownTime * 1000 * reduction`
   subtraction inside `calculateWorkTimerValue` — are now folded into the SAME combined roll
   the companion perk and World Boss buff already used, via the new
   `src/utils/cooldownFactory.js` (`combineSkipChance`/`rollCooldownSkip`/`pickSkipSource`):
   all four sources' chances are combined via `1-∏(1-pᵢ)` (the standard independent-probability
   formula, switched from a straight sum the same day — see "Stacking formula switched to
   1-∏(1-pᵢ)" below) and capped at 60% (`DEFAULT_SKIP_CHANCE_CAP`, lowered from 90% on
   2026-09-05, direct instruction, alongside `Work.MAX_COOLDOWN_SKIP_CHAIN_LENGTH` 15 → 10 —
   both were the tail end of this same overhaul, pulled in once every source in the
   app had been folded into this one mechanic), rolled ONCE, and on a hit the
   winning source is picked (weighted by its own raw chance, cosmetic only — never affects
   whether the skip happened) purely to pick which flavor line shows in the result embed. A
   miss now gets the FULL cooldown, never a partial reduction — this is a real behavior change
   from before (a guaranteed partial discount every time, now a full-or-nothing roll with the
   same average outcome), not just a mechanical reskin. `_cooldownSkippedByCompanion` (kept as
   the field name for backward compatibility with every existing read site) now also carries
   `{source:'guildBuff', label}` and `{source:'spudKeep'}` shapes alongside the pre-existing
   companion-id string and `{worldBuffBossName}` object —
   `embedFactory.buildCooldownSkipField` branches on all four. 7 new/updated tests in
   `dynamoHandler.test.js` and a new `cooldownFactory.test.js` (12 tests) cover the combine/roll
   math directly and the real wiring (guild lookup, attribution shape, miss leaves the full
   cooldown). The same conversion was applied to `/take-bounty`, `/rob-npc`, and Guild Raid —
   see [mercenary-bounties.md](mercenary-bounties.md) and [guilds.md](guilds.md) for those.

   **Missed-roll visibility fix (2026-09-05, player-reported)**: "the embeds no longer have a %
   cooldown reduction... if it doesn't skip they should at least know what the chance was so its
   not hidden." Before this, a MISS showed nothing at all — the old deterministic "-X% cooldown"
   display was gone, but so was any number, leaving a player with an equipped Fieldmouse/Spudsprite/
   Mochi (or a live guild/Spud Keep buff) with no way to tell whether they even had a real shot.
   Fixed by stamping the actual combined chance that was rolled, hit or miss, as a second transient
   field (`userDetails._cooldownSkipChance`, same never-persisted pattern as
   `_cooldownSkippedByCompanion`, set in `calculateWorkTimerValue` right after `combineSkipChance`
   runs). `embedFactory.buildCooldownSkipField(cooldownSkipSource, missedSkipChance = 0)` now
   branches three ways: a hit shows its own flavor field (unchanged); a miss with a nonzero chance
   shows a new "🎲 Cooldown Skip Chance: X% — no luck this time" field; a miss with nothing in play
   at all (chance is exactly 0) shows nothing, same as before. Every `create*Embed` function that
   already took `cooldownSkippedByCompanion` gained a new trailing `missedCooldownSkipChance = 0`
   param threaded through to `buildCooldownSkipField` — `createWorkEmbed`,
   `createPoisonPotatoEmbed`, `createMimicPotatoEmbed`, `createCompanionEncounterEmbed`,
   `createAncientPotatoEmbed`, and (via their own `cooldownSkipSource` params)
   `createBountyResultEmbed`/`createRobNpcResultEmbed`/`createRaidEmbed`. The three non-`/work`
   commands (`/take-bounty`, `/rob-npc`, Guild Raid) only ever populate this on a WIN whose roll
   missed — a loss never rolls at all, so there's genuinely nothing to report there (matches the
   existing win-gated skip rule exactly). 7 new tests across `embedFactory.test.js` (the new
   branch plus a hit-suppresses-it case) and existing assertions added to
   `takeBountyCooldownSkip.test.js`/`robNpcCooldownSkip.test.js`/`startRaidCooldownSkip.test.js`'s
   own win-miss cases. Full suite green (1075/1075, up from 1068).

   **Stacking formula switched to 1-∏(1-pᵢ) (2026-09-05, direct instruction)** — same-day
   follow-up, after a player asked whether the stacking could be made "logarithmic instead of
   additive" and a worked example was walked through: 24% (Spud Keep) + 21% (companion) + 9%
   (guild buff) was a flat 54% under the original sum-then-cap, vs. ~45.4% under
   `1-(1-.24)(1-.21)(1-.09)` — confirmed, then "lets do that." `cooldownFactory.combineSkipChance`
   now computes `1 - ∏(1-pᵢ)` (the standard way to combine independent probabilities) instead of
   summing, still capped at `DEFAULT_SKIP_CHANCE_CAP` (60%) as a hard ceiling on top. The
   original sum was a knowing simplification kept only for continuity with these same values'
   prior life as flat percent REDUCTIONS (see `raidFactory`'s old `totalRaidTimerReduction`) —
   this is the follow-up that actually switches to the probabilistically correct formula, and it
   naturally produces diminishing returns on its own (each additional source contributes less
   than its raw chance the more sources are already stacked), rather than relying entirely on
   the cap to do that job. Every existing caller is unaffected — `combineSkipChance`'s signature
   and every call site are unchanged, only the math inside changed. 2 new tests in
   `cooldownFactory.test.js` (the general formula, and the exact worked example from the
   instruction) plus the existing "sums multiple sources" test rewritten for the new expected
   value. Full suite green (1096/1096, up from 1095).

   **Companion's own bonus made additive and uncapped (2026-09-28, direct instruction)** —
   "make companion skip chance additive after the rest of the skip chances have calculated.
   Also allow it to bring users over the 60% skip chance cap unbounded." A genuine carve-out
   from the "every source stacks via `1-∏(1-pᵢ)`, capped at 60%" rule above:
   `cooldownFactory.combineSkipChanceWithCompanionBonus(sources)` (new function) pulls the
   `"companion"`-keyed source out of the list, runs `combineSkipChance` on the remaining five
   (world buff, guild buff, Spud Keep, Mercenary Buff, Trading Post potion — still combined
   and capped at `DEFAULT_SKIP_CHANCE_CAP` exactly as before), then adds the companion's raw
   chance flat on top with no ceiling. `dynamoHandler.calculateWorkTimerValue` (the real roll)
   and `embedFactory.createSkipChancesEmbed`'s `/work` field (the read-only `/skip-chances`
   preview) both switched from `combineSkipChance` to this new function — the two can never
   drift apart, same discipline every prior change to this mechanic followed. Only `/work`'s
   own source list (`dynamoHandler.getWorkCooldownSkipSources`) ever carries a `"companion"`
   key — Bounty/Heist's (`mercenaryFactory.getMercenaryCooldownSkipSources`) and Guild Raid's
   (`startRaid.getRaidCooldownSkipSources`) own source lists never do, since a personal
   companion perk has no meaning against a guild-scoped raid timer or has never been wired to
   either of those two systems in the first place — so this is scoped purely to `/work`, both
   of the other two systems' skip chances are entirely unchanged (still plain
   `combineSkipChance`, still capped at 60%). `createSkipChancesEmbed`'s own description text
   updated to say so explicitly, so a player checking `/skip-chances` isn't left thinking the
   60%-cap line applies uniformly across all three systems when it no longer does for `/work`.
   `pickSkipSource`'s own cosmetic attribution roll (which source's flavor text shows on a hit)
   is untouched — still weighted by every source's raw chance from the FULL original list
   (companion included), which stays sensible regardless of scale.

   **DB-cost implication, flagged not blocked**: `roadmap.md`'s "Cooldown-skip chain read/write
   consolidation" analysis (see this file's own "Cooldown-skip chain" section below) assumed
   realistic `/work` skip chance tops out at 60%, averaging ~0.2-1.5 extra auto-chain links per
   invocation even at that ceiling. A companion's own `workCooldownSkipChance` perk maxes out
   around 20% (Mochi, Mythic tier) — stacked on top of an already-60%-capped rest of the stack,
   a maxed-out player's real total can reach ~80%, averaging closer to ~3.5 extra chain links
   per `/work` call (still hard-bounded by `Work.MAX_COOLDOWN_SKIP_CHAIN_LENGTH` — 10 as written
   here 2026-09-28, lowered again to 5 on 2026-09-30, direct instruction: "Lower max work skips to
   5 instead of 10" — see that constant's own "a safety valve, not a balance lever" comment, which
   already anticipated a high skip chance driving deeper chains). A real, bounded increase in
   per-call DB cost for a companion-invested player, not a runaway/infinite risk — worth knowing
   given the existing architectural analysis's own numbers, not a reason this change wasn't made
   as asked. The lower cap only shrinks this further; see the "Cooldown-skip chain" section below
   for the note on how it affects that section's own numeric analysis.

   **Tests.** `combineSkipChanceWithCompanionBonus` — 5 new tests in `cooldownFactory.test.js`
   (additive stacking, the other sources still cap at 60% before companion's addition, no-op
   when `combineSkipChance` would already, a zero-chance/no-companion source adds nothing, a
   strong enough companion can push the total past 100%). `dynamoHandler.test.js` — 3 new tests
   under a new `calculateWorkTimerValue companion additive/uncapped skip chance` describe block
   (the stamped `_cooldownSkipChance` reflects the new total; a roll that would have MISSED
   under the old flat-60%-cap now HITS; with no companion equipped the total still caps at 60%
   exactly as before). `embedFactory.test.js` — 1 new test confirming `/skip-chances`' own
   `/work` field shows the same past-60% total. Full suite: **122 suites / 2219 tests, all
   passing** (up from 2210).

   **Cap raised back 40% → 60%, plus a per-link chain decay (2026-12-23, direct instruction)** — the
   LIVE cap is now **60%** (`cooldownFactory.DEFAULT_SKIP_CHANCE_CAP`; the 40% figures below are history).
   New `cooldownFactory.SKIP_CHAIN_DECAY = 0.05` and `applyChainDecay(total, chainDepth)`: every skip
   already won earlier in the SAME chain lowers the next link's chance by 5 points, subtracted from the
   whole combined total (so `/work`'s uncapped companion bonus is eroded first and nothing is exempt),
   floored at 0, until a link misses or the chain-length cap is reached. Applied at all four chaining
   systems: `/work` (`dynamoHandler.calculateWorkTimerValue` reads a transient `userDetails._workChainDepth`
   that `work.js`'s loop stamps each link, the same pattern as `_cooldownSkippedByCompanion`), Bounty
   (`takeBounty.resolveCooldownSkipForLink`, both the regular and Stat chains), Heist/`rob-npc`
   (`robNpc.js`), Guild Raid (`startRaid.resolveRaidCooldown`, from `resolveRaid`'s `chainDepth`).
   Why: at 40% a few ordinary sources already hit the ceiling and a companion's uncapped bonus swamped
   everything else, so workTimer buffs/Spud Keep/Griseous/potions were irrelevant at endgame; the higher
   ceiling makes them count and the decay keeps long chains from becoming near-certain. Visibility: a
   missed roll's field (`buildCooldownSkipField`) already showed the rolled %, which is now the decayed
   figure, and says so; `/skip-chances` states the decay and that its figures are a chain's first roll.
   Modelled effect (cap-5 chains): light sources + a big companion slightly nerfed (e.g. 25% sources +
   35% companion 2.38 → 2.20 expected works), heavy sources buffed (55% sources, no companion 1.66 → 2.02;
   with a 35% companion 3.29 → 4.06). Mimic/Poison were already non-skippable, so they still end a chain.

   **`DEFAULT_SKIP_CHANCE_CAP` lowered again, 60% → 40% (2026-09-30, direct instruction:
   "Reduce max skip chance for work/raid/bounty/rob-npc/etc to cap at 40% instead of 60")**.
   Every "60%" figure in the sections above was accurate as of its own date — left as history,
   not rewritten — but the LIVE cap as of this update is 40%. Same single constant
   (`cooldownFactory.js`), same four consumers (`/work` via
   `combineSkipChanceWithCompanionBonus`, Guild Raid, Bounty, Heist/`rob-npc` via plain
   `combineSkipChance`), no call site passes an explicit override — one constant change covers
   all of them. `/work`'s own companion bonus is still added ON TOP of this cap, uncapped
   (2026-09-28's own change above, untouched by this instruction) — so a maxed companion can
   still push `/work`'s real total well past 40%, same as it could push past 60% before; only
   the shared BASE cap moved. Every hardcoded "60%"/"0.6" worked example across
   `cooldownFactory.test.js`, `dynamoHandler.test.js`, and `embedFactory.test.js` was
   re-derived against the new cap (the ORIGINAL "24%+21%+9% ≈ 45.4%" stacking-formula worked
   example now needs an explicit non-default cap argument to isolate the formula from the
   now-lower default, since 45.4% itself exceeds 40%). Full suite: **122 suites / 2240 tests,
   all passing** (0 net new tests — every fix was an existing assertion re-derived in place).

   **Visibility**: the reduction has to actually show up on the result, or it's just a quieter
   cooldown nobody notices. `handlePoisonPotato` now returns `{ potatoesGained, immune,
   mitigationInfo }` instead of a plain number (same "return an object, not just the number" shape
   `handleAncientPotato`/`handleCompanionEncounter` already use for the same reason) — the non-immune
   branch's `mitigationInfo` carries `{ reduction, lockoutSeconds, hitNumberThisWeek,
   milestoneJustReached }`. A new `embedFactory.createPoisonPotatoEmbed` (separate from the generic
   `createWorkEmbed`, mirroring why Ancient/Companion encounters already needed their own) adds a
   **Cooldown:** field showing the actual lockout length, which hit number this week it was, and the
   %-softer figure, plus a one-time 🏅 callout field the exact hit that crosses the 10-hit milestone.
   `mitigationInfo` is `null` on the Guinea Pig branch, so the embed just shows the plain gain with no
   mitigation fields — nothing to report.

**Reward-text convention** (player feedback — see below): every potato-paying encounter's flavor text
ends on a "bag of potatoes" phrase whose *size word* scales with that encounter's actual reward tier,
not with whichever adjective a given mob's writer happened to pick. Previously each of the 9
`regularWorkMobs` entries used a different intensity word ("bountiful harvest," "considerable
reward," "fair share," etc.) despite paying the exact identical formula — worse, "bountiful harvest"
was independently reused by both a Regular-tier mob (1x) and by Large Potato itself (10x), so the
words carried no real signal about magnitude at all. Standardized ladder, low to high:
- Regular (all 9 `regularWorkMobs`): "a bag of potatoes"
- Large: "a hearty bag of potatoes"
- Metal (success): "a bountiful bag of potatoes" (plus the stat-buff callout, see below)
- Golden: "an overflowing bag of potatoes"

Sweet Potato/Taro Trader are exempt — they don't pay potatoes at all (a stat buff and starches,
respectively), so forcing "bag of potatoes" language onto them would be actively misleading. Poison
Potato is also exempt — it's a loss, not a reward, and already has its own distinct "something bad
happened" voice that was never part of this inconsistency.

### Metal Potato (success, 10% of Metal rolls)

Potato gain: formula ×20, capped `Work.MAX_METAL_POTATO(100000)`. Plus **permanent** stat buffs
added to `sweetPotatoBuffs`:
- `workMultiplierAmount += 0.6`
- `passiveAmount +=` 1.5× current passive, rounded to nearest 10000, minimum +10000, capped at
  +500000 total gain
- `bankCapacity +=` 1.5× current bank capacity, rounded to nearest 50000, minimum +50000, capped at
  +5,000,000 total gain

Metal Potato failure: 0 potatoes, just resets the timer.

### Ancient Potato (0.05% roll — `workFactory.js`'s `handleAncientPotato`)

The one scenario whose main payoff is guild/mercenary-facing rather than purely personal: if the
roller is in a guild, `guild.raidTimer` is reset to `Date.now()` — the guild's raid cooldown is
ready immediately, regardless of how much was left on it (a no-op if solo, or if nothing was on
cooldown). **Added 2026-10-04 (direct instruction):** if the roller `isMercenary`, their own
`bountyTimer` is reset to `0` the same way — `bountyTimer` stores the timestamp of the *last*
bounty attempt (compared as time-since, unlike `raidTimer`'s time-until), so `0` reads as "ready
now," the same value a brand-new account starts at. Both resets are unconditional — they land
regardless of which of the three personal-reward branches below fires. Separately, the roller gets
exactly one of three personal rewards, checked in this order. **History:** from 2026-08-22 to
2026-10-04, `Work.ANCIENT_POTATO_PAYOUT_CHANCE` (25%) was rolled first whenever branch 1 or 2
would otherwise apply — a hit pre-empted either stat-bump branch uniformly and fell through to
branch 3's potato payout instead, so a stat bump wasn't the guaranteed outcome of every eligible
Ancient roll. **Removed 2026-10-04 (direct instruction)** — a stat-bump branch (1 or 2) is now the
guaranteed outcome whenever a track is eligible for one; branch 3's potato payout only fires once
every track is already maxed on both shop and regrade. The constant itself was deleted from
`constants.js` along with the roll.
**What an Ancient gives, in order (verified 2026-11-22).** (1) A free regrade step on a random track that is shop-maxed
and below its `REGRADE_CAPS` entry (work multi, passive, bank; Work Chain is not a candidate); (2) if no track qualifies, the
next free shop tier on a random track that is not shop-maxed; (3) if neither grants anything, a **potato payout**:
`calculateGainAmount(workGain x 60, Work.MAX_ANCIENT_POTATO (300,000), ...)` times the player's effective multiplier (work multi
plus guild/merc/companion/rebirth/world/potion bonuses and catch-up), after the 5% house tax. A player maxed on all three tracks
therefore gets potatoes, about 300,000 x multi x 0.95 once server wealth lifts `workGain` past 5,000. The guild raid cooldown reset
and, for mercenaries, the bounty cooldown reset apply in every case.

**Float-noise fix (2026-11-22, player-reported).** "Shop-maxed" is `isShopBaseMaxed(base, shopId)` (tolerance 1e-6), not a strict
`>=`. The base is reconstructed as raw - `sweetPotatoBuffs` - `regradeAmount`, and independent `+=` accumulations of fractional
grants leave it a hair off the true tier (99.99999999999915 for a maxed 100). `computeBaseDrifts` only heals drift above 1e-6, so
that noise persisted, and a strict comparison read a finished shop as unfinished: a player one regrade from maxing work multi got
Ancients that found no eligible track, fell to the shop branch, matched no tier and granted **nothing** while still resetting
cooldowns. The same comparison sat in `checkRebirthEligibility`. `/regrade` itself was never affected (its base is rounded). The
shop branch now also falls through to the potato payout when it cannot match a tier, so an Ancient never lands empty, and a
`regradeAmount` that sits on no tier boundary is not offered a free step (it used to throw reading `.increase` of undefined).

1. **Free regrade step** on a random track that's shop-maxed but not yet at `REGRADE_CAPS`. Grants
   that track's current tier's real `increase` **in full**, for free, written straight into
   `regrades.X.regradeAmount` — the exact same write shape a successful `/regrade` purchase at that
   tier uses, just without the cost or the roll, **except that `regrades.X.failStack` is kept**
   (2026-11-02, see "Pity stack carried through the free step" below), where a paid success resets it
   to 0. A track
   only qualifies here if its base (shop-purchased) value already equals that shop's max —
   matching `regrade.js`'s own `hasRequiredBaseAmount` gate exactly, since `/regrade` itself refuses
   to touch a track that isn't shop-maxed yet regardless of `REGRADE_CAPS`.

   **Nerf/restore history.** **Nerfed 2026-08-22** (`balance-audit.md`'s same-day entry, direct
   instruction) after being quantified at **97x-475x** a same-roll Golden Potato in
   potato-equivalent terms (what that tier actually costs to buy, pity-adjusted) — Ancient bypassed
   `/regrade`'s cost and fail chance entirely while still rolling 3x more often than Golden. The
   nerf cut this to only `Work.ANCIENT_REGRADE_GRANT_PERCENT` (10%) of the tier's `increase`,
   credited as a flat `sweetPotatoBuffs`-style bonus rather than real regrade progress — deliberately
   **not** written into `regrades.X.regradeAmount`/`failStack` at all, since a partial amount can't
   land on a tier's exact `currentRegradeAmount` checkpoint the way `regrade.js`'s own tier lookup
   (an exact match) requires. **Restored to the full amount 2026-09-22** (direct instruction: "fix
   it to just simply give the regrade and actually go under the regrade stat at 100% value") — the
   original 97x-475x-a-Golden-Potato valuation was accepted as the intended payoff for this branch
   after all, given how much rarer Ancient is than Golden. The embed field wording moved with it:
   "Permanent Bonus:" (the nerf-era label, since it genuinely wasn't a regrade) is now
   "Free Regrade:" again, matching what the mechanic actually does. Ancient's own roll odds were
   deliberately left untouched by either the 2026-08-22 nerf or this restore — see the audit entry
   for the original reasoning. **Halved 2026-08-23** anyway, by separate direct instruction,
   unrelated to that curve-steepness reasoning:
   0.3% → 0.15% (`eventFactory.js`'s `workProbability[WORK_SCENARIO_INDICES.ANCIENT]`, `.003` →
   `.0015`). This number is duplicated in four places that all had to move together —
   `eventFactory.js`'s constructor (`workProbability` and the cumulative `workChances`),
   `setBaseWorkProbability`/`setBaseWorkChances` (the post-special-event reset pair), and `work.js`'s
   own `workScenarios[].chance` baseline (which those methods overwrite via `setWorkScenarios`
   whenever an event starts or ends, but which is the *live* value the rest of the time — nothing
   enforces these four copies staying in sync at runtime, so any future change to Ancient's odds has
   to touch all four again). Mimic (0.129→0.1275) and Golden Yam (0.130→0.1285) shifted down in the
   cumulative tables to match,
   keeping their own slice widths unchanged; Regular (the fixed-at-1 catch-all) absorbs the freed
   0.15%. Covered by `eventFactory.test.js` (new file — this module had zero prior test coverage),
   which locks down that `workProbability`/`workChances` stay in sync and that the post-event reset
   methods return to the same baseline.
   **Halved again 2026-08-29** (direct instruction: "lower ancient potato odds under golden
   potato" — confirmed still reachable first, since 0.05% is the same order of magnitude as Golden's
   own already-reachable 0.1%, just twice as rare): 0.15% → 0.05% (`.0015` → `.0005`), now genuinely
   rarer than Golden Potato's own flat 0.1% floor rather than sitting above it — "Ancient" finally
   reads as the rarest encounter in the game. The same four places moved together again (Mimic
   0.1275→0.1265, Golden Yam 0.1285→0.1275, `work.js`'s own `workScenarios[].chance` baseline), and
   `eventFactory.test.js` gained a direct "rarer than Golden" regression alongside the updated exact
   value, so a future retune of either can't silently invert the ordering again without a test
   catching it.
2. **Free shop upgrade**, if no track qualifies for (1) — i.e. nothing is shop-maxed yet. Grants the
   next shop tier on a random not-yet-maxed track for free, mirroring `buy.js`'s own success-write
   effect (base lands exactly on the new tier, sweet/regrade untouched) — now as an atomic ADD of just the
   tier gap to the raw stat rather than an absolute `newBase + sweetPotatoBuffs + regradeAmount` SET
   (2026-10-11, see "Atomic stat writes" under Personal shops).
3. **Potato payout**, if every track is fully maxed on *both* shop and regrade — formula ×60
   (between Metal's ×20 and Golden's ×100), capped `Work.MAX_ANCIENT_POTATO(300000)`. Like every
   `*_MAX_*_POTATO` constant, this caps the base amount before the player's own multiplier scales it
   up, not the final payout — "less than Golden" holds through the base-factor ratio (60 vs 100),
   not an absolute ceiling on the result.

`workRegradeTiers`/`passiveRegradeTiers`/`bankRegradeTiers` and `REGRADE_CAPS` live in
`constants.js` (moved there from being private to `regrade.js`, mirroring how `shops` already
worked) specifically so this scenario can look up a player's real current tier without duplicating
regrade.js's tier data.

### Mimic Potato (1% roll — `workFactory.js`'s `handleMimicPotato`)

A second flavor of loss alongside Poison Potato, but it raids `bankStored` instead of liquid
`potatoes` — the bank protects from `/rob`, not from this. Loss is `bankStored *
Work.MIMIC_POTATO_BANK_PERCENT(.015)`, capped at `Work.MAX_MIMIC_POTATO_LOSS(2500000)` so one
unlucky roll can't gut a well-off player's entire bank in a single hit. A player with nothing
banked simply loses nothing — no special-casing, the math resolves to 0 on its own. Catch-up
intentionally doesn't apply, same reasoning as Poison. Recorded in `totalLosses` like every other
loss.

**Halved 2026-09-04, direct instruction** ("the scaling potato hit on it is getting very high for
players and its feeling a bit too painful") — was `.03`/`5000000`. At the time Mimic had no weekly
bad-luck mitigation and no companion counterplay (nothing plays Guinea Pig's role here) — every hit
landed at full, unmitigated force every time. A straight numbers cut (both the percent and the cap)
was the requested fix rather than adding a new mitigation mechanic.

**Weekly mitigation added 2026-09-05, direct instruction** ("implement the metal potato weekly
penalty decay up to a max of -90% penalty similar to poison", corrected to Mimic Potato). Mirrors
`PoisonMitigation`'s exact escalating-then-capped shape as its own `MimicMitigation` constant
(`constants.js`) — same numbers, since Mimic shares Poison's 1% rarity tier and the request asked
for parity: 0% on the 1st hit this week, -15%/-30%/-45% on the 2nd–4th, capped at -60% from the 5th
hit onward — originally a milestone jump to -90% kicked in on the 10th+ hit, removed entirely
2026-09-24 (see below) — resetting every Monday (`workFactory.getCurrentWeekTag`).
`workFactory.computeMimicMitigation(mimicMitigation, now)` is a
standalone mirror of `computePoisonMitigation` (not a shared helper — same "mirrored, not shared"
convention `isMondayEST`'s own comment documents for these tiny per-mechanic pure functions), reading
a new `mimicMitigation: { weekTag, weeklyHitCount }` user field (defaulted in
`dynamoHandler.getDefaultUserFields`, same shape as `poisonMitigation`).

**Prospector exception (2026-09-23), superseded universally the next day (2026-09-24)** — see the
full writeup under Poison Potato mitigation above; `computeMimicMitigation` mirrored
`computePoisonMitigation`'s own `hasProspector` parameter, then had it (and `MILESTONE_REDUCTION`
itself) removed again the very next day once the 90% milestone reduction was dropped for every
player, not just Prospector owners. `reduction` now caps at `MAX_REDUCTION` (60%) unconditionally,
same as Poison.

Unlike Poison, Mimic has no cooldown lockout to mitigate — the reduction only ever softens the bank
loss itself, applied *after* the `MAX_MIMIC_POTATO_LOSS` cap (the cap is "the worst a single hit can
be," mitigation then softens that same worst case further). No companion counterplay exists for
Mimic in the sense of a Guinea-Pig-equivalent immunity — see **Mimic Slaying** below for the
2026-09-10 mechanic that finally gives every player a way to avoid the loss outright.

`handleMimicPotato` now returns `{ potatoesLost, mitigationInfo, killedMimic, hoardPayout,
hoardRemaining }` (the last three added by Mimic Slaying below) instead of a plain number (same
shape change `handlePoisonPotato` went through for the same reason — see above). A new
`embedFactory.createMimicPotatoEmbed` (separate from the generic `createWorkEmbed`) shows a **Bank
Loss:** field with the hit number this week and the %-softer figure on a loss, plus the one-time 🏅
callout on the exact hit that crosses the 10-hit milestone.

**Achievement added, weekly milestone doubled up (2026-09-10, direct instruction: "add ability for
mimics to die").** The 10-hits-in-a-week milestone above originally shipped with no achievement
("none was requested" at the time) — that's since changed alongside the kill mechanic below, and a
second, harder tier (20 hits/week) was added for BOTH Poison and Mimic at the same time:
- `MimicMitigation`/`PoisonMitigation` each gained `SECOND_MILESTONE_HIT_THRESHOLD: 20`.
  `computeMimicMitigation`/`computePoisonMitigation` now also return `milestone20JustReached` — the
  exact same one-shot-crossing check `milestoneJustReached` already used, just at 20 instead of 10.
  This does **not** change `reduction`'s value at all — `reduction` caps at `MAX_REDUCTION` for
  every hit regardless of milestone (the former 90% milestone reduction at hit 10 was removed
  entirely 2026-09-24 — see above); it's purely a second lifetime counter + achievement layered
  on top, same as it always was.
- New lifetime user fields (defaulted to 0 in `getDefaultUserFields`, healed lazily like every
  other field): `totalMimicMilestonesReached` (the Mimic parallel to the pre-existing
  `totalPoisonMilestonesReached`), `totalPoisonMilestones20Reached`, `totalMimicMilestones20Reached`.
  `handlePoisonPotato`/`handleMimicPotato` bump whichever counter(s) just crossed, mirroring the
  existing `totalPoisonMilestonesReached` write exactly. A Mimic kill (see below) still bumps these
  the same as a loss would — a kill still "counts" as an encounter toward the weekly milestone,
  matching the precedent Guinea Pig's immune Poison branch already set (everyone goes through the
  exact same weekly tracking regardless of outcome).
- Three new `Achievements` entries (all threshold 1): `mimics_favorite_mark`
  (`totalMimicMilestonesReached`), `immune_to_venom` (`totalPoisonMilestones20Reached`),
  `mimics_best_customer` (`totalMimicMilestones20Reached`) — see
  [achievements.md](achievements.md) for the full writeup.

**`immune_to_venom` raised to 40 hits/week and given a real benefit (2026-09-27, direct
instruction — the first achievement tied to an actual gameplay mechanic, not just a badge).**
`PoisonMitigation.SECOND_MILESTONE_HIT_THRESHOLD` went from `20` to `40` — Mimic's own identical
constant (`MimicMitigation.SECOND_MILESTONE_HIT_THRESHOLD`) and `mimics_best_customer` are
untouched, no benefit was requested there. Once a player holds `immune_to_venom`,
`handlePoisonPotato` now checks `(userDetails.achievements || []).includes('immune_to_venom')`
(read from BEFORE this hit — the achievement is only unlocked at the end of the request, so the
exact hit that crosses the new 40-hit bar still gets the normal reduction-based lockout, not the
benefit; it kicks in starting with the player's next Poison hit) and, if true, sets `lockoutSeconds`
to a flat `Work.POISON_IMMUNE_LOCKOUT_SECONDS` (300 — 5 minutes) instead of running the usual
`Math.floor(POISON_POTATO_TIMER_INCREASE_SECONDS * (1 - reduction))` calculation at all — a fixed
override, not an extra layer of reduction on top. Only affects the lockout duration; the potato
LOSS itself still follows the normal weekly reduction unchanged. Scoped to the non-Guinea-Pig branch
only (`!immune`) — Guinea Pig's own perk already skips the lockout entirely, a strictly bigger
benefit, so this override would be a no-op there anyway. `mitigationInfo.venomImmuneLockout` (new
boolean) lets `embedFactory.createPoisonPotatoEmbed` show a distinct "🏅 Immune to Venom" cooldown
line instead of the usual hit-count/reduction phrasing, which would otherwise look inconsistent
next to a lockout that no longer actually depends on either.

Raising an already-shipped achievement's threshold exposed a real gap: `achievementFactory`'s
unlock model is one-directional by construction (append-only, never re-validated or revoked) — see
[achievements.md](achievements.md#achievement-tied-gameplay-benefits-2026-09-27-direct-instruction--first-of-a-kind)
for the full reasoning and the one-time `/admin revoke-immune-to-venom` correction this required
(direct instruction: "make sure any users that had it before wouldnt have it complete now").

### Mimic Slaying — a chance to kill the Mimic instead of losing to it (2026-09-10, direct instruction)

Every Mimic Potato encounter, for every player, unconditionally (no companion or rank gate — direct
instruction: "just a normal % chance for everyone on works"), rolls
`Math.random() < MimicSlaying.KILL_CHANCE` (5%, lowered same-day from an initial 10% pick —
direct instruction, before any live playtesting) *after* the loss above is fully computed
(`cappedLoss`/`reduction`/`potatoesLost`), but before either outcome is committed:

- **Kill (5% of encounters)**: the bank loss computed above is discarded entirely —
  `bankStored`/`totalLosses` are untouched. Instead the player claims
  `MimicSlaying.HOARD_PAYOUT_PERCENT` (20%) of a brand-new **global, server-wide hoard**
  (`dynamoHandler.getStatDatabase('mimic_hoard')`, field `hoardPotatoes`), credited to their
  **liquid** `potatoes`/`totalEarnings` (a reward, like Golden Potato — explicitly not `bankStored`,
  since this isn't a bank event). The hoard then shrinks by that exact payout via an atomic
  `dynamoHandler.addStatFields('mimic_hoard', { hoardPotatoes: -hoardPayout })` — skipped entirely
  if the payout would be 0 (an empty or not-yet-existing hoard), same "no point writing a 0 ADD"
  precedent the loss branch below already follows. `workScenarioCounts.mimic` still increments (a
  kill is still an encounter) and the weekly mitigation counter (`mimicMitigation`) and its
  milestone(s) are still tracked exactly as on a loss — see above. Uses the same standard,
  non-elevated cooldown as a loss (`Work.WORK_TIMER_SECONDS`, `skippable: false` — Mimic has no
  lockout of its own to elevate on either branch).
- **Loss (95% of encounters, the pre-existing behavior)**: unchanged, *plus* the shared hoard grows
  by exactly what this player actually lost (`Math.abs(potatoesLost)` — the mitigated amount really
  taken from their bank, not the raw pre-mitigation roll) via
  `dynamoHandler.addStatFields('mimic_hoard', { hoardPotatoes: potatoesLost })`. Skipped if
  `potatoesLost` is 0 (a player with nothing banked), same no-op-write precedent as the kill branch.

This is the exact same atomic-ADD pot pattern Spud Keep's own `potPotatoes` already established
(`spudKeepFactory.js` — `dynamoHandler.addStatFields`/`getStatDatabase`, many concurrent writers,
one shared accruing pot, no read-then-write race) — `mimic_hoard`/`hoardPotatoes` is a direct
naming mirror of `spud_keep`/`potPotatoes`. `getStatDatabase('mimic_hoard')` returns `undefined` on
a fresh server (no row exists yet until the first loss ever writes one), defensively guarded the
same way `spudKeepFactory.js` guards its own read: `... || { hoardPotatoes: 0 }`.

`MimicSlaying.KILL_CHANCE` (5%) and `HOARD_PAYOUT_PERCENT` (20%, geometric decay on withdrawal so
a single kill can never fully drain the hoard) are hand-picked, ballpark numbers — no dedicated EV
audit was requested or done for this addition (explicitly waived, same effort level as this
session's other quick balance additions). `embedFactory.createMimicPotatoEmbed` shows a distinct
"you fought it off!" outcome on a kill (green embed, `mob.descriptionKilled` flavor text, a
**Potatoes Gained:** field instead of **Potatoes Lost:**, and a **⚔️ Mimic Slain!** callout showing
the payout and the hoard's remaining balance) instead of the existing loss framing.

A kill also increments a new lifetime `workScenarioCounts.mimicKilled` counter (distinct from
`workScenarioCounts.mimic`, which counts every encounter regardless of outcome) — this feeds the
**Mimic Slayer** achievement ("Kill a Mimic Potato for the first time", threshold 1), added the
same day as a direct follow-up once Mimic Slaying itself shipped.

### Golden Yam (0.1% roll — `workFactory.js`'s `handleGoldenYam`)

Taro Trader's rare jackpot counterpart — same random-range-scaled-by-`effectiveMultiplier` shape as
Taro, just `Work.GOLDEN_YAM_MULTIPLIER_MIN`–`MAX` instead of Taro's implicit 1–1.5x, so even a
worst-case Golden Yam roll beats a best-case Taro roll for the same player. Grants starches, not
potatoes.

**Repriced against Golden Potato (2026-09-02, direct instruction).** Golden Yam shares Golden
Potato's exact same 0.1% `workScenarios` slice, but the original `MIN(8)`–`MAX(12)` range was never
actually priced against it — at a representative ~10,000-potato starch price that worked out to
only ~80k-123k potato-equivalent per hit, well under Golden Potato's guaranteed 380k-570k
(`MAX_GOLDEN_POTATO(500000) * {.8, 1.2} luck roll * .95` house cut) for the same rarity — "guaranteed"
was aspirational at the time this section was written (Golden Potato's base was still
`workGainAmount`-scaled then, so the range only actually held once server wealth pushed
`workGainAmount` high enough to hit the cap); it became literally true once Golden Potato dropped
that scaling entirely (see above). Retuned to
`MIN(29.23)`–`MAX(43.85)` so `MIN/MAX * 13,000 potatoes/starch` exactly reproduces Golden Potato's
380,000/570,000 range at multiplier 1x — the two jackpots are worth the same at that reference
starch price, genuinely worth less below it and more above it, since starches (unlike Golden
Potato's instant credit) carry real sell-timing risk/upside Golden Potato never had.

### Sweet Potato

Picks one of three equal-weight rewards (no potatoes granted):
- `workMultiplierAmount += 0.2`
- `passiveAmount +=` 1.15× current, min +10000 rounding, capped +100000
- `bankCapacity +=` 1.15× current, min +50000 rounding, capped +1,000,000

All Sweet/Metal-success buffs accumulate in `sweetPotatoBuffs` — a user's profile embed shows the
cumulative total. The exact amount just granted is also shown directly on the result embed itself
(`createWorkEmbed`'s `statGrant` param, a `{type, amount}[]` — 2026-09-18, direct instruction:
"make sweet and metal show the numbers"; previously the description only carried a bare
"(Work Multiplier)"-style label for Sweet Potato with no number at all, and Metal Potato showed
nothing stat-related beyond its potato payout — both relied on the player checking `/profile`
afterward to see what they actually got).

### Taro Trader

Grants `round(getRandomFromInterval(userMultiplier+guildMultiplier, 1.5*(userMultiplier+guildMultiplier)))`
starches. This is the only way to acquire starches other than the shop-driven `maxStarches` cap
increase — see [systems/starch-trading.md](starch-trading.md).

Every handler increments `workScenarioCounts.<type>`, adds 1 to `workCount`, and resets the work
timer — all folded into one combined delta per handler (`{setFields, addFields}`, stashed on
`userDetails._workChainDelta` rather than written directly — see this file's own "`/work`'s
cooldown-skip chain rewritten to one write per chain" section below for why, 2026-10-03). For a
single, non-chained `/work` call that delta still lands as exactly one
`dynamoHandler.updateUserFields` write (see
[architecture/data-model.md](../architecture/data-model.md)); for a cooldown-skip chain of several
links, every link's own delta like this one now accumulates into ONE such write for the whole
chain instead of one per link.

### `/profile` page 3 — Work Encounter Counts

Added 2026-09-30, direct instruction: "Add a new third page to the profile embed that includes an
individual players work encounter counts. For metal encounters include fail and success." Before
this, `workScenarioCounts` (every field listed above — `regular`, `large`, `sweet`, `taro`,
`poison`, `metalSuccess`, `metalFailure`, `golden`, `companion`, `ancient`, `mimic`, `mimicKilled`,
`goldenYam`) was written on every `/work` call but never surfaced anywhere on `/profile` itself —
the only player-facing place it fed into was Quests/Achievements progress checks.

`createUserEmbed` (`embedFactory.js`) grew from a 2-page to a 3-page embed (`totalPages`, `profile.js`'s
own `TOTAL_PAGES`, both bumped 2 → 3); `buildPaginationRow`/`runPaginatedReply`
([architecture/...](../../src/utils/helperCommands.js)) are already fully generic over page count, so
neither needed a change. Page 3's single "Work Encounter Counts:" field lists every
`workScenarioCounts` entry except `mimicKilled` (a bonus lifetime-kill sub-stat of `mimic`, not a
distinct encounter type — left off to match the literal ask), in the same order `work.js`'s own
scenario array rolls against (golden → regular, not alphabetical). Metal Potato is the one scenario
shown as two lines — "Metal Potato — Success" (`metalSuccess`) and "Metal Potato — Failure"
(`metalFailure`) — per the direct instruction; every other scenario gets a single lifetime count.

**Labels reuse `eventFactory.js`'s own `SCENARIO_LABELS`** (moved there from `workOdds.js`, which
used to be its only consumer/owner) rather than each mob constant's own `.name` field
(`poisonPotato.name` is "Poisonous Potato," never shown to players as such anywhere else — see
`/work-odds`'s own original comment on this, now inherited by `eventFactory.js`). This was a
straight move-and-re-export, not a rewrite — `workOdds.js` now imports `SCENARIO_LABELS` from
`eventFactory.js` instead of declaring its own copy, so a scenario's label can never read
differently between `/work-odds` and `/profile`'s new page.

**Above/below-expected indicator (2026-09-30, same-day follow-up, direct instruction: "color the
numbers or some other indicator to show if they are above or below the expected number... for the
base encounter chances")** — Discord embed field values can't carry real text color (only the
embed's own single sidebar color); an ANSI color-code block was considered and rejected (desktop/
web-only, breaks on mobile, forces monospacing). Each count instead gets a 🔹 (above expected) or
🔸 (below expected) suffix, with no indicator when a count sits exactly at its expected value
(after rounding — see below). A small unnamed (`​`) field right under the counts spells out
the legend once rather than repeating it 12 times.

**Emoji swapped same day, direct instruction: ":small_orange_diamond: for lower than expected and
:small_blue_diamond: for higher than expected"** — originally shipped as 🔺 (above)/🔻 (below);
`formatEncounterCountValue` (`embedFactory.js`) now returns 🔹/🔸 instead, same two-state logic,
written as the literal unicode characters (matching every other emoji already in that file) rather
than the ":shortcode:" text.

**Expected count = `userDetails.workCount * BASE_WORK_PROBABILITY[scenario]`** — deliberately the
BASE rate only, per the direct instruction, never whatever event/festival/Prospector-adjusted odds
happened to be live at any point across a player's whole `/work` history (there's no single "live"
rate that would even mean anything summed over a lifetime counter). `BASE_WORK_PROBABILITY`
(`eventFactory.js`) is a new export — the same 10 per-scenario probability-mass numbers that used
to be duplicated verbatim between `EventFactory`'s own constructor and its `setBaseWorkProbability`
reset method; both now just spread a copy of this one array instead (`[...BASE_WORK_PROBABILITY]`,
never the array itself — `workProbability` gets mutated in place by live event multipliers, which
must never touch the shared base). REGULAR has no entry of its own in that array — its expected
count is `workCount * (1 - sum(BASE_WORK_PROBABILITY))`, the same "whatever's left over" shape
`work.js`'s own scenario roll gives it (`chance: 1`, always the final/fallback bracket). Metal's
expected count is split the same way the real roll is: an overall expected Metal ENCOUNTER count
off `BASE_WORK_PROBABILITY[METAL]`, then `Work.METAL_SUCCESS_CHANCE` (`constants.js`, `.1` — moved
here from a local const inside `work.js`'s own METAL scenario closure, needing a second consumer)
divides that between Success and Failure.

**Rounded, not raw-float, comparison** — `expectedCount` is rounded to the nearest whole encounter
before comparing against the actual integer count. A brand-new account's expected count for a rare
scenario can be a tiny fraction (e.g. 0.03 expected Golden Potatoes at `workCount` 30); comparing
against the raw float would make any single real hit "above expected" in a trivial, not
statistically meaningful, sense — rounding to 0 first means the same hit still correctly reads as
above expected, just not for a misleading reason. `formatEncounterCountValue` (`embedFactory.js`,
module-level, not exported — same "internal helper, tested through `createUserEmbed`'s own output"
convention this file already uses for its other private helpers) is the one function both branches
of the comparison funnel through.

## `/work-odds` — live personal odds preview

2026-09-28, direct instruction: "add a command that shows a user ephemerally via embed their
/work command's full list of encounters and the % chance of each."
[workOdds.js](../../src/commands/user/workOdds.js) — read-only, ephemeral, mirrors
`/bounty-board`/`/current-raid`'s own "never claims or snapshots by viewing" precedent. Shows every
one of the 11 `/work` scenarios and the caller's own live, fully-composed percentage chance for
each — the exact pipeline `performWork` itself uses, in the same order:

1. **`workScenarios`** (`work.js`'s own exported array) — already reflects whatever hourly
   `EventFactory` event is currently live, since the cron's `setWorkScenarios` mutates it directly
   rather than composing at read time.
2. **Prospector's widening** — `workFactory.getEffectiveScenarioChances(workScenarios,
   prospectorMultiplierBonus)`, where the bonus is read live off the caller's own equipped
   companion (0 if Prospector isn't equipped, a true no-op).
3. **The active Seasonal Festival's odds-boost**, if one is live —
   `festivalFactory.applyFestivalOddsOverride`, composed on top of the Prospector-adjusted
   chances, never replacing them (see systems/seasonal-festivals.md's own "odds-boost piece").

The cumulative thresholds this produces are converted to each scenario's own independent
probability mass (`width = chance[i] - chance[i-1]`, the same "subtract the running total" pattern
`getEffectiveScenarioChances`/`applyFestivalOddsOverride`/`startRaid.js`'s own `bracketOdds` all
already use internally) and shown as a plain percentage per scenario, labeled with the same
colloquial names used everywhere else in this game (Prospector's own perk description, Big Events
labels) — **not** each mob constant's raw `.name` field (`poisonPotato.name` is "Poisonous
Potato," never shown to players as such anywhere else).

**Also fixes the specific gap that prompted this**: a player-reported "Nothing said poison had 50%
more chance to be found" during a live Frost Fair — neither `/festival` nor the festival-start
announcement ever named which encounter was boosted or by how much, even though
`activeFestival.oddsOverride` was always live and applied. Fixed in the same pass, in three places:
`/work-odds`'s own boost-note line (above the odds list), a new "🎲 Boosted Odds" field on
`createFestivalStatusEmbed` (`/festival`'s own status embed), and a new sentence appended to both
`/admin start-festival`'s plain-text announcement and its Big Events post. All three read the same
new `Festival.ODDS_OVERRIDE_SCENARIO_LABEL` map (`constants.js`) for the human-readable scenario
name, and compute the shown percent the same way (`Math.round((multiplier - 1) * 100)`).

## Catch-up bonus

New/underdeveloped players get a multiplicative bonus applied to their effective work multiplier,
so late joiners aren't permanently locked out of a mature economy by `workMultiplierAmount`'s
uncapped compounding (shop tiers + regrade gacha + permanent Sweet/Metal Potato buffs all stack
forever with no ceiling). Computed by `dynamoHandler.getCatchUpBonus(userDetails)`
([dynamoHandler.js](../../src/utils/dynamoHandler.js)), tunables in `constants.js`'s `CatchUp`
object:

```
maturity = min(medianTotalEarnings / CatchUp.MATURITY_REFERENCE(50,000,000), 1)
effectiveStrength = CatchUp.CATCHUP_STRENGTH(1.5) * maturity
gap = clamp((medianTotalEarnings - user.totalEarnings) / medianTotalEarnings, 0, 1)
catchUpBonus = gap * effectiveStrength
```

`effectiveMultiplier = (userMultiplier + guildMultiplier) * (1 + catchUpBonus)` is what actually
feeds `calculateGainAmount` in the Metal (success), Large, Golden, Regular, and Taro handlers.

Key properties:
- **Target metric is `totalEarnings`, not current wealth or the multiplier stat.** `totalEarnings`
  only ever increases (no write path decrements it — `/give`, shop purchases, and `/rob` losses all
  touch `potatoes`/`totalLosses`, never `totalEarnings`), so it can't be gamed by parking an alt at
  zero balance and draining it via `/give` — the classic "harvest and drain" exploit that a
  wealth-based or multiplier-based target would be vulnerable to.
- **Median across accounts with `workCount > 0`**, not mean — resistant to a single whale skewing
  the target for everyone else. Computed each 5-minute `passivePotatoHandler` tick (which already
  scans every user) and cached in the `economy` stats doc alongside `serverTotal` — see
  [architecture/data-model.md](../architecture/data-model.md).
- **Clamped to `[0, 1]`** — at or above the median, `catchUpBonus = 0` exactly. Top-end players are
  never boosted and never penalized; nothing is ever taken from them.
- **Gated on population** (`CatchUp.MIN_POPULATION = 15` active accounts) and **scaled by economy
  maturity** (`maturity` term above) — both must hold before any bonus applies. This is what keeps
  the mechanic dormant on a young/shallow server: a 2-day player vs. a same-week newcomer produces
  a near-zero bonus (small `medianTotalEarnings` → `maturity ≈ 0`), and only reaches meaningful
  strength once the server's typical player has actually built up a deep economy.
- **Self-limiting, no extra state or decay timer**: using the bonus is what raises a player's own
  `totalEarnings`, which shrinks `gap` on their very next `/work` call. There's nothing to reset,
  expire, or track beyond the cached median.
- **Deliberately excluded**: Poison Potato (a loss — boosting the multiplier would make a
  struggling player's bad-luck penalty bigger, backwards from the intent) and Sweet Potato (its
  reward scales off the player's own current stat value, not the work multiplier, so catch-up has
  no natural place to plug in).

## Personal shops

Five tiered shops defined statically in `constants.js` `shops` array — `workShop`
(`workMultiplierAmount`), `passiveIncomeShop` (`passiveAmount`), `bankShop` (`bankCapacity`),
`starchShop` (`maxStarches`), `workChainShop` (`workChainUpgrades`, see below). Each item has `{currentAmount, amount, cost, id, name, description, type}`
— `currentAmount` is the stat value required to be *eligible* for that tier, `amount` is what it
upgrades to.

[buy.js](../../src/commands/buying/buy.js) matches a user's current **base** stat (raw stat minus
`sweetPotatoBuffs` minus `regrades.<stat>.regradeAmount`) against each item's `currentAmount` to
find the next purchasable tier — buffs/regrades don't let you skip shop tiers early. This base-value
lookup (`getUserBaseShopValue`/`getNextItemFromShop`) lives in
[shopFactory.js](../../src/utils/shopFactory.js), shared by both `/buy` and `/shop` so they always
agree on where a player actually stands. `getNextItemFromShop`/`getShopTierStatus` match with a
`1e-6` epsilon tolerance, not strict `==` (2026-09-26 fix) — a strict match reads any drift at all as
"every tier already owned," reporting "already maxed out!" for a player who very much isn't.

**Base-vs-shop-tier drift self-heal** (root-caused in `systems/tower.md`'s "Root cause found:
`processRewardPayouts`'s reward credit desyncing..." entry and its 2026-09-26 follow-up) — any
reward path that ever credits a stat's raw total without symmetrically crediting `sweetPotatoBuffs`
by the same amount permanently strands the excess in the base reconstruction, since base is never
stored directly, only derived. `rebirthFactory.healBaseDrift(userDetails)` detects this (base sitting
somewhere other than the account default or a real shop tier's post-purchase `amount`) and folds the
difference into `sweetPotatoBuffs`, leaving the live total untouched — `dynamoHandler.findUser` runs
it on every lookup, so any affected account self-corrects on its very next command with no manual
intervention.

**Atomic stat writes (2026-10-11 — closes the race class behind "my base dropped a tier" reports).**
Each grindable stat is stored as three coupled numbers — the raw total, `sweetPotatoBuffs[stat]`, and
`regrades[track].regradeAmount` — and base is *derived* as raw − sweet − regrade, so they must always
move together. (The exact trigger for the one reported account was never observed — prod logs/DB aren't reachable from a dev session — so this closes the race class the code made possible rather than a reproduced single cause.) Every writer used to compute ABSOLUTE values from the snapshot it read at the start of
the command (`raw = snapshot.raw + x`, the whole stale `sweetPotatoBuffs`/`regrades` object, a shop
buy's `item.amount + sweet + regrade`), and DynamoDB has no version check on those writes, so any two
overlapping commands (a `/regrade` landing inside a `/work` chain's long read-to-write window, a Tower
payout racing a shop buy, a bot write racing a web `/gromp` write...) could overwrite one field's
increment without the others. Raw ended up short of sweet + regrade, base sat just below its real
shop tier, and `healBaseDrift` — which can only snap base DOWN to the nearest tier at or below it and
cannot tell a shortfall from an over-credit — demoted the player a whole tier on every affected stat
(locking them out of `/regrade` and rebirth, which both need base at the shop max) and dumped the
remainder into `sweetPotatoBuffs`.

Now no writer ever sends an absolute value for any of the three. [statWriteFactory.js](../../src/utils/statWriteFactory.js)
builds atomic ADD maps — `statGrantAdds(stat, x)` (raw + `sweetPotatoBuffs.<stat>`, used by Tower
payout/leaderboard bonus, raid stat splits, quests, Sweet/Metal Potato, bounty/heist grants, the admin
Tower reversal), `regradeSuccessWrites(stat, inc)` (raw + `regrades.<track>.regradeAmount` as ADDs,
`failStack` reset as a leaf-path SET; used by `/regrade` and Ancient Potato), `regradeFailAdds` — and
`dynamoHandler.buildUpdateExpression` expands dotted keys into nested document paths, so one
`UpdateItem` atomically ADDs to every coupled leaf. Increments commute, so any interleaving of any
number of writers lands on the same totals and the invariant can no longer be broken by timing. `/work`,
`/take-bounty` and `/rob-npc` chains sum every link's adds (`mergeAdds`) and mirror them onto the
in-memory `userDetails` (`applyAddsInMemory`) instead of overwriting; a shop buy ADDs the exact tier gap
(`item.amount` − current exact base, which also absorbs sub-tolerance float noise) plus `-cost` for
potatoes. Rebirth stays an absolute reset on purpose, and `starchShop` (no sweet/regrade component)
keeps its simple SET. `healBaseDrift`'s own write is a **conditional** per-stat SET of
`sweetPotatoBuffs.<stat>` guarded on the raw stat, sweet value and `regradeAmount` still being what the
drift was computed from (`dynamoHandler.healBaseDriftConditionally`) — a whole-object overwrite could
clobber a grant landing since the read, and a naive ADD would double-apply when two commands look the
same user up at once; a failed condition just skips and re-derives next lookup. Every heal (and every
skipped one) now logs the exact stat, before/after base and drift so a demotion is traceable.
One accepted limitation: heal still cannot distinguish "over-credited" from "under-credited" drift, but
with atomic writes neither should newly appear — only pre-existing damage reaches it.

`/shop`'s per-category listing marks every tier ✅ owned / ➡️ next up / 🔒 locked against the caller's
own progress, and its description calls out the actual next purchase (cost + whether they can
currently afford it) regardless of which page it's actually on. `/shop` also carries a one-click
**Buy Next Tier** button right on the page — clicking it purchases immediately (no separate confirm
step), then re-renders the same page in place with updated progress/afford-status. `/buy` does the
same purchase directly from the slash command, also with no confirm step, for anyone who'd rather
type it than open `/shop` first. Both paths call the same `shopFactory.attemptShopBuy(userId,
username, shopId)`, which re-fetches the user fresh at execution time (not whatever was captured
when the page/command was first opened) and re-derives the actual next tier and cost from that fresh
read before touching potatoes — so a purchase attempted after the visible state went stale (another
purchase already landed, a Sweet Potato encounter changed the base value) still resolves correctly
or fails with a clear reason, without needing a user-facing confirm click to get that safety. No
optimistic-lock/version dance is needed the way `companionMarketFactory`'s `attemptBuy` needs one for
a shared market listing — a personal shop tier can only ever be raced by the same account's own
concurrent actions. That used to be "low-stakes" for the stat itself too, but wasn't (see "Atomic stat
writes" above): the purchase's stat gap and potato cost are now atomic ADDs, so a racing grant, regrade
or potato credit can no longer be overwritten by it.

An earlier version of `/buy` added a preview-then-Confirm/Cancel step (mirroring `/rebirth`'s confirm
flow) specifically so cost was visible before committing — superseded by this version once `/shop`
itself started showing that same cost/afford information up front and gained its own buy button;
requiring a second click to confirm what the player could already see stopped adding safety and just
added friction, so both `/shop`'s button and `/buy` now execute immediately instead.

### Work Chain shop (2026-10-12)

`workChainShop` is the one shop that tracks a plain count rather than a stat: `userDetails.workChainUpgrades`
(0-5, default 0) is its base value, so there is no sweet/regrade subtraction and `currentAmount`/`amount` are
upgrade counts. Five tiers — 400M, 800M, 1.5B, 2.5B, 4B (9.2B total) — each add one link to `/work`'s
cooldown-skip chain: effective cap = `Work.MAX_COOLDOWN_SKIP_CHAIN_LENGTH` (5) + upgrades, via
`shopFactory.getWorkChainCap` (clamped to 0..5 because the purchase is an atomic ADD of +1, which two overlapping
buys could otherwise push past the ladder). `work.js` reads the cap once per command for the loop and the Chain Cap
notice. `/work` only: Bounty/Heist/rob-npc/Guild Raid keep `Work.MAX_BOUNTY_RAID_COOLDOWN_SKIP_CHAIN_LENGTH`.
Rebirth neither resets nor requires it. A second +5 comes from the `/regrade work-chain` track
(`regrades.workChain.regradeAmount`, 0-5, gated on all 5 shop upgrades; see Regrade below), so the full cap is
5 base + 5 shop + 5 regrades = 15 (`getWorkChainCap`). Value is steeply diminishing (link N+1 fires with probability
`skipChance^(N+1)`), which is why the ladder is pure late-game sink pricing.

## Regrade (gacha enhancement)

[regrade.js](../../src/commands/buying/regrade.js) — once a stat is at max shop tier, spend
potatoes for a chance to permanently add a chunk to that stat via `regrades.<stat>.regradeAmount`.
Success chance decreases across tiers (from 50% down to 0.5%). Failures build a `failStack`
(pity counter) that's added to the *next* attempt's chance — resets to 0 on success. This is the
only progression path once a stat has exhausted its shop tiers.

Also levels the player's equipped companion if it carries `regradeChanceBoostPercent` (currently
only Elder Rootbeard), scaled by this attempt's cost relative to that track's own cheapest tier and
unconditional on success/fail (the cost is a guaranteed sunk cost regardless of outcome) — see
[companions.md#leveling](companions.md#leveling). That perk itself **multiplies** the tier's own
chance rather than adding a flat amount (2026-09-04, direct instruction) —
`currentTier.chance * (1 + boost) + failStack` — so Elder Rootbeard's 10% base value (nerfed from
50% 2026-09-28 — see roadmap.md) turns a 50% tier into 55%, a 10% tier into 11%, etc.

**Maxed tracks are refused for every track (2026-11-22, player-reported).** `checkEligibility` has an "already fully maxed out"
guard (`regradeAmount >= REGRADE_CAPS[track]`). It used to run for Work Chain only, on the assumption that the three stat
tracks "never needed it in practice". They did: `findCurrentRegradeTier` falls back to the **last** tier once a player is past
the ladder, so a player maxed on work multi, passive or bank kept getting the normal preview ("you can regrade again") and could
pay for an attempt that grants nothing more. The guard now covers all four tracks. Each stat ladder's last tier lands exactly on
its cap (work 400+100=500, passive 480M+120M=600M, bank 3B+100B=103B), so `>=` is the right test. The preview and the
Confirm-click re-check both go through `checkEligibility`, so a preview opened earlier cannot commit either.

**Confirm-preview step** (2026-09-26, direct instruction: "show an embed with the regrade info
and buttons for regrading or not") — `/regrade` no longer spends/rolls the instant it's called.
It first shows `createRegradePreviewEmbed` (current stat amount, this tier's cost/success
chance/potential increase) with a Confirm/Cancel row (`buildConfirmCancelRow`, the same helper
`/rob`/`/start-raid`/Rebirth already use), and only executes the actual spend+roll on a Confirm
click — re-validated against a **fresh** `findUser` read at that point (not the read the preview
was built from), since the confirm button can sit on screen for up to 60s. A Cancel click or a
timeout clears the buttons and changes nothing. The three tracks' near-identical spend+roll logic
(previously three separate `switch`/`case` blocks) was consolidated into one `TRACK_CONFIGS`-driven
code path as part of this change — adding the confirm step on top of three separately-maintained
copies would have tripled the duplication instead of just adding it once.

**"Current" field is base + regrades, not just base** (2026-09-27, direct instruction: "make the
current (stat) take base + regrades instead of just base") — the preview's eligibility gate
(`hasRequiredBaseAmount`) still checks the raw shop-tier `getBaseAmount` (statField minus
`sweetPotatoBuffs` minus `regradeAmount`), since that's specifically "have you maxed the shop
tier" and unrelated to regrade progress. But the displayed "Current \<stat\>" value is
`baseAmount + regrades.<stat>.regradeAmount` — a player's shop+regrade progress, i.e. what
this command itself has built up. `sweetPotatoBuffs` (Bonus) stays excluded on purpose: that
bucket comes from unrelated sources (Tower, World Boss, Sweet Potato encounters), not
shop/regrade grinding, so it was never part of what "Current" here means.

**`view-tiers` option** (same direct instruction: "add option to see all regrade tiers with
pagination") — a boolean option on `/regrade` that, when true, skips the preview/confirm flow
entirely and instead shows that track's full tier ladder (cost/increase/chance per rung, current
rung marked) via `createRegradeTiersPageEmbed`, paginated with the same generic
`buildPaginationRow`/`runPaginatedReply` helpers `/achievements`/`/quests`/`/shop` already use.
Purely a read: no potatoes touched, nothing rolled.

**Bank Capacity's final tier shows "Unlimited," not its literal +100,000,000,000 increase**
(2026-09-27, direct instruction, following a question about whether a mercenary can safely
reach that final attempt). `bankRegradeTiers`' last rung (`currentRegradeAmount: 3,000,000,000`,
`increase: 100,000,000,000`) lands exactly on `REGRADE_CAPS.bankCapacity` (103,000,000,000) — the
same threshold `embedFactory.isBankCapacityMaxed`/`formatBankCapacityField` use to switch `/bank`
and `/profile` over to showing "Unlimited" instead of a number (see "Capacity becomes genuinely
unlimited" below). `/regrade`'s own three embeds never had that special-casing, so a player
looking at the preview, the result, or the `view-tiers` ladder would just see a plain, oddly
specific 100-billion number with no indication it's actually the "never worry about bank space
again" milestone.

Fixed by a new `regrade.js` helper, `completesBankCapacity(config, regradeAmountAfterAttempt)` —
scoped to the `bankCapacity` track only (`workMulti`/`passiveAmount` also have a completion cap in
`REGRADE_CAPS`, but neither gets Infinity/Unlimited treatment anywhere else in the game, so
generalizing this would show a "maxed" message nothing else backs up). Threaded through as a new,
backward-compatible trailing `willMaxBankCapacity` parameter (default `false`) on all three
embeds:
- `createRegradePreviewEmbed` — checked against `regradeAmount + currentTier.increase` (the
  attempt hasn't happened yet, so this is a prediction, not a fact).
- `createRegradeEmbed` (the result) — checked against the POST-increase `regradeAmount` right after
  `executeRegrade`'s in-place mutation, and only when `increase > 0` — a failed attempt leaves
  `regradeAmount` untouched and never shows "Unlimited" no matter how close to the cap it already
  sits.
- `createRegradeTiersPageEmbed` — `buildTierRows` now stamps a `willMaxBankCapacity` flag onto
  each row (`tier.currentRegradeAmount + tier.increase >= REGRADE_CAPS.bankCapacity`), so only the
  ladder's actual final rung shows "Unlimited (maxes Bank Capacity!)" instead of its own literal
  increase — every other row, and every row on the other two tracks, is unaffected.

**Pity stack carried through Ancient's free step (2026-11-02, direct instruction: "build option 1").**
`failStack` exists to deliver a success and resets to 0 when it does; an Ancient delivers the step
without spending the stack, so the old reset threw away pity the player had paid for. It also made an
Ancient worth *least* when the player was most invested, because a free step only saves the remaining
expected cost: at the 1% / +0.5% per fail / 4.5B tier that is about 74B at a 0% stack, 16.5B at 25%, 8.8B
at 50% and 6.0B at 75%. `statWriteFactory.ancientRegradeStepWrites` issues the same raw + `regradeAmount`
ADDs as `regradeSuccessWrites` with no failStack SET, so the stack rides into the next tier's roll
(`tier.chance * (1 + boost) + failStack`); worth is then about one full tier at any stack (8.8B for the step
plus roughly 65B of next-tier attempts saved at a 50% stack). A track has a single stack that only changes
on success, so all of it came from the tier being skipped and nothing needs reconciling. The Ancient embed
adds a "Pity Kept:" field when the stack is above 0, and the regrade preview/result embeds clamp the shown
chance at 100% because a carried stack can push the next tier's odds past it (the roll itself,
`Math.random() < chance`, needs no clamp). Paid `/regrade` successes still reset the stack. The Work Chain
track is not in Ancient's `REGRADE_TRACKS`, so it is unaffected.

### Work Chain regrade track (2026-10-13)

`/regrade work-chain` is the one regrade track that grants no stat: `regrades.workChain.regradeAmount` counts extra
`/work` chain links (0-5) and is the whole value, so there is no raw-stat or `sweetPotatoBuffs` write and no base
derivation. Tiers (`workChainRegradeTiers`): 3B/4B/5B/6B/8B per attempt at 45/35/25/15/10% with failStack
+5/4/3/2/1 points; a success is one atomic ADD on `regradeAmount` (+ failStack leaf reset), a failure an ADD on
`failStack` (`statWriteFactory.chainRegradeSuccessWrites` / `chainRegradeFailAdds`). Gated on owning all 5 Work
Chain shop upgrades, and refuses once `regradeAmount` reaches `REGRADE_CAPS.workChain` (5) — unlike the stat tracks,
whose last tier would otherwise keep being charged. Survives rebirth (`computeRebirthState` carries it).

## Rebirth (prestige reset)

> **Removed 2026-12-20 (direct instruction).** The `/rebirth` command, its preview/complete embeds, `rebirthFactory.checkRebirthEligibility`/`previewRebirthBonus`/`computeRebirthState`
> and its `/help` text are gone; deleting the command file makes startup's orphan cleanup deregister it from Discord. The rework (see [rebirth-v2-plan.md](rebirth-v2-plan.md)) was
> abandoned: a stats-only bonus only touches about 20% of a guild/merc player's income so it never pays back for them, lifting group payouts double-dips with power, a recovery throttle
> makes rebirth a net loss, and a larger bonus inflates solo players x3-4, all on top of an abuse surface (`/rps`, `/rob`, the companion market) the Vow could not fully close.
> **Players who already rebirthed keep their `rebirthCount` and live bonus** (`getLiveRebirthPercent` still feeds work gain, the passive tick, bank capacity, raid power and Mochi's
> perk); the `first_rebirth`/`serial_rebirther` achievements and the `reborn_spud`/`cycle_of_harvest` titles still read `rebirthCount` for them but can no longer be newly earned.
> The rest of this section describes the rules as they stood and is kept for the existing bonus.

[rebirth.js](../../src/commands/buying/rebirth.js) +
[rebirthFactory.js](../../src/utils/rebirthFactory.js) — a prestige-style reset available only once
**every** base shop tier (all 4: work/passive/bank/starch) AND **every** regrade track (all 3) is
fully maxed — `checkRebirthEligibility` computes the same base-value formula `buy.js`/`regrade.js`
use (effective stat minus `sweetPotatoBuffs` minus `regrades.<stat>.regradeAmount`) so a player can't
use an earned buff to fake their way past a shop tier they haven't actually finished.

Confirm-before-committing, same 30s Confirm/Cancel pattern as `/rob`/`/start-raid` — and re-checks
eligibility against a fresh read right before committing, since the confirmation window is long
enough for a regrade attempt or a Sweet Potato encounter to land in between.

**Resets to their `getDefaultUserFields` base**: `potatoes`, `bankStored`, and the base+regrade
portion of `workMultiplierAmount`/`passiveAmount`/`bankCapacity`/`maxStarches`. `bankStored` resets
alongside `potatoes` deliberately — both are the same currency in two pools, and leaving `bankStored`
untouched would let a player dodge the reset by banking everything right before rebirthing.

**Kept as-is**: `sweetPotatoBuffs`, `achievements`, `records`, and `starches` — matching the genre
convention (Idle Miner: "lose all your progress but retain boosters, crates, pets, and shards").
These aren't part of the shop/regrade grind being reset, they're separately-earned permanent bonuses
and lifetime milestones.

**Reward**: a LIVE percentage bonus, not a one-time snapshot folded into `sweetPotatoBuffs`.
`rebirthFactory.getRebirthBonusPercent(rebirthCount)` maps your current rebirth count to a
percentage — `Rebirth.BASE_BONUS_PERCENT` (5%) at count 1, `+ Rebirth.BONUS_PERCENT_STEP` (9.5%)
per count after that, held at `Rebirth.MAX_BONUS_PERCENT` (100%) once reached at count 11. Only
your *current* rebirth count's percentage applies — it's a lookup, not a running sum across every
rebirth you've ever done. `rebirthFactory.getLiveRebirthPercent(userDetails)` is the actual value
every consuming file reads, computed fresh at each usage site (work gain in `workFactory.js`,
the passive tick in `dynamoHandler.passivePotatoHandler`, bank capacity in `bank.js`) exactly the
same "one active modifier, never folded into the stored stat" shape `getGuildWorkMulti` and every
companion perk already use. `computeRebirthState` no longer writes anything into `sweetPotatoBuffs`
for rebirth at all — a rebirth's only lasting effect is `rebirthCount` going up, which raises the
live percentage applied to whatever `workMultiplierAmount`/`passiveAmount`/`bankCapacity` happen to
grow to afterward, forever, until the next rebirth raises it again. Mochi's `rebirthBonusPercent`
companion perk (see [companions.md](companions.md)) multiplies this live percentage by +20%
whenever it's equipped, recomputed fresh the same way — there's no longer a single "moment of
rebirth" for it to amplify. `previewRebirthBonus(userDetails)` shows what a rebirth would change the
live percentage to (current → next), used by the `/rebirth` confirmation embed.
`rebirthCount` also unlocks two achievements (`first_rebirth`/`serial_rebirther`) checked right
after the reset commits, same as any other action-triggered unlock.

## Bank

[bank.js](../../src/commands/user/bank.js) — deposit is taxed `Bank.TAX_BASE(1000) + Bank.TAX_PERCENT(.05)`
(flat + percent, skimmed to the house account), capped by `bankCapacity - bankStored` remaining
space. Withdraw is untaxed. `bankStored` potatoes are protected from `/rob` (only liquid `potatoes`
balance is robbable — see below).

**`bankCapacity` starts at `Bank.STARTING_CAPACITY` (50,000), not 0.** It used to default to 0,
meaning `/bank`'s deposit check (`remainingBankSpace > 0`) made depositing impossible until a
brand-new account's first Bank Shop purchase landed — a real EV analysis put that at ~44 `/work`
calls on average (hours of grinding, realistically days of casual play), with the account's entire
balance liquid and rob-able the whole time. Rob's own formula makes this worse than it sounds:
`robChance` favors a *poorer* attacker against a richer target, which is exactly the matchup between
two new players — early-game odds land around 20-25% for that matchup, stealing 25-50% of the
victim's balance in one hit. The starting value is deliberately kept below Bank Shop tier 1's
100,000 result so that purchase still feels like a real upgrade (a 2x jump) rather than a
formality — and tier 1's `currentAmount` (in `shops`) is kept in sync with `Bank.STARTING_CAPACITY`
exactly, since `buy.js`'s `getNextItemFromShop` is an exact-match lookup that would report "already
maxed out!" for a fresh account otherwise. `rebirthFactory.js`'s `computeRebirthState` resets to the
same `Bank.STARTING_CAPACITY` floor, not 0, so a rebirth never leaves an account with less
protection than a brand-new one gets.

**Capacity becomes genuinely unlimited once `bankCapacity`'s regrade track is fully maxed**
(`regrades.bankCapacity.regradeAmount >= REGRADE_CAPS.bankCapacity`) — `bank.js` computes
`userBankCapacity` as `Infinity` instead of the usual `bankCapacity * (1 + bankCapacityPercent +
rebirthPercent)` formula for a player who's cleared that milestone, which propagates cleanly
through every downstream check (`remainingBankSpace`, the deposit-blocked guard, the deposit-all
clamp) without any of them needing special-casing. The point of this stat's whole regrade track is
"never have to worry about bank overflow again" — in an economy where rebirth stacking has no
ceiling (`Rebirth.MAX_BONUS_PERCENT` caps the *rate*, not lifetime wealth), any finite number
eventually gets bumped into by a dedicated-enough player, which would quietly defeat that purpose.
`REGRADE_CAPS.bankCapacity` itself stays a real finite value — it's still what gates rebirth
eligibility and the `fort_knox` achievement, only what a *maxed* player's practical capacity
becomes changed. `embedFactory.js`'s `formatBankCapacityField` renders this as a full bar and
"Unlimited" rather than a 0%-filled bar (`current / Infinity` computes to 0) or a raw `∞` dropped
into a potato count.

[give.js](../../src/commands/user/give.js) — transfer to another user, supports `all`/`half`/exact
amount, optional `currency` (`potatoes` default, or `starches`). Taxed **on the amount specified**
— unlike Bank's tax (added on top of a chosen net amount), what the sender types is what leaves
their balance, and the recipient gets less: `Give.POTATO_TAX_PERCENT(.30)` for potatoes,
`Give.STARCH_TAX_PERCENT(.10)` for starches. The lower starch rate is deliberate — since starches
are sellable on the starch market (see [systems/starch-trading.md](starch-trading.md)), gifting
starches instead of potatoes is a more tax-efficient way to move wealth to someone else, not a
separate trading mechanic. Giving starches also checks the recipient's remaining `maxStarches`
capacity and rejects (rather than silently capping) if it won't fit — mirrors how `buy-starch`
respects the same cap. Tax on both currencies goes to the house account (`client.user.id`, matching
Bank's convention, not the hardcoded dev ID `/work`'s skim uses).

## Rob

[rob.js](../../src/commands/user/rob.js) — 1hr cooldown (`Rob.ROB_TIMER_SECONDS = 3600`). Success
chance: `.05 + (.2 - userPotatoes/total*.2)` (poorer robber vs. richer target → higher chance),
+10% flat with the guild `robChance` buff. **Capped at `Rob.MAXIMUM_SUCCESS_RATE` (0.95, 2026-11-17)** as the final
clamp in `computeRobChance`, after the guild buff, `robChanceFlat` companions (Barn Owl/Yukon/Yamimic), the Mercenary
Buff and the target's anti-rob Ward (which is subtracted first, floored at 0). The wealth-ratio base alone never passes
.25, so only stacked bonuses could ever reach the cap; the preview embed and both roll paths share that function, so the
shown percentage is always the capped one. Success steals 25–50% of the target's liquid balance.
Failure fines the robber 25–50% of their own total wealth (or a flat `Rob.BASE_ROB_PENALTY(5000)`
if their computed wealth is negative), plus adds `Rob.WORK_TIMER_INCREASE_MS(6,900,000ms ≈ 1h55m)`
onto their `/work` cooldown as a penalty.

Also levels the robber's equipped companion if it carries `robChanceFlat` (Barn Owl/Yukon;
Elder Rootbeard's own copy was swapped for `starchCapacityPercent` 2026-09-28), cooldown-scaled
against `/work` and unconditional on win/loss — see
[companions.md#leveling](companions.md#leveling).

**Cooldown enforced at roll time, not just command time (2026-11-17, player-reported).** The confirm-button
path used to check `robTimer` only when `/rob` was typed, but the roll happens up to 30s later on a button click, so
a player could type `/rob` several times, leave every preview open, and click Rob on all of them: each passed its own
command-time check and one cooldown paid for N robberies. `resolveRobAttempt` (shared by the confirm and
`skip-confirm` paths) now re-checks the cooldown against the details its caller just re-fetched, and refuses with
the usual "you robbed recently" message otherwise. The command-time check stays as a courtesy so a player on
cooldown isn't shown a preview. Because the new `robTimer` is written at the END of the robbery (after the roll and
several awaits), clicks landing together could still all read the old timer, so a per-player in-memory claim
(`robsInFlight`) makes check-then-roll atomic; a second robbery while one is resolving gets "your other robbery is
still resolving". The bot is a single process, so an in-memory set is sufficient. Tower entry already claims
`canEnterTower` before its run, and `/regrade`'s confirm already re-validates against a fresh read.

**No house cut on a failed rob (removed 2026-08-30, direct instruction).** A failed rob's fine used
to skim 10% to the house account (`Math.floor(fineAmount*.10)`) on top of the robber's own loss —
removed entirely, so the fine is now a pure loss with no admin share, unlike every tax below.

## House Account Taxes

Every tax below is credited to the bot's own Discord user id (`client.user.id`, threaded through
as `interaction.client.user.id` wherever a scenario closure only has `interaction` in scope) via
`dynamoHandler.addUserDatabase`. Two shapes exist across this game, same distinction
[give.js](../../src/commands/user/give.js)'s own comment already draws: some taxes are **added on
top** of a chosen net amount (the sender/depositor decides what they keep, tax is extra on top of
that); others are **taken out of** a gross amount (what's specified/earned is the total, the
recipient nets less).

**Redirected while a Spud Keep holder is live (new 2026-08-30)** — every row below now first calls
`spudKeepFactory.splitTaxForSpudKeepPot(taxAmount)`: whenever ANY Spud Keep holder (guild or Merc
Faction) is currently live, `SpudKeep.POT_REDIRECT_PERCENT` (75%) of the tax amount goes to the
accruing `spud_keep.potPotatoes` pot instead of the house account, the remainder still going to the
house — never both, and 100% to the house exactly as below whenever no holder is live. See
[systems/spud-keep.md](spud-keep.md#the-pot-reward-part-2--a-redirect-not-conjured-money) for the
full mechanism (including how `/give`'s starch-denominated share is converted to potatoes before
crediting the pot, since the pot itself is potato-only).

| Source | Rate | Shape |
|---|---|---|
| `/bank`/`/safehouse` deposit | `Bank.TAX_BASE(1000)` + `Bank.TAX_PERCENT(.05)` | Added on top |
| Guild bank deposit | `Bank.GUILD_TAX_BASE(5000)` + `Bank.GUILD_TAX_PERCENT(.05)` | Added on top |
| `/give` (potatoes) | `Give.POTATO_TAX_PERCENT(.30)` | Taken out |
| `/give` (starches) | `Give.STARCH_TAX_PERCENT(.10)` | Taken out |
| `/companion-market` sale | `CompanionMarket.TAX_PERCENT(.05)` | Taken out |
| `/sell-starch` (new 2026-08-30) | `Starch.SELL_TAX_PERCENT(.05)` | Taken out |
| Guild raid win (new 2026-08-30) | `Raid.GUILD_RAID_TAX_PERCENT(.05)` | Taken out |
| `/take-bounty` win (new 2026-08-31) | `Bounty.WIN_TAX_PERCENT(.05)` | Taken out |

**`/sell-starch`** — 5% of the gross `sellValue` (already inclusive of any Mole/Rootcarver/Elder
Rootbeard/starch-buff price bonuses), taken off the top before `profitOrLoss` is computed, so a
seller's profit/loss reflects what they actually walked away with. Shown explicitly on the result
embed as a "Kingdom Tax" field (`embedFactory.createBuyOrSellStarchEmbed`'s new `taxAmount`
parameter, defaulted to 0 so `/buy-starch`'s own call site — which has no tax — is unaffected).

**Guild raid wins** — 5% of `totalRaidSplit`, taken off the top inside `startRaid.js`'s shared
`addToBankOrPurse` helper (every one of the ~15 individual raid-scenario closures already funnels
its win reward through this one function, so the tax only needed to land in one place) before the
remainder is banked or split to members. Never applied to the penalty side
(`removeFromBankOrPurse`) — a loss isn't income to skim. `houseUserId` is an optional trailing
parameter (defaults to `null`, degrading to untaxed) so any caller that hasn't been updated
doesn't crash, mirroring `raidSplitMode`/`raidListByMulti`'s own default-to-old-behavior shape on
the same function signature.

**`/take-bounty` wins** — 5% of `result.rewardAmount` (`mercenaryFactory.resolveBountyAttempt`'s
pure GROSS output, left untouched), taken off the top in `takeBounty.js` before crediting the
winner — in whichever currency that bounty paid out in (potato or starch, `result.currency`), same
"taxed in the currency it's denominated in" shape `/give`'s two separate tax rates already
establish. Never applied to a loss's `penaltyAmount` — a loss isn't income to skim, same precedent
guild raids already set for their own penalty side. Deliberately **excludes `/rob-npc` (Heist)** —
direct instruction ("add 5% bounty tax, nothing on rob-npc") scoped this to Bounty only. Shown
explicitly on the result embed as a "Kingdom Tax" field
(`embedFactory.createBountyResultEmbed`'s new `netRewardAmount`/`taxAmount` params, both defaulting
to the untaxed shape so a call site that hasn't been updated doesn't crash).

## Cooldown-skip chain: per-link DB cost, and why full read/write consolidation isn't a clean win everywhere

The cooldown-skip auto-chain mechanic itself (roll a combined skip chance on a win, recurse as
`isChainedReply: true` up to `Work.MAX_COOLDOWN_SKIP_CHAIN_LENGTH(10)` deep if it hits) is shared,
byte-for-byte in shape, across four command flows: `/work`'s `performWork` (this file),
`/take-bounty`'s `runBountyAttempt`/`runStatBountyAttempt` and `/rob-npc`'s `runNpcRobAttempt` (see
[mercenary-bounties.md](mercenary-bounties.md)), and `/start-raid`'s `resolveRaid` (see
[guilds.md](guilds.md)). Each chain link today does its own full `findUser`/`requireUserDetails`
read and its own write(s) — a 2026-09-20 architect pass (see `.claude/roadmap.md`'s "cooldown-skip
chain read/write consolidation" entry for the full per-function audit) investigated whether these
can be consolidated into one read-at-start + one write-at-end per top-level invocation, accumulating
every chain link's deltas in memory instead. Summary of the findings, since this is exactly the kind
of thing a future rebalance or refactor could get wrong in either direction:

- **Realistic chain depth is short — was true as written 2026-09-20, no longer the ceiling for a
  companion-boosted `/work` player as of 2026-09-28.** As originally written: `cooldownFactory.
  combineSkipChance` caps the combined chance at `DEFAULT_SKIP_CHANCE_CAP(0.60)`. A geometric
  process capped at 10 links averages `Σ pⁱ (i=1..10)` extra links — roughly 0.2-0.25 extra for a
  typical single-source `/work` player (one companion's `workCooldownSkipChance`, no other stacked
  source), up to ~1.5 extra even at the theoretical 60% ceiling with every source stacked. Reaching
  the full 10-link cap needs ten consecutive hits at p=0.6, ≈1% probability per invocation even for
  a maxed-out player. **Since the "companion added additively, uncapped" change** (see this file's
  own "Companion's own bonus made additive and uncapped" entry above), a companion-equipped
  player's real `/work` skip chance is no longer bounded by 60% at all — the other five sources
  still cap there, but a maxed companion (~20%, Mochi) adds on top, so a fully-stacked player can
  reach ~80%. At p=0.8, `Σ pⁱ (i=1..10)` ≈ 3.5 extra links per invocation — a real, several-fold
  increase in typical per-call DB cost for that specific player profile, though still hard-bounded
  by the same `MAX_COOLDOWN_SKIP_CHAIN_LENGTH(10)` ceiling, never runaway/unbounded in the DB-cost
  sense even though the SKIP CHANCE itself now is. The DB-cost problem this mechanic creates is
  real but bounded — most invocations still chain far short of the 10-link cap, just no longer as
  short as this section's original 2026-09-20 numbers assumed for every player.
  **Flagged, not recomputed (2026-09-30): `MAX_COOLDOWN_SKIP_CHAIN_LENGTH` lowered again 10 → 5**
  (direct instruction: "Lower max work skips to 5 instead of 10"), so every `Σ pⁱ (i=1..10)` sum
  above now overstates the real worst case — the true bound is `Σ pⁱ (i=1..5)`, roughly half the
  quoted extra-link averages at the same p. Left as an upper bound rather than re-derived exactly,
  since the qualitative conclusion (bounded, not runaway) only gets stronger with a smaller cap.
- **`/work`'s own chain links WERE folded into a single write — 2026-10-03, direct instruction,
  the exact consolidation this bullet originally argued against doing.** This section's own
  2026-09-20 analysis was right about the MECHANICS (all 11 scenario handlers wrote directly;
  `calculateWorkTimerValue` read its skip sources fresh per link; `performWork` re-fetched after
  each link) — it just underweighted that the staleness those fresh-per-link reads bought could be
  TRADED AWAY on purpose once asked to. See this file's own "`/work`'s cooldown-skip chain rewritten
  to one write per chain" section below for the full writeup: all 11 handlers now return their
  write as a delta instead of performing it, `performWork` accumulates every link's delta into one
  `updateUserFields` call, and the one real cost is that a buff change mid-chain (the exact
  staleness risk this bullet warned about) is no longer picked up by links 2..N of that SAME
  chain — only by this player's NEXT `/work` call. `/take-bounty`'s and `/rob-npc`'s own chains
  below remain unconsolidated (no one has asked for that yet); `/start-raid`'s remains genuinely
  unsafe to consolidate regardless, for the other-player-shared-state reason its own bullet gives.
- **`/take-bounty` and `/rob-npc` are the safe, worthwhile targets.** Both already fold their numeric
  deltas into one `updateUserFields(setAttributes, addAttributes)` call per link, and their shared
  `mercenaryFactory.getMercenaryCooldownSkipSources` pulls Mercenary Rank and Mercenary Buff purely
  from fields already in memory — only Spud Keep's cooldown buff (a single small global doc,
  changing at most once/day) is a genuine per-link DB read, and reading it once at chain-start
  instead of per-link carries negligible staleness risk. Neither has any other-player-shaped shared
  state to worry about (heists and bounties are solo-only).
- **`/start-raid`'s `resolveRaid` is NOT safe to consolidate.** Its own comment already says
  cooldown-skip sources are "recomputed fresh on every call... since guild buffs/Spud Keep/companion
  state can change between them" — and unlike the three solo commands, that state genuinely can
  change mid-chain from OTHER guild members' actions (joining/leaving the raid roster, buying a
  guild buff, Cinderroot's state). The 2026-09-18 `claimGuildRaidSlot` race guard (see this doc's own
  raid section and `guilds.md`) is also a live per-link conditional write that must stay per-link —
  collapsing it to one claim at chain-start would reopen the exact double-raid race that fix closed
  for any other member's concurrent raid attempt.

No code has been changed as a result of this pass — see `.claude/roadmap.md`'s dated entry for the
full per-function reasoning, the recommended scoped-down version (Bounty + Heist only, sharing the
resolution path where the two already mirror each other), and the suggested starting point
(`/rob-npc`, the smallest surface area of the two safe candidates).

**Note on currency (corrected 2026-09-06, player-reported)**: a starch-denominated tax (`/give`'s
starch tax, a starch-flavored `/take-bounty` win's tax) is now converted to potatoes BEFORE it's
credited anywhere — the house account is potato-only, same as the Spud Keep pot, and never holds a
`starches` balance at all. This reverses what used to be documented here: previously the house
account's `starches` field WAS credited directly, on the theory that "the house account holds two
genuinely separate balances, same as any player" — but a player report ("the gromp bot went from 36
to 37 starches" when the visible Kingdom Tax was 2) surfaced that only the Spud Keep POT's share was
ever being converted, while the house's own share silently accumulated raw, un-sellable starches
nobody ever spent. See
[spud-keep.md](spud-keep.md#the-pot-reward-part-2--a-redirect-not-conjured-money) for the exact
convert-then-split shape both starch-capable tax sites now use.

**Every rate in this table (and every other fractional multiplier that touches a real currency field
anywhere in the codebase) is rounded/floored before its result is added to a running total or written
to the DB (2026-09-01 audit, prompted by the Tower `scalingFactor` bug + a live "house account has
0.005 potatoes" report)** — every row above already `Math.floor`s its `taxAmount` before it ever
reaches `addUserDatabase`, confirmed by reading each site, not by keyword-matching a nearby
`Math.round`/`Math.floor`. No additional bug was found; see `roadmap.md`'s "Currency-rounding audit"
entry for the full list of what was checked and the (inconclusive, since no current code path can
produce it) investigation into the house-account symptom itself.

**Balance-testing carve-out (2026-09-19, direct instruction)**: one hardcoded Discord id
(`TAX_EXEMPT_TEST_USER_ID`, constants.js — `"322949698388230147"`) is fully exempt from every tax
`/work`, `/take-bounty`, and `/rob-npc` (Heist) can apply, so a live balance-testing session sees
raw formula output instead of numbers already thinned by the same cuts a real player pays. This is
**not** a general "tax exempt player" feature — a single id, flagged here as exactly the kind of
invariant-breaking carve-out this repo's own convention says to call out rather than bury.

`/take-bounty`'s Kingdom Tax and `/work`/Heist's own separate skim (below) are the only two real
tax mechanisms these 3 commands go through, so the exemption only needs 2 checks:
- **`/take-bounty`'s Kingdom Tax** (`Bounty.WIN_TAX_PERCENT`, table above) — `takeBounty.js` sets
  `taxAmount = 0` outright for this id, which also skips its Spud Keep pot redirect for free (the
  redirect only ever runs `if (taxAmount > 0)`).
- **`workFactory.calculateGainAmount`'s own flat 5% house skim** — this is the ONE function every
  `/work` scenario (regular/golden/large/metal/ancient/sweet — poison is a loss, exempt already by
  not needing this at all) AND Heist's own payout (`mercenaryFactory.resolveNpcRob` reuses this
  exact function) all funnel their reward through, so one check here covers both commands at once.
  Normally the player's own returned `gainAmount` already has a `* .95` reduction permanently baked
  into it (the house's cut isn't a separate deduction from a computed total — it's woven into the
  formula itself, then reverse-derived via `gainAmount / .95 * .05` to credit the house its exact
  share); for the exempt id that multiplier becomes `1` instead of `.95` (the FULL pre-tax amount),
  and the house-credit write is skipped entirely rather than just writing 0 — matching the redirect
  side's "not even attempted" shape above.

**Deliberately does NOT touch**: the Bounty starch-currency branch and Stat Bounty (neither funnels
through `calculateGainAmount`, and Stat Bounty has no percentage-of-reward tax at all — see its own
comment). `/rob` (real player-vs-player robbery) is untouched — it wasn't named in the request
("work and bounties and rob heists" means Heist, `/rob-npc`, not real `/rob`) and already has no
house cut on a loss per the section above regardless.

**Tests**: `workFactory.test.js` gained a dedicated `calculateGainAmount` describe block (a normal
user still pays the 5%/gets 950 from 1000; the exempt id gets the full 1000, no
`addUserDatabase` call at all). `takeBountyTax.test.js` gained a case confirming the exempt id
skips both the house AND pot credit even with a live Spud Keep holder, keeping the full gross
reward. Full suite: **1767/1767** across 95 suites.

## Cooldown-skip chain cap: a hit on the LAST possible link left the cooldown "ready now" instead of resetting it (2026-10-03 fix, all 4 chaining commands)

**Asked** (direct instruction): "For work bounty raid and Rob npc skip chance chaining, make
sure if it chains 5 times even if the last one says it skips again and doesn't auto trigger, it
should actually set the work cooldown to the usual 5 minutes instead of letting them use the
command again."

**Root cause, shared byte-for-byte across all four chaining commands** (`/work`'s `performWork`
here, `/take-bounty`'s `runBountyAttempt`/`runStatBountyAttempt` and `/rob-npc`'s
`runNpcRobAttempt` in [mercenary-bounties.md](mercenary-bounties.md), `/start-raid`'s
`resolveRaid` in [guilds.md](guilds.md)): the cooldown-skip ROLL and the chain-cap CHECK are two
separate steps, and only the second one knows about `chainDepth`. The roll
(`dynamoHandler.calculateWorkTimerValue` for `/work`; `resolveBountyCooldownSkip`/the inline
block in `runNpcRobAttempt`/`resolveRaidCooldown` for the other three) always writes its own
"ready now" cooldown value the instant it rolls a hit, with zero awareness of how deep the chain
already is — it just rolls fresh on every single call. The chain-cap check
(`chainDepth < Work.MAX_COOLDOWN_SKIP_CHAIN_LENGTH` / `...MAX_BOUNTY_RAID_COOLDOWN_SKIP_CHAIN_
LENGTH`) runs AFTER that write already landed, and used to only ever do one thing on a hit:
recurse if under the cap. If the cap was reached on a call whose OWN roll ALSO hit — the exact
"chains 5 times and the 5th [technically 6th, 0-indexed] also says it skips" case the instruction
describes — the chain correctly stopped recursing, but the cooldown field was left at "available
right now," since nothing ever overwrote it. The result embed genuinely said "skipped!" (that
part was real, and deliberately left alone at the time — see the instruction's own "even if the
last one says it skips again" — **though this was reversed 2026-10-04, see this section's own
"Chain Cap wording" follow-up below**), but the player could then immediately run the command
again themselves for a free extra attempt the chain cap was supposed to prevent.

**Fix, identical shape in all four files**: the `if (shouldChain && chainDepth < CAP)` check
became `if (shouldChain) { if (chainDepth < CAP) { recurse } else { overwrite the cooldown field
with the REAL full cooldown } }`. The overwrite write uses exactly the same value/convention each
command's own ordinary miss/loss case already writes (`/work`'s `workTimer`: `Date.now() +
Work.WORK_TIMER_SECONDS * 1000`; `/take-bounty`'s `bountyTimer`/`/rob-npc`'s `npcRobTimer`:
`Date.now()`, since both store a last-ACTION timestamp rather than a future ready-at one;
`/start-raid`'s `raidTimer`: `Date.now() + Raid.RAID_TIMER_SECONDS * 1000`, a future ready-at
timestamp like `/work`'s) — a plain extra `dynamoHandler.updateUserFields`/`updateGuildDatabase`
call, not a new code path.

**Tests.** One new regression test per command (`workCooldownSkipChainCap.test.js`, new file;
new cases appended to `takeBountyCooldownSkip.test.js`/`robNpcCooldownSkip.test.js`/
`startRaidCooldownSkip.test.js`), each forcing a GUARANTEED skip hit on every single link
through `MAX_(BOUNTY_RAID_)COOLDOWN_SKIP_CHAIN_LENGTH + 1` total resolutions (rather than relying
on an astronomically unlikely real streak), then asserting: every real resolution's own write
backdated/showed "ready now" (proving the result embeds were genuinely truthful about skipping),
PLUS one extra final write resetting the cooldown to the real full duration. `/work`'s own test
mocks `dynamoHandler.calculateWorkTimerValue` directly (mutating the same `userDetails` reference
`performWork` holds, mirroring the real implementation's own side-effect shape) since `/work`'s
skip roll lives inside `workFactory.js`'s scenario handlers, not inline in `work.js` the way the
other three commands roll inline. Full suite: **123 suites (1 fully skipped) / 2306 tests (18
skipped, 2288 passing)** — net +4 new tests, 0 broken.

**Cross-repo note**: this is a backend cooldown-enforcement bug fix with no player-visible
formula/data-shape change `financial-project`'s own ported Lambdas (`gromp-economy` for
`/work`/Bounty/Heist's web equivalents) would need to mirror if those web paths independently
implement the same chain-cap logic — not yet audited in this session; flagged per this repo's
CLAUDE.md sibling-repo rule.

**Note (2026-10-03, same day): `/work`'s own "one extra final write" above is now folded into
the single end-of-chain write** the very next section describes — the OUTCOME this fix
guarantees (a real full-duration cooldown, never left "ready now," when the cap is hit on a link
that itself skipped) is unchanged; only `/work`'s write COUNT changed, and only for `/work` —
`/take-bounty`/`/rob-npc`/`/start-raid` still write per-link exactly as described above.

### Chain Cap wording: the capped link's own embed still said "skipped!" even though the write overwrites it a moment later (2026-10-04 follow-up, all 4 chaining commands)

**Asked** (direct instruction): "Whenever a full 5 additional work, raid, bounty, or rob-npc
chain happens can u make sure the skip text says something about how they reached the max amount
of skips timer not reduced." A direct reversal of the "deliberately left alone" call made in this
same section's original fix above — back then the capped link's own "skipped!" flavor text was
judged harmless since "that part was real." On reflection (and by this instruction) it isn't
harmless: the player reads "skipped — go again!" on that exact link, then watches their cooldown
land at a full duration anyway, with nothing on screen explaining why.

**Fix, shared helper + two different wiring shapes** depending on whether each command's embed
is SENT or merely QUEUED by the time the chain-cap check runs:
- `embedFactory.js` gained `createChainCapNoticeField(maxChainLength)` (a plain field object:
  "⏳ Chain Cap Reached: Your cooldown-skip chance hit, but you'd already run this round's max of
  N auto-chained attempts — so this one doesn't count. Your cooldown was **not** reduced; a full
  cooldown applies.") plus an `EmbedFactory.addChainCapNotice(embed, maxChainLength)` method that
  appends it to an existing embed, plus a new `cooldownSkipSource.source === 'chainCapped'` branch
  in `buildCooldownSkipField` that delegates to the same field — one shared source of the actual
  copy, two ways in.
- **`/work`/`/take-bounty` (both chains)/`/rob-npc`** (all four rewritten 2026-10-03 to one
  write/queued-messages-sent-after-the-loop) build and queue each link's embed into
  `pendingMessages` BEFORE the chain-cap check runs, and don't actually SEND anything until after
  the whole loop ends — so the fix mutates the already-built embed in place, right where
  `cappedWithSkip = true` gets set: `embedFactory.addChainCapNotice(pendingMessages[pendingMessages.length - 1].embed, CAP)`.
  No handler-signature changes needed across any of the scenario handlers.
- **`/start-raid`** (never rewritten to the single-write architecture — `/start-raid`'s own write-
  batching remains explicitly deferred, see roadmap.md) sends each link's embed via `sendResult`
  SYNCHRONOUSLY INSIDE the scenario closure, before `resolveRaid`'s own bottom-of-function
  chain-cap check ever runs — by the time that check would fire, the message is already out over
  the network, too late to mutate. Fixed differently: `chainDepth` (already a parameter at this
  call's own top) lets `resolveRaid` compute `isLastChainableLink` up front, before any scenario
  even rolls; `resolveRaidCooldown`'s win-and-skip-hit branch checks it and returns
  `{ source: 'chainCapped', maxChainLength }` instead of the normal flavor object when true — the
  SAME `cooldownSkipSource` that already flows untouched into whichever scenario's own embed call,
  so no scenario closure needed a signature change either. `shouldChain`/`finalNextRaidAvailableAt`
  stay exactly as they were (still `true`/`Date.now()`) so the existing bottom-of-function
  `if (chainDepth < CAP) {...} else { overwrite }` still does the real cooldown-correcting write —
  only the DISPLAYED source changes on that one link; `pickSkipSource`'s own `Math.random()` call
  is skipped entirely in this branch (one fewer roll on the capped link only — harmless, since
  nothing downstream needs it).

**Tests**: one new test per command (`workCooldownSkipChainCap.test.js`,
`takeBountyCooldownSkip.test.js` ×2 — regular ladder AND `takeBountyStatMode.test.js`'s Stat
Bounty submode, `robNpcCooldownSkip.test.js`, `startRaidCooldownSkip.test.js`), each reusing that
file's own pre-existing "hit on every link through the cap" roll sequence and asserting the final
link's own sent embed carries a field named "Chain Cap Reached" mentioning the real cap number
and the word "not." `takeBountyCooldownSkip.test.js`'s OLDER chain-cap test's own comment
("every one of the totalLinks real resolutions still genuinely said 'skipped!'") was corrected —
that's no longer true of the very last link, which is exactly what the new test next to it now
covers. Full suite: **127 of 128 suites (1 pre-existing skip) / 2334 tests (18 pre-existing
skips, 2316 passing)** — net +5 new tests, 0 broken (one known pre-existing flaky test,
`rivalNotorietyAccrual.test.js`'s "above NOTORIETY_GAIN_HALVING_THRESHOLD" case, was independently
confirmed to fail at roughly the same ~10-15% rate on a clean, unmodified checkout — unrelated to
this change, not investigated further here).

**Cross-repo note**: not yet ported to `financial-project` — if its own `gromp-economy`/
`gromp-guilds`/`gromp-mercenary` Lambdas have an equivalent chain-cap branch with the same
"skipped!" text left in place, it needs the identical wording fix to stay in sync.

## `/work`'s cooldown-skip chain rewritten to one write per chain instead of one write per link (2026-10-03)

**Asked** (direct instruction, choosing the full-rewrite option over a scoped-down safe win after
being shown both, including this exact tradeoff): collapse `/work`'s own cooldown-skip chain (1 to
`Work.MAX_COOLDOWN_SKIP_CHAIN_LENGTH + 1` = 6 resolutions) from one `dynamoHandler.updateUserFields`
call per link down to exactly ONE call for the whole chain, regardless of depth — the exact
consolidation the "Cooldown-skip chain: per-link DB cost" section above originally argued `/work`
specifically was NOT safe to do, given the mechanics as they stood 2026-09-20.

**How, mechanically** — full detail (file-by-file, including the two real bugs this surfaced and
had to be fixed along the way) lives in `.claude/roadmap.md`'s own dated entry for this change;
summarized here for this doc's own "what does the code actually do today" purpose:
- All 11 `workFactory.js` scenario handlers stopped writing to the DB themselves. Each one still
  computes its reward exactly as before, but stashes the write it would have made onto a
  transient `userDetails._workChainDelta` (`{setFields, addFields, houseTax?, mimicHoardDelta?,
  guildRaidTimerGuildId?}`) instead — mirroring the existing `_cooldownSkippedByCompanion`/
  `_cooldownSkipChance`/`_companionXpGained` transient-flag convention this file already uses, so
  no handler's own return VALUE needed to change shape.
- `performWork` is no longer recursive. One `while` loop runs the whole chain, merging each link's
  delta into an in-memory accumulator (and onto `userDetails` itself, so later links/checks see
  this link's real result without a re-fetch), then fires exactly one `updateUserFields` call
  after the loop ends.
- `calculateWorkTimerValue` (`dynamoHandler.js`) gained an optional 4th `cachedSources` param.
  `performWork` reads the chain's cooldown-skip sources (`getWorkCooldownSkipSources`) exactly
  ONCE, at chain-start, and hands that same snapshot to every link's own skip roll for the rest of
  that chain, instead of each link re-fetching fresh.

**The tradeoff this specifically cost — the "per-link DB cost" section above's own warning, now
real.** A buff change mid-chain (a companion swap, a guild buff changing, Spud Keep's holder
changing) is no longer picked up by links 2 through N of the SAME chain — only by this player's
NEXT `/work` call, since the whole chain now rolls its skip chance against one snapshot read at
link 1. This is pinned by an actual test now
(`workChainWriteCount.test.js`'s "buff-staleness tradeoff" block), not just documented here. A
second, separate consequence (not a tradeoff anyone asked for — a direct, unavoidable result of
"exactly one write") is that the whole chain is now atomic: nothing is written or announced until
that one write succeeds, so a crash partway through a multi-link chain now discards the whole
chain's result instead of just the link that crashed (the auto-recovery message the player sees
is unchanged, and is now actually accurate about the WHOLE chain rather than just whichever link
failed).

**What did NOT change**: every reward odds/formula/amount, the message sequence sent to the
player (same content, same order, one embed per resolution), and the 2026-10-03 chain-cap-reset
fix's own guarantee (the section directly above this one) — still ends up with a real
full-duration `workTimer` when the cap is hit on a link that itself skipped, just as part of the
one combined write now.

**Tests / full suite result**: see `.claude/roadmap.md`'s own dated entry for the complete list;
headline numbers were **125 of 126 suites (1 pre-existing, unrelated skip) / 2318 tests (18
pre-existing, unrelated skips, 2300 passing)**, net +3 new tests over the pre-rewrite baseline.

**Cross-repo note**: pure backend write-count/architecture change, no player-visible formula or
data-shape change — not flagged for `financial-project` porting.
