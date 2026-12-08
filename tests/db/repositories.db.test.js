'use strict';
/**
 * Database integration tests: the MongoDB repositories and the full API
 * against a real MongoDB server (see tests/support/db.js).
 */
const request = require('supertest');
const Trip = require('../../app_api/models/travlr');
const User = require('../../app_api/models/user');
const { createMongoRepositories } = require('../../app_api/repositories');
const { migrate } = require('../../app_api/db/migrations');
const { ConflictError, ValidationError } = require('../../app_api/utils/errors');
const { buildTestApp, validTrip } = require('../support/testApp');
const { connectTestDb, clearCollections, dropCollections, mongoose } = require('../support/db');

let db;
let repos;

beforeAll(async () => {
    db = await connectTestDb();
    await dropCollections(db);
    const report = await migrate(db); // validators and indexes, as in production
    expect(report.ok).toBe(true);
    repos = createMongoRepositories();
});

afterAll(async () => {
    await mongoose.disconnect();
});

beforeEach(async () => {
    await clearCollections(db);
});

const tripData = (overrides = {}) => ({
    code: 'DBTEST0001',
    name: 'Database Reef',
    nights: 2,
    days: 3,
    start: new Date('2027-03-01T00:00:00Z'),
    resort: 'Index Bay',
    priceCents: 49900,
    capacity: 10,
    image: 'reef2.jpg',
    description: '<p>stored</p>',
    ...overrides,
});

