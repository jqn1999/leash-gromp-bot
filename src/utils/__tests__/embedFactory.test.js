// Regression coverage for a bug found from a player report ("something seems wrong with
// poison potato displaying"): createPoisonPotatoEmbed's non-immune branch referenced an
// undeclared `hitContext` variable — never assigned anywhere in the function — which threw
// a ReferenceError. Since work.js's Poison Potato scenario calls
// workFactory.handlePoisonPotato (which persists the loss/gain to the DB) BEFORE building
// this embed, the DB write already went through by the time the embed crashed — the player
// silently ate a real potato loss/lockout and never saw why. Fixed by actually declaring
// hitContext, mirroring the immune branch's own escalationContext pattern.
jest.mock('../dynamoHandler');
jest.mock('../companionFactory');
jest.mock('../rebirthFactory');
jest.mock('../guildBuffFactory');
jest.mock('../raidFactory');
jest.mock('../mercenaryFactory');
jest.mock('../shopFactory');

const { EmbedFactory } = require('../embedFactory');
const embedFactory = new EmbedFactory();

const poisonMob = { name: 'Poison Potato', description: 'A rotten potato.', thumbnailUrl: 'https://example.com/poison.png' };

describe('createPoisonPotatoEmbed', () => {
    test('non-immune hit does not throw, and shows the hit-number/reduction context', () => {
        const result = {
            potatoesGained: -500,
            immune: false,
            mitigationInfo: {
                reduction: 0.15,
                lockoutSeconds: 3600,
                hitNumberThisWeek: 2,
                milestoneJustReached: false,
                rebatePercent: null,
                escalationMultiplier: null,
            },
        };

        let embed;
        expect(() => {
            embed = embedFactory.createPoisonPotatoEmbed('User', 42, result, poisonMob);
        }).not.toThrow();

        const cooldownField = embed.data.fields.find(f => f.name === 'Cooldown:');
        expect(cooldownField.value).toContain('hit #2 this week');
        expect(cooldownField.value).toContain('15% softer');
    });

    // Immune to Venom's own benefit (2026-09-27) — a flat lockout regardless of this week's
    // hit count, so the usual reduction/hit-count phrasing shouldn't appear at all here.
    test('venomImmuneLockout shows the flat lockout and an Immune to Venom callout, not the reduction/hit-count phrasing', () => {
        const result = {
            potatoesGained: -500,
            immune: false,
            mitigationInfo: {
                reduction: 0.60,
                lockoutSeconds: 300,
                venomImmuneLockout: true,
                hitNumberThisWeek: 12,
                milestoneJustReached: false,
                rebatePercent: null,
                escalationMultiplier: null,
            },
        };

        const embed = embedFactory.createPoisonPotatoEmbed('User', 42, result, poisonMob);

        const cooldownField = embed.data.fields.find(f => f.name === 'Cooldown:');
        expect(cooldownField.value).toContain('Immune to Venom');
        expect(cooldownField.value).not.toContain('hit #12 this week');
        expect(cooldownField.value).not.toContain('softer');
    });

    test('first hit of the week (no reduction yet) does not throw', () => {
        const result = {
            potatoesGained: -500,
            immune: false,
            mitigationInfo: {
                reduction: 0,
                lockoutSeconds: 3600,
                hitNumberThisWeek: 1,
                milestoneJustReached: false,
                rebatePercent: null,
                escalationMultiplier: null,
            },
        };

        let embed;
        expect(() => {
            embed = embedFactory.createPoisonPotatoEmbed('User', 42, result, poisonMob);
        }).not.toThrow();

        const cooldownField = embed.data.fields.find(f => f.name === 'Cooldown:');
        expect(cooldownField.value).toContain('hit #1 this week');
        expect(cooldownField.value).not.toContain('softer');
    });

    test('immune (Guinea Pig) hit still does not throw', () => {
        const result = {
            potatoesGained: 200,
            immune: true,
            mitigationInfo: {
                reduction: 0,
                lockoutSeconds: 0,
                hitNumberThisWeek: 3,
                milestoneJustReached: false,
                rebatePercent: 0.5,
                escalationMultiplier: 1.2,
            },
        };

        expect(() => {
            embedFactory.createPoisonPotatoEmbed('User', 42, result, poisonMob);
        }).not.toThrow();
    });

    test('immune hit shows the mob\'s descriptionImmune text instead of its normal description when both are present', () => {
        const mobWithImmuneText = { ...poisonMob, descriptionImmune: 'Your pet eats it first.' };
        const result = {
            potatoesGained: 200,
            immune: true,
            mitigationInfo: {
                reduction: 0,
                lockoutSeconds: 0,
                hitNumberThisWeek: 1,
                milestoneJustReached: false,
                rebatePercent: 0.5,
                escalationMultiplier: 1,
            },
        };

        const embed = embedFactory.createPoisonPotatoEmbed('User', 42, result, mobWithImmuneText);
        expect(embed.data.description).toBe('Your pet eats it first.');
    });

    test('non-immune hit always shows the normal description, even if descriptionImmune is present', () => {
        const mobWithImmuneText = { ...poisonMob, descriptionImmune: 'Your pet eats it first.' };
        const result = {
            potatoesGained: -500,
            immune: false,
            mitigationInfo: {
                reduction: 0,
                lockoutSeconds: 3600,
                hitNumberThisWeek: 1,
                milestoneJustReached: false,
                rebatePercent: null,
                escalationMultiplier: null,
            },
        };

        const embed = embedFactory.createPoisonPotatoEmbed('User', 42, result, mobWithImmuneText);
        expect(embed.data.description).toBe(mobWithImmuneText.description);
    });

    // Second, achievement-only tier (2026-09-10) — layered on top of the pre-existing
    // 10-hit milestone callout, doesn't replace it.
    test('the 20-hit second-tier milestone shows its own callout field', () => {
        const result = {
            potatoesGained: -500,
            immune: false,
            mitigationInfo: {
                reduction: 0.90,
                lockoutSeconds: 360,
                hitNumberThisWeek: 20,
                milestoneJustReached: false,
                milestone20JustReached: true,
                rebatePercent: null,
                escalationMultiplier: null,
            },
        };

        const embed = embedFactory.createPoisonPotatoEmbed('User', 42, result, poisonMob);
        expect(embed.data.fields.find(f => f.name.includes('Immune to Venom'))).toBeDefined();
    });
});

// Mimic Slaying (2026-09-10, direct instruction: "add ability for mimics to die") adds a
// genuinely distinct kill outcome alongside the pre-existing always-a-loss embed — no prior
// test coverage existed for createMimicPotatoEmbed at all before this pass.
const mimicMob = { name: 'Mimic Potato', description: 'A very suspicious potato.', descriptionKilled: 'You got it first!', thumbnailUrl: 'https://example.com/mimic.png' };

describe('createMimicPotatoEmbed', () => {
    test('a loss shows Potatoes Lost and Bank Loss fields, and the normal description', () => {
        const result = {
            potatoesLost: -500,
            killedMimic: false,
            mitigationInfo: { reduction: 0.15, hitNumberThisWeek: 2, milestoneJustReached: false, milestone20JustReached: false },
        };

        const embed = embedFactory.createMimicPotatoEmbed('User', 42, result, mimicMob);

        expect(embed.data.description).toBe(mimicMob.description);
        const lostField = embed.data.fields.find(f => f.name === 'Potatoes Lost:');
        expect(lostField.value).toContain('500');
        const bankLossField = embed.data.fields.find(f => f.name === 'Bank Loss:');
        expect(bankLossField.value).toContain('hit #2 this week');
        expect(embed.data.fields.find(f => f.name.includes('Mimic Slain'))).toBeUndefined();
    });

    test('a kill shows Potatoes Gained (not Lost), no Bank Loss field, and the killed-flavor description', () => {
        const result = {
            potatoesLost: 0,
            killedMimic: true,
            hoardPayout: 4000,
            hoardRemaining: 16000,
            mitigationInfo: { reduction: 0, hitNumberThisWeek: 1, milestoneJustReached: false, milestone20JustReached: false },
        };

        const embed = embedFactory.createMimicPotatoEmbed('User', 42, result, mimicMob);

        expect(embed.data.description).toBe(mimicMob.descriptionKilled);
        expect(embed.data.fields.find(f => f.name === 'Potatoes Lost:')).toBeUndefined();
        expect(embed.data.fields.find(f => f.name === 'Bank Loss:')).toBeUndefined();
        const gainedField = embed.data.fields.find(f => f.name === 'Potatoes Gained:');
        expect(gainedField.value).toContain('4,000');
        const slainField = embed.data.fields.find(f => f.name.includes('Mimic Slain'));
        expect(slainField.value).toContain('16,000');
    });

    test('a kill falls back to the normal description if the mob has no descriptionKilled', () => {
        const mobWithoutKilledText = { name: 'Mimic Potato', description: 'A very suspicious potato.', thumbnailUrl: 'https://example.com/mimic.png' };
        const result = { potatoesLost: 0, killedMimic: true, hoardPayout: 0, hoardRemaining: 0, mitigationInfo: null };

        const embed = embedFactory.createMimicPotatoEmbed('User', 42, result, mobWithoutKilledText);

        expect(embed.data.description).toBe(mobWithoutKilledText.description);
    });

    test('the 10-hit milestone callout still shows on a kill (a kill still counts as an encounter)', () => {
        const result = {
            potatoesLost: 0,
            killedMimic: true,
            hoardPayout: 100,
            hoardRemaining: 900,
            mitigationInfo: { reduction: 0.90, hitNumberThisWeek: 10, milestoneJustReached: true, milestone20JustReached: false },
        };

        const embed = embedFactory.createMimicPotatoEmbed('User', 42, result, mimicMob);
        expect(embed.data.fields.find(f => f.name.includes('Mimic-Proofed'))).toBeDefined();
    });

    test('the 20-hit second-tier milestone callout shows on a loss', () => {
        const result = {
            potatoesLost: -100,
            killedMimic: false,
            mitigationInfo: { reduction: 0.90, hitNumberThisWeek: 20, milestoneJustReached: false, milestone20JustReached: true },
        };

        const embed = embedFactory.createMimicPotatoEmbed('User', 42, result, mimicMob);
        expect(embed.data.fields.find(f => f.name.includes("Mimic's Best Customer"))).toBeDefined();
    });
});

// buildCooldownSkipField (private, exercised via createWorkEmbed) now handles two sources
// for the same field: a companion id (string, original behavior) and Griseous's World Boss
// buff (an object, added 2026-08-29 — see dynamoHandler.calculateWorkTimerValue's own
// comment on why this reuses the existing field/parameter instead of a parallel one).
describe('buildCooldownSkipField (via createWorkEmbed)', () => {
    const mob = { name: 'Regular Potato', description: 'flavor text', thumbnailUrl: 'https://example.com/x.png' };

    test('a companion-triggered skip shows that companion\'s own flavor line', () => {
        const embed = embedFactory.createWorkEmbed('User', 10, 100, mob, 'fieldmouse');
        const field = embed.data.fields.find(f => f.name.includes('Fieldmouse'));
        expect(field).toBeDefined();
    });

    // 2026-11-03: a Yamimic-equipped player's skip hit is attributed to 'yamimic' (it mirrors the best
    // workCooldownSkipChance in the roster), which had no flavor entry, so /work threw on `flavor.emoji`.
    // Covers every companion that can be the skip source, so a new one can't reopen the gap.
    test('every companion that can carry or mirror a work cooldown skip builds its field without throwing', () => {
        const { Companions, MimicryCompanion } = require('../constants');
        const ids = Companions.filter(c => c.perks.some(p => p.type === 'workCooldownSkipChance')).map(c => c.id);
        expect(ids).toContain(MimicryCompanion.ID);
        for (const id of ids) {
            const embed = embedFactory.createWorkEmbed('User', 10, 100, mob, id);
            const name = Companions.find(c => c.id === id).name;
            expect(embed.data.fields.find(f => f.name.includes(name))).toBeDefined();
        }
    });

    test('an unknown skip-source companion id falls back to a plain line instead of crashing', () => {
        const embed = embedFactory.createWorkEmbed('User', 10, 100, mob, 'not_a_real_companion');
        expect(embed.data.fields.find(f => f.name.includes('Your companion'))).toBeDefined();
    });

    test('a World Boss buff-triggered skip shows a distinct blessing line naming the boss, not a companion', () => {
        const embed = embedFactory.createWorkEmbed('User', 10, 100, mob, { worldBuffBossName: 'Griseous, the Dragon Fruit' });
        const field = embed.data.fields.find(f => f.name.includes('Blessing'));
        expect(field).toBeDefined();
        expect(field.name).toContain('Griseous, the Dragon Fruit');
    });

    test('no skip at all adds neither field', () => {
        const embed = embedFactory.createWorkEmbed('User', 10, 100, mob, null);
        expect(embed.data.fields.find(f => f.name.includes('Blessing'))).toBeUndefined();
        expect(embed.data.fields.find(f => f.name.includes('Fieldmouse'))).toBeUndefined();
    });

    // 2026-09-05, player-reported: "the embeds no longer have a % cooldown reduction...
    // if it doesn't skip they should at least know what the chance was so its not
    // hidden" — a miss (no cooldownSkippedByCompanion) with a real nonzero chance now
    // shows that % instead of silently saying nothing.
    test('a miss with a real chance to skip shows the % that was rolled', () => {
        const embed = embedFactory.createWorkEmbed('User', 10, 100, mob, null, 0, null, 0.25);
        const field = embed.data.fields.find(f => f.name.includes('Cooldown Skip Chance'));
        expect(field).toBeDefined();
        expect(field.value).toContain('25%');
    });

    test('a hit shows only its own flavor field, not also the % that led to it', () => {
        const embed = embedFactory.createWorkEmbed('User', 10, 100, mob, 'fieldmouse', 0, null, 0.25);
        expect(embed.data.fields.find(f => f.name.includes('Cooldown Skip Chance'))).toBeUndefined();
        expect(embed.data.fields.find(f => f.name.includes('Fieldmouse'))).toBeDefined();
    });

    test('a miss with zero chance (nothing was even in play) shows no field at all', () => {
        const embed = embedFactory.createWorkEmbed('User', 10, 100, mob, null, 0, null, 0);
        expect(embed.data.fields.find(f => f.name.includes('Cooldown Skip Chance'))).toBeUndefined();
    });

    // Mercenary Buff's own source branch (systems/mercenary-bounties.md#mercenary-buff) —
    // shared by both /work's workTimer category and Bounty's bountyTimer category.
    test('a Mercenary Buff-triggered skip shows its own dedicated flavor line', () => {
        const embed = embedFactory.createWorkEmbed('User', 10, 100, mob, { source: 'mercenaryBuff' });
        const field = embed.data.fields.find(f => f.name.includes('Mercenary Buff'));
        expect(field).toBeDefined();
    });
});

