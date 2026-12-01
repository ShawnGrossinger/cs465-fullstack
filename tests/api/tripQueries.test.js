'use strict';
/**
 * GET /api/trips filtering, sorting, and pagination, and the typed trip
 * fields (price, nights and days, capacity).
 */
const request = require('supertest');
const { buildTestApp, validTrip } = require('../support/testApp');

// Twelve trips across three resorts, with known prices and start dates.
const RESORTS = ['Emerald Bay', 'Blue Lagoon', 'Coral Sands'];
const catalog = Array.from({ length: 12 }, (_, i) => ({
    code: `QRY${String(i).padStart(3, '0')}`,
    name: `Trip ${String.fromCharCode(76 - i)}`, // names run L, K, J, ... so name order is reversed
    nights: 3,
    days: 4,
    start: new Date(Date.UTC(2027, i, 10)).toISOString(),
    resort: RESORTS[i % 3],
    perPerson: `${500 + (i % 4) * 250}.00`, // 500, 750, 1000, 1250, 500, ...
    capacity: 10,
    image: 'reef1.jpg',
    description: '<p>x</p>',
}));

describe('GET /api/trips: filtering, sorting, pagination', () => {
    let ctx;
    beforeEach(() => {
        ctx = buildTestApp({ trips: catalog });
    });

    const codes = (res) => res.body.map((t) => t.code);

    test('defaults: first 20 trips by start date, total in X-Total-Count', async () => {
        const res = await request(ctx.app).get('/api/trips');
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
        expect(codes(res)).toEqual(catalog.map((t) => t.code));
        expect(res.headers['x-total-count']).toBe('12');
        expect(res.headers.link).toBeUndefined(); // everything fits on one page
    });

    test('pages with Link headers that keep the filters', async () => {
        const res = await request(ctx.app).get('/api/trips?resort=Emerald%20Bay&limit=2&page=1');
        expect(codes(res)).toEqual(['QRY000', 'QRY003']);
        expect(res.headers['x-total-count']).toBe('4');
        expect(res.headers.link).toContain('</api/trips?resort=Emerald+Bay&page=2&limit=2>; rel="next"');
        expect(res.headers.link).toContain('page=2&limit=2>; rel="last"');

        const last = await request(ctx.app).get('/api/trips?resort=Emerald%20Bay&limit=2&page=2');
        expect(codes(last)).toEqual(['QRY006', 'QRY009']);
        expect(last.headers.link).toContain('rel="prev"');
        expect(last.headers.link).not.toContain('rel="next"');
    });

    test('a page past the end is empty but still reports the total', async () => {
        const res = await request(ctx.app).get('/api/trips?page=50');
        expect(res.status).toBe(200);
        expect(res.body).toEqual([]);
        expect(res.headers['x-total-count']).toBe('12');
    });

    test('price range filtering compares exact cents', async () => {
        const res = await request(ctx.app).get('/api/trips?minPrice=750&maxPrice=1000.00');
        expect(res.body.every((t) => ['750.00', '1000.00'].includes(t.perPerson))).toBe(true);
        expect(res.headers['x-total-count']).toBe('6');
    });

    test('date range filtering', async () => {
        const res = await request(ctx.app).get('/api/trips?from=2027-03-01&to=2027-05-31');
        expect(codes(res)).toEqual(['QRY002', 'QRY003', 'QRY004']);
    });

    test.each([
        ['price', (trips) => trips.map((t) => Number(t.perPerson)), (a, b) => a <= b],
        ['-price', (trips) => trips.map((t) => Number(t.perPerson)), (a, b) => a >= b],
        ['name', (trips) => trips.map((t) => t.name), (a, b) => a <= b],
        ['-start', (trips) => trips.map((t) => t.start), (a, b) => a >= b],
    ])('sort=%s orders the results', async (sort, values, inOrder) => {
        const res = await request(ctx.app).get(`/api/trips?sort=${sort}`);
        const list = values(res.body);
        for (let i = 1; i < list.length; i++) expect(inOrder(list[i - 1], list[i])).toBe(true);
    });

    test('equal prices are tie-broken consistently, so pages never overlap', async () => {
        const seen = [];
        for (let page = 1; page <= 4; page++) {
            const res = await request(ctx.app).get(`/api/trips?sort=price&limit=3&page=${page}`);
            seen.push(...codes(res));
        }
        expect(new Set(seen).size).toBe(12);
    });

    test.each([
        ['resort[$ne]=x', 'resort'],                 // an operator object from the query string
        ['resort[$regex]=.*', 'resort'],
        ['minPrice[$gt]=0', 'minPrice'],
        ['resort=a&resort=b', 'resort'],              // an array
        ['sort=$where', 'sort'],
        ['sort=password', 'sort'],
        ['limit=1000', 'limit'],
        ['page=0', 'page'],
        ['minPrice=cheap', 'minPrice'],
        ['from=yesterday', 'from'],
    ])('?%s is rejected with 400 before any query runs', async (qs, field) => {
        const res = await request(ctx.app).get(`/api/trips?${qs}`);
        expect(res.status).toBe(400);
        expect(res.body.details.map((d) => d.field)).toContain(field);
    });

    test('contradictory ranges are rejected', async () => {
        expect((await request(ctx.app).get('/api/trips?minPrice=900&maxPrice=100')).status).toBe(400);
        expect((await request(ctx.app).get('/api/trips?from=2027-06-01&to=2027-01-01')).status).toBe(400);
    });
});

