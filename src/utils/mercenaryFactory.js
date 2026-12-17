const { MercenaryRank, Bounty, BountyScenarios, BountyStatReward, StatBountyFlavor, RobNpc, MercenaryCompanionDrop, Work, Raid, Rival, RivalMercenaries, SpudKeep } = require("../utils/constants");
const { getRandomFromInterval } = require("../utils/helperCommands");
const { getEffectiveRaidPower, rollWeightedTier } = require("../utils/raidFactory");
const { calculateGainAmount, applyCatchUp, getGuildWorkMulti, getCompanionWorkMulti, getWorldBuffWorkMulti, getWorldBuffWorkMultiPercent, getPotionWorkMulti, getMercenaryWorkMulti } = require("../utils/workFactory");
const companionFactory = require("../utils/companionFactory");
const rebirthFactory = require("../utils/rebirthFactory");
const dynamoHandler = require("../utils/dynamoHandler");
const spudKeepFactory = require("../utils/spudKeepFactory");
const mercenaryBuffFactory = require("../utils/mercenaryBuffFactory");

// Maps Bounty.TIERS' own numeric 1-12 tier down to the 3-band I/II/III shape
// BountyScenarios/BountyStatReward/STARCH_TIER_MULTIPLIER/MercenaryCompanionDrop.
// YUKON_CHANCE/Rival.NOTORIETY_PER_BOUNTY_TIER all still use for flavor text, the rare
// stat-reward roll, currency ratios, and notoriety — see constants.js's Bounty block for
// why: reusing those 3 existing pools avoids authoring 12 tiers' worth of fresh flavor
// text for a rework that was explicitly scoped to difficulty/reward/penalty/tier-selection.
function getBandLetter(tierNum) {
    if (tierNum <= 4) return 'I';
    if (tierNum <= 8) return 'II';
    return 'III';
}

// Bounty modes (2026-10-12, direct instruction: "split up 1-4 = regular 5-8 = elite 9-12 =
// legendary" — mirroring Guild Raid's own Regular/Elite/Legendary modes): each non-baby mode
// owns exactly one of the 3 bands getBandLetter already defines (B1-4 = I, B5-8 = II, B9-12 =
// III), so a mode's tier pool is simply "every Bounty.TIERS entry in that band" and which
// scenario/stat-reward/Yukon/Medley pool it uses (all keyed by band letter) falls out unchanged.
// Within the chosen mode the tier is still rolled by the mercenary's own power via
// raidFactory.rollWeightedTier, exactly like a Guild Raid roll within its mode's own 4 tiers.
const BOUNTY_MODE_BAND = { regular: 'I', elite: 'II', legendary: 'III' };

function getBountyModeTiers(mode) {
    const band = BOUNTY_MODE_BAND[mode];
    return band ? Bounty.TIERS.filter(t => getBandLetter(t.tier) === band) : null;
}

// Threshold lookup, same exact shape/pattern as raidFactory.getRaidLevelInfo off
// RaidLevel.THRESHOLDS — highest threshold not exceeded by winCount wins; computed live
// off mercenaryBountyWinCount, never stored (same "guild level" precedent).
function getMercenaryRankInfo(winCount) {
    const wins = Number.isFinite(winCount) ? winCount : 0;
    const sorted = MercenaryRank.THRESHOLDS;
    const tierIndex = [...sorted].reverse().find(t => wins >= t.winsRequired).rank - 1;
    const tier = sorted[tierIndex];
    const nextTier = sorted[tierIndex + 1];
    return {
        rank: tier.rank,
        rewardMultiplier: tier.rewardMultiplier,
        rivalSuccessBonus: tier.rivalSuccessBonus,
        cooldownReductionPercent: tier.cooldownReductionPercent,
        winsToNextRank: nextTier ? nextTier.winsRequired - wins : null
    };
}

// Mirrors workFactory.js's calculatePassiveAmount/calculateBankCapacityAmount exactly —
// duplicated rather than imported since those two are private, module-scoped functions
// there (only WorkFactory, getCurrentWeekTag, computePoisonMitigation,
// getEffectiveScenarioChance, and the four reward-formula helpers this file actually
// needs are exported — see workFactory.js's own module.exports comment). This is the same
// "mirrored, not shared" convention that file's own getNextShopTier/isSundayEST already
// establish for small pure functions duplicated across files in this codebase.
// roundIncrement is 10000 for passiveAmount, 50000 for bankCapacity (workFactory.js's own
// hardcoded increments) — parameterized here since this one helper covers both.
function calculatePercentDelta(previousValue, rewardMultiplier, maxGain, roundIncrement) {
    const raw = previousValue * rewardMultiplier;
    const newAmount = Math.round(raw / roundIncrement) * roundIncrement;
    const isIncreaseGreaterThanMin = newAmount - previousValue > roundIncrement;
    if (isIncreaseGreaterThanMin) {
        return Math.min(newAmount - previousValue, maxGain);
    }
    return roundIncrement;
}

// Resolves one TIER_I_GRANT/TIER_II_GRANT pool entry into its final { type, amount } delta —
// shared by pickStatGrant's single-pick branches and Rival's pickTwoDistinctStatGrants.
function resolveGrantAmount(picked, userDetails) {
    if (picked.type === 'workMultiplierAmount') {
        return { type: 'workMultiplierAmount', amount: picked.amount };
    }
    const currentValue = picked.type === 'passiveAmount' ? userDetails.passiveAmount : userDetails.bankCapacity;
    const roundIncrement = picked.type === 'passiveAmount' ? 10000 : 50000;
    return { type: picked.type, amount: calculatePercentDelta(currentValue, picked.amount, picked.maxGainSweetPotato, roundIncrement) };
}

