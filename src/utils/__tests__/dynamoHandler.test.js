// Regression coverage for the "new users silently never get added" bug: addUser's
// initial Put included webLinkToken: null, which DynamoDB rejects because
// webLinkToken-index is a GSI expecting type String, not NULL. The Put failed, the
// error was swallowed, and every brand-new user's first command dead-ended with
// "could not be looked up due to a database error" without ever creating them.
//
// docClient is mocked so these tests exercise the real dynamoHandler logic (what gets
// sent to DynamoDB, what's returned on success/failure) without needing live AWS access.

jest.mock('aws-sdk', () => {
    const documentClient = {
        put: jest.fn(),
        query: jest.fn(),
        update: jest.fn(),
        scan: jest.fn(),
        transactWrite: jest.fn(),
    };
    return {
        config: { update: jest.fn() },
        DynamoDB: { DocumentClient: jest.fn(() => documentClient) },
    };
});

const AWS = require('aws-sdk');
const docClient = new AWS.DynamoDB.DocumentClient();
const dynamoHandler = require('../dynamoHandler');
const { Bank, shops, Work, TreasuryInterestScaling, CinderrootTreasuryBonusPercent } = require('../constants');

const resolved = (value) => ({ promise: () => Promise.resolve(value) });
const rejected = (err) => ({ promise: () => Promise.reject(err) });

beforeEach(() => {
    jest.clearAllMocks();
});

describe('addUser', () => {
    test('never writes webLinkToken on the initial Put (GSI type-mismatch regression)', async () => {
        docClient.put.mockReturnValue(resolved({}));
        await dynamoHandler.addUser('u1', 'name');
        const putItem = docClient.put.mock.calls[0][0].Item;
        expect(putItem).not.toHaveProperty('webLinkToken');
    });

    test('returns the created record on success', async () => {
        docClient.put.mockReturnValue(resolved({}));
        const user = await dynamoHandler.addUser('u1', 'name');
        expect(user).toMatchObject({ userId: 'u1', username: 'name', potatoes: 0 });
    });

    test('returns undefined, not a throw, when the Put fails', async () => {
        docClient.put.mockReturnValue(rejected(new Error('ValidationException')));
        const user = await dynamoHandler.addUser('u1', 'name');
        expect(user).toBeUndefined();
    });

    // Regression: bankCapacity used to default to 0, meaning a brand-new account could not
    // protect a single potato from /rob until their first Bank Shop purchase landed (~44
    // /work calls on average). Bank.STARTING_CAPACITY closes that gap — a fresh account can
    // /bank deposit immediately. bankShop's tier 1 currentAmount MUST equal
    // Bank.STARTING_CAPACITY exactly, or buy.js's getNextItemFromShop (an exact-match
    // lookup) would never find a tier for a fresh account and report "already maxed out!"
    test('grants a non-zero starting bankCapacity that exactly matches bankShop tier 1\'s currentAmount', async () => {
        docClient.put.mockReturnValue(resolved({}));
        const user = await dynamoHandler.addUser('u1', 'name');
        expect(user.bankCapacity).toBe(Bank.STARTING_CAPACITY);
        expect(user.bankCapacity).toBeGreaterThan(0);

        const bankShop = shops.find(s => s.shopId === 'bankShop');
        expect(bankShop.items[0].currentAmount).toBe(Bank.STARTING_CAPACITY);
    });

    // Regression: a brand-new account must default to opted OUT of auto-joining guild
    // raids (matching the old /join-raid's "you must explicitly join" behavior) — an
    // accidental default of true would silently commit every new member's future
    // stats/potatoes to raids they never agreed to participate in.
    test('defaults autoJoinRaids to false', async () => {
        docClient.put.mockReturnValue(resolved({}));
        const user = await dynamoHandler.addUser('u1', 'name');
        expect(user.autoJoinRaids).toBe(false);
    });

    // Poison/Mimic weekly-milestone achievement pass (2026-09-10) — totalMimicMilestones
    // Reached is the Mimic parallel to the pre-existing totalPoisonMilestonesReached
    // (previously untracked), and both totalPoisonMilestones20Reached/
    // totalMimicMilestones20Reached back the new second-tier (20 weekly hits)
    // achievements layered on top. All four are lifetime, never-reset counters, same shape
    // as totalPoisonMilestonesReached.
    test('defaults the Poison/Mimic weekly-milestone lifetime counters to 0', async () => {
        docClient.put.mockReturnValue(resolved({}));
        const user = await dynamoHandler.addUser('u1', 'name');
        expect(user.totalPoisonMilestonesReached).toBe(0);
        expect(user.totalMimicMilestonesReached).toBe(0);
        expect(user.totalPoisonMilestones20Reached).toBe(0);
        expect(user.totalMimicMilestones20Reached).toBe(0);
    });
});