describe('typed trip fields', () => {
    let ctx;
    let admin;
    const auth = () => ({ Authorization: `Bearer ${admin.token}` });

    beforeEach(async () => {
        ctx = buildTestApp();
        admin = await ctx.createUser({ role: 'admin' });
    });

    test('trips are returned with an exact price string, nights and days, and seats available', async () => {
        const res = await request(ctx.app).get('/api/trips/GALR210214');
        expect(res.body).toMatchObject({
            perPerson: '799.00', nights: 4, days: 5, length: '4 nights / 5 days', capacity: 24, seatsAvailable: 24,
        });
    });

    test('a price sent as a number is stored exactly', async () => {
        const res = await request(ctx.app).post('/api/trips').set(auth()).send(validTrip({ perPerson: 1199.99 }));
        expect(res.status).toBe(201);
        expect(res.body.perPerson).toBe('1199.99');
    });

    test.each([
        [{ perPerson: 799.999 }, 'perPerson'],
        [{ perPerson: '-5' }, 'perPerson'],
        [{ nights: 4, days: 7 }, 'days'],
        [{ nights: 4, days: 3 }, 'days'],
        [{ nights: 2.5 }, 'nights'],
        [{ nights: 0 }, 'nights'],
        [{ capacity: 0 }, 'capacity'],
        [{ capacity: 501 }, 'capacity'],
    ])('%p is rejected', async (overrides, field) => {
        const res = await request(ctx.app).post('/api/trips').set(auth()).send(validTrip(overrides));
        expect(res.status).toBe(400);
        expect(res.body.details.map((d) => d.field)).toContain(field);
    });

    test('a new trip has 20 seats unless capacity is given', async () => {
        const { capacity, ...noCapacity } = validTrip();
        const res = await request(ctx.app).post('/api/trips').set(auth()).send(noCapacity);
        expect(res.body).toMatchObject({ capacity: 20, seatsAvailable: 20 });
        expect(capacity).toBe(20);
    });

    test('updating without capacity keeps the current capacity', async () => {
        const { capacity, ...body } = validTrip({ code: 'GALR210214' });
        const res = await request(ctx.app).put('/api/trips/GALR210214').set(auth()).send(body);
        expect(res.status).toBe(200);
        expect(res.body.capacity).toBe(24);
        expect(capacity).toBeDefined();
    });

    test('capacity cannot drop below seats already booked (409); the trip is unchanged', async () => {
        const customer = await ctx.createUser();
        await request(ctx.app).post('/api/trips/GALR210214/bookings')
            .set('Authorization', `Bearer ${customer.token}`).send({ seats: 6 });

        const res = await request(ctx.app).put('/api/trips/GALR210214').set(auth())
            .send(validTrip({ code: 'GALR210214', capacity: 5 }));
        expect(res.status).toBe(409);
        expect(res.body.message).toMatch(/6 seat\(s\) booked/);
        expect((await ctx.repositories.trips.findByCode('GALR210214')).capacity).toBe(24);

        const ok = await request(ctx.app).put('/api/trips/GALR210214').set(auth())
            .send(validTrip({ code: 'GALR210214', capacity: 6 }));
        expect(ok.status).toBe(200);
        expect(ok.body.seatsAvailable).toBe(0);
    });

    test('a trip with booked seats cannot be deleted (409) until its bookings are cancelled', async () => {
        const customer = await ctx.createUser();
        const booked = await request(ctx.app).post('/api/trips/GALR210214/bookings')
            .set('Authorization', `Bearer ${customer.token}`).send({ seats: 2 });

        const blocked = await request(ctx.app).delete('/api/trips/GALR210214').set(auth());
        expect(blocked.status).toBe(409);

        await request(ctx.app).delete(`/api/bookings/${booked.body.reference}`).set(auth());
        expect((await request(ctx.app).delete('/api/trips/GALR210214').set(auth())).status).toBe(204);
    });
});
