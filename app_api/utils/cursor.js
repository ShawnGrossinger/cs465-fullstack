'use strict';
/**
 * Opaque cursors for keyset ("seek") paging on GET /api/trips.
 *
 * A cursor records where the previous page ended: the sort it belongs to,
 * the last trip's value for the sort field, and that trip's _id (the
 * tie-breaker every sort ends in). The next page starts strictly after that
 * position, so the database seeks straight to it in the index instead of
 * counting past every earlier trip the way an offset (skip) does.
 *
 * Cursors are base64url-encoded JSON. They are not secret and not signed:
 * decodeCursor() checks every field's type before the value can reach a
 * query, and a client that edits one only moves its own position in a
 * listing it could read anyway.
 */

// How each sort's field is carried in a cursor and checked on the way back in.
const FIELD_TYPES = Object.freeze({
    start: {
        encode: (value) => value.toISOString(),
        // Only the exact form encode() writes: this also refuses dates such as
        // February 30 that JavaScript would quietly roll over into March.
        decode: (raw) => {
            if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw)) return undefined;
            const date = new Date(raw);
            return !Number.isNaN(date.getTime()) && date.toISOString() === raw ? date : undefined;
        },
    },
    price: {
        encode: (value) => value,
        decode: (raw) => (Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined),
    },
    name: {
        encode: (value) => value,
        decode: (raw) => (typeof raw === 'string' && raw.length <= 200 ? raw : undefined),
    },
});

const OBJECT_ID = /^[0-9a-f]{24}$/;

/** { sort: '-price', value: 79900, id: '65f…' } -> 'eyJzIjoiLXByaWNlIi…' */
function encodeCursor({ sort, value, id }) {
    const type = FIELD_TYPES[sort.replace(/^-/, '')];
    const json = JSON.stringify({ s: sort, v: type.encode(value), i: String(id) });
    return Buffer.from(json, 'utf8').toString('base64url');
}

/**
 * Decode a cursor for the given sort. Returns { value, id }, or null if the
 * cursor is malformed, was issued for a different sort, or carries a value
 * of the wrong type.
 */
function decodeCursor(token, sort) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{1,400}$/.test(token)) return null;
    let parsed;
    try {
        parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || parsed.s !== sort) return null;
    const type = FIELD_TYPES[sort.replace(/^-/, '')];
    if (!type) return null;
    const value = type.decode(parsed.v);
    if (value === undefined || typeof parsed.i !== 'string' || !OBJECT_ID.test(parsed.i)) return null;
    return { value, id: parsed.i };
}

module.exports = { encodeCursor, decodeCursor };
