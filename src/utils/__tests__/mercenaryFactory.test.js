jest.mock('../dynamoHandler');

const mercenaryFactory = require('../mercenaryFactory');
const raidFactory = require('../raidFactory');
const { applyCatchUp } = require('../workFactory');
const { MercenaryRank, Bounty, BountyScenarios, BountyStatReward, RobNpc, MercenaryCompanionDrop, Raid, Work, CompanionLeveling, Rival, RivalMercenaries } = require('../constants');

function baseUser(overrides = {}) {
    return {
        userId: 'u1',
        potatoes: 1000,
        totalEarnings: 1000,
        totalLosses: 0,
        starches: 0,
        workMultiplierAmount: 90, // Tier I difficulty is 10 — comfortably clears the .9 success cap
        rebirthCount: 0,
        guildId: 0,
        passiveAmount: 100000,
        bankCapacity: 1000000,
        mercenaryBountyWinCount: 0,
        companions: { owned: [], active: null, ownedCount: 0, mythicOwnedCount: 0 },
        ...overrides,
    };
}

describe('getMercenaryRankInfo', () => {
    test('starts at rank 1 with zero or missing wins', () => {
        expect(mercenaryFactory.getMercenaryRankInfo(0)).toMatchObject({ rank: 1, rewardMultiplier: 1.00 });
        expect(mercenaryFactory.getMercenaryRankInfo(undefined)).toMatchObject({ rank: 1 });
        expect(mercenaryFactory.getMercenaryRankInfo(null)).toMatchObject({ rank: 1 });
    });

    // unlocksTier retired 2026-08-28 (12-Tier Bounty Ladder rework) — Rank no longer
    // gates tier access, only the reward multiplier (and, since 2026-08-29, the Rival
    // success bonus below).
    test('every threshold resolves to its own rank/multiplier exactly at the boundary', () => {
        MercenaryRank.THRESHOLDS.forEach(tier => {
            const result = mercenaryFactory.getMercenaryRankInfo(tier.winsRequired);
            expect(result.rank).toBe(tier.rank);
            expect(result.rewardMultiplier).toBe(tier.rewardMultiplier);
        });
    });

    // rivalSuccessBonus added 2026-08-29 — direct instruction fixing the "ranking up does
    // nothing for Rival odds" complaint. Reworked into an accelerating curve 2026-09-07
    // (direct instruction — "i want 4-5-6 to feel better to hit... numbers slightly
    // higher") — verifies the current per-scenario caps: +30%/+22%/+15% (easy/medium/hard)
    // at max rank (pinned at their Rank 6 values for Ranks 7-10), 0 at Rank 1, accelerating (not linear) in between.
    test('rivalSuccessBonus is 0 across all three scenarios at Rank 1', () => {
        const result = mercenaryFactory.getMercenaryRankInfo(0);
        expect(result.rivalSuccessBonus).toEqual({ easy: 0, medium: 0, hard: 0 });
    });

    test('rivalSuccessBonus hits the exact requested caps at max rank', () => {
        const maxTier = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1];
        const result = mercenaryFactory.getMercenaryRankInfo(maxTier.winsRequired);
        expect(result.rivalSuccessBonus).toEqual({ easy: 0.30, medium: 0.22, hard: 0.15 });
    });

    test('rivalSuccessBonus increases monotonically with rank for every scenario, and easy >= medium >= hard at every rank', () => {
        let previous = { easy: -1, medium: -1, hard: -1 };
        MercenaryRank.THRESHOLDS.forEach(tier => {
            const { rivalSuccessBonus } = mercenaryFactory.getMercenaryRankInfo(tier.winsRequired);
            expect(rivalSuccessBonus.easy).toBeGreaterThanOrEqual(previous.easy);
            expect(rivalSuccessBonus.medium).toBeGreaterThanOrEqual(previous.medium);
            expect(rivalSuccessBonus.hard).toBeGreaterThanOrEqual(previous.hard);
            expect(rivalSuccessBonus.easy).toBeGreaterThanOrEqual(rivalSuccessBonus.medium);
            expect(rivalSuccessBonus.medium).toBeGreaterThanOrEqual(rivalSuccessBonus.hard);
            previous = rivalSuccessBonus;
        });
    });

    // cooldownReductionPercent added 2026-08-29 — direct instruction: "with higher merc
    // rank can we also lower the cooldown on successful bounty/heist attempts so they can
    // be done again sooner." Reworked into an accelerating curve 2026-09-07 alongside
    // rivalSuccessBonus/rewardMultiplier above — max raised 30% -> 38%, kept deliberately
    // more modest than the other two since this feeds the SHARED combineSkipChance cap
    // with Spud Keep (see constants.js's own comment on why).
    test('cooldownReductionPercent is 0 at Rank 1', () => {
        const result = mercenaryFactory.getMercenaryRankInfo(0);
        expect(result.cooldownReductionPercent).toBe(0);
    });

    test('cooldownReductionPercent hits the confirmed 38% cap at max rank', () => {
        const maxTier = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1];
        const result = mercenaryFactory.getMercenaryRankInfo(maxTier.winsRequired);
        expect(result.cooldownReductionPercent).toBe(0.38);
    });

    test('cooldownReductionPercent increases monotonically with rank', () => {
        let previous = -1;
        MercenaryRank.THRESHOLDS.forEach(tier => {
            const { cooldownReductionPercent } = mercenaryFactory.getMercenaryRankInfo(tier.winsRequired);
            expect(cooldownReductionPercent).toBeGreaterThanOrEqual(previous);
            previous = cooldownReductionPercent;
        });
    });

    test('one win short of a threshold stays at the previous rank', () => {
        const rank3 = MercenaryRank.THRESHOLDS.find(t => t.rank === 3);
        expect(mercenaryFactory.getMercenaryRankInfo(rank3.winsRequired - 1).rank).toBe(2);
    });

    test('caps at rank 10 and reports no further rank once maxed', () => {
        const maxTier = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1];
        const result = mercenaryFactory.getMercenaryRankInfo(maxTier.winsRequired + 999999);
        expect(result.rank).toBe(maxTier.rank);
        expect(result.rewardMultiplier).toBe(maxTier.rewardMultiplier);
        expect(result.winsToNextRank).toBeNull();
    });

    test('reports wins remaining to the next rank while not maxed', () => {
        const result = mercenaryFactory.getMercenaryRankInfo(5); // rank 1, next threshold at 15
        expect(result.winsToNextRank).toBe(10);
    });

    // 2026-09-07, direct instruction ("scaling a bit too instead of a flat buff each time,
    // i want 4-5-6 to feel better to hit") — the whole point of this rework was replacing
    // the old flat/decelerating curve (rewardMultiplier's own deltas used to SHRINK near
    // the end: +.15/+.20/+.15/+.15/+.10, the smallest jump being the very last one) with
    // one where later ranks are bigger jumps than earlier ones, mirroring
    // RaidLevel.THRESHOLDS' own accelerating multiplier curve. Verifies the actual SHAPE,
    // not just the endpoint values already covered above.
    test('rewardMultiplier deltas strictly increase every rank from rank 3 through rank 6 — later ranks are bigger jumps, not smaller', () => {
        const deltas = [];
        for (let i = 1; i < 6; i++) {
            deltas.push(MercenaryRank.THRESHOLDS[i].rewardMultiplier - MercenaryRank.THRESHOLDS[i - 1].rewardMultiplier);
        }
        for (let i = 2; i < deltas.length; i++) {
            expect(deltas[i]).toBeGreaterThan(deltas[i - 1]);
        }
        // The single rank 5->6 jump alone beats the combined rank 2->3->4->5 span, i.e.
        // the top of the original ladder is unambiguously the most exciting rank to hit.
        const lastDelta = deltas[deltas.length - 1];
        const earlierDeltasSum = deltas.slice(0, deltas.length - 1).reduce((a, b) => a + b, 0);
        expect(lastDelta).toBeGreaterThan(0);
        expect(lastDelta).toBeLessThan(earlierDeltasSum);
    });

    // Ranks 7-10 (2026-10-27, direct instruction: "make the ladder similar to the guild
    // multiplier ladder") — the reward multiplier at Rank N for N = 7..10 is literally
    // RaidLevel.THRESHOLDS' own Level N multiplier, so a Rank 8 mercenary and a Level 8 guild
    // sit at the same 6.7x. Rank 6 (5.00x) is deliberately NOT mirrored (guild L6 is 4x) — it
    // predates this and stays untouched, which is why 6->7 is only +0.2x.
    test('Ranks 7-10 mirror RaidLevel.THRESHOLDS levels 7-10 reward multipliers', () => {
        const { RaidLevel } = require('../constants');
        [7, 8, 9, 10].forEach(n => {
            const merc = MercenaryRank.THRESHOLDS.find(t => t.rank === n);
            const guild = RaidLevel.THRESHOLDS.find(t => t.level === n);
            expect(merc.rewardMultiplier).toBe(guild.multiplier);
        });
        expect(MercenaryRank.THRESHOLDS.map(t => t.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });

    test('ranks past 6 resolve by win count, keeping the Rank 6 rival/cooldown values', () => {
        const at = w => mercenaryFactory.getMercenaryRankInfo(w);
        expect(at(525).rank).toBe(6);
        expect(at(799).rank).toBe(6);
        expect(at(800)).toMatchObject({ rank: 7, rewardMultiplier: 5.2, winsToNextRank: 400 });
        expect(at(1200)).toMatchObject({ rank: 8, rewardMultiplier: 6.7 });
        expect(at(1800)).toMatchObject({ rank: 9, rewardMultiplier: 8.3 });
        expect(at(2699).rank).toBe(9);
        expect(at(2700)).toMatchObject({ rank: 10, rewardMultiplier: 10, winsToNextRank: null });
        [7, 8, 9, 10].forEach(n => {
            const t = MercenaryRank.THRESHOLDS.find(x => x.rank === n);
            expect(t.cooldownReductionPercent).toBe(0.38);
            expect(t.rivalSuccessBonus).toEqual({ easy: 0.30, medium: 0.22, hard: 0.15 });
        });
    });

    test('Mercenary Buff values past Rank 6 clamp to the Rank 6 value', () => {
        const buffFactory = require('../mercenaryBuffFactory');
        const { MercenaryBuffScaling } = require('../constants');
        Object.keys(MercenaryBuffScaling).forEach(k => {
            expect(buffFactory.getMercenaryBuffValue(k, 10)).toBe(MercenaryBuffScaling[k][5]);
        });
    });

    test('Bounty tiers 5-12 carry the 2026-10-27 +25% reward bump (penalties and tiers 1-4 untouched)', () => {
        const old = [402000, 695000, 1205000, 2072000, 3553000, 6086000, 10536000, 24651000];
        old.forEach((r, i) => {
            const tier = Bounty.TIERS[4 + i];
            expect(Math.abs(tier.reward - r * 1.25)).toBeLessThanOrEqual(500);
            expect(tier.reward % 1000).toBe(0);
            expect(tier.starchReward).toBe(Math.max(1, Math.round(tier.reward / Bounty.STARCH_REFERENCE_PRICE * Bounty.STARCH_QUANTITY_FACTOR)));
        });
        expect(Bounty.TIERS.slice(0, 4).map(t => t.reward)).toEqual([41000, 74000, 129000, 225000]);
        expect(Bounty.TIERS[11].penalty).toBe(-49302000);
        expect(Bounty.METAL_POTATO_MEDLEY.II.reward).toBe(Math.round(Raid.ELITE_METAL_KING_REWARD * 0.45 * 1.25));
        expect(Bounty.METAL_POTATO_MEDLEY.III.reward).toBe(Math.round(Raid.LEGENDARY_METAL_KING_REWARD * 0.45 * 1.25));
    });

    test('rivalSuccessBonus.easy deltas strictly increase every rank from rank 3 onward, same accelerating shape as rewardMultiplier', () => {
        const deltas = [];
        for (let i = 1; i < 6; i++) { // Ranks 7-10 hold Rank 6's value (2026-10-27)
            deltas.push(MercenaryRank.THRESHOLDS[i].rivalSuccessBonus.easy - MercenaryRank.THRESHOLDS[i - 1].rivalSuccessBonus.easy);
        }
        for (let i = 2; i < deltas.length; i++) {
            expect(deltas[i]).toBeGreaterThan(deltas[i - 1]);
        }
    });

    test('cooldownReductionPercent deltas strictly increase every rank from rank 3 onward, same accelerating shape', () => {
        const deltas = [];
        for (let i = 1; i < 6; i++) { // Ranks 7-10 hold Rank 6's value (2026-10-27)
            deltas.push(MercenaryRank.THRESHOLDS[i].cooldownReductionPercent - MercenaryRank.THRESHOLDS[i - 1].cooldownReductionPercent);
        }
        for (let i = 2; i < deltas.length; i++) {
            expect(deltas[i]).toBeGreaterThan(deltas[i - 1]);
        }
    });

    // Combined with Spud Keep's own maxed cooldown buff, the shared cap must still hold —
    // see constants.js's own comment on why cooldownReductionPercent's max was deliberately
    // NOT pushed as high as the other two.
    test('maxed cooldownReductionPercent + a maxed Spud Keep buff still clamps to the 60% shared cap, not silently exceeding it', () => {
        const { combineSkipChance, DEFAULT_SKIP_CHANCE_CAP } = require('../cooldownFactory');
        const { SpudKeep } = require('../constants');
        const maxRank = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1];
        const combined = combineSkipChance([
            { chance: maxRank.cooldownReductionPercent },
            { chance: SpudKeep.COOLDOWN_BUFF_MAX_VALUE }
        ]);
        expect(combined).toBeLessThanOrEqual(DEFAULT_SKIP_CHANCE_CAP);
    });
});

describe('rollBountyStatReward', () => {
    test('misses (returns null) when the roll lands above ROLL_CHANCE', () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.99);
        try {
            expect(mercenaryFactory.rollBountyStatReward('I', baseUser())).toBeNull();
        } finally {
            randomSpy.mockRestore();
        }
    });

    test('Tier I/II hit picks exactly one of the three tracks uniformly', () => {
        const user = baseUser({ passiveAmount: 100000, bankCapacity: 1000000 });
        // First Math.random() call clears ROLL_CHANCE (below threshold); second picks the
        // pool index. 3 entries in TIER_I_GRANT — 0 picks workMultiplierAmount.
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0);
        try {
            const result = mercenaryFactory.rollBountyStatReward('I', user);
            expect(result).toHaveLength(1);
            expect(result[0]).toEqual({ type: 'workMultiplierAmount', amount: BountyStatReward.TIER_I_GRANT[0].amount });
        } finally {
            randomSpy.mockRestore();
        }
    });

    test('Tier I hit on the passiveAmount track applies percentage-of-current, capped, min-increment rounding — same math Sweet Potato uses', () => {
        const user = baseUser({ passiveAmount: 1000000 }); // well above the 750k breakpoint where the cap kicks in
        // pool index 1 -> passiveAmount (TIER_I_GRANT[1])
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.35);
        try {
            const result = mercenaryFactory.rollBountyStatReward('I', user);
            expect(result).toHaveLength(1);
            expect(result[0].type).toBe('passiveAmount');
            // raw = 1,000,000 * 1.15 = 1,150,000; increase over current = 150,000, capped at maxGainSweetPotato (100,000)
            expect(result[0].amount).toBe(BountyStatReward.TIER_I_GRANT[1].maxGainSweetPotato);
        } finally {
            randomSpy.mockRestore();
        }
    });

    test('Tier III hit grants all three tracks at once, matching Metal Potato\'s own shape', () => {
        const user = baseUser({ passiveAmount: 1000000, bankCapacity: 10000000 });
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0); // clears ROLL_CHANCE, no second roll needed for Tier III
        try {
            const result = mercenaryFactory.rollBountyStatReward('III', user);
            expect(result).toHaveLength(3);
            const byType = Object.fromEntries(result.map(r => [r.type, r.amount]));
            expect(byType.workMultiplierAmount).toBe(BountyStatReward.TIER_III_GRANT.workMultiplierAmount);
            expect(byType.passiveAmount).toBeGreaterThan(0);
            expect(byType.bankCapacity).toBeGreaterThan(0);
        } finally {
            randomSpy.mockRestore();
        }
    });
});

