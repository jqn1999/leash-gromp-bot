// Big Events Channel (2026-09-16 follow-up, direct instruction — "add mythic and above
// companions or the tower/yukon/guild companions to the big events"). Bot-side counterpart
// to financial-project's own postBigEvent — see systems/server-activity-channel.md.
jest.mock('../dynamoHandler');

const dynamoHandler = require('../dynamoHandler');
const {
    postBigEvent,
    isBigEventCompanion,
    describeCompanion,
    playerField,
    rewardField,
    oddsField,
    guildField,
    companionField,
    sourceField,
    statsGrantedField,
    BIG_EVENT_WIN_CHANCE_THRESHOLD,
    BIG_EVENT_WORK_ENCOUNTERS,
    BIG_EVENT_WORK_LABELS,
    BIG_EVENT_WORK_TITLES,
    SCENARIO_COLOR,
    LONG_SHOT_WIN_COLOR,
    RARE_COMPANION_COLOR,
} = require('../bigEventsChannel');

const mythic = { id: 'mochi', name: 'Mochi', rarity: 'mythic' };
const heirloom = { id: 'yamimic', name: 'Yamimic, the Thousand-Faced', rarity: 'heirloom' };
const commonCompanion = { id: 'sprout', name: 'Sprout', rarity: 'common' };
const legendaryNoDropSource = { id: 'spudsprite', name: 'Spudsprite', rarity: 'legendary' };
const yukon = { id: 'yukon', name: 'Yukon, the Highwayman', rarity: 'legendary', dropSource: 'bounty' };
const cinderroot = { id: 'cinderroot', name: 'Cinderroot, the Hoardwarden', rarity: 'legendary', dropSource: 'guildRaid' };
const bastion = { id: 'bastion', name: 'Bastion, the Tower Warden', rarity: 'legendary', dropSource: 'tower' };

describe('isBigEventCompanion', () => {
    test('true for Mythic rarity', () => {
        expect(isBigEventCompanion(mythic)).toBe(true);
    });

    test('true for Heirloom rarity', () => {
        expect(isBigEventCompanion(heirloom)).toBe(true);
    });

    test('false for Common/Legendary companions with no special dropSource', () => {
        expect(isBigEventCompanion(commonCompanion)).toBe(false);
        expect(isBigEventCompanion(legendaryNoDropSource)).toBe(false);
    });

    test('true for Yukon (dropSource: bounty) despite being Legendary, not Mythic+', () => {
        expect(isBigEventCompanion(yukon)).toBe(true);
    });

    test('true for Cinderroot (dropSource: guildRaid)', () => {
        expect(isBigEventCompanion(cinderroot)).toBe(true);
    });

    test('true for Bastion (dropSource: tower)', () => {
        expect(isBigEventCompanion(bastion)).toBe(true);
    });
});

describe('describeCompanion', () => {
    test('formats name and rarity label', () => {
        expect(describeCompanion(mythic)).toBe('Mochi (Mythic)');
        expect(describeCompanion(heirloom)).toBe('Yamimic, the Thousand-Faced (Heirloom)');
        expect(describeCompanion(yukon)).toBe('Yukon, the Highwayman (Legendary)');
    });
});

// Widened same day (direct instruction — "I also wanted the big events to generally
// include normal discord bot commands too for the golden and metals and such") to also
// cover real Discord commands, not just the website — see work.js/takeBounty.js/
// robNpc.js/startRaid.js's own call sites. These constants are what those files share.
describe('BIG_EVENT_WIN_CHANCE_THRESHOLD / BIG_EVENT_WORK_ENCOUNTERS / BIG_EVENT_WORK_LABELS', () => {
    test('win-chance threshold is 30%, matching financial-project\'s own constant', () => {
        expect(BIG_EVENT_WIN_CHANCE_THRESHOLD).toBe(0.30);
    });

    test('encounter set covers exactly golden/metalSuccess/ancient/goldenYam', () => {
        expect([...BIG_EVENT_WORK_ENCOUNTERS].sort()).toEqual(['ancient', 'golden', 'goldenYam', 'metalSuccess'].sort());
        expect(BIG_EVENT_WORK_ENCOUNTERS.has('regular')).toBe(false);
        expect(BIG_EVENT_WORK_ENCOUNTERS.has('metalFailure')).toBe(false);
    });

    test('every encounter in the set has a matching label', () => {
        for (const type of BIG_EVENT_WORK_ENCOUNTERS) {
            expect(typeof BIG_EVENT_WORK_LABELS[type]).toBe('string');
        }
    });

    test('every encounter in the set has a matching embed title', () => {
        for (const type of BIG_EVENT_WORK_ENCOUNTERS) {
            expect(typeof BIG_EVENT_WORK_TITLES[type]).toBe('string');
        }
    });
});