// Mercenary Buff (systems/mercenary-bounties.md#mercenary-buff) — createUserEmbed's new
// field directly below the existing Mercenary Rank field, shown only when isMercenary.
describe('createUserEmbed Mercenary Buff field', () => {
    function mercUserDetails(overrides = {}) {
        return {
            rebirthCount: 0,
            companions: { ownedCount: 0, owned: [], active: null },
            guildId: 0,
            isMercenary: true,
            mercenaryBuff: null,
            mercenaryBuffSwitchTimer: 0,
            mercenaryBountyWinCount: 0,
            potatoes: 0,
            bankStored: 0,
            starches: 0,
            workMultiplierAmount: 1,
            passiveAmount: 0,
            bankCapacity: 50000,
            maxStarches: 250,
            workCount: 0,
            loginStreak: 0,
            records: {},
            totalEarnings: 0,
            totalLosses: 0,
            sweetPotatoBuffs: { workMultiplierAmount: 0, passiveAmount: 0, bankCapacity: 0 },
            regrades: {
                workMulti: { regradeAmount: 0, failStack: 0 },
                passiveAmount: { regradeAmount: 0, failStack: 0 },
                bankCapacity: { regradeAmount: 0, failStack: 0 }
            },
            ...overrides
        };
    }

    beforeEach(() => {
        const dynamoHandler = require('../dynamoHandler');
        const rebirthFactory = require('../rebirthFactory');
        const companionFactory = require('../companionFactory');
        const mercenaryFactory = require('../mercenaryFactory');
        dynamoHandler.getActiveWorldBuff.mockResolvedValue(undefined);
        rebirthFactory.getLiveRebirthPercent.mockReturnValue(0);
        companionFactory.getActivePerkValue.mockReturnValue(0);
        companionFactory.getActiveCompanion.mockReturnValue(null);
        mercenaryFactory.getMercenaryRankInfo.mockImplementation((wins) => ({
            rank: 1, rewardMultiplier: 1.00, cooldownReductionPercent: 0, winsToNextRank: 15
        }));
    });

    test('shows "None yet" when no buff has been picked', async () => {
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', mercUserDetails(), 0);
        const field = embed.data.fields.find(f => f.name === 'Mercenary Buff:');
        expect(field).toBeDefined();
        expect(field.value).toContain('None yet');
        expect(field.value).toContain('/set-mercenary-buff');
    });

    test('shows the active buff\'s label and the next-switch-available timestamp when one is picked', async () => {
        const switchTimer = 1000000;
        const { MercenaryBuff } = require('../constants');
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', mercUserDetails({
            mercenaryBuff: 'workMulti', mercenaryBuffSwitchTimer: switchTimer,
        }), 0);
        const field = embed.data.fields.find(f => f.name === 'Mercenary Buff:');
        expect(field).toBeDefined();
        expect(field.value).toContain('effective work multiplier');
        const expectedTimestamp = Math.floor((switchTimer + MercenaryBuff.SWITCH_COOLDOWN_SECONDS * 1000) / 1000);
        expect(field.value).toContain(`<t:${expectedTimestamp}:R>`);
    });

    test('omits the field entirely for a non-mercenary', async () => {
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', mercUserDetails({ isMercenary: false }), 0);
        expect(embed.data.fields.find(f => f.name === 'Mercenary Buff:')).toBeUndefined();
    });

    // Bug fix, 2026-09-12 (player report: the Mercenary Buff's work-multi bonus wasn't
    // showing up on /profile or /user-stats). The "Mercenary Buff:" field above always
    // printed the right label — this is the field that was actually missing the bonus:
    // "Current Work Multiplier:" silently excluded it from its live total, so a mercenary
    // who picked workMulti saw their buff listed as active but the number right above it
    // never moved. Rank 1's own workMulti scale is 6% (MercenaryBuffScaling.workMulti[0],
    // rescaled 2026-09-19 to match GuildBuffScaling's own Level 1 value — was 2% before).
    test('"Current Work Multiplier:" reflects an active workMulti Mercenary Buff', async () => {
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', mercUserDetails({
            mercenaryBuff: 'workMulti', workMultiplierAmount: 1,
        }), 0);
        const field = embed.data.fields.find(f => f.name === 'Current Work Multiplier:');
        expect(field.value).toBe('1.06x (+0.06x)');
    });

    test('"Current Work Multiplier:" is untouched when the Mercenary Buff is a different category', async () => {
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', mercUserDetails({
            mercenaryBuff: 'robChance', workMultiplierAmount: 1,
        }), 0);
        const field = embed.data.fields.find(f => f.name === 'Current Work Multiplier:');
        expect(field.value).toBe('1.00x');
    });

    // Negative net live bonus (2026-10-11, player-reported: equipping Prospector — workMultiplierPercent
    // -8%..-19% — changed nothing on /profile for a player with no other live bonus). The label used to
    // require a strictly POSITIVE net bonus, so the penalty /work really applies was invisible.
    test('"Current Work Multiplier:" shows a net-negative live bonus (e.g. Prospector) instead of hiding it', async () => {
        const companionFactory = require('../companionFactory');
        companionFactory.getActivePerkValue.mockImplementation((_, perk) => (perk === 'workMultiplierPercent' ? -0.1 : 0));
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', mercUserDetails({
            workMultiplierAmount: 100,
        }), 0);
        const field = embed.data.fields.find(f => f.name === 'Current Work Multiplier:');
        expect(field.value).toBe('90.00x (-10.00x)');
    });

    test('createUserStatsEmbed\'s Live figure also shows a net-negative live bonus', async () => {
        const companionFactory = require('../companionFactory');
        companionFactory.getActivePerkValue.mockImplementation((_, perk) => (perk === 'workMultiplierPercent' ? -0.1 : 0));
        const embed = await embedFactory.createUserStatsEmbed('user-1', 'Player', 'hash', mercUserDetails({
            workMultiplierAmount: 100,
        }));
        const field = embed.data.fields.find(f => f.name.includes('Current Work Multiplier Upgrade'));
        expect(field.value).toContain('Live: 90.00x (-10.00x');
    });

    test('a zero net live bonus still shows the plain stored number with no "(+0.00x)" noise', async () => {
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', mercUserDetails({ workMultiplierAmount: 100 }), 0);
        const field = embed.data.fields.find(f => f.name === 'Current Work Multiplier:');
        expect(field.value).toBe('100.00x');
    });

    test('createUserStatsEmbed\'s Live work-multiplier figure also reflects an active workMulti Mercenary Buff', async () => {
        const embed = await embedFactory.createUserStatsEmbed('user-1', 'Player', 'hash', mercUserDetails({
            mercenaryBuff: 'workMulti', workMultiplierAmount: 1,
        }));
        const field = embed.data.fields.find(f => f.name.includes('Current Work Multiplier Upgrade'));
        expect(field.value).toContain('Live: 1.06x (+0.06x guild/mercenary/companion/rebirth/world buff/potion)');
    });
});

// Titles (systems/titles.md, section 8) — createUserEmbed's new "Title:" field, directly
// below "Active Companion:" on page 1. Cosmetic display only — no unlock re-check happens
// here, the field just renders whatever equippedTitle already holds.
describe('createUserEmbed Title field', () => {
    function userDetailsFixture(overrides = {}) {
        return {
            rebirthCount: 0,
            companions: { ownedCount: 0, owned: [], active: null },
            guildId: 0,
            isMercenary: false,
            equippedTitle: null,
            potatoes: 0,
            bankStored: 0,
            starches: 0,
            workMultiplierAmount: 1,
            passiveAmount: 0,
            bankCapacity: 50000,
            maxStarches: 250,
            workCount: 0,
            loginStreak: 0,
            records: {},
            totalEarnings: 0,
            totalLosses: 0,
            sweetPotatoBuffs: { workMultiplierAmount: 0, passiveAmount: 0, bankCapacity: 0 },
            regrades: {
                workMulti: { regradeAmount: 0, failStack: 0 },
                passiveAmount: { regradeAmount: 0, failStack: 0 },
                bankCapacity: { regradeAmount: 0, failStack: 0 }
            },
            ...overrides
        };
    }

    beforeEach(() => {
        const dynamoHandler = require('../dynamoHandler');
        const rebirthFactory = require('../rebirthFactory');
        const companionFactory = require('../companionFactory');
        dynamoHandler.getActiveWorldBuff.mockResolvedValue(undefined);
        rebirthFactory.getLiveRebirthPercent.mockReturnValue(0);
        companionFactory.getActivePerkValue.mockReturnValue(0);
        companionFactory.getActiveCompanion.mockReturnValue(null);
    });

    test('shows a hint to run /titles or /set-title when no title is equipped', async () => {
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', userDetailsFixture(), 0);
        const field = embed.data.fields.find(f => f.name === 'Title:');
        expect(field).toBeDefined();
        expect(field.value).toContain('/titles');
        expect(field.value).toContain('/set-title');
    });

    test('shows the equipped title\'s label and description when one is set', async () => {
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', userDetailsFixture({
            equippedTitle: 'reborn_spud',
        }), 0);
        const field = embed.data.fields.find(f => f.name === 'Title:');
        expect(field).toBeDefined();
        expect(field.value).toContain('the Reborn');
        expect(field.value).toContain('Shed one life\'s harvest to plant the next.');
    });

    test('the Title field sits directly under Active Companion', async () => {
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', userDetailsFixture(), 0);
        const names = embed.data.fields.map(f => f.name);
        const companionIndex = names.indexOf('Active Companion:');
        expect(names[companionIndex + 1]).toBe('Title:');
    });

    // Trading Post (systems/trading-post.md, 2026-09-21 direct instruction) — createUserEmbed's
    // new "Active Potion:" field, directly below "Title:". Before this, a potion's effect was
    // only ever visible as a folded-in number on the Work Multiplier/Passive Income lines —
    // no way to see AT A GLANCE whether one was even active without running /trading-post.
    describe('Active Potion field', () => {
        test('shows a hint to run /trading-post when no potion is active', async () => {
            const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', userDetailsFixture(), 0);
            const field = embed.data.fields.find(f => f.name === 'Active Potion:');
            expect(field).toBeDefined();
            expect(field.value).toContain('/trading-post');
        });

        test('shows the active potion\'s name and expiry when one is live', async () => {
            const expiresAt = Date.now() + 3600 * 1000;
            const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', userDetailsFixture({
                activePotion: { potionId: 'workDraught', effectType: 'workMulti', value: 0.08, expiresAt },
            }), 0);
            const field = embed.data.fields.find(f => f.name === 'Active Potion:');
            expect(field.value).toContain('Steadfast Draught');
            expect(field.value).toContain(`<t:${Math.floor(expiresAt / 1000)}:R>`);
        });

        test('an EXPIRED potion reads identically to no potion at all', async () => {
            const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', userDetailsFixture({
                activePotion: { potionId: 'workDraught', effectType: 'workMulti', value: 0.08, expiresAt: Date.now() - 1000 },
            }), 0);
            const field = embed.data.fields.find(f => f.name === 'Active Potion:');
            expect(field.value).toContain('/trading-post');
        });

        test('the Active Potion field sits directly under Title', async () => {
            const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', userDetailsFixture(), 0);
            const names = embed.data.fields.map(f => f.name);
            const titleIndex = names.indexOf('Title:');
            expect(names[titleIndex + 1]).toBe('Active Potion:');
        });
    });
});

// createWorldResultEmbed's server-wide buff announcement (systems/raids-and-world-events.md#server-wide-buff).
describe('createWorldResultEmbed world-buff announcement', () => {
    const mob = { name: 'Griseous, the Dragon Fruit', description: 'flavor text', thumbnailUrl: 'https://example.com/x.png' };

    test('a win with a granted buff announces it, including the numeric value', () => {
        const worldBuff = { bossName: mob.name, buffType: 'cooldownSkip', value: 0.05 };
        const embed = embedFactory.createWorldResultEmbed([], 0, mob, 0.5, 'Win!', 1, 500000, 5000000, worldBuff, true);
        const field = embed.data.fields.find(f => f.name.includes('Server-Wide Blessing'));
        expect(field).toBeDefined();
        expect(field.value).toContain('5%');
    });

    test('a win with a null worldBuff (defensive fallback — every boss grants one today) shows the explicit no-blessing line, not a missing field', () => {
        const embed = embedFactory.createWorldResultEmbed([], 0, mob, 0.5, 'Win!', 1, 500000, 5000000, null, true);
        const field = embed.data.fields.find(f => f.name.includes('Server-Wide Blessing'));
        expect(field).toBeDefined();
        expect(field.value).toContain('rests easy');
    });

    test('a loss never shows a buff-announcement field at all', () => {
        const embed = embedFactory.createWorldResultEmbed([], 0, mob, 0.5, 'Loss!', null, null, null, null, false);
        const field = embed.data.fields.find(f => f.name.includes('Server-Wide Blessing'));
        expect(field).toBeUndefined();
    });
});

// Titles (systems/titles.md, "more places titles show up" pass, 2026-09-27) —
// worldFactory.js's startWorldBoss enriches each raidListByMulti entry with equippedTitle
// (already fetched for the power calc) before this embed is built.
describe('createWorldResultEmbed Titles in the Members In Raid field', () => {
    const mob = { name: 'Griseous, the Dragon Fruit', description: 'flavor text', thumbnailUrl: 'https://example.com/x.png' };

    test('a member with an equipped title shows it inline after their username', () => {
        const raidList = [{ id: 'u1', username: 'Raider', raidShare: 1, equippedTitle: 'reborn_spud' }];
        const embed = embedFactory.createWorldResultEmbed(raidList, 1000, mob, 0.5, 'Win!');
        const field = embed.data.fields.find(f => f.name === 'Members In Raid:');
        expect(field.value).toContain('Raider, the Reborn');
    });

    test('a member with no equipped title shows just their username, unchanged', () => {
        const raidList = [{ id: 'u1', username: 'Raider', raidShare: 1, equippedTitle: null }];
        const embed = embedFactory.createWorldResultEmbed(raidList, 1000, mob, 0.5, 'Win!');
        const field = embed.data.fields.find(f => f.name === 'Members In Raid:');
        expect(field.value).toBe('Raider - 1,000 potatoes gained\n');
    });
});

// Mercenary Rank's Rival success bonus (2026-08-29) — surfaced explicitly on both the
// post-fight result embed and the pre-fight /notoriety preview, since the whole point was
// making rank's contribution to a Rival fight actually felt.
describe('createRivalConfrontationResultEmbed rank bonus display', () => {
    const rival = { name: 'Turnipbeard, the Rusted Ronin', winFlavor: 'You win.', loseFlavor: 'You lose.' };

    test('shows the Mercenary Rank Bonus field when rankSuccessBonus > 0', () => {
        const result = {
            scenario: 'hard', won: true, successChance: 0.30, rankSuccessBonus: 0.10, rival,
            rankInfo: { rank: 6, rewardMultiplier: 1.75 }, rewardAmount: 1000, penaltyAmount: 0, statBump: null,
        };
        const embed = embedFactory.createRivalConfrontationResultEmbed('User', result, 15);
        const field = embed.data.fields.find(f => f.name.includes('Mercenary Rank Bonus'));
        expect(field).toBeDefined();
        expect(field.value).toContain('+10%');
        expect(field.value).toContain('Rank 6');
    });

    test('omits the field entirely at Rank 1 (rankSuccessBonus is 0)', () => {
        const result = {
            scenario: 'easy', won: false, successChance: 0.45, rankSuccessBonus: 0, rival,
            rankInfo: { rank: 1, rewardMultiplier: 1.00 }, rewardAmount: 0, penaltyAmount: 500, statBump: null,
        };
        const embed = embedFactory.createRivalConfrontationResultEmbed('User', result, 0);
        expect(embed.data.fields.find(f => f.name.includes('Mercenary Rank Bonus'))).toBeUndefined();
    });

    test('Notoriety field shows the actual post-fight count, not a hardcoded "Reset to 0"', () => {
        const result = {
            scenario: 'hard', won: true, successChance: 0.30, rankSuccessBonus: 0.10, rival,
            rankInfo: { rank: 6, rewardMultiplier: 1.75 }, rewardAmount: 1000, penaltyAmount: 0, statBump: null,
        };
        // Confrontation subtracts the flat threshold rather than zeroing it out — any
        // overflow past the threshold carries into the next cycle (see confrontRival.js).
        const embed = embedFactory.createRivalConfrontationResultEmbed('User', result, 7);
        const field = embed.data.fields.find(f => f.name === 'Notoriety:');
        expect(field.value).not.toContain('Reset to 0');
        expect(field.value).toContain('7');
    });
});

// Mercenary Rank's cooldownReductionPercent is now a chance to skip the cooldown entirely
// (2026-09-05 cooldown-skip overhaul), surfaced only when a skip actually happened this call
// via the shared cooldownSkipSource param/buildCooldownSkipField, same as every other
// converted cooldown — replacing the old deterministic "-X%" display.
// Bounty mode label in the result embed's title (2026-10-12): Regular is the unmarked default,
// every other mode names itself.
describe('createBountyResultEmbed mode label', () => {
    const scenario = { name: 'a rival gang', winFlavor: 'You win.', loseFlavor: 'You lose.', currency: 'potato' };
    const result = (mode, tier) => ({
        tier, mode, won: true, successChance: 0.5, scenario,
        rankInfo: { rank: 1, rewardMultiplier: 1.00, cooldownReductionPercent: 0 },
        currency: 'potato', rewardAmount: 5000, penaltyAmount: 0, statReward: null,
    });

    test.each([
        ['regular', 2, ' — Tier 2', ['(Elite Bounty)', '(Legendary Bounty)', '(Baby Bounty)']],
        ['elite', 6, '(Elite Bounty)', ['(Legendary Bounty)', '(Baby Bounty)']],
        ['legendary', 10, '(Legendary Bounty)', ['(Elite Bounty)', '(Baby Bounty)']],
        ['baby', 1, '(Baby Bounty)', ['(Elite Bounty)', '(Legendary Bounty)']],
    ])('%s mode title', (mode, tier, expected, unexpected) => {
        const title = embedFactory.createBountyResultEmbed('User', result(mode, tier)).data.title;
        expect(title).toContain(expected);
        for (const u of unexpected) expect(title).not.toContain(u);
    });
});