// Guild Raid Stat Reward (2026-09-20, systems/guilds.md's "Guild Raid Stat Reward:
// Technical Design", section 4) — pickStatGrant's pool-selection/per-user-resolution split.
// pickStatGrantPool needs no userDetails at all (a guild raid picks the pool ONCE, then
// resolves it per-member via raidFactory.handlePercentStatSplit); resolveGrantAmount (now
// exported) is the same per-entry resolver pickStatGrant already used internally.
describe('pickStatGrantPool / resolveGrantAmount (post-split)', () => {
    test('Tier I/II returns an unresolved single-entry pool — exactly one Math.random() call, same as before the split', () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0); // picks index 0 -> workMultiplierAmount
        try {
            const pool = mercenaryFactory.pickStatGrantPool('I');
            expect(pool).toEqual([BountyStatReward.TIER_I_GRANT[0]]);
            expect(randomSpy).toHaveBeenCalledTimes(1);
        } finally {
            randomSpy.mockRestore();
        }
    });

    test('Tier III returns all three unresolved tracks with zero Math.random() calls', () => {
        const randomSpy = jest.spyOn(Math, 'random');
        try {
            const pool = mercenaryFactory.pickStatGrantPool('III');
            expect(pool).toEqual([
                { type: 'workMultiplierAmount', amount: BountyStatReward.TIER_III_GRANT.workMultiplierAmount },
                { type: 'passiveAmount', amount: BountyStatReward.TIER_III_GRANT.passiveMultiplier, maxGainSweetPotato: BountyStatReward.TIER_III_GRANT.passiveMaxGain },
                { type: 'bankCapacity', amount: BountyStatReward.TIER_III_GRANT.bankMultiplier, maxGainSweetPotato: BountyStatReward.TIER_III_GRANT.bankMaxGain },
            ]);
            expect(randomSpy).not.toHaveBeenCalled();
        } finally {
            randomSpy.mockRestore();
        }
    });

    test('resolveGrantAmount applied to pickStatGrantPool\'s own output reproduces pickStatGrant\'s pre-split result exactly', () => {
        const user = baseUser({ passiveAmount: 1000000 });
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValueOnce(0.35); // pool index 1 -> passiveAmount, same draw the pre-split test above used
        let pool;
        try {
            pool = mercenaryFactory.pickStatGrantPool('I');
        } finally {
            randomSpy.mockRestore();
        }
        const resolved = pool.map(entry => mercenaryFactory.resolveGrantAmount(entry, user));
        expect(resolved).toHaveLength(1);
        expect(resolved[0].type).toBe('passiveAmount');
        expect(resolved[0].amount).toBe(BountyStatReward.TIER_I_GRANT[1].maxGainSweetPotato);
    });
});

describe('resolveBountyAttempt', () => {
    // 'baby' mode always resolves Bounty.TIERS[0] (Tier 1) directly, with zero extra
    // Math.random() calls for tier selection (unlike 'regular', which rolls one via
    // raidFactory.rollWeightedTier — see the dedicated describe block below) — so these
    // tests keep the exact same random-call sequence the old fixed-Tier-I tests used.
    test('a comfortably-strong mercenary rolling a potato win pays the rank-scaled reward formula exactly', async () => {
        const user = baseUser({ workMultiplierAmount: 90 }); // effectiveBountyPower 90 / Tier 1 difficulty 10 -> way past the .9 cap
        // Sequence: win-check roll, scenario-index roll (0 -> BountyScenarios.I[0], a
        // potato scenario), reward rangeRoll, stat-reward roll-chance (miss), yukon roll (miss).
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0)    // win check: 0 < successChance (capped at .9) -> win
            .mockReturnValueOnce(0)    // scenario index 0
            .mockReturnValueOnce(0)    // rangeRoll -> getRandomFromInterval(.8,1.2) = .8
            .mockReturnValueOnce(0.99) // stat-reward roll misses
            .mockReturnValueOnce(0.99); // yukon roll misses
        let result;
        try {
            result = await mercenaryFactory.resolveBountyAttempt(user, 'baby');
        } finally {
            randomSpy.mockRestore();
        }

        expect(result.won).toBe(true);
        expect(result.tier).toBe(1);
        expect(result.mode).toBe('baby');
        expect(result.successChance).toBeCloseTo(Raid.REGULAR_MAXIMUM_RAID_SUCCESS_RATE);
        expect(result.currency).toBe('potato');
        expect(result.scenario).toBe(BountyScenarios.I[0]);
        // reward = round(TIERS[0].reward * rangeRoll(.8) * rank1Multiplier(1) * (1 + 0 yukon))
        // — the old SOLO_BOUNTY_REWARD_SHARE (0.15) discount is now folded directly into
        // Bounty.TIERS' own stored reward value, not a separate multiplication.
        const expected = Math.round(Bounty.TIERS[0].reward * 0.8 * 1 * 1);
        expect(result.rewardAmount).toBe(expected);
        expect(result.statReward).toBeNull();
        expect(result.yukonHit).toBe(false);
    });

    test('a maxed-rank (1.75x) mercenary\'s potato reward is scaled by the rank multiplier on top of the same base formula', async () => {
        const maxRank = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1];
        const user = baseUser({ workMultiplierAmount: 90, mercenaryBountyWinCount: maxRank.winsRequired });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0.99)
            .mockReturnValueOnce(0.99);
        let result;
        try {
            result = await mercenaryFactory.resolveBountyAttempt(user, 'baby');
        } finally {
            randomSpy.mockRestore();
        }

        const expected = Math.round(Bounty.TIERS[0].reward * 0.8 * maxRank.rewardMultiplier * 1);
        expect(result.rewardAmount).toBe(expected);
        // A maxed-rank mercenary's per-attempt reward is boosted ABOVE the flat base
        // reward by the rank multiplier (>1.0x) — unlike the old share-discounted design,
        // there's no separate "undiscounted base" ceiling to stay under anymore; the
        // reward IS the base value now, and rank only ever scales it up from there.
        expect(result.rewardAmount).toBeGreaterThan(Bounty.TIERS[0].reward);
    });

    test('a starch-flavored win formula uses the tier\'s own fixed starchReward (2026-09-21 rebalance)', async () => {
        const user = baseUser({ workMultiplierAmount: 90 });
        // Scenario roll needs to land on a starch entry — BountyScenarios.I[1] (Marsh Bandit Malone) is the band's first starch
        // scenario. Starch occupies the top STARCH_CHANCE (10%) of the roll since 2026-12-17, so [0.9, 0.9333) picks starch[0].
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0)    // win check
            .mockReturnValueOnce(0.91) // scenario roll -> first starch scenario (I[1])
            .mockReturnValueOnce(0.5)  // range roll
            .mockReturnValueOnce(0.99) // stat-reward miss
            .mockReturnValueOnce(0.99); // yukon miss
        let result;
        try {
            result = await mercenaryFactory.resolveBountyAttempt(user, 'baby');
        } finally {
            randomSpy.mockRestore();
        }

        expect(result.currency).toBe('starch');
        expect(result.scenario).toBe(BountyScenarios.I[1]);
        const rangeRoll = 0.5 * (1.2 - .8) + .8; // getRandomFromInterval(.8, 1.2) at roll=0.5
        const expected = Math.round(Bounty.TIERS[0].starchReward * rangeRoll * 1 * 1);
        expect(result.rewardAmount).toBe(expected);
    });

    // 2026-09-21 rebalance (player-reported: "the starch side of t6 looks way higher than
    // the potato side") — the starch-flavored reward used to reuse Taro Trader's own
    // player-power-scaled shape (round(getRandomFromInterval(userMulti+guildMulti,
    // 1.5*(userMulti+guildMulti))) * a per-band multiplier), which grew with the winner's
    // own workMultiplierAmount and companion perks while the potato side (same tier) stayed
    // fixed — see Bounty.STARCH_REFERENCE_PRICE's own comment in constants.js. Supersedes
    // this same describe block's old "folds in the equipped companion's workMultiplierPercent
    // perk" test, which locked in exactly the behavior this rebalance removed.
    test('the starch-flavored win formula no longer scales with the winner\'s own power or companion perks', async () => {
        const lowPowerUser = baseUser({ workMultiplierAmount: 5 });
        const highPowerUser = baseUser({
            workMultiplierAmount: 500,
            companions: { owned: [{ instanceId: 'sprout-a', id: 'sprout', workCount: 0 }], active: 'sprout-a', ownedCount: 1, mythicOwnedCount: 0 }
        });
        const mockRandomSequence = () => jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0)    // win check
            .mockReturnValueOnce(0.91) // scenario roll -> starch entry
            .mockReturnValueOnce(0.5)  // range roll
            .mockReturnValueOnce(0.99) // stat-reward miss
            .mockReturnValueOnce(0.99); // yukon miss

        let randomSpy = mockRandomSequence();
        let lowResult;
        try {
            lowResult = await mercenaryFactory.resolveBountyAttempt(lowPowerUser, 'baby');
        } finally {
            randomSpy.mockRestore();
        }
        randomSpy = mockRandomSequence();
        let highResult;
        try {
            highResult = await mercenaryFactory.resolveBountyAttempt(highPowerUser, 'baby');
        } finally {
            randomSpy.mockRestore();
        }

        expect(lowResult.currency).toBe('starch');
        expect(highResult.currency).toBe('starch');
        expect(highResult.rewardAmount).toBe(lowResult.rewardAmount);
    });

    // 2026-08-24: Bounty's success chance for a solo mercenary runs through
    // getEffectiveRaidPower([userDetails]) — same shared formula guild raids use — which
    // now also folds in the equipped companion's workMultiplierPercent perk (see
    // raidFactory.test.js). This confirms that flows through end to end via resolveBountyAttempt.
    test('an equipped companion\'s workMultiplierPercent perk raises Bounty success chance too', async () => {
        const withoutCompanion = baseUser({ workMultiplierAmount: 5 }); // Tier 1 difficulty 10 -> 0.5 raw, well under the .9 cap
        const withCompanion = baseUser({
            workMultiplierAmount: 5,
            companions: { owned: [{ instanceId: 'sprout-a', id: 'sprout', workCount: 0 }], active: 'sprout-a', ownedCount: 1, mythicOwnedCount: 0 }
        });
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.999999); // force a loss branch in both cases so we only need 3 rolls
        let resultWithout, resultWith;
        try {
            resultWithout = await mercenaryFactory.resolveBountyAttempt(withoutCompanion, 'baby');
            resultWith = await mercenaryFactory.resolveBountyAttempt(withCompanion, 'baby');
        } finally {
            randomSpy.mockRestore();
        }
        expect(resultWith.successChance).toBeGreaterThan(resultWithout.successChance);
        expect(resultWith.successChance).toBeCloseTo((5 * 1.05) / Bounty.TIERS[0].difficulty);
    });

    test('a loss pays the flat penalty exactly (the old SOLO_BOUNTY_REWARD_SHARE discount is now folded into Bounty.TIERS\' own stored penalty)', async () => {
        const user = baseUser({ workMultiplierAmount: 0.1 }); // effectiveBountyPower far below Tier 1 difficulty -> near-zero success chance
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.999999) // win check fails (successChance is tiny)
            .mockReturnValueOnce(0)        // scenario index (still drawn for flavor even on a loss)
            .mockReturnValueOnce(0);       // penalty rangeRoll -> .8
        let result;
        try {
            result = await mercenaryFactory.resolveBountyAttempt(user, 'baby');
        } finally {
            randomSpy.mockRestore();
        }

        expect(result.won).toBe(false);
        expect(result.currency).toBe('potato');
        expect(result.rewardAmount).toBe(0);
        expect(result.penaltyAmount).toBe(Math.round(Math.abs(Bounty.TIERS[0].penalty) * 0.8));
    });

    test('success chance is capped at Raid.REGULAR_MAXIMUM_RAID_SUCCESS_RATE even for an extremely overpowered mercenary', async () => {
        const user = baseUser({ workMultiplierAmount: 100000 });
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5);
        let result;
        try {
            result = await mercenaryFactory.resolveBountyAttempt(user, 'baby');
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.successChance).toBe(Raid.REGULAR_MAXIMUM_RAID_SUCCESS_RATE);
    });

    test('yukonHit is only ever rolled on a win, and only clears MercenaryCompanionDrop.YUKON_CHANCE for that tier\'s band', async () => {
        const user = baseUser({ workMultiplierAmount: 90 });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0)    // win check
            .mockReturnValueOnce(0)    // scenario index
            .mockReturnValueOnce(0)    // reward rangeRoll
            .mockReturnValueOnce(0.99) // stat-reward miss
            .mockReturnValueOnce(0);   // yukon roll: 0 < YUKON_CHANCE.I -> hit
        let result;
        try {
            result = await mercenaryFactory.resolveBountyAttempt(user, 'baby');
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.won).toBe(true);
        expect(result.yukonHit).toBe(true);
    });

    test('a loss never rolls for Yukon at all', async () => {
        const user = baseUser({ workMultiplierAmount: 0.1 });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.999999) // win check fails
            .mockReturnValueOnce(0)        // scenario index
            .mockReturnValueOnce(0);       // penalty rangeRoll
        let result;
        try {
            result = await mercenaryFactory.resolveBountyAttempt(user, 'baby');
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.won).toBe(false);
        expect(result.yukonHit).toBe(false);
    });

    // 'regular' mode rolls one of Bounty.TIERS' 12 tiers via raidFactory.rollWeightedTier
    // (dynamic weighting by the mercenary's own power) BEFORE the win-check roll — one
    // extra Math.random() call at the front of the sequence vs. 'baby' mode above.
    describe('regular mode tier rolling', () => {
        test('rolls a tier via dynamic weighting and resolves against that tier\'s own difficulty/reward/penalty', async () => {
            const user = baseUser({ workMultiplierAmount: 90 }); // power=90*1.05(sprout not equipped, so just base)... plain 90
            const randomSpy = jest.spyOn(Math, 'random')
                .mockReturnValueOnce(0)    // tier roll: 0 -> lands on the first (lowest-difficulty) eligible tier in cumulative order
                .mockReturnValueOnce(0.99) // Metal Potato Medley trigger miss (0.99 >= 1% chance)
                .mockReturnValueOnce(0)    // win check
                .mockReturnValueOnce(0)    // scenario index
                .mockReturnValueOnce(0)    // reward rangeRoll
                .mockReturnValueOnce(0.99) // stat-reward miss
                .mockReturnValueOnce(0.99); // yukon miss
            let result;
            try {
                result = await mercenaryFactory.resolveBountyAttempt(user, 'regular');
            } finally {
                randomSpy.mockRestore();
            }
            expect(result.mode).toBe('regular');
            expect(Bounty.TIERS.map(t => t.tier)).toContain(result.tier);
            const tierEntry = Bounty.TIERS.find(t => t.tier === result.tier);
            expect(result.successChance).toBeCloseTo(Math.min(90 / tierEntry.difficulty, Raid.REGULAR_MAXIMUM_RAID_SUCCESS_RATE));
        });

        test('a near-zero-power mercenary on regular mode still resolves against a real tier (heavily weighted toward Tier 1), never throws', async () => {
            const user = baseUser({ workMultiplierAmount: 0.001 });
            const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5);
            let result;
            try {
                result = await mercenaryFactory.resolveBountyAttempt(user, 'regular');
            } finally {
                randomSpy.mockRestore();
            }
            expect(Bounty.TIERS.map(t => t.tier)).toContain(result.tier);
            expect(Number.isFinite(result.successChance)).toBe(true);
        });

        test('a maxed-power mercenary on legendary mode is weighted toward Tier 12 (the ladder\'s own top), not locked out of it by rank', async () => {
            const user = baseUser({ workMultiplierAmount: 2000, mercenaryBountyWinCount: 0 }); // Rank 1, zero wins -- confirms rank no longer gates tier access
            const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5);
            let result;
            try {
                result = await mercenaryFactory.resolveBountyAttempt(user, 'legendary');
            } finally {
                randomSpy.mockRestore();
            }
            expect(result.tier).toBeGreaterThan(10); // at this power, the top of Legendary's own 9-12 band
        });

        // Bounty modes (2026-10-12, direct instruction: "split up 1-4 = regular 5-8 = elite 9-12 =
        // legendary", mirroring Guild Raid's Regular/Elite/Legendary): each mode only ever rolls
        // within its own 4-tier band, whatever the mercenary's power.
        test.each([
            ['regular', 1, 4],
            ['elite', 5, 8],
            ['legendary', 9, 12],
        ])('%s mode only ever rolls tiers %i-%i, at any roll value and any power', async (mode, lo, hi) => {
            for (const power of [0.001, 25, 400, 2000, 100000]) {
                for (const roll of [0, 0.25, 0.5, 0.75, 0.999999]) {
                    const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(roll);
                    let result;
                    try {
                        result = await mercenaryFactory.resolveBountyAttempt(baseUser({ workMultiplierAmount: power }), mode);
                    } finally {
                        randomSpy.mockRestore();
                    }
                    expect(result.tier).toBeGreaterThanOrEqual(lo);
                    expect(result.tier).toBeLessThanOrEqual(hi);
                    expect(result.mode).toBe(mode);
                }
            }
        });

        test('getBountyModeTiers returns exactly the 4 tiers of each mode\'s band, and null for baby/stat/unknown', () => {
            expect(mercenaryFactory.getBountyModeTiers('regular').map(t => t.tier)).toEqual([1, 2, 3, 4]);
            expect(mercenaryFactory.getBountyModeTiers('elite').map(t => t.tier)).toEqual([5, 6, 7, 8]);
            expect(mercenaryFactory.getBountyModeTiers('legendary').map(t => t.tier)).toEqual([9, 10, 11, 12]);
            expect(mercenaryFactory.getBountyModeTiers('baby')).toBeNull();
            expect(mercenaryFactory.getBountyModeTiers('stat')).toBeNull();
            expect(mercenaryFactory.getBountyModeTiers('nonsense')).toBeNull();
        });

        test('an unknown mode throws instead of silently rolling some default pool', async () => {
            await expect(mercenaryFactory.resolveBountyAttempt(baseUser(), 'nonsense')).rejects.toThrow(/unknown bounty mode/);
        });

        test('a higher-power mercenary on Elite mode lands in the upper tiers of 5-8 more often than a lower-power one (dynamic weighting within the band)', async () => {
            const sample = async (power) => {
                let sum = 0;
                const n = 400;
                for (let i = 0; i < n; i++) {
                    const randomSpy = jest.spyOn(Math, 'random').mockReturnValueOnce((i + 0.5) / n).mockReturnValue(0.99);
                    try {
                        sum += (await mercenaryFactory.resolveBountyAttempt(baseUser({ workMultiplierAmount: power }), 'elite')).tier;
                    } finally {
                        randomSpy.mockRestore();
                    }
                }
                return sum / n;
            };
            expect(await sample(1500)).toBeGreaterThan(await sample(50));
        });
    });

    // Metal Potato Medley (2026-10-03) — Bounty's own analog of Guild Raid's flat 1% Metal
    // King roll, 'regular' mode only. Band-driven numbers are literal copies of Raid's own
    // Regular/Elite/Legendary Metal King constants, keyed by whichever band (I/II/III) the
    // already-rolled tier landed in — see Bounty.METAL_POTATO_MEDLEY's own comment.
    describe('Metal Potato Medley', () => {
        test('never triggers in baby mode, even when every roll would otherwise hit it', async () => {
            const user = baseUser({ workMultiplierAmount: 90 });
            // No tier roll at all in baby mode (always Bounty.TIERS[0]) — win check, scenario
            // index, reward rangeRoll, stat-reward miss, yukon miss, same 5-call sequence baby
            // mode always used before this feature existed.
            const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
            let result;
            try {
                result = await mercenaryFactory.resolveBountyAttempt(user, 'baby');
            } finally {
                randomSpy.mockRestore();
            }
            expect(result.isMetalPotatoMedley).toBe(false);
            expect(result.tier).toBe(Bounty.TIERS[0].tier);
        });

        test('Band I numbers (tier roll lands 1-4): difficulty 900 (45% of guild-derived 2000, solo rescale), +4,500,000 potatoes, permanent flat stat grants, no stat-reward/Yukon roll', async () => {
            const user = baseUser({ workMultiplierAmount: 90 }); // power=90, Bounty.TIERS[0].tier=1 -> Band I
            const randomSpy = jest.spyOn(Math, 'random')
                .mockReturnValueOnce(0)     // tier roll -> Tier 1 (Band I)
                .mockReturnValueOnce(0.005) // Metal Potato Medley trigger HIT (< 1%)
                .mockReturnValueOnce(0)     // win check: successChance = min(90/900, .95) = .1, 0 < .1 -> win
                .mockReturnValueOnce(0.5);  // reward rangeRoll -> 1.0 (midpoint of .8-1.2)
            let result;
            try {
                result = await mercenaryFactory.resolveBountyAttempt(user, 'regular');
            } finally {
                randomSpy.mockRestore();
            }
            expect(result.isMetalPotatoMedley).toBe(true);
            expect(result.won).toBe(true);
            expect(result.scenario).toBeNull();
            expect(result.currency).toBe('potato');
            expect(result.successChance).toBeCloseTo(Math.min(90 / 900, Raid.REGULAR_MAXIMUM_RAID_SUCCESS_RATE));
            expect(result.rewardAmount).toBe(Math.round(4500000 * 1.0 * 1.00)); // rank 1 -> 1.00x
            expect(result.statReward).toEqual([
                { type: 'workMultiplierAmount', amount: 2.0 },
                { type: 'passiveAmount', amount: 1000000 },
                { type: 'bankCapacity', amount: 10000000 }
            ]);
        });

        test('Band II numbers (tier roll lands 5-8): difficulty 883 (45% of guild-derived 1962, 2026-10-09 re-raise rework), +3,935,115 potatoes, matching permanent grants', async () => {
            const user = baseUser({ workMultiplierAmount: 200 });
            const randomSpy = jest.spyOn(Math, 'random')
                .mockReturnValueOnce(0.5)   // tier roll within Elite's own tiers 5-8 (Band II)
                .mockReturnValueOnce(0.005) // Metal Potato Medley trigger HIT
                .mockReturnValueOnce(0)     // win check: successChance = min(200/883, .95) ≈ .2265, 0 < that -> win
                .mockReturnValueOnce(0.5);  // reward rangeRoll -> 1.0
            let result;
            try {
                result = await mercenaryFactory.resolveBountyAttempt(user, 'elite');
            } finally {
                randomSpy.mockRestore();
            }
            expect(mercenaryFactory.getBandLetter(result.tier)).toBe('II');
            expect(result.isMetalPotatoMedley).toBe(true);
            expect(result.won).toBe(true);
            expect(result.successChance).toBeCloseTo(Math.min(200 / 883, Raid.REGULAR_MAXIMUM_RAID_SUCCESS_RATE));
            expect(result.rewardAmount).toBe(Math.round(37191236 * 1.0 * 1.00));
            expect(result.statReward).toEqual([
                { type: 'workMultiplierAmount', amount: 6.0 },
                { type: 'passiveAmount', amount: 3000000 },
                { type: 'bankCapacity', amount: 30000000 }
            ]);
        });

        test('Band III numbers (tier roll lands 9-12): difficulty 3245 (45% of guild-derived 7210, 2026-10-09 re-raise rework), +214,921,117 potatoes, matching permanent grants, reward scaled by Mercenary Rank', async () => {
            const maxRankTier = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1];
            const user = baseUser({ workMultiplierAmount: 2000, mercenaryBountyWinCount: maxRankTier.winsRequired }); // max rank -> rewardMultiplier 5.00x
            const randomSpy = jest.spyOn(Math, 'random')
                .mockReturnValueOnce(0.5)   // tier roll within Legendary's own tiers 9-12 (Band III)
                .mockReturnValueOnce(0.005) // Metal Potato Medley trigger HIT
                .mockReturnValueOnce(0)     // win check: successChance = min(2000/3245, .95) ≈ .6163, 0 < that -> win
                .mockReturnValueOnce(0.5);  // reward rangeRoll -> 1.0
            let result;
            try {
                result = await mercenaryFactory.resolveBountyAttempt(user, 'legendary');
            } finally {
                randomSpy.mockRestore();
            }
            expect(mercenaryFactory.getBandLetter(result.tier)).toBe('III');
            expect(result.isMetalPotatoMedley).toBe(true);
            expect(result.won).toBe(true);
            expect(result.successChance).toBeCloseTo(Math.min(2000 / 3245, Raid.REGULAR_MAXIMUM_RAID_SUCCESS_RATE));
            expect(result.rewardAmount).toBe(Math.round(214921117 * 1.0 * maxRankTier.rewardMultiplier));
            expect(result.statReward).toEqual([
                { type: 'workMultiplierAmount', amount: 12.0 },
                { type: 'passiveAmount', amount: 6000000 },
                { type: 'bankCapacity', amount: 60000000 }
            ]);
        });

        test('a Medley loss always costs 0 potatoes, overriding the normal tier penalty entirely, and grants no stats', async () => {
            const user = baseUser({ workMultiplierAmount: 90 });
            const randomSpy = jest.spyOn(Math, 'random')
                .mockReturnValueOnce(0)     // tier roll -> Tier 1 (Band I)
                .mockReturnValueOnce(0.005) // Metal Potato Medley trigger HIT
                .mockReturnValueOnce(0.999999); // win check fails: successChance ≈ .045, well below this roll -> loss
            let result;
            try {
                result = await mercenaryFactory.resolveBountyAttempt(user, 'regular');
            } finally {
                randomSpy.mockRestore();
            }
            expect(result.isMetalPotatoMedley).toBe(true);
            expect(result.won).toBe(false);
            expect(result.penaltyAmount).toBe(0);
            expect(result.rewardAmount).toBe(0);
            expect(result.statReward).toBeNull();
        });

        test('the 1% trigger roll only fires in regular mode and is independent of the already-rolled tier/band', async () => {
            const user = baseUser({ workMultiplierAmount: 90 });
            // Medley trigger MISSES (0.5 >= .01) -> falls through to a completely normal
            // Tier 1 attempt, same shape/length of random-call sequence this ladder always used.
            const randomSpy = jest.spyOn(Math, 'random')
                .mockReturnValueOnce(0)    // tier roll -> Tier 1
                .mockReturnValueOnce(0.5)  // Metal Potato Medley trigger MISS
                .mockReturnValueOnce(0)    // win check
                .mockReturnValueOnce(0)    // scenario index
                .mockReturnValueOnce(0)    // reward rangeRoll
                .mockReturnValueOnce(0.99) // stat-reward miss
                .mockReturnValueOnce(0.99); // yukon miss
            let result;
            try {
                result = await mercenaryFactory.resolveBountyAttempt(user, 'regular');
            } finally {
                randomSpy.mockRestore();
            }
            expect(result.isMetalPotatoMedley).toBe(false);
            expect(result.scenario).not.toBeNull();
        });
    });
});

