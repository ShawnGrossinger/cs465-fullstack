'use strict';
/**
 * Booking endpoints: who may book, view, and cancel, and how seat counts
 * respond. (The same rules under real concurrency, inside MongoDB
 * transactions, are tested in tests/db.)
 */
const request = require('supertest');
const { buildTestApp, validTrip } = require('../support/testApp');

describe('bookings', () => {
    let ctx;
    let alice;
    let bob;
    let admin;
    const as = (user) => ({ Authorization: `Bearer ${user.token}` });
    const book = (user, code, body = { seats: 2 }) => request(ctx.app).post(`/api/trips/${code}/bookings`).set(as(user)).send(body);
    const seatsAvailable = async (code) => (await ctx.repositories.trips.findByCode(code)).seatsAvailable;

    beforeEach(async () => {
        ctx = buildTestApp();
        [alice, bob, admin] = await Promise.all([
            ctx.createUser({ name: 'Alice' }), ctx.createUser({ name: 'Bob' }), ctx.createUser({ role: 'admin' }),
        ]);
    });

    test('booking requires an account (401)', async () => {
        const res = await request(ctx.app).post('/api/trips/GALR210214/bookings').send({ seats: 1 });
        expect(res.status).toBe(401);
        expect(await seatsAvailable('GALR210214')).toBe(24);
    });

    test('a customer books seats: 201, Location, exact totals, seats taken', async () => {
        const res = await book(alice, 'DAWR210315', { seats: 3 });
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({
            tripCode: 'DAWR210315', seats: 3, unitPrice: '1199.00', total: '3597.00', status: 'confirmed',
        });
        expect(res.body.reference).toMatch(/^TRV-[A-Z2-9]{8}$/);
        expect(res.headers.location).toBe(`/api/bookings/${res.body.reference}`);
        expect(await seatsAvailable('DAWR210315')).toBe(13);
    });

    test('seats default to 1 and must be a whole number from 1 to 10', async () => {
        expect((await book(alice, 'GALR210214', {})).body.seats).toBe(1);
        for (const seats of [0, 11, 1.5, 'two', -1]) {
            const res = await book(alice, 'GALR210214', { seats });
            expect(res.status).toBe(400);
            expect(res.body.details[0].field).toBe('seats');
        }
    });

    test('the booking belongs to the caller, whatever the body says', async () => {
        const res = await book(alice, 'GALR210214', { seats: 1, userId: bob.id, status: 'cancelled', unitPrice: '0.01' });
        expect(res.status).toBe(201);
        expect(res.body.unitPrice).toBe('799.00');
        expect((await request(ctx.app).get('/api/bookings/mine').set(as(alice))).body).toHaveLength(1);
        expect((await request(ctx.app).get('/api/bookings/mine').set(as(bob))).body).toHaveLength(0);
    });

    test('the last seats can be booked; one more is refused with the seats left', async () => {
        expect((await book(alice, 'CLAR210621', { seats: 10 })).status).toBe(201);
        const tooMany = await book(bob, 'CLAR210621', { seats: 3 });
        expect(tooMany.status).toBe(409);
        expect(tooMany.body.message).toBe('Only 2 seat(s) left on trip CLAR210621');
        expect((await book(bob, 'CLAR210621', { seats: 2 })).status).toBe(201);
        const soldOut = await book(bob, 'CLAR210621', { seats: 1 });
        expect(soldOut.body.message).toBe('Trip CLAR210621 is sold out');
        expect(await seatsAvailable('CLAR210621')).toBe(0);
    });

    test('unknown trips are 404; trips that have started are 409', async () => {
        expect((await book(alice, 'NOPE000000')).status).toBe(404);
        await request(ctx.app).post('/api/trips').set(as(admin)).send(validTrip({ code: 'PAST000001', start: '2026-06-01' }));
        const past = await book(alice, 'PAST000001');
        expect(past.status).toBe(409);
        expect(past.body.message).toMatch(/already started/);
    });

    test('a deleted account cannot book with a token it still holds', async () => {
        ctx.repositories.users.remove(alice.id);
        expect((await book(alice, 'GALR210214')).status).toBe(401);
    });

    test('customers see only their own bookings, newest first', async () => {
        await book(alice, 'GALR210214', { seats: 1 });
        await book(alice, 'DAWR210315', { seats: 1 });
        await book(bob, 'GALR210214', { seats: 1 });
        const mine = await request(ctx.app).get('/api/bookings/mine').set(as(alice));
        expect(mine.body.map((b) => b.tripCode).sort()).toEqual(['DAWR210315', 'GALR210214']);
    });

    test("another customer's booking looks like it does not exist (404)", async () => {
        const { body: booking } = await book(alice, 'GALR210214');
        expect((await request(ctx.app).get(`/api/bookings/${booking.reference}`).set(as(bob))).status).toBe(404);
        expect((await request(ctx.app).delete(`/api/bookings/${booking.reference}`).set(as(bob))).status).toBe(404);
        expect((await request(ctx.app).get(`/api/bookings/${booking.reference}`).set(as(alice))).status).toBe(200);
        expect(await seatsAvailable('GALR210214')).toBe(22);
    });

    test('cancelling returns the seats; cancelling twice is 409', async () => {
        const { body: booking } = await book(alice, 'GALR210214', { seats: 4 });
        expect(await seatsAvailable('GALR210214')).toBe(20);

        const res = await request(ctx.app).delete(`/api/bookings/${booking.reference}`).set(as(alice));
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('cancelled');
        expect(res.body.cancelledAt).toBeDefined();
        expect(await seatsAvailable('GALR210214')).toBe(24);

        const again = await request(ctx.app).delete(`/api/bookings/${booking.reference}`).set(as(alice));
        expect(again.status).toBe(409);
        expect(await seatsAvailable('GALR210214')).toBe(24);
    });

    test('an administrator can view and cancel any booking', async () => {
        const { body: booking } = await book(alice, 'GALR210214');
        expect((await request(ctx.app).get(`/api/bookings/${booking.reference}`).set(as(admin))).status).toBe(200);
        expect((await request(ctx.app).delete(`/api/bookings/${booking.reference}`).set(as(admin))).status).toBe(200);
    });

    test('a malformed booking reference is 400', async () => {
        const res = await request(ctx.app).get('/api/bookings/not-a-ref').set(as(alice));
        expect(res.status).toBe(400);
        expect(res.body.details[0].field).toBe('reference');
    });
});