describe('createBountyResultEmbed cooldown skip display', () => {
    const scenario = { name: 'a rival gang', winFlavor: 'You win.', loseFlavor: 'You lose.', currency: 'potato' };

    test('shows the cooldown skip field when a skip happened', () => {
        const result = {
            tier: 5, mode: 'regular', won: true, successChance: 0.5, scenario,
            rankInfo: { rank: 6, rewardMultiplier: 1.75, cooldownReductionPercent: 0.30 },
            currency: 'potato', rewardAmount: 5000, penaltyAmount: 0, statReward: null,
        };
        const cooldownSkipSource = { source: 'mercenaryRank', label: 'Rank 6' };
        const embed = embedFactory.createBountyResultEmbed('User', result, null, undefined, 0, 0, null, cooldownSkipSource);
        const field = embed.data.fields.find(f => f.name.includes('Rank 6'));
        expect(field).toBeDefined();
    });

    test('omits the field when no skip happened, even at Rank 6', () => {
        const result = {
            tier: 5, mode: 'regular', won: true, successChance: 0.5, scenario,
            rankInfo: { rank: 6, rewardMultiplier: 1.75, cooldownReductionPercent: 0.30 },
            currency: 'potato', rewardAmount: 5000, penaltyAmount: 0, statReward: null,
        };
        const embed = embedFactory.createBountyResultEmbed('User', result);
        expect(embed.data.fields.find(f => f.name.includes('Rank 6'))).toBeUndefined();
    });

    test('omits the field on a loss (a skip can never be rolled on a loss)', () => {
        const result = {
            tier: 5, mode: 'regular', won: false, successChance: 0.5, scenario,
            rankInfo: { rank: 6, rewardMultiplier: 1.75, cooldownReductionPercent: 0.30 },
            currency: 'potato', rewardAmount: 0, penaltyAmount: 1000, statReward: null,
        };
        const embed = embedFactory.createBountyResultEmbed('User', result);
        expect(embed.data.fields.find(f => f.name.includes('Rank 6'))).toBeUndefined();
    });

    // 2026-09-05, player-reported: a win that rolled for the skip and missed should still
    // show the % chance that was actually rolled, not leave the player wondering.
    test('a win whose skip roll missed shows the % chance that was rolled', () => {
        const result = {
            tier: 5, mode: 'regular', won: true, successChance: 0.5, scenario,
            rankInfo: { rank: 6, rewardMultiplier: 1.75, cooldownReductionPercent: 0.30 },
            currency: 'potato', rewardAmount: 5000, penaltyAmount: 0, statReward: null,
        };
        const embed = embedFactory.createBountyResultEmbed('User', result, null, undefined, 0, 0, null, null, 0.30);
        const field = embed.data.fields.find(f => f.name.includes('Cooldown Skip Chance'));
        expect(field).toBeDefined();
        expect(field.value).toContain('30%');
    });

    // Mercenary Buff's bountyTimer category — a 3rd skip source alongside mercenaryRank/
    // spudKeep, reusing the SAME buildCooldownSkipField branch /work's workTimer category
    // added (systems/mercenary-bounties.md#mercenary-buff).
    test('shows the Mercenary Buff field when THAT source won the skip', () => {
        const result = {
            tier: 5, mode: 'regular', won: true, successChance: 0.5, scenario,
            rankInfo: { rank: 1, rewardMultiplier: 1.00, cooldownReductionPercent: 0 },
            currency: 'potato', rewardAmount: 5000, penaltyAmount: 0, statReward: null,
        };
        const cooldownSkipSource = { source: 'mercenaryBuff' };
        const embed = embedFactory.createBountyResultEmbed('User', result, null, undefined, 0, 0, null, cooldownSkipSource);
        const field = embed.data.fields.find(f => f.name.includes('Mercenary Buff'));
        expect(field).toBeDefined();
    });
});

// Rival Bounty Hunters "ready now" note (2026-09-13, direct instruction: "have guild raids
// and bounties/rob-npc give an extra note section on the embed when the rival event is
// ready so players know they should do it") — readyNotoriety is a new trailing optional
// param, default null.
describe('createBountyResultEmbed Rival Bounty Hunter (readyNotoriety) note', () => {
    const { Rival } = require('../constants');
    const scenario = { name: 'a rival gang', winFlavor: 'You win.', loseFlavor: 'You lose.', currency: 'potato' };

    test('shows the note when Rank 2+ and readyNotoriety is at or above CONFRONTATION_THRESHOLD', () => {
        const result = {
            tier: 5, mode: 'regular', won: true, successChance: 0.5, scenario,
            rankInfo: { rank: 2, rewardMultiplier: 1.15, cooldownReductionPercent: 0.06 },
            currency: 'potato', rewardAmount: 5000, penaltyAmount: 0, statReward: null,
        };
        const embed = embedFactory.createBountyResultEmbed('User', result, null, undefined, 0, 0, null, null, 0, Rival.CONFRONTATION_THRESHOLD);
        const field = embed.data.fields.find(f => f.name.includes('Rival Bounty Hunter'));
        expect(field).toBeDefined();
        expect(field.value).toContain('/confront-rival');
    });

    test('omits the note below Rank 2, even with enough Notoriety', () => {
        const result = {
            tier: 5, mode: 'regular', won: true, successChance: 0.5, scenario,
            rankInfo: { rank: 1, rewardMultiplier: 1.00, cooldownReductionPercent: 0 },
            currency: 'potato', rewardAmount: 5000, penaltyAmount: 0, statReward: null,
        };
        const embed = embedFactory.createBountyResultEmbed('User', result, null, undefined, 0, 0, null, null, 0, Rival.CONFRONTATION_THRESHOLD);
        expect(embed.data.fields.find(f => f.name.includes('Rival Bounty Hunter'))).toBeUndefined();
    });

    test('omits the note when readyNotoriety is below CONFRONTATION_THRESHOLD', () => {
        const result = {
            tier: 5, mode: 'regular', won: true, successChance: 0.5, scenario,
            rankInfo: { rank: 6, rewardMultiplier: 2.35, cooldownReductionPercent: 0.38 },
            currency: 'potato', rewardAmount: 5000, penaltyAmount: 0, statReward: null,
        };
        const embed = embedFactory.createBountyResultEmbed('User', result, null, undefined, 0, 0, null, null, 0, Rival.CONFRONTATION_THRESHOLD - 1);
        expect(embed.data.fields.find(f => f.name.includes('Rival Bounty Hunter'))).toBeUndefined();
    });

    test('omits the note when readyNotoriety is not passed (defaults to null, e.g. a loss)', () => {
        const result = {
            tier: 5, mode: 'regular', won: false, successChance: 0.5, scenario,
            rankInfo: { rank: 6, rewardMultiplier: 2.35, cooldownReductionPercent: 0.38 },
            currency: 'potato', rewardAmount: 0, penaltyAmount: 1000, statReward: null,
        };
        const embed = embedFactory.createBountyResultEmbed('User', result);
        expect(embed.data.fields.find(f => f.name.includes('Rival Bounty Hunter'))).toBeUndefined();
    });
});

describe('createRobNpcResultEmbed cooldown skip display', () => {
    const tier = { key: 'market_stall', label: 'Market Stall' };

    test('shows the cooldown skip field when a skip happened', () => {
        const result = {
            won: true, successChance: 0.8, amount: 5000,
            rankInfo: { rank: 6, rewardMultiplier: 1.75, cooldownReductionPercent: 0.30 },
            penaltyAmount: 0, statReward: null,
        };
        const cooldownSkipSource = { source: 'mercenaryRank', label: 'Rank 6' };
        const embed = embedFactory.createRobNpcResultEmbed('User', result, tier, 0, null, cooldownSkipSource);
        const field = embed.data.fields.find(f => f.name.includes('Rank 6'));
        expect(field).toBeDefined();
    });

    test('omits the field on a loss even at Rank 6', () => {
        const result = {
            won: false, successChance: 0.8, amount: 0,
            rankInfo: { rank: 6, rewardMultiplier: 1.75, cooldownReductionPercent: 0.30 },
            penaltyAmount: 2500, statReward: null,
        };
        const embed = embedFactory.createRobNpcResultEmbed('User', result, tier);
        expect(embed.data.fields.find(f => f.name.includes('Rank 6'))).toBeUndefined();
    });

    // 2026-09-05, player-reported: a win that rolled for the skip and missed should still
    // show the % chance that was actually rolled.
    test('a win whose skip roll missed shows the % chance that was rolled', () => {
        const result = {
            won: true, successChance: 0.8, amount: 5000,
            rankInfo: { rank: 6, rewardMultiplier: 1.75, cooldownReductionPercent: 0.30 },
            penaltyAmount: 0, statReward: null,
        };
        const embed = embedFactory.createRobNpcResultEmbed('User', result, tier, 0, null, null, 0.30);
        const field = embed.data.fields.find(f => f.name.includes('Cooldown Skip Chance'));
        expect(field).toBeDefined();
        expect(field.value).toContain('30%');
    });
});

// Rival Bounty Hunters "ready now" note (2026-09-13, direct instruction) — see
// createBountyResultEmbed's own identical describe block above.
describe('createRobNpcResultEmbed Rival Bounty Hunter (readyNotoriety) note', () => {
    const { Rival } = require('../constants');
    const tier = { key: 'market_stall', label: 'Market Stall' };

    test('shows the note when Rank 2+ and readyNotoriety is at or above CONFRONTATION_THRESHOLD', () => {
        const result = {
            won: true, successChance: 0.8, amount: 5000,
            rankInfo: { rank: 2, rewardMultiplier: 1.15, cooldownReductionPercent: 0.06 },
            penaltyAmount: 0, statReward: null,
        };
        const embed = embedFactory.createRobNpcResultEmbed('User', result, tier, 0, null, null, 0, Rival.CONFRONTATION_THRESHOLD);
        const field = embed.data.fields.find(f => f.name.includes('Rival Bounty Hunter'));
        expect(field).toBeDefined();
        expect(field.value).toContain('/confront-rival');
    });

    test('omits the note below Rank 2, even with enough Notoriety', () => {
        const result = {
            won: true, successChance: 0.8, amount: 5000,
            rankInfo: { rank: 1, rewardMultiplier: 1.00, cooldownReductionPercent: 0 },
            penaltyAmount: 0, statReward: null,
        };
        const embed = embedFactory.createRobNpcResultEmbed('User', result, tier, 0, null, null, 0, Rival.CONFRONTATION_THRESHOLD);
        expect(embed.data.fields.find(f => f.name.includes('Rival Bounty Hunter'))).toBeUndefined();
    });

    test('omits the note when readyNotoriety is not passed (defaults to null, e.g. a whiff)', () => {
        const result = {
            won: false, successChance: 0.8, amount: 0,
            rankInfo: { rank: 6, rewardMultiplier: 1.75, cooldownReductionPercent: 0.30 },
            penaltyAmount: 2500, statReward: null,
        };
        const embed = embedFactory.createRobNpcResultEmbed('User', result, tier);
        expect(embed.data.fields.find(f => f.name.includes('Rival Bounty Hunter'))).toBeUndefined();
    });
});

describe('createBountyBoardEmbed cooldown bonus preview', () => {
    const weightedTiers = [{ mode: 'regular', label: 'Regular Bounty', weightedTiers: [{ tier: 1, weight: 1, successChance: 0.9, reward: 26000, penalty: -26000 }] }];

    test('shows the cooldown skip chance in the rank line at Rank 6', () => {
        const rankInfo = { rank: 6, rewardMultiplier: 1.75, winsToNextRank: null, cooldownReductionPercent: 0.30 };
        const embed = embedFactory.createBountyBoardEmbed('User', rankInfo, weightedTiers, 0);
        expect(embed.data.description).toContain('30% chance to skip cooldown on a win');
    });

    test('omits the cooldown bonus text at Rank 1', () => {
        const rankInfo = { rank: 1, rewardMultiplier: 1.00, winsToNextRank: 15, cooldownReductionPercent: 0 };
        const embed = embedFactory.createBountyBoardEmbed('User', rankInfo, weightedTiers, 0);
        expect(embed.data.description).not.toContain('cooldown on a win');
    });
});

// Bounty modes (2026-10-12): the board shows one field per Regular/Elite/Legendary mode.
describe('createBountyBoardEmbed — Regular/Elite/Legendary sections', () => {
    const rankInfo = { rank: 1, rewardMultiplier: 1.00, winsToNextRank: 15, cooldownReductionPercent: 0 };
    const mk = (mode, label, tiers) => ({
        mode, label,
        weightedTiers: tiers.map((tier, i) => ({ tier, weight: 0.25, successChance: 0.5, reward: 1000 * tier, penalty: -500 * tier })),
    });
    const bountyModes = [
        mk('regular', 'Regular Bounty', [1, 2, 3, 4]),
        mk('elite', 'Elite Bounty', [5, 6, 7, 8]),
        mk('legendary', 'Legendary Bounty', [9, 10, 11, 12]),
    ];

    test('one field per mode, each naming its tier range and listing only its own 4 tiers', () => {
        const embed = embedFactory.createBountyBoardEmbed('User', rankInfo, bountyModes, 0);
        const names = embed.data.fields.map(f => f.name);
        expect(names[0]).toContain('Regular Bounty — tiers 1-4');
        expect(names[1]).toContain('Elite Bounty — tiers 5-8');
        expect(names[2]).toContain('Legendary Bounty — tiers 9-12');
        expect(embed.data.fields[1].value.split('\n')).toHaveLength(4);
        expect(embed.data.fields[1].value).toContain('Tier 5:');
        expect(embed.data.fields[1].value).not.toContain('Tier 4:');
        expect(embed.data.fields[2].value).toContain('Tier 12:');
    });

    test('keeps the Baby and Stat sections, and Baby points at Tier 1', () => {
        const embed = embedFactory.createBountyBoardEmbed('User', rankInfo, bountyModes, 0);
        const baby = embed.data.fields.find(f => f.name === 'Baby Bounty:');
        expect(baby.value).toContain('Tier 1');
        expect(embed.data.fields.some(f => f.name === 'Stat Bounty:')).toBe(true);
    });

    test('the Medley field explains which band each mode uses', () => {
        const medleyBands = ['I', 'II', 'III'].map(band => ({ band, successChance: 0.1, reward: 1, multiplierReward: 1, passiveReward: 1, capacityReward: 1 }));
        const embed = embedFactory.createBountyBoardEmbed('User', rankInfo, bountyModes, 0, medleyBands);
        const medley = embed.data.fields.find(f => f.name.startsWith('Metal Potato Medley'));
        expect(medley.name).toContain('Regular/Elite/Legendary');
        expect(medley.name).toContain('Band I on Regular, II on Elite, III on Legendary');
    });

    test('every field value stays under Discord\'s 1,024-char limit even with 9-digit rewards', () => {
        const big = bountyModes.map(m => ({ ...m, weightedTiers: m.weightedTiers.map(t => ({ ...t, reward: 987654321, penalty: -987654321 })) }));
        const embed = embedFactory.createBountyBoardEmbed('User', rankInfo, big, 0);
        for (const f of embed.data.fields) expect(f.value.length).toBeLessThanOrEqual(1024);
    });
});

describe('createNotorietyEmbed Rival success bonus preview', () => {
    test('shows the per-scenario bonus for the current rank', () => {
        const rankInfo = { rank: 6, rewardMultiplier: 1.75, rivalSuccessBonus: { easy: 0.20, medium: 0.15, hard: 0.10 } };
        const embed = embedFactory.createNotorietyEmbed('User', 15, 20, rankInfo, true, 3);
        const field = embed.data.fields.find(f => f.name.includes('Rival Success Bonus'));
        expect(field).toBeDefined();
        expect(field.value).toBe('+20% Easy / +15% Medium / +10% Hard');
    });

    test('shows all-zero bonuses at Rank 1 rather than omitting the field', () => {
        const rankInfo = { rank: 1, rewardMultiplier: 1.00, rivalSuccessBonus: { easy: 0, medium: 0, hard: 0 } };
        const embed = embedFactory.createNotorietyEmbed('User', 0, 20, rankInfo, false, 0);
        const field = embed.data.fields.find(f => f.name.includes('Rival Success Bonus'));
        expect(field).toBeDefined();
        expect(field.value).toBe('+0% Easy / +0% Medium / +0% Hard');
    });
});

// Starch.SELL_TAX_PERCENT (2026-08-30) — shown explicitly on a sell, omitted on a buy
// (buyStarch.js's own call site never passes taxAmount, defaulting to 0).
describe('createBuyOrSellStarchEmbed Kingdom Tax display', () => {
    test('shows the Kingdom Tax field when taxAmount is nonzero', () => {
        const embed = embedFactory.createBuyOrSellStarchEmbed('User', 'u1', null, 100000, 50, 'sell', 100, 950, 90250, 4750);
        const field = embed.data.fields.find(f => f.name.includes('Kingdom Tax'));
        expect(field).toBeDefined();
        expect(field.value).toContain('4,750');
        expect(field.value).toContain('5%');
    });

    test('omits the Kingdom Tax field on a buy (no taxAmount passed)', () => {
        const embed = embedFactory.createBuyOrSellStarchEmbed('User', 'u1', null, 100000, 50, 'buy', 100, 950, 95000);
        expect(embed.data.fields.find(f => f.name.includes('Kingdom Tax'))).toBeUndefined();
    });
});