// Pool-selection half of the old pickStatGrant, split out (2026-09-20, Guild Raid Stat
// Reward) so a caller can pick WHICH track(s) a tier grants without yet knowing any
// specific user's stats — needed by startRaid.js's shared post-resolution roll, which picks
// the pool once per raid but must resolve it separately PER GUILD MEMBER (see
// raidFactory.handlePercentStatSplit) since passiveAmount/bankCapacity are a percentage of
// each member's OWN current stat, unlike Bounty's single-recipient roll. Returns the
// UNRESOLVED recipe — same entry shape TIER_I_GRANT/TIER_II_GRANT's own pool entries use
// ({ type, amount, maxGainSweetPotato }) — ready for resolveGrantAmount to turn into a final
// delta once a specific userDetails is known. Tier I/II pick ONE of three tracks uniformly
// at random; Tier III returns all three tracks at once, matching workFactory.js's
// metalPotatoRewards shape exactly.
function pickStatGrantPool(tierLetter) {
    if (tierLetter === 'III') {
        const grant = BountyStatReward.TIER_III_GRANT;
        return [
            { type: 'workMultiplierAmount', amount: grant.workMultiplierAmount },
            { type: 'passiveAmount', amount: grant.passiveMultiplier, maxGainSweetPotato: grant.passiveMaxGain },
            { type: 'bankCapacity', amount: grant.bankMultiplier, maxGainSweetPotato: grant.bankMaxGain }
        ];
    }
    const pool = tierLetter === 'I' ? BountyStatReward.TIER_I_GRANT : BountyStatReward.TIER_II_GRANT;
    return [pool[Math.floor(Math.random() * pool.length)]];
}

// The actual grant-picking logic shared by rollBountyStatReward (Bounty's rare roll) and
// resolveGuaranteedStatBump (Rival's guaranteed-on-win bump) — tierLetter is I/II/III in
// both callers (Rival's easy/medium/hard map onto these 1:1, see resolveGuaranteedStatBump).
// Now just pickStatGrantPool's unresolved recipe resolved against ONE specific user —
// byte-identical output/RNG-call-count to the pre-split implementation (verified: the I/II
// branch still makes exactly one Math.random() call, III still makes none), kept as its own
// function since every existing single-recipient caller (Bounty, Rival) still wants a
// one-call "pick and resolve for this user" API. Always returns an array of { type, amount }
// — already-resolved final deltas (percentage-of-current-stat, capped, min-increment
// rounded, same math Sweet/Metal Potato's own handlers use) ready to hand to
// raidFactory.handleStatSplit one entry at a time.
function pickStatGrant(tierLetter, userDetails) {
    return pickStatGrantPool(tierLetter).map(entry => resolveGrantAmount(entry, userDetails));
}

// The rare permanent stat-increase branch (constants.js's BountyStatReward) — checked
// once per Bounty WIN, never a loss. Returns null on a miss, otherwise pickStatGrant's array.
function rollBountyStatReward(tierLetter, userDetails) {
    const rollChance = BountyStatReward.ROLL_CHANCE[tierLetter];
    if (Math.random() >= rollChance) {
        return null;
    }
    return pickStatGrant(tierLetter, userDetails);
}

// One function that returns everything /take-bounty's embed needs (success roll, tier
// roll, scenario draw, reward/penalty math, the stat-reward roll, the Yukon roll) —
// computation only, no DB writes; the caller (take-bounty.js) owns persisting the result,
// same division of labor raidFactory.js's own handlePotatoSplit-vs-startRaid.js split
// already uses. `mode` is 'baby' (always Bounty.TIERS[0], guaranteed — mirrors Baby
// Raid's own role) or one of 'regular' (tiers 1-4) / 'elite' (5-8) / 'legendary' (9-12)
// (2026-10-12 — see BOUNTY_MODE_BAND above), whose own 4 tiers are dynamically weighted by
// the mercenary's own current power via raidFactory.rollWeightedTier — same math Guild
// Raid's own T1-T4 use within a mode, with no rank-gating layered on top (see
// constants.js's Bounty.TIERS comment for the 2026-08-28 rework this builds on).
// A mercenary's effective raid-style power for Bounty purposes — same formula both
// resolveBountyAttempt (below) and resolveStatBounty's own Metal Potato Medley roll need,
// factored out 2026-10-03 so the two can never drift apart. A 1-person "roster" run through
// the exact same formula a guild raid uses — getEffectiveRaidPower is already generic over
// an array of userDetails, not guild-shaped (confirmed directly against raidFactory.js — no
// changes needed there at all). The headcount bonus is 0 for a length-1 array by
// construction.
//
// World Boss's workMulti buff (2026-09-04, direct instruction) applied the same way
// startRaid.js applies Firefly's guildRaidMultiplierPercent — multiplied in AFTER
// getEffectiveRaidPower, never inside raidFactory.js itself (that function is reused
// as-is by Tower's entry gate, which deliberately excludes guild/world buffs).
async function computeEffectiveBountyPower(userDetails) {
    const worldBuffPercent = await getWorldBuffWorkMultiPercent();
    const rankInfo = getMercenaryRankInfo(userDetails.mercenaryBountyWinCount);
    // The mercenary's own workMulti buff (2026-09-30, direct instruction: "have both buffs
    // affect things like raids/bounties but NOT spud keep or tower") — same "fetched once,
    // multiplied in separately" shape as the World Boss buff just above, for the identical
    // reason: getEffectiveRaidPower is reused as-is by Tower's entry gate and Spud Keep's own
    // power calc, both of which must stay unaffected. Unlike the guild's own buff (guild-wide,
    // read off the guild's own document), this is a per-mercenary selection read straight off
    // userDetails.
    const mercWorkMultiPercent = userDetails.mercenaryBuff === "workMulti" ? mercenaryBuffFactory.getMercenaryBuffValue("workMulti", rankInfo.rank) : 0;
    const effectiveBountyPower = getEffectiveRaidPower([userDetails]) * (1 + worldBuffPercent) * (1 + mercWorkMultiPercent);
    return { effectiveBountyPower, rankInfo };
}