describe('findUser', () => {
    test('creates and returns a brand-new user immediately instead of null', async () => {
        docClient.query.mockReturnValue(resolved({ Count: 0, Items: [] }));
        docClient.put.mockReturnValue(resolved({}));
        const user = await dynamoHandler.findUser('u2', 'name2');
        expect(user).toBeDefined();
        expect(user.userId).toBe('u2');
        expect(docClient.put).toHaveBeenCalledTimes(1);
    });

    // Regression: findUser backs every "re-fetch right before a critical write" call site
    // in this codebase (companion.js's attemptEquip, rob.js/bank.js/safehouse.js's
    // confirm-button flows, rebirth.js/shop.js, etc.) — the whole point of those re-fetches
    // is to see whatever the most recent write actually landed, not a stale in-memory
    // snapshot. DynamoDB's default eventually-consistent read can occasionally still
    // return a just-superseded item shortly after a different write on the same key, which
    // would silently defeat that "re-fetch fresh" discipline in exactly the same shape as
    // the bug it exists to prevent. This query is against the table's own partition key
    // (userId), not a GSI, so ConsistentRead actually takes effect here.
    test('always requests a strongly consistent read', async () => {
        docClient.query.mockReturnValue(resolved({ Count: 1, Items: [{ userId: 'u2b', username: 'name2b' }] }));
        docClient.update.mockReturnValue(resolved({}));
        await dynamoHandler.findUser('u2b', 'name2b');
        expect(docClient.query.mock.calls[0][0].ConsistentRead).toBe(true);
    });

    test('returns undefined on a genuine lookup error rather than a half-formed user', async () => {
        docClient.query.mockReturnValue(rejected(new Error('boom')));
        const user = await dynamoHandler.findUser('u3', 'name3');
        expect(user).toBeUndefined();
    });

    test('never attempts to heal guildId or webLinkToken on an existing partial record', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{ userId: 'u4', username: 'name4' }], // missing every other field
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.findUser('u4', 'name4');

        const healedFieldNames = docClient.update.mock.calls
            .map(([params]) => Object.values(params.ExpressionAttributeNames)[0]);
        expect(healedFieldNames).not.toContain('guildId');
        expect(healedFieldNames).not.toContain('webLinkToken');
    });

    // Regression: an account created before workScenarioCounts.companion (and later,
    // .ancient) existed in the schema already has a workScenarioCounts object — so the
    // top-level `user[key] === undefined` check never fires for it — but that object is
    // still missing those sub-keys specifically. workFactory.js's
    // `workScenarioCounts.companion += 1` on such an account produces NaN, which
    // DynamoDB's UpdateItem rejects outright, silently failing that entire write
    // (including the actual companion grant sitting right next to it). This only
    // surfaced when testing companions on an account that predated the feature —
    // findUser has to shallow-heal missing sub-keys of an already-present object, not
    // just missing top-level fields.
    test('shallow-heals missing sub-keys of an already-present nested object (workScenarioCounts.companion/.ancient)', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{
                userId: 'u5', username: 'name5',
                // Every ORIGINAL workScenarioCounts key present, but companion and
                // ancient (both added to the schema later) are missing — exactly what
                // an account that predates both features looks like.
                workScenarioCounts: { regular: 3, large: 1, sweet: 0, taro: 0, poison: 0, metalSuccess: 0, metalFailure: 0, golden: 0 },
            }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        const user = await dynamoHandler.findUser('u5', 'name5');

        expect(user.workScenarioCounts.companion).toBe(0);
        expect(user.workScenarioCounts.ancient).toBe(0);
        // The existing counts must survive the heal untouched, not get reset to defaults.
        expect(user.workScenarioCounts.regular).toBe(3);
        expect(user.workScenarioCounts.large).toBe(1);

        const workScenarioCountsWrite = docClient.update.mock.calls.find(
            ([params]) => Object.values(params.ExpressionAttributeNames).includes('workScenarioCounts')
        );
        expect(workScenarioCountsWrite).toBeDefined();
        const writtenValue = Object.values(workScenarioCountsWrite[0].ExpressionAttributeValues)[0];
        expect(writtenValue).toEqual({ regular: 3, large: 1, sweet: 0, taro: 0, poison: 0, metalSuccess: 0, metalFailure: 0, golden: 0, companion: 0, ancient: 0, mimic: 0, mimicKilled: 0, goldenYam: 0 });
    });

    // Trading Post (systems/trading-post.md) — activePotion is a plain top-level field
    // (default null), so it heals through the SAME generic diff-and-heal loop every other
    // top-level field already relies on — no dedicated migration script needed.
    test('heals a pre-existing account missing activePotion to null', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{ userId: 'u5b', username: 'name5b' }], // predates Trading Post entirely
        }));
        docClient.update.mockReturnValue(resolved({}));

        const user = await dynamoHandler.findUser('u5b', 'name5b');

        expect(user.activePotion).toBeNull();
        const healedFieldNames = docClient.update.mock.calls
            .map(([params]) => Object.values(params.ExpressionAttributeNames)[0]);
        expect(healedFieldNames).toContain('activePotion');
    });

    // Titles (systems/titles.md) — equippedTitle/permanentTitles are both plain top-level
    // fields (defaults null/[]), same generic diff-and-heal loop as activePotion above — no
    // dedicated migration script needed for a veteran account that predates the feature.
    test('heals a pre-existing account missing equippedTitle/permanentTitles to null/[]', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{ userId: 'u5c', username: 'name5c' }], // predates Titles entirely
        }));
        docClient.update.mockReturnValue(resolved({}));

        const user = await dynamoHandler.findUser('u5c', 'name5c');

        expect(user.equippedTitle).toBeNull();
        expect(user.permanentTitles).toEqual([]);
        const healedFieldNames = docClient.update.mock.calls
            .map(([params]) => Object.values(params.ExpressionAttributeNames)[0]);
        expect(healedFieldNames).toContain('equippedTitle');
        expect(healedFieldNames).toContain('permanentTitles');
    });

    // Elite failstack (2026-10-12) — towerFailStacks defaults to an EMPTY map, healed in by the same
    // generic loop, so a nested ADD on `towerFailStacks.<band>` always has a parent map to land in; an
    // existing map (with real stacks) must survive untouched, never be reset.
    test('heals a pre-existing account missing towerFailStacks to {}, and leaves an existing map alone', async () => {
        docClient.query.mockReturnValue(resolved({ Count: 1, Items: [{ userId: 'u5d', username: 'name5d' }] }));
        docClient.update.mockReturnValue(resolved({}));
        const user = await dynamoHandler.findUser('u5d', 'name5d');
        expect(user.towerFailStacks).toEqual({});

        docClient.query.mockReturnValue(resolved({ Count: 1, Items: [{ userId: 'u5e', username: 'name5e', towerFailStacks: { 1: 3 } }] }));
        const kept = await dynamoHandler.findUser('u5e', 'name5e');
        expect(kept.towerFailStacks).toEqual({ 1: 3 });
    });

    test('does not touch a nested object that already has every sub-key', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{
                userId: 'u6', username: 'name6',
                workScenarioCounts: { regular: 0, large: 0, sweet: 0, taro: 0, poison: 0, metalSuccess: 0, metalFailure: 0, golden: 0, companion: 5, ancient: 0, mimic: 0, mimicKilled: 0, goldenYam: 0 },
            }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.findUser('u6', 'name6');

        const healedFieldNames = docClient.update.mock.calls
            .map(([params]) => Object.values(params.ExpressionAttributeNames)[0]);
        expect(healedFieldNames).not.toContain('workScenarioCounts');
    });

    // Regression coverage mirroring the workScenarioCounts.companion case above, for
    // Companion Scavenging's new companions.scavenging sub-field (roadmap #17) — an
    // account that predates this feature already has a `companions` object (owned/
    // active/ownedCount/mythicOwnedCount), so the top-level `user[key] === undefined`
    // check never fires for it; only the one-level-deep nested-object heal catches the
    // missing `scavenging` sub-key.
    test('shallow-heals a pre-existing companions object missing the new scavenging/scavengeReturnsByRarity/maxLevelCount/mythicMaxLevelCount sub-keys', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{
                userId: 'u7', username: 'name7',
                // Already-migrated owned shape (instanceId present) so this test's write
                // assertions stay focused on the scavenging/scavengeReturnsByRarity heal
                // rather than also tripping the separate per-instance migration step below.
                companions: { owned: [{ instanceId: 'sprout-a', id: 'sprout', workCount: 3 }], active: 'sprout-a', ownedCount: 1, mythicOwnedCount: 0 },
            }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        const user = await dynamoHandler.findUser('u7', 'name7');

        expect(user.companions.scavenging).toBeNull();
        expect(user.companions.scavengeReturnsByRarity).toEqual({ legendary: 0, mythic: 0 });
        expect(user.companions.maxLevelCount).toBe(0);
        expect(user.companions.mythicMaxLevelCount).toBe(0);
        // Existing sub-fields must survive the heal untouched.
        expect(user.companions.owned).toEqual([{ instanceId: 'sprout-a', id: 'sprout', workCount: 3 }]);
        expect(user.companions.active).toBe('sprout-a');

        const companionsWrite = docClient.update.mock.calls.find(
            ([params]) => Object.values(params.ExpressionAttributeNames).includes('companions')
        );
        expect(companionsWrite).toBeDefined();
        const writtenValue = Object.values(companionsWrite[0].ExpressionAttributeValues)[0];
        expect(writtenValue).toEqual({
            owned: [{ instanceId: 'sprout-a', id: 'sprout', workCount: 3 }], active: 'sprout-a', ownedCount: 1, mythicOwnedCount: 0,
            scavenging: null, scavengeReturnsByRarity: { legendary: 0, mythic: 0 }, maxLevelCount: 0, mythicMaxLevelCount: 0,
            favorites: [null, null, null, null, null]
        });
    });

    // /companion-favorite — favorites is a plain array sub-key on companions, healed the
    // same generic one-level-deep way scavenging/maxLevelCount etc. already are.
    test('shallow-heals a pre-existing companions object missing the new favorites sub-key', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{
                userId: 'u7b', username: 'name7b',
                companions: {
                    owned: [{ instanceId: 'sprout-a', id: 'sprout', workCount: 3 }], active: 'sprout-a', ownedCount: 1, mythicOwnedCount: 0,
                    scavenging: null, scavengeReturnsByRarity: { legendary: 0, mythic: 0 }, maxLevelCount: 0, mythicMaxLevelCount: 0
                },
            }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        const user = await dynamoHandler.findUser('u7b', 'name7b');

        expect(user.companions.favorites).toEqual([null, null, null, null, null]);
        // Existing sub-fields must survive the heal untouched.
        expect(user.companions.owned).toEqual([{ instanceId: 'sprout-a', id: 'sprout', workCount: 3 }]);
        expect(user.companions.active).toBe('sprout-a');
    });

    test('does not touch a companions object that already has every sub-key', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{
                userId: 'u8', username: 'name8',
                companions: {
                    owned: [], active: null, ownedCount: 0, mythicOwnedCount: 0,
                    scavenging: { instanceId: 'mole-a', rarity: 'rare', returnsAt: 123 }, scavengeReturnsByRarity: { legendary: 2, mythic: 0 },
                    maxLevelCount: 0, mythicMaxLevelCount: 0, favorites: [null, null, null, null, null]
                },
            }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.findUser('u8', 'name8');

        const healedFieldNames = docClient.update.mock.calls
            .map(([params]) => Object.values(params.ExpressionAttributeNames)[0]);
        expect(healedFieldNames).not.toContain('companions');
    });

    // Mercenary Bounties — isMercenary/mercenaryBountyWinCount/bountyTimer/npcRobTimer are
    // plain top-level fields, healed like any other top-level field (not an index key, so
    // none of guildId/webLinkToken's special-casing applies).
    test('heals every new Mercenary Bounties top-level field onto a pre-existing account', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{ userId: 'u9', username: 'name9' }], // missing every other field, including the new Mercenary ones
        }));
        docClient.update.mockReturnValue(resolved({}));

        const user = await dynamoHandler.findUser('u9', 'name9');

        expect(user.isMercenary).toBe(false);
        expect(user.mercenaryBountyWinCount).toBe(0);
        expect(user.bountyTimer).toBe(0);
        expect(user.npcRobTimer).toBe(0);

        const healedFieldNames = docClient.update.mock.calls
            .map(([params]) => Object.values(params.ExpressionAttributeNames)[0]);
        expect(healedFieldNames).toEqual(expect.arrayContaining(['isMercenary', 'mercenaryBountyWinCount', 'bountyTimer', 'npcRobTimer']));
    });

    // records.largestBountyReward nests one level into the already-existing `records`
    // object — same one-level-deep nested healing that already backfills
    // workScenarioCounts.companion/companions.scavenging, so an account with a
    // pre-existing (but now-stale) records object still gets it backfilled without a
    // special case.
    test('shallow-heals records.largestBountyReward onto a pre-existing records object', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{
                userId: 'u10', username: 'name10',
                records: { highestTowerFloor: 5, biggestWorkPayout: 1000, largestRaidContribution: 2000 },
            }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        const user = await dynamoHandler.findUser('u10', 'name10');

        expect(user.records.largestBountyReward).toBe(0);
        // Existing record values must survive the heal untouched.
        expect(user.records.highestTowerFloor).toBe(5);
        expect(user.records.biggestWorkPayout).toBe(1000);
        expect(user.records.largestRaidContribution).toBe(2000);

        const recordsWrite = docClient.update.mock.calls.find(
            ([params]) => Object.values(params.ExpressionAttributeNames).includes('records')
        );
        expect(recordsWrite).toBeDefined();
    });

    // Base-vs-shop-tier drift self-heal (root-caused 2026-09-23, see
    // rebirthFactory.healBaseDrift's own comment for the full mechanism) — a reward path
    // that ever credited a stat's raw total without symmetrically crediting
    // sweetPotatoBuffs strands the excess in the base reconstruction forever, breaking
    // /buy's and /regrade's exact-match tier lookups. healBaseDrift's own unit tests
    // (rebirthFactory.test.js) cover the correction math itself; these two confirm findUser
    // actually calls it, persists the result, and returns it as part of the same record.
    test('heals a base-vs-shop-tier drift found on lookup and returns the corrected sweetPotatoBuffs', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{
                userId: 'u11', username: 'name11',
                // Reported case: work multi base 100.80 (0.80 above the top real tier, 100)
                // + sweetPotatoBuffs 47.60 + regrade 0 = total 148.40.
                workMultiplierAmount: 148.40,
                passiveAmount: 0,
                bankCapacity: Bank.STARTING_CAPACITY,
                sweetPotatoBuffs: { workMultiplierAmount: 47.60, passiveAmount: 0, bankCapacity: 0 },
                regrades: {
                    workMulti: { regradeAmount: 0, failStack: 0 },
                    passiveAmount: { regradeAmount: 0, failStack: 0 },
                    bankCapacity: { regradeAmount: 0, failStack: 0 },
                },
            }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        const user = await dynamoHandler.findUser('u11', 'name11');

        expect(user.sweetPotatoBuffs.workMultiplierAmount).toBeCloseTo(48.40);
        // The live total itself is never touched by the heal.
        expect(user.workMultiplierAmount).toBe(148.40);

        const driftWrite = docClient.update.mock.calls.find(
            ([params]) => Object.values(params.ExpressionAttributeNames).includes('sweetPotatoBuffs')
        );
        expect(driftWrite).toBeDefined();
    });

    test('a clean account (base already sitting on a real shop tier) triggers no drift-heal write', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{
                userId: 'u12', username: 'name12',
                workMultiplierAmount: 100, // exactly the top real tier, no sweetPotatoBuffs/regrade
                passiveAmount: 0,
                bankCapacity: Bank.STARTING_CAPACITY,
                sweetPotatoBuffs: { workMultiplierAmount: 0, passiveAmount: 0, bankCapacity: 0 },
                regrades: {
                    workMulti: { regradeAmount: 0, failStack: 0 },
                    passiveAmount: { regradeAmount: 0, failStack: 0 },
                    bankCapacity: { regradeAmount: 0, failStack: 0 },
                },
            }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.findUser('u12', 'name12');

        const driftWrite = docClient.update.mock.calls.find(
            ([params]) => Object.values(params.ExpressionAttributeNames).includes('sweetPotatoBuffs')
        );
        expect(driftWrite).toBeUndefined();
    });

    // Same tolerate-a-failed-write shape as the companion-migration heal right above it in
    // findUser — a transient write failure leaves the account unhealed for now (it'll be
    // retried on the next lookup) rather than throwing and failing the whole command.
    test('tolerates a failed drift-heal write, leaving the account unhealed rather than throwing', async () => {
        docClient.query.mockReturnValue(resolved({
            Count: 1,
            Items: [{
                userId: 'u13', username: 'name13',
                workMultiplierAmount: 148.40,
                passiveAmount: 0,
                bankCapacity: Bank.STARTING_CAPACITY,
                sweetPotatoBuffs: { workMultiplierAmount: 47.60, passiveAmount: 0, bankCapacity: 0 },
                regrades: {
                    workMulti: { regradeAmount: 0, failStack: 0 },
                    passiveAmount: { regradeAmount: 0, failStack: 0 },
                    bankCapacity: { regradeAmount: 0, failStack: 0 },
                },
            }],
        }));
        docClient.update.mockReturnValue(rejected(new Error('transient')));

        const user = await dynamoHandler.findUser('u13', 'name13');

        expect(user).toBeDefined();
        expect(user.sweetPotatoBuffs.workMultiplierAmount).toBe(47.60); // unhealed, but still returned
    });
});

// Companion Scavenging's collect/cancel race guard (roadmap #17) — same
// ConditionExpression-on-the-write shape as claimDailyStreak/updateIfNewRecord, so two
// near-simultaneous collect/cancel calls for the same scavenge can't both land.
describe('resolveScavenge', () => {
    test('conditions the write on companions.scavenging.instanceId matching the caller-supplied id', async () => {
        docClient.update.mockReturnValue(resolved({}));
        const result = await dynamoHandler.resolveScavenge('u1', 'sprout-a', { starches: 42 });

        expect(result).toBe(true);
        const params = docClient.update.mock.calls[0][0];
        expect(params.ConditionExpression).toBe('companions.scavenging.instanceId = :instanceId');
        expect(params.ExpressionAttributeValues[':instanceId']).toBe('sprout-a');
        expect(params.Key).toEqual({ userId: 'u1' });
    });

    test('writes every setAttributes field passed in', async () => {
        docClient.update.mockReturnValue(resolved({}));
        await dynamoHandler.resolveScavenge('u1', 'sprout-a', {
            companions: { owned: [{ instanceId: 'sprout-a', id: 'sprout', workCount: 18 }], active: null, ownedCount: 1, mythicOwnedCount: 0, scavenging: null },
            starches: 100
        });

        const params = docClient.update.mock.calls[0][0];
        const setValues = Object.entries(params.ExpressionAttributeNames)
            .reduce((acc, [nameKey, fieldName]) => ({ ...acc, [fieldName]: params.ExpressionAttributeValues[nameKey.replace('#', ':')] }), {});
        expect(setValues.starches).toBe(100);
        expect(setValues.companions.scavenging).toBeNull();
    });

    test('returns false (not a throw) when the race was already lost — e.g. a near-simultaneous collect and cancel', async () => {
        const conditionalFailure = new Error('The conditional request failed');
        conditionalFailure.code = 'ConditionalCheckFailedException';
        docClient.update.mockReturnValue(rejected(conditionalFailure));

        const result = await dynamoHandler.resolveScavenge('u1', 'sprout', { starches: 42 });
        expect(result).toBe(false);
    });

    test('returns false without writing when setAttributes is empty', async () => {
        const result = await dynamoHandler.resolveScavenge('u1', 'sprout', {});
        expect(result).toBe(false);
        expect(docClient.update).not.toHaveBeenCalled();
    });
});

