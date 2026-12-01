'use strict';
/**
 * Bookings inside MongoDB transactions, under real concurrency.
 */
const request = require('supertest');
const Trip = require('../../app_api/models/travlr');
const Booking = require('../../app_api/models/booking');
const { createMongoRepositories } = require('../../app_api/repositories');
const { createBookingRepository } = require('../../app_api/repositories/bookingRepository');
const { migrate } = require('../../app_api/db/migrations');
const { buildTestApp, validTrip } = require('../support/testApp');
const { connectTestDb, clearCollections, dropCollections, mongoose } = require('../support/db');

let db;
let repos;
let ctx;
let admin;

beforeAll(async () => {
    db = await connectTestDb();
    await dropCollections(db);
    expect((await migrate(db)).ok).toBe(true);
    repos = createMongoRepositories();
});

afterAll(async () => {
    await mongoose.disconnect();
});

beforeEach(async () => {
    await clearCollections(db);
    ctx = buildTestApp({ repositories: repos });
    admin = await ctx.createUser({ role: 'admin' });
});

const as = (user) => ({ Authorization: `Bearer ${user.token}` });
const createTrip = (overrides) => request(ctx.app).post('/api/trips').set(as(admin)).send(validTrip(overrides));
const seatsBooked = async (code) => (await Trip.findOne({ code }).lean()).seatsBooked;

describe('concurrent bookings', () => {
    test('50 customers booking a 10-seat trip at once: exactly 10 succeed, none oversold', async () => {
        await createTrip({ code: 'RACE000001', capacity: 10 });
        const customers = await Promise.all(Array.from({ length: 50 }, (_, i) => ctx.createUser({ name: `Customer ${i}` })));

        const responses = await Promise.all(customers.map((c) => request(ctx.app)
            .post('/api/trips/RACE000001/bookings').set(as(c)).send({ seats: 1 })));

        const statuses = responses.map((r) => r.status);
        expect(statuses.filter((s) => s === 201)).toHaveLength(10);
        expect(statuses.filter((s) => s === 409)).toHaveLength(40);
        expect(statuses.filter((s) => s !== 201 && s !== 409)).toEqual([]);

        expect(await seatsBooked('RACE000001')).toBe(10);
        expect(await Booking.countDocuments({ tripCode: 'RACE000001', status: 'confirmed' })).toBe(10);
    });

    test('mixed seat counts never exceed capacity, and the seat count matches the bookings', async () => {
        await createTrip({ code: 'RACE000002', capacity: 25 });
        const customers = await Promise.all(Array.from({ length: 30 }, () => ctx.createUser()));
        await Promise.all(customers.map((c, i) => request(ctx.app)
            .post('/api/trips/RACE000002/bookings').set(as(c)).send({ seats: (i % 4) + 1 })));

        const [{ seats } = { seats: 0 }] = await Booking.aggregate([
            { $match: { tripCode: 'RACE000002', status: 'confirmed' } },
            { $group: { _id: null, seats: { $sum: '$seats' } } },
        ]);
        expect(seats).toBeLessThanOrEqual(25);
        expect(await seatsBooked('RACE000002')).toBe(seats);
    });

    test('cancelling the same booking 10 times at once returns the seats exactly once', async () => {
        await createTrip({ code: 'RACE000003', capacity: 10 });
        const customer = await ctx.createUser();
        const { body: booking } = await request(ctx.app).post('/api/trips/RACE000003/bookings').set(as(customer)).send({ seats: 4 });

        const responses = await Promise.all(Array.from({ length: 10 }, () => request(ctx.app)
            .delete(`/api/bookings/${booking.reference}`).set(as(customer))));
        expect(responses.filter((r) => r.status === 200)).toHaveLength(1);
        expect(responses.filter((r) => r.status === 409)).toHaveLength(9);
        expect(await seatsBooked('RACE000003')).toBe(0);
    });
});

describe('transaction rollback', () => {
    test('if the booking cannot be saved, the seats it took are given back', async () => {
        await createTrip({ code: 'ROLL000001', capacity: 10 });
        const customer = await ctx.createUser();
        // A reference that fails validation makes the insert fail after the
        // seat count has already been incremented inside the transaction.
        const broken = createBookingRepository({ TripModel: Trip, BookingModel: Booking, newReference: () => 'NOT-A-REF' });

        await expect(broken.create({ tripCode: 'ROLL000001', userId: customer.id, seats: 3 })).rejects.toThrow();
        expect(await seatsBooked('ROLL000001')).toBe(0);
        expect(await Booking.countDocuments({})).toBe(0);
    });

    test('a booking records the price at the time it was made', async () => {
        await createTrip({ code: 'PRICE00001', perPerson: '100.00' });
        const customer = await ctx.createUser();
        const { body: booking } = await request(ctx.app).post('/api/trips/PRICE00001/bookings').set(as(customer)).send({ seats: 2 });
        await request(ctx.app).put('/api/trips/PRICE00001').set(as(admin)).send(validTrip({ code: 'PRICE00001', perPerson: '150.00' }));

        const stored = await Booking.findOne({ reference: booking.reference }).lean();
        expect(stored).toMatchObject({ unitPriceCents: 10000, totalCents: 20000 });
    });
});
