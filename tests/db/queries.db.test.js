'use strict';
/**
 * Queries against real MongoDB: every listing the API offers is served by an
 * index (checked with explain), and the MongoDB repository returns exactly
 * what the in-memory test repository returns for the same data, so the
 * faster API tests remain trustworthy.
 */
const Trip = require('../../app_api/models/travlr');
const { createMongoRepositories } = require('../../app_api/repositories');
const { buildFilter, buildSort } = require('../../app_api/repositories/tripRepository');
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

    test('lookup by trip code reads one index key and one document', async () => {
        const explain = await Trip.findOne({ code: 'GEN000123' }).explain('executionStats');
        expect(planStages(explain)).toContain('IXSCAN code_unique');
        expect(explain.executionStats.totalKeysExamined).toBe(1);
        expect(explain.executionStats.totalDocsExamined).toBe(1);
    });
});