// Picks this attempt's wanted-poster scenario for a band with ONE Math.random() call: the top STARCH_CHANCE of the range picks
// uniformly among the band's starch-flavored scenarios, the rest among its potato ones (2026-12-17, direct instruction: starch
// wins cut to 10%). Starch sits at the HIGH end so a low roll keeps landing on the first potato scenario, as the old uniform pick
// did. Replaces the implicit "3 of 10 scenarios are starch" split (about 30%) with a tunable constant while keeping each
// scenario's flavor text matched to its currency.
function pickBountyScenario(bandLetter, roll = Math.random()) {
    const pool = BountyScenarios[bandLetter];
    const starch = pool.filter(s => s.currency === 'starch');
    const potato = pool.filter(s => s.currency !== 'starch');
    const r = Math.min(roll, 1 - Number.EPSILON);
    const starchStart = 1 - Bounty.STARCH_CHANCE;
    if (starch.length > 0 && r >= starchStart) {
        return starch[Math.floor(((r - starchStart) / Bounty.STARCH_CHANCE) * starch.length)];
    }
    const potatoPool = potato.length > 0 ? potato : pool;
    const span = starch.length > 0 ? starchStart : 1;
    return potatoPool[Math.floor((r / span) * potatoPool.length)];
}

async function resolveBountyAttempt(userDetails, mode) {
    const { effectiveBountyPower, rankInfo } = await computeEffectiveBountyPower(userDetails);
    let tierEntry;
    if (mode === 'baby') {
        tierEntry = Bounty.TIERS[0];
    } else {
        const modeTiers = getBountyModeTiers(mode);
        if (!modeTiers) throw new Error(`resolveBountyAttempt: unknown bounty mode "${mode}"`);
        tierEntry = rollWeightedTier(modeTiers, 1, effectiveBountyPower); // guildLevel arg unused — no tier here carries minGuildLevel
    }
    const { tier: tierNum, difficulty, reward: rewardBase, penalty: penaltyBase, starchReward: starchRewardBase } = tierEntry;
    const bandLetter = getBandLetter(tierNum);

    // Metal Potato Medley (2026-10-03, direct instruction) — Bounty's own analog of Guild
    // Raid's flat 1% Metal King roll. 'regular' mode only, same as Metal King itself excludes
    // Baby Raid — rolled AFTER the tier/band above, reusing whichever band the already-rolled
    // tier landed in (NO second band roll) rather than rolling anything fresh. See
    // Bounty.METAL_POTATO_MEDLEY's own comment in constants.js for the full band-reward
    // derivation (a literal numeric copy of Raid's own Regular/Elite/Legendary Metal King
    // numbers, keyed by band instead of guild mode).
    const isMetalPotatoMedley = mode !== 'baby' && Math.random() < Bounty.METAL_POTATO_MEDLEY_CHANCE;
    const medleyBand = isMetalPotatoMedley ? Bounty.METAL_POTATO_MEDLEY[bandLetter] : null;

    // A Medley attempt rolls its own success chance against its OWN (much higher) band
    // difficulty, same shared Raid.REGULAR_MAXIMUM_RAID_SUCCESS_RATE cap every Bounty tier
    // already uses — Metal King's own three brackets each cap against their OWN mode's
    // maximum rate, but Bounty has only ever had the one (Regular-mode-equivalent) rate, so
    // there's nothing to branch on here.
    const effectiveDifficulty = isMetalPotatoMedley ? medleyBand.difficulty : difficulty;
    const successChance = Math.min(effectiveBountyPower / effectiveDifficulty, Raid.REGULAR_MAXIMUM_RAID_SUCCESS_RATE);
    const won = Math.random() < successChance;

    // Medley has its own dedicated flavor (constants.js's metalPotatoMedley, mirrors
    // metalKingRaidBoss's shape exactly) instead of BountyScenarios' per-band wanted-poster
    // flavor — no scenario roll (and no Math.random() call) happens on this branch.
    const scenario = isMetalPotatoMedley ? null : pickBountyScenario(bandLetter);

    const result = {
        tier: tierNum,
        mode,
        won,
        successChance,
        scenario,
        rankInfo,
        isMetalPotatoMedley,
        // Medley's own reward/penalty always denominate in potatoes (mirrors Metal King,
        // which has no starch-reward concept at all) — a normal loss already always does too,
        // so only a normal WIN needs the scenario's own currency pick.
        currency: (!isMetalPotatoMedley && won) ? scenario.currency : 'potato',
        rewardAmount: 0,
        penaltyAmount: 0,
        statReward: null,
        yukonHit: false
    };

    if (won) {
        if (isMetalPotatoMedley) {
            // Direct numeric copy of Guild Raid's own Metal King win math (same ×0.8-1.2
            // range roll, no raidRewardMultiplier term — Bounty has no guild-level reward
            // multiplier concept), ADDITIONALLY scaled by the mercenary's own
            // rankInfo.rewardMultiplier for consistency with every other Bounty win's reward
            // (the one deliberate departure from a pure Metal King copy — Guild Raid has no
            // per-member rank multiplier to apply in the first place). Deliberately skips the
            // rare rollBountyStatReward roll and the Yukon drop roll below — Medley's own
            // guaranteed flat stat grant (mirroring raidFactory.handleStatSplit's shape, one
            // mercenary instead of a roster) IS this win's whole stat-reward story, not an
            // addition on top of it.
            const rangeRoll = getRandomFromInterval(.8, 1.2);
            result.rewardAmount = Math.round(medleyBand.reward * rangeRoll * rankInfo.rewardMultiplier);
            result.statReward = [
                { type: 'workMultiplierAmount', amount: medleyBand.multiplierReward },
                { type: 'passiveAmount', amount: medleyBand.passiveReward },
                { type: 'bankCapacity', amount: medleyBand.capacityReward }
            ];
        } else {
            const yukonRewardBonus = companionFactory.getActivePerkValue(userDetails, "bountyRewardPercent");

            // Both currencies share the exact same roll shape now (2026-09-21, direct
            // instruction — see Bounty.STARCH_REFERENCE_PRICE's own comment in constants.js):
            // this tier's own fixed base (rewardBase potatoes, or starchRewardBase starches —
            // rewardBase's own value already converted to an equivalent starch count at the
            // 13,000-potato reference price) times the same .8-1.2 range roll, rank multiplier,
            // and Yukon bonus. Neither currency depends on the WINNER's own workMultiplierAmount
            // any more — true parity between the two at every tier/rank/power level, not just
            // at one reference point.
            const rangeRoll = getRandomFromInterval(.8, 1.2);
            const base = scenario.currency === 'potato' ? rewardBase : starchRewardBase;
            result.rewardAmount = Math.round(base * rangeRoll * rankInfo.rewardMultiplier * (1 + yukonRewardBonus));

            result.statReward = rollBountyStatReward(bandLetter, userDetails);
            result.yukonHit = Math.random() < MercenaryCompanionDrop.YUKON_CHANCE[bandLetter];
        }
    } else if (isMetalPotatoMedley) {
        // Bounty.METAL_POTATO_MEDLEY_PENALTY (always 0) — overrides Bounty's own climbing
        // per-tier penalty entirely for this one roll, mirroring every Metal King bracket's
        // own "costs nothing win or lose" shape.
        result.penaltyAmount = Bounty.METAL_POTATO_MEDLEY_PENALTY;
    } else {
        // penaltyBase (Bounty.TIERS' own `penalty` field) already has the old
        // SOLO_BOUNTY_REWARD_SHARE (0.15) folded directly into its stored value (see
        // constants.js's Bounty.TIERS comment) — no separate discount multiplication needed
        // here anymore. Still deliberately NOT reduced further by rankInfo.rewardMultiplier
        // or Yukon's bountyRewardPercent (those stay reward-side-only perks), so as a
        // mercenary ranks up, wins keep growing while losses stay flat — the risk/reward
        // ratio genuinely improves with progression instead of losses just being an
        // always-worse mirror of gains.
        result.penaltyAmount = Math.round(Math.abs(penaltyBase) * getRandomFromInterval(.8, 1.2));
    }

    return result;
}

