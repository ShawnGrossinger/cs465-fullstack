'use strict';
/**
 * Money, legacy conversion, and seed-script rules: pure functions, no database.
 */
const { parsePriceToCents, formatCents } = require('../../app_api/utils/money');
const { convertLegacyTrip, parseLegacyLength, parseLegacyPrice } = require('../../app_api/db/tripConversion');
const { formatLength, toApiTrip, toStoredTrip } = require('../../app_api/repositories/tripMapping');
const { checkSeedAllowed, loadSeedTrips } = require('../../app_api/models/seed');
const legacyTrips = require('../fixtures/legacy-trips.json');

describe('money', () => {
    test.each([
        ['799', 79900], ['799.5', 79950], ['799.50', 79950], ['0.01', 1], ['0', 0],
        [' 1199.99 ', 119999], ['999999.99', 99999999], [799.5, 79950], [0.29, 29], [1199.99, 119999],
    ])('%p -> %p cents', (input, cents) => {
        expect(parsePriceToCents(input)).toBe(cents);
    });

    test.each([
        ['free'], ['-1'], ['1.234'], ['1,199.00'], ['$799'], ['1e3'], ['.5'], ['1000000'], [''],
        [799.999], [-5], [Number.NaN], [Infinity], [null], [undefined], [{ $gt: 0 }], [['799']],
    ])('%p is rejected', (input) => {
        expect(parsePriceToCents(input)).toBeNull();
    });

    test('formatting is exact, with no floating point involved', () => {
        expect(formatCents(79950)).toBe('799.50');
        expect(formatCents(1)).toBe('0.01');
        expect(formatCents(99999999)).toBe('999999.99');
        // 0.1 + 0.2 in floating point is 0.30000000000000004; in cents it is just 30.
        expect(formatCents(parsePriceToCents('0.1') + parsePriceToCents('0.2'))).toBe('0.30');
        expect(() => formatCents(1.5)).toThrow(TypeError);
    });

    test('every price from 0.00 to 99.99 survives a round trip', () => {
        for (let cents = 0; cents < 10000; cents++) {
            expect(parsePriceToCents(formatCents(cents))).toBe(cents);
        }
    });
});

describe('trip mapping', () => {
    test('lengths read naturally, including singulars', () => {
        expect(formatLength(4, 5)).toBe('4 nights / 5 days');
        expect(formatLength(1, 1)).toBe('1 night / 1 day');
    });

    test('a stored trip becomes the API shape: exact price string and seats available', () => {
        const api = toApiTrip({
            _id: 'abc', code: 'X1X', name: 'n', start: new Date('2027-01-01'), resort: 'r', image: 'i.jpg',
            description: 'd', nights: 4, days: 5, priceCents: 79950, capacity: 20, seatsBooked: 7,
        });
        expect(api).toMatchObject({ perPerson: '799.50', length: '4 nights / 5 days', capacity: 20, seatsAvailable: 13 });
        expect(api.priceCents).toBeUndefined();
        expect(api.seatsBooked).toBeUndefined();
    });

    test('API input becomes stored fields; unknown fields and seatsBooked never pass', () => {
        expect(toStoredTrip({ code: 'X1X', perPerson: '10.5', nights: 2, seatsBooked: 99, role: 'admin' }))
            .toEqual({ code: 'X1X', priceCents: 1050, nights: 2 });
    });
});

describe('legacy (CS 465) trip conversion', () => {
    test('the original sample trips convert to typed values', () => {
        const now = new Date('2026-12-01T00:00:00Z');
        const results = legacyTrips.map((trip) => convertLegacyTrip(trip, { now }));
        expect(results.every((r) => r.ok)).toBe(true);
        expect(results.map((r) => r.set.priceCents)).toEqual([79900, 119900, 199900]);
        expect(results[0].set).toMatchObject({
            code: 'GALR210214', nights: 4, days: 5, capacity: 20, seatsBooked: 0, schemaVersion: 2,
            start: new Date('2021-02-14T08:00:00Z'),
        });
        expect(results[0].unset).toEqual({ perPerson: '', length: '' });
    });

    test.each([
        ['4 nights / 5 days', { nights: 4, days: 5 }],
        ['4 Nights/5 Days', { nights: 4, days: 5 }],
        ['1 night / 2 days', { nights: 1, days: 2 }],
        ['3 nights, 3 days', { nights: 3, days: 3 }],
    ])('length %p', (text, expected) => {
        expect(parseLegacyLength(text)).toEqual(expected);
    });

    test.each([['a long weekend'], ['5 nights / 3 days'], ['0 nights / 1 day'], ['4 nights / 9 days'], [undefined]])(
        'length %p cannot be converted', (text) => {
            expect(parseLegacyLength(text)).toBeNull();
        }
    );

    test('old price formats with a dollar sign or thousands separators are accepted', () => {
        expect(parseLegacyPrice('$1,199.00')).toBe(119900);
        expect(parseLegacyPrice('799')).toBe(79900);
        expect(parseLegacyPrice('call us')).toBeNull();
    });

    test('a trip that cannot be converted lists every problem and changes nothing', () => {
        const result = convertLegacyTrip({ code: 'bad code!', length: 'long', perPerson: 'TBD', start: 'soon' });
        expect(result.ok).toBe(false);
        expect(result.problems).toEqual(expect.arrayContaining([
            expect.stringMatching(/^code/), expect.stringMatching(/^name/), expect.stringMatching(/^start/),
            expect.stringMatching(/^price/), expect.stringMatching(/^length/),
        ]));
        expect(result.set).toBeUndefined();
    });

    test('values that are already typed are kept (a half-migrated document)', () => {
        const result = convertLegacyTrip({
            ...legacyTrips[0], perPerson: undefined, length: undefined,
            priceCents: 5000, nights: 2, days: 3, capacity: 8, seatsBooked: 3,
        });
        expect(result.ok).toBe(true);
        expect(result.set).toMatchObject({ priceCents: 5000, nights: 2, days: 3, capacity: 8, seatsBooked: 3 });
    });

    test('codes are normalized to upper case', () => {
        expect(convertLegacyTrip({ ...legacyTrips[0], code: ' galr210214 ' }).set.code).toBe('GALR210214');
    });
});

describe('seed script safety', () => {
    test('never seeds a production database', () => {
        expect(checkSeedAllowed({ env: 'production', existingTrips: 0, existingBookings: 0, reset: true }))
            .toMatch(/production/);
    });

    test('never replaces trips that bookings point to, even with --reset', () => {
        expect(checkSeedAllowed({ env: 'development', existingTrips: 3, existingBookings: 2, reset: true }))
            .toMatch(/2 booking/);
    });

    test('replaces existing trips only with --reset', () => {
        expect(checkSeedAllowed({ env: 'development', existingTrips: 3, existingBookings: 0, reset: false }))
            .toMatch(/--reset/);
        expect(checkSeedAllowed({ env: 'development', existingTrips: 3, existingBookings: 0, reset: true })).toBeNull();
        expect(checkSeedAllowed({ env: 'development', existingTrips: 0, existingBookings: 0, reset: false })).toBeNull();
    });

    test('the sample data passes the same validation as POST /api/trips', () => {
        const trips = loadSeedTrips();
        expect(trips).toHaveLength(3);
        expect(trips[0]).toMatchObject({ code: 'GALR210214', priceCents: 79900, nights: 4, days: 5, capacity: 24 });
    });
});