// Regression for the 2026-08-28 12-Tier Bounty Ladder rework — replaces the retired
// 3-tier guild-ahead-margin regression above it (that whole design constraint was
// explicitly dropped: "let it stand on its own, no guild comparison"). Covers the
// properties that ARE load-bearing for this ladder: even geometric spacing (the reason
// reusing Guild's own raw 12 tier values was rejected — Guild's ladder is really three
// separately-spaced 4-tier ladders that reopen a real EV dead zone once concatenated
// into one dynamically-weighted pool), and that dynamic tier weighting produces no dead
// zone across the whole ladder. Computed entirely from live constants, same convention
// this file's other regression blocks already use.
describe('Bounty.TIERS ladder shape', () => {
    test('difficulty is evenly geometric-spaced (constant ratio between every adjacent tier)', () => {
        const ratios = [];
        for (let i = 1; i < Bounty.TIERS.length; i++) {
            ratios.push(Bounty.TIERS[i].difficulty / Bounty.TIERS[i - 1].difficulty);
        }
        const [first, ...rest] = ratios;
        rest.forEach(r => expect(r).toBeCloseTo(first, 1));
    });

    test('reward and |penalty| both increase monotonically with tier', () => {
        for (let i = 1; i < Bounty.TIERS.length; i++) {
            expect(Bounty.TIERS[i].reward).toBeGreaterThan(Bounty.TIERS[i - 1].reward);
            expect(Math.abs(Bounty.TIERS[i].penalty)).toBeGreaterThan(Math.abs(Bounty.TIERS[i - 1].penalty));
        }
    });

    // Penalty:reward ratio history (all same-day, 2026-09-19, after the original
    // 2026-09-08 "Penalty escalation" pass introduced the climbing ratio): briefly
    // flattened to one shared amount across every tier (a misread, reverted same day) ->
    // climbing ratio restored -> set flat 1:1 (direct instruction, "look at how guild raid
    // reward and penalty is done") -> reverted again ("have merc penalties go up to 2x
    // again scaling") back to the original climbing 1.0x->2.0x shape, landing here.
    // 2026-10-27 reward bump: tiers 5-12 rewards went up ~25% with penalties deliberately left
    // alone, so the ratio now dips at B5 (1.09x, down from 1.29x at B4) and climbs again from
    // there to 1.60x at B12. B1-B4 keep the original 1:1 -> ~1.29x climb.
    test('B1 keeps the original 1:1 penalty:reward ratio; B12 now reaches 1.6x after the reward bump', () => {
        expect(Bounty.TIERS[0].penalty).toBe(-Bounty.TIERS[0].reward);
        expect(Math.abs(Bounty.TIERS[11].penalty) / Bounty.TIERS[11].reward).toBeCloseTo(1.6, 2);
    });

    test('penalty:reward ratio increases monotonically within B1-B4 and again within B5-B12', () => {
        const ratios = Bounty.TIERS.map(t => Math.abs(t.penalty) / t.reward);
        for (let i = 1; i < 4; i++) expect(ratios[i]).toBeGreaterThan(ratios[i - 1]);
        for (let i = 5; i < ratios.length; i++) expect(ratios[i]).toBeGreaterThan(ratios[i - 1]);
        expect(ratios[0]).toBeCloseTo(1.0, 5);
    });

    test('B1 (Baby Bounty\'s fixed tier) keeps the pre-rework Tier I difficulty (10) — continuity for the universal newbie landmark', () => {
        expect(Bounty.TIERS[0].difficulty).toBe(10);
    });

    test('dynamic tier weighting (raidFactory.getDynamicTierWeights, reusing Guild Raid\'s own sharpness) produces no EV dead zone across a full power sweep', () => {
        const CAP = Raid.REGULAR_MAXIMUM_RAID_SUCCESS_RATE;
        function weightedEV(power, rankMult) {
            const weighted = raidFactory.getDynamicTierWeights(Bounty.TIERS, 1, power);
            return weighted.reduce((total, t) => {
                const successChance = Math.min(power / t.difficulty, CAP);
                const realizedReward = t.reward * rankMult;
                const realizedPenalty = Math.abs(t.penalty);
                return total + t.weight * (successChance * realizedReward - (1 - successChance) * realizedPenalty);
            }, 0);
        }
        let worst = Infinity;
        for (let power = 5; power <= 2500; power += 5) {
            worst = Math.min(worst, weightedEV(power, 1.00), weightedEV(power, 1.75));
        }
        // The only acceptable negative is the same trivial near-zero-power edge case
        // Guild Raid's own ladder has (an almost-no-power roster rolling mostly Tier 1
        // and still losing slightly on average) — never a real mid-ladder dead zone.
        expect(worst).toBeGreaterThan(-200000);
    });

    // Regression for the 2026-08-28 second-pass reward recalibration — a live report that
    // a modest 5-person guild (team power ~38.4) was clearing 700k-1.1M per raid at a
    // realistic Guild Level 2 (1.3x) multiplier, while a comparably-powered solo Bounty
    // attempt only paid ~92k-138k under the first-pass ladder. Target then: ~20% of a
    // REALISTIC guild's own TOTAL raid reward (not divided by roster size) at that same
    // difficulty. Third pass (2026-08-29, direct instruction) raised every tier's reward
    // 1.5x, moving the target to ~30% — still well short of guild income parity, still
    // inside the EV-dead-zone-free ladder shape verified above. Computed entirely from
    // live constants (Guild Raid's own real 12 breakpoints, interpolated in
    // ln(difficulty) between them, same convention this file's other regression blocks
    // use) so this self-corrects if either ladder is retuned again.
    test('reward sits within a bounded band of ~30% of a realistic (Guild Level 2) guild\'s total reward at matching difficulty', () => {
        const guildBreakpoints = [
            { d: Raid.T1_RAID_DIFFICULTY, eff: Raid.T1_RAID_REWARD / Raid.T1_RAID_DIFFICULTY },
            { d: Raid.T2_RAID_DIFFICULTY, eff: Raid.T2_RAID_REWARD / Raid.T2_RAID_DIFFICULTY },
            { d: Raid.T3_RAID_DIFFICULTY, eff: Raid.T3_RAID_REWARD / Raid.T3_RAID_DIFFICULTY },
            { d: Raid.T4_RAID_DIFFICULTY, eff: Raid.T4_RAID_REWARD / Raid.T4_RAID_DIFFICULTY },
            { d: Raid.ELITE_T1_DIFFICULTY, eff: Raid.ELITE_T1_REWARD / Raid.ELITE_T1_DIFFICULTY },
            { d: Raid.ELITE_T2_DIFFICULTY, eff: Raid.ELITE_T2_REWARD / Raid.ELITE_T2_DIFFICULTY },
            { d: Raid.ELITE_T3_DIFFICULTY, eff: Raid.ELITE_T3_REWARD / Raid.ELITE_T3_DIFFICULTY },
            { d: Raid.ELITE_T4_DIFFICULTY, eff: Raid.ELITE_T4_REWARD / Raid.ELITE_T4_DIFFICULTY },
            { d: Raid.LEGENDARY_T1_DIFFICULTY, eff: Raid.LEGENDARY_T1_REWARD / Raid.LEGENDARY_T1_DIFFICULTY },
            { d: Raid.LEGENDARY_T2_DIFFICULTY, eff: Raid.LEGENDARY_T2_REWARD / Raid.LEGENDARY_T2_DIFFICULTY },
            { d: Raid.LEGENDARY_T3_DIFFICULTY, eff: Raid.LEGENDARY_T3_REWARD / Raid.LEGENDARY_T3_DIFFICULTY },
            { d: Raid.LEGENDARY_T4_DIFFICULTY, eff: Raid.LEGENDARY_T4_REWARD / Raid.LEGENDARY_T4_DIFFICULTY },
        ];
        function guildEfficiencyAt(d) {
            if (d <= guildBreakpoints[0].d) return guildBreakpoints[0].eff;
            if (d >= guildBreakpoints[guildBreakpoints.length - 1].d) return guildBreakpoints[guildBreakpoints.length - 1].eff;
            for (let i = 0; i < guildBreakpoints.length - 1; i++) {
                const a = guildBreakpoints[i], b = guildBreakpoints[i + 1];
                if (d >= a.d && d <= b.d) {
                    const t = (Math.log(d) - Math.log(a.d)) / (Math.log(b.d) - Math.log(a.d));
                    return a.eff + t * (b.eff - a.eff);
                }
            }
        }
        const GUILD_LEVEL_2_MULTIPLIER = 1.3;
        // Elite/Legendary's own reward (and penalty) were retuned twice more on
        // 2026-09-12 after this test's original ~30%-band design: first tripled, then a
        // same-day accessibility retune (see Raid.ELITE_T1_DIFFICULTY's own comment)
        // solved difficulty AND reward against a break-even-power target and an absolute
        // peak-vs-solo-Merc cap (3x Elite, 7x Legendary) instead of a reward-efficiency
        // band. A THIRD same-day change then cut Regular T4's own reward to an absolute
        // payout cap (~6M, see Raid.T4_RAID_REWARD's own comment), dropping its efficiency
        // below Regular T3's. Net effect: this test's own interpolated "guild efficiency
        // at matching difficulty" curve is no longer a smooth ramp anywhere — it dips at
        // the Regular T3->T4 seam (difficulty ~93-430) AND at the Regular->Elite seam
        // (~430-885), both from independent design decisions made the same day, not one
        // coherent curve. Bounty tiers landing near either dip (tiers 7-10, difficulty
        // 180-763) swing as high as ~0.65; others stay closer to the original ~0.25-0.30.
        // The old two-band (and even a single 0.20-0.50) split no longer covers the real
        // range — replaced with one deliberately loose band, wide enough to only catch a
        // genuine regression (bounty reward collapsing to near-zero or wildly outpacing
        // guild raiding), not to calibrate a shape both underlying curves have given up.
        //
        // Band lowered again 2026-09-12 (fifth retune pass) — Bounty.TIERS reward cut
        // x0.4580 AND Elite/Legendary reward buffed x2.1833 in the same combined retune
        // (see RobNpc.TIERS' royal_treasury entry and Raid.ELITE_T1_DIFFICULTY's own
        // comments), so bounty-vs-matching-difficulty-guild-reward ratios dropped from a
        // ~0.10-0.65 range to ~0.07-0.24 — a direct, intended consequence of making Solo
        // Merc fall further behind guild raiding, not a regression.
        //
        // Band raised again 2026-09-14 (sixth retune pass, Bounty.TIERS' own "Fifth pass"
        // comment) — reward+penalty scaled x4.3 to bring maxed Solo Merc back up toward
        // ~75% of Guild Elite's own EV/hour, after live-formula verification found the
        // 2026-09-12 nerf had gone further than the original 3x/7x design intent actually
        // needed. Live range was ~0.28-1.04 at x4.3.
        //
        // Band lowered again same day (seventh retune pass, Bounty.TIERS' own "Sixth pass"
        // comment) — "instead of the x4.3, lets start with a smaller 2.3," dialing the
        // buff back to a more conservative starting point off the same fourth-pass base.
        // Live range is now ~0.15-0.56 (computed directly, printed above this comment
        // during the retune) — again a direct, intended consequence of the smaller scale,
        // not a regression; the band below is deliberately loose (same "wide enough to
        // only catch a genuine collapse or runaway, not calibrate a shape" reasoning the
        // prior widenings already established) rather than tracking the exact live range.
        //
        // Band raised again 2026-09-19 (eighth retune pass, Bounty.TIERS' own "Seventh
        // pass" comment) — "bump merc bounties another 2x," doubling every tier's reward
        // uniformly. Live range is now ~0.30-1.11 (computed directly against live
        // constants) — tiers 7-9 (the same Regular T3/T4/Elite-seam dip #70's own comment
        // above already flags as a pre-existing non-smooth patch of the GUILD curve, not a
        // Bounty artifact) now exceed 1.0, meaning Bounty briefly out-earns a realistic
        // Level-2 guild's own total at that exact matching difficulty — a direct, intended
        // consequence of a flat 2x applied on top of an already-uneven guild curve, not a
        // regression. Widened again rather than narrowed, same "catch a collapse or
        // runaway, don't calibrate a shape" philosophy this band has followed since the
        // very first widening.
        //
        // Lower bound widened again 2026-09-29 — Elite/Legendary's own DIFFICULTY was cut
        // (reward untouched, direct instruction, see Raid.ELITE_T1_DIFFICULTY's own
        // 2026-09-29 comment), which raises guildEfficiencyAt everywhere it interpolates
        // across an Elite/Legendary breakpoint — a Bounty tier landing near one of those
        // now compares against a bigger realistic-guild denominator, pushing its own ratio
        // down. Live range is now ~0.055-0.557 (computed directly against live constants)
        // — well inside "genuine collapse" territory would be near 0, so 0.055 is still a
        // real signal, not a vacuous floor; same "catch a collapse or runaway" philosophy,
        // not a re-calibration.
        Bounty.TIERS.forEach(tier => {
            const guildRealisticTotal = guildEfficiencyAt(tier.difficulty) * tier.difficulty * GUILD_LEVEL_2_MULTIPLIER;
            const ratio = tier.reward / guildRealisticTotal;
            expect(ratio).toBeGreaterThan(0.05);
            expect(ratio).toBeLessThan(1.30);
        });
    });
});