// General potato-collection pending-balance model (systems/spud-keep.md, systems/tower.md)
// — resolveCycle/payoutWinners only ever credit spudKeepPendingPotatoes/towerPendingPotatoes
// via an atomic ADD, never potatoes directly (a lump sum landing straight in a winner's
// liquid balance the instant a scheduled event resolves would make that moment a guaranteed
// rob target). collectPendingPotatoes is the only path that ever moves either balance into
// spendable/robbable potatoes, and only when the player themselves runs /collect-potatoes.
// Same conditional-write race guard as resolveScavenge above — two concurrent collects
// reading the same pre-collect balances must not both succeed.
describe('collectPendingPotatoes', () => {
    test('moves both pending balances into potatoes/totalEarnings in one write, conditioned on each balance actually covering its own amount', async () => {
        docClient.update.mockReturnValue(resolved({}));
        const result = await dynamoHandler.collectPendingPotatoes('u1', 500, 300);

        expect(result).toBe(true);
        const params = docClient.update.mock.calls[0][0];
        expect(params.Key).toEqual({ userId: 'u1' });
        expect(params.UpdateExpression).toBe('add potatoes :total, totalEarnings :total, spudKeepPendingPotatoes :negSpud, towerPendingPotatoes :negTower');
        expect(params.ConditionExpression).toBe('spudKeepPendingPotatoes >= :spudAmount AND towerPendingPotatoes >= :towerAmount');
        expect(params.ExpressionAttributeValues).toEqual({ ':total': 800, ':negSpud': -500, ':negTower': -300, ':spudAmount': 500, ':towerAmount': 300 });
    });

    test('works when only one source has a pending balance', async () => {
        docClient.update.mockReturnValue(resolved({}));
        const result = await dynamoHandler.collectPendingPotatoes('u1', 0, 250);

        expect(result).toBe(true);
        const params = docClient.update.mock.calls[0][0];
        expect(params.ExpressionAttributeValues).toEqual({ ':total': 250, ':negSpud': -0, ':negTower': -250, ':spudAmount': 0, ':towerAmount': 250 });
    });

    test('returns false (not a throw) when a concurrent collect already spent one of the balances', async () => {
        const conditionalFailure = new Error('The conditional request failed');
        conditionalFailure.code = 'ConditionalCheckFailedException';
        docClient.update.mockReturnValue(rejected(conditionalFailure));

        const result = await dynamoHandler.collectPendingPotatoes('u1', 500, 300);
        expect(result).toBe(false);
    });
});

// Regression coverage for the guild memberList/inviteList race: every guild command
// that mutates one of these lists reads the whole guild, mutates locally, and writes
// the whole list back with no locking, so two near-simultaneous mutations (two invitees
// joining at once, a kick racing a promote, etc.) could silently clobber each other.
// updateGuildFieldsWithLock conditions the write on the guildVersion the caller actually
// read so a lost race is rejected instead of overwriting someone else's change.
describe('updateGuildFieldsWithLock', () => {
    test('writes the new fields and bumps guildVersion, conditioned on the version the caller read', async () => {
        docClient.update.mockReturnValue(resolved({}));
        const result = await dynamoHandler.updateGuildFieldsWithLock('g1', 3, { memberList: [{ id: 'u1' }] });

        expect(result).toBe(true);
        const params = docClient.update.mock.calls[0][0];
        expect(params.ConditionExpression).toBe('attribute_not_exists(guildVersion) OR guildVersion = :expectedVersion');
        expect(params.ExpressionAttributeValues[':expectedVersion']).toBe(3);
        const setValues = Object.entries(params.ExpressionAttributeNames)
            .reduce((acc, [nameKey, fieldName]) => ({ ...acc, [fieldName]: params.ExpressionAttributeValues[nameKey.replace('#', ':')] }), {});
        expect(setValues.memberList).toEqual([{ id: 'u1' }]);
        expect(setValues.guildVersion).toBe(4);
    });

    test('treats a missing expectedVersion (guild record predating this field) as 0', async () => {
        docClient.update.mockReturnValue(resolved({}));
        await dynamoHandler.updateGuildFieldsWithLock('g1', undefined, { inviteList: [] });

        const params = docClient.update.mock.calls[0][0];
        expect(params.ExpressionAttributeValues[':expectedVersion']).toBe(0);
    });

    test('returns false (not a throw) when another write already changed the guild in between', async () => {
        const conditionalFailure = new Error('The conditional request failed');
        conditionalFailure.code = 'ConditionalCheckFailedException';
        docClient.update.mockReturnValue(rejected(conditionalFailure));

        const result = await dynamoHandler.updateGuildFieldsWithLock('g1', 3, { memberList: [] });
        expect(result).toBe(false);
    });
});

// Guild Raid race guard (2026-09-18, direct instruction) — two members racing to click
// "Start the raid" for the same guild could both pass startRaid.js's own raidTimer freshness
// recheck (both reading the same expired value) before either's real cooldown write landed,
// since raid resolution does several awaits of real work in between. Same
// ConditionExpression-on-the-write shape as resolveScavenge/collectSpudKeepReward above.
describe('claimGuildRaidSlot', () => {
    test('conditions the write on raidTimer still matching what was just read', async () => {
        docClient.update.mockReturnValue(resolved({}));
        const result = await dynamoHandler.claimGuildRaidSlot('g1', 0, 1234567890);

        expect(result).toBe(true);
        const params = docClient.update.mock.calls[0][0];
        expect(params.Key).toEqual({ guildId: 'g1' });
        expect(params.UpdateExpression).toBe('set raidTimer = :provisionalRaidTimer');
        expect(params.ConditionExpression).toBe('raidTimer = :expectedRaidTimer');
        expect(params.ExpressionAttributeValues).toEqual({ ':provisionalRaidTimer': 1234567890, ':expectedRaidTimer': 0 });
    });

    test('returns false (not a throw) when a concurrent raid attempt already claimed the slot', async () => {
        const conditionalFailure = new Error('The conditional request failed');
        conditionalFailure.code = 'ConditionalCheckFailedException';
        docClient.update.mockReturnValue(rejected(conditionalFailure));

        const result = await dynamoHandler.claimGuildRaidSlot('g1', 0, 1234567890);
        expect(result).toBe(false);
    });
});

// Regression coverage for guild bank capacity's tier-alignment bug: a fresh guild's
// starting bankCapacity (1,000,000) doesn't match any guildShops bankCapacity tier's
// currentAmount, and guildBuy.js's getNextItemFromShop is an exact-match lookup — so
// every brand-new guild's first /guild-buy bank-capacity reported "already maxed out!"
// with zero purchases made. bankCapacityBonus (mirroring sweetPotatoBuffs.bankCapacity
// on the user table) exists so guildBuy.js can back out a BASE value (bankCapacity -
// bankCapacityBonus) that lands exactly on tier 0's currentAmount (0) instead.
describe('getDefaultGuildFields (via createGuild)', () => {
    test('starting bankCapacity and bankCapacityBonus are equal, so BASE bankCapacity is exactly 0', async () => {
        docClient.put.mockReturnValue(resolved({}));
        await dynamoHandler.createGuild('g1', 'Test Guild', 'leader1', 'leaderName', 'thumb.png');
        const putItem = docClient.put.mock.calls[0][0].Item;
        expect(putItem.bankCapacity).toBe(putItem.bankCapacityBonus);
        expect(putItem.bankCapacity - putItem.bankCapacityBonus).toBe(0);
    });
});