// Per-scenario colors (2026-09-18, direct instruction — "mess with the web events and big
// events colors... assign different colors to scenarios and grey for normal work"). Color
// follows the scenario's own flavor, not win/loss — e.g. Poison is green despite being a
// loss, Metal Potato is the same steel color whether it succeeds or fails.
describe('SCENARIO_COLOR', () => {
    const ALL_ENCOUNTER_TYPES = ['regular', 'golden', 'goldenYam', 'metalSuccess', 'metalFailure', 'ancient', 'poison', 'sweet', 'large', 'taro', 'mimic', 'companion'];

    test('has an entry for every work encounter type', () => {
        for (const type of ALL_ENCOUNTER_TYPES) {
            expect(typeof SCENARIO_COLOR[type]).toBe('number');
        }
    });

    test('regular (plain work, no rare mob) is grey', () => {
        expect(SCENARIO_COLOR.regular).toBe(0x99AAB5);
    });

    test('metalSuccess and metalFailure share the same color (outcome does not drive color)', () => {
        expect(SCENARIO_COLOR.metalSuccess).toBe(SCENARIO_COLOR.metalFailure);
    });

    test('golden keeps the original Gold used everywhere else in this file', () => {
        expect(SCENARIO_COLOR.golden).toBe(0xFFD700);
    });

    test('every scenario color is distinct (no accidental collisions) except the deliberate metalSuccess/metalFailure pair', () => {
        const { metalFailure, ...rest } = SCENARIO_COLOR;
        const values = Object.values(rest);
        expect(new Set(values).size).toBe(values.length);
    });

    test('LONG_SHOT_WIN_COLOR and RARE_COMPANION_COLOR are defined and distinct from Gold', () => {
        expect(typeof LONG_SHOT_WIN_COLOR).toBe('number');
        expect(typeof RARE_COMPANION_COLOR).toBe('number');
        expect(LONG_SHOT_WIN_COLOR).not.toBe(0xFFD700);
        expect(RARE_COMPANION_COLOR).not.toBe(0xFFD700);
    });

    test('RARE_COMPANION_COLOR matches the companion work-scenario color (one unified "companion" hue)', () => {
        expect(RARE_COMPANION_COLOR).toBe(SCENARIO_COLOR.companion);
    });
});