describe('resolveNpcRob', () => {
    const CORNER_STORE = RobNpc.TIERS.find(t => t.key === 'market_stall');
    const PAYROLL_TRUCK = RobNpc.TIERS.find(t => t.key === 'merchant_wagon');
    const ARMORED_VAULT = RobNpc.TIERS.find(t => t.key === 'noble_vault');
    const BIG_SCORE = RobNpc.TIERS.find(t => t.key === 'royal_treasury');

    // Reward-roll-coupled risk (2026-09-09) means Math.random()'s FIRST call now rolls the
    // .8-1.2x reward-size roll (which nudges this attempt's own success chance), and the
    // win/loss check is the SECOND call — a real reordering from before, when win/loss was
    // always the first roll. Math.random()=0.5 -> getRandomFromInterval(.8,1.2)=1.0 exactly
    // the roll's own midpoint, so RobNpc.REWARD_ROLL_SUCCESS_SPREAD's adjustment is exactly
    // 0 and successChance collapses back to the tier's own flat baseChance/chancePerRank/
    // maxChance formula — used throughout below wherever a test wants to check that flat
    // formula in isolation, unaffected by the new spread.
    const MIDPOINT_REWARD_ROLL = 0.5;

    test('defaults to Tier I (market_stall) when no heist tier is passed — pre-ladder call sites unaffected', () => {
        return (async () => {
            const randomSpy = jest.spyOn(Math, 'random')
                .mockReturnValueOnce(MIDPOINT_REWARD_ROLL) // reward roll -> midpoint, zero spread adjustment
                .mockReturnValueOnce(0.999999);            // win check -> whiff
            try {
                const result = await mercenaryFactory.resolveNpcRob(baseUser({ mercenaryBountyWinCount: 0 }), 1000, 0);
                expect(result.tier).toBe('market_stall');
                expect(result.successChance).toBeCloseTo(CORNER_STORE.baseChance);
            } finally {
                randomSpy.mockRestore();
            }
        })();
    });

    test('success chance scales +chancePerRank per rank above 1, capped at maxChance, per tier', () => {
        // resolveNpcRob is async but the chance math itself is synchronous — check it via
        // the returned result's successChance for a few ranks without needing randomness.
        return (async () => {
            // Reward roll at the midpoint (zero spread adjustment) + a forced whiff, every
            // call — so we don't need to mock server totals for a win.
            const randomSpy = jest.spyOn(Math, 'random')
                .mockReturnValueOnce(MIDPOINT_REWARD_ROLL).mockReturnValueOnce(0.999999)
                .mockReturnValueOnce(MIDPOINT_REWARD_ROLL).mockReturnValueOnce(0.999999)
                .mockReturnValueOnce(MIDPOINT_REWARD_ROLL).mockReturnValueOnce(0.999999)
                .mockReturnValueOnce(MIDPOINT_REWARD_ROLL).mockReturnValueOnce(0.999999);
            try {
                const rank1User = baseUser({ mercenaryBountyWinCount: 0 });
                const rank1 = await mercenaryFactory.resolveNpcRob(rank1User, 1000, 0, 'market_stall');
                expect(rank1.successChance).toBeCloseTo(CORNER_STORE.baseChance);

                const rank3Wins = MercenaryRank.THRESHOLDS.find(t => t.rank === 3).winsRequired;
                const rank3User = baseUser({ mercenaryBountyWinCount: rank3Wins });
                const rank3 = await mercenaryFactory.resolveNpcRob(rank3User, 1000, 0, 'market_stall');
                expect(rank3.successChance).toBeCloseTo(CORNER_STORE.baseChance + CORNER_STORE.chancePerRank * 2);

                const maxRankWins = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1].winsRequired;
                const maxRankUser = baseUser({ mercenaryBountyWinCount: maxRankWins + 999999 });
                const maxRankResult = await mercenaryFactory.resolveNpcRob(maxRankUser, 1000, 0, 'market_stall');
                expect(maxRankResult.successChance).toBeCloseTo(CORNER_STORE.maxChance);

                // Tier IV (Rank 6 required) — only reachable at max rank, so base/perRank/cap
                // collapse to the same flat number in practice, but the formula still runs.
                const bigScoreResult = await mercenaryFactory.resolveNpcRob(maxRankUser, 1000, 0, 'royal_treasury');
                expect(bigScoreResult.successChance).toBeCloseTo(BIG_SCORE.maxChance);
            } finally {
                randomSpy.mockRestore();
            }
        })();
    });

    // Regression coverage for a direct instruction to simplify Yukon's perk: it used to
    // grant a separate /rob-npc-only npcRobChanceFlat perk; now it shares the same
    // robChanceFlat perk real /rob's Barn Owl also uses, and that shared perk now boosts
    // /rob-npc's success chance too (on top of, not instead of, the base
    // flat/rank-based formula above — /rob-npc stays non-wealth-based).
    test('robChanceFlat (Yukon) adds on top of the base rank-scaled chance', async () => {
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(MIDPOINT_REWARD_ROLL) // reward roll -> midpoint, zero spread adjustment
            .mockReturnValueOnce(0.999999);            // win check -> whiff
        try {
            const userWithYukon = baseUser({
                mercenaryBountyWinCount: 0,
                companions: { owned: [{ instanceId: 'yukon-a', id: 'yukon', workCount: 0 }], active: 'yukon-a', ownedCount: 1, mythicOwnedCount: 1 },
            });
            const result = await mercenaryFactory.resolveNpcRob(userWithYukon, 1000, 0, 'market_stall');
            expect(result.successChance).toBeCloseTo(CORNER_STORE.baseChance + 0.12);
        } finally {
            randomSpy.mockRestore();
        }
    });

    // Amendment (2026-09-09, direct instruction) — the Mercenary Buff's robChance category
    // (systems/mercenary-bounties.md#mercenary-buff) was extended additively to /rob-npc
    // (Heist) as well as real /rob, wired into the SAME npcRobChanceBonus bucket Yukon's
    // robChanceFlat perk already uses above — purely additive, no other RobNpc.TIERS formula
    // touched (no EV recheck was done or needed for this, per direct instruction).
    test('the Mercenary Buff robChance category adds on top of the base rank-scaled chance, same bucket as Yukon\'s robChanceFlat', async () => {
        const { MercenaryBuffScaling } = require('../constants');
        const maxRankWins = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1].winsRequired;
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(MIDPOINT_REWARD_ROLL) // reward roll -> midpoint, zero spread adjustment
            .mockReturnValueOnce(0.999999);            // win check -> whiff
        try {
            const buffedUser = baseUser({
                mercenaryBountyWinCount: maxRankWins,
                isMercenary: true,
                mercenaryBuff: 'robChance',
            });
            const result = await mercenaryFactory.resolveNpcRob(buffedUser, 1000, 0, 'market_stall');
            const expectedBuff = MercenaryBuffScaling.robChance[MercenaryBuffScaling.robChance.length - 1]; // Rank 6 max
            // CORNER_STORE.maxChance (0.80) + expectedBuff (0.20) = 1.00 uncapped — but
            // RobNpc.MAXIMUM_SUCCESS_RATE (0.95, added 2026-09-29) clamps the final stacked
            // total, same as it would clamp any Yukon/Barn Owl robChanceFlat stack too.
            expect(result.successChance).toBeCloseTo(RobNpc.MAXIMUM_SUCCESS_RATE);
        } finally {
            randomSpy.mockRestore();
        }
    });

    // 2026-11-01 — the Mercenary Buff's workMulti category used to reach /work and Bounty
    // power but was missing from Heist's developed multiplier, so it changed neither a win's
    // reward nor a loss's scale. A whiff is the deterministic way to observe it: the penalty
    // is payoutCap * penaltyPercentOfCap * roll * (1 + LOSS_MULTIPLIER_SCALING * (M - 1)).
    test('the Mercenary Buff workMulti category raises the Heist loss scale (it feeds the developed multiplier)', async () => {
        const { MercenaryBuffScaling } = require('../constants');
        const maxRankWins = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1].winsRequired;
        const whiff = async user => {
            const randomSpy = jest.spyOn(Math, 'random')
                .mockReturnValueOnce(MIDPOINT_REWARD_ROLL)   // reward roll -> midpoint
                .mockReturnValueOnce(0.999999)               // win check -> whiff
                .mockReturnValue(MIDPOINT_REWARD_ROLL);      // loss variance roll -> 1.0x
            try {
                return await mercenaryFactory.resolveNpcRob(user, 1000, 0, 'royal_treasury');
            } finally {
                randomSpy.mockRestore();
            }
        };
        const plain = await whiff(baseUser({ mercenaryBountyWinCount: maxRankWins, isMercenary: true, workMultiplierAmount: 100 }));
        const buffed = await whiff(baseUser({ mercenaryBountyWinCount: maxRankWins, isMercenary: true, mercenaryBuff: 'workMulti', workMultiplierAmount: 100 }));
        const buffPercent = MercenaryBuffScaling.workMulti[MercenaryBuffScaling.workMulti.length - 1];
        const scaleFor = m => 1 + RobNpc.LOSS_MULTIPLIER_SCALING * (m - 1);
        expect(buffed.penaltyAmount).toBeGreaterThan(plain.penaltyAmount);
        expect(buffed.penaltyAmount / plain.penaltyAmount).toBeCloseTo(scaleFor(100 * (1 + buffPercent)) / scaleFor(100), 2);
    });

    test('a mercenary who picked a DIFFERENT buff category (or isn\'t a mercenary at all) gets no Heist bonus', async () => {
        const maxRankWins = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1].winsRequired;
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(MIDPOINT_REWARD_ROLL).mockReturnValueOnce(0.999999)
            .mockReturnValueOnce(MIDPOINT_REWARD_ROLL).mockReturnValueOnce(0.999999);
        try {
            const wrongBuffUser = baseUser({ mercenaryBountyWinCount: maxRankWins, isMercenary: true, mercenaryBuff: 'workMulti' });
            const wrongBuffResult = await mercenaryFactory.resolveNpcRob(wrongBuffUser, 1000, 0, 'market_stall');
            expect(wrongBuffResult.successChance).toBeCloseTo(CORNER_STORE.maxChance);

            const notMercenaryUser = baseUser({ mercenaryBountyWinCount: maxRankWins, isMercenary: false, mercenaryBuff: 'robChance' });
            const notMercenaryResult = await mercenaryFactory.resolveNpcRob(notMercenaryUser, 1000, 0, 'market_stall');
            expect(notMercenaryResult.successChance).toBeCloseTo(CORNER_STORE.maxChance);
        } finally {
            randomSpy.mockRestore();
        }
    });

    // New (2026-09-09, direct instruction: "make the success rates jump a bit depending on
    // what the reward roll would be... for lower rewards in a tier the chance of success is
    // higher but for the max amount of reward for that tier it's also the highest
    // difficulty"). The reward roll is symmetric around the tier's own flat chance — the
    // bottom of the .8-1.2x range gets easier odds, the top gets harder odds.
    test('the reward roll nudges success chance around the tier baseline — smallest roll is easiest, largest roll is hardest', async () => {
        const easySpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0)        // reward roll -> .8x, the smallest possible reward
            .mockReturnValueOnce(0.999999); // win check -> whiff (chance is still < 1, just easier)
        let easyResult;
        try {
            easyResult = await mercenaryFactory.resolveNpcRob(baseUser({ mercenaryBountyWinCount: 0 }), 1000, 0, 'market_stall');
        } finally {
            easySpy.mockRestore();
        }
        expect(easyResult.successChance).toBeCloseTo(CORNER_STORE.baseChance + RobNpc.REWARD_ROLL_SUCCESS_SPREAD / 2);

        const hardSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.999999) // reward roll -> 1.2x, the largest possible reward
            .mockReturnValueOnce(0.999999); // win check -> whiff
        let hardResult;
        try {
            hardResult = await mercenaryFactory.resolveNpcRob(baseUser({ mercenaryBountyWinCount: 0 }), 1000, 0, 'market_stall');
        } finally {
            hardSpy.mockRestore();
        }
        expect(hardResult.successChance).toBeCloseTo(CORNER_STORE.baseChance - RobNpc.REWARD_ROLL_SUCCESS_SPREAD / 2);
    });

    test('a Tier I (Market Stall) whiff costs nothing — amount and penaltyAmount both stay 0', async () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.999999);
        let result;
        try {
            result = await mercenaryFactory.resolveNpcRob(baseUser(), 1000, 0, 'market_stall');
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.won).toBe(false);
        expect(result.amount).toBe(0);
        expect(result.penaltyAmount).toBe(0);
    });

    // Tiers II-IV carry real stakes — a whiff costs half that tier's own payoutCap. This is
    // the central new mechanic the Heist Ladder rework (roadmap #50) adds over the old
    // single flat /rob-npc.
    test('a Tier II+ whiff at 1x multiplier costs exactly half that tier\'s own payoutCap, scaled by the usual +/-20% roll', async () => {
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(MIDPOINT_REWARD_ROLL) // reward roll -> midpoint, zero spread adjustment
            .mockReturnValueOnce(0.999999)             // win check -> whiff
            .mockReturnValueOnce(0);                   // penalty variance roll -> low end (.8x)
        let result;
        try {
            result = await mercenaryFactory.resolveNpcRob(
                baseUser({ mercenaryBountyWinCount: MercenaryRank.THRESHOLDS.find(t => t.rank === 2).winsRequired, workMultiplierAmount: 1 }),
                1000, 0, 'merchant_wagon'
            );
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.won).toBe(false);
        expect(result.amount).toBe(0);
        // 1x developedMultiplier means the loss-scaling factor's own (developedMultiplier - 1)
        // term is 0, so this is the pure unscaled baseline every higher multiplier scales up from.
        expect(result.penaltyAmount).toBe(Math.round(PAYROLL_TRUCK.payoutCap * PAYROLL_TRUCK.penaltyPercentOfCap * 0.8));
    });

    // Direct instruction, added after the ladder shipped: "heists are affected in reward by
    // multi right? losses should scale up slightly to reflect that." The win side already
    // scales fully with the player's own developed power — this locks in that the loss side
    // now does too, just at LOSS_MULTIPLIER_SCALING's own fraction of that scaling, never
    // the full 1:1 the reward side gets.
    test('a Tier II+ whiff at a higher multiplier costs proportionally more, scaled by LOSS_MULTIPLIER_SCALING', async () => {
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(MIDPOINT_REWARD_ROLL) // reward roll -> midpoint, zero spread adjustment
            .mockReturnValueOnce(0.999999)             // win check -> whiff
            .mockReturnValueOnce(0);                   // penalty variance roll -> low end (.8x)
        let result;
        try {
            result = await mercenaryFactory.resolveNpcRob(
                baseUser({ mercenaryBountyWinCount: MercenaryRank.THRESHOLDS.find(t => t.rank === 2).winsRequired, workMultiplierAmount: 5.4 }),
                1000, 0, 'merchant_wagon'
            );
        } finally {
            randomSpy.mockRestore();
        }
        const lossScale = 1 + RobNpc.LOSS_MULTIPLIER_SCALING * (5.4 - 1);
        expect(result.penaltyAmount).toBe(Math.round(PAYROLL_TRUCK.payoutCap * PAYROLL_TRUCK.penaltyPercentOfCap * 0.8 * lossScale));
        expect(result.penaltyAmount).toBeGreaterThan(Math.round(PAYROLL_TRUCK.payoutCap * PAYROLL_TRUCK.penaltyPercentOfCap * 0.8));
    });

    // Catch-up is meant to help an underperforming player keep pace, not double as a reason
    // their own losses get bigger — the loss-scaling multiplier deliberately reads off the
    // player's own developed power (workMultiplierAmount + companion/rebirth bonuses), not
    // the catch-up-boosted effectiveMultiplier the reward side uses.
    test('catchUpBonus does not affect the loss-scaling factor', async () => {
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(MIDPOINT_REWARD_ROLL) // reward roll -> midpoint, zero spread adjustment
            .mockReturnValueOnce(0.999999)             // win check -> whiff
            .mockReturnValueOnce(0);                   // penalty variance roll -> low end (.8x)
        let result;
        try {
            result = await mercenaryFactory.resolveNpcRob(
                baseUser({ mercenaryBountyWinCount: MercenaryRank.THRESHOLDS.find(t => t.rank === 2).winsRequired, workMultiplierAmount: 5.4 }),
                1000, 5, // a large catchUpBonus — must have zero effect on the penalty
                'merchant_wagon'
            );
        } finally {
            randomSpy.mockRestore();
        }
        const lossScale = 1 + RobNpc.LOSS_MULTIPLIER_SCALING * (5.4 - 1);
        expect(result.penaltyAmount).toBe(Math.round(PAYROLL_TRUCK.payoutCap * PAYROLL_TRUCK.penaltyPercentOfCap * 0.8 * lossScale));
    });

    test('a hit pays a positive amount, capped by the picked tier\'s own payoutCap before the player\'s own multiplier scales it', async () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0); // guarantees a hit, minimal multiplier roll
        let result;
        try {
            result = await mercenaryFactory.resolveNpcRob(baseUser({ workMultiplierAmount: 1 }), 1000, 0, 'market_stall');
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.won).toBe(true);
        expect(result.amount).toBeGreaterThan(0);
    });

    // Higher tiers pay out more than Tier I at the same inputs, since only the cap differs
    // (workGainAmount here is high enough that every tier below is fully capped).
    test('higher tiers cap at a bigger payout than Tier I given the same inputs', async () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
        const rank6User = baseUser({ mercenaryBountyWinCount: MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1].winsRequired, workMultiplierAmount: 1 });
        try {
            const cornerStore = await mercenaryFactory.resolveNpcRob(rank6User, 50000, 0, 'market_stall');
            const payrollTruck = await mercenaryFactory.resolveNpcRob(rank6User, 50000, 0, 'merchant_wagon');
            const armoredVault = await mercenaryFactory.resolveNpcRob(rank6User, 50000, 0, 'noble_vault');
            const bigScore = await mercenaryFactory.resolveNpcRob(rank6User, 50000, 0, 'royal_treasury');
            expect(cornerStore.amount).toBeLessThan(payrollTruck.amount);
            expect(payrollTruck.amount).toBeLessThan(armoredVault.amount);
            expect(armoredVault.amount).toBeLessThan(bigScore.amount);
        } finally {
            randomSpy.mockRestore();
        }
    });

    // The Royal Treasury's one distinguishing extra over Tiers I-III — a rare stat-grant roll on
    // a win, reusing BountyStatReward's own TIER_I_GRANT pool.
    test('The Royal Treasury rolls a rare stat grant on a win; other tiers never do', async () => {
        const rank6User = baseUser({ mercenaryBountyWinCount: MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1].winsRequired });

        const hitSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(MIDPOINT_REWARD_ROLL) // reward roll -> midpoint (also the payout variance roll, reused)
            .mockReturnValueOnce(0)                    // win check -> hit
            .mockReturnValueOnce(0);                   // stat grant roll -> hit (< 0.05)
        let bigScoreHit;
        try {
            bigScoreHit = await mercenaryFactory.resolveNpcRob(rank6User, 50000, 0, 'royal_treasury');
        } finally {
            hitSpy.mockRestore();
        }
        expect(bigScoreHit.statReward).not.toBeNull();
        expect(bigScoreHit.statReward.length).toBe(1);

        const missSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(MIDPOINT_REWARD_ROLL) // reward roll -> midpoint
            .mockReturnValueOnce(0)                    // win check -> hit
            .mockReturnValueOnce(0.999999);            // stat grant roll -> miss
        let bigScoreMiss;
        try {
            bigScoreMiss = await mercenaryFactory.resolveNpcRob(rank6User, 50000, 0, 'royal_treasury');
        } finally {
            missSpy.mockRestore();
        }
        expect(bigScoreMiss.statReward).toBeNull();

        const otherTierSpy = jest.spyOn(Math, 'random').mockReturnValue(0); // would trigger a stat grant if the tier rolled one at all
        let armoredVaultHit;
        try {
            armoredVaultHit = await mercenaryFactory.resolveNpcRob(rank6User, 50000, 0, 'noble_vault');
        } finally {
            otherTierSpy.mockRestore();
        }
        expect(armoredVaultHit.statReward).toBeNull();
    });

    // 2026-09-09, direct instruction — player-reported "the loss factor seems a bit low for
    // a failed rob" (a 74K loss against a 441K-potential win on Noble's Vault at 27.2x multi,
    // only ~14% of the win). Raised LOSS_MULTIPLIER_SCALING 0.15 -> 0.50 after the player
    // picked "~40-45% of win, a real gut-punch." Locks in both the constant itself and the
    // resulting ratio band on Noble's Vault at a real reported power level, using the exact
    // formula resolveNpcRob's own loss branch computes (payoutCap * penaltyPercentOfCap *
    // lossScale, midpoint variance) against calculateGainAmount's own reward formula
    // (payoutCap * power * 0.95, midpoint variance) — not a re-derivation, the same two
    // formulas the live code runs.
    test('LOSS_MULTIPLIER_SCALING (0.50) puts Noble\'s Vault\'s loss in the requested ~40-45% of win band at a real reported power level', () => {
        expect(RobNpc.LOSS_MULTIPLIER_SCALING).toBe(0.50);

        const power = 27.2;
        const nobleVault = RobNpc.TIERS.find(t => t.key === 'noble_vault');
        const lossScale = 1 + RobNpc.LOSS_MULTIPLIER_SCALING * (power - 1);
        const lossMid = nobleVault.payoutCap * nobleVault.penaltyPercentOfCap * lossScale;
        const rewardMid = nobleVault.payoutCap * power * 0.95;
        const ratio = lossMid / rewardMid;

        expect(ratio).toBeGreaterThan(0.35);
        expect(ratio).toBeLessThan(0.50);
    });

    // RobNpc.MAX_REWARD_MULTIPLIER (2026-09-12, direct instruction: "how should i adjust merc
    // so that it caps around the 250 power range of guilds") — Heist was the one reward
    // stream in the whole economy with no ceiling on its win-side scaling (every other
    // system — Bounty's own 12-tier ladder, Rival's MAX_RIVAL_REWARD_BASE, every Guild Raid
    // tier — caps out somewhere). Caps developedMultiplier for BOTH the win-side reward and
    // the loss-side lossScale, so risk and reward flatten together rather than a player's
    // downside continuing to grow after their upside stopped. Raised 250 -> 600 (2026-09-14,
    // direct instruction) — see the constant's own comment for the full derivation; the
    // capping MECHANISM this describe block tests is unchanged, only the threshold moved.
    describe('RobNpc.MAX_REWARD_MULTIPLIER caps win AND loss scaling at 600', () => {
        test('below the cap, reward and loss scale with real power exactly as before (no regression)', async () => {
            const power = 150; // well under the 600 cap
            const nobleVault = RobNpc.TIERS.find(t => t.key === 'noble_vault');

            const winSpy = jest.spyOn(Math, 'random')
                .mockReturnValueOnce(MIDPOINT_REWARD_ROLL) // reward roll -> midpoint
                .mockReturnValueOnce(0);                   // win check -> hit
            let winResult;
            try {
                winResult = await mercenaryFactory.resolveNpcRob(baseUser({ workMultiplierAmount: power }), 1_000_000, 0, 'noble_vault');
            } finally {
                winSpy.mockRestore();
            }
            expect(winResult.amount).toBe(Math.round(nobleVault.payoutCap * power * 0.95));

            const lossSpy = jest.spyOn(Math, 'random')
                .mockReturnValueOnce(MIDPOINT_REWARD_ROLL) // reward roll -> midpoint
                .mockReturnValueOnce(0.999999)             // win check -> miss
                .mockReturnValueOnce(0);                   // loss variance roll -> 0.8x
            let lossResult;
            try {
                lossResult = await mercenaryFactory.resolveNpcRob(baseUser({ workMultiplierAmount: power }), 1_000_000, 0, 'noble_vault');
            } finally {
                lossSpy.mockRestore();
            }
            const lossScale = 1 + RobNpc.LOSS_MULTIPLIER_SCALING * (power - 1);
            expect(lossResult.penaltyAmount).toBe(Math.round(nobleVault.payoutCap * nobleVault.penaltyPercentOfCap * 0.8 * lossScale));
        });

        test('at and above the cap, reward and loss both use 600 instead of the real (higher) power', async () => {
            const nobleVault = RobNpc.TIERS.find(t => t.key === 'noble_vault');
            const cappedReward = Math.round(nobleVault.payoutCap * RobNpc.MAX_REWARD_MULTIPLIER * 0.95);
            const cappedLossScale = 1 + RobNpc.LOSS_MULTIPLIER_SCALING * (RobNpc.MAX_REWARD_MULTIPLIER - 1);
            const cappedLoss = Math.round(nobleVault.payoutCap * nobleVault.penaltyPercentOfCap * 0.8 * cappedLossScale);

            for (const power of [600, 750, 10000]) {
                const winSpy = jest.spyOn(Math, 'random')
                    .mockReturnValueOnce(MIDPOINT_REWARD_ROLL)
                    .mockReturnValueOnce(0);
                let winResult;
                try {
                    winResult = await mercenaryFactory.resolveNpcRob(baseUser({ workMultiplierAmount: power }), 1_000_000, 0, 'noble_vault');
                } finally {
                    winSpy.mockRestore();
                }
                expect(winResult.amount).toBe(cappedReward);

                const lossSpy = jest.spyOn(Math, 'random')
                    .mockReturnValueOnce(MIDPOINT_REWARD_ROLL)
                    .mockReturnValueOnce(0.999999)
                    .mockReturnValueOnce(0); // loss variance roll -> 0.8x
                let lossResult;
                try {
                    lossResult = await mercenaryFactory.resolveNpcRob(baseUser({ workMultiplierAmount: power }), 1_000_000, 0, 'noble_vault');
                } finally {
                    lossSpy.mockRestore();
                }
                expect(lossResult.penaltyAmount).toBe(cappedLoss);
            }
        });

        test('catch-up bonus still applies on top of the capped multiplier, not bypassed by it', async () => {
            const nobleVault = RobNpc.TIERS.find(t => t.key === 'noble_vault');
            const catchUpBonus = 5; // "a large catchUpBonus" per this file's own existing convention
            const winSpy = jest.spyOn(Math, 'random')
                .mockReturnValueOnce(MIDPOINT_REWARD_ROLL)
                .mockReturnValueOnce(0);
            let winResult;
            try {
                winResult = await mercenaryFactory.resolveNpcRob(baseUser({ workMultiplierAmount: 700 }), 1_000_000, catchUpBonus, 'noble_vault');
            } finally {
                winSpy.mockRestore();
            }
            // effectiveMultiplier = applyCatchUp(600, 5) -- catch-up is applied to the ALREADY-
            // capped 600, not the real 700, but still genuinely adds on top of it.
            const expectedEffectiveMultiplier = applyCatchUp(RobNpc.MAX_REWARD_MULTIPLIER, catchUpBonus);
            expect(winResult.amount).toBe(Math.round(nobleVault.payoutCap * expectedEffectiveMultiplier * 0.95));
            expect(expectedEffectiveMultiplier).toBeGreaterThan(RobNpc.MAX_REWARD_MULTIPLIER);
        });
    });

    // The Royal Treasury retune (2026-09-09, THIRD pass — see the constant's own comment for
    // the full three-pass history). Pass 1's fix (odds 0.26 -> 0.33, cap 40K -> 50K) was
    // calibrated against the OLD 0.15 loss scaling and got undone when that jumped to 0.50.
    // Pass 2's fix (odds -> 0.42) got undone in turn when balance-auditor found Noble's Vault
    // itself needed a re-buff (its own maxChance rose 0.42 -> 0.62 after being found dominated
    // by lower tiers). Pass 3 (odds -> 0.50) restores the lead against Noble's Vault's NEW best
    // case (its max Rank-6 chance) at high power, not just at Royal Treasury's own gate.
    // Cap lowered 50,000 -> 45,000 on 2026-09-12 (fourth retune pass), then every RobNpc.TIERS
    // cap (this one included) scaled x0.4580 -> 20,500 in the same day's fifth retune pass
    // (paired with an Elite/Legendary reward buff — see the constant's own comment). That
    // fifth cut is PROPORTIONAL across every tier, so the dominance relationship checked here
    // (linear in payoutCap for both tiers) is mathematically unaffected by it — re-verified
    // here anyway rather than assumed.
    test('Royal Treasury (0.50 chance, scaled cap) beats Noble\'s Vault\'s own best case (max chance) at high power, after the fifth retune pass', () => {
        const nobleVault = RobNpc.TIERS.find(t => t.key === 'noble_vault');
        const royalTreasury = RobNpc.TIERS.find(t => t.key === 'royal_treasury');

        function evAtPower(tier, power) {
            const lossScale = 1 + RobNpc.LOSS_MULTIPLIER_SCALING * (power - 1);
            const rewardMid = tier.payoutCap * power * 0.95;
            const lossMid = tier.payoutCap * tier.penaltyPercentOfCap * lossScale;
            return tier.maxChance * rewardMid - (1 - tier.maxChance) * lossMid;
        }

        // The crossover itself sits around power ~4.5x, well below Royal Treasury's own
        // gate (25x) — so by the time this tier is even attemptable, it's already the
        // clearly better pick over Noble's Vault's own best case, with a comfortable margin
        // (not a razor's-edge parity right at unlock).
        expect(evAtPower(royalTreasury, royalTreasury.minPowerRequired))
            .toBeGreaterThan(evAtPower(nobleVault, royalTreasury.minPowerRequired));
        // The lead keeps growing well past the gate too.
        expect(evAtPower(royalTreasury, 50)).toBeGreaterThan(evAtPower(nobleVault, 50));
    });

    // Third pass companion test — locks in the reason the third retune was needed: without it,
    // Noble's Vault was EV-dominated by BOTH lower tiers at every power (not just Merchant's
    // Wagon was dominated by Market Stall at low power, but Noble's Vault itself was strictly
    // worse than either alternative everywhere). Confirms the fix restores a clean ascending
    // EV order Market Stall < Merchant's Wagon < Noble's Vault < Royal Treasury at each tier's
    // own worst case (its unlock rank + its own power gate).
    test('third retune pass restores a clean ascending EV order across all four tiers at each one\'s own worst case', () => {
        const tiers = RobNpc.TIERS;
        function chanceAtRank(tier, rank) {
            return Math.min(tier.baseChance + tier.chancePerRank * (rank - 1), tier.maxChance);
        }
        function evAtPowerAndRank(tier, power, rank) {
            const chance = chanceAtRank(tier, rank);
            const lossScale = 1 + RobNpc.LOSS_MULTIPLIER_SCALING * (power - 1);
            const rewardMid = tier.payoutCap * power * 0.95;
            const lossMid = tier.hasPenalty ? tier.payoutCap * tier.penaltyPercentOfCap * lossScale : 0;
            return chance * rewardMid - (1 - chance) * lossMid;
        }

        const evs = tiers.map(tier => {
            const power = Math.max(tier.minPowerRequired, 1);
            return evAtPowerAndRank(tier, power, tier.rankRequired);
        });

        for (let i = 1; i < evs.length; i++) {
            expect(evs[i]).toBeGreaterThan(evs[i - 1]);
        }
    });
});

