'use strict';
/**
 * Queries against real MongoDB: every listing the API offers is served by an
 * index (checked with explain), and the MongoDB repository returns exactly
 * what the in-memory test repository returns for the same data, so the
 * faster API tests remain trustworthy.
 */
const Trip = require('../../app_api/models/travlr');
const { createMongoRepositories } = require('../../app_api/repositories');
const { buildFilter, buildSort, buildKeysetFilter, positionOf } = require('../../app_api/repositories/tripRepository');
const { migrate } = require('../../app_api/db/migrations');
const { createMemoryTripRepository } = require('../support/memoryRepositories');
const { connectTestDb, dropCollections, mongoose } = require('../support/db');
const { formatCents } = require('../../app_api/utils/money');

const RESORTS = ['Emerald Bay', 'Blue Lagoon', 'Coral Sands', 'Pearl Harbor', 'Shark Point'];
const COUNT = 2000;

// A small deterministic random generator (mulberry32), so every run sees the same data.
function random(seed) {
    let a = seed;
    return () => {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function generateTrips(count, seed = 499) {
    const next = random(seed);
    const pick = (n) => Math.floor(next() * n);
    return Array.from({ length: count }, (_, i) => {
        const nights = 2 + pick(10);
        return {
            code: `GEN${String(i).padStart(6, '0')}`,
            name: `Trip ${pick(500)}`,
            nights,
            days: nights + 1,
            // Start dates fall on whole days, so many trips share a date:
            // that is exactly where a missing tie-breaker would show.
            start: new Date(Date.UTC(2027, 0, 1 + pick(365))).toISOString(),
            resort: RESORTS[pick(RESORTS.length)],
            perPerson: formatCents((300 + pick(40) * 50) * 100), // many shared prices too
            capacity: 10 + pick(20),
            image: 'reef1.jpg',
            description: '<p>generated</p>',
        };
    });
}

let db;
let mongoRepo;
let memoryRepo;

beforeAll(async () => {
    db = await connectTestDb();
    await dropCollections(db);
    expect((await migrate(db)).ok).toBe(true);

    const trips = generateTrips(COUNT);
    memoryRepo = createMemoryTripRepository(trips);
    // Same documents, same _ids, in both repositories.
    await db.collection('trips').insertMany(memoryRepo.docs.map((d) => ({
        ...d, _id: new mongoose.Types.ObjectId(d._id), schemaVersion: 2,
    })));
    mongoRepo = createMongoRepositories().trips;
}, 60000);

afterAll(async () => {
    await mongoose.disconnect();
});

const QUERIES = [
    ['upcoming by start date', { criteria: { from: new Date('2027-06-01') }, sort: 'start' }, 'start_id'],
    ['one resort by start date', { criteria: { resort: 'Coral Sands' }, sort: 'start' }, 'resort_start_id'],
    ['price range by price', { criteria: { minPriceCents: 100000, maxPriceCents: 150000 }, sort: 'price' }, 'price_id'],
    ['everything by name, descending', { criteria: {}, sort: '-name' }, 'name_id'],
    ['everything by start date, descending', { criteria: {}, sort: '-start' }, 'start_id'],
];

describe('MongoDB and in-memory repositories agree', () => {
    test.each(QUERIES)('%s: every page matches', async (_label, query) => {
        for (const skip of [0, 20, 200]) {
            const [fromMongo, fromMemory] = await Promise.all([
                mongoRepo.list({ ...query, skip, limit: 20 }),
                memoryRepo.list({ ...query, skip, limit: 20 }),
            ]);
            expect(fromMongo.total).toBe(fromMemory.total);
            expect(fromMongo.items.map((t) => t._id)).toEqual(fromMemory.items.map((t) => t._id));
        }
    });

    test('paging through a whole result set returns every trip exactly once', async () => {
        const seen = [];
        for (let skip = 0; skip < COUNT; skip += 100) {
            const { items } = await mongoRepo.list({ sort: 'price', skip, limit: 100 });
            seen.push(...items.map((t) => t._id));
        }
        expect(new Set(seen).size).toBe(COUNT);
    });

    // Keyset paging: follow each page's next position to the end, in both
    // repositories, and compare with one big offset listing.
    test.each(QUERIES)('%s: cursor pages match, and visit every trip once', async (_label, query) => {
        const walk = async (repo) => {
            const ids = [];
            let page = await repo.list({ ...query, limit: 50 });
            ids.push(...page.items.map((t) => t._id));
            while (page.next) {
                page = await repo.list({ ...query, limit: 50, after: page.next });
                ids.push(...page.items.map((t) => t._id));
            }
            return ids;
        };
        const [fromMongo, fromMemory] = await Promise.all([walk(mongoRepo), walk(memoryRepo)]);
        const everything = await mongoRepo.list({ ...query, skip: 0, limit: COUNT });
        expect(fromMongo).toEqual(fromMemory);
        expect(fromMongo).toEqual(everything.items.map((t) => t._id));
        expect(new Set(fromMongo).size).toBe(everything.total);
    }, 60000);
});

/** The stages of a winning plan, outermost first, e.g. ['LIMIT', 'FETCH', 'IXSCAN start_id']. */
function planStages(explain) {
    const stages = [];
    let node = explain.queryPlanner.winningPlan.queryPlan || explain.queryPlanner.winningPlan;
    while (node) {
        stages.push(node.indexName ? `${node.stage} ${node.indexName}` : node.stage);
        node = node.inputStage || (node.inputStages && node.inputStages[0]);
    }
    return stages;
}

describe('every API listing is served by an index (explain)', () => {
    test.each(QUERIES)('%s uses %s, with no in-memory sort and no wasted documents', async (_label, query, indexName) => {
        const explain = await Trip.find(buildFilter(query.criteria))
            .sort(buildSort(query.sort)).limit(20).explain('executionStats');
        const stages = planStages(explain);

        expect(stages).toContain(`IXSCAN ${indexName}`);
        expect(stages).not.toContain('SORT');
        expect(stages).not.toContain('COLLSCAN');
        // Every document fetched is returned: the index found exactly the right ones.
        expect(explain.executionStats.totalDocsExamined).toBe(explain.executionStats.nReturned);
        expect(explain.executionStats.nReturned).toBe(20);
    });

    // Offset paging walks every key before the page; keyset paging seeks to it.
    test('a deep page by cursor reads about as many keys as it returns; by offset, every key before it', async () => {
        const query = { criteria: {}, sort: 'start' };
        const skip = 1500;
        const [previous] = (await Trip.find({}).sort(buildSort('start')).skip(skip - 1).limit(1).lean());
        const after = positionOf(previous, 'start');

        const byOffset = await Trip.find(buildFilter(query.criteria)).sort(buildSort('start'))
            .skip(skip).limit(20).explain('executionStats');
        const byCursor = await Trip.find({ $and: [buildFilter(query.criteria), buildKeysetFilter('start', after)] })
            .sort(buildSort('start')).limit(21).explain('executionStats');

        expect(byOffset.executionStats.totalKeysExamined).toBeGreaterThanOrEqual(skip + 20);
        expect(planStages(byCursor)).toContain('IXSCAN start_id');
        expect(planStages(byCursor)).not.toContain('SORT');
        expect(byCursor.executionStats.nReturned).toBe(21);
        // 21 keys, plus any trips that share the boundary date but come before it.
        expect(byCursor.executionStats.totalKeysExamined).toBeLessThan(21 + 20);
        expect(byCursor.executionStats.totalDocsExamined).toBeLessThan(21 + 20);

        // And the page it returns is the same page the offset returns.
        const page = await mongoRepo.list({ ...query, limit: 20, after });
        const offsetPage = await mongoRepo.list({ ...query, limit: 20, skip });
        expect(page.items.map((t) => t._id)).toEqual(offsetPage.items.map((t) => t._id));
    });

    test('lookup by trip code reads one index key and one document', async () => {
        const explain = await Trip.findOne({ code: 'GEN000123' }).explain('executionStats');
        expect(planStages(explain)).toContain('IXSCAN code_unique');
        expect(explain.executionStats.totalKeysExamined).toBe(1);
        expect(explain.executionStats.totalDocsExamined).toBe(1);
    });
});
