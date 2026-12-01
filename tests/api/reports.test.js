'use strict';
/**
 * GET /api/reports/summary: administrators only; revenue by trip, occupancy,
 * and bookings by month.
 */
const request = require('supertest');
const { buildTestApp } = require('../support/testApp');

describe('reports', () => {
    let ctx;
    let admin;
    let customer;
    const as = (user) => ({ Authorization: `Bearer ${user.token}` });

    beforeEach(async () => {
        // Bookings are dated by the test clock; move it to spread them over months.
        let now = new Date('2026-10-15T12:00:00Z');
        ctx = buildTestApp({ clock: () => now });
        admin = await ctx.createUser({ role: 'admin' });
        customer = await ctx.createUser();
        const book = (code, seats) => request(ctx.app).post(`/api/trips/${code}/bookings`).set(as(customer)).send({ seats });

        await book('GALR210214', 2);   // Oct: 2 x 799.00
        await book('CLAR210621', 3);   // Oct: 3 x 1999.00
        now = new Date('2026-11-03T09:00:00Z');
        await book('GALR210214', 1);   // Nov: 1 x 799.00
        const { body: cancelled } = await book('DAWR210315', 4);
        await request(ctx.app).delete(`/api/bookings/${cancelled.reference}`).set(as(customer)); // not counted
        now = new Date('2026-12-01T12:00:00Z');
    });

    test('customers and anonymous callers are refused', async () => {
        expect((await request(ctx.app).get('/api/reports/summary')).status).toBe(401);
        expect((await request(ctx.app).get('/api/reports/summary').set(as(customer))).status).toBe(403);
    });

    test('totals and revenue by trip count confirmed bookings only, in exact money', async () => {
        const res = await request(ctx.app).get('/api/reports/summary').set(as(admin));
        expect(res.status).toBe(200);
        expect(res.body.totals).toEqual({ bookings: 3, seats: 6, revenue: '8394.00' });
        expect(res.body.revenueByTrip).toEqual([
            { tripCode: 'CLAR210621', name: "Claire's Reef", bookings: 1, seats: 3, revenue: '5997.00' },
            { tripCode: 'GALR210214', name: 'Gale Reef', bookings: 2, seats: 3, revenue: '2397.00' },
        ]);
    });

    test('bookings by month', async () => {
        const res = await request(ctx.app).get('/api/reports/summary').set(as(admin));
        expect(res.body.bookingsByMonth).toEqual([
            { month: '2026-10', bookings: 2, seats: 5, revenue: '7595.00' },
            { month: '2026-11', bookings: 1, seats: 1, revenue: '799.00' },
        ]);
    });

    test('occupancy of upcoming trips, fullest first', async () => {
        const res = await request(ctx.app).get('/api/reports/summary').set(as(admin));
        expect(res.body.occupancy.map((t) => [t.code, t.seatsBooked, t.capacity, t.occupancyPercent])).toEqual([
            ['CLAR210621', 3, 12, 25],
            ['GALR210214', 3, 24, 12.5],
            ['DAWR210315', 0, 16, 0],
        ]);
    });

    test('a date range limits the booking-based reports', async () => {
        const res = await request(ctx.app).get('/api/reports/summary?from=2026-11-01&to=2026-11-30').set(as(admin));
        expect(res.body.totals).toEqual({ bookings: 1, seats: 1, revenue: '799.00' });
        expect(res.body.range).toEqual({ from: '2026-11-01T00:00:00.000Z', to: '2026-11-30T00:00:00.000Z' });
    });

    test('invalid ranges are 400', async () => {
        expect((await request(ctx.app).get('/api/reports/summary?from=2026-12-01&to=2026-01-01').set(as(admin))).status).toBe(400);
        expect((await request(ctx.app).get('/api/reports/summary?from[$gt]=x').set(as(admin))).status).toBe(400);
    });
});