// Guild treasury interest: a daily % of bankStored, scaled by member count AND by the
// guild's own live Guild Level (TreasuryInterestScaling.dailyRatePerMember), applied
// fractionally every 5-minute tick. Reworked 2026-09-10 from the old flat
// Bank.GUILD_TREASURY_DAILY_RATE_PER_MEMBER (0.1%/member/day at every level) — see
// dynamoHandler.js's own comment above applyGuildTreasuryInterest for the balance
// complaint that prompted it. A guild with no `raidCount` field (an unhealed
// getGuilds() scan row) resolves to level 1 (TreasuryInterestScaling.dailyRatePerMember[0]
// = .001), which happens to numerically match the OLD flat rate — so the first four tests
// below (no raidCount set) keep their pre-rework expected numbers unchanged; only the
// Cinderroot test needed recomputing, since perk 3c's shape itself changed (flat additive
// rate bump -> level-scaled multiplier on the whole computed amount).
describe('applyGuildTreasuryInterest', () => {
    test('credits interest scaled by member count', async () => {
        docClient.scan.mockReturnValue(resolved({
            Items: [{ guildId: 'g1', bankStored: 1000000, bankCapacity: 5000000, memberList: [{ id: 'a' }, { id: 'b' }] }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.applyGuildTreasuryInterest(288);

        // no raidCount -> level 1; baseRate = TreasuryInterestScaling.dailyRatePerMember[0] = .001
        // dailyRate = .001 * 2 members = .002; per-tick = 1,000,000 * .002 / 288 ≈ 6.94 → rounds to 7
        const params = docClient.update.mock.calls[0][0];
        expect(params.Key.guildId).toBe('g1');
        const newValue = Object.values(params.ExpressionAttributeValues)[0];
        expect(newValue).toBe(1000007);
    });

    // 2026-09-10, direct instruction ("make it so guild interest can overflow the guild bank
    // it's ok") — interest is deliberately the ONE credit into bankStored that does NOT
    // respect bankCapacity, unlike raid rewards/deposits. A guild already at or near capacity
    // keeps earning real interest instead of it silently no-op-ing once bankStored hits the cap.
    test('interest is allowed to push bankStored past bankCapacity', async () => {
        docClient.scan.mockReturnValue(resolved({
            Items: [{ guildId: 'g1', bankStored: 4999999, bankCapacity: 5000000, memberList: Array.from({ length: 25 }, (_, i) => ({ id: `m${i}` })) }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.applyGuildTreasuryInterest(288);

        // no raidCount -> level 1; baseRate = .001
        // dailyRate = .001 * 25 members = .025; per-tick = 4,999,999 * .025 / 288 ≈ 434.03 → rounds to 434
        const params = docClient.update.mock.calls[0][0];
        const newValue = Object.values(params.ExpressionAttributeValues)[0];
        expect(newValue).toBe(5000433);
        expect(newValue).toBeGreaterThan(5000000); // past bankCapacity, and that's fine
    });

    test('skips guilds with nothing stored — an empty treasury earns no interest', async () => {
        docClient.scan.mockReturnValue(resolved({
            Items: [{ guildId: 'g1', bankStored: 0, bankCapacity: 5000000, memberList: [{ id: 'a' }] }],
        }));

        await dynamoHandler.applyGuildTreasuryInterest(288);

        expect(docClient.update).not.toHaveBeenCalled();
    });

    test('skips a guild whose per-tick interest rounds to 0 rather than writing a no-op', async () => {
        docClient.scan.mockReturnValue(resolved({
            Items: [{ guildId: 'g1', bankStored: 100, bankCapacity: 5000000, memberList: [{ id: 'a' }] }],
        }));

        await dynamoHandler.applyGuildTreasuryInterest(288);

        expect(docClient.update).not.toHaveBeenCalled();
    });

    // The base rate now scales with the guild's own live Guild Level (raidFactory.getRaidLevelInfo,
    // keyed off raidCount via RaidLevel.THRESHOLDS) instead of being flat — this guild sits at
    // raidCount 200, exactly RaidLevel.THRESHOLDS' own level-6 winsRequired threshold, to prove the
    // level lookup actually varies rather than always reading index 0. Also the exact real-world
    // scenario from the balance complaint that prompted this rework (4-member guild, guild level 6,
    // 101M banked) — see dynamoHandler.js's own comment above applyGuildTreasuryInterest.
    test('base rate scales with guild level, not flat — a level-6 guild uses a higher per-member rate', async () => {
        docClient.scan.mockReturnValue(resolved({
            Items: [{ guildId: 'g1', bankStored: 101000000, bankCapacity: 500000000, raidCount: 200, memberList: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.applyGuildTreasuryInterest(288);

        // raidCount 200 -> level 6; baseRate = TreasuryInterestScaling.dailyRatePerMember[5] = .009
        // dailyRate = .009 * 4 members = .036; per-tick = 101,000,000 * .036 / 288 = 12,625 (exact)
        const newValue = Object.values(docClient.update.mock.calls[0][0].ExpressionAttributeValues)[0];
        expect(newValue).toBe(101012625);
    });

    // Cinderroot, the Hoardwarden's perk 3c (see systems/guilds.md's "Guild Companion
    // (Cinderroot) Rework" section) — reworked 2026-09-10 from a flat additive rate bump
    // into a level-scaled MULTIPLIER (CinderrootTreasuryBonusPercent) applied to the WHOLE
    // computed interest amount, after the base-rate-times-memberCount-times-bankStored
    // math, not folded into the per-member rate beforehand. getGuilds() is a raw scanAll
    // (unhealed), so guildCompanion can be undefined on a never-healed record as well as
    // null on a healed-but-never-won one — both must be treated identically (no bonus),
    // only a real object (simple possession — the equip/unequip toggle this rework briefly
    // shipped with was removed the same day) applies the multiplier.
    test('credits the level-scaled multiplier for a guild that HAS the companion vs. the base amount for one without', async () => {
        docClient.scan.mockReturnValue(resolved({
            Items: [
                { guildId: 'g1', bankStored: 1000000, bankCapacity: 5000000, memberList: [{ id: 'a' }, { id: 'b' }], guildCompanion: { id: 'cinderroot', acquiredAt: 1, acquiredRaidTier: 'regular' } },
                { guildId: 'g2', bankStored: 1000000, bankCapacity: 5000000, memberList: [{ id: 'a' }, { id: 'b' }], guildCompanion: null },
            ],
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.applyGuildTreasuryInterest(288);

        // Filtered to the bankStored write specifically (2026-09-30's totalEarnings write,
        // added below, lands a DIFFERENT value per guild now — a plain last-write-wins
        // dedup by guildId would pick whichever of the two calls happened to run last).
        const bankStoredByGuildId = Object.fromEntries(
            docClient.update.mock.calls
                .filter(([params]) => params.ExpressionAttributeNames['#attrName'] === 'bankStored')
                .map(([params]) => [params.Key.guildId, Object.values(params.ExpressionAttributeValues)[0]])
        );
        // g1 (owns companion, no raidCount -> level 1): dailyRate = .001 * 2 = .002;
        // interestRaw = 1,000,000 * .002 / 288 ≈ 6.9444; *(1 + CinderrootTreasuryBonusPercent[0]=.25)
        // = 6.9444 * 1.25 ≈ 8.6806 -> rounds to 9
        expect(bankStoredByGuildId.g1).toBe(1000009);
        // g2 (no companion, no raidCount -> level 1): dailyRate = .001 * 2 = .002;
        // per-tick = 1,000,000 * .002 / 288 ≈ 6.94 -> 7 (unaffected by the companion rework)
        expect(bankStoredByGuildId.g2).toBe(1000007);
    });

    // Proves the multiplier is genuinely level-scaled (not the old flat additive bump in
    // disguise) — same level-6/101M/4-member scenario as the "base rate scales with guild
    // level" test above, but now with Cinderroot possessed. If this were still the old flat
    // +0.06%/member/day bump, g1 would land far below this value regardless of level.
    test('the companion multiplier is driven by the Cinderroot COUNT, not guild level (a count-6 stack at guild level 6)', async () => {
        docClient.scan.mockReturnValue(resolved({
            Items: [{ guildId: 'g1', bankStored: 101000000, bankCapacity: 500000000, raidCount: 200, memberList: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], guildCompanion: { id: 'cinderroot', acquiredAt: 1, acquiredRaidTier: 'regular', count: 6 } }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.applyGuildTreasuryInterest(288);

        // raidCount 200 -> level 6; baseRate = .009; dailyRate = .009 * 4 = .036
        // interestRaw = 101,000,000 * .036 / 288 = 12,625 (exact, see the no-companion test above)
        // * (1 + CinderrootTreasuryBonusPercent[5] = .67) = 12,625 * 1.67 = 21,083.75 -> rounds to 21084
        const newValue = Object.values(docClient.update.mock.calls[0][0].ExpressionAttributeValues)[0];
        expect(newValue).toBe(101021084);
    });

    // A pre-stacking record has no `count`, which reads as 1 (existing guilds reset to count 1, direct
    // instruction) — so a level-6 guild with an old-shape Cinderroot only gets the count-1 bonus (+25%).
    test('a Cinderroot record with no count reads as 1: a level-6 guild gets +25%, not +67%', async () => {
        docClient.scan.mockReturnValue(resolved({
            Items: [{ guildId: 'g1', bankStored: 101000000, bankCapacity: 500000000, raidCount: 200, memberList: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], guildCompanion: { id: 'cinderroot', acquiredAt: 1, acquiredRaidTier: 'regular' } }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.applyGuildTreasuryInterest(288);

        // 12,625 * 1.25 = 15,781.25 -> 15781
        const newValue = Object.values(docClient.update.mock.calls[0][0].ExpressionAttributeValues)[0];
        expect(newValue).toBe(101015781);
    });

    // Never-healed record (guildCompanion undefined, not null) must be treated identically
    // to "healed, never won one" — see systems/guilds.md's loose `!= null` caveat.
    test('treats an unhealed record (guildCompanion undefined) the same as never owning one', async () => {
        docClient.scan.mockReturnValue(resolved({
            Items: [{ guildId: 'g1', bankStored: 1000000, bankCapacity: 5000000, memberList: [{ id: 'a' }, { id: 'b' }] }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.applyGuildTreasuryInterest(288);

        const newValue = Object.values(docClient.update.mock.calls[0][0].ExpressionAttributeValues)[0];
        expect(newValue).toBe(1000007);
    });

    // Added 2026-09-30, direct instruction ("make it count") — interest used to grow
    // bankStored without ever touching the guild's own Total Earnings figure
    // (embedFactory.js's `/guild` display), which was startRaid.js-only, raid-wins-only.
    // Now the same interest amount is credited to both fields on the same tick.
    test('also credits the same interest amount into totalEarnings', async () => {
        docClient.scan.mockReturnValue(resolved({
            Items: [{ guildId: 'g1', bankStored: 1000000, bankCapacity: 5000000, totalEarnings: 500000, memberList: [{ id: 'a' }, { id: 'b' }] }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.applyGuildTreasuryInterest(288);

        // no raidCount -> level 1; dailyRate = .001 * 2 = .002; interest = 1,000,000 * .002 / 288 ≈ 6.94 -> 7
        const bankStoredCall = docClient.update.mock.calls.find(([params]) => params.ExpressionAttributeNames['#attrName'] === 'bankStored');
        const totalEarningsCall = docClient.update.mock.calls.find(([params]) => params.ExpressionAttributeNames['#attrName'] === 'totalEarnings');
        expect(Object.values(bankStoredCall[0].ExpressionAttributeValues)[0]).toBe(1000007);
        expect(Object.values(totalEarningsCall[0].ExpressionAttributeValues)[0]).toBe(500007);
    });

    // getGuilds() is a raw scanAll (unhealed) — a guild record from before totalEarnings
    // existed has the field missing entirely, not zero. Same toNumber defensive coercion
    // bankStored/memberCount/raidCount already get at the top of this function.
    test('treats a missing totalEarnings field as 0, same as any other unhealed numeric field', async () => {
        docClient.scan.mockReturnValue(resolved({
            Items: [{ guildId: 'g1', bankStored: 1000000, bankCapacity: 5000000, memberList: [{ id: 'a' }, { id: 'b' }] }],
        }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.applyGuildTreasuryInterest(288);

        const totalEarningsCall = docClient.update.mock.calls.find(([params]) => params.ExpressionAttributeNames['#attrName'] === 'totalEarnings');
        expect(Object.values(totalEarningsCall[0].ExpressionAttributeValues)[0]).toBe(7);
    });
});

// Cinderroot, the Hoardwarden — guildCompanion self-heals to null for a guild record that
// predates this feature (see systems/guilds.md's "Guild Raid Companion" design, section 1).
// Mirrors findUser's own healing test convention above.
describe('findGuildById self-healing', () => {
    test('backfills a missing guildCompanion field to null on an existing guild record', async () => {
        const existingGuild = {
            guildId: 'g1', guildName: 'Test Guild', guildNameLowercase: 'test guild',
            memberCap: 5, memberList: [{ id: 'leader', username: 'Leader', role: 'Leader' }],
            bankCapacity: 1000000, bankCapacityBonus: 1000000, bankStored: 0,
            raidCount: 0, thumbnailUrl: 'thumb.png', raidTimer: 0, inviteList: [],
            guildBuff: 'workMulti', raidSplitMode: 'even', raidPayoutMode: 'bank',
            guildVersion: 0,
            guildContract: { templateId: null, rotationDate: null, memberBaselines: {}, frozenContribution: 0, completed: false },
            raidHistory: [], contractHistory: []
            // guildCompanion intentionally missing — predates this feature
        };
        docClient.query.mockReturnValue(resolved({ Items: [existingGuild] }));
        docClient.update.mockReturnValue(resolved({}));

        const guild = await dynamoHandler.findGuildById('g1');

        expect(guild.guildCompanion).toBeNull();
        const healedFieldNames = docClient.update.mock.calls
            .map(([params]) => Object.values(params.ExpressionAttributeNames)[0]);
        expect(healedFieldNames).toContain('guildCompanion');
    });

    // Guild Companion (Cinderroot) Rework's brief `equipped`-field migration was removed the
    // same day the equip/unequip toggle itself was — since guild.guildCompanion reverted to
    // its original two-field shape, every existing guild record (old or newly-donated) is
    // already correctly shaped, so no migration/healing is needed for it at all. A legacy
    // (pre-equipped-field) or a Rework-era (equipped-field) record are both passed through
    // untouched by findGuildById.
    test('passes a guildCompanion record through untouched, whether it predates the brief equipped-field experiment or not', async () => {
        const existingGuild = {
            guildId: 'g1', guildName: 'Honest Workers', guildNameLowercase: 'honest workers',
            memberCap: 5, memberList: [
                { id: 'leader-1', username: 'LeaderOne', role: 'Leader' },
                { id: 'member-1', username: 'MemberOne', role: 'Member' },
            ],
            bankCapacity: 1000000, bankCapacityBonus: 1000000, bankStored: 0,
            raidCount: 0, thumbnailUrl: 'thumb.png', raidTimer: 0, inviteList: [],
            guildBuff: 'workMulti', raidSplitMode: 'even', raidPayoutMode: 'bank',
            guildVersion: 0,
            guildContract: { templateId: null, rotationDate: null, memberBaselines: {}, frozenContribution: 0, completed: false },
            raidHistory: [], contractHistory: [],
            guildCompanion: { id: 'cinderroot', acquiredAt: 1, acquiredRaidTier: 'regular' }
        };
        docClient.query.mockReturnValue(resolved({ Items: [existingGuild] }));
        docClient.update.mockReturnValue(resolved({}));

        const guild = await dynamoHandler.findGuildById('g1');

        expect(guild.guildCompanion).toEqual({ id: 'cinderroot', acquiredAt: 1, acquiredRaidTier: 'regular' });
        const guildCompanionUpdateCall = docClient.update.mock.calls.find(([params]) =>
            params.Key.guildId === 'g1' && Object.values(params.ExpressionAttributeNames)[0] === 'guildCompanion');
        expect(guildCompanionUpdateCall).toBeUndefined();
    });
});

describe('calculateWorkTimerValue', () => {
    // Fieldmouse's workCooldownSkipChance — a real companion perk rather than a mock, so
    // this exercises the actual companionFactory.getActivePerkValue/getActiveCompanion
    // lookups, not a stand-in.
    const userWithFieldmouse = () => ({
        companions: { owned: [{ instanceId: 'fieldmouse-a', id: 'fieldmouse', workCount: 0 }], active: 'fieldmouse-a' }
    });

    afterEach(() => {
        Math.random.mockRestore();
    });

    test('a standard-length cooldown IS skippable on a companion proc', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0); // well below any skipChance
        const userDetails = userWithFieldmouse();

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(result).toBeGreaterThanOrEqual(before);
        expect(result).toBeLessThan(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toBe('fieldmouse');
    });

    // Regression test: a non-immune Poison Potato hit passes its own elevated
    // lockoutSeconds (workFactory.js's handlePoisonPotato), which must never be skippable
    // — previously a companion's workCooldownSkipChance proc on a poisoned call collapsed
    // the real lockout down to "ready now" and chained an immediate extra /work call,
    // whose own normal 5-minute cooldown was the last write to land, so the player saw a
    // bare 5-minute wait after being poisoned instead of the real, longer punishment.
    test('an elevated (non-standard) cooldown, like a Poison Potato lockout, is NEVER skipped even on a companion proc', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0); // would have skipped a standard cooldown
        const userDetails = userWithFieldmouse();
        const poisonLockoutSeconds = Work.POISON_POTATO_TIMER_INCREASE_SECONDS;

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, poisonLockoutSeconds);

        expect(result).toBeGreaterThanOrEqual(before + poisonLockoutSeconds * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toBeUndefined();
        // Never even rolled for a non-standard cooldown, so there's no % to report either
        // — see createPoisonPotatoEmbed's own missedCooldownSkipChance handling.
        expect(userDetails._cooldownSkipChance).toBeUndefined();
    });

    // 2026-09-07, direct instruction ("make poison and mimics stop chained works"). Guinea
    // Pig's immune Poison branch and Mimic Potato both pass Work.WORK_TIMER_SECONDS (neither
    // has an elevated lockout of its own), so the cooldownTime check above could never
    // distinguish them from an ordinary /work resolution — a companion or World Boss proc
    // could still roll a skip and auto-chain despite the scenario being loss-flavored. The
    // new skippable=false parameter (workFactory.js's handlePoisonPotato Guinea Pig branch
    // and handleMimicPotato) is an independent gate for exactly this case.
    test('skippable=false blocks the roll even on a standard cooldown with a companion proc guaranteed', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0); // would have skipped if rolled at all
        const userDetails = userWithFieldmouse();

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS, false);

        expect(result).toBeGreaterThanOrEqual(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toBeUndefined();
        expect(userDetails._cooldownSkipChance).toBeUndefined();
    });

    // Griseous's World Boss buff (systems/raids-and-world-events.md#server-wide-buff) — a
    // second, independent roll reached only once the companion roll (if any) has already
    // missed. Reuses _cooldownSkippedByCompanion (an object here, not a companion id
    // string) specifically so work.js's chain-continuation check keeps working unchanged.
    test('a standard-length cooldown is also skippable on a live World Boss cooldownSkip buff proc, with no companion equipped', async () => {
        docClient.query.mockReturnValue(resolved({
            Items: [{ trackingId: 'world_buff', bossName: 'Griseous, the Dragon Fruit', buffType: 'cooldownSkip', value: 0.05, expiresAt: Date.now() + 3600000 }]
        }));
        jest.spyOn(Math, 'random').mockReturnValue(0); // well below the buff's own value
        const userDetails = {}; // no companion at all

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(result).toBeGreaterThanOrEqual(before);
        expect(result).toBeLessThan(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toEqual({ worldBuffBossName: 'Griseous, the Dragon Fruit' });
    });

    test('an EXPIRED World Boss cooldownSkip buff is never rolled — cooldown proceeds normally', async () => {
        docClient.query.mockReturnValue(resolved({
            Items: [{ trackingId: 'world_buff', bossName: 'Griseous, the Dragon Fruit', buffType: 'cooldownSkip', value: 0.05, expiresAt: Date.now() - 1000 }]
        }));
        jest.spyOn(Math, 'random').mockReturnValue(0); // would have skipped a live buff
        const userDetails = {};

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(result).toBeGreaterThanOrEqual(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toBeUndefined();
    });

    test('a live buff of a DIFFERENT type (e.g. workMulti) never triggers a cooldown skip', async () => {
        docClient.query.mockReturnValue(resolved({
            Items: [{ trackingId: 'world_buff', bossName: 'Thunderlord Raikon', buffType: 'workMulti', value: 0.10, expiresAt: Date.now() + 3600000 }]
        }));
        jest.spyOn(Math, 'random').mockReturnValue(0);
        const userDetails = {};

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(result).toBeGreaterThanOrEqual(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toBeUndefined();
    });
});

// Companion added AFTER the rest of the sources combine, uncapped (2026-09-28, direct
// instruction: "make companion skip chance additive after the rest of the skip chances have
// calculated. Also allow it to bring users over the 60% skip chance cap unbounded"). See
// cooldownFactory.test.js's combineSkipChanceWithCompanionBonus tests for the math itself;
// these confirm the real wiring through calculateWorkTimerValue's actual roll.
describe('calculateWorkTimerValue companion additive/uncapped skip chance', () => {
    let randomSpy;
    afterEach(() => { if (randomSpy) randomSpy.mockRestore(); });

    // DEFAULT_SKIP_CHANCE_CAP lowered 60% -> 40% (2026-09-30) — every worked example below
    // re-derived against the new cap; spud_keep_cooldown_buff mocked at 0.7 still exceeds
    // either cap on its own, so it's still the simplest way to force the "already capped"
    // starting point these tests need.
    test('companion pushes the stamped total past 60% once the other sources are already capped there', async () => {
        // Spud Keep alone mocked at 0.7 -> combineSkipChance caps the OTHER-sources group at
        // 0.6 (raised from 0.4, 2026-12-23). Mochi's real workCooldownSkipChance perk (0.20) is added on top -> 0.80 total.
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'spud_keep_cooldown_buff', holderType: 'guild', holderId: 'g1', buffType: 'cooldownReduction', value: 0.7, expiresAt: Date.now() + 60000 }] }));
        const userDetails = {
            guildId: 'g1',
            companions: { owned: [{ instanceId: 'mochi-a', id: 'mochi', workCount: 0 }], active: 'mochi-a' },
        };

        await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(userDetails._cooldownSkipChance).toBeCloseTo(0.80, 5);
    });

    test('a roll that would have MISSED under the cap-only chance now HITS, thanks to companion\'s uncapped addition', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'spud_keep_cooldown_buff', holderType: 'guild', holderId: 'g1', buffType: 'cooldownReduction', value: 0.7, expiresAt: Date.now() + 60000 }] }));
        randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.7); // > cap-only 0.60, < companion-added 0.80 total
        const userDetails = {
            guildId: 'g1',
            companions: { owned: [{ instanceId: 'mochi-a', id: 'mochi', workCount: 0 }], active: 'mochi-a' },
        };

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        // A hit either way (pickSkipSource's own attribution roll is a separate, cosmetic-only
        // concern — see cooldownFactory.test.js's pickSkipSource tests) — what this test locks
        // in is that the roll succeeded at all, which only happens because the total exceeded
        // the cap-only chance.
        expect(result).toBeGreaterThanOrEqual(before);
        expect(result).toBeLessThan(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toBeDefined();
    });

    test('with no companion equipped, the total caps at 60%', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'spud_keep_cooldown_buff', holderType: 'guild', holderId: 'g1', buffType: 'cooldownReduction', value: 0.7, expiresAt: Date.now() + 60000 }] }));
        const userDetails = { guildId: 'g1' }; // no companions field at all

        await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(userDetails._cooldownSkipChance).toBeCloseTo(0.60, 5);
    });

    // Per-link decay (2026-12-23): work.js stamps _workChainDepth before every link of a chain; each skip
    // already won in this chain lowers the roll by 5 points, applied to the whole total (companion included).
    test('_workChainDepth lowers the stamped chance by 5 points per skip already won this chain, companion bonus included', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'spud_keep_cooldown_buff', holderType: 'guild', holderId: 'g1', buffType: 'cooldownReduction', value: 0.7, expiresAt: Date.now() + 60000 }] }));
        const mk = depth => ({
            guildId: 'g1', _workChainDepth: depth,
            companions: { owned: [{ instanceId: 'mochi-a', id: 'mochi', workCount: 0 }], active: 'mochi-a' },
        });
        const first = mk(0), third = mk(2), ninth = mk(8);
        await dynamoHandler.calculateWorkTimerValue(first, Work.WORK_TIMER_SECONDS);
        await dynamoHandler.calculateWorkTimerValue(third, Work.WORK_TIMER_SECONDS);
        await dynamoHandler.calculateWorkTimerValue(ninth, Work.WORK_TIMER_SECONDS);
        expect(first._cooldownSkipChance).toBeCloseTo(0.80, 5);
        expect(third._cooldownSkipChance).toBeCloseTo(0.70, 5);
        expect(ninth._cooldownSkipChance).toBeCloseTo(0.40, 5);
    });
});

describe('World Boss buff (getActiveWorldBuff / setActiveWorldBuff / isWorldBuffLive)', () => {
    test('getActiveWorldBuff reads the world_buff stats doc', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'world_buff', buffType: 'workMulti', value: 0.10 }] }));
        const buff = await dynamoHandler.getActiveWorldBuff();
        expect(docClient.query).toHaveBeenCalledWith(expect.objectContaining({
            ExpressionAttributeValues: { ':trackingId': 'world_buff' }
        }));
        expect(buff).toEqual({ trackingId: 'world_buff', buffType: 'workMulti', value: 0.10 });
    });

    test('setActiveWorldBuff writes to the world_buff stats doc', async () => {
        docClient.update.mockReturnValue(resolved({}));
        const buff = { bossName: 'Yamsalot, the Iron Yam', buffType: 'starchDiscount', value: 0.10, expiresAt: 123 };
        await dynamoHandler.setActiveWorldBuff(buff);
        const [params] = docClient.update.mock.calls[0];
        expect(params.Key).toEqual({ trackingId: 'world_buff' });
    });

    test('isWorldBuffLive: true only for a matching, not-yet-expired buff', () => {
        const future = Date.now() + 60000, past = Date.now() - 60000;
        expect(dynamoHandler.isWorldBuffLive({ buffType: 'workMulti', expiresAt: future }, 'workMulti')).toBe(true);
        expect(dynamoHandler.isWorldBuffLive({ buffType: 'workMulti', expiresAt: past }, 'workMulti')).toBe(false);
        expect(dynamoHandler.isWorldBuffLive({ buffType: 'cooldownSkip', expiresAt: future }, 'workMulti')).toBe(false);
        expect(dynamoHandler.isWorldBuffLive(null, 'workMulti')).toBe(false);
        expect(dynamoHandler.isWorldBuffLive(undefined, 'workMulti')).toBe(false);
    });
});

// Trading Post's per-player sibling to isWorldBuffLive above — structurally identical,
// just keyed off activePotion's own effectType instead of world_buff's buffType.
describe('isPotionLive', () => {
    test('true only for a matching, not-yet-expired potion', () => {
        const future = Date.now() + 60000, past = Date.now() - 60000;
        expect(dynamoHandler.isPotionLive({ effectType: 'workMulti', expiresAt: future }, 'workMulti')).toBe(true);
        expect(dynamoHandler.isPotionLive({ effectType: 'workMulti', expiresAt: past }, 'workMulti')).toBe(false);
        expect(dynamoHandler.isPotionLive({ effectType: 'workTimer', expiresAt: future }, 'workMulti')).toBe(false);
        expect(dynamoHandler.isPotionLive(null, 'workMulti')).toBe(false);
        expect(dynamoHandler.isPotionLive(undefined, 'workMulti')).toBe(false);
    });
});

// Spud Keep (systems/spud-keep.md) — spud_keep_buff/spud_keep_cooldown_buff mirror
// world_buff's own get/set shape exactly for reads.
describe('Spud Keep buff docs (getActiveSpudKeepBuff / getActiveSpudKeepCooldownBuff)', () => {
    test('getActiveSpudKeepBuff reads the spud_keep_buff stats doc', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'spud_keep_buff', holderType: 'guild', holderId: 'g1', buffType: 'passiveIncome', value: 0.06 }] }));
        const buff = await dynamoHandler.getActiveSpudKeepBuff();
        expect(docClient.query).toHaveBeenCalledWith(expect.objectContaining({
            ExpressionAttributeValues: { ':trackingId': 'spud_keep_buff' }
        }));
        expect(buff.holderType).toBe('guild');
    });

    test('getActiveSpudKeepCooldownBuff reads the spud_keep_cooldown_buff stats doc', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'spud_keep_cooldown_buff', holderType: 'guild', holderId: 'g1', buffType: 'cooldownReduction', value: 0.08 }] }));
        const buff = await dynamoHandler.getActiveSpudKeepCooldownBuff();
        expect(docClient.query).toHaveBeenCalledWith(expect.objectContaining({
            ExpressionAttributeValues: { ':trackingId': 'spud_keep_cooldown_buff' }
        }));
        expect(buff.buffType).toBe('cooldownReduction');
    });
});

