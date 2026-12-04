// Metal Potato Medley wins post to the Big Events channel (2026-12-04, direct instruction: "add potato medley and metal king
// wins to the big events channel"). Same mocking approach as takeBountyBigEvents.test.js.
const mockPostBigEvent = jest.fn(async () => {});

jest.mock('../../../utils/dynamoHandler');
jest.mock('../../../utils/bigEventsChannel', () => {
    const actual = jest.requireActual('../../../utils/bigEventsChannel');
    return { ...actual, postBigEvent: mockPostBigEvent };
});

const dynamoHandler = require('../../../utils/dynamoHandler');
const { runBountyAttempt } = require('../takeBounty');

const fakeClient = { user: { id: 'house-account' } };

function fakeInteraction() {
    return {
        deferReply: jest.fn().mockResolvedValue(), editReply: jest.fn().mockResolvedValue(), followUp: jest.fn().mockResolvedValue(),
        user: { id: 'user-1', username: 'User', displayName: 'User' },
    };
}

function baseUser(overrides = {}) {
    return {
        userId: 'user-1', username: 'User', potatoes: 1000000, totalEarnings: 1000, totalLosses: 0, starches: 0, isMercenary: true,
        mercenaryBountyWinCount: 0, mercenaryNotoriety: 0, bountyTimer: 0, workMultiplierAmount: 2, passiveAmount: 100000, bankCapacity: 1000000,
        guildId: 0, rebirthCount: 0, sweetPotatoBuffs: { workMultiplierAmount: 0, passiveAmount: 0, bankCapacity: 0 },
        companions: { owned: [], active: null, ownedCount: 0, mythicOwnedCount: 0 }, achievements: [], ...overrides,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    dynamoHandler.updateUserFields.mockResolvedValue();
    dynamoHandler.updateIfNewRecord.mockResolvedValue();
    dynamoHandler.addUserDatabase.mockResolvedValue();
    dynamoHandler.addStatFields.mockResolvedValue();
    dynamoHandler.getActiveSpudKeepBuff.mockResolvedValue(undefined);
    dynamoHandler.getActiveSpudKeepCooldownBuff.mockResolvedValue(undefined);
    dynamoHandler.getCachedServerTotal.mockResolvedValue(1000000);
    dynamoHandler.getCatchUpBonus.mockResolvedValue(0);
    dynamoHandler.findUser.mockResolvedValue(baseUser());
});

async function bounty(randoms) {
    const spy = jest.spyOn(Math, 'random');
    randoms.forEach(v => spy.mockReturnValueOnce(v));
    spy.mockReturnValue(0.9999);
    try {
        await runBountyAttempt(fakeClient, fakeInteraction(), 'user-1', 'User', 'User', 'regular', false, 0);
    } finally {
        spy.mockRestore();
    }
}

describe('Metal Potato Medley Big Events post', () => {
    test('a Medley win posts exactly one Medley event (and not also Against All Odds), with odds, reward and all three stat tracks', async () => {
        // tier pick; Medley roll .001 < 1%; win check 0 (power 2 vs difficulty 900, a long shot); reward rangeRoll
        await bounty([0, 0.001, 0, 0.5]);

        expect(mockPostBigEvent).toHaveBeenCalledTimes(1);
        const [payload] = mockPostBigEvent.mock.calls[0];
        expect(payload.title).toBe('✨ Metal Potato Medley!');
        expect(payload.description).toContain('Bounty');
        const names = payload.fields.map(f => f.name);
        expect(names).toEqual(expect.arrayContaining(['Adventurer', 'Odds', 'Reward', 'Stats Granted']));
        expect(payload.fields.find(f => f.name === 'Stats Granted').value).toBe('Work Multiplier, Passive Income, Bank Capacity');
    });

    test('a lost Medley roll posts nothing', async () => {
        await bounty([0, 0.001, 0.9999]); // win check misses
        expect(mockPostBigEvent).not.toHaveBeenCalled();
    });

    test('an ordinary long-shot win still posts Against All Odds, unchanged', async () => {
        // tier pick 0 (Regular band), no Medley (.5), win check 0 (long shot), scenario, rangeRoll
        await bounty([0, 0.5, 0, 0, 0.5]);
        const titles = mockPostBigEvent.mock.calls.map(([p]) => p.title);
        expect(titles).toContain('🔥 Against All Odds!');
        expect(titles).not.toContain('✨ Metal Potato Medley!');
    });
});
