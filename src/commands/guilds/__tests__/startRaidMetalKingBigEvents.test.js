// Metal King wins post to the Big Events channel (2026-12-04, direct instruction: "add potato medley and metal king wins to the
// big events channel"). Same mocking approach as startRaidStatReward.test.js: the real runStartRaidFlow, RaidFactory's split
// methods mocked, postBigEvent mocked while its field builders stay real.
const mockHandlePotatoSplit = jest.fn(async (raidList, amount) => Math.round(amount / raidList.length));
const mockHandlePotatoSplitByShare = jest.fn(async (raidListByMulti, amount) =>
    raidListByMulti.map(m => ({ ...m, raidSplitAmount: Math.round(m.raidShare * amount) })));
const mockHandleStatSplit = jest.fn(async () => {});
const mockHandlePercentStatSplit = jest.fn(async (raidList) => raidList.map(() => 12345));
const mockIncrementCounter = jest.fn(async () => {});
const mockPostBigEvent = jest.fn(async () => {});

jest.mock('../../../utils/dynamoHandler');
jest.mock('../../../utils/raidFactory', () => {
    const actual = jest.requireActual('../../../utils/raidFactory');
    return {
        ...actual,
        RaidFactory: jest.fn().mockImplementation(() => ({
            handlePotatoSplit: mockHandlePotatoSplit,
            handlePotatoSplitByShare: mockHandlePotatoSplitByShare,
            handleStatSplit: mockHandleStatSplit,
            handlePercentStatSplit: mockHandlePercentStatSplit,
            incrementCounter: mockIncrementCounter,
        })),
    };
});
jest.mock('../../../utils/bigEventsChannel', () => {
    const actual = jest.requireActual('../../../utils/bigEventsChannel');
    return { ...actual, postBigEvent: mockPostBigEvent };
});

const dynamoHandler = require('../../../utils/dynamoHandler');
const { runStartRaidFlow } = require('../startRaid');

function fakeInteraction() {
    const replyObj = {
        awaitMessageComponent: jest.fn().mockResolvedValue({ customId: 'raid_confirm', deferUpdate: jest.fn().mockResolvedValue() }),
        edit: jest.fn().mockResolvedValue(),
    };
    return {
        deferReply: jest.fn().mockResolvedValue(),
        editReply: jest.fn().mockResolvedValue(replyObj),
        followUp: jest.fn().mockResolvedValue({}),
        user: { id: 'leader', username: 'Leader', displayName: 'Leader', avatar: 'hash' },
        client: { user: { id: 'house-account' } },
    };
}

const companions = () => ({ owned: [], active: null, favorites: [null, null, null, null, null], ownedCount: 0, mythicOwnedCount: 0 });
const guildFixture = () => ({
    guildId: 'g1', guildName: 'Some Guild', raidCount: 0, raidTimer: 0, bankStored: 0, bankCapacity: 0, guildBuff: 'workMulti', raidSplitMode: 'even', guildCompanion: null,
    memberList: [{ id: 'leader', username: 'Leader', role: 'Leader' }, { id: 'm2', username: 'Member2', role: 'Member' }],
});
const userFixture = (id, workMultiplierAmount) => ({
    userId: id, username: id, guildId: 'g1', potatoes: 1000, totalEarnings: 0, totalLosses: 0, workMultiplierAmount, rebirthCount: 0, autoJoinRaids: true, companions: companions(),
});

// findGuildById is read three times per resolution; raidCount + 1 on the third is what makes wonThisRaid true.
function mockOutcome(guild, won) {
    dynamoHandler.findGuildById.mockResolvedValueOnce(guild).mockResolvedValueOnce(guild)
        .mockResolvedValueOnce(won ? { ...guild, raidCount: guild.raidCount + 1 } : guild);
}

beforeEach(() => {
    jest.clearAllMocks();
    dynamoHandler.updateGuildDatabase.mockResolvedValue({});
    dynamoHandler.claimGuildRaidSlot.mockResolvedValue(true);
    dynamoHandler.updateUserFields.mockResolvedValue({});
    const roster = { leader: userFixture('leader', 5), m2: userFixture('m2', 5) };
    dynamoHandler.findUser.mockImplementation(async id => roster[id]);
});

async function raid(mode, randoms) {
    const interaction = fakeInteraction();
    const spy = jest.spyOn(Math, 'random');
    randoms.forEach(v => spy.mockReturnValueOnce(v));
    spy.mockReturnValue(0.9999);
    try {
        await runStartRaidFlow(interaction, mode);
    } finally {
        spy.mockRestore();
    }
}

describe('Metal King Big Events post', () => {
    test('a Regular Metal King win posts exactly one Metal King event, not also an Against All Odds', async () => {
        const guild = guildFixture();
        mockOutcome(guild, true);
        // raidScenarioRoll .001 < the 1% carve-out -> Metal King; randomMultiplier; success check 0 -> WIN (a tiny-odds long shot at power ~10)
        await raid('regular', [0.001, 0.5, 0]);

        expect(mockPostBigEvent).toHaveBeenCalledTimes(1);
        const [payload] = mockPostBigEvent.mock.calls[0];
        expect(payload.title).toBe('👑 Metal King Felled!');
        expect(payload.description).toContain('Some Guild');
        const names = payload.fields.map(f => f.name);
        expect(names).toEqual(expect.arrayContaining(['Adventurer', 'Guild', 'Odds', 'Reward', 'Stats Granted']));
        expect(payload.fields.find(f => f.name === 'Stats Granted').value).toBe('Work Multiplier, Passive Income, Bank Capacity');
    });

    test('a lost Metal King roll posts nothing', async () => {
        const guild = guildFixture();
        mockOutcome(guild, false);
        await raid('regular', [0.001, 0.5, 0.9999]); // success check misses

        expect(mockPostBigEvent).not.toHaveBeenCalled();
    });

    test('an ordinary (non Metal King) tier win does not post a Metal King event', async () => {
        const guild = guildFixture();
        mockOutcome(guild, true);
        await raid('regular', [0.5, 0.5, 0.5, 0.0001]); // a regular tier, wins

        const titles = mockPostBigEvent.mock.calls.map(([p]) => p.title);
        expect(titles).not.toContain('👑 Metal King Felled!');
    });
});