// The King's Hoard (2026-10-30, direct instruction: "add a new heist after R6 at R8") — the
// first Heist tier past Rank 6, the rank at which every other tier's odds already cap, so it
// is the only Heist-side reason for Ranks 8-10 to exist. These pin the design constraints
// its constants.js comment derives (rising odds across R8-R10, hardest tier, EV ahead of
// Royal Treasury at every rank it is open to), not just its literal numbers, so a future
// retune of either tier that silently breaks the relationship fails here.
describe("The King's Hoard heist tier", () => {
    const HOARD = RobNpc.TIERS.find(t => t.key === 'kings_hoard');
    const ROYAL = RobNpc.TIERS.find(t => t.key === 'royal_treasury');
    const chanceAtRank = (tier, rank) => Math.min(tier.baseChance + tier.chancePerRank * (rank - 1), tier.maxChance);
    function ev(tier, power, rank) {
        const chance = chanceAtRank(tier, rank);
        const lossScale = 1 + RobNpc.LOSS_MULTIPLIER_SCALING * (power - 1);
        return chance * tier.payoutCap * power * 0.95 - (1 - chance) * tier.payoutCap * tier.penaltyPercentOfCap * lossScale;
    }

    test('is the last tier, unlocks at Rank 8, and is not offered earlier', () => {
        expect(RobNpc.TIERS[RobNpc.TIERS.length - 1]).toBe(HOARD);
        expect(HOARD.rankRequired).toBe(8);
        expect(MercenaryRank.THRESHOLDS[7].winsRequired).toBe(1200);
    });

    test('odds genuinely rise across Ranks 8-10 and reach maxChance exactly at Rank 10', () => {
        const [r8, r9, r10] = [8, 9, 10].map(r => chanceAtRank(HOARD, r));
        expect(r8).toBeCloseTo(0.42, 10);
        expect(r9).toBeGreaterThan(r8);
        expect(r10).toBeGreaterThan(r9);
        expect(r10).toBeCloseTo(HOARD.maxChance, 10);
        expect(chanceAtRank(HOARD, 11)).toBe(HOARD.maxChance);
    });

    test('stays the hardest tier and the biggest-stakes one', () => {
        expect(HOARD.maxChance).toBeLessThan(ROYAL.maxChance);
        expect(HOARD.payoutCap).toBeGreaterThan(ROYAL.payoutCap);
        expect(HOARD.penaltyPercentOfCap).toBeGreaterThan(ROYAL.penaltyPercentOfCap);
        expect(HOARD.hasPenalty).toBe(true);
    });

    test('EV is positive and ahead of Royal Treasury at every rank it is open to, from its own gate up to the reward-multiplier cap', () => {
        for (const rank of [8, 9, 10]) {
            for (const power of [HOARD.minPowerRequired, 100, 350, RobNpc.MAX_REWARD_MULTIPLIER]) {
                expect(ev(HOARD, power, rank)).toBeGreaterThan(0);
                expect(ev(HOARD, power, rank)).toBeGreaterThan(ev(ROYAL, power, rank));
            }
        }
    });

    test('each extra rank adds real EV at power 350 (that is the whole point of the tier)', () => {
        expect(ev(HOARD, 350, 9)).toBeGreaterThan(ev(HOARD, 350, 8) * 1.2);
        expect(ev(HOARD, 350, 10)).toBeGreaterThan(ev(HOARD, 350, 9) * 1.2);
    });

    test('carries the same per-attempt stat-grant rate as Royal Treasury at Rank 10 (to within rounding) and notoriety 3', () => {
        expect(HOARD.statGrantChanceOnWin * HOARD.maxChance).toBeCloseTo(ROYAL.statGrantChanceOnWin * ROYAL.maxChance, 3);
        expect(HOARD.notorietyPerWin).toBe(3);
    });

    test('a win pays more than Royal Treasury at the same inputs, and rolls the rare stat grant', async () => {
        const rank8User = baseUser({ mercenaryBountyWinCount: MercenaryRank.THRESHOLDS[7].winsRequired, workMultiplierAmount: 100 });
        const midSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
        let hoard, royal;
        try {
            royal = await mercenaryFactory.resolveNpcRob(rank8User, 50000, 0, 'royal_treasury');
            hoard = await mercenaryFactory.resolveNpcRob(rank8User, 50000, 0, 'kings_hoard');
        } finally {
            midSpy.mockRestore();
        }
        expect(hoard.won).toBe(true);
        expect(hoard.amount).toBeGreaterThan(royal.amount);
        expect(hoard.statReward).not.toBeNull();
    });
});