// setActiveSpudKeepBundle (2026-09-14 fix) — replaces the old two-independent-writes
// setActiveSpudKeepBuff/setActiveSpudKeepCooldownBuff pair. Root cause of the bug this
// closes: those two were separate sequential `docClient.update` calls, each silently
// swallowing its own failure — a transient failure on the SECOND write after the FIRST
// already succeeded left the two docs disagreeing about who holds the Keep (one already
// updated to the new holder, one still reporting the previous one) until the next fully
// successful daily resolution. A single `transactWrite` makes both docs update together
// or not at all.
describe('setActiveSpudKeepBundle', () => {
    test('writes both docs via a single transactWrite call, one Update item per trackingId', async () => {
        docClient.transactWrite.mockReturnValue(resolved({}));
        const passiveBuff = { holderType: 'guild', holderId: 'g1', holderName: 'g1-name', buffType: 'passiveIncome', value: 0.08, expiresAt: 123, consecutiveHoldCycles: 0 };
        const cooldownBuff = { holderType: 'guild', holderId: 'g1', holderName: 'g1-name', buffType: 'cooldownReduction', value: 0.08, expiresAt: 123 };

        await dynamoHandler.setActiveSpudKeepBundle(passiveBuff, cooldownBuff);

        expect(docClient.transactWrite).toHaveBeenCalledTimes(1);
        const [params] = docClient.transactWrite.mock.calls[0];
        expect(params.TransactItems).toHaveLength(2);
        const passiveItem = params.TransactItems.find(item => item.Update.Key.trackingId === 'spud_keep_buff');
        const cooldownItem = params.TransactItems.find(item => item.Update.Key.trackingId === 'spud_keep_cooldown_buff');
        expect(passiveItem).toBeDefined();
        expect(cooldownItem).toBeDefined();
        // Both items' own attribute values reflect the distinct object each was given —
        // proof this isn't accidentally writing the same payload to both docs.
        expect(Object.values(passiveItem.Update.ExpressionAttributeValues)).toContain(0.08);
        expect(Object.values(cooldownItem.Update.ExpressionAttributeValues)).toContain('cooldownReduction');
    });

    test('a transactWrite failure is swallowed, not thrown — same fire-and-forget convention every other stats write in this file follows', async () => {
        docClient.transactWrite.mockReturnValue(rejected(new Error('TransactionCanceledException')));
        await expect(dynamoHandler.setActiveSpudKeepBundle(
            { holderType: 'mercenary', holderId: null, buffType: 'passiveIncome', value: 0.06 },
            { holderType: 'mercenary', holderId: null, buffType: 'cooldownReduction', value: 0.06 }
        )).resolves.toBeUndefined();
    });
});