describe('trip repository (MongoDB)', () => {
    test('create and findByCode return plain API objects', async () => {
        const created = await repos.trips.create(tripData());
        expect(typeof created._id).toBe('string');
        expect(created).toMatchObject({ perPerson: '499.00', length: '2 nights / 3 days', seatsAvailable: 10 });
        expect(created.__v).toBeUndefined();
        expect(created.priceCents).toBeUndefined();

        const found = await repos.trips.findByCode('DBTEST0001');
        expect(found).toEqual(created);
        expect(found.start).toBeInstanceOf(Date);
    });

    test('the database stores typed values', async () => {
        await repos.trips.create(tripData());
        const raw = await db.collection('trips').findOne({ code: 'DBTEST0001' });
        expect(raw).toMatchObject({ priceCents: 49900, nights: 2, days: 3, capacity: 10, seatsBooked: 0, schemaVersion: 2 });
        expect(raw.createdAt).toBeInstanceOf(Date);
    });

    test('a duplicate code is refused by the unique index, even when two creates race', async () => {
        const results = await Promise.allSettled([repos.trips.create(tripData()), repos.trips.create(tripData())]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(results.find((r) => r.status === 'rejected').reason).toBeInstanceOf(ConflictError);
        expect(await Trip.countDocuments({ code: 'DBTEST0001' })).toBe(1);
    });

    test('list filters, sorts, and pages', async () => {
        for (let i = 0; i < 5; i++) {
            await repos.trips.create(tripData({ code: `DBTEST000${i}`, priceCents: 10000 * (5 - i), start: new Date(Date.UTC(2027, i, 1)) }));
        }
        const page = await repos.trips.list({ criteria: { maxPriceCents: 30000 }, sort: 'price', skip: 1, limit: 2 });
        expect(page.total).toBe(3);
        expect(page.items.map((t) => t.perPerson)).toEqual(['200.00', '300.00']);
    });

    test('updateByCode returns the updated trip, or a status saying why not', async () => {
        await repos.trips.create(tripData());
        const updated = await repos.trips.updateByCode('DBTEST0001', { name: 'Renamed Reef' });
        expect(updated).toMatchObject({ status: 'updated', trip: { name: 'Renamed Reef' } });
        expect(await repos.trips.updateByCode('NOPE000000', { name: 'x' })).toEqual({ status: 'not_found' });

        await db.collection('trips').updateOne({ code: 'DBTEST0001' }, { $set: { seatsBooked: 6 } });
        expect(await repos.trips.updateByCode('DBTEST0001', { capacity: 5 }))
            .toEqual({ status: 'capacity_below_booked', seatsBooked: 6 });
        expect((await repos.trips.updateByCode('DBTEST0001', { capacity: 6 })).trip.seatsAvailable).toBe(0);
    });

    test('invalid values on update become a ValidationError', async () => {
        await repos.trips.create(tripData());
        await expect(repos.trips.updateByCode('DBTEST0001', { start: 'not a date' })).rejects.toBeInstanceOf(ValidationError);
        // nights and days that disagree pass Mongoose's update validators but not MongoDB's own validator.
        await expect(repos.trips.updateByCode('DBTEST0001', { days: 9 })).rejects.toBeInstanceOf(ValidationError);
    });

    test('deleteByCode refuses a trip with booked seats', async () => {
        await repos.trips.create(tripData());
        await db.collection('trips').updateOne({ code: 'DBTEST0001' }, { $set: { seatsBooked: 1 } });
        expect(await repos.trips.deleteByCode('DBTEST0001')).toBe('has_bookings');
        await db.collection('trips').updateOne({ code: 'DBTEST0001' }, { $set: { seatsBooked: 0 } });
        expect(await repos.trips.deleteByCode('DBTEST0001')).toBe('deleted');
        expect(await repos.trips.deleteByCode('DBTEST0001')).toBe('not_found');
    });
});

describe('query operator injection (MongoDB)', () => {
    beforeEach(async () => {
        await repos.trips.create(tripData());
    });

    test('an operator object in a filter is never run as an operator', async () => {
        // Run as an operator, { $ne: 'x' } matches every trip; that is what an
        // injected value would do. Only code can ask for that, with trusted().
        expect(await Trip.find({ resort: mongoose.trusted({ $ne: 'x' }) }).lean()).toHaveLength(1);
        // Untrusted, the object is wrapped in $eq as a literal value, and since a
        // resort must be a string, Mongoose refuses the query outright.
        await expect(Trip.find({ resort: { $ne: 'x' } }).lean()).rejects.toThrow(/Cast to string failed/);
        await expect(Trip.find({ code: { $regex: '.*' } }).lean()).rejects.toThrow(/Cast to string failed/);
        // A single query cannot switch the protection off: the global setting wins.
        await expect(Trip.find({ resort: { $ne: 'x' } }).setOptions({ sanitizeFilter: false }).lean())
            .rejects.toThrow(/Cast to string failed/);
    });

    // Three 2026 advisories showed sanitizeFilter being skipped inside $nor
    // (CVE-2026-42334), on countDocuments (CVE-2026-125120), and when set per
    // connection (CVE-2026-125119). This Mongoose version has the fixes, the
    // setting is global, and these tests fail if a downgrade reopens them.
    test('the 2026 sanitizeFilter bypasses are closed ($nor, countDocuments)', async () => {
        await expect(Trip.find({ $nor: [{ resort: { $ne: 'x' } }] }).lean()).rejects.toThrow(/Cast to string failed/);
        await expect(Trip.countDocuments({ resort: { $ne: 'x' } })).rejects.toThrow(/Cast to string failed/);
    });

    // A fourth advisory (CVE-2026-142595, December 2026): sanitizeFilter blocked
    // only four named top-level operators, so MongoDB's undocumented internal
    // operators could carry unsanitized sub-filters. Fixed versions (9.12.2+)
    // refuse every top-level operator except $and, $or, and $nor. The CI audit
    // flagged it, and this test fails if a downgrade reopens it.
    test('internal and unlisted top-level operators are refused (CVE-2026-142595)', async () => {
        for (const op of ['$_internalSchemaXor', '$_internalSchemaCond', '$comment', '$alwaysTrue']) {
            const value = op === '$comment' ? 'x' : (op === '$alwaysTrue' ? 1 : [{ resort: { $ne: 'x' } }]);
            await expect(Trip.find({ [op]: value }).lean()).rejects.toThrow(/not allowed with sanitizeFilter/);
        }
    });

    test('operators the code means to use must be marked trusted', async () => {
        expect(await Trip.find({ priceCents: mongoose.trusted({ $gt: 0 }) }).lean()).toHaveLength(1);
        await expect(Trip.find({ $where: 'true' }).lean()).rejects.toThrow(/not allowed with sanitizeFilter/);
    });

    test('repository lookups treat objects as plain strings', async () => {
        expect(await repos.trips.findByCode({ $ne: null })).toBeNull();
        expect(await repos.users.findByEmail({ $ne: null })).toBeNull();
    });

    test('strictQuery drops filter fields that are not in the schema', async () => {
        expect(await Trip.find({ notAField: 'anything' }).lean()).toHaveLength(1);
    });
});

describe('user repository (MongoDB)', () => {
    const userData = (overrides = {}) => ({
        name: 'Db User', email: 'Db.User@Example.com', role: 'customer', hash: 'ab'.repeat(64), salt: 'cd'.repeat(16), iterations: 220000, ...overrides,
    });

    test('emails are stored in lower case and found case-insensitively', async () => {
        const user = await repos.users.create(userData());
        expect(user.email).toBe('db.user@example.com');
        expect((await repos.users.findByEmail('DB.USER@example.COM')).id).toBe(user.id);
    });

    test('accounts saved before emails were normalized can still be found', async () => {
        await User.collection.insertOne({ name: 'Legacy', email: 'Legacy@Example.com', hash: 'x', salt: 'y' });
        const legacy = await repos.users.findByEmail('legacy@example.com');
        expect(legacy).not.toBeNull();
        expect(legacy.role).toBe('customer'); // no role field means customer, never admin
    });

    test('a duplicate email becomes a ConflictError', async () => {
        await repos.users.create(userData());
        await expect(repos.users.create(userData({ email: 'db.user@example.com' }))).rejects.toBeInstanceOf(ConflictError);
    });

    test('findById handles invalid ids', async () => {
        expect(await repos.users.findById('not-an-object-id')).toBeNull();
    });

    test('updatePassword and setRole persist; invalid roles are rejected', async () => {
        const user = await repos.users.create(userData());
        await repos.users.updatePassword(user.id, { hash: 'ef'.repeat(64), salt: '01'.repeat(16), iterations: 300000 });
        await repos.users.setRole(user.id, 'admin');
        const updated = await repos.users.findById(user.id);
        expect(updated).toMatchObject({ role: 'admin', iterations: 300000, hash: 'ef'.repeat(64) });
        await expect(repos.users.setRole(user.id, 'superuser')).rejects.toBeInstanceOf(ValidationError);
    });
});

describe('full API against MongoDB', () => {
    test('admin create, customer denied, customer books, admin update and delete', async () => {
        const ctx = buildTestApp({ repositories: repos });
        const admin = await ctx.createUser({ role: 'admin' });
        const customer = await ctx.createUser({ role: 'customer' });
        const as = (u) => ({ Authorization: `Bearer ${u.token}` });

        const created = await request(ctx.app).post('/api/trips').set(as(admin)).send(validTrip());
        expect(created.status).toBe(201);
        expect(await Trip.countDocuments({ code: 'TEST270101' })).toBe(1);

        const denied = await request(ctx.app).delete('/api/trips/TEST270101').set(as(customer));
        expect(denied.status).toBe(403);

        const listed = await request(ctx.app).get('/api/trips?resort=Test%20Bay,%204%20stars');
        expect(listed.headers['x-total-count']).toBe('1');

        const booking = await request(ctx.app).post('/api/trips/TEST270101/bookings').set(as(customer)).send({ seats: 2 });
        expect(booking.status).toBe(201);
        expect(booking.body.total).toBe('2598.00');

        const blocked = await request(ctx.app).delete('/api/trips/TEST270101').set(as(admin));
        expect(blocked.status).toBe(409);
        await request(ctx.app).delete(`/api/bookings/${booking.body.reference}`).set(as(customer));

        const updated = await request(ctx.app).put('/api/trips/TEST270101').set(as(admin)).send(validTrip({ name: 'Updated Reef' }));
        expect(updated.status).toBe(200);
        expect((await Trip.findOne({ code: 'TEST270101' }).lean()).name).toBe('Updated Reef');

        const deleted = await request(ctx.app).delete('/api/trips/TEST270101').set(as(admin));
        expect(deleted.status).toBe(204);
        expect(await Trip.countDocuments({})).toBe(0);
    });

    test('login works for an account stored in MongoDB and upgrades a legacy hash', async () => {
        const ctx = buildTestApp({ repositories: repos });
        const { createPasswordService } = require('../../app_api/services/passwordService');
        const legacy = await createPasswordService({ iterations: 1000 }).hash('legacy-password-123');
        await User.collection.insertOne({ name: 'Old', email: 'old@travlr.test', hash: legacy.hash, salt: legacy.salt });

        const res = await request(ctx.app).post('/api/login').send({ email: 'old@travlr.test', password: 'legacy-password-123' });
        expect(res.status).toBe(200);
        const stored = await User.findOne({ email: 'old@travlr.test' }).lean();
        expect(stored.iterations).toBe(ctx.config.passwords.iterations);
        expect(stored.hash).not.toBe(legacy.hash);
    });
});