// Stat Bounty (2026-09-10, direct instruction — "Add a stat bounty for mercs... very
// similar to guild stat raids with 50% chance for .2 multi and costing 300k") — a third
// /take-bounty mode, computation only (no DB writes, same division of labor
// resolveBountyAttempt/resolveNpcRob already use; takeBounty.js's own stat-mode chain loop
// owns the affordability check AND all persistence — deliberately NOT this function's job,
// keeping the responsibility split clean: this function only ever rolls, never touches
// userDetails.potatoes). See constants.js's Bounty.STAT_BOUNTY_SUCCESS_CHANCE comment for
// why the NORMAL roll is flat rather than a power-scaled formula like Guild Stat Raid's
// calculateRaidSuccessChance.
//
// Metal Potato Medley for Stat Bounty (2026-10-03, direct instruction) — Stat Bounty's own
// analog of the Regular-ladder Medley above AND of Guild Stat Raid's own Metal King
// bracket (startRaid.js's statRaidScenarios[0]), checked independently every attempt via the
// SAME flat 1% roll (Bounty.METAL_POTATO_MEDLEY_CHANCE). On a hit, this REPLACES the normal
// flat-50%-chance/cost/reward entirely for that one attempt (same "takes over completely"
// shape the Regular ladder's own Medley already has):
// - Success chance switches from the flat, power-independent STAT_BOUNTY_SUCCESS_CHANCE to
//   the normal raid-style power-ratio formula (effectiveBountyPower / difficulty), capped at
//   Raid.MAXIMUM_STAT_RAID_SUCCESS_RATE (0.5) instead of the Regular ladder's own
//   Raid.REGULAR_MAXIMUM_RAID_SUCCESS_RATE (0.95) — mirrors Guild Stat Raid's own Metal King
//   bracket exactly, which caps against MAXIMUM_STAT_RAID_SUCCESS_RATE while every OTHER
//   Guild Raid mode caps against its own higher rate.
// - Reuses Bounty's own Band I Medley numbers (Bounty.METAL_POTATO_MEDLEY.I — same
//   difficulty, 2000, NOT scaled up for Elite/Legendary-equivalent stakes) as the base,
//   mirroring Guild Stat Raid reusing ITS OWN regular-mode Metal King numbers rather than
//   Elite's/Legendary's. Doubled at the point of use (not duplicated as a new constant),
//   same ×2 Guild Stat Raid's own Metal King bracket applies to ITS reward numbers.
// - On a win: potatoes (the Band I base, doubled, through the same ×0.8-1.2 range roll and
//   rankInfo.rewardMultiplier scaling every other Bounty win's reward already uses) PLUS all
//   three permanent stat grants (workMultiplierAmount/passiveAmount/bankCapacity, doubled),
//   not just the single workMultiplierAmount grant a normal Stat Bounty win pays — Stat
//   Bounty never pays potatoes at all outside this branch, so this is the one place it does.
// - Costs NOTHING at all, win or lose — bypasses Bounty.STAT_BOUNTY_COST's normal
//   win-or-lose charge entirely, same "costs nothing win or lose" shape every Metal King
//   bracket already has (including the Regular ladder's own Medley, which zeroes the
//   penalty the same way via METAL_POTATO_MEDLEY_PENALTY).
async function resolveStatBounty(userDetails) {
    const isMetalPotatoMedley = Math.random() < Bounty.METAL_POTATO_MEDLEY_CHANCE;
    if (isMetalPotatoMedley) {
        const { effectiveBountyPower, rankInfo } = await computeEffectiveBountyPower(userDetails);
        const medleyBand = Bounty.METAL_POTATO_MEDLEY.I;
        const successChance = Math.min(effectiveBountyPower / medleyBand.difficulty, Raid.MAXIMUM_STAT_RAID_SUCCESS_RATE);
        const won = Math.random() < successChance;

        const result = {
            mode: 'stat',
            won,
            successChance,
            cost: 0,
            statGrantAmount: 0,
            flavor: null,
            isMetalPotatoMedley: true,
            rankInfo,
            rewardAmount: 0,
            statReward: null
        };
        if (won) {
            const rangeRoll = getRandomFromInterval(.8, 1.2);
            result.rewardAmount = Math.round(medleyBand.reward * 2 * rangeRoll * rankInfo.rewardMultiplier);
            result.statReward = [
                { type: 'workMultiplierAmount', amount: medleyBand.multiplierReward * 2 },
                { type: 'passiveAmount', amount: medleyBand.passiveReward * 2 },
                { type: 'bankCapacity', amount: medleyBand.capacityReward * 2 }
            ];
        }
        return result;
    }

    const successChance = Bounty.STAT_BOUNTY_SUCCESS_CHANCE;
    const won = Math.random() < successChance;
    const flavor = StatBountyFlavor[Math.floor(Math.random() * StatBountyFlavor.length)];

    return {
        mode: 'stat',
        won,
        successChance,
        cost: Bounty.STAT_BOUNTY_COST,
        statGrantAmount: won ? Bounty.STAT_BOUNTY_REWARD : 0,
        flavor,
        isMetalPotatoMedley: false,
        rewardAmount: 0,
        statReward: null
    };
}