// addStatFields (systems/spud-keep.md) — the first real consumer of buildUpdateExpression's
// own already-existing-but-previously-unused `addAttributes` parameter for the stats table.
describe('addStatFields', () => {
    test('issues an ADD UpdateExpression against the given trackingId', async () => {
        docClient.update.mockReturnValue(resolved({}));
        await dynamoHandler.addStatFields('spud_keep', { potPotatoes: 500 });
        const [params] = docClient.update.mock.calls[0];
        expect(params.TableName).toBe('leash-gromp-stats');
        expect(params.Key).toEqual({ trackingId: 'spud_keep' });
        expect(params.UpdateExpression).toBe('add #a0 :a0');
        expect(params.ExpressionAttributeValues[':a0']).toBe(500);
    });

    test('a negative amount subtracts via the same ADD expression (step 8\'s exact-payout subtraction)', async () => {
        docClient.update.mockReturnValue(resolved({}));
        await dynamoHandler.addStatFields('spud_keep', { potPotatoes: -500 });
        const [params] = docClient.update.mock.calls[0];
        expect(params.ExpressionAttributeValues[':a0']).toBe(-500);
    });

    test('an empty addAttributes object never issues a write', async () => {
        await dynamoHandler.addStatFields('spud_keep', {});
        expect(docClient.update).not.toHaveBeenCalled();
    });
});

// Spud Keep's passive-income half (systems/spud-keep.md) — folds additively into
// passivePotatoHandler's per-user passive gain, gated per-user by
// spudKeepFactory.isSpudKeepBuffLiveForUser (guildId/isMercenary), unlike the World Boss
// buff above which is free for everyone.
describe('passivePotatoHandler Spud Keep passive term', () => {
    test('a live guild-holder buff boosts only a member of the exact holding guild', async () => {
        const memberOfHolder = { userId: 'u1', guildId: 'g1', passiveAmount: 1000, bankStored: 0, totalEarnings: 0, potatoes: 0, starches: 0, workCount: 1 };
        const outsider = { userId: 'u2', guildId: 'g2', passiveAmount: 1000, bankStored: 0, totalEarnings: 0, potatoes: 0, starches: 0, workCount: 1 };
        docClient.scan.mockReturnValue(resolved({ Items: [memberOfHolder, outsider] }));
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'spud_keep_buff', holderType: 'guild', holderId: 'g1', buffType: 'passiveIncome', value: 0.06, expiresAt: Date.now() + 60000 }] }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.passivePotatoHandler(288);

        const memberUpdate = docClient.update.mock.calls.find(([params]) => params.Key.userId === 'u1');
        const outsiderUpdate = docClient.update.mock.calls.find(([params]) => params.Key.userId === 'u2');
        expect(memberUpdate[0].ExpressionAttributeValues[':bankStored']).toBe(Math.round(1000 * 1.06 / 288));
        expect(outsiderUpdate[0].ExpressionAttributeValues[':bankStored']).toBe(Math.round(1000 / 288));
    });
});

// Spud Keep's cooldown-skip half (systems/spud-keep.md) — a flat holder-wide chance folded
// into calculateWorkTimerValue's single combined roll (cooldown-skip overhaul, 2026-09-05)
// rather than a deterministic reduction — see the cooldownFactory tests for the combine/roll
// math itself; these confirm the real wiring (guild lookup + attribution shape).
describe('calculateWorkTimerValue Spud Keep cooldown term', () => {
    let randomSpy;
    afterEach(() => { if (randomSpy) randomSpy.mockRestore(); });

    test('a live guild-holder cooldown buff can skip a member\'s /work cooldown entirely on a hit', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'spud_keep_cooldown_buff', holderType: 'guild', holderId: 'g1', buffType: 'cooldownReduction', value: 0.08, expiresAt: Date.now() + 60000 }] }));
        randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0); // well below 0.08
        const userDetails = { guildId: 'g1' };

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(result).toBeGreaterThanOrEqual(before);
        expect(result).toBeLessThan(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toEqual({ source: 'spudKeep' });
    });

    test('a live guild-holder cooldown buff leaves the FULL cooldown on a miss (no partial reduction), but stamps the % chance that was rolled', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'spud_keep_cooldown_buff', holderType: 'guild', holderId: 'g1', buffType: 'cooldownReduction', value: 0.08, expiresAt: Date.now() + 60000 }] }));
        randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.99); // well above 0.08
        const userDetails = { guildId: 'g1' };

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(result).toBeGreaterThanOrEqual(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toBeUndefined();
        // 2026-09-05, player-reported: a miss should still stamp the % chance that was
        // rolled (_cooldownSkipChance) so work.js can show it on the result embed instead
        // of leaving the player wondering whether they even had a real shot.
        expect(userDetails._cooldownSkipChance).toBeCloseTo(0.08);
    });

    test('a live buff held by a DIFFERENT guild never rolls a skip for this user', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'spud_keep_cooldown_buff', holderType: 'guild', holderId: 'g1', buffType: 'cooldownReduction', value: 0.08, expiresAt: Date.now() + 60000 }] }));
        randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0); // would have hit if it applied
        const userDetails = { guildId: 'g2' };

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(result).toBeGreaterThanOrEqual(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toBeUndefined();
    });
});

// Guild's own selected workTimer buff — same conversion, same combined roll.
describe('calculateWorkTimerValue guild workTimer buff', () => {
    let randomSpy;
    afterEach(() => { if (randomSpy) randomSpy.mockRestore(); });

    function mockGuildQuery(guildBuff) {
        docClient.query.mockImplementation((params) => {
            if (params.ExpressionAttributeValues && ':guildId' in params.ExpressionAttributeValues) {
                return resolved({ Items: [{ guildId: 'g1', guildName: 'Spud Squad', guildBuff, raidCount: 0 }] });
            }
            return resolved({ Items: [] }); // no world buff, no Spud Keep buff live
        });
    }

    test('a guild with the workTimer buff selected can skip a member\'s cooldown on a hit', async () => {
        mockGuildQuery('workTimer');
        randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
        const userDetails = { guildId: 'g1' };

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(result).toBeGreaterThanOrEqual(before);
        expect(result).toBeLessThan(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toEqual({ source: 'guildBuff', label: 'Spud Squad' });
    });

    test('a guild with a DIFFERENT buff selected never rolls a workTimer skip', async () => {
        mockGuildQuery('robChance');
        randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
        const userDetails = { guildId: 'g1' };

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(result).toBeGreaterThanOrEqual(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toBeUndefined();
    });
});

// Mercenary Buff's own selected workTimer category (systems/mercenary-bounties.md#mercenary-
// buff) — same conversion, same combined roll, same attribution shape as the guild workTimer
// buff above.
describe('calculateWorkTimerValue mercenary workTimer buff', () => {
    let randomSpy;
    afterEach(() => { if (randomSpy) randomSpy.mockRestore(); });

    test('a mercenary with the workTimer buff selected can skip their own cooldown on a hit', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [] })); // no world buff, no Spud Keep buff, not guilded
        randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
        const userDetails = { guildId: 0, isMercenary: true, mercenaryBuff: 'workTimer', mercenaryBountyWinCount: 0 };

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(result).toBeGreaterThanOrEqual(before);
        expect(result).toBeLessThan(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toEqual({ source: 'mercenaryBuff' });
    });

    test('a mercenary with a DIFFERENT buff selected never rolls a workTimer skip from this source', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [] }));
        randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
        const userDetails = { guildId: 0, isMercenary: true, mercenaryBuff: 'robChance', mercenaryBountyWinCount: 0 };

        const before = Date.now();
        const result = await dynamoHandler.calculateWorkTimerValue(userDetails, Work.WORK_TIMER_SECONDS);

        expect(result).toBeGreaterThanOrEqual(before + Work.WORK_TIMER_SECONDS * 1000);
        expect(userDetails._cooldownSkippedByCompanion).toBeUndefined();
    });
});

// getWorkCooldownSkipSources (2026-09-05, direct instruction — "can we get all the user's
// skip chances for all the various mechanics somewhere... a dedicated embed") — the exact
// same source-gathering calculateWorkTimerValue rolls against, extracted so /skip-chances
// can preview it without performing a roll. No Math.random mocking needed here since this
// function never rolls anything itself.
describe('getWorkCooldownSkipSources', () => {
    test('returns all six sources at 0 chance and null labels when nothing is active', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [] })); // no world buff, no Spud Keep buff
        const userDetails = {};

        const sources = await dynamoHandler.getWorkCooldownSkipSources(userDetails);

        expect(sources).toEqual([
            { key: 'companion', chance: 0, label: null },
            { key: 'worldBuff', chance: 0, label: null },
            { key: 'guildBuff', chance: 0, label: null },
            { key: 'spudKeep', chance: 0, label: 'Spud Keep' },
            { key: 'mercenaryBuff', chance: 0, label: 'Mercenary Buff' },
            { key: 'potion', chance: 0, label: 'Trading Post' },
        ]);
    });

    // Trading Post's Quickstep Tonic (systems/trading-post.md) — a 6th skip-chance source,
    // read straight off userDetails.activePotion (no DB fetch, unlike worldBuff/guildBuff).
    test('a live workTimer potion shows its own chance', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [] }));
        const userDetails = { activePotion: { potionId: 'quickstepTonic', effectType: 'workTimer', value: 0.1, expiresAt: Date.now() + 3600000 } };

        const sources = await dynamoHandler.getWorkCooldownSkipSources(userDetails);

        expect(sources.find(s => s.key === 'potion')).toEqual({ key: 'potion', chance: 0.1, label: 'Trading Post' });
    });

    test('an expired or wrong-type potion shows a 0 potion chance', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [] }));

        const expired = await dynamoHandler.getWorkCooldownSkipSources({ activePotion: { effectType: 'workTimer', value: 0.1, expiresAt: Date.now() - 1000 } });
        expect(expired.find(s => s.key === 'potion').chance).toBe(0);

        const wrongType = await dynamoHandler.getWorkCooldownSkipSources({ activePotion: { effectType: 'workMulti', value: 0.08, expiresAt: Date.now() + 3600000 } });
        expect(wrongType.find(s => s.key === 'potion').chance).toBe(0);
    });

    // Mercenary Buff's workTimer category (systems/mercenary-bounties.md#mercenary-buff) —
    // a 5th skip-chance source alongside companion/worldBuff/guildBuff/spudKeep above.
    test('a mercenary with the workTimer buff selected shows its own rank-scaled chance', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [] })); // no world buff, no Spud Keep buff
        const { MercenaryBuffScaling } = require('../constants');
        const userDetails = { isMercenary: true, mercenaryBuff: 'workTimer', mercenaryBountyWinCount: 0 }; // Rank 1

        const sources = await dynamoHandler.getWorkCooldownSkipSources(userDetails);

        expect(sources.find(s => s.key === 'mercenaryBuff')).toEqual({
            key: 'mercenaryBuff',
            chance: MercenaryBuffScaling.workTimer[0], // Rank 1, index 0
            label: 'Mercenary Buff',
        });
    });

    test('a non-mercenary, or a mercenary with a different buff selected, shows a 0 mercenaryBuff chance', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [] }));

        const sourcesNonMercenary = await dynamoHandler.getWorkCooldownSkipSources({ isMercenary: false, mercenaryBuff: 'workTimer' });
        expect(sourcesNonMercenary.find(s => s.key === 'mercenaryBuff').chance).toBe(0);

        const sourcesWrongBuff = await dynamoHandler.getWorkCooldownSkipSources({ isMercenary: true, mercenaryBuff: 'robChance' });
        expect(sourcesWrongBuff.find(s => s.key === 'mercenaryBuff').chance).toBe(0);
    });

    test('a live World Boss cooldownSkip buff shows its own chance and boss name', async () => {
        docClient.query.mockReturnValue(resolved({
            Items: [{ trackingId: 'world_buff', bossName: 'Griseous, the Dragon Fruit', buffType: 'cooldownSkip', value: 0.05, expiresAt: Date.now() + 3600000 }]
        }));
        const userDetails = {};

        const sources = await dynamoHandler.getWorkCooldownSkipSources(userDetails);

        const worldBuffSource = sources.find(s => s.key === 'worldBuff');
        expect(worldBuffSource).toEqual({ key: 'worldBuff', chance: 0.05, label: 'Griseous, the Dragon Fruit' });
    });

    test('a guild with the workTimer buff selected shows its own chance and guild name', async () => {
        docClient.query.mockImplementation((params) => {
            if (params.ExpressionAttributeValues && ':guildId' in params.ExpressionAttributeValues) {
                return resolved({ Items: [{ guildId: 'g1', guildName: 'Spud Squad', guildBuff: 'workTimer', raidCount: 0 }] });
            }
            return resolved({ Items: [] });
        });
        const userDetails = { guildId: 'g1' };

        const sources = await dynamoHandler.getWorkCooldownSkipSources(userDetails);

        const guildBuffSource = sources.find(s => s.key === 'guildBuff');
        expect(guildBuffSource.label).toBe('Spud Squad');
        expect(guildBuffSource.chance).toBeGreaterThan(0);
    });
});