// Structure pass (2026-09-18, direct instruction — "give them more details and
// structure... so they feel better and more alive"). postBigEvent's signature changed from
// a flat pre-formatted message string to a structured {title, description, fields} object —
// every assertion below checks the real embed shape (title/fields/footer/timestamp), not
// just a description string.
describe('postBigEvent', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        global.fetch = jest.fn().mockResolvedValue({ ok: true });
    });

    afterEach(() => {
        delete global.fetch;
    });

    test('does nothing when no big events channel is configured', async () => {
        dynamoHandler.getStatDatabase.mockResolvedValue(undefined);

        await postBigEvent({ title: 'Test', description: 'test message' });

        expect(global.fetch).not.toHaveBeenCalled();
    });

    test('does nothing when the stored doc has no webhookUrl', async () => {
        dynamoHandler.getStatDatabase.mockResolvedValue({ channelId: 'chan-1' });

        await postBigEvent({ title: 'Test', description: 'test message' });

        expect(global.fetch).not.toHaveBeenCalled();
    });

    test('posts a structured Gold embed (title, description, fields, footer, timestamp) to the configured webhook', async () => {
        dynamoHandler.getStatDatabase.mockResolvedValue({ webhookUrl: 'https://discord.com/api/webhooks/big/token' });
        const fixedNow = new Date('2026-09-18T00:00:00.000Z');
        const dateSpy = jest.spyOn(global, 'Date').mockImplementation((...args) => args.length ? new (jest.requireActual('Date'))(...args) : fixedNow);

        const fields = [{ name: 'Adventurer', value: 'Someone', inline: true }];
        await postBigEvent({ title: '✨ Golden Potato!', description: '**Someone** found something amazing!', fields });

        dateSpy.mockRestore();

        expect(dynamoHandler.getStatDatabase).toHaveBeenCalledWith('server_big_events_channel');
        expect(global.fetch).toHaveBeenCalledWith('https://discord.com/api/webhooks/big/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                embeds: [{
                    title: '✨ Golden Potato!',
                    description: '**Someone** found something amazing!',
                    color: 0xFFD700,
                    fields,
                    footer: { text: 'Gromp Big Events' },
                    timestamp: fixedNow.toISOString(),
                }],
            }),
        });
    });

    test('defaults fields to an empty array when omitted', async () => {
        dynamoHandler.getStatDatabase.mockResolvedValue({ webhookUrl: 'https://discord.com/api/webhooks/big/token' });

        await postBigEvent({ title: 'Test', description: 'test message' });

        const body = JSON.parse(global.fetch.mock.calls[0][1].body);
        expect(body.embeds[0].fields).toEqual([]);
    });

    // Per-scenario colors (2026-09-18, direct instruction — "assign different colors to
    // scenarios and grey for normal work") — postBigEvent now takes an explicit `color`
    // per call, falling back to Gold only when the caller doesn't pass one.
    test('uses an explicit color when passed, instead of the Gold default', async () => {
        dynamoHandler.getStatDatabase.mockResolvedValue({ webhookUrl: 'https://discord.com/api/webhooks/big/token' });

        await postBigEvent({ title: 'Poison Potato', description: 'test message', color: SCENARIO_COLOR.poison });

        const body = JSON.parse(global.fetch.mock.calls[0][1].body);
        expect(body.embeds[0].color).toBe(SCENARIO_COLOR.poison);
        expect(body.embeds[0].color).not.toBe(0xFFD700);
    });

    test('a fetch failure is swallowed, never thrown back to the caller', async () => {
        dynamoHandler.getStatDatabase.mockResolvedValue({ webhookUrl: 'https://discord.com/api/webhooks/big/token' });
        global.fetch.mockRejectedValue(new Error('network blip'));

        await expect(postBigEvent({ title: 'Test', description: 'test message' })).resolves.toBeUndefined();
    });

    test('a getStatDatabase failure is also swallowed', async () => {
        dynamoHandler.getStatDatabase.mockRejectedValue(new Error('dynamo blip'));

        await expect(postBigEvent({ title: 'Test', description: 'test message' })).resolves.toBeUndefined();
        expect(global.fetch).not.toHaveBeenCalled();
    });
});