// /rob-npc's own single resolve function — solo-only heist against a fictional target,
// no real player involved, newly-minted payout. workGainAmount/catchUpBonus are computed
// by the caller (rob-npc.js) the same way work.js's callback computes them for a real
// /work call, kept as params here rather than fetched internally so this stays testable
// without mocking dynamoHandler.getCachedServerTotal for every case.
//
// heistTierKey selects which RobNpc.TIERS entry to run (a required `heist-type` option on
// /rob-npc — see robNpc.js), defaulting to Tier I ('market_stall') so every pre-existing
// call site keeps behaving exactly as it did before roadmap #50's Heist Ladder rework: a
// whiff-only, no-penalty, 5,000-cap attempt with the same rank-scaled odds it always had.
//
// NOT fully write-free on a win, despite this module's own header comment — see the
// deferTax:true call to workFactory.calculateGainAmount below (2026-10-03 chain
// write-count rewrite note): that shared /work-formula helper defaults to an IMMEDIATE
// house-tax write unless told otherwise, which this function previously left at its
// default. Fixed to defer it (return the amount as { gainAmount, houseTax } instead of
// writing it itself) so robNpc.js's own chain loop can accumulate it across every link
// and fire one write for the whole chain, same as every other value here.
async function resolveNpcRob(userDetails, workGainAmount, catchUpBonus = 0, heistTierKey = RobNpc.TIERS[0].key) {
    const tier = RobNpc.TIERS.find(t => t.key === heistTierKey);
    const rankInfo = getMercenaryRankInfo(userDetails.mercenaryBountyWinCount);
    // Simplified 2026-08-23, direct instruction — this used to read a separate,
    // /rob-npc-only npcRobChanceFlat perk. Now shares the same robChanceFlat perk real
    // /rob's own bonus already uses (Barn Owl/Yukon; Elder Rootbeard also did, until its
    // own copy was swapped for starchCapacityPercent 2026-09-28) — the base chance
    // formula below still stays its own flat/rank-based thing, not wealth-ratio-based like
    // real /rob's calculateRobChance, only the bonus source is now shared. Since the Heist
    // Ladder rework, the base/perRank/cap numbers themselves come from the picked tier
    // rather than a single shared RobNpc.BASE_CHANCE/CHANCE_PER_RANK/MAX_CHANCE.
    // Mercenary Buff's robChance category (2026-09-09, direct instruction — additively
    // extended to Heist alongside real /rob, unlike the rest of this feature which
    // deliberately stayed off RobNpc.TIERS entirely; see systems/mercenary-bounties.md's
    // Mercenary Buff section). Same rank lookup already computed above, same bucket as
    // Yukon/Barn Owl's robChanceFlat perk — purely additive, no other term in this
    // function changes.
    const mercenaryBuffRobChanceBonus = (userDetails.isMercenary && userDetails.mercenaryBuff === "robChance")
        ? mercenaryBuffFactory.getMercenaryBuffValue("robChance", rankInfo.rank)
        : 0;
    const npcRobChanceBonus = companionFactory.getActivePerkValue(userDetails, "robChanceFlat") + mercenaryBuffRobChanceBonus;
    const tierChance = Math.min(
        tier.baseChance + tier.chancePerRank * (rankInfo.rank - 1),
        tier.maxChance
    );

    // Reward-roll-coupled risk (2026-09-09, direct instruction — see RobNpc.
    // REWARD_ROLL_SUCCESS_SPREAD's own comment in constants.js). Rolled BEFORE the win/loss
    // check now (previously this exact roll only ever happened after a win, purely to size
    // the payout) — the same roll both sizes the reward AND nudges THIS attempt's own odds:
    // rewardRollT=0 (bottom of the .8-1.2x range, smallest possible payout) is the safest
    // attempt this tier can offer, rewardRollT=1 (top of the range, biggest possible payout)
    // is the riskiest. Symmetric around tierChance, so the average odds across the whole
    // roll distribution still equal the tier's own flat formula.
    const rewardRoll = getRandomFromInterval(.8, 1.2);
    const rewardRollT = (rewardRoll - .8) / .4; // 0 (smallest reward) .. 1 (largest reward)
    const riskAdjustedChance = tierChance - RobNpc.REWARD_ROLL_SUCCESS_SPREAD * (rewardRollT - 0.5);
    // RobNpc.MAXIMUM_SUCCESS_RATE (2026-09-29) is the final clamp, applied AFTER
    // npcRobChanceBonus — every earlier term is already bounded to [0,1] on its own, but the
    // companion/Mercenary Buff bonus added here never had a ceiling of its own before this.
    const successChance = Math.min(RobNpc.MAXIMUM_SUCCESS_RATE, Math.max(0, Math.min(1, riskAdjustedChance)) + npcRobChanceBonus);
    const won = Math.random() < successChance;

    // Computed either way now (win or loss) — the loss side scales gently off the same
    // developed-power number the win side scales off fully, see the penalty branch below.
    // Deliberately excludes applyCatchUp's bonus (added only for the reward side further
    // down) — catch-up exists to help an underperforming player keep pace with a maturing
    // economy, so a catch-up-boosted player shouldn't also take a BIGGER loss because of
    // the same boost meant to help them.
    const userMultiplier = userDetails.workMultiplierAmount;
    const guildMultiplier = await getGuildWorkMulti(userDetails, userMultiplier); // always 0 — a mercenary can never be guilded
    const companionMultiplier = getCompanionWorkMulti(userDetails, userMultiplier);
    const rebirthMultiplier = userMultiplier * rebirthFactory.getLiveRebirthPercent(userDetails);
    // World Boss's workMulti buff (2026-09-04, direct instruction) — same absolute-amount
    // shape every /work-shaped reward already uses, was missing here too.
    const worldBuffMultiplier = await getWorldBuffWorkMulti(userMultiplier);
    // Trading Post's Steadfast Draught (systems/trading-post.md) — same bucket as every
    // other term here.
    const potionMultiplier = getPotionWorkMulti(userDetails, userMultiplier);
    // The Mercenary Buff's workMulti category (2026-11-01, direct instruction after a player
    // asked whether it reaches Bounty — it did, via computeEffectiveBountyPower, but this
    // term was missing, so a merc running the buff earned it on /work and Bounty power yet
    // not on Heist's reward or loss-scale). Same absolute-amount shape every /work handler
    // adds it with (userMultiplier * the rank's buff percent), and like the other terms it
    // lands in both the win-side reward and the loss-side lossScale via the cap below.
    const mercenaryBuffMultiplier = getMercenaryWorkMulti(userDetails, userMultiplier);
    const developedMultiplier = userMultiplier + guildMultiplier + companionMultiplier + rebirthMultiplier + worldBuffMultiplier + potionMultiplier + mercenaryBuffMultiplier;
    // Capped 2026-09-12, direct instruction — see RobNpc.MAX_REWARD_MULTIPLIER's own comment
    // in constants.js. Applied to BOTH the loss-side lossScale below and the win-side reward
    // (via effectiveMultiplier further down), so risk and reward flatten together past this
    // point rather than a player's downside continuing to grow after their upside stopped.
    const cappedDevelopedMultiplier = Math.min(developedMultiplier, RobNpc.MAX_REWARD_MULTIPLIER);

    const result = { won, successChance, rankInfo, tier: tier.key, amount: 0, penaltyAmount: 0, statReward: null, houseTax: 0 };
    if (!won) {
        // Tier I stays whiff-only (hasPenalty: false) — the safe, always-available intro
        // action with zero regression from before this tier system existed. Tiers II-IV
        // carry a real loss on a whiff instead, that tier's own penaltyPercentOfCap
        // fraction of its own payoutCap (escalating 0.5/0.75/1.0 across the three —
        // 2026-09-08, direct instruction — see RobNpc's own comment) with the same
        // +/-20% variance every other reward/penalty pair in this game rolls.
        //
        // Direct instruction: since the win side scales FULLY with the player's own
        // developed power (calculateGainAmount below multiplies straight through by
        // effectiveMultiplier), a loss should reflect that too — just gently, not 1:1, so
        // a heavily-progressed player's loss stays well under their own win at the same
        // tier rather than mirroring it. LOSS_MULTIPLIER_SCALING (15%) applies only a
        // fraction of developedMultiplier's excess over 1x; a brand-new player (1x) sees no
        // change from the flat pre-scaling baseline at all.
        if (tier.hasPenalty) {
            const lossScale = 1 + RobNpc.LOSS_MULTIPLIER_SCALING * (cappedDevelopedMultiplier - 1);
            result.penaltyAmount = Math.round(tier.payoutCap * tier.penaltyPercentOfCap * getRandomFromInterval(.8, 1.2) * lossScale);
        }
        return result;
    }

    // Same formula every /work reward already uses (handleGoldenPotato/handleLargePotato's
    // exact shape) — deliberately NOT scaled by MercenaryRank's reward multiplier or
    // Yukon's bountyRewardPercent (Rank's benefit to /rob-npc is entirely on the odds side
    // above; Bounty's Rank/Yukon benefit is entirely on the reward-size side — keeping each
    // lever on one axis only avoids the two actions' benefits compounding into one another).
    // PAYOUT_MULTIPLIER stays shared across every tier — only the cap (tier.payoutCap)
    // varies — see RobNpc's own comment in constants.js for why that's still enough
    // differentiation between tiers at real server wealth.
    const effectiveMultiplier = applyCatchUp(cappedDevelopedMultiplier, catchUpBonus);
    // rewardRoll was already rolled above (it's what this attempt's own odds were weighed
    // against) — reused here rather than a fresh roll, so the payout actually matches the
    // risk the player just took.
    //
    // deferTax: true (2026-10-03 chain write-count rewrite) — calculateGainAmount's own
    // house-tax skim defaults to writing dynamoHandler.addUserDatabase immediately
    // (deferTax=false), which would reopen a per-link write this whole file's own module
    // comment claims doesn't exist here. This was the one spot that comment was wrong —
    // resolveNpcRob WAS writing to the DB indirectly, through this shared /work-formula
    // helper, the exact thing this rewrite set out to verify rather than assume. Deferred
    // here the same way every workFactory.js handler itself defers it post-/work's-own
    // rewrite — robNpc.js's own chain loop now accumulates result.houseTax across every
    // link and fires ONE addUserDatabase call for the whole chain instead.
    const { gainAmount, houseTax } = await calculateGainAmount(workGainAmount * RobNpc.PAYOUT_MULTIPLIER, tier.payoutCap, rewardRoll, effectiveMultiplier, userDetails, true);
    result.amount = gainAmount;
    result.houseTax = houseTax;

    // The Royal Treasury's (and, since 2026-10-30, The King's Hoard's) one distinguishing extra — see RobNpc.TIERS' own comment in
    // constants.js. 0 for every other tier, so this is a no-op everywhere else.
    if (tier.statGrantChanceOnWin > 0 && Math.random() < tier.statGrantChanceOnWin) {
        result.statReward = pickStatGrant('I', userDetails);
    }

    return result;
}