// Brassica's passiveBoost buff (systems/raids-and-world-events.md#server-wide-buff) folds
// additively into passivePotatoHandler's per-user passive gain, same site as
// passiveIncomePercent/rebirthPercent.
describe('passivePotatoHandler world buff term', () => {
    const baseUser = { userId: 'u1', passiveAmount: 1000, bankStored: 0, totalEarnings: 0, potatoes: 0, starches: 0, workCount: 1 };

    test('a live passiveBoost buff adds its value on top of the normal passive gain', async () => {
        docClient.scan.mockReturnValue(resolved({ Items: [baseUser] }));
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'world_buff', buffType: 'passiveBoost', value: 0.10, expiresAt: Date.now() + 60000 }] }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.passivePotatoHandler(288); // 288 = ticks/day at the real 5-minute cadence

        const [updateParams] = docClient.update.mock.calls[0];
        expect(updateParams.ExpressionAttributeValues[':bankStored']).toBe(Math.round(1000 * 1.10 / 288));
    });

    test('an expired or absent buff leaves the passive gain unboosted', async () => {
        docClient.scan.mockReturnValue(resolved({ Items: [baseUser] }));
        docClient.query.mockReturnValue(resolved({ Items: [] }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.passivePotatoHandler(288);

        const [updateParams] = docClient.update.mock.calls[0];
        expect(updateParams.ExpressionAttributeValues[':bankStored']).toBe(Math.round(1000 / 288));
    });
});

// Trading Post's Hoarder's Brew (systems/trading-post.md) folds additively into
// passivePotatoHandler's per-user passive gain, same site/shape as
// passiveIncomePercent/rebirthPercent/worldBuffPassivePercent/spudKeepPassivePercent above.
describe('passivePotatoHandler potion term', () => {
    test('a live passiveAmount potion adds its value on top of the normal passive gain', async () => {
        const user = { userId: 'u1', passiveAmount: 1000, bankStored: 0, totalEarnings: 0, potatoes: 0, starches: 0, workCount: 1, activePotion: { potionId: 'hoardersBrew', effectType: 'passiveAmount', value: 0.08, expiresAt: Date.now() + 60000 } };
        docClient.scan.mockReturnValue(resolved({ Items: [user] }));
        docClient.query.mockReturnValue(resolved({ Items: [] })); // no world buff, no Spud Keep buff
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.passivePotatoHandler(288);

        const [updateParams] = docClient.update.mock.calls[0];
        expect(updateParams.ExpressionAttributeValues[':bankStored']).toBe(Math.round(1000 * 1.08 / 288));
    });

    test('an expired potion, or one of a different effectType, leaves the passive gain unboosted', async () => {
        const expiredUser = { userId: 'u1', passiveAmount: 1000, bankStored: 0, totalEarnings: 0, potatoes: 0, starches: 0, workCount: 1, activePotion: { potionId: 'hoardersBrew', effectType: 'passiveAmount', value: 0.08, expiresAt: Date.now() - 1000 } };
        docClient.scan.mockReturnValue(resolved({ Items: [expiredUser] }));
        docClient.query.mockReturnValue(resolved({ Items: [] }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.passivePotatoHandler(288);

        const [updateParams] = docClient.update.mock.calls[0];
        expect(updateParams.ExpressionAttributeValues[':bankStored']).toBe(Math.round(1000 / 288));
    });

    // getUsers() is a raw scan — a record only ever auto-vivified by an ADD-only write (or
    // simply not yet healed) can genuinely be missing activePotion entirely. isPotionLive's
    // own `Boolean(potion && ...)` guard must not throw on that, same defense every other
    // field in this loop already gets via toNumber.
    test('a record missing activePotion entirely does not throw and is treated as no potion', async () => {
        const unhealedUser = { userId: 'u1', passiveAmount: 1000, bankStored: 0, totalEarnings: 0, potatoes: 0, starches: 0, workCount: 1 };
        docClient.scan.mockReturnValue(resolved({ Items: [unhealedUser] }));
        docClient.query.mockReturnValue(resolved({ Items: [] }));
        docClient.update.mockReturnValue(resolved({}));

        await expect(dynamoHandler.passivePotatoHandler(288)).resolves.not.toThrow();
        const [updateParams] = docClient.update.mock.calls[0];
        expect(updateParams.ExpressionAttributeValues[':bankStored']).toBe(Math.round(1000 / 288));
    });
});

// Passive-pet leveling (2026-08-30) — companionFactory.applyPassiveCompanionTick ticked
// once per user per 5-minute cycle for whoever has a passiveIncomePercent companion
// equipped (Rootcarver/Elder Rootbeard/Mochi). tickSeconds is derived from timesInADay
// itself (86400/288 = 300s) rather than a second hardcoded constant.
describe('passivePotatoHandler passive-pet leveling', () => {
    test('a live Rootcarver (passiveIncomePercent) gains time-based workCount via a second write', async () => {
        const user = {
            userId: 'u1', passiveAmount: 1000, bankStored: 0, totalEarnings: 0, potatoes: 0, starches: 0, workCount: 1,
            companions: { owned: [{ instanceId: 'rootcarver-a', id: 'rootcarver', workCount: 10, passiveLevelAccumulatorSeconds: 300 }], active: 'rootcarver-a' }
        };
        docClient.scan.mockReturnValue(resolved({ Items: [user] }));
        docClient.query.mockReturnValue(resolved({ Items: [] }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.passivePotatoHandler(288);

        // The bankStored/totalEarnings write is always first, then the companions write
        // (only fired when applyPassiveCompanionTick actually changes something); a third
        // call is the trailing updateStatFields("economy", ...) write, unrelated here.
        expect(docClient.update).toHaveBeenCalledTimes(3);
        const [companionsParams] = docClient.update.mock.calls[1];
        const updatedCompanions = companionsParams.ExpressionAttributeValues[':s0'];
        // 300 (existing accumulator) + 300 (this tick) = 600 >= 450 -> +1 workCount, 150 remainder.
        expect(updatedCompanions.owned[0].workCount).toBe(11);
        expect(updatedCompanions.owned[0].passiveLevelAccumulatorSeconds).toBe(150);
    });

    test('a user with no passive-perk companion equipped gets no second write', async () => {
        const user = {
            userId: 'u1', passiveAmount: 1000, bankStored: 0, totalEarnings: 0, potatoes: 0, starches: 0, workCount: 1,
            companions: { owned: [{ instanceId: 'sprout-a', id: 'sprout', workCount: 5 }], active: 'sprout-a' }
        };
        docClient.scan.mockReturnValue(resolved({ Items: [user] }));
        docClient.query.mockReturnValue(resolved({ Items: [] }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.passivePotatoHandler(288);

        // Just the bankStored/totalEarnings write plus the trailing economy stat write —
        // no companions write, since this user has nothing to level passively.
        expect(docClient.update).toHaveBeenCalledTimes(2);
    });
});

// Bank Pet leveling (2026-09-16) — companionFactory.applyBankCompanionTick ticked once per
// user per 5-minute cycle for whoever has a bankCapacityPercent companion equipped (Ladybug,
// the only current carrier). The fill ratio is computed inline in passivePotatoHandler itself
// (mirroring safehouseFactory.getMainSafehouseCapacity's formula defensively, since this loop
// reads raw getUsers() records rather than findUser's self-healed ones).
describe('passivePotatoHandler Bank Pet leveling', () => {
    test('a live Ladybug (bankCapacityPercent) at 100% fill gains workCount via a second write', async () => {
        // Ladybug's own +12% perk applies to the ACTIVE companion's bank capacity too —
        // capacity = round(1000 * 1.12) = 1120, matched exactly by bankStored below.
        const user = {
            userId: 'u1', passiveAmount: 0, bankStored: 1120, bankCapacity: 1000, totalEarnings: 0, potatoes: 0, starches: 0, workCount: 1,
            regrades: { bankCapacity: { regradeAmount: 0 } },
            companions: { owned: [{ instanceId: 'ladybug-a', id: 'ladybug', workCount: 10, bankLevelAccumulatorSeconds: 300 }], active: 'ladybug-a' }
        };
        docClient.scan.mockReturnValue(resolved({ Items: [user] }));
        docClient.query.mockReturnValue(resolved({ Items: [] }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.passivePotatoHandler(288);

        expect(docClient.update).toHaveBeenCalledTimes(3);
        const [companionsParams] = docClient.update.mock.calls[1];
        const updatedCompanions = companionsParams.ExpressionAttributeValues[':s0'];
        // 300 (existing accumulator) + 300*1.0 (this tick, 100% fill) = 600 >= 450 -> +1, 150 remainder.
        expect(updatedCompanions.owned[0].workCount).toBe(11);
        expect(updatedCompanions.owned[0].bankLevelAccumulatorSeconds).toBe(150);
    });

    test('a half-full bank only accumulates half the tick toward the grant', async () => {
        const user = {
            userId: 'u1', passiveAmount: 0, bankStored: 560, bankCapacity: 1000, totalEarnings: 0, potatoes: 0, starches: 0, workCount: 1,
            regrades: { bankCapacity: { regradeAmount: 0 } },
            companions: { owned: [{ instanceId: 'ladybug-a', id: 'ladybug', workCount: 10 }], active: 'ladybug-a' }
        };
        docClient.scan.mockReturnValue(resolved({ Items: [user] }));
        docClient.query.mockReturnValue(resolved({ Items: [] }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.passivePotatoHandler(288);

        const [companionsParams] = docClient.update.mock.calls[1];
        const updatedCompanions = companionsParams.ExpressionAttributeValues[':s0'];
        // 560 / 1120 = 0.5 fill ratio -> 300 * 0.5 = 150s accumulated, no grant yet.
        expect(updatedCompanions.owned[0].workCount).toBe(10);
        expect(updatedCompanions.owned[0].bankLevelAccumulatorSeconds).toBe(150);
    });

    test('a near-empty bank below the 10% floor still writes (lastUsedAt), but grants nothing', async () => {
        const user = {
            userId: 'u1', passiveAmount: 0, bankStored: 50, bankCapacity: 1000, totalEarnings: 0, potatoes: 0, starches: 0, workCount: 1,
            regrades: { bankCapacity: { regradeAmount: 0 } },
            companions: { owned: [{ instanceId: 'ladybug-a', id: 'ladybug', workCount: 10, bankLevelAccumulatorSeconds: 200 }], active: 'ladybug-a' }
        };
        docClient.scan.mockReturnValue(resolved({ Items: [user] }));
        docClient.query.mockReturnValue(resolved({ Items: [] }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.passivePotatoHandler(288);

        // 50 / 1120 ≈ 4.5% fill, below BANK_LEVEL_MIN_FILL_RATIO (10%) -> this tick
        // contributes 0 seconds, so the accumulator stays exactly where it was — but a write
        // still happens (lastUsedAt refreshes every tick the perk matches, same convention
        // applyPassiveCompanionTick already uses, regardless of whether anything else moved).
        expect(docClient.update).toHaveBeenCalledTimes(3);
        const [companionsParams] = docClient.update.mock.calls[1];
        const updatedCompanions = companionsParams.ExpressionAttributeValues[':s0'];
        expect(updatedCompanions.owned[0].workCount).toBe(10);
        expect(updatedCompanions.owned[0].bankLevelAccumulatorSeconds).toBe(200);
    });

    test('a fully-maxed bank-capacity regrade counts as 100% fill regardless of bankStored', async () => {
        const user = {
            userId: 'u1', passiveAmount: 0, bankStored: 0, bankCapacity: 1000, totalEarnings: 0, potatoes: 0, starches: 0, workCount: 1,
            regrades: { bankCapacity: { regradeAmount: 103000000000 } }, // REGRADE_CAPS.bankCapacity
            companions: { owned: [{ instanceId: 'ladybug-a', id: 'ladybug', workCount: 10 }], active: 'ladybug-a' }
        };
        docClient.scan.mockReturnValue(resolved({ Items: [user] }));
        docClient.query.mockReturnValue(resolved({ Items: [] }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.passivePotatoHandler(288);

        const [companionsParams] = docClient.update.mock.calls[1];
        const updatedCompanions = companionsParams.ExpressionAttributeValues[':s0'];
        // A maxed regrade forces fill ratio 1.0 (never bankStored/Infinity), so the full
        // 300s tick counts even though bankStored itself is 0.
        expect(updatedCompanions.owned[0].bankLevelAccumulatorSeconds).toBe(300);
    });
});

// Mercenary Leaderboard (2026-08-31) — live full-scan + sort, exact mirror of
// getSortedGuildsByLevelAndRaidCount's own shape. Filtered to mercenaryBountyWinCount > 0
// (not isMercenary === true) since /retire-mercenary leaves the win count untouched while
// flipping isMercenary to false — a retired champion must still show up on their own
// leaderboard.
describe('getSortedMercenariesByBountyWins', () => {
    test('sorts descending by mercenaryBountyWinCount', async () => {
        const users = [
            { userId: 'u1', username: 'Low', mercenaryBountyWinCount: 5, isMercenary: true },
            { userId: 'u2', username: 'High', mercenaryBountyWinCount: 50, isMercenary: true },
            { userId: 'u3', username: 'Mid', mercenaryBountyWinCount: 20, isMercenary: true },
        ];
        docClient.scan.mockReturnValue(resolved({ Items: users }));

        const sorted = await dynamoHandler.getSortedMercenariesByBountyWins();

        expect(sorted.map(u => u.userId)).toEqual(['u2', 'u3', 'u1']);
    });

    test('excludes users with mercenaryBountyWinCount 0 or unset (never a mercenary)', async () => {
        const users = [
            { userId: 'u1', username: 'NeverMerc', mercenaryBountyWinCount: 0, isMercenary: false },
            { userId: 'u2', username: 'NoFieldAtAll' },
            { userId: 'u3', username: 'RealMerc', mercenaryBountyWinCount: 3, isMercenary: true },
        ];
        docClient.scan.mockReturnValue(resolved({ Items: users }));

        const sorted = await dynamoHandler.getSortedMercenariesByBountyWins();

        expect(sorted.map(u => u.userId)).toEqual(['u3']);
    });

    // The whole reason for filtering on the win count rather than isMercenary — a retired
    // mercenary's win count is explicitly left untouched by /retire-mercenary.
    test('includes a retired mercenary (isMercenary: false) as long as their win count is still > 0', async () => {
        const users = [
            { userId: 'u1', username: 'Retired', mercenaryBountyWinCount: 40, isMercenary: false },
        ];
        docClient.scan.mockReturnValue(resolved({ Items: users }));

        const sorted = await dynamoHandler.getSortedMercenariesByBountyWins();

        expect(sorted.map(u => u.userId)).toEqual(['u1']);
    });
});

// Array.isArray guard (2026-09-29, crash-hardening pass — see tower.md) — recordTowerLeaderboardEntry/
// getTowerLeaderboard/removeTowerLeaderboardEntry all read the same tower_leaderboard.entries
// field the same read-modify-write way; a corrupted (present but non-array) `entries` value used
// to slip past the old `(tower && tower.entries) || []` check and crash the next real array
// operation (`.push`/`.find`) with a TypeError. These lock in the fallback-to-[] behavior.
describe('tower_leaderboard entries — corrupted (non-array) shape falls back to [] instead of throwing', () => {
    test('recordTowerLeaderboardEntry falls back to a fresh array and still appends the new entry', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'tower_leaderboard', entries: 'not-an-array' }] }));
        docClient.update.mockReturnValue(resolved({}));

        await expect(dynamoHandler.recordTowerLeaderboardEntry({ userId: 'u1', username: 'New', floor: 5 })).resolves.not.toThrow();

        const [params] = docClient.update.mock.calls[0];
        expect(params.ExpressionAttributeValues[':s0']).toEqual([{ userId: 'u1', username: 'New', floor: 5 }]);
    });

    test('getTowerLeaderboard returns [] instead of the corrupted value', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'tower_leaderboard', entries: { not: 'an array' } }] }));

        const entries = await dynamoHandler.getTowerLeaderboard();

        expect(entries).toEqual([]);
    });
});

// /admin reset-tower's "full wipe" option (2026-09-24) — removes exactly one player's own
// entry from today's tower_leaderboard batch, leaving every other entry untouched.
describe('removeTowerLeaderboardEntry', () => {
    test('removes the matching entry and rewrites the array without it', async () => {
        const entries = [
            { userId: 'u1', username: 'Other', floor: 10, potatoes: 1000 },
            { userId: 'u2', username: 'Target', floor: 30, potatoes: 5000 },
            { userId: 'u3', username: 'AnotherOne', floor: 5, potatoes: 500 },
        ];
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'tower_leaderboard', entries }] }));
        docClient.update.mockReturnValue(resolved({}));

        const removed = await dynamoHandler.removeTowerLeaderboardEntry('u2');

        expect(removed).toEqual(entries[1]);
        const [params] = docClient.update.mock.calls[0];
        expect(params.ExpressionAttributeValues[':s0']).toEqual([entries[0], entries[2]]);
    });

    test('returns null and writes nothing when the player has no entry today', async () => {
        const entries = [{ userId: 'u1', username: 'Other', floor: 10, potatoes: 1000 }];
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'tower_leaderboard', entries }] }));

        const removed = await dynamoHandler.removeTowerLeaderboardEntry('u2');

        expect(removed).toBeNull();
        expect(docClient.update).not.toHaveBeenCalled();
    });

    test('returns null without writing when the leaderboard doc does not exist yet (fresh day, no runs yet)', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [] }));

        const removed = await dynamoHandler.removeTowerLeaderboardEntry('u2');

        expect(removed).toBeNull();
        expect(docClient.update).not.toHaveBeenCalled();
    });

    test('returns null without throwing when entries is a corrupted (non-array) value', async () => {
        docClient.query.mockReturnValue(resolved({ Items: [{ trackingId: 'tower_leaderboard', entries: 'not-an-array' }] }));

        const removed = await dynamoHandler.removeTowerLeaderboardEntry('u2');

        expect(removed).toBeNull();
        expect(docClient.update).not.toHaveBeenCalled();
    });
});