// /current-spud-keep pagination (2026-08-30) — mirrors /current-world-raid's own
// Previous/Next shape rather than a hard-capped "+N more" line, since this command is
// checked live/repeatedly and a busy server's entrant list can run past one embed's worth.
describe('createSpudKeepStatusEmbed pagination', () => {
    function basePreview(entrants) {
        return {
            currentBuff: null,
            spudKeep: { potPotatoes: 0, lastResolvedAt: null },
            entrants,
            attackerBonusPercent: 0,
            consecutiveHoldCycles: 0,
        };
    }

    test('shows the full entrant list and no page line when called without pagination params', () => {
        const entrants = [{ type: 'guild', name: 'Guild A', isHolder: false, chancePercent: 0.5, roster: [] }];
        const embed = embedFactory.createSpudKeepStatusEmbed(basePreview(entrants));
        expect(embed.data.description).not.toContain('Page');
        expect(embed.data.fields.some(f => f.name.includes('Guild A'))).toBe(true);
    });

    test('shows only the given page slice and a Page X / Y line when paginated', () => {
        const fullList = [
            { type: 'guild', name: 'Guild A', isHolder: false, chancePercent: 0.5, roster: [] },
            { type: 'guild', name: 'Guild B', isHolder: false, chancePercent: 0.5, roster: [] },
        ];
        const pageSlice = [fullList[1]]; // simulates page 2 of 2 (Guild B only)
        const embed = embedFactory.createSpudKeepStatusEmbed(basePreview(fullList), pageSlice, 1, 2);

        expect(embed.data.description).toContain('Page 2 / 2');
        expect(embed.data.fields.some(f => f.name.includes('Guild B'))).toBe(true);
        expect(embed.data.fields.some(f => f.name.includes('Guild A'))).toBe(false);
    });
});

// Holder buff compounding display (2026-08-31) — shows the LIVE current value (already
// computed off consecutiveHoldCycles at grant time), not the flat base constant.
describe('createSpudKeepStatusEmbed Holder Buffs field', () => {
    test('shows the base range when unclaimed (no live buff to read a current value from)', () => {
        // Base rate briefly cut 8% -> 4% (2026-09-30, alongside widening 5 steps -> 10), then
        // reverted back to 8% the same day alongside the 5-step revert — max (40%) untouched
        // throughout — see SpudKeep.PASSIVE_BUFF_VALUE's own comment.
        const preview = { currentBuff: null, cooldownBuff: null, spudKeep: {}, entrants: [], attackerBonusPercent: 0, consecutiveHoldCycles: 0 };
        const embed = embedFactory.createSpudKeepStatusEmbed(preview);
        const field = embed.data.fields.find(f => f.name === 'Holder Buffs:');
        expect(field.value).toContain('+8%');
        expect(field.value).toContain('-8%');
        expect(field.value).toContain('40%');
    });

    test('shows the CURRENT compounded value while held, not the flat base', () => {
        const preview = {
            currentBuff: { holderType: 'guild', holderName: 'Guild A', expiresAt: Date.now() + 100000, value: 0.32 },
            cooldownBuff: { value: 0.24 },
            spudKeep: {},
            entrants: [],
            attackerBonusPercent: 0,
            consecutiveHoldCycles: 3,
        };
        const embed = embedFactory.createSpudKeepStatusEmbed(preview);
        const field = embed.data.fields.find(f => f.name === 'Holder Buffs:');
        expect(field.value).toContain('+32%');
        expect(field.value).toContain('-24%');
        expect(field.value).not.toContain('+8%');
    });
});

// Player-level roster listing (2026-08-31, direct instruction: "add a way to see players
// enrolled in the spud keep battle in the page 2 and onwards") — entrant fields only ever
// show a roster COUNT per guild/Merc Faction, never the actual usernames.
describe('createSpudKeepRosterEmbed', () => {
    function basePreview() {
        return {
            currentBuff: null,
            entrants: [
                { type: 'guild', name: 'Guild A', roster: [{ id: '1', username: 'Alice' }, { id: '2', username: 'Bob' }] },
                { type: 'mercenary', name: 'The Merc Faction', roster: [{ id: '3', username: 'Carol' }] },
            ],
            consecutiveHoldCycles: 0,
        };
    }

    test('lists each player with which entrant they belong to', () => {
        const preview = basePreview();
        const pageRows = [
            { username: 'Alice', entrantName: 'Guild A', entrantType: 'guild' },
            { username: 'Bob', entrantName: 'Guild A', entrantType: 'guild' },
            { username: 'Carol', entrantName: 'The Merc Faction', entrantType: 'mercenary' },
        ];
        const embed = embedFactory.createSpudKeepRosterEmbed(preview, pageRows, 0, 1);
        const field = embed.data.fields.find(f => f.name.includes('Enrolled Players'));
        expect(field.name).toContain('3 total');
        expect(field.value).toContain('Alice — 🏰 Guild A');
        expect(field.value).toContain('Bob — 🏰 Guild A');
        expect(field.value).toContain('Carol — ⚔️ The Merc Faction');
    });

    test('shows a Page X / Y line when paginated, and only that page\'s rows', () => {
        const preview = basePreview();
        const pageRows = [{ username: 'Carol', entrantName: 'The Merc Faction', entrantType: 'mercenary' }];
        const embed = embedFactory.createSpudKeepRosterEmbed(preview, pageRows, 1, 2);
        expect(embed.data.description).toContain('Page 2 / 2');
        const field = embed.data.fields.find(f => f.name.includes('Enrolled Players'));
        expect(field.value).toContain('Carol');
        expect(field.value).not.toContain('Alice');
    });

    test('shows a fallback line when the page has no rows (empty cycle)', () => {
        const embed = embedFactory.createSpudKeepRosterEmbed({ currentBuff: null, entrants: [], consecutiveHoldCycles: 0 }, [], 0, 1);
        const field = embed.data.fields.find(f => f.name.includes('Enrolled Players'));
        expect(field.value).toContain('No players enrolled');
    });

    // Power contribution per player (2026-09-27, direct instruction: "include how much
    // power each player is adding to the total for their guild / to mercs").
    test('shows each player\'s own power contribution and rank-decay weight when present', () => {
        const preview = basePreview();
        const pageRows = [
            { username: 'Alice', entrantName: 'Guild A', entrantType: 'guild', contribution: { power: 100, weight: 1.0, contribution: 100 } },
            { username: 'Bob', entrantName: 'Guild A', entrantType: 'guild', contribution: { power: 40, weight: 0.25, contribution: 10 } },
        ];
        const embed = embedFactory.createSpudKeepRosterEmbed(preview, pageRows, 0, 1);
        const field = embed.data.fields.find(f => f.name.includes('Enrolled Players'));
        expect(field.value).toContain('Alice — 🏰 Guild A — adding **100.00** power (100% of their own 100.00)');
        expect(field.value).toContain('Bob — 🏰 Guild A — adding **10.00** power (25% of their own 40.00)');
    });

    test('a null contribution (no matching memberContributions entry) falls back to the plain line, not a crash', () => {
        const preview = basePreview();
        const pageRows = [{ username: 'Alice', entrantName: 'Guild A', entrantType: 'guild', contribution: null }];
        const embed = embedFactory.createSpudKeepRosterEmbed(preview, pageRows, 0, 1);
        const field = embed.data.fields.find(f => f.name.includes('Enrolled Players'));
        expect(field.value).toBe('Alice — 🏰 Guild A');
    });
});

// Per-player pot payout breakdown (2026-08-30, direct instruction: "a per player amount
// line", plus the switch from an even split to a workMultiplierAmount-weighted one).
describe('createSpudKeepResultEmbed payout breakdown', () => {
    function baseResult(overrides = {}) {
        return {
            winner: { type: 'guild', id: 'g1', name: 'Guild A' },
            holderChanged: false,
            consecutiveHoldCycles: 1,
            expiresAt: Date.now() + 100000,
            passiveBuffValue: 0.06,
            cooldownBuffValue: 0.08,
            attackerBonusPercent: 0.06,
            entrants: [],
            potPotatoesPaid: 0,
            potForfeited: false,
            outgoingHolderName: null,
            payoutShares: [],
            ...overrides,
        };
    }

    test('lists each player and their own share, sorted by amount descending', () => {
        const result = baseResult({
            potPotatoesPaid: 1000, outgoingHolderName: 'Guild A',
            payoutShares: [{ id: 'a', username: 'Alice', amount: 250 }, { id: 'b', username: 'Bob', amount: 750 }]
        });
        const embed = embedFactory.createSpudKeepResultEmbed(result);
        const field = embed.data.fields.find(f => f.name.includes('Payout Breakdown'));
        expect(field).toBeDefined();
        expect(field.value.indexOf('Bob')).toBeLessThan(field.value.indexOf('Alice'));
        expect(field.value).toContain('Bob: 750 potatoes');
        expect(field.value).toContain('Alice: 250 potatoes');
    });

    test('omits the breakdown field entirely when nothing was paid out', () => {
        const embed = embedFactory.createSpudKeepResultEmbed(baseResult());
        expect(embed.data.fields.find(f => f.name.includes('Payout Breakdown'))).toBeUndefined();
    });

    // Pagination follow-up (2026-08-30, direct instruction: "show 5 players and paginate
    // if more than 5 players") — 5/page instead of the old char-limit truncation.
    test('shows only 5 players per page and no "Page X / Y" suffix when 5 or fewer total', () => {
        const payoutShares = Array.from({ length: 5 }, (_, i) => ({ id: `u${i}`, username: `Player${i}`, amount: 100 - i }));
        const result = baseResult({ potPotatoesPaid: 1000, outgoingHolderName: 'Guild A', payoutShares });
        const embed = embedFactory.createSpudKeepResultEmbed(result);
        const field = embed.data.fields.find(f => f.name.includes('Payout Breakdown'));
        expect(field.name).not.toContain('Page');
        expect(field.value.split('\n').length).toBe(5);
    });

    test('paginates a roster over 5 players — page 0 shows the top 5, later pages the rest, with a Page X / Y label', () => {
        const payoutShares = Array.from({ length: 12 }, (_, i) => ({ id: `u${i}`, username: `Player${i}`, amount: 100 - i }));
        const result = baseResult({ potPotatoesPaid: 1000, outgoingHolderName: 'Guild A', payoutShares });

        const page0 = embedFactory.createSpudKeepResultEmbed(result, 0);
        const field0 = page0.data.fields.find(f => f.name.includes('Payout Breakdown'));
        expect(field0.name).toContain('Page 1 / 3');
        expect(field0.value.split('\n').length).toBe(5);
        expect(field0.value).toContain('Player0');
        expect(field0.value).not.toContain('Player5');

        const page2 = embedFactory.createSpudKeepResultEmbed(result, 2);
        const field2 = page2.data.fields.find(f => f.name.includes('Payout Breakdown'));
        expect(field2.name).toContain('Page 3 / 3');
        expect(field2.value.split('\n').length).toBe(2); // 12 shares, 5+5+2
        expect(field2.value).toContain('Player10');
        expect(field2.value).toContain('Player11');
    });

    test('getSpudKeepPayoutPageCount matches the field\'s own paging math, and is 1 for a skipped cycle', () => {
        const payoutShares = Array.from({ length: 12 }, (_, i) => ({ id: `u${i}`, username: `Player${i}`, amount: 1 }));
        expect(embedFactory.getSpudKeepPayoutPageCount({ payoutShares })).toBe(3);
        expect(embedFactory.getSpudKeepPayoutPageCount({ payoutShares: [] })).toBe(1);
        expect(embedFactory.getSpudKeepPayoutPageCount({ payoutShares: undefined })).toBe(1);
    });

    // Regression (live production crash, reported from the 4am cron): resolveCycle's own
    // returned `entrants` shape used to drop `roster` entirely, keeping only a
    // mercenary-only summary (mercFactionN/mercSignedUpCount/mercCountedCount). This never
    // crashed /current-spud-keep (which reads buildEntrantPreview's entrants — always
    // includes `roster`), only the 4am resolution announcement, which reads
    // resolveCycle's trimmed copy — and only once at least one GUILD entrant was actually
    // present, since formatSpudKeepEntrantValue's mercenary branch never touches `.roster`
    // at all. Every prior test above used `entrants: []`, so this path went completely
    // unexercised.
    test('a guild entrant with a roster does not crash formatSpudKeepEntrantValue\'s "N live raiders" line', () => {
        const result = baseResult({
            entrants: [{
                type: 'guild', id: 'g1', name: 'Guild A', power: 100, effectivePower: 100,
                chancePercent: 1, isHolder: true,
                breakdown: { teamPower: 90, headcountBonus: 0.1, effectivePower: 100 },
                roster: [{ id: 'u1', username: 'Alice' }, { id: 'u2', username: 'Bob' }],
            }],
        });

        let embed;
        expect(() => { embed = embedFactory.createSpudKeepResultEmbed(result); }).not.toThrow();

        const field = embed.data.fields.find(f => f.name.includes('Guild A'));
        expect(field).toBeDefined();
        expect(field.value).toContain('2 live raiders');
    });

    test('a mercenary entrant (no roster needed by its own display branch) still does not crash', () => {
        const result = baseResult({
            entrants: [{
                type: 'mercenary', id: null, name: 'The Merc Faction', power: 50, effectivePower: 50,
                chancePercent: 1, isHolder: false,
                breakdown: { teamPower: 50, headcountBonus: 0, effectivePower: 50 },
                roster: [{ id: 'u3', username: 'Carol' }],
                mercFactionN: 5, mercSignedUpCount: 3, mercCountedCount: 1,
            }],
        });

        let embed;
        expect(() => { embed = embedFactory.createSpudKeepResultEmbed(result); }).not.toThrow();

        const field = embed.data.fields.find(f => f.name.includes('Merc Faction'));
        expect(field.value).toContain('N=5');
    });
});

describe('createPotatoCollectionPreviewEmbed', () => {
    test('shows the per-source breakdown and total', () => {
        const embed = embedFactory.createPotatoCollectionPreviewEmbed('User', 500, 250);
        expect(embed.data.description).toContain('750');
        expect(embed.data.description).toContain('500');
        expect(embed.data.description).toContain('250');
    });

    test('omits a source line when that source has nothing pending', () => {
        const embed = embedFactory.createPotatoCollectionPreviewEmbed('User', 500, 0);
        expect(embed.data.description).not.toContain('Tater Tower');
    });
});

describe('createPotatoCollectionCollectedEmbed', () => {
    test('shows the collected amount', () => {
        const embed = embedFactory.createPotatoCollectionCollectedEmbed('User', 12345);
        expect(embed.data.description).toContain('12,345');
    });
});

// Mercenary Leaderboard (2026-08-31) — mirrors createGuildLeaderboardEmbed's own per-entry
// shape (medal rank label, name, a derived readout, a count). mercenaryFactory is
// jest-mocked at the top of this file, so getMercenaryRankInfo's return is stubbed here.
describe('createMercenaryLeaderboardEmbed', () => {
    const mercenaryFactory = require('../mercenaryFactory');

    beforeEach(() => {
        mercenaryFactory.getMercenaryRankInfo.mockImplementation((wins) => ({
            rank: wins >= 50 ? 3 : 1,
            rewardMultiplier: wins >= 50 ? 1.35 : 1.00,
            rivalSuccessBonus: { easy: 0, medium: 0, hard: 0 },
            cooldownReductionPercent: 0,
            winsToNextRank: null,
        }));
    });

    const mercs = [
        { userId: 'u1', username: 'TopMerc', mercenaryBountyWinCount: 60, isMercenary: true },
        { userId: 'u2', username: 'MidMerc', mercenaryBountyWinCount: 20, isMercenary: true },
    ];

    test('shows a medal-ranked entry per mercenary with their win count', () => {
        const embed = embedFactory.createMercenaryLeaderboardEmbed(mercs, -1);
        const first = embed.data.fields[0];
        expect(first.name).toContain('🥇');
        expect(first.name).toContain('TopMerc');
        expect(first.value).toContain('60');
        expect(first.value).toContain('Rank 3');
    });

    test('tags a retired mercenary (isMercenary: false) with "(Retired)"', () => {
        const retiredMercs = [{ userId: 'u1', username: 'OldChamp', mercenaryBountyWinCount: 40, isMercenary: false }];
        const embed = embedFactory.createMercenaryLeaderboardEmbed(retiredMercs, -1);
        expect(embed.data.fields[0].name).toContain('(Retired)');
    });

    test('does not tag an active mercenary with "(Retired)"', () => {
        const embed = embedFactory.createMercenaryLeaderboardEmbed(mercs, -1);
        expect(embed.data.fields[0].name).not.toContain('(Retired)');
    });

    test('shows a "You haven\'t won a bounty yet" fallback when userIndex is the -1 sentinel (caller not in the sorted list)', () => {
        const embed = embedFactory.createMercenaryLeaderboardEmbed(mercs, -1);
        const fallback = embed.data.fields.find(f => f.name === 'Your Rank');
        expect(fallback).toBeDefined();
        expect(fallback.value).toContain("haven't won a bounty yet");
    });

    test('marks the caller with "(You)" and skips the fallback when they ARE in the sorted list', () => {
        const embed = embedFactory.createMercenaryLeaderboardEmbed(mercs, 1);
        expect(embed.data.fields.find(f => f.name === 'Your Rank')).toBeUndefined();
        expect(embed.data.fields[1].name).toContain('(You)');
    });

    // Titles (systems/titles.md, "more places titles show up" pass, 2026-09-27) —
    // getSortedMercenariesByBountyWins returns full user docs, equippedTitle included.
    test('shows an equipped title inline after the username', () => {
        const titledMercs = [{ userId: 'u1', username: 'TopMerc', mercenaryBountyWinCount: 60, isMercenary: true, equippedTitle: 'reborn_spud' }];
        const embed = embedFactory.createMercenaryLeaderboardEmbed(titledMercs, -1);
        expect(embed.data.fields[0].name).toContain('TopMerc, the Reborn');
    });
});

