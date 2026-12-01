'use strict';
/**
 * The schema migration against real MongoDB: converting CS 465 trips, dry
 * runs, idempotency, the collection validators, and the indexes.
 */
const { migrate } = require('../../app_api/db/migrations');
const { INDEXES } = require('../../app_api/db/indexes');
const { connectTestDb, dropCollections, mongoose } = require('../support/db');
const legacyTrips = require('../fixtures/legacy-trips.json');

let db;

beforeAll(async () => {
    db = await connectTestDb();
});

afterAll(async () => {
    await mongoose.disconnect();
});

/** A database exactly as CS 465 left it: string fields and its two indexes. */
async function createLegacyDatabase() {
    await dropCollections(db);
    const trips = db.collection('trips');
    await trips.insertMany(legacyTrips.map((t) => ({ ...t, start: new Date(t.start) })));
    await trips.createIndex({ code: 1 }, { name: 'code_1' });
    await trips.createIndex({ name: 1 }, { name: 'name_1' });
    return trips;
}

const indexNames = async (name) => (await db.collection(name).indexes()).map((ix) => ix.name).sort();

describe('migrating a CS 465 database', () => {
    test('a dry run reports the work and writes nothing', async () => {
        const trips = await createLegacyDatabase();
        const before = await trips.find().sort({ _id: 1 }).toArray();

        const report = await migrate(db, { dryRun: true });
        expect(report.ok).toBe(true);
        expect(report.trips).toMatchObject({ scanned: 3, converted: 3, failed: [] });
        expect(report.indexes.dropped).toEqual(['trips.code_1', 'trips.name_1']);

        expect(await trips.find().sort({ _id: 1 }).toArray()).toEqual(before);
        expect(await indexNames('trips')).toEqual(['_id_', 'code_1', 'name_1']);
    });

    test('the migration converts every trip, then validators and indexes go on', async () => {
        const trips = await createLegacyDatabase();
        const report = await migrate(db);
        expect(report.ok).toBe(true);
        expect(report.trips.converted).toBe(3);

        const gale = await trips.findOne({ code: 'GALR210214' });
        expect(gale).toMatchObject({ priceCents: 79900, nights: 4, days: 5, capacity: 20, seatsBooked: 0, schemaVersion: 2 });
        expect(gale.perPerson).toBeUndefined();
        expect(gale.length).toBeUndefined();

        expect(await indexNames('trips')).toEqual(['_id_', ...INDEXES.trips.map((ix) => ix.name)].sort());
        expect(await indexNames('bookings')).toEqual(['_id_', ...INDEXES.bookings.map((ix) => ix.name)].sort());
        const info = await db.listCollections({ name: 'trips' }).next();
        expect(info.options.validator.$jsonSchema).toBeDefined();
    });

    test('running it again finds nothing to do', async () => {
        await createLegacyDatabase();
        await migrate(db);
        const again = await migrate(db);
        expect(again.trips).toEqual({ scanned: 0, converted: 0, failed: [] });
        expect(again.indexes).toEqual({ dropped: [], created: [] });
    });

    test('a trip that cannot be converted stops the migration before the validators', async () => {
        const trips = await createLegacyDatabase();
        await trips.insertOne({ ...legacyTrips[0], code: 'ODD000001', length: 'a long weekend', start: new Date() });
        const report = await migrate(db);
        expect(report.ok).toBe(false);
        expect(report.trips.failed).toEqual([expect.objectContaining({ code: 'ODD000001' })]);
        expect(report.stoppedBefore).toBe('validators and indexes');
        expect(report.trips.converted).toBe(3); // the others were still converted
        const info = await db.listCollections({ name: 'trips' }).next();
        expect(info.options.validator).toBeUndefined();
    });

    test('duplicate codes are reported instead of failing the unique index', async () => {
        const trips = await createLegacyDatabase();
        await trips.insertOne({ ...legacyTrips[0], code: 'galr210214', start: new Date() });
        const report = await migrate(db);
        expect(report.ok).toBe(false);
        expect(report.duplicateCodes).toEqual([{ code: 'GALR210214', count: 2 }]);
    });
});

describe('collection validators (enforced by MongoDB, bypassing Mongoose)', () => {
    let trips;
    const good = () => ({
        code: 'RAW0000001', name: 'Raw', start: new Date('2027-01-01'), resort: 'Shell', image: 'reef1.jpg',
        description: 'x', nights: 3, days: 4, priceCents: 50000, capacity: 10, seatsBooked: 0, schemaVersion: 2,
    });

    beforeAll(async () => {
        await dropCollections(db);
        await migrate(db);
        trips = db.collection('trips');
    });

    beforeEach(async () => {
        await trips.deleteMany({});
    });

    test('a well-formed trip is accepted, including whole numbers typed as doubles', async () => {
        await expect(trips.insertOne(good())).resolves.toBeDefined();
        await expect(trips.insertOne({ ...good(), code: 'RAW0000002', nights: 3.0 })).resolves.toBeDefined();
    });

    test.each([
        ['a price as a string', { priceCents: '500.00' }],
        ['a fractional price', { priceCents: 499.5 }],
        ['a negative price', { priceCents: -1 }],
        ['the old perPerson field', { perPerson: '500.00' }],
        ['a lower-case code', { code: 'raw0000001' }],
        ['a missing description', { description: undefined }],
        ['days that do not match nights', { nights: 3, days: 6 }],
        ['more seats booked than exist', { seatsBooked: 11 }],
        ['zero capacity', { capacity: 0 }],
    ])('%s is rejected', async (_label, change) => {
        const doc = { ...good(), ...change };
        for (const key of Object.keys(doc)) if (doc[key] === undefined) delete doc[key];
        await expect(trips.insertOne(doc)).rejects.toMatchObject({ code: 121 });
    });

    test('an update that would break a rule is rejected too', async () => {
        await trips.insertOne(good());
        await expect(trips.updateOne({ code: 'RAW0000001' }, { $inc: { seatsBooked: 11 } })).rejects.toMatchObject({ code: 121 });
    });

    test('a booking whose total does not equal seats x price is rejected', async () => {
        const booking = {
            reference: 'TRV-ABCDEFGH', tripId: new mongoose.Types.ObjectId(), tripCode: 'RAW0000001',
            userId: new mongoose.Types.ObjectId(), seats: 2, unitPriceCents: 50000, totalCents: 100000,
            status: 'confirmed', createdAt: new Date(),
        };
        await expect(db.collection('bookings').insertOne({ ...booking })).resolves.toBeDefined();
        await expect(db.collection('bookings').insertOne({ ...booking, reference: 'TRV-ABCDEFGJ', totalCents: 1 }))
            .rejects.toMatchObject({ code: 121 });
    });
});