describe('Rival notoriety economy (2026-10-30)', () => {
    test('confrontation unlocks at 15 and a Legendary-band bounty win gives 4', () => {
        expect(Rival.CONFRONTATION_THRESHOLD).toBe(15);
        expect(Rival.NOTORIETY_PER_BOUNTY_TIER).toEqual({ I: 1, II: 2, III: 4 });
        expect(Rival.NOTORIETY_GAIN_HALVING_THRESHOLD).toBeGreaterThan(Rival.CONFRONTATION_THRESHOLD);
    });
});

describe('resolveYukonAward', () => {
    test('a new pull just builds the companions object, no potato consolation', () => {
        const user = baseUser();
        const result = mercenaryFactory.resolveYukonAward(user);
        expect(result.isNew).toBe(true);
        expect(result.potatoesGained).toBeUndefined();
        expect(result.companions.owned).toHaveLength(1);
        expect(result.companions.owned[0]).toMatchObject({ id: 'yukon', workCount: 0 });
    });

    // Since 2026-08-25's instance rework (direct instruction — duplicate companions must be
    // genuinely separate, independently-leveled copies), a duplicate Yukon adds a brand-new
    // instance starting fresh at level 1 — no bonus workCount to the existing copy, no
    // potato consolation, no spare count.
    test('a duplicate pull adds a separate new instance, leaving the existing one untouched', () => {
        const user = baseUser({ workMultiplierAmount: 1, companions: { owned: [{ instanceId: 'yukon-a', id: 'yukon', workCount: 5 }], active: null, ownedCount: 1, mythicOwnedCount: 0 } });
        const result = mercenaryFactory.resolveYukonAward(user);
        expect(result.isNew).toBe(false);
        expect(result.potatoesGained).toBeUndefined();
        expect(result.companions.owned).toHaveLength(2);
        expect(result.companions.owned[0]).toEqual({ instanceId: 'yukon-a', id: 'yukon', workCount: 5 });
        expect(result.companions.owned[1]).toMatchObject({ id: 'yukon', workCount: 0 });
        expect(result.companions.owned[1].instanceId).not.toBe('yukon-a');
    });

    // Regression coverage for a player concern raised alongside the drop-rate buff above:
    // does pulling a duplicate Yukon while the owned one is out scavenging still count as a
    // real duplicate rather than something going wrong? isNew is driven purely by
    // companionFactory.ownsCompanion's `owned` array membership — isScavenging
    // (companions.scavenging.instanceId) never removes the entry from `owned` (see
    // companionFactory.applyCompanionAward's own comment on this), so this needs no
    // special-casing: the duplicate branch above already fires exactly the same way whether
    // or not the owned copy happens to be out scavenging right now. This test pins that down
    // explicitly with a live `companions.scavenging` record set, so a future change to
    // ownsCompanion/isScavenging that broke this would fail here instead of silently.
    test('a duplicate pull still applies correctly while the owned Yukon is out scavenging', () => {
        const user = baseUser({
            workMultiplierAmount: 1,
            companions: {
                owned: [{ instanceId: 'yukon-a', id: 'yukon', workCount: 5 }],
                active: null,
                ownedCount: 1,
                mythicOwnedCount: 0,
                scavenging: { instanceId: 'yukon-a', rarity: 'legendary', returnsAt: Date.now() + 100000 },
            },
        });
        const result = mercenaryFactory.resolveYukonAward(user);
        expect(result.isNew).toBe(false);
        expect(result.companions.owned).toHaveLength(2);
        expect(result.companions.owned[0]).toEqual({ instanceId: 'yukon-a', id: 'yukon', workCount: 5 });
        // The scavenging record itself must survive untouched — applyCompanionAward only
        // ever rebuilds `owned`, spreading the rest of `companions` through unchanged.
        expect(result.companions.scavenging).toEqual(user.companions.scavenging);
    });
});

// 2026-09-12, direct instruction: "if a merc is above 20 notoriety, their notoriety gain
// from bounties and rob-npc is decreased by half, rounding down, minimum of 1." Threshold
// raised 20 -> 50 on 2026-09-13, direct instruction ("make the notoriety halving start at
// 50 instead of 20"). Keyed off Rival.NOTORIETY_GAIN_HALVING_THRESHOLD, a SEPARATE constant
// from Rival.CONFRONTATION_THRESHOLD (20 then, 15 since 2026-10-30; the /confront-rival unlock gate).
describe('getNotorietyGain', () => {
    test('at or below the threshold, gain is untouched', () => {
        expect(mercenaryFactory.getNotorietyGain(0, 4)).toBe(4);
        expect(mercenaryFactory.getNotorietyGain(Rival.NOTORIETY_GAIN_HALVING_THRESHOLD, 4)).toBe(4);
    });

    test('above the threshold, gain is halved and rounded down', () => {
        expect(mercenaryFactory.getNotorietyGain(Rival.NOTORIETY_GAIN_HALVING_THRESHOLD + 1, 4)).toBe(2);
        expect(mercenaryFactory.getNotorietyGain(Rival.NOTORIETY_GAIN_HALVING_THRESHOLD + 1, 3)).toBe(1); // floor(1.5) = 1
        expect(mercenaryFactory.getNotorietyGain(1000, 4)).toBe(2);
    });

    test('above the threshold, a halved gain is floored at a minimum of 1, never 0', () => {
        expect(mercenaryFactory.getNotorietyGain(Rival.NOTORIETY_GAIN_HALVING_THRESHOLD + 1, 1)).toBe(1);
    });

    test('above CONFRONTATION_THRESHOLD but at/below the (higher) halving threshold, gain is still full', () => {
        expect(mercenaryFactory.getNotorietyGain(Rival.CONFRONTATION_THRESHOLD + 1, 4)).toBe(4);
    });
});

describe('pickRandomRival', () => {
    test('returns the first roster entry when the roll lands on index 0', () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
        try {
            expect(mercenaryFactory.pickRandomRival()).toBe(RivalMercenaries.roster[0]);
        } finally {
            randomSpy.mockRestore();
        }
    });

    test('returns the last roster entry when the roll lands just under 1', () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.999999);
        try {
            expect(mercenaryFactory.pickRandomRival()).toBe(RivalMercenaries.roster[RivalMercenaries.roster.length - 1]);
        } finally {
            randomSpy.mockRestore();
        }
    });
});

describe('rollRivalScenario', () => {
    test('rolls hard when Math.random() lands below SCENARIO_CHANCE.hard', () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
        try {
            expect(mercenaryFactory.rollRivalScenario()).toBe('hard');
        } finally {
            randomSpy.mockRestore();
        }
    });

    test('rolls medium in the middle band', () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(Rival.SCENARIO_CHANCE.hard + 0.01);
        try {
            expect(mercenaryFactory.rollRivalScenario()).toBe('medium');
        } finally {
            randomSpy.mockRestore();
        }
    });

    test('rolls easy for the remaining band', () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.999999);
        try {
            expect(mercenaryFactory.rollRivalScenario()).toBe('easy');
        } finally {
            randomSpy.mockRestore();
        }
    });
});

describe('pickTwoDistinctStatGrants', () => {
    test('excludes exactly one of the three TIER_II_GRANT tracks, granting the other two', () => {
        const user = baseUser({ passiveAmount: 1000000, bankCapacity: 10000000 });
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0); // excludeIndex 0 -> workMultiplierAmount excluded
        try {
            const result = mercenaryFactory.pickTwoDistinctStatGrants(user);
            expect(result).toHaveLength(2);
            expect(result.map(r => r.type)).toEqual(['passiveAmount', 'bankCapacity']);
        } finally {
            randomSpy.mockRestore();
        }
    });
});

describe('resolveGuaranteedStatBump', () => {
    test('easy grants exactly 1 track (TIER_I_GRANT pool)', () => {
        const user = baseUser();
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
        try {
            const result = mercenaryFactory.resolveGuaranteedStatBump(user, 'easy');
            expect(result).toHaveLength(1);
        } finally {
            randomSpy.mockRestore();
        }
    });

    test('medium grants exactly 2 distinct tracks (TIER_II_GRANT pool)', () => {
        const user = baseUser();
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
        try {
            const result = mercenaryFactory.resolveGuaranteedStatBump(user, 'medium');
            expect(result).toHaveLength(2);
        } finally {
            randomSpy.mockRestore();
        }
    });

    test('hard grants all 3 tracks (TIER_III_GRANT), matching Bounty Tier III shape', () => {
        const user = baseUser({ passiveAmount: 1000000, bankCapacity: 10000000 });
        const result = mercenaryFactory.resolveGuaranteedStatBump(user, 'hard');
        expect(result).toHaveLength(3);
        const types = result.map(r => r.type).sort();
        expect(types).toEqual(['bankCapacity', 'passiveAmount', 'workMultiplierAmount']);
    });
});