// Titles (systems/titles.md, "more places titles show up" pass, 2026-09-27) —
// getSortedUsers/getSortedUserStarches return full user docs, equippedTitle included at zero
// extra cost.
describe('createUserLeaderboardEmbed Titles', () => {
    test('shows an equipped title inline after the username', () => {
        const users = [{ username: 'Alice', potatoes: 1000, bankStored: 0, equippedTitle: 'reborn_spud' }];
        const embed = embedFactory.createUserLeaderboardEmbed(users, 1000, -1);
        expect(embed.data.fields[0].name).toContain('Alice, the Reborn');
    });

    test('no equipped title shows just the username, unchanged', () => {
        const users = [{ username: 'Alice', potatoes: 1000, bankStored: 0, equippedTitle: null }];
        const embed = embedFactory.createUserLeaderboardEmbed(users, 1000, -1);
        expect(embed.data.fields[0].name).not.toContain(',');
    });
});

describe('createUserStarchLeaderboardEmbed Titles', () => {
    test('shows an equipped title inline after the username', () => {
        const users = [{ username: 'Alice', starches: 500, equippedTitle: 'reborn_spud' }];
        const embed = embedFactory.createUserStarchLeaderboardEmbed(users, 500, -1);
        expect(embed.data.fields[0].name).toContain('Alice, the Reborn');
    });
});

// Titles (systems/titles.md, "more places titles show up" pass, 2026-09-27) —
// guildMembers.js enriches each memberList entry with equippedTitle (one findUser per
// member, the one surface where this genuinely isn't free) before this embed is built.
describe('createGuildMemberListEmbed Titles', () => {
    const { GuildRoles } = require('../constants');

    function guildFixture(memberList) {
        return { guildName: 'Test Guild', memberList };
    }

    test('shows the leader\'s title on their single-line field', () => {
        const guild = guildFixture([{ id: 'l1', username: 'Leader1', role: GuildRoles.LEADER, equippedTitle: 'reborn_spud' }]);
        const embed = embedFactory.createGuildMemberListEmbed(guild, {});
        const leaderField = embed.data.fields.find(f => f.name === GuildRoles.LEADER);
        expect(leaderField.value).toBe('Leader1, the Reborn');
    });

    test('shows titles for co-leaders/elders/members, one per line, mixed with untitled members', () => {
        const guild = guildFixture([
            { id: 'l1', username: 'Leader1', role: GuildRoles.LEADER, equippedTitle: null },
            { id: 'm1', username: 'Member1', role: GuildRoles.MEMBER, equippedTitle: 'reborn_spud' },
            { id: 'm2', username: 'Member2', role: GuildRoles.MEMBER, equippedTitle: null },
        ]);
        const embed = embedFactory.createGuildMemberListEmbed(guild, {});
        const memberField = embed.data.fields.find(f => f.name === GuildRoles.MEMBER);
        expect(memberField.value).toBe('Member1, the Reborn\nMember2\n');
    });

    test('a member with no equippedTitle field at all (pre-existing shape) does not throw', () => {
        const guild = guildFixture([{ id: 'l1', username: 'Leader1', role: GuildRoles.LEADER }]);
        expect(() => embedFactory.createGuildMemberListEmbed(guild, {})).not.toThrow();
    });
});

// Raid Result Embed Shows Next-Raid Cooldown (2026-08-31) — nextRaidAvailableAt is a new
// trailing optional param, default null (same "default to old behavior" precedent
// raidRewardMultiplier/sacrificeOffer already set) — shown unconditionally (win or loss)
// as a Discord relative timestamp when provided.
describe('createRaidEmbed next-raid cooldown field', () => {
    const raidList = [{ id: 'u1', username: 'Raider' }];
    const mob = { name: 'Test Mob', description: 'flavor', thumbnailUrl: 'https://example.com/x.png' };

    test('shows the Next Raid Available field as a Discord relative timestamp when provided', () => {
        const nextRaidAvailableAt = Date.now() + 1_548_000;
        const embed = embedFactory.createRaidEmbed('Guild', raidList, 5, 1000, null, mob, 0.5, 'Win!', null, null, null, nextRaidAvailableAt);
        const field = embed.data.fields.find(f => f.name.includes('Next Raid Available'));
        expect(field).toBeDefined();
        expect(field.value).toBe(`<t:${Math.floor(nextRaidAvailableAt / 1000)}:R>`);
    });

    test('omits the field entirely when nextRaidAvailableAt is not passed (defaults to null)', () => {
        const embed = embedFactory.createRaidEmbed('Guild', raidList, 5, 1000, null, mob, 0.5, 'Win!');
        expect(embed.data.fields.find(f => f.name.includes('Next Raid Available'))).toBeUndefined();
    });

    test('still shows the field on a loss — the cooldown reset is unconditional on win/loss', () => {
        const nextRaidAvailableAt = Date.now() + 1_548_000;
        const embed = embedFactory.createRaidEmbed('Guild', raidList, 5, -500, null, mob, 0.5, 'Loss!', null, null, null, nextRaidAvailableAt);
        expect(embed.data.fields.find(f => f.name.includes('Next Raid Available'))).toBeDefined();
    });

    // 2026-09-05, player-reported: a win whose skip roll missed should still show the %
    // chance that was rolled, not leave it hidden.
    test('a win whose skip roll missed shows the % chance that was rolled', () => {
        const nextRaidAvailableAt = Date.now() + 1_548_000;
        const embed = embedFactory.createRaidEmbed('Guild', raidList, 5, 1000, null, mob, 0.5, 'Win!', null, null, null, nextRaidAvailableAt, null, 0.15);
        const field = embed.data.fields.find(f => f.name.includes('Cooldown Skip Chance'));
        expect(field).toBeDefined();
        expect(field.value).toContain('15%');
    });

    test('a loss never shows the % chance field (a skip is never even rolled on a loss)', () => {
        const nextRaidAvailableAt = Date.now() + 1_548_000;
        const embed = embedFactory.createRaidEmbed('Guild', raidList, 5, -500, null, mob, 0.5, 'Loss!', null, null, null, nextRaidAvailableAt, null, 0);
        expect(embed.data.fields.find(f => f.name.includes('Cooldown Skip Chance'))).toBeUndefined();
    });
});

// Titles (systems/titles.md, "more places titles show up" pass, 2026-09-27) — startRaid.js's
// resolveRaid enriches each raidList entry with equippedTitle before this embed is built;
// other callers never set it, so this must stay a no-op suffix for them.
describe('createRaidEmbed Titles in the Members In Raid field', () => {
    const mob = { name: 'Test Mob', description: 'flavor', thumbnailUrl: 'https://example.com/x.png' };

    test('a member with an equipped title shows it inline after their username', () => {
        const raidList = [{ id: 'u1', username: 'Raider', equippedTitle: 'reborn_spud' }];
        const embed = embedFactory.createRaidEmbed('Guild', raidList, 5, 1000, null, mob, 0.5, 'Win!');
        const field = embed.data.fields.find(f => f.name === 'Members In Raid:');
        expect(field.value).toContain('Raider, the Reborn');
    });

    test('a member with no equipped title shows just their username, unchanged', () => {
        const raidList = [{ id: 'u1', username: 'Raider', equippedTitle: null }];
        const embed = embedFactory.createRaidEmbed('Guild', raidList, 5, 1000, null, mob, 0.5, 'Win!');
        const field = embed.data.fields.find(f => f.name === 'Members In Raid:');
        expect(field.value).toBe('Raider\n');
    });

    test('a caller that never sets equippedTitle at all (pre-existing shape) does not throw', () => {
        const raidList = [{ id: 'u1', username: 'Raider' }];
        expect(() => embedFactory.createRaidEmbed('Guild', raidList, 5, 1000, null, mob, 0.5, 'Win!')).not.toThrow();
    });
});

// Guild Rival Warbands "ready now" note (2026-09-13, direct instruction: "have guild raids
// and bounties/rob-npc give an extra note section on the embed when the rival event is
// ready so players know they should do it") — readyInfamy is a new trailing optional param,
// default null (same "default to old behavior" precedent every other trailing param here
// already sets).
describe('createRaidEmbed Ashclove Company (readyInfamy) note', () => {
    const { GuildRival } = require('../constants');
    const raidList = [{ id: 'u1', username: 'Raider' }];
    const mob = { name: 'Test Mob', description: 'flavor', thumbnailUrl: 'https://example.com/x.png' };

    test('shows the note when readyInfamy is at or above INFAMY_THRESHOLD', () => {
        const readyInfamy = GuildRival.INFAMY_THRESHOLD;
        const embed = embedFactory.createRaidEmbed('Guild', raidList, 5, 1000, null, mob, 0.5, 'Win!', null, null, null, null, null, 0, readyInfamy);
        const field = embed.data.fields.find(f => f.name.includes('Ashclove Company'));
        expect(field).toBeDefined();
        expect(field.value).toContain('/repel-warband');
        expect(field.value).toContain(`${readyInfamy}/${GuildRival.INFAMY_THRESHOLD}`);
    });

    test('omits the note when readyInfamy is below INFAMY_THRESHOLD', () => {
        const embed = embedFactory.createRaidEmbed('Guild', raidList, 5, 1000, null, mob, 0.5, 'Win!', null, null, null, null, null, 0, GuildRival.INFAMY_THRESHOLD - 1);
        expect(embed.data.fields.find(f => f.name.includes('Ashclove Company'))).toBeUndefined();
    });

    test('omits the note when readyInfamy is not passed (defaults to null, e.g. a loss or Stat Raid)', () => {
        const embed = embedFactory.createRaidEmbed('Guild', raidList, 5, 1000, null, mob, 0.5, 'Win!');
        expect(embed.data.fields.find(f => f.name.includes('Ashclove Company'))).toBeUndefined();
    });
});

// Companion "Work Count" -> "XP" Rename + Show XP Gained in Result Embeds (2026-08-31).
// Part 2: the 5 non-/work commands get a real distinct "Companion XP" field, gated on
// companionXpGained > 0 (a no-op restriction/nothing-equipped grant shows nothing).
describe('companion XP display gating on companion equipped', () => {
    const bountyScenario = { name: 'a rival gang', winFlavor: 'You win.', loseFlavor: 'You lose.', currency: 'potato' };
    function baseBountyResult(overrides = {}) {
        return {
            tier: 1, mode: 'regular', won: true, successChance: 0.5, scenario: bountyScenario,
            rankInfo: { rank: 1, rewardMultiplier: 1.00, cooldownReductionPercent: 0 },
            currency: 'potato', rewardAmount: 1000, penaltyAmount: 0, statReward: null,
            ...overrides,
        };
    }

    test('createBountyResultEmbed shows the Companion XP field when a companion actually trained', () => {
        const embed = embedFactory.createBountyResultEmbed('User', baseBountyResult(), null, 1000, 0, 5, 'Yukon');
        const field = embed.data.fields.find(f => f.name.includes('Companion XP'));
        expect(field).toBeDefined();
        expect(field.value).toContain('+5 XP');
        expect(field.value).toContain('Yukon');
    });

    test('createBountyResultEmbed omits the Companion XP field when nothing was equipped (companionXpGained 0, default)', () => {
        const embed = embedFactory.createBountyResultEmbed('User', baseBountyResult());
        expect(embed.data.fields.find(f => f.name.includes('Companion XP'))).toBeUndefined();
    });

    // 2026-10-05, direct instruction ("also credit it to inspired by Rednaxela") — same
    // mob.credit-overrides-footer convention createRaidEmbed already uses for Metal King.
    describe('createBountyResultEmbed Metal Potato Medley credit/thumbnail', () => {
        const { metalPotatoMedley } = require('../constants');

        test('shows the Medley\'s own credit in the footer instead of the default', () => {
            const embed = embedFactory.createBountyResultEmbed('User', baseBountyResult({ isMetalPotatoMedley: true, tier: 1 }));
            expect(embed.data.footer.text).toBe('Inspired by Rednaxela');
        });

        test('a non-Medley result keeps the default footer', () => {
            const embed = embedFactory.createBountyResultEmbed('User', baseBountyResult());
            expect(embed.data.footer.text).toBe('Made by Beggar');
        });

        // thumbnailUrl isn't set on the real constant yet (see its own comment in
        // constants.js — awaiting a real image URL) — this proves the WIRING itself is
        // correct by temporarily setting one, restoring it immediately after so this test
        // doesn't leak real state into any other test in this file.
        test('sets the thumbnail once metalPotatoMedley.thumbnailUrl exists', () => {
            metalPotatoMedley.thumbnailUrl = 'https://example.com/medley.png';
            try {
                const embed = embedFactory.createBountyResultEmbed('User', baseBountyResult({ isMetalPotatoMedley: true, tier: 1 }));
                expect(embed.data.thumbnail.url).toBe('https://example.com/medley.png');
            } finally {
                delete metalPotatoMedley.thumbnailUrl;
            }
        });

        test('sets no thumbnail at all while metalPotatoMedley.thumbnailUrl is still unset', () => {
            const embed = embedFactory.createBountyResultEmbed('User', baseBountyResult({ isMetalPotatoMedley: true, tier: 1 }));
            expect(embed.data.thumbnail).toBeUndefined();
        });
    });

    test('createRobNpcResultEmbed shows the Companion XP field only when companionXpGained > 0', () => {
        const tier = { key: 'market_stall', label: 'Market Stall' };
        const result = { won: true, successChance: 0.8, amount: 5000, rankInfo: { rank: 1, rewardMultiplier: 1.00, cooldownReductionPercent: 0 }, penaltyAmount: 0, statReward: null };

        const withXp = embedFactory.createRobNpcResultEmbed('User', result, tier, 3, 'Barn Owl');
        expect(withXp.data.fields.find(f => f.name.includes('Companion XP'))).toBeDefined();

        const withoutXp = embedFactory.createRobNpcResultEmbed('User', result, tier);
        expect(withoutXp.data.fields.find(f => f.name.includes('Companion XP'))).toBeUndefined();
    });

    // /work is the structural exception — folded into the existing "Work Count:" field's
    // value string rather than a new field, since this grant is always exactly +1 whenever
    // any companion is equipped at all on the bot's highest-traffic embed.
    describe('createWorkEmbed (folded into the existing Work Count field, no new field)', () => {
        const mob = { name: 'Regular Potato', description: 'flavor text', thumbnailUrl: 'https://example.com/x.png' };

        test('folds "+N XP: Name" into the Work Count field value when a companion is equipped', () => {
            const embed = embedFactory.createWorkEmbed('User', 142, 100, mob, null, 1, 'Sprout');
            const field = embed.data.fields.find(f => f.name === 'Work Count:');
            expect(field.value).toBe('142 (+1 XP: Sprout)');
        });

        test('shows the plain count with no suffix when nothing is equipped (companionXpGained 0, default)', () => {
            const embed = embedFactory.createWorkEmbed('User', 142, 100, mob);
            const field = embed.data.fields.find(f => f.name === 'Work Count:');
            expect(field.value).toBe('142');
        });

        test('never adds a second, standalone "Companion XP" field on /work\'s own embed', () => {
            const embed = embedFactory.createWorkEmbed('User', 142, 100, mob, null, 1, 'Sprout');
            expect(embed.data.fields.find(f => f.name.includes('Companion XP'))).toBeUndefined();
        });
    });

    // statGrant (2026-09-18, direct instruction — "make sweet and metal show the numbers on
    // the bot too") — replaces the old bare "(Work Multiplier)"-style suffix on Sweet
    // Potato's description (no amount shown at all) and Metal Potato's total silence on its
    // own stat grants, both of which previously just told the player to "check /profile."
    describe('createWorkEmbed statGrant field', () => {
        const mob = { name: 'Sweet Potato', description: 'flavor text', thumbnailUrl: 'https://example.com/x.png' };

        test('renders a single-stat grant (Sweet Potato) with the real amount, not a bare label', () => {
            const embed = embedFactory.createWorkEmbed('User', 10, 0, mob, null, 0, null, 0, [{ type: 'passiveAmount', amount: 10000 }]);
            const field = embed.data.fields.find(f => f.name === '🏅 Permanent Stat Reward');
            expect(field.value).toBe('+10,000 Passive Income');
            expect(embed.data.description).not.toMatch(/Passive Amount|Work Multiplier|Bank Capacity/);
        });

        test('renders all three stats (Metal Potato) on separate lines', () => {
            const embed = embedFactory.createWorkEmbed('User', 10, 5000, mob, null, 0, null, 0, [
                { type: 'workMultiplierAmount', amount: 0.6 },
                { type: 'passiveAmount', amount: 50000 },
                { type: 'bankCapacity', amount: 100000 },
            ]);
            const field = embed.data.fields.find(f => f.name === '🏅 Permanent Stat Reward');
            expect(field.value).toBe('+0.6 Work Multiplier\n+50,000 Passive Income\n+100,000 Bank Capacity');
        });

        test('adds no stat field at all when statGrant is omitted (every other /work encounter)', () => {
            const embed = embedFactory.createWorkEmbed('User', 10, 100, mob);
            expect(embed.data.fields.find(f => f.name === '🏅 Permanent Stat Reward')).toBeUndefined();
        });
    });
});

