'use strict';
/**
 * GET /api/trips keyset (cursor) paging: ?after=<cursor> continues a listing
 * from where the previous page ended, as an alternative to ?page=N.
 */
const request = require('supertest');
const { buildTestApp } = require('../support/testApp');

// Twelve trips; prices repeat every four trips and names repeat every six,
// so every sort has ties that only the _id tie-breaker can order.
const RESORTS = ['Emerald Bay', 'Blue Lagoon', 'Coral Sands'];
const catalog = Array.from({ length: 12 }, (_, i) => ({
    code: `CUR${String(i).padStart(3, '0')}`,
    name: `Trip ${String.fromCharCode(70 - (i % 6))}`, // F, E, D, C, B, A, F, E, ...
    nights: 3,
    days: 4,
    start: new Date(Date.UTC(2027, i % 6, 10)).toISOString(), // two trips on each date
    resort: RESORTS[i % 3],
    perPerson: `${500 + (i % 4) * 250}.00`,
    capacity: 10,
    image: 'reef1.jpg',
    description: '<p>x</p>',
}));

const SORTS = ['start', '-start', 'price', '-price', 'name', '-name'];
const codes = (res) => res.body.map((t) => t.code);
const cursorFor = (payload) => Buffer.from(JSON.stringify(payload)).toString('base64url');

describe('GET /api/trips?after=<cursor> (keyset paging)', () => {
    let ctx;
    beforeEach(() => {
        ctx = buildTestApp({ trips: catalog });
    });

    // Follow X-Next-Cursor from the first page to the last.
    async function walk(qs) {
        let res = await request(ctx.app).get(`/api/trips?${qs}`);
        const seen = [...codes(res)];
        const responses = [res];
        while (res.headers['x-next-cursor']) {
            res = await request(ctx.app).get(`/api/trips?${qs}&after=${res.headers['x-next-cursor']}`);
            expect(res.status).toBe(200);
            seen.push(...codes(res));
            responses.push(res);
        }
        return { seen, responses };
    }

    test.each(SORTS)('sort=%s: cursors visit every trip once, in the same order as page numbers', async (sort) => {
        const everything = codes(await request(ctx.app).get(`/api/trips?sort=${sort}`));
        const { seen, responses } = await walk(`sort=${sort}&limit=5`);
        expect(seen).toEqual(everything);
        expect(responses.map((r) => r.body.length)).toEqual([5, 5, 2]);
        expect(responses.every((r) => r.headers['x-total-count'] === '12')).toBe(true);
    });

    test('filters apply to every cursor page, and the last page has no next', async () => {
        const { seen, responses } = await walk('resort=Coral%20Sands&sort=-price&limit=1');
        expect(seen).toHaveLength(4);
        expect(new Set(seen).size).toBe(4);
        const last = responses[responses.length - 1];
        expect(last.headers['x-next-cursor']).toBeUndefined();
        expect(last.headers.link).not.toContain('rel="next"');
    });

    test('a page-number listing also reports the cursor for the next page', async () => {
        const first = await request(ctx.app).get('/api/trips?limit=4&page=1');
        expect(first.headers['x-next-cursor']).toMatch(/^[A-Za-z0-9_-]+$/);
        const byCursor = await request(ctx.app).get(`/api/trips?limit=4&after=${first.headers['x-next-cursor']}`);
        const byPage = await request(ctx.app).get('/api/trips?limit=4&page=2');
        expect(codes(byCursor)).toEqual(codes(byPage));
        // The last numbered page has nothing after it.
        expect((await request(ctx.app).get('/api/trips?limit=4&page=3')).headers['x-next-cursor']).toBeUndefined();
    });

    test('cursor pages link to the start and to the next page, keeping the filters', async () => {
        const first = await request(ctx.app).get('/api/trips?resort=Emerald%20Bay&limit=1');
        const cursor = first.headers['x-next-cursor'];
        const second = await request(ctx.app).get(`/api/trips?resort=Emerald%20Bay&limit=1&after=${cursor}`);
        expect(second.status).toBe(200);
        const link = second.headers.link;
        expect(link).toContain('</api/trips?resort=Emerald+Bay&limit=1>; rel="first"');
        expect(link).toContain(`</api/trips?resort=Emerald+Bay&after=${second.headers['x-next-cursor']}&limit=1>; rel="next"`);
        expect(link).not.toContain('rel="prev"');
        expect(link).not.toContain('rel="last"');
    });

    test('a trip added behind the cursor does not shift the next page (unlike page numbers)', async () => {
        const first = await request(ctx.app).get('/api/trips?sort=start&limit=4');
        const cursor = first.headers['x-next-cursor'];
        const pageTwoBefore = codes(await request(ctx.app).get('/api/trips?sort=start&limit=4&page=2'));

        // A new trip that sorts before everything on page one.
        await ctx.repositories.trips.create({
            ...ctx.repositories.trips.docs[0], _id: undefined, code: 'CUR999', start: new Date('2026-12-31T00:00:00Z'),
        });

        const byCursor = codes(await request(ctx.app).get(`/api/trips?sort=start&limit=4&after=${cursor}`));
        const byPage = codes(await request(ctx.app).get('/api/trips?sort=start&limit=4&page=2'));
        expect(byCursor).toEqual(pageTwoBefore); // the cursor still continues where page one ended
        expect(byPage).not.toEqual(pageTwoBefore); // page 2 shifted by one trip
    });

    describe('bad cursors are rejected with 400 before any query runs', () => {
        let priceCursor;
        beforeEach(async () => {
            priceCursor = (await request(ctx.app).get('/api/trips?sort=price&limit=2')).headers['x-next-cursor'];
        });

        test.each([
            ['not base64url JSON', () => 'not-a-cursor', 'after'],
            ['a cursor from a different sort', () => `${priceCursor}&sort=name`, 'after'],
            ['an operator object', () => 'x&after[$gt]=', 'after'],
            ['an injected operator inside the cursor', () => cursorFor({ s: 'name', v: { $gt: '' }, i: 'a'.repeat(24) }) + '&sort=name', 'after'],
            ['a price that is not whole cents', () => cursorFor({ s: 'price', v: 12.5, i: 'a'.repeat(24) }) + '&sort=price', 'after'],
            ['a date that is not a date', () => cursorFor({ s: 'start', v: '2027-13-45T00:00:00Z', i: 'a'.repeat(24) }), 'after'],
            ['an id that is not an ObjectId', () => cursorFor({ s: 'start', v: '2027-01-10T00:00:00.000Z', i: '{"$ne":1}' }), 'after'],
        ])('%s', async (_label, qs, field) => {
            const res = await request(ctx.app).get(`/api/trips?after=${qs()}`);
            expect(res.status).toBe(400);
            expect(res.body.details.map((d) => d.field)).toContain(field);
        });

        test('page and after together', async () => {
            const res = await request(ctx.app).get(`/api/trips?sort=price&page=2&after=${priceCursor}`);
            expect(res.status).toBe(400);
            expect(res.body.details[0].message).toMatch(/either page or after/);
        });
    });
});