describe('resolveRivalConfrontation', () => {
    // Redesigned 2026-08-23, direct instruction: the player no longer picks a tier.
    // Call order: (1) rollRivalScenario's own roll, (2) the successChance roll (inside
    // getRandomFromInterval), (3) the win-check roll, (4) the rival-pick roll, then on a
    // WIN: (5) the reward variance roll, (6) resolveGuaranteedStatBump's own roll (skipped
    // entirely for 'hard', which is fully deterministic); on a LOSS: (5) the penalty
    // variance roll only.

    test('successChance is drawn from the low end of the rolled scenario\'s range on a 0 roll', async () => {
        const user = baseUser({ workMultiplierAmount: 90 });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.5)      // scenario roll -> easy (>= .40)
            .mockReturnValueOnce(0)        // successChance roll -> low end of the range
            .mockReturnValueOnce(0.999999) // win check fails
            .mockReturnValueOnce(0)        // rival pick
            .mockReturnValueOnce(0);       // penalty variance roll -> .8
        let result;
        try {
            result = await mercenaryFactory.resolveRivalConfrontation(user);
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.scenario).toBe('easy');
        expect(result.successChance).toBeCloseTo(Rival.SUCCESS_CHANCE_RANGE.easy[0]);
    });

    test('successChance is drawn from the high end of the rolled scenario\'s range on a near-1 roll', async () => {
        const user = baseUser({ workMultiplierAmount: 90 });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0)        // scenario roll -> hard (< .10)
            .mockReturnValueOnce(0.999999) // successChance roll -> high end of the range
            .mockReturnValueOnce(0)        // win check -> win
            .mockReturnValueOnce(0)        // rival pick
            .mockReturnValueOnce(0);       // reward variance roll -> .8 (hard's stat bump is deterministic, no roll needed)
        let result;
        try {
            result = await mercenaryFactory.resolveRivalConfrontation(user);
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.scenario).toBe('hard');
        expect(result.successChance).toBeCloseTo(Rival.SUCCESS_CHANCE_RANGE.hard[1]);
    });

    test('a hard-scenario win pays reward = round(rawBase * tierFactor * variance * rankMultiplier), and grants all 3 stat tracks', async () => {
        const user = baseUser({ workMultiplierAmount: 90 });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0)  // scenario roll -> hard
            .mockReturnValueOnce(0)  // successChance roll
            .mockReturnValueOnce(0)  // win check -> win
            .mockReturnValueOnce(0)  // rival pick
            .mockReturnValueOnce(0); // reward variance roll -> .8
        let result;
        try {
            result = await mercenaryFactory.resolveRivalConfrontation(user);
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.won).toBe(true);
        expect(result.scenario).toBe('hard');
        expect(result.rival).toBe(RivalMercenaries.roster[0]);
        const rawBase = Math.min(Rival.BASE_REWARD_PER_MULTIPLIER * 90, Rival.MAX_RIVAL_REWARD_BASE);
        const expectedReward = Math.round(rawBase * Rival.TIER_REWARD_FACTOR.hard * 0.8 * 1); // rank 1 multiplier is 1.00
        expect(result.rewardAmount).toBe(expectedReward);
        expect(result.penaltyAmount).toBe(0);
        expect(result.statBump).toHaveLength(3);
    });

    test('a maxed-rank win scales the reward by rankInfo.rewardMultiplier on top of the same base formula', async () => {
        const maxRank = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1];
        const user = baseUser({ workMultiplierAmount: 90, mercenaryBountyWinCount: maxRank.winsRequired });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0);
        let result;
        try {
            result = await mercenaryFactory.resolveRivalConfrontation(user);
        } finally {
            randomSpy.mockRestore();
        }
        const rawBase = Math.min(Rival.BASE_REWARD_PER_MULTIPLIER * 90, Rival.MAX_RIVAL_REWARD_BASE);
        const expectedReward = Math.round(rawBase * Rival.TIER_REWARD_FACTOR.hard * 0.8 * maxRank.rewardMultiplier);
        expect(result.rewardAmount).toBe(expectedReward);
    });

    test('rawBase is capped at MAX_RIVAL_REWARD_BASE for an extremely high workMultiplierAmount', async () => {
        const user = baseUser({ workMultiplierAmount: 100000 });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0)
            .mockReturnValueOnce(0);
        let result;
        try {
            result = await mercenaryFactory.resolveRivalConfrontation(user);
        } finally {
            randomSpy.mockRestore();
        }
        const expectedReward = Math.round(Rival.MAX_RIVAL_REWARD_BASE * Rival.TIER_REWARD_FACTOR.hard * 0.8 * 1);
        expect(result.rewardAmount).toBe(expectedReward);
    });

    test('a loss pays penalty = round(rawBase * tierFactor * 0.5 * variance), no rank multiplier, no stat bump, no reward', async () => {
        const user = baseUser({ workMultiplierAmount: 90 });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.5)      // scenario roll -> easy
            .mockReturnValueOnce(0)        // successChance roll
            .mockReturnValueOnce(0.999999) // win check fails
            .mockReturnValueOnce(0)        // rival pick
            .mockReturnValueOnce(0);       // penalty variance roll -> .8
        let result;
        try {
            result = await mercenaryFactory.resolveRivalConfrontation(user);
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.won).toBe(false);
        expect(result.rewardAmount).toBe(0);
        expect(result.statBump).toBeNull();
        const rawBase = Math.min(Rival.BASE_REWARD_PER_MULTIPLIER * 90, Rival.MAX_RIVAL_REWARD_BASE);
        const expectedPenalty = Math.round(rawBase * Rival.TIER_REWARD_FACTOR.easy * 0.5 * 0.8);
        expect(result.penaltyAmount).toBe(expectedPenalty);
    });

    // Structural regression for the roadmap's own flagged judgment call: rebirth progress
    // must have ZERO effect anywhere in Rival Bounty Hunters — success chance is a flat
    // range roll (never computes effectiveRaidPower/getLiveRebirthPercent), and the reward
    // formula scales off raw workMultiplierAmount only. Varying rebirthCount with every
    // other input pinned (including the Math.random() sequence) must produce byte-identical
    // results.
    test('rebirthCount has zero effect on success chance or reward — the formula never reads it', async () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.1);
        try {
            const noRebirthUser = baseUser({ workMultiplierAmount: 90, rebirthCount: 0 });
            const maxRebirthUser = baseUser({ workMultiplierAmount: 90, rebirthCount: 999 });
            const noRebirthResult = await mercenaryFactory.resolveRivalConfrontation(noRebirthUser);
            const maxRebirthResult = await mercenaryFactory.resolveRivalConfrontation(maxRebirthUser);
            expect(noRebirthResult.scenario).toBe(maxRebirthResult.scenario);
            expect(noRebirthResult.successChance).toBe(maxRebirthResult.successChance);
            expect(noRebirthResult.rewardAmount).toBe(maxRebirthResult.rewardAmount);
            expect(noRebirthResult.penaltyAmount).toBe(maxRebirthResult.penaltyAmount);
        } finally {
            randomSpy.mockRestore();
        }
    });

    // Regression coverage for Yukon's new rivalSuccessChanceFlat perk — direct instruction
    // to give Yukon some success-chance benefit on Rival fights too, not just Bounty/rob-npc.
    test('rivalSuccessChanceFlat (Yukon) adds on top of the rolled range', async () => {
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.5)      // scenario roll -> easy
            .mockReturnValueOnce(0)        // successChance roll -> low end of the range
            .mockReturnValueOnce(0.999999) // win check fails regardless
            .mockReturnValueOnce(0)        // rival pick
            .mockReturnValueOnce(0);       // penalty variance roll
        const userWithYukon = baseUser({
            workMultiplierAmount: 90,
            companions: { owned: [{ instanceId: 'yukon-a', id: 'yukon', workCount: 0 }], active: 'yukon-a', ownedCount: 1, mythicOwnedCount: 1 },
        });
        let result;
        try {
            result = await mercenaryFactory.resolveRivalConfrontation(userWithYukon);
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.scenario).toBe('easy');
        expect(result.successChance).toBeCloseTo(Rival.SUCCESS_CHANCE_RANGE.easy[0] + 0.05);
    });

    // Mercenary Rank's own success-chance bonus, added 2026-08-29 (direct instruction) —
    // see MercenaryRank.THRESHOLDS' own comment for the full derivation.
    test('a maxed-rank mercenary\'s successChance includes the rank bonus for whichever scenario rolled', async () => {
        const maxRank = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1];
        const user = baseUser({ workMultiplierAmount: 90, mercenaryBountyWinCount: maxRank.winsRequired });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0)        // scenario roll -> hard
            .mockReturnValueOnce(0)        // successChance roll -> low end of the range
            .mockReturnValueOnce(0.999999) // win check fails regardless
            .mockReturnValueOnce(0)        // rival pick
            .mockReturnValueOnce(0);       // penalty variance roll
        let result;
        try {
            result = await mercenaryFactory.resolveRivalConfrontation(user);
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.scenario).toBe('hard');
        expect(result.rankSuccessBonus).toBe(0.15);
        expect(result.successChance).toBeCloseTo(Rival.SUCCESS_CHANCE_RANGE.hard[0] + 0.15);
    });

    test('a Rank 1 mercenary gets no rank bonus at all — successChance is unaffected', async () => {
        const user = baseUser({ workMultiplierAmount: 90, mercenaryBountyWinCount: 0 });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.5)      // scenario roll -> easy
            .mockReturnValueOnce(0)        // successChance roll -> low end of the range
            .mockReturnValueOnce(0.999999) // win check fails
            .mockReturnValueOnce(0)        // rival pick
            .mockReturnValueOnce(0);       // penalty variance roll
        let result;
        try {
            result = await mercenaryFactory.resolveRivalConfrontation(user);
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.rankSuccessBonus).toBe(0);
        expect(result.successChance).toBeCloseTo(Rival.SUCCESS_CHANCE_RANGE.easy[0]);
    });

    test('rank bonus and Yukon\'s flat bonus stack additively', async () => {
        const maxRank = MercenaryRank.THRESHOLDS[MercenaryRank.THRESHOLDS.length - 1];
        const userWithYukonAndRank = baseUser({
            workMultiplierAmount: 90,
            mercenaryBountyWinCount: maxRank.winsRequired,
            companions: { owned: [{ instanceId: 'yukon-a', id: 'yukon', workCount: 0 }], active: 'yukon-a', ownedCount: 1, mythicOwnedCount: 1 },
        });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.5)      // scenario roll -> easy
            .mockReturnValueOnce(0)        // successChance roll -> low end of the range
            .mockReturnValueOnce(0.999999) // win check fails
            .mockReturnValueOnce(0)        // rival pick
            .mockReturnValueOnce(0);       // penalty variance roll
        let result;
        try {
            result = await mercenaryFactory.resolveRivalConfrontation(userWithYukonAndRank);
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.successChance).toBeCloseTo(Rival.SUCCESS_CHANCE_RANGE.easy[0] + 0.05 + 0.30);
    });
});

// World Boss's workMulti buff (2026-09-04, direct instruction) — was already live in
// /work's own effectiveMultiplier but missing from Bounty/Heist entirely, understating a
// mercenary's real odds/rewards whenever one was active. Deliberately excludes
// resolveRivalConfrontation, which never reads any live modifier at all by explicit design
// (see that function's own comment on rebirth/effectiveRaidPower being kept out on
// purpose) — Rival Bounty Hunters' formula is untouched here.
describe('World Boss workMulti buff', () => {
    const dynamoHandler = require('../dynamoHandler');

    afterEach(() => {
        // No global beforeEach/clearMocks in this file — reset explicitly so a "buff
        // live" mock never leaks into an unrelated test declared later.
        dynamoHandler.getActiveWorldBuff.mockReset();
        dynamoHandler.isWorldBuffLive.mockReset();
    });

    test('resolveBountyAttempt: raises effectiveBountyPower, and therefore successChance, for a mercenary not already at the success cap', async () => {
        const weakUser = baseUser({ workMultiplierAmount: 5 }); // 5 / Tier 1 difficulty 10 = .5, well under the .9 cap

        dynamoHandler.getActiveWorldBuff.mockResolvedValue(undefined);
        dynamoHandler.isWorldBuffLive.mockReturnValue(false);
        const withoutBuff = await mercenaryFactory.resolveBountyAttempt(weakUser, 'baby');

        dynamoHandler.getActiveWorldBuff.mockResolvedValue({ buffType: 'workMulti', value: 0.5, expiresAt: Date.now() + 1000 });
        dynamoHandler.isWorldBuffLive.mockImplementation((buff, type) => Boolean(buff && buff.buffType === type));
        const withBuff = await mercenaryFactory.resolveBountyAttempt(weakUser, 'baby');

        expect(withBuff.successChance).toBeGreaterThan(withoutBuff.successChance);
    });

    // 2026-09-21 rebalance flipped this assertion — a starch-flavored Bounty reward is now
    // the tier's own fixed starchReward (see Bounty.STARCH_REFERENCE_PRICE's own comment in
    // constants.js), so World Boss's workMulti buff no longer touches it at all, unlike the
    // successChance test above it (which still reads effectiveBountyPower, untouched by
    // this rebalance).
    test('resolveBountyAttempt: does not change a starch-flavored win reward', async () => {
        const user = baseUser({ workMultiplierAmount: 90 });
        const randomSequence = () => [0, 0.91, 0.5, 0.99, 0.99]; // win check, scenario -> starch, range roll, stat-reward miss, yukon miss

        dynamoHandler.getActiveWorldBuff.mockResolvedValue(undefined);
        dynamoHandler.isWorldBuffLive.mockReturnValue(false);
        let randomSpy = jest.spyOn(Math, 'random');
        randomSequence().forEach(v => randomSpy.mockImplementationOnce(() => v));
        const withoutBuff = await mercenaryFactory.resolveBountyAttempt(user, 'baby');
        randomSpy.mockRestore();

        dynamoHandler.getActiveWorldBuff.mockResolvedValue({ buffType: 'workMulti', value: 0.5, expiresAt: Date.now() + 1000 });
        dynamoHandler.isWorldBuffLive.mockImplementation((buff, type) => Boolean(buff && buff.buffType === type));
        randomSpy = jest.spyOn(Math, 'random');
        randomSequence().forEach(v => randomSpy.mockImplementationOnce(() => v));
        const withBuff = await mercenaryFactory.resolveBountyAttempt(user, 'baby');
        randomSpy.mockRestore();

        expect(withoutBuff.currency).toBe('starch');
        expect(withBuff.currency).toBe('starch');
        expect(withBuff.rewardAmount).toBe(withoutBuff.rewardAmount);
    });

    test('resolveNpcRob: raises the reward on a win', async () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0); // guarantees a hit, minimal multiplier roll

        dynamoHandler.getActiveWorldBuff.mockResolvedValue(undefined);
        dynamoHandler.isWorldBuffLive.mockReturnValue(false);
        const withoutBuff = await mercenaryFactory.resolveNpcRob(baseUser({ workMultiplierAmount: 1 }), 1000, 0, 'market_stall');

        dynamoHandler.getActiveWorldBuff.mockResolvedValue({ buffType: 'workMulti', value: 0.5, expiresAt: Date.now() + 1000 });
        dynamoHandler.isWorldBuffLive.mockImplementation((buff, type) => Boolean(buff && buff.buffType === type));
        const withBuff = await mercenaryFactory.resolveNpcRob(baseUser({ workMultiplierAmount: 1 }), 1000, 0, 'market_stall');

        randomSpy.mockRestore();
        expect(withBuff.won).toBe(true);
        expect(withoutBuff.won).toBe(true);
        expect(withBuff.amount).toBeGreaterThan(withoutBuff.amount);
    });
});

// The mercenary's own workMulti buff (2026-09-30, direct instruction: "have both buffs
// affect things like raids/bounties but NOT spud keep or tower") — previously workMulti
// only fed /work's own reward formula (workFactory.getGuildWorkMulti/getMercenaryWorkMulti);
// this is the first place it touches Bounty power. Read straight off userDetails.mercenaryBuff
// (a per-mercenary selection, not a DB-backed live buff), so unlike World Boss's block above
// there's no dynamoHandler mock to reset — only resolveBountyAttempt is covered, since
// resolveNpcRob/Heist and resolveRivalConfrontation weren't touched by this change.
describe('Mercenary workMulti buff', () => {
    test('resolveBountyAttempt: raises effectiveBountyPower, and therefore successChance, for a mercenary not already at the success cap', async () => {
        const weakUser = baseUser({ workMultiplierAmount: 5 }); // 5 / Tier 1 difficulty 10 = .5, well under the .9 cap

        const withoutBuff = await mercenaryFactory.resolveBountyAttempt(weakUser, 'baby');
        const withBuff = await mercenaryFactory.resolveBountyAttempt({ ...weakUser, mercenaryBuff: 'workMulti' }, 'baby');

        expect(withBuff.successChance).toBeGreaterThan(withoutBuff.successChance);
    });

    // Same reasoning as World Boss's own sibling test — Bounty reward is the tier's fixed
    // starchReward, architecturally independent of effectiveBountyPower, so this buff can
    // only ever move successChance, never reward size.
    test('resolveBountyAttempt: does not change a starch-flavored win reward', async () => {
        const user = baseUser({ workMultiplierAmount: 90 });
        const randomSequence = () => [0, 0.91, 0.5, 0.99, 0.99]; // win check, scenario -> starch, range roll, stat-reward miss, yukon miss

        let randomSpy = jest.spyOn(Math, 'random');
        randomSequence().forEach(v => randomSpy.mockImplementationOnce(() => v));
        const withoutBuff = await mercenaryFactory.resolveBountyAttempt(user, 'baby');
        randomSpy.mockRestore();

        randomSpy = jest.spyOn(Math, 'random');
        randomSequence().forEach(v => randomSpy.mockImplementationOnce(() => v));
        const withBuff = await mercenaryFactory.resolveBountyAttempt({ ...user, mercenaryBuff: 'workMulti' }, 'baby');
        randomSpy.mockRestore();

        expect(withoutBuff.currency).toBe('starch');
        expect(withBuff.currency).toBe('starch');
        expect(withBuff.rewardAmount).toBe(withoutBuff.rewardAmount);
    });
});

// Trading Post's Steadfast Draught (systems/trading-post.md) — same bucket as World Boss's
// workMulti buff above, read straight off userDetails.activePotion (no DB fetch).
describe('Trading Post workMulti potion', () => {
    const dynamoHandler = require('../dynamoHandler');

    afterEach(() => {
        dynamoHandler.isPotionLive.mockReset();
    });

    // 2026-09-21 rebalance flipped this assertion — same reasoning as the World Boss
    // describe block's own sibling test above: a starch-flavored Bounty reward is the
    // tier's own fixed starchReward now, so Steadfast Draught no longer touches it.
    test('resolveBountyAttempt: does not change a starch-flavored win reward', async () => {
        const user = baseUser({ workMultiplierAmount: 90 });
        const randomSequence = () => [0, 0.91, 0.5, 0.99, 0.99]; // win check, scenario -> starch, range roll, stat-reward miss, yukon miss

        dynamoHandler.isPotionLive.mockReturnValue(false);
        let randomSpy = jest.spyOn(Math, 'random');
        randomSequence().forEach(v => randomSpy.mockImplementationOnce(() => v));
        const withoutPotion = await mercenaryFactory.resolveBountyAttempt(user, 'baby');
        randomSpy.mockRestore();

        dynamoHandler.isPotionLive.mockImplementation((potion, type) => Boolean(potion && potion.effectType === type));
        randomSpy = jest.spyOn(Math, 'random');
        randomSequence().forEach(v => randomSpy.mockImplementationOnce(() => v));
        const withPotion = await mercenaryFactory.resolveBountyAttempt(
            baseUser({ workMultiplierAmount: 90, activePotion: { potionId: 'workDraught', effectType: 'workMulti', value: 0.5, expiresAt: Date.now() + 1000 } }),
            'baby'
        );
        randomSpy.mockRestore();

        expect(withoutPotion.currency).toBe('starch');
        expect(withPotion.currency).toBe('starch');
        expect(withPotion.rewardAmount).toBe(withoutPotion.rewardAmount);
    });

    test('resolveNpcRob: raises the reward on a win', async () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0); // guarantees a hit, minimal multiplier roll

        dynamoHandler.isPotionLive.mockReturnValue(false);
        const withoutPotion = await mercenaryFactory.resolveNpcRob(baseUser({ workMultiplierAmount: 1 }), 1000, 0, 'market_stall');

        dynamoHandler.isPotionLive.mockImplementation((potion, type) => Boolean(potion && potion.effectType === type));
        const withPotion = await mercenaryFactory.resolveNpcRob(
            baseUser({ workMultiplierAmount: 1, activePotion: { potionId: 'workDraught', effectType: 'workMulti', value: 0.5, expiresAt: Date.now() + 1000 } }),
            1000, 0, 'market_stall'
        );

        randomSpy.mockRestore();
        expect(withPotion.won).toBe(true);
        expect(withoutPotion.won).toBe(true);
        expect(withPotion.amount).toBeGreaterThan(withoutPotion.amount);
    });
});

