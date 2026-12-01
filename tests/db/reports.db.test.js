'use strict';
/**
 * Report aggregation pipelines against real MongoDB. A seeded random set of
 * bookings is loaded into both MongoDB and the in-memory repositories, and
 * every report must come out identical, so the JavaScript version used by the
 * API tests and the pipelines used in production agree.
 */
const { createMongoRepositories } = require('../../app_api/repositories');
const { migrate } = require('../../app_api/db/migrations');
const { createMemoryRepositories } = require('../support/memoryRepositories');
const { connectTestDb, dropCollections, mongoose } = require('../support/db');
const seedTrips = require('../../data/trips.json');

const NOW = new Date('2026-12-01T00:00:00Z');

function random(seed) {
    let a = seed;
    return () => {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

let db;
let mongo;
let memory;

beforeAll(async () => {
    db = await connectTestDb();
    await dropCollections(db);
    expect((await migrate(db)).ok).toBe(true);

    memory = createMemoryRepositories({ trips: seedTrips });
    const users = Array.from({ length: 8 }, () => new mongoose.Types.ObjectId().toHexString());
    const next = random(260);

    // 60 booking attempts over 2026 (some fail when a trip fills up), then cancel a few.
    for (let i = 0; i < 60; i++) {
        const trip = seedTrips[Math.floor(next() * seedTrips.length)];
        const when = new Date(Date.UTC(2026, Math.floor(next() * 11), 1 + Math.floor(next() * 28), 12));
        await memory.bookings.create({ tripCode: trip.code, userId: users[i % users.length], seats: 1 + Math.floor(next() * 3), now: when });
    }
    for (const booking of memory.bookings.docs.filter((_, i) => i % 7 === 0)) {
        await memory.bookings.cancel({ reference: booking.reference, userId: booking.userId, now: NOW });
    }

    // Copy the resulting state into MongoDB unchanged.
    await db.collection('trips').insertMany(memory.trips.docs.map((d) => ({
        ...d, _id: new mongoose.Types.ObjectId(d._id), schemaVersion: 2,
    })));
    await db.collection('bookings').insertMany(memory.bookings.docs.map((b) => {
        const { _id, ...rest } = b;
        return { ...rest, tripId: new mongoose.Types.ObjectId(b.tripId), userId: new mongoose.Types.ObjectId(b.userId) };
    }));
    mongo = createMongoRepositories().reports;
}, 60000);

afterAll(async () => {
    await mongoose.disconnect();
});

describe('report pipelines match the reference implementation', () => {
    test('the data set is non-trivial', () => {
        const confirmed = memory.bookings.docs.filter((b) => b.status === 'confirmed');
        expect(confirmed.length).toBeGreaterThan(20);
        expect(memory.bookings.docs.some((b) => b.status === 'cancelled')).toBe(true);
    });

    test.each([
        ['all time', {}],
        ['second half of 2026', { from: new Date('2026-07-01'), to: new Date('2026-12-31') }],
        ['a single month', { from: new Date('2026-03-01'), to: new Date('2026-03-31T23:59:59Z') }],
    ])('revenue by trip and bookings by month: %s', async (_label, range) => {
        expect(await mongo.revenueByTrip(range)).toEqual(await memory.reports.revenueByTrip(range));
        expect(await mongo.bookingsByMonth(range)).toEqual(await memory.reports.bookingsByMonth(range));
    });

    test('occupancy', async () => {
        expect(await mongo.occupancy(NOW)).toEqual(await memory.reports.occupancy(NOW));
    });

    test('revenue equals the sum of confirmed booking totals, to the cent', async () => {
        const expected = memory.bookings.docs.filter((b) => b.status === 'confirmed').reduce((sum, b) => sum + b.totalCents, 0);
        const byMonth = await mongo.bookingsByMonth({});
        expect(byMonth.reduce((sum, m) => sum + m.revenueCents, 0)).toBe(expected);
    });
});