// Golden/dirt pocket icons no longer reuse goldenPotato/largePotato's own /work-encounter
// art (2026-08-31, direct instruction: "the pictures are very confusing to players" —
// those images already read as the Golden/Large Potato /work jackpots to players, not as
// roulette's golden/dirt COLOR concept). rotten is unaffected — poisonPotato's icon was
// never flagged as confusing.
describe('createPotatoRouletteEmbed pocket icons', () => {
    test('golden and dirt no longer use goldenPotato/largePotato\'s own /work-encounter art', () => {
        const { goldenPotato, largePotato } = require('../constants');
        const goldenEmbed = embedFactory.createPotatoRouletteEmbed('golden', 'golden', 1, 0, 0, 1000, 100);
        const dirtEmbed = embedFactory.createPotatoRouletteEmbed('dirt', 'dirt', 0, 1, 0, 1000, 100);
        expect(goldenEmbed.data.thumbnail.url).not.toBe(goldenPotato.thumbnailUrl);
        expect(dirtEmbed.data.thumbnail.url).not.toBe(largePotato.thumbnailUrl);
    });

    test('golden and dirt share the same fallback icon (no dedicated art yet)', () => {
        const goldenEmbed = embedFactory.createPotatoRouletteEmbed('golden', 'golden', 1, 0, 0, 1000, 100);
        const dirtEmbed = embedFactory.createPotatoRouletteEmbed('dirt', 'dirt', 0, 1, 0, 1000, 100);
        expect(goldenEmbed.data.thumbnail.url).toBe(dirtEmbed.data.thumbnail.url);
    });

    test('rotten keeps poisonPotato\'s icon, unaffected by the golden/dirt swap', () => {
        const { poisonPotato } = require('../constants');
        const rottenEmbed = embedFactory.createPotatoRouletteEmbed('rotten', 'rotten', 0, 0, 1, 1000, 1700);
        expect(rottenEmbed.data.thumbnail.url).toBe(poisonPotato.thumbnailUrl);
    });
});

// World Boss's server-wide buff (2026-09-04, direct instruction) — previously granted by
// worldFactory.js's startWorldBoss and shown exactly once in the kill announcement embed,
// with no way for a player to check afterward whether one was still live. createUserEmbed
// (/profile) and createUserStatsEmbed (/user-stats) now both append a status line built
// off dynamoHandler.getActiveWorldBuff(), omitted entirely once the buff has expired.
describe('World Boss buff status line (createUserEmbed / createUserStatsEmbed)', () => {
    function baseUserDetails(overrides = {}) {
        return {
            rebirthCount: 0,
            companions: { ownedCount: 0 },
            guildId: 0,
            isMercenary: false,
            potatoes: 0,
            bankStored: 0,
            starches: 0,
            workMultiplierAmount: 1,
            passiveAmount: 0,
            bankCapacity: 50000,
            maxStarches: 250,
            workCount: 0,
            loginStreak: 0,
            records: {},
            totalEarnings: 0,
            totalLosses: 0,
            sweetPotatoBuffs: { workMultiplierAmount: 0, passiveAmount: 0, bankCapacity: 0 },
            regrades: {
                workMulti: { regradeAmount: 0, failStack: 0 },
                passiveAmount: { regradeAmount: 0, failStack: 0 },
                bankCapacity: { regradeAmount: 0, failStack: 0 }
            },
            ...overrides
        };
    }

    const dynamoHandler = require('../dynamoHandler');

    beforeEach(() => {
        const rebirthFactory = require('../rebirthFactory');
        const companionFactory = require('../companionFactory');
        rebirthFactory.getLiveRebirthPercent.mockReturnValue(0);
        companionFactory.getActivePerkValue.mockReturnValue(0);
        companionFactory.getActiveCompanion.mockReturnValue(null);
        // Real-shaped default (not just an auto-mock stub) so the "Live:" bonus
        // calculations below — which read isWorldBuffLive directly, unlike
        // buildActiveWorldBuffField's own inline expiry check — actually exercise the
        // buff-type-matching logic in these tests.
        dynamoHandler.isWorldBuffLive.mockImplementation((buff, type) => Boolean(buff && buff.buffType === type && buff.expiresAt > Date.now()));
    });

    test('createUserEmbed shows a status line for a live buff, with the correct amount', async () => {
        dynamoHandler.getActiveWorldBuff.mockResolvedValue({
            bossName: 'Brassica', buffType: 'passiveBoost', value: 0.15, expiresAt: Date.now() + 3600 * 1000
        });

        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', baseUserDetails(), 0);

        const field = embed.data.fields.find(f => f.name.includes("Brassica's Blessing"));
        expect(field).toBeDefined();
        expect(field.value).toContain('+15% passive income for everyone');
    });

    test('createUserStatsEmbed shows the same status line for a live buff', async () => {
        dynamoHandler.getActiveWorldBuff.mockResolvedValue({
            bossName: 'Brassica', buffType: 'workMulti', value: 0.1, expiresAt: Date.now() + 3600 * 1000
        });

        const embed = await embedFactory.createUserStatsEmbed('user-1', 'Player', 'hash', baseUserDetails());

        const field = embed.data.fields.find(f => f.name.includes("Brassica's Blessing"));
        expect(field).toBeDefined();
        expect(field.value).toContain('+10% work multiplier for everyone');
    });

    test('omits the field entirely once the buff has expired — never a stale/0% line', async () => {
        dynamoHandler.getActiveWorldBuff.mockResolvedValue({
            bossName: 'Brassica', buffType: 'passiveBoost', value: 0.15, expiresAt: Date.now() - 1000
        });

        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', baseUserDetails(), 0);

        expect(embed.data.fields.find(f => f.name.includes('Blessing'))).toBeUndefined();
    });

    test('omits the field entirely when no World Boss has ever been killed', async () => {
        dynamoHandler.getActiveWorldBuff.mockResolvedValue(undefined);

        const embed = await embedFactory.createUserStatsEmbed('user-1', 'Player', 'hash', baseUserDetails());

        expect(embed.data.fields.find(f => f.name.includes('Blessing'))).toBeUndefined();
    });

    // The status line above just describes the buff itself — these confirm the SEPARATE
    // "Live:" bonus figures (Current Work Multiplier / Current Passive Income) actually
    // fold the buff in too, matching what /work and the passive tick really use. Before
    // this fix these numbers silently understated reality whenever a buff was active.
    test('createUserEmbed\'s Current Work Multiplier "Live:" figure includes an active workMulti buff', async () => {
        dynamoHandler.getActiveWorldBuff.mockResolvedValue({
            bossName: 'Brassica', buffType: 'workMulti', value: 0.5, expiresAt: Date.now() + 3600 * 1000
        });

        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', baseUserDetails({ workMultiplierAmount: 10 }), 0);

        const field = embed.data.fields.find(f => f.name === 'Current Work Multiplier:');
        // 10x base + 5x (50% of 10) from the buff, no other modifiers active.
        expect(field.value).toBe('15.00x (+5.00x)');
    });

    test('createUserStatsEmbed\'s Current Passive Income "Live:" figure includes an active passiveBoost buff', async () => {
        dynamoHandler.getActiveWorldBuff.mockResolvedValue({
            bossName: 'Brassica', buffType: 'passiveBoost', value: 0.25, expiresAt: Date.now() + 3600 * 1000
        });

        const embed = await embedFactory.createUserStatsEmbed('user-1', 'Player', 'hash', baseUserDetails({ passiveAmount: 100000 }));

        const field = embed.data.fields.find(f => f.name.startsWith('Current Passive Income Upgrade'));
        expect(field.value).toContain('Live: 125,000 potatoes per day (+25,000)');
    });
});

// Starch Capacity "Live:" figure (2026-09-28, player-reported: "my starch capacity didn't
// increase with rootbeard on") — createUserEmbed's "Current Starch Capacity:" and
// createUserStatsEmbed's "Current Starch Capacity Upgrade:" both used to show only the raw
// stored maxStarches, with no companion bonus folded in at all (unlike Work Multiplier/
// Passive Income/Bank Capacity right next to them). The underlying mechanic was always
// correct — buyStarch.js/give.js both already applied starchCapacityPercent live — this was
// a display-only gap, the same class of bug as the earlier Spud Keep Power display fix.
describe('Starch Capacity "Live:" figure reflects starchCapacityPercent', () => {
    function baseUserDetails(overrides = {}) {
        return {
            rebirthCount: 0,
            companions: { ownedCount: 0 },
            guildId: 0,
            isMercenary: false,
            potatoes: 0,
            bankStored: 0,
            starches: 0,
            workMultiplierAmount: 1,
            passiveAmount: 0,
            bankCapacity: 50000,
            maxStarches: 1000,
            workCount: 0,
            loginStreak: 0,
            records: {},
            totalEarnings: 0,
            totalLosses: 0,
            sweetPotatoBuffs: { workMultiplierAmount: 0, passiveAmount: 0, bankCapacity: 0 },
            regrades: {
                workMulti: { regradeAmount: 0, failStack: 0 },
                passiveAmount: { regradeAmount: 0, failStack: 0 },
                bankCapacity: { regradeAmount: 0, failStack: 0 }
            },
            ...overrides
        };
    }

    beforeEach(() => {
        const rebirthFactory = require('../rebirthFactory');
        const companionFactory = require('../companionFactory');
        const dynamoHandler = require('../dynamoHandler');
        rebirthFactory.getLiveRebirthPercent.mockReturnValue(0);
        companionFactory.getActiveCompanion.mockReturnValue(null);
        dynamoHandler.getActiveWorldBuff.mockResolvedValue(undefined);
        dynamoHandler.isWorldBuffLive.mockReturnValue(false);
        dynamoHandler.isPotionLive.mockReturnValue(false);
    });

    test('createUserEmbed shows the boosted total with an equipped Elder Rootbeard', async () => {
        const companionFactory = require('../companionFactory');
        companionFactory.getActivePerkValue.mockImplementation((_, perkType) => perkType === 'starchCapacityPercent' ? 0.25 : 0);

        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', baseUserDetails(), 0);

        const field = embed.data.fields.find(f => f.name === 'Current Starch Capacity:');
        expect(field.value).toBe('1,250 starches (+250)');
    });

    test('createUserEmbed shows the plain total with no companion equipped', async () => {
        const companionFactory = require('../companionFactory');
        companionFactory.getActivePerkValue.mockReturnValue(0);

        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', baseUserDetails(), 0);

        const field = embed.data.fields.find(f => f.name === 'Current Starch Capacity:');
        expect(field.value).toBe('1,000 starches');
    });

    test('createUserStatsEmbed\'s Starch Capacity Upgrade "Live:" figure includes an equipped Elder Rootbeard', async () => {
        const companionFactory = require('../companionFactory');
        companionFactory.getActivePerkValue.mockImplementation((_, perkType) => perkType === 'starchCapacityPercent' ? 0.25 : 0);

        const embed = await embedFactory.createUserStatsEmbed('user-1', 'Player', 'hash', baseUserDetails());

        const field = embed.data.fields.find(f => f.name.startsWith('Current Starch Capacity Upgrade'));
        expect(field.value).toContain('Live: 1,250 starches (+250)');
    });

    test('createUserStatsEmbed omits the Live line with no companion equipped', async () => {
        const companionFactory = require('../companionFactory');
        companionFactory.getActivePerkValue.mockReturnValue(0);

        const embed = await embedFactory.createUserStatsEmbed('user-1', 'Player', 'hash', baseUserDetails());

        const field = embed.data.fields.find(f => f.name.startsWith('Current Starch Capacity Upgrade'));
        expect(field.value).not.toContain('Live:');
    });
});

// /skip-chances (2026-09-05, direct instruction — "can we get all the user's skip chances
// for all the various mechanics somewhere... a dedicated embed to make it easier"). Never
// rolls anything — just displays whatever sources arrays it's handed.
describe('createSkipChancesEmbed', () => {
    const workSources = [
        { key: 'companion', chance: 0.1, label: 'Fieldmouse' },
        { key: 'worldBuff', chance: 0, label: null },
        { key: 'guildBuff', chance: 0, label: null },
        { key: 'spudKeep', chance: 0, label: 'Spud Keep' },
    ];

    test('shows the combined % and each active source for /work', () => {
        const embed = embedFactory.createSkipChancesEmbed('User', workSources, null, null);
        const field = embed.data.fields.find(f => f.name.includes('/work'));
        expect(field.name).toContain('10%');
        expect(field.value).toContain('Fieldmouse: 10%');
        expect(field.value).not.toContain('Spud Keep'); // 0 chance, filtered out
    });

    test('shows "No active skip-chance sources" when every /work source is 0', () => {
        const zeroSources = workSources.map(s => ({ ...s, chance: 0 }));
        const embed = embedFactory.createSkipChancesEmbed('User', zeroSources, null, null);
        const field = embed.data.fields.find(f => f.name.includes('/work'));
        expect(field.value).toContain('No active skip-chance sources');
    });

    test('a non-mercenary sees a how-to-unlock line instead of a 0% Bounty/Heist field', () => {
        const embed = embedFactory.createSkipChancesEmbed('User', workSources, null, null);
        const field = embed.data.fields.find(f => f.name.includes('Bounty'));
        expect(field.value).toContain('/become-mercenary');
    });

    test('a mercenary sees the real combined chance and breakdown for Bounty/Heist', () => {
        const mercenarySources = [
            { key: 'mercenaryRank', chance: 0.3, label: 'Rank 6' },
            { key: 'spudKeep', chance: 0, label: 'Spud Keep' },
        ];
        const embed = embedFactory.createSkipChancesEmbed('User', workSources, mercenarySources, null);
        const field = embed.data.fields.find(f => f.name.includes('Bounty'));
        expect(field.name).toContain('30%');
        expect(field.value).toContain('Rank 6: 30%');
    });

    test('a player with no guild sees a how-to-unlock line instead of a 0% Guild Raid field', () => {
        const embed = embedFactory.createSkipChancesEmbed('User', workSources, null, null);
        const field = embed.data.fields.find(f => f.name.includes('Guild Raid'));
        expect(field.value).toContain('join or create one');
    });

    test('a guild member sees the real combined chance and breakdown for Guild Raid', () => {
        const raidSources = [
            { key: 'guildBuff', chance: 0, label: 'Some Guild' },
            { key: 'spudKeep', chance: 0, label: 'Spud Keep' },
            { key: 'guildLevel', chance: 0.05, label: 'Guild Level 3' },
            { key: 'guildCompanion', chance: 0.02, label: 'Cinderroot, the Hoardwarden' },
        ];
        const embed = embedFactory.createSkipChancesEmbed('User', workSources, null, raidSources);
        const field = embed.data.fields.find(f => f.name.includes('Guild Raid'));
        expect(field.name).toContain('7%');
        expect(field.value).toContain('Guild Level 3: 5%');
        expect(field.value).toContain('Cinderroot, the Hoardwarden: 2%');
    });

    // 2026-09-28, direct instruction: companion is added AFTER the rest of /work's own
    // sources combine, uncapped — /work's own field must show the same total
    // calculateWorkTimerValue actually rolls against, past 60% when companion pushes it
    // there, unlike Bounty/Heist and Guild Raid (neither has a companion source, both still
    // cap at 60%).
    test('/work shows a total past 60% once companion is added on top of an already-capped rest of the stack', () => {
        const highWorkSources = [
            { key: 'companion', chance: 0.2, label: 'Mochi' },
            { key: 'worldBuff', chance: 0.6, label: 'Griseous' },
            { key: 'guildBuff', chance: 0.6, label: 'Some Guild' },
            { key: 'spudKeep', chance: 0, label: 'Spud Keep' },
        ];
        const embed = embedFactory.createSkipChancesEmbed('User', highWorkSources, null, null);
        const field = embed.data.fields.find(f => f.name.includes('/work'));
        // worldBuff+guildBuff alone combine to 1-(1-.6)(1-.6)=.84, capped to .60 (40% 2026-09-30,
        // back to 60% 2026-12-23), + companion's own .20 = .80 total — NOT capped at 60% the way a
        // plain combineSkipChance would.
        expect(field.name).toContain('80%');
    });
});