// Yukon's duplicate-pull outcome — mirrors workFactory.js's handleCompanionEncounter
// exactly, since applyCompanionAward itself only builds the post-roll companions object
// and every caller decides what else happens on top (see
// companionFactory.applyCompanionAward's own comment). Since 2026-08-25's instance
// rework, a duplicate Yukon is a genuinely separate copy starting fresh at level 1 — no
// spare count to report, no bonus workCount to any existing copy.
function resolveYukonAward(userDetails) {
    const yukon = companionFactory.getCompanionById('yukon');
    const { isNew, companions } = companionFactory.applyCompanionAward(userDetails, yukon);

    return { isNew, companion: yukon, companions };
}

// Rival-only: picks 2 DISTINCT tracks (not Bounty's own single-pick shape) from
// BountyStatReward.TIER_II_GRANT's pool of 3 — the pool always has exactly 3 entries, so
// "pick 2" is just "exclude 1 at random," unbiased and simpler than a shuffle. Reuses the
// same per-item amount resolution pickStatGrant's Tier I/II branch already does.
function pickTwoDistinctStatGrants(userDetails) {
    const pool = BountyStatReward.TIER_II_GRANT;
    const excludeIndex = Math.floor(Math.random() * pool.length);
    const chosen = pool.filter((_, i) => i !== excludeIndex);
    return chosen.map(picked => resolveGrantAmount(picked, userDetails));
}