// Field builders (2026-09-18) — shared by every real call site (work.js/takeBounty.js/
// robNpc.js/startRaid.js/enter-tower.js) so the exact wording/shape can't drift between them.
describe('field builders', () => {
    test('playerField', () => {
        expect(playerField('Someone')).toEqual({ name: 'Adventurer', value: 'Someone', inline: true });
    });

    // equippedTitle (systems/titles.md, "more places titles show up" pass, 2026-09-27) —
    // optional so every pre-existing call site (no second arg) is unaffected.
    test('playerField with an equipped title appends its short label', () => {
        expect(playerField('Someone', 'reborn_spud')).toEqual({ name: 'Adventurer', value: 'Someone, the Reborn', inline: true });
    });

    test('playerField with an unrecognized title id falls back to just the name', () => {
        expect(playerField('Someone', 'not_a_real_title')).toEqual({ name: 'Adventurer', value: 'Someone', inline: true });
    });

    test('rewardField defaults currency to potatoes', () => {
        expect(rewardField(12345)).toEqual({ name: 'Reward', value: '12,345 potatoes', inline: true });
    });

    test('rewardField accepts an explicit currency', () => {
        expect(rewardField(500, 'starches')).toEqual({ name: 'Reward', value: '500 starches', inline: true });
    });

    test('oddsField rounds to the nearest percent', () => {
        expect(oddsField(0.184)).toEqual({ name: 'Odds', value: '18%', inline: true });
    });

    test('guildField', () => {
        expect(guildField('Some Guild')).toEqual({ name: 'Guild', value: 'Some Guild', inline: true });
    });

    test('companionField reuses describeCompanion', () => {
        expect(companionField(mythic)).toEqual({ name: 'Companion', value: 'Mochi (Mythic)', inline: true });
    });

    test('sourceField', () => {
        expect(sourceField('Bounty Reward')).toEqual({ name: 'Found', value: 'Bounty Reward', inline: true });
    });

    // Guild Raid Stat Reward parity pass (2026-09-20) — shared "Stats Granted" field for
    // every merc-side long-shot post (takeBounty.js/robNpc.js/confrontRival.js) enriched
    // with a stat-reward hit.
    test('statsGrantedField maps grant-entry types to their display labels, comma-joined', () => {
        expect(statsGrantedField(['workMultiplierAmount', 'passiveAmount', 'bankCapacity'])).toEqual({
            name: 'Stats Granted',
            value: 'Work Multiplier, Passive Income, Bank Capacity',
            inline: false,
        });
    });

    test('statsGrantedField falls back to the raw type string for an unrecognized type', () => {
        expect(statsGrantedField(['someNewTrack'])).toEqual({
            name: 'Stats Granted',
            value: 'someNewTrack',
            inline: false,
        });
    });
});

// Metal Potato Medley / Metal King builders (2026-12-04).
describe('buildMetalPotatoMedleyEvent / buildMetalKingEvent', () => {
    const channel = require('../bigEventsChannel');

    test('Medley event: title, source in the description, optional fields only when there is a value', () => {
        const full = channel.buildMetalPotatoMedleyEvent({ userDisplayName: 'Ada', successChance: 0.0123, rewardAmount: 5000, source: 'Stat Bounty' });
        expect(full.title).toBe('✨ Metal Potato Medley!');
        expect(full.description).toBe('**Ada** hit a Metal Potato Medley on a Stat Bounty!');
        expect(full.fields.map(f => f.name)).toEqual(['Adventurer', 'Odds', 'Reward', 'Stats Granted']);
        expect(full.fields.find(f => f.name === 'Odds').value).toBe('1%');
        expect(full.color).toBe(channel.SCENARIO_COLOR.metalSuccess);

        const bare = channel.buildMetalPotatoMedleyEvent({ userDisplayName: 'Ada' });
        expect(bare.fields.map(f => f.name)).toEqual(['Adventurer', 'Stats Granted']);
    });

    test('Metal King event: names the guild, omits Reward for a stat raid that pays no potatoes', () => {
        const withPotatoes = channel.buildMetalKingEvent({ userDisplayName: 'Ada', guildName: 'The Roots', successChance: 0.2, rewardAmount: 123456789 });
        expect(withPotatoes.title).toBe('👑 Metal King Felled!');
        expect(withPotatoes.description).toBe('**Ada** led **The Roots** to victory over the Metal King!');
        expect(withPotatoes.fields.map(f => f.name)).toEqual(['Adventurer', 'Guild', 'Odds', 'Reward', 'Stats Granted']);

        const statRaid = channel.buildMetalKingEvent({ userDisplayName: 'Ada', guildName: 'The Roots', successChance: 0.2, rewardAmount: 0 });
        expect(statRaid.fields.map(f => f.name)).toEqual(['Adventurer', 'Guild', 'Odds', 'Stats Granted']);
    });

    test('both always list all three permanent stat tracks', () => {
        const ev = channel.buildMetalKingEvent({ userDisplayName: 'Ada', guildName: 'G' });
        expect(ev.fields.find(f => f.name === 'Stats Granted').value).toBe('Work Multiplier, Passive Income, Bank Capacity');
    });
});