// Yamimic, the Thousand-Faced (Heirloom, 2026-09-06) — its own perks array carries
// `value: null` on every entry (a manifest, not real numbers), so formatCompanionPerks
// needs its own branch rather than the generic `perk.value * multiplier` path every other
// companion uses.
describe('createHelpCompanionsEmbed Yamimic display', () => {
    beforeEach(() => {
        // companionFactory is jest.mock'd module-wide in this file — formatCompanionPerks
        // (private, exercised only through this embed) calls the real per-level formula
        // for every companion's roster-reference display, not just Yamimic's, so it needs
        // a real implementation here rather than the default auto-mocked `undefined`.
        const companionFactory = require('../companionFactory');
        companionFactory.getLevelMultiplier.mockImplementation(level => 1 + ((level ?? 1) - 1) * 0.05);
    });

    test('shows a descriptive line for Yamimic instead of computing NaN off its null perk values', () => {
        const embed = embedFactory.createHelpCompanionsEmbed();
        const heirloomField = embed.data.fields.find(f => f.name.startsWith('Heirloom'));
        expect(heirloomField).toBeDefined();
        expect(heirloomField.value).toContain('Yamimic');
        expect(heirloomField.value).not.toContain('NaN');
        expect(heirloomField.value).toContain('80%'); // level 1 (roster-reference default)
    });

    test('every rarity tier, including Heirloom, gets its own field', () => {
        const embed = embedFactory.createHelpCompanionsEmbed();
        const fieldNames = embed.data.fields.map(f => f.name);
        expect(fieldNames.some(n => n.startsWith('Common'))).toBe(true);
        expect(fieldNames.some(n => n.startsWith('Rare'))).toBe(true);
        expect(fieldNames.some(n => n.startsWith('Legendary'))).toBe(true);
        expect(fieldNames.some(n => n.startsWith('Mythic'))).toBe(true);
        expect(fieldNames.some(n => n.startsWith('Heirloom'))).toBe(true);
    });
});

// 2026-09-07 — Mercenary Quest's scaling `tiers` ladder (Bounty/Heist Sweep) needed a
// display branch distinct from every other quest's flat threshold, since a tiered
// template has no template.threshold at all. See questFactory.js's getProgress for the
// tiersCompleted/totalTiers/nextTierThreshold shape this consumes.
describe('createQuestsPageEmbed', () => {
    const flatQuest = { quest: { name: 'Sprout Sprint', description: 'Complete 3 /work sessions today', category: 'daily', threshold: 3 }, isCompleted: false, progress: 1 };
    const bountySweepTiers = [15, 30, 45, 60, 75].map(threshold => ({ threshold, reward: { type: 'additionalSafehouseStorage', amount: 5000000 } }));
    const tieredInProgress = {
        quest: { name: 'Bounty Sweep', description: 'Win Bounties this week for scaling Safehouse Storage', category: 'mercenary', tiers: bountySweepTiers },
        isCompleted: false, progress: 32, tiersCompleted: 2, totalTiers: 5, nextTierThreshold: 45
    };
    const tieredComplete = {
        quest: { name: 'Bounty Sweep', description: 'Win Bounties this week for scaling Safehouse Storage', category: 'mercenary', tiers: bountySweepTiers },
        isCompleted: true, progress: 75, tiersCompleted: 5, totalTiers: 5, nextTierThreshold: null
    };

    test('a flat (non-tiered) quest still shows progress against its own threshold, unaffected by the tiered branch', () => {
        const embed = embedFactory.createQuestsPageEmbed('User', [flatQuest], 0, 1, 0, 1);
        expect(embed.data.fields[0].value).toContain('1 / 3');
    });

    test('a tiered quest in progress shows which tier it\'s on and the win count toward the NEXT tier, not the final threshold', () => {
        const embed = embedFactory.createQuestsPageEmbed('User', [tieredInProgress], 0, 1, 0, 1);
        const value = embed.data.fields[0].value;
        expect(value).toContain('Tier 2/5');
        expect(value).toContain('32 / 45');
        expect(value).not.toContain('undefined');
    });

    test('a fully-completed tiered quest shows "All N tiers complete" instead of a threshold that no longer exists', () => {
        const embed = embedFactory.createQuestsPageEmbed('User', [tieredComplete], 0, 1, 1, 1);
        const value = embed.data.fields[0].value;
        expect(value).toContain('All 5 tiers complete');
        expect(embed.data.fields[0].name).toContain('✅');
    });
});

// 2026-09-08 — Daily/Weekly quests reworked into scaling `tiers` too (see
// questFactory.js's checkAndClaimQuests), so a completed daily/weekly quest can now carry
// a per-tier grantedRewardAmount just like Mercenary Quest's ramping weekly rewards
// already did.
describe('createQuestCompleteEmbed', () => {
    const { DailyQuest } = require('../constants');

    test('a tiered daily quest reads its own grantedRewardAmount instead of recomputing the flat 1x amount', () => {
        const completed = { name: 'Sprout Sprint', description: 'Tier 2/3 reached', category: 'daily', grantedRewardAmount: 3000 };
        const embed = embedFactory.createQuestCompleteEmbed('User', [completed], 2);
        expect(embed.data.fields[0].value).toContain('+3,000 potatoes');
    });

    test('a daily quest with no grantedRewardAmount falls back to the flat 1x computation', () => {
        const completed = { name: 'Sprout Sprint', description: 'Complete 3 /work sessions today', category: 'daily' };
        const embed = embedFactory.createQuestCompleteEmbed('User', [completed], 2);
        const expected = Math.floor(DailyQuest.BASE_REWARD_PER_MULTIPLIER * 2);
        expect(embed.data.fields[0].value).toContain(`+${expected.toLocaleString()} potatoes`);
    });

    test('a tiered weekly stat quest reads its ramped grantedRewardAmount, same as Mercenary Quest\'s ramping reward', () => {
        const completed = { name: 'Weekly Grind', description: 'Tier 2/3 reached', category: 'weekly', reward: { statType: 'workMultiplierAmount' }, grantedRewardAmount: 0.4 };
        const embed = embedFactory.createQuestCompleteEmbed('User', [completed], 2);
        expect(embed.data.fields[0].value).toContain('+0.40x Work Multiplier');
    });
});