// getMercenaryCooldownSkipSources (2026-09-05, direct instruction — "can we get all the
// user's skip chances for all the various mechanics somewhere") — the exact same
// source-gathering both takeBounty.js's runBountyAttempt and robNpc.js's runNpcRobAttempt
// roll against, extracted so /skip-chances can preview it without performing a roll.
describe('getMercenaryCooldownSkipSources', () => {
    const dynamoHandler = require('../dynamoHandler');

    test('reflects the current Mercenary Rank\'s cooldownReductionPercent with no Spud Keep buff live', async () => {
        dynamoHandler.getActiveSpudKeepCooldownBuff.mockResolvedValue(undefined);
        const userDetails = baseUser({ mercenaryBountyWinCount: 15 }); // Rank 2

        const sources = await mercenaryFactory.getMercenaryCooldownSkipSources(userDetails);

        const rankInfo = mercenaryFactory.getMercenaryRankInfo(15);
        expect(sources).toEqual([
            { key: 'mercenaryRank', chance: rankInfo.cooldownReductionPercent, label: `Rank ${rankInfo.rank}` },
            { key: 'spudKeep', chance: 0, label: 'Spud Keep' },
            { key: 'mercenaryBuff', chance: 0, label: 'Mercenary Buff' },
        ]);
    });

    // Mercenary Buff's bountyTimer category — a 3rd skip-chance source alongside
    // mercenaryRank/spudKeep above.
    test('a mercenary with the bountyTimer buff selected shows its own rank-scaled chance', async () => {
        dynamoHandler.getActiveSpudKeepCooldownBuff.mockResolvedValue(undefined);
        const { MercenaryBuffScaling } = require('../constants');
        const winsForRank3 = MercenaryRank.THRESHOLDS.find(t => t.rank === 3).winsRequired;
        const userDetails = baseUser({ mercenaryBountyWinCount: winsForRank3, mercenaryBuff: 'bountyTimer' });

        const sources = await mercenaryFactory.getMercenaryCooldownSkipSources(userDetails);

        expect(sources.find(s => s.key === 'mercenaryBuff')).toEqual({
            key: 'mercenaryBuff',
            chance: MercenaryBuffScaling.bountyTimer[2], // Rank 3, index 2
            label: 'Mercenary Buff',
        });
    });

    test('a mercenary with a DIFFERENT buff category selected shows a 0 chance for mercenaryBuff', async () => {
        dynamoHandler.getActiveSpudKeepCooldownBuff.mockResolvedValue(undefined);
        const userDetails = baseUser({ mercenaryBountyWinCount: 0, mercenaryBuff: 'robChance' });

        const sources = await mercenaryFactory.getMercenaryCooldownSkipSources(userDetails);

        expect(sources.find(s => s.key === 'mercenaryBuff')).toEqual({ key: 'mercenaryBuff', chance: 0, label: 'Mercenary Buff' });
    });

    test('a live Spud Keep cooldown buff held by this exact mercenary shows its own chance', async () => {
        dynamoHandler.getActiveSpudKeepCooldownBuff.mockResolvedValue({
            buffType: 'cooldownReduction', holderType: 'mercenary', value: 0.08, expiresAt: Date.now() + 60000,
        });
        const userDetails = baseUser({ mercenaryBountyWinCount: 0, isMercenary: true });

        const sources = await mercenaryFactory.getMercenaryCooldownSkipSources(userDetails);

        expect(sources.find(s => s.key === 'spudKeep')).toEqual({ key: 'spudKeep', chance: 0.08, label: 'Spud Keep' });
    });

    test('a live Spud Keep buff held by a DIFFERENT holder type never shows a chance for a non-mercenary', async () => {
        dynamoHandler.getActiveSpudKeepCooldownBuff.mockResolvedValue({
            buffType: 'cooldownReduction', holderType: 'mercenary', value: 0.08, expiresAt: Date.now() + 60000,
        });
        const userDetails = baseUser({ mercenaryBountyWinCount: 0, isMercenary: false });

        const sources = await mercenaryFactory.getMercenaryCooldownSkipSources(userDetails);

        expect(sources.find(s => s.key === 'spudKeep')).toEqual({ key: 'spudKeep', chance: 0, label: 'Spud Keep' });
    });
});

// Stat Bounty (2026-09-10, direct instruction — "Add a stat bounty for mercs... very
// similar to guild stat raids with 50% chance for .2 multi and costing 300k"). Deliberately
// does NOT test affordability here — that check lives in takeBounty.js, not this function
// (see resolveStatBounty's own comment on the responsibility split), so it's covered by
// takeBountyStatMode.test.js instead.
describe('resolveStatBounty', () => {
    test('a roll just under the flat 50% chance is a win and grants the full Bounty.STAT_BOUNTY_REWARD', async () => {
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.99) // Metal Potato Medley trigger MISS (>= 1% chance)
            .mockReturnValueOnce(Bounty.STAT_BOUNTY_SUCCESS_CHANCE - 0.0001) // win check
            .mockReturnValueOnce(0); // flavor index
        let result;
        try {
            result = await mercenaryFactory.resolveStatBounty(baseUser());
        } finally {
            randomSpy.mockRestore();
        }

        expect(result.mode).toBe('stat');
        expect(result.won).toBe(true);
        expect(result.successChance).toBe(Bounty.STAT_BOUNTY_SUCCESS_CHANCE);
        expect(result.cost).toBe(Bounty.STAT_BOUNTY_COST);
        expect(result.statGrantAmount).toBe(Bounty.STAT_BOUNTY_REWARD);
        expect(result.isMetalPotatoMedley).toBe(false);
        expect(result.flavor).toBeDefined();
        expect(result.flavor.win).toEqual(expect.any(String));
        expect(result.flavor.lose).toEqual(expect.any(String));
    });

    test('a roll at/above the flat 50% chance is a loss and grants no stat amount', async () => {
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.99) // Metal Potato Medley trigger MISS
            .mockReturnValueOnce(Bounty.STAT_BOUNTY_SUCCESS_CHANCE) // win check fails (Math.random() < chance is false at exactly chance)
            .mockReturnValueOnce(0); // flavor index
        let result;
        try {
            result = await mercenaryFactory.resolveStatBounty(baseUser());
        } finally {
            randomSpy.mockRestore();
        }

        expect(result.won).toBe(false);
        expect(result.statGrantAmount).toBe(0);
        expect(result.cost).toBe(Bounty.STAT_BOUNTY_COST);
    });

    test('never touches userDetails.potatoes — affordability is not this function\'s job', async () => {
        const user = baseUser({ potatoes: 0 });
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.99); // Medley MISS, then a loss
        let threw = false;
        try {
            await mercenaryFactory.resolveStatBounty(user);
        } catch {
            threw = true;
        } finally {
            randomSpy.mockRestore();
        }
        expect(threw).toBe(false);
        expect(user.potatoes).toBe(0);
    });
});

// Metal Potato Medley for Stat Bounty (2026-10-03, direct instruction) — same flat 1% roll
// as the regular ladder's own Medley, but reusing Bounty's own Band I numbers DOUBLED
// (never Band II/III — Stat Bounty has no tier concept to select a band from) and Guild
// Stat Raid's own power-ratio-capped-at-50% success formula instead of the flat 50% roll.
// See mercenaryFactory.resolveStatBounty's own comment for the full mechanic.
describe('resolveStatBounty Metal Potato Medley', () => {
    test('a hit reuses Band I doubled, difficulty 900 (45% of guild-derived 2000, solo rescale), capped at MAXIMUM_STAT_RAID_SUCCESS_RATE (not the flat 50% roll), and pays potatoes plus all three stat grants', async () => {
        const user = baseUser({ workMultiplierAmount: 90 }); // power=90 -> successChance = 90/900 = .1
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.005) // Metal Potato Medley trigger HIT (< 1%)
            .mockReturnValueOnce(0)     // win check: .1 > 0 -> win
            .mockReturnValueOnce(0.5);  // reward rangeRoll -> 1.0 (midpoint of .8-1.2)
        let result;
        try {
            result = await mercenaryFactory.resolveStatBounty(user);
        } finally {
            randomSpy.mockRestore();
        }

        expect(result.isMetalPotatoMedley).toBe(true);
        expect(result.won).toBe(true);
        expect(result.cost).toBe(0);
        expect(result.successChance).toBeCloseTo(Math.min(90 / 900, Raid.MAXIMUM_STAT_RAID_SUCCESS_RATE));
        expect(result.rewardAmount).toBe(Math.round(4500000 * 2 * 1.0 * 1.00)); // Band I reward (rescaled) doubled, rank 1 -> 1.00x
        expect(result.statReward).toEqual([
            { type: 'workMultiplierAmount', amount: 4.0 },
            { type: 'passiveAmount', amount: 2000000 },
            { type: 'bankCapacity', amount: 20000000 }
        ]);
    });

    test('success chance caps at MAXIMUM_STAT_RAID_SUCCESS_RATE (50%), never the regular ladder\'s own 95% cap, even at very high power', async () => {
        const user = baseUser({ workMultiplierAmount: 100000 }); // power/difficulty would exceed 1.0 uncapped
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.005) // Medley HIT
            .mockReturnValueOnce(0.49)  // just under the 50% cap -> win (would also pass under STAT_BOUNTY_SUCCESS_CHANCE's own 50%, so this alone doesn't prove the cap — see the exact-value assertion below)
            .mockReturnValueOnce(0.5);
        let result;
        try {
            result = await mercenaryFactory.resolveStatBounty(user);
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.successChance).toBe(Raid.MAXIMUM_STAT_RAID_SUCCESS_RATE);
    });

    test('a loss costs 0 potatoes, overriding the normal STAT_BOUNTY_COST entirely, and grants no stats', async () => {
        const user = baseUser({ workMultiplierAmount: 90 });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.005)     // Medley HIT
            .mockReturnValueOnce(0.999999); // win check fails
        let result;
        try {
            result = await mercenaryFactory.resolveStatBounty(user);
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.isMetalPotatoMedley).toBe(true);
        expect(result.won).toBe(false);
        expect(result.cost).toBe(0);
        expect(result.rewardAmount).toBe(0);
        expect(result.statReward).toBeNull();
    });

    test('a miss falls through to a completely normal Stat Bounty attempt (flat 50% roll, normal cost)', async () => {
        const user = baseUser({ workMultiplierAmount: 90 });
        const randomSpy = jest.spyOn(Math, 'random')
            .mockReturnValueOnce(0.5) // Medley MISS (>= 1%)
            .mockReturnValueOnce(0)   // win check vs the flat 50% chance
            .mockReturnValueOnce(0);  // flavor index
        let result;
        try {
            result = await mercenaryFactory.resolveStatBounty(user);
        } finally {
            randomSpy.mockRestore();
        }
        expect(result.isMetalPotatoMedley).toBe(false);
        expect(result.cost).toBe(Bounty.STAT_BOUNTY_COST);
        expect(result.won).toBe(true);
        expect(result.statGrantAmount).toBe(Bounty.STAT_BOUNTY_REWARD);
    });
});

// Regression (2026-10-24, player-reported): Medley's permanent grants are read straight off the Raid Metal King
// constants (one source), so the bounty and guild sides can't disagree and Band II can't pay less capacity than Band I.
describe('Bounty.METAL_POTATO_MEDLEY permanent grants mirror Raid.METAL_KING_* exactly', () => {
    const { Bounty } = require('../constants');
    const mirrors = { I: 'METAL_KING', II: 'ELITE_METAL_KING', III: 'LEGENDARY_METAL_KING' };
    test.each(Object.entries(mirrors))('band %s == Raid.%s_*', (band, prefix) => {
        expect(Bounty.METAL_POTATO_MEDLEY[band].multiplierReward).toBe(Raid[`${prefix}_MULTIPLIER_REWARD`]);
        expect(Bounty.METAL_POTATO_MEDLEY[band].passiveReward).toBe(Raid[`${prefix}_PASSIVE_REWARD`]);
        expect(Bounty.METAL_POTATO_MEDLEY[band].capacityReward).toBe(Raid[`${prefix}_CAPACITY_REWARD`]);
    });
    test('Medley potato reward stays 45% of the matching Raid Metal King reward in Band I; II/III carry the 2026-10-27 +25% bounty bump on top', () => {
        const { Bounty } = require('../constants');
        expect(Bounty.METAL_POTATO_MEDLEY.I.reward).toBe(Math.round(Raid.METAL_KING_REWARD * 0.45));
        expect(Bounty.METAL_POTATO_MEDLEY.II.reward).toBe(Math.round(Raid.ELITE_METAL_KING_REWARD * 0.45 * 1.25));
        expect(Bounty.METAL_POTATO_MEDLEY.III.reward).toBe(Math.round(Raid.LEGENDARY_METAL_KING_REWARD * 0.45 * 1.25));
    });
    test('bank capacity climbs I < II < III', () => {
        const caps = ['I', 'II', 'III'].map(b => Bounty.METAL_POTATO_MEDLEY[b].capacityReward);
        expect(caps).toEqual([10000000, 30000000, 60000000]);
    });
});

// 2026-12-17, direct instruction (a merc selling starches at a spike price out-earned the potato side of the same win by 2-3x at the
// top tiers): starch wins cut to a 10% chance, reference price 13,000 -> 21,000, and the starch quantity halved on top.
describe('Bounty starch retune (2026-12-17)', () => {
    const { BountyScenarios } = require('../constants');

    test('constants: 10% chance, 21,000 reference price, 0.5 quantity factor', () => {
        expect(Bounty.STARCH_CHANCE).toBe(0.10);
        expect(Bounty.STARCH_REFERENCE_PRICE).toBe(21000);
        expect(Bounty.STARCH_QUANTITY_FACTOR).toBe(0.5);
    });

    test('every tier\'s starchReward is derived from its potato reward by the two constants, with a floor of 1', () => {
        for (const tier of Bounty.TIERS) {
            const expected = Math.max(1, Math.round(tier.reward / Bounty.STARCH_REFERENCE_PRICE * Bounty.STARCH_QUANTITY_FACTOR));
            expect(tier.starchReward).toBe(expected);
        }
        expect(Bounty.TIERS[11].starchReward).toBe(734);
    });

    test('the new quantities are about 31% of the old (13,000 reference, no factor) counts at the top tiers', () => {
        for (const i of [8, 9, 10, 11]) {
            const tier = Bounty.TIERS[i];
            const oldCount = tier.reward / 13000;
            expect(tier.starchReward / oldCount).toBeGreaterThan(0.30);
            expect(tier.starchReward / oldCount).toBeLessThan(0.32);
        }
    });

    test.each(['I', 'II', 'III'])('band %s: the top 10% of the scenario roll is starch, the rest potato, picked uniformly within each', band => {
        const pool = BountyScenarios[band];
        const starch = pool.filter(s => s.currency === 'starch');
        const potato = pool.filter(s => s.currency !== 'starch');
        expect(starch.length).toBeGreaterThan(0);
        // Below the boundary: potato, and a roll of 0 keeps landing on the first potato scenario (as the old uniform pick did).
        expect(mercenaryFactory.pickBountyScenario(band, 0)).toBe(potato[0]);
        expect(mercenaryFactory.pickBountyScenario(band, 0.8999)).toBe(potato[potato.length - 1]);
        // At and above it: starch, across the whole starch list.
        expect(mercenaryFactory.pickBountyScenario(band, 0.9)).toBe(starch[0]);
        expect(mercenaryFactory.pickBountyScenario(band, 0.999999)).toBe(starch[starch.length - 1]);
        expect(mercenaryFactory.pickBountyScenario(band, 1)).toBe(starch[starch.length - 1]); // clamped
    });

    test('over many draws about 10% of scenarios are starch, regardless of how many starch scenarios a band carries', () => {
        let starchHits = 0;
        const N = 20000;
        for (let i = 0; i < N; i++) {
            if (mercenaryFactory.pickBountyScenario('III', (i + 0.5) / N).currency === 'starch') starchHits += 1;
        }
        expect(starchHits / N).toBeCloseTo(0.10, 2);
    });
});