// Rival Bounty Hunters' guaranteed permanent stat bump — guaranteed on every win, not a rare
// roll (no rollChance gate, unlike Bounty's own rollBountyStatReward). Scope is keyed by the
// RANDOMLY ROLLED scenario (see resolveRivalConfrontation, constants.js's Rival block):
// easy grants 1 track (pickStatGrant('I', ...)), medium grants 2 DISTINCT tracks
// (pickTwoDistinctStatGrants — genuinely new selection shape), hard grants all 3 at once
// (pickStatGrant('III', ...), Metal-Potato-scale). Always returns an array.
function resolveGuaranteedStatBump(userDetails, scenario) {
    if (scenario === 'hard') {
        return pickStatGrant('III', userDetails);
    }
    if (scenario === 'medium') {
        return pickTwoDistinctStatGrants(userDetails);
    }
    return pickStatGrant('I', userDetails);
}

// Notoriety-gain taper (2026-09-12, direct instruction: "if a merc is above 20 notoriety,
// their notoriety gain from bounties and rob-npc is decreased by half, rounding down,
// minimum of 1"; threshold raised 20 -> 50 on 2026-09-13, direct instruction) — shared by
// takeBounty.js and robNpc.js's own win-side Notoriety accrual (see
// Rival.NOTORIETY_PER_BOUNTY_TIER / RobNpc.TIERS' own notorietyPerWin), so the two call
// sites can't drift out of sync on the threshold or the rounding rule. Keyed off
// Rival.NOTORIETY_GAIN_HALVING_THRESHOLD — a SEPARATE constant from
// Rival.CONFRONTATION_THRESHOLD (20 when written, 15 since 2026-10-30; the actual /confront-rival unlock gate) since
// the 2026-09-13 change — a player between the gate and 50 Notoriety is confront-eligible but
// still earns at full rate; the taper only bites once they've kept farming well past being
// able to cash in. currentNotoriety is the value BEFORE this win's own gain is added
// (mercenaryNotoriety resets on confrontation, so this only tapers while a player is
// deliberately over-threshold, not once they've cashed it in).
function getNotorietyGain(currentNotoriety, baseGain) {
    if (currentNotoriety > Rival.NOTORIETY_GAIN_HALVING_THRESHOLD) {
        return Math.max(1, Math.floor(baseGain / 2));
    }
    return baseGain;
}

// One entry drawn uniformly at random on every /confront-rival call, independent of which
// scenario got rolled — the scenario changes the fight's numbers, never which rival shows up
// (RivalMercenaries.roster).
function pickRandomRival() {
    return RivalMercenaries.roster[Math.floor(Math.random() * RivalMercenaries.roster.length)];
}

// Which of the three scenarios (easy/medium/hard) this confrontation rolls — weighted by
// Rival.SCENARIO_CHANCE, which sums to 1.0 by construction. Extracted as its own function so
// the weighted-roll logic is directly testable without needing a full resolve call.
function rollRivalScenario() {
    const roll = Math.random();
    if (roll < Rival.SCENARIO_CHANCE.hard) {
        return 'hard';
    }
    if (roll < Rival.SCENARIO_CHANCE.hard + Rival.SCENARIO_CHANCE.medium) {
        return 'medium';
    }
    return 'easy';
}

