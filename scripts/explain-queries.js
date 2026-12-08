#!/usr/bin/env node
'use strict';
/**
 * Measure the API's trip queries on 100,000 trips, before and after the
 * indexes in app_api/db/indexes.js exist, using MongoDB's explain().
 *
 *   MONGO_BENCH_URI=mongodb://127.0.0.1:27017/travlr_bench node scripts/explain-queries.js [--count 100000] [--out file.md]
 *
 * The database name must end in _bench: it is dropped and refilled. The
 * trips are generated from a fixed seed, so the documents and keys examined
 * are the same on every run and every machine; only the times vary.
 */
const fs = require('fs');
const mongoose = require('../app_api/db/mongooseSettings');
const { INDEXES } = require('../app_api/db/indexes');
const { applyValidators } = require('../app_api/db/migrations');
const { buildFilter, buildSort, buildKeysetFilter, positionOf } = require('../app_api/repositories/tripRepository');

const RESORTS = Array.from({ length: 25 }, (_, i) => `Resort ${String.fromCharCode(65 + i)}`);

function random(seed) {
    let a = seed;
    return () => {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function* generateTrips(count, seed = 465) {
    const next = random(seed);
    const pick = (n) => Math.floor(next() * n);
    const now = new Date('2026-12-01T00:00:00Z');
    for (let i = 0; i < count; i++) {
        const nights = 2 + pick(13);
        const capacity = 10 + pick(41);
        yield {
            code: `BEN${String(i).padStart(7, '0')}`,
            name: `Trip ${String(pick(100000)).padStart(5, '0')}`,
            start: new Date(Date.UTC(2025, 0, 1) + pick(3 * 365) * 86400000),
            resort: RESORTS[pick(RESORTS.length)],
            image: 'reef1.jpg',
            description: '<p>generated</p>',
            nights,
            days: nights + 1,
            priceCents: (300 + pick(4700)) * 100,
            capacity,
            seatsBooked: pick(capacity + 1),
            schemaVersion: 2,
            createdAt: now,
            updatedAt: now,
        };
    }
}

// The queries the API runs for GET /api/trips, as (criteria, sort, page).
const CASES = [
    { label: 'Upcoming trips by start date, page 1', criteria: { from: new Date('2026-12-01') }, sort: 'start' },
    { label: 'One resort by start date, page 1', criteria: { resort: 'Resort K' }, sort: 'start' },
    { label: 'Price $1,000-$1,500 by price, page 1', criteria: { minPriceCents: 100000, maxPriceCents: 150000 }, sort: 'price' },
    { label: 'Price $1,000-$1,500 by start date, page 1', criteria: { minPriceCents: 100000, maxPriceCents: 150000 }, sort: 'start' },
    { label: 'All trips by name, page 1', criteria: {}, sort: 'name' },
    { label: 'One trip by code', code: 'BEN0054321' },
    // Offset paging still walks every index key before the page it returns;
    // keyset paging (?after=<cursor>) seeks straight to the same page.
    { label: 'Upcoming trips by start date, page 1,500', criteria: { from: new Date('2026-12-01') }, sort: 'start', page: 1500 },
    { label: 'Upcoming trips by start date, page 1,500 by cursor', criteria: { from: new Date('2026-12-01') }, sort: 'start', page: 1500, cursor: true },
];
const PAGE_SIZE = 20;

function planSummary(explain) {
    const stages = [];
    let node = explain.queryPlanner.winningPlan.queryPlan || explain.queryPlanner.winningPlan;
    while (node) {
        stages.push(node.indexName ? `${node.stage}(${node.indexName})` : node.stage);
        node = node.inputStage || (node.inputStages && node.inputStages[0]);
    }
    return stages.reverse().join(' > ');
}

// The query the API runs for a test case. For a cursor case, the cursor
// points at the last trip of the previous page (found here, not measured),
// and the query fetches one extra trip to learn whether another page follows.
async function buildQuery(trips, testCase) {
    if (testCase.code) return trips.find({ code: testCase.code });
    const filter = buildFilter(testCase.criteria);
    const sort = buildSort(testCase.sort);
    const skip = ((testCase.page || 1) - 1) * PAGE_SIZE;
    if (!testCase.cursor) return trips.find(filter).sort(sort).skip(skip).limit(PAGE_SIZE);
    const [previous] = await trips.find(filter).sort(sort).skip(skip - 1).limit(1).toArray();
    // This script uses the native driver, which does not cast ids the way
    // Mongoose does, so the position keeps the _id as an ObjectId.
    const position = { ...positionOf(previous, testCase.sort), id: previous._id };
    const keyset = buildKeysetFilter(testCase.sort, position);
    return trips.find({ $and: [filter, keyset] }).sort(sort).limit(PAGE_SIZE + 1);
}

async function measure(trips, testCase) {
    const query = await buildQuery(trips, testCase);
    const explain = await query.explain('executionStats');
    const stats = explain.executionStats;
    // Median of five timed runs (the explain above also warms the cache).
    const times = [];
    for (let i = 0; i < 5; i++) {
        const started = process.hrtime.bigint();
        await query.clone().toArray();
        times.push(Number(process.hrtime.bigint() - started) / 1e6);
    }
    times.sort((a, b) => a - b);
    return {
        plan: planSummary(explain),
        keys: stats.totalKeysExamined,
        docs: stats.totalDocsExamined,
        returned: stats.nReturned,
        ms: times[2],
    };
}

function parseArgs(argv) {
    const args = { count: 100000, out: null };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--count') args.count = Number(argv[++i]);
        else if (argv[i] === '--out') args.out = argv[++i];
        else throw new Error(`Unknown argument: ${argv[i]}`);
    }
    return args;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const uri = process.env.MONGO_BENCH_URI || 'mongodb://127.0.0.1:27017/travlr_bench';
    const dbName = new URL(uri).pathname.replace(/^\//, '');
    if (!dbName.endsWith('_bench')) throw new Error(`Refusing to run: database "${dbName}" does not end in _bench`);

    await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
    const db = mongoose.connection.db;
    await db.dropDatabase();
    await applyValidators(db); // the data must satisfy the production validator
    const trips = db.collection('trips');

    let batch = [];
    for (const trip of generateTrips(args.count)) {
        batch.push(trip);
        if (batch.length === 10000) {
            await trips.insertMany(batch, { ordered: false });
            batch = [];
        }
    }
    if (batch.length) await trips.insertMany(batch, { ordered: false });

    const before = [];
    for (const testCase of CASES) before.push(await measure(trips, testCase));

    await trips.createIndexes(INDEXES.trips.map(({ name, key, unique }) => ({ name, key, ...(unique ? { unique } : {}) })));
    const after = [];
    for (const testCase of CASES) after.push(await measure(trips, testCase));

    const server = await db.admin().serverInfo();
    const lines = [
        `# Trip query plans on ${args.count.toLocaleString('en-US')} trips`,
        '',
        `MongoDB ${server.version}. Generated by scripts/explain-queries.js (seeded data, ${PAGE_SIZE} trips per page).`,
        'Keys and documents examined are exact and repeatable; times are the median of five runs on one machine.',
        '',
        '| Query | Indexes | Plan | Keys examined | Docs examined | Returned | Time (ms) |',
        '|---|---|---|---:|---:|---:|---:|',
    ];
    CASES.forEach((testCase, i) => {
        for (const [label, r] of [['before', before[i]], ['after', after[i]]]) {
            lines.push(`| ${testCase.label} | ${label} | ${r.plan} | ${r.keys.toLocaleString('en-US')} | ${r.docs.toLocaleString('en-US')} | ${r.returned} | ${r.ms.toFixed(1)} |`);
        }
    });
    const report = lines.join('\n');
    console.log(report);
    if (args.out) fs.writeFileSync(args.out, `${report}\n`);

    await db.dropDatabase();
    await mongoose.disconnect();
}

main().catch(async (err) => {
    console.error(err.message);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
});