// The dedicated /guild-companion status command was removed (2026-09-11, direct instruction —
// it was pure duplication of this same field already shown on /guild) in favor of always
// showing this field, using a how-to fallback when the guild has none instead of just omitting
// the field entirely. Regression coverage for that always-shown behavior.
describe('createGuildEmbed Guild Companion field', () => {
    const raidFactory = require('../raidFactory');
    const companionFactory = require('../companionFactory');

    function baseGuild(overrides = {}) {
        return {
            guildName: 'Some Guild',
            memberList: [{ id: 'u1', username: 'Leader', role: 'Leader' }],
            memberCap: 5,
            raidCount: 0,
            bankStored: 0,
            bankCapacity: 1000000,
            totalEarnings: 0,
            guildBuff: 'workMulti',
            guildCompanion: null,
            ...overrides,
        };
    }

    beforeEach(() => {
        raidFactory.getRaidLevelInfo.mockReturnValue({ level: 1, winsToNextLevel: 6, multiplier: 1 });
        raidFactory.getGuildDailyInterest.mockReturnValue(0);
        companionFactory.getCompanionById.mockReturnValue({ id: 'cinderroot', name: 'Cinderroot, the Hoardwarden' });
    });

    test('shows a how-to nudge (not just an absent field) when the guild has no Cinderroot', () => {
        const embed = embedFactory.createGuildEmbed(baseGuild());
        const field = embed.data.fields.find(f => f.name === 'Guild Companion:');
        expect(field).toBeDefined();
        expect(field.value).toMatch(/doesn't have Cinderroot/i);
        expect(field.value).toContain('/guild-companion-donate');
    });

    test('shows the active perk breakdown when the guild possesses Cinderroot', () => {
        const guild = baseGuild({ guildCompanion: { id: 'cinderroot', acquiredAt: 1, acquiredRaidTier: 'regular' } });
        const embed = embedFactory.createGuildEmbed(guild);
        const field = embed.data.fields.find(f => f.name === 'Guild Companion:');
        expect(field).toBeDefined();
        expect(field.value).toContain('Cinderroot, the Hoardwarden');
        expect(field.value).toMatch(/chance to skip raid cooldown/i);
    });
});

// Daily Treasury Interest field (2026-09-13, direct instruction: "add something in the guild
// tab that has the current daily interest calculation's amount so users can see how much
// interest guild is getting") — createGuildEmbed delegates the actual formula to
// raidFactory.getGuildDailyInterest (mocked here, unit-tested on its own in
// raidFactory.test.js), so this only needs to check the field renders that value correctly.
describe('createGuildEmbed Daily Treasury Interest field', () => {
    const raidFactory = require('../raidFactory');
    const companionFactory = require('../companionFactory');

    function baseGuild(overrides = {}) {
        return {
            guildName: 'Some Guild',
            memberList: [{ id: 'u1', username: 'Leader', role: 'Leader' }],
            memberCap: 5,
            raidCount: 0,
            bankStored: 1000000,
            bankCapacity: 2000000,
            totalEarnings: 0,
            guildBuff: 'workMulti',
            guildCompanion: null,
            ...overrides,
        };
    }

    beforeEach(() => {
        raidFactory.getRaidLevelInfo.mockReturnValue({ level: 1, winsToNextLevel: 6, multiplier: 1 });
        companionFactory.getCompanionById.mockReturnValue({ id: 'cinderroot', name: 'Cinderroot, the Hoardwarden' });
    });

    test('shows the live daily interest amount from getGuildDailyInterest', () => {
        raidFactory.getGuildDailyInterest.mockReturnValue(12345);
        const embed = embedFactory.createGuildEmbed(baseGuild());
        const field = embed.data.fields.find(f => f.name === 'Daily Treasury Interest:');
        expect(field).toBeDefined();
        expect(field.value).toContain('12,345');
    });

    test('still shows the field (as 0) when the treasury is empty, not omitted', () => {
        raidFactory.getGuildDailyInterest.mockReturnValue(0);
        const embed = embedFactory.createGuildEmbed(baseGuild({ bankStored: 0 }));
        const field = embed.data.fields.find(f => f.name === 'Daily Treasury Interest:');
        expect(field).toBeDefined();
        expect(field.value).toContain('0');
    });
});

// /guild-upgrade's shop-style embed — mirrors createShopPageEmbed's own marker/afford-check
// shape, adapted for guildShops' { currentAmount, amount, cost } items (no per-item id/name/
// description) and the GUILD's own bank/tier progress instead of a player's personal potatoes.
describe('createGuildShopPageEmbed', () => {
    const { guildShops } = require('../constants');
    const bankShop = guildShops.find(s => s.shopId === 'bankCapacity');
    const [tier0, tier1] = bankShop.items;

    test('marks owned/next/locked tiers correctly, including on a drifted (non-boundary) base value', () => {
        // base = 9,000,000 sits between tier0's currentAmount(0) and amount(10,000,000) —
        // same drift scenario guildShopFactory's own regression test covers.
        const progress = { shopId: 'bankCapacity', baseValue: 9000000, bankStored: 5000000 };
        const embed = embedFactory.createGuildShopPageEmbed(bankShop, [tier0, tier1], 0, 1, progress);

        expect(embed.data.fields[0].name).toContain('➡️');
        expect(embed.data.fields[1].name).toContain('🔒');
    });

    test('an owned (already-surpassed) tier is marked with a checkmark', () => {
        const progress = { shopId: 'bankCapacity', baseValue: tier1.amount, bankStored: 0 };
        const embed = embedFactory.createGuildShopPageEmbed(bankShop, [tier0], 0, 1, progress);

        expect(embed.data.fields[0].name).toContain('✅');
    });

    test('fully maxed out shows a maxed-out line instead of a next-tier callout', () => {
        const progress = { shopId: 'bankCapacity', baseValue: 999999999999, bankStored: 0 };
        const embed = embedFactory.createGuildShopPageEmbed(bankShop, [tier0], 0, 1, progress);

        expect(embed.data.description).toMatch(/Fully maxed out/i);
        expect(embed.data.description).not.toMatch(/Next up/i);
    });

    test('description shows an affordable next tier as affordable', () => {
        const progress = { shopId: 'bankCapacity', baseValue: 0, bankStored: tier0.cost };
        const embed = embedFactory.createGuildShopPageEmbed(bankShop, [tier0], 0, 1, progress);

        expect(embed.data.description).toMatch(/Next up/);
        expect(embed.data.description).toMatch(/can afford this/);
    });

    test('description shows an unaffordable next tier with the shortfall, against the GUILD bank not personal potatoes', () => {
        const progress = { shopId: 'bankCapacity', baseValue: 0, bankStored: 100 };
        const embed = embedFactory.createGuildShopPageEmbed(bankShop, [tier0], 0, 1, progress);

        expect(embed.data.description).toMatch(/need [\d,]+ more in the guild bank/);
    });

    test('without progress (no context), renders with no markers and no throw', () => {
        expect(() => embedFactory.createGuildShopPageEmbed(bankShop, [tier0, tier1], 0, 1)).not.toThrow();
        const embed = embedFactory.createGuildShopPageEmbed(bankShop, [tier0, tier1], 0, 1);
        expect(embed.data.fields[0].name).not.toMatch(/✅|➡️|🔒/);
    });
});

// lossAmount/mobName (2026-09-11, direct instruction: "fix the cinderroot raid loss embed
// to say what the loss amount and boss was so the person can make a better decision on if
// they should sacrifice cinderroot") — before this, the prompt gave zero information about
// what was actually being weighed against losing Cinderroot forever.
describe('createGuildCompanionSacrificePromptEmbed', () => {
    const companionFactory = require('../companionFactory');

    beforeEach(() => {
        companionFactory.getCompanionById.mockReturnValue({ id: 'cinderroot', name: 'Cinderroot, the Hoardwarden', thumbnailUrl: 'https://example.com/cinderroot.png' });
    });

    test('shows the loss amount and boss name when provided', () => {
        const embed = embedFactory.createGuildCompanionSacrificePromptEmbed(-613000, 'Malevolent Pineapple');
        expect(embed.data.description).toContain('613,000 potatoes');
        expect(embed.data.description).toContain('Malevolent Pineapple');
    });

    test('shows the absolute value of a negative loss amount, not a negative number', () => {
        const embed = embedFactory.createGuildCompanionSacrificePromptEmbed(-1839000, 'Grimtater, the Ghostly Potato Monarch');
        expect(embed.data.description).toContain('1,839,000 potatoes');
        expect(embed.data.description).not.toContain('-1,839,000');
    });

    test('degrades gracefully to the old wording when no loss context is passed', () => {
        expect(() => embedFactory.createGuildCompanionSacrificePromptEmbed()).not.toThrow();
        const embed = embedFactory.createGuildCompanionSacrificePromptEmbed();
        expect(embed.data.description).not.toContain('undefined');
        expect(embed.data.description).not.toContain('NaN');
    });
});

// Guild Raid Stat Reward (2026-09-20, systems/guilds.md's "Guild Raid Stat Reward:
// Technical Design", section 6) — the uniformity check is the whole point of this embed:
// a percentage grant (passiveAmount/bankCapacity) shows the real number only when every
// member's resolvedAmounts entry actually came out identical (most commonly because
// everyone hit the cap), otherwise a generic no-numbers line, per the product owner's own
// "without exact numbers" wording. workMultiplierAmount is flat (handleStatSplit, no
// resolvedAmounts at all) and always shows the real number.
describe('createGuildStatRewardEmbed', () => {
    test('workMultiplierAmount (flat, no resolvedAmounts) always shows the real number', () => {
        const hits = [{ label: 'Regular Raid Blessing', pool: [{ type: 'workMultiplierAmount', amount: 0.2 }] }];
        const embed = embedFactory.createGuildStatRewardEmbed('Some Guild', hits);
        expect(embed.data.description).toContain('+0.20x Work Multiplier to every member!');
    });

    test('a percentage grant whose resolvedAmounts are all identical shows the real number', () => {
        const hits = [{ label: 'Legendary Raid Blessing', pool: [{ type: 'passiveAmount', amount: 1.15, maxGainSweetPotato: 100000, resolvedAmounts: [100000, 100000, 100000] }] }];
        const embed = embedFactory.createGuildStatRewardEmbed('Some Guild', hits);
        expect(embed.data.description).toContain('+100,000 Passive Income to every member!');
    });

    test('a percentage grant whose resolvedAmounts genuinely differ shows a no-numbers line', () => {
        const hits = [{ label: 'Legendary Raid Blessing', pool: [{ type: 'bankCapacity', amount: 1.5, maxGainSweetPotato: 5000000, resolvedAmounts: [750000, 1000000] }] }];
        const embed = embedFactory.createGuildStatRewardEmbed('Some Guild', hits);
        expect(embed.data.description).toContain('Guild members got a Bank Capacity boost!');
        expect(embed.data.description).not.toMatch(/\d{3},\d{3}/); // no exact granted number anywhere
    });

    test('a single-member (or coincidentally-uniform) percentage grant with null entries filtered out still counts as uniform', () => {
        // A member whose own findUser lookup failed (raidFactory.handlePercentStatSplit
        // returns null for that slot) shouldn't make an otherwise-uniform grant register as
        // non-uniform — only the real, resolved amounts are compared.
        const hits = [{ label: 'Regular Raid Blessing', pool: [{ type: 'passiveAmount', amount: 1.15, maxGainSweetPotato: 100000, resolvedAmounts: [100000, null, 100000] }] }];
        const embed = embedFactory.createGuildStatRewardEmbed('Some Guild', hits);
        expect(embed.data.description).toContain('+100,000 Passive Income to every member!');
    });

    test('multiple hits (band + Guild Level 8+ bonus stacking) each render under their own label', () => {
        const hits = [
            { label: 'Elite Raid Blessing', pool: [{ type: 'workMultiplierAmount', amount: 0.4 }] },
            { label: 'Guild Level 8+ Bonus Blessing', pool: [{ type: 'workMultiplierAmount', amount: 0.2 }] },
        ];
        const embed = embedFactory.createGuildStatRewardEmbed('Some Guild', hits);
        expect(embed.data.description).toContain('**Elite Raid Blessing:**');
        expect(embed.data.description).toContain('**Guild Level 8+ Bonus Blessing:**');
    });
});

// Titles (systems/titles.md, section 7) — /titles' single-embed browse-all view.
describe('createTitlesPageEmbed', () => {
    const { Titles } = require('../constants');

    test('renders one field per title, all fitting in a single embed (under the 25-field cap)', () => {
        const progressList = Titles.map(title => ({ title, isUnlocked: false, currentValue: 0 }));
        const embed = embedFactory.createTitlesPageEmbed('Player', progressList);
        expect(embed.data.fields).toHaveLength(Titles.length);
        expect(embed.data.description).toContain(`0 / ${Titles.length} unlocked`);
    });

    test('an unlocked title shows a checkmark and its flavor text, no progress fraction', () => {
        const title = Titles.find(t => t.id === 'reborn_spud');
        const progressList = [{ title, isUnlocked: true, currentValue: 1 }];
        const embed = embedFactory.createTitlesPageEmbed('Player', progressList);
        const field = embed.data.fields[0];
        expect(field.name).toContain('✅');
        expect(field.value).toBe(title.description);
    });

    test('a locked stat-backed title shows a lock and current/threshold progress', () => {
        const title = Titles.find(t => t.id === 'cycle_of_harvest'); // rebirthCount >= 5
        const progressList = [{ title, isUnlocked: false, currentValue: 2 }];
        const embed = embedFactory.createTitlesPageEmbed('Player', progressList);
        const field = embed.data.fields[0];
        expect(field.name).toContain('🔒');
        expect(field.value).toContain('(2 / 5)');
    });

    test('a locked guildLevel title shows progress against minLevel, not a stat threshold', () => {
        const title = Titles.find(t => t.id === 'warlord_of_the_realm'); // guildLevel minLevel 10
        const progressList = [{ title, isUnlocked: false, currentValue: 5 }];
        const embed = embedFactory.createTitlesPageEmbed('Player', progressList);
        const field = embed.data.fields[0];
        expect(field.value).toContain('(5 / 10)');
    });

    // Seasonal Festivals' own condition type (systems/seasonal-festivals.md) — binary, so a
    // locked one always reads "0 / 1" regardless of currentValue, same as a not-yet-reached
    // guildLevel title reads "X / minLevel" rather than crashing on an undefined threshold.
    test('a locked festivalCosmetic title shows binary 0/1 progress, not a crash on undefined threshold', () => {
        const title = { id: 'test_festival_title', label: 'Test Title', description: 'Own a test cosmetic', condition: { type: 'festivalCosmetic', cosmeticId: 'harvest_festival_banner' } };
        const progressList = [{ title, isUnlocked: false, currentValue: 0 }];
        const embed = embedFactory.createTitlesPageEmbed('Player', progressList);
        const field = embed.data.fields[0];
        expect(field.name).toContain('🔒');
        expect(field.value).toContain('(0 / 1)');
    });

    test('an unlocked festivalCosmetic title shows its flavor text, no progress fraction', () => {
        const title = { id: 'test_festival_title', label: 'Test Title', description: 'Own a test cosmetic', condition: { type: 'festivalCosmetic', cosmeticId: 'harvest_festival_banner' } };
        const progressList = [{ title, isUnlocked: true, currentValue: 1 }];
        const embed = embedFactory.createTitlesPageEmbed('Player', progressList);
        const field = embed.data.fields[0];
        expect(field.name).toContain('✅');
        expect(field.value).toBe(title.description);
    });
});

// Bank Capacity's final regrade tier's real increase (+100,000,000,000) is the "you never
// have to worry about bank space again" milestone — the same threshold /bank and /profile
// show as "Unlimited" — rather than an oddly specific huge number. 2026-09-27, direct
// instruction. willMaxBankCapacity is computed by regrade.js and threaded through as a new
// trailing param on all three regrade embeds; these tests lock in the actual rendered text.
describe('regrade embeds show "Unlimited" instead of the raw increase when a Bank Capacity attempt would max it out', () => {
    test('createRegradePreviewEmbed: willMaxBankCapacity true replaces the raw increase', () => {
        const embed = embedFactory.createRegradePreviewEmbed('Player', 'user-1', null, 5000000000, 'Bank Capacity', 4000000000, 3000000000, 100000000000, 0.02, 0, true);
        const field = embed.data.fields.find(f => f.name === 'Increase On Success:');
        expect(field.value).toBe('Unlimited (fully maxes Bank Capacity!)');
        expect(field.value).not.toContain('100,000,000,000');
    });

    test('createRegradePreviewEmbed: willMaxBankCapacity false (default) shows the raw increase, unchanged from before', () => {
        const embed = embedFactory.createRegradePreviewEmbed('Player', 'user-1', null, 1000000, 'Bank Capacity', 1000000000, 500000000, 200000000, 0.5, 0);
        const field = embed.data.fields.find(f => f.name === 'Increase On Success:');
        expect(field.value).toBe('+200,000,000 potatoes');
    });

    test('createRegradeEmbed: a successful maxing attempt shows Unlimited on both the New and Increase fields', () => {
        const embed = embedFactory.createRegradeEmbed('Player', 'user-1', null, 2000000000, 'Bank Capacity', 104000000000, 100000000000, 0.02, 0, -3000000000, 0, null, true);
        const newField = embed.data.fields.find(f => f.name === 'New Bank Capacity:');
        const increaseField = embed.data.fields.find(f => f.name === 'Increase Amount:');
        expect(newField.value).toBe('Unlimited potatoes');
        expect(increaseField.value).toBe('Unlimited (Bank Capacity Maxed!)');
    });

    test('createRegradeEmbed: willMaxBankCapacity false (default) shows the raw new amount/increase, unchanged from before', () => {
        const embed = embedFactory.createRegradeEmbed('Player', 'user-1', null, 500000000, 'Bank Capacity', 1200000000, 200000000, 0.45, 0, -500000000);
        const newField = embed.data.fields.find(f => f.name === 'New Bank Capacity:');
        const increaseField = embed.data.fields.find(f => f.name === 'Increase Amount:');
        expect(newField.value).toBe('1,200,000,000 potatoes');
        expect(increaseField.value).toBe('200,000,000');
    });

    test('createRegradeTiersPageEmbed: a row flagged willMaxBankCapacity shows Unlimited instead of its own +increase', () => {
        const tierRows = [
            { tier: { cost: 2500000000, increase: 800000000, chance: 0.03 }, index: 8, isCurrent: false, willMaxBankCapacity: false },
            { tier: { cost: 3000000000, increase: 100000000000, chance: 0.02 }, index: 9, isCurrent: true, willMaxBankCapacity: true },
        ];
        const embed = embedFactory.createRegradeTiersPageEmbed('Bank Capacity', tierRows, 0, 1, 'potatoes');
        expect(embed.data.fields[0].value).toContain('+800,000,000 potatoes');
        expect(embed.data.fields[1].value).toContain('Unlimited (maxes Bank Capacity!)');
        expect(embed.data.fields[1].value).not.toContain('100,000,000,000');
    });
});

// /festival's boosted-odds callout (2026-09-28, player-reported: "Nothing said poison had 50%
// more chance to be found") — activeFestival.oddsOverride was always live and applied to every
// /work roll, but no player-facing surface named which encounter or by how much until now.
describe('createFestivalStatusEmbed — boosted-odds callout', () => {
    function progress() {
        return [{
            objective: { name: 'Brave the Frost Roads', description: 'desc' },
            isCompleted: false, progress: 10, tiersCompleted: 0, totalTiers: 3, nextTierThreshold: 100,
        }];
    }

    test('a live oddsOverride adds a "Boosted Odds" field naming the encounter and percent, as the FIRST field', () => {
        const activeFestival = { festivalId: 'frost_fair', endsAt: Date.now() + 100000, oddsOverride: { scenario: 'poison', multiplier: 1.5 } };
        const embed = embedFactory.createFestivalStatusEmbed('Player', activeFestival, progress(), 100);

        const field = embed.data.fields[0];
        expect(field.name).toBe('🎲 Boosted Odds');
        expect(field.value).toBe('+50% chance to encounter a Poison Potato while working this season!');
    });

    test('no oddsOverride: no "Boosted Odds" field at all', () => {
        const activeFestival = { festivalId: 'frost_fair', endsAt: Date.now() + 100000, oddsOverride: null };
        const embed = embedFactory.createFestivalStatusEmbed('Player', activeFestival, progress(), 100);

        expect(embed.data.fields.some(f => f.name === '🎲 Boosted Odds')).toBe(false);
    });
});

// /work-odds (2026-09-28, direct instruction: "add a command that shows a user ephemerally
// via embed their /work command's full list of encounters and the % chance of each").
describe('createWorkOddsEmbed', () => {
    test('renders one line per scenario in the Encounter Odds field, and boost notes in the description', () => {
        const odds = [
            { label: 'Golden Potato', percentText: '0.10%' },
            { label: 'Poison Potato', percentText: '1.50%' },
        ];
        const embed = embedFactory.createWorkOddsEmbed('Player', odds, ['Poison Potato is boosted +50% by this season\'s festival.']);

        expect(embed.data.title).toContain('Player');
        expect(embed.data.description).toContain('boosted +50%');
        const field = embed.data.fields.find(f => f.name === 'Encounter Odds:');
        expect(field.value).toBe('Golden Potato: **0.10%**\nPoison Potato: **1.50%**');
    });

    test('no boost notes: description falls back to a generic line, not an empty string', () => {
        const embed = embedFactory.createWorkOddsEmbed('Player', [{ label: 'Regular Work', percentText: '87.25%' }], []);

        expect(embed.data.description.length).toBeGreaterThan(0);
        expect(embed.data.description).not.toContain('boosted');
    });
});

// New third profile page (2026-09-30, direct instruction: "Add a new third page to the
// profile embed that includes an individual players work encounter counts. For metal
// encounters include fail and success"). Reuses eventFactory.js's own SCENARIO_LABELS —
// the same canonical label map /work-odds already uses — so a scenario's label can't read
// differently on the two commands.
describe('createUserEmbed page 3 — Work Encounter Counts', () => {
    function baseUserDetails(overrides = {}) {
        return {
            rebirthCount: 0,
            companions: { ownedCount: 0 },
            guildId: 0,
            isMercenary: false,
            potatoes: 0,
            bankStored: 0,
            starches: 0,
            workMultiplierAmount: 1,
            passiveAmount: 0,
            bankCapacity: 50000,
            maxStarches: 250,
            workCount: 0,
            loginStreak: 0,
            records: {},
            totalEarnings: 0,
            totalLosses: 0,
            sweetPotatoBuffs: { workMultiplierAmount: 0, passiveAmount: 0, bankCapacity: 0 },
            regrades: {
                workMulti: { regradeAmount: 0, failStack: 0 },
                passiveAmount: { regradeAmount: 0, failStack: 0 },
                bankCapacity: { regradeAmount: 0, failStack: 0 }
            },
            ...overrides
        };
    }

    test('createUserEmbed(pageIndex 2) shows Page 3 / 3 and each encounter type\'s own count, with Metal split into Success/Failure', async () => {
        const workScenarioCounts = {
            regular: 40, large: 5, sweet: 6, taro: 7, poison: 8,
            metalSuccess: 2, metalFailure: 9, golden: 1, companion: 10,
            ancient: 3, mimic: 4, mimicKilled: 1, goldenYam: 1,
        };
        // workCount left at baseUserDetails' default (0) — every BASE_WORK_PROBABILITY-
        // scaled expected count is then 0 too, so every nonzero actual count here reads as
        // "above expected" (🔹). The indicator's own above/below/equal logic is exercised
        // precisely in the dedicated test below instead; this test's job is just the label
        // text/order/Metal-split content, unaffected by the indicator feature.
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', baseUserDetails({ workScenarioCounts }), 2);

        expect(embed.data.description).toContain('Page 3 / 3');
        const field = embed.data.fields.find(f => f.name === 'Work Encounter Counts:');
        expect(field.value).toBe(
            'Golden Potato: 1 🔹\n'
            + 'Golden Yam: 1 🔹\n'
            + 'Poison Potato: 8 🔹\n'
            + 'Large Potato: 5 🔹\n'
            + 'Metal Potato — Success: 2 🔹\n'
            + 'Metal Potato — Failure: 9 🔹\n'
            + 'Sweet Potato: 6 🔹\n'
            + 'Wandering Companion: 10 🔹\n'
            + 'Taro Trader: 7 🔹\n'
            + 'Ancient Potato: 3 🔹\n'
            + 'Mimic Potato: 4 🔹\n'
            + 'Regular Work: 40 🔹'
        );
    });

    // Above/below-expected indicator (2026-09-30, direct instruction: "color the numbers
    // or some other indicator to show if they are above or below the expected number... for
    // the base encounter chances"). workCount: 1000 against BASE_WORK_PROBABILITY gives
    // clean expected counts (golden/goldenYam expected 1, poison expected 10, large
    // expected 40, metal overall expected 10 -> success 1/failure 9 via
    // Work.METAL_SUCCESS_CHANCE, sweet expected 20, companion expected 15, taro expected
    // 20, ancient expected 0.5 -> rounds to 1, mimic expected 10, regular expected 872.5 ->
    // rounds to 873) — each scenario's actual count below is deliberately set above, at, or
    // below that rounded expected value to exercise all three indicator states.
    // Diamonds (same-day follow-up, direct instruction: ":small_orange_diamond: for lower
    // than expected and :small_blue_diamond: for higher than expected") replaced the
    // original up/down triangles — same logic, just 🔹/🔸 instead of 🔺/🔻.
    test('shows 🔹 for an above-expected count, 🔸 for below-expected, and no indicator when a count matches its expected value', async () => {
        const workScenarioCounts = {
            golden: 2,        // expected 1 -> above
            goldenYam: 1,     // expected 1 -> equal
            poison: 5,        // expected 10 -> below
            large: 40,        // expected 40 -> equal
            metalSuccess: 3,  // expected 1 -> above
            metalFailure: 2,  // expected 9 -> below
            sweet: 20,        // expected 20 -> equal
            companion: 20,    // expected 15 -> above
            taro: 10,         // expected 20 -> below
            ancient: 1,       // expected 0.5 (rounds to 1) -> equal
            mimic: 10,        // expected 10 -> equal
            regular: 900,     // expected 872.5 (rounds to 873) -> above
        };
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', baseUserDetails({ workCount: 1000, workScenarioCounts }), 2);

        const field = embed.data.fields.find(f => f.name === 'Work Encounter Counts:');
        expect(field.value).toBe(
            'Golden Potato: 2 🔹\n'
            + 'Golden Yam: 1\n'
            + 'Poison Potato: 5 🔸\n'
            + 'Large Potato: 40\n'
            + 'Metal Potato — Success: 3 🔹\n'
            + 'Metal Potato — Failure: 2 🔸\n'
            + 'Sweet Potato: 20\n'
            + 'Wandering Companion: 20 🔹\n'
            + 'Taro Trader: 10 🔸\n'
            + 'Ancient Potato: 1\n'
            + 'Mimic Potato: 10\n'
            + 'Regular Work: 900 🔹'
        );
    });

    // findUser's self-healing backfills workScenarioCounts on any pre-existing account, but
    // this page shouldn't throw/show "undefined" for a caller that skips findUser (mirrors
    // this same describe's "records" `|| {}` guard right above it in createUserEmbed itself).
    test('a missing workScenarioCounts field renders every count as 0, not undefined/NaN', async () => {
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', baseUserDetails(), 2);

        const field = embed.data.fields.find(f => f.name === 'Work Encounter Counts:');
        expect(field.value).toBe(
            'Golden Potato: 0\n'
            + 'Golden Yam: 0\n'
            + 'Poison Potato: 0\n'
            + 'Large Potato: 0\n'
            + 'Metal Potato — Success: 0\n'
            + 'Metal Potato — Failure: 0\n'
            + 'Sweet Potato: 0\n'
            + 'Wandering Companion: 0\n'
            + 'Taro Trader: 0\n'
            + 'Ancient Potato: 0\n'
            + 'Mimic Potato: 0\n'
            + 'Regular Work: 0'
        );
    });

    test('page 2 (Activity & Records) is unaffected by the new third page — pageIndex 1 still resolves to it', async () => {
        const embed = await embedFactory.createUserEmbed('user-1', 'Player', 'hash', baseUserDetails(), 1);

        expect(embed.data.description).toContain('Page 2 / 3');
        expect(embed.data.fields.some(f => f.name === 'Work Count:')).toBe(true);
        expect(embed.data.fields.some(f => f.name === 'Work Encounter Counts:')).toBe(false);
    });
});
