'use strict';
/**
 * Every index the application relies on, with the query it serves.
 *
 * Compound indexes follow the equality, sort, range order: fields matched
 * exactly come first, then the sort field, then fields filtered by range.
 * Each sort index ends in _id because the API breaks ties on _id, which keeps
 * pages stable when two trips share a start date or a price. Each index also
 * costs memory and a little time on every write; trips are read far more
 * often than they are written, so the trade is worth it here.
 */
const INDEXES = Object.freeze({
    trips: [
        // GET /api/trips/:tripCode, and the guarantee that codes are unique.
        { name: 'code_unique', key: { code: 1 }, unique: true },
        // Default listing: upcoming trips by start date (?from=...&sort=start).
        { name: 'start_id', key: { start: 1, _id: 1 } },
        // ?resort=...&sort=start (equality, then sort).
        { name: 'resort_start_id', key: { resort: 1, start: 1, _id: 1 } },
        // ?minPrice=...&maxPrice=...&sort=price (range and sort on the same field).
        { name: 'price_id', key: { priceCents: 1, _id: 1 } },
        // ?sort=name
        { name: 'name_id', key: { name: 1, _id: 1 } },
    ],
    bookings: [
        { name: 'reference_unique', key: { reference: 1 }, unique: true },
        // GET /api/bookings/mine, newest first.
        { name: 'user_created', key: { userId: 1, createdAt: -1 } },
        // Confirmed bookings per trip (occupancy and revenue reports).
        { name: 'trip_status', key: { tripId: 1, status: 1 } },
        // Bookings by month for a date range.
        { name: 'status_created', key: { status: 1, createdAt: 1 } },
    ],
    users: [
        // Same name Mongoose gave this index before, so existing databases match.
        { name: 'email_1', key: { email: 1 }, unique: true },
    ],
});

// Indexes created automatically by the CS 465 schema. code_1 was not unique,
// and it has the same key as code_unique, so it must go first.
const LEGACY_INDEXES = Object.freeze({ trips: ['code_1', 'name_1'] });

module.exports = { INDEXES, LEGACY_INDEXES };