// /confront-rival's single resolve function — computation only, no DB writes, same division
// of labor resolveBountyAttempt/resolveNpcRob already use; the caller (confront-rival.js)
// owns persisting the result. Redesigned 2026-08-23, direct instruction: the player no
// longer picks a tier at all — which scenario (easy/medium/hard) this confrontation is gets
// rolled internally (rollRivalScenario), each with its own literal success-chance RANGE (a
// direct roll inside [min, max], not a ceiling with variance rolling down from it — see
// constants.js's Rival.SUCCESS_CHANCE_RANGE) and its own stat-reward scope
// (resolveGuaranteedStatBump). This removes the earlier "why would anyone ever pick
// Medium/Hard" problem outright, since there's no choice to game — rarer scenarios are both
// harder and better, full stop.
//
// Success chance deliberately does NOT compute effectiveRaidPower/rebirth at all — the
// range itself is the whole formula, nothing else feeds it (rank aside, see below). One
// direct consequence, flagged rather than silently decided: rebirth progress has zero
// effect anywhere in Rival Bounty Hunters (not here, and not in the reward formula below
// either, which scales off raw workMultiplierAmount, never effectiveRaidPower).
//
// Mercenary Rank DOES feed successChance as of 2026-08-29 — see MercenaryRank.THRESHOLDS'
// own rivalSuccessBonus comment for the full derivation (direct instruction, fixing a real
// player complaint that ranking up did nothing for Rival odds, only reward SIZE on a win
// already landing at the same rate). Stacks additively with Yukon's own flat bonus below.
//
// Reward/penalty formula deliberately does NOT read companionFactory.getActivePerkValue(
// userDetails, "bountyRewardPercent") — Yukon's perk is scoped to Bounty by name and the
// approved formula never includes it here; flagged as a judgment call, not silently decided
// (see roadmap.md's own summary).
async function resolveRivalConfrontation(userDetails) {
    const scenario = rollRivalScenario();
    const [minChance, maxChance] = Rival.SUCCESS_CHANCE_RANGE[scenario];
    const rankInfo = getMercenaryRankInfo(userDetails.mercenaryBountyWinCount);
    // Yukon-only — see constants.js's Companions entry for why this is kept modest (5%,
    // half of Hard's own 10-point-wide range) and deliberately uncapped, matching real
    // /rob's own robChance.
    const yukonSuccessBonus = companionFactory.getActivePerkValue(userDetails, "rivalSuccessChanceFlat");
    const rankSuccessBonus = rankInfo.rivalSuccessBonus[scenario];
    const successChance = getRandomFromInterval(minChance, maxChance) + yukonSuccessBonus + rankSuccessBonus;
    const won = Math.random() < successChance;
    const rival = pickRandomRival();

    const result = { scenario, won, successChance, rankSuccessBonus, rival, rankInfo, rewardAmount: 0, penaltyAmount: 0, statBump: null };
    const rawBase = Math.min(Rival.BASE_REWARD_PER_MULTIPLIER * userDetails.workMultiplierAmount, Rival.MAX_RIVAL_REWARD_BASE);
    const tierFactor = Rival.TIER_REWARD_FACTOR[scenario];

    if (won) {
        result.rewardAmount = Math.round(rawBase * tierFactor * getRandomFromInterval(.8, 1.2) * rankInfo.rewardMultiplier);
        result.statBump = resolveGuaranteedStatBump(userDetails, scenario);
    } else {
        // Independent variance roll from the reward-side one, no rank multiplier — full,
        // unscaled risk, same "no discount on the loss side" precedent Bounty's own
        // SOLO_BOUNTY_REWARD_SHARE sets.
        result.penaltyAmount = Math.round(rawBase * tierFactor * 0.5 * getRandomFromInterval(.8, 1.2));
    }

    return result;
}

// Shared cooldown-skip SOURCES for both /take-bounty and /rob-npc (2026-09-05 cooldown-skip
// overhaul) — identical for both since they roll against the same Mercenary Rank/Spud Keep
// terms, previously duplicated verbatim in takeBounty.js's runBountyAttempt and robNpc.js's
// runNpcRobAttempt. Centralized here so both commands AND /skip-chances (skipChances.js,
// a preview-only command with no roll of its own) read the exact same formula rather than
// risking drift between three separate copies on a future rebalance.
async function getMercenaryCooldownSkipSources(userDetails) {
    const rankInfo = getMercenaryRankInfo(userDetails.mercenaryBountyWinCount);
    const spudKeepCooldownBuff = await dynamoHandler.getActiveSpudKeepCooldownBuff();
    const spudKeepSkipChance = spudKeepFactory.isSpudKeepBuffLiveForUser(spudKeepCooldownBuff, userDetails, SpudKeep.COOLDOWN_BUFF_TYPE)
        ? spudKeepCooldownBuff.value
        : 0;
    // Mercenary Buff's bountyTimer category — a 3rd skip-chance source alongside
    // mercenaryRank/spudKeep, feeding the same combined roll takeBounty.js already makes.
    // userDetails.isMercenary is implied true here — this function is only ever called from
    // takeBounty.js's own already-gated path.
    const mercenaryBuffSkipChance = (userDetails.mercenaryBuff === 'bountyTimer')
        ? mercenaryBuffFactory.getMercenaryBuffValue('bountyTimer', rankInfo.rank)
        : 0;
    return [
        { key: 'mercenaryRank', chance: rankInfo.cooldownReductionPercent, label: `Rank ${rankInfo.rank}` },
        { key: 'spudKeep', chance: spudKeepSkipChance, label: 'Spud Keep' },
        { key: 'mercenaryBuff', chance: mercenaryBuffSkipChance, label: 'Mercenary Buff' }
    ];
}

module.exports = {
    pickBountyScenario,
    computeEffectiveBountyPower,
    getBandLetter,
    BOUNTY_MODE_BAND,
    getBountyModeTiers,
    getMercenaryRankInfo,
    getMercenaryCooldownSkipSources,
    rollBountyStatReward,
    pickStatGrantPool,
    resolveGrantAmount,
    resolveBountyAttempt,
    resolveStatBounty,
    resolveNpcRob,
    resolveYukonAward,
    resolveGuaranteedStatBump,
    pickTwoDistinctStatGrants,
    getNotorietyGain,
    pickRandomRival,
    rollRivalScenario,
    resolveRivalConfrontation
}
