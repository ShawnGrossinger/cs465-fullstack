'use strict';
const { encodeCursor, decodeCursor } = require('../../app_api/utils/cursor');

const ID = '65a1b2c3d4e5f60718293a4b';

describe('trip listing cursors', () => {
    test.each([
        ['start', new Date('2027-03-10T00:00:00.000Z')],
        ['-start', new Date('2027-03-10T12:30:00.000Z')],
        ['price', 79900],
        ['-price', 0],
        ['name', 'Gale Reef & "Friends"'],
        ['-name', ''],
    ])('%s round-trips its value and id', (sort, value) => {
        const token = encodeCursor({ sort, value, id: ID });
        expect(token).toMatch(/^[A-Za-z0-9_-]+$/); // safe in a URL without escaping
        expect(decodeCursor(token, sort)).toEqual({ value, id: ID });
    });

    test('a cursor only works for the sort it was issued for', () => {
        const token = encodeCursor({ sort: 'price', value: 100, id: ID });
        expect(decodeCursor(token, '-price')).toBeNull();
        expect(decodeCursor(token, 'name')).toBeNull();
    });

    const forge = (payload) => Buffer.from(JSON.stringify(payload)).toString('base64url');

    test.each([
        ['empty', ''],
        ['not base64url', 'abc+/='],
        ['not JSON', Buffer.from('{oops').toString('base64url')],
        ['JSON but not an object', forge(42)],
        ['an operator as the value', forge({ s: 'name', v: { $gt: '' }, i: ID })],
        ['a fractional price', forge({ s: 'price', v: 10.5, i: ID })],
        ['a negative price', forge({ s: 'price', v: -1, i: ID })],
        ['a price as a string', forge({ s: 'price', v: '100', i: ID })],
        ['a date that does not exist', forge({ s: 'start', v: '2027-02-30T00:00:00.000Z', i: ID })],
        ['a date without milliseconds', forge({ s: 'start', v: '2027-03-10T00:00:00Z', i: ID })],
        ['a date in another format', forge({ s: 'start', v: 'March 10, 2027', i: ID })],
        ['an over-long name', forge({ s: 'name', v: 'x'.repeat(201), i: ID })],
        ['an id that is not an ObjectId', forge({ s: 'start', v: '2027-03-10T00:00:00.000Z', i: 'abc' })],
        ['an id that is an object', forge({ s: 'start', v: '2027-03-10T00:00:00.000Z', i: { $ne: null } })],
        ['an unknown sort', forge({ s: 'password', v: 'x', i: ID })],
    ])('rejects %s', (_label, token) => {
        const sort = (() => {
            try { return JSON.parse(Buffer.from(token, 'base64url').toString()).s || 'start'; } catch { return 'start'; }
        })();
        expect(decodeCursor(token, sort)).toBeNull();
    });
});