// Nested document-path support in buildUpdateExpression (2026-10-11, base-drift refactor —
// see statWriteFactory.js): a dotted key expands to one name placeholder per segment so a
// single UpdateItem can atomically ADD to raw + sweetPotatoBuffs.<stat> + regrades.<track>.
// regradeAmount instead of overwriting whole objects from a stale snapshot.
describe('updateUserFields — nested document paths (atomic stat increments)', () => {
    test('a dotted ADD key becomes a per-segment name path, flat keys keep their legacy placeholders', async () => {
        docClient.update.mockReturnValue(resolved({ Attributes: {} }));
        await dynamoHandler.updateUserFields('u1', { potatoes: 5 }, { passiveAmount: 100, 'sweetPotatoBuffs.passiveAmount': 100 });

        const params = docClient.update.mock.calls[0][0];
        expect(params.UpdateExpression).toBe('set #s0 = :s0 add #a0 :a0, #a1_0.#a1_1 :a1');
        expect(params.ExpressionAttributeNames).toEqual({
            '#s0': 'potatoes',
            '#a0': 'passiveAmount',
            '#a1_0': 'sweetPotatoBuffs',
            '#a1_1': 'passiveAmount',
        });
        expect(params.ExpressionAttributeValues).toEqual({ ':s0': 5, ':a0': 100, ':a1': 100 });
    });

    test('a dotted SET key (e.g. a failStack reset) expands the same way and coexists with a sibling-leaf ADD', async () => {
        docClient.update.mockReturnValue(resolved({ Attributes: {} }));
        await dynamoHandler.updateUserFields('u1',
            { 'regrades.workMulti.failStack': 0 },
            { 'regrades.workMulti.regradeAmount': 10 });

        const params = docClient.update.mock.calls[0][0];
        expect(params.UpdateExpression).toBe('set #s0_0.#s0_1.#s0_2 = :s0 add #a0_0.#a0_1.#a0_2 :a0');
        expect(params.ExpressionAttributeNames['#s0_2']).toBe('failStack');
        expect(params.ExpressionAttributeNames['#a0_2']).toBe('regradeAmount');
    });
});

// healBaseDrift's persisted write is a CONDITIONAL per-stat SET (2026-10-11, base-drift
// refactor — see dynamoHandler.healBaseDriftConditionally): guarded on the raw stat,
// sweetPotatoBuffs.<stat> and regradeAmount still being exactly what the drift was computed
// from, so it can neither overwrite a grant that landed since the read (the old whole-object
// SET did) nor double-apply when two commands look the same user up at once (a naive ADD
// would). A failed condition just skips the heal; the next findUser re-derives it fresh.
describe('findUser base-drift heal — conditional, never a whole-object overwrite', () => {
    function driftedItem(userId) {
        return {
            userId, username: 'n',
            workMultiplierAmount: 148.40, // base 100.80 -> 0.80 above the top tier
            passiveAmount: 0,
            bankCapacity: Bank.STARTING_CAPACITY,
            sweetPotatoBuffs: { workMultiplierAmount: 47.60, passiveAmount: 0, bankCapacity: 0 },
            regrades: {
                workMulti: { regradeAmount: 0, failStack: 0 },
                passiveAmount: { regradeAmount: 0, failStack: 0 },
                bankCapacity: { regradeAmount: 0, failStack: 0 },
            },
        };
    }

    test('sets only sweetPotatoBuffs.<stat>, guarded by a condition on the raw stat, sweet value and regradeAmount it was computed from', async () => {
        docClient.query.mockReturnValue(resolved({ Count: 1, Items: [driftedItem('u30')] }));
        docClient.update.mockReturnValue(resolved({}));

        await dynamoHandler.findUser('u30', 'n');

        const [params] = docClient.update.mock.calls.find(([p]) => p.ConditionExpression);
        expect(params.UpdateExpression).toBe('set #sw.#st0 = :new0');
        expect(params.ConditionExpression).toBe('#sw.#st0 = :oldSweet0 AND #st0 = :oldRaw0 AND #rg.#rk0.#ra = :oldRegrade0');
        expect(params.ExpressionAttributeNames).toMatchObject({ '#sw': 'sweetPotatoBuffs', '#rg': 'regrades', '#st0': 'workMultiplierAmount', '#rk0': 'workMulti', '#ra': 'regradeAmount' });
        expect(params.ExpressionAttributeValues[':new0']).toBeCloseTo(48.40);
        expect(params.ExpressionAttributeValues[':oldSweet0']).toBe(47.60);
        expect(params.ExpressionAttributeValues[':oldRaw0']).toBe(148.40);
        expect(params.ExpressionAttributeValues[':oldRegrade0']).toBe(0);
    });

    test('a failed condition (something changed the stat first) skips the heal quietly and returns the record unhealed', async () => {
        docClient.query.mockReturnValue(resolved({ Count: 1, Items: [driftedItem('u31')] }));
        docClient.update.mockReturnValue(rejected(Object.assign(new Error('cond'), { code: 'ConditionalCheckFailedException' })));
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

        const user = await dynamoHandler.findUser('u31', 'n');

        expect(user.sweetPotatoBuffs.workMultiplierAmount).toBe(47.60);
        expect(logSpy.mock.calls.some(([m]) => String(m).includes('did not heal base-vs-shop-tier drift for u31'))).toBe(true);
        logSpy.mockRestore();
    });

    test('a successful heal logs the exact before/after numbers so an admin can trace a demotion', async () => {
        docClient.query.mockReturnValue(resolved({ Count: 1, Items: [driftedItem('u32')] }));
        docClient.update.mockReturnValue(resolved({}));
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

        await dynamoHandler.findUser('u32', 'n');

        const line = logSpy.mock.calls.map(([m]) => String(m)).find(m => m.includes('healed base-vs-shop-tier drift for u32'));
        expect(line).toBeDefined();
        expect(line).toMatch(/workMultiplierAmount: base 100\.8\d* -> 100 \(\+0\.8\d* into sweetPotatoBuffs\)/);
        logSpy.mockRestore();
    });
});
