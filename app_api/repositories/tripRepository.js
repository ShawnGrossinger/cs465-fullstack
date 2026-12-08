'use strict';
/**
 * Data-access layer for trips.
 *
 * This is the only module that queries the trips collection. It returns plain
 * API-shaped objects (see tripMapping.js), never Mongoose documents, and it
 * builds every filter itself from typed values: a value from a request can
 * only ever be compared, never interpreted as a query operator.
 */
const mongoose = require('../db/mongooseSettings');
const { translateError } = require('./translateError');
const { toApiTrip, TRIP_FIELDS } = require('./tripMapping');

const { trusted } = mongoose;

// API sort names -> stored fields. Every sort ends in _id so pages are stable.
const SORT_FIELDS = Object.freeze({ start: 'start', price: 'priceCents', name: 'name' });

/** { resort, minPriceCents, maxPriceCents, from, to } -> MongoDB filter */
function buildFilter(criteria = {}) {
    const filter = {};
    if (criteria.resort !== undefined) filter.resort = String(criteria.resort);

    const price = {};
    if (Number.isInteger(criteria.minPriceCents)) price.$gte = criteria.minPriceCents;
    if (Number.isInteger(criteria.maxPriceCents)) price.$lte = criteria.maxPriceCents;
    if (Object.keys(price).length) filter.priceCents = trusted(price);

    const start = {};
    if (criteria.from instanceof Date) start.$gte = criteria.from;
    if (criteria.to instanceof Date) start.$lte = criteria.to;
    if (Object.keys(start).length) filter.start = trusted(start);

    return filter;
}

/** "-price" -> { priceCents: -1, _id: -1 } */
function buildSort(sort = 'start') {
    const descending = sort.startsWith('-');
    const field = SORT_FIELDS[sort.replace(/^-/, '')];
    if (!field) throw new Error(`unsupported sort: ${sort}`);
    const direction = descending ? -1 : 1;
    return { [field]: direction, _id: direction };
}

/**
 * Keyset paging: the trips that come strictly after position { value, id }
 * in the given sort. For an ascending sort on start that is
 *
 *   start >= value AND (start > value OR _id > id)
 *
 * The first condition gives the index a starting point, so MongoDB seeks to
 * the position instead of skipping over every earlier key; the $or settles
 * ties on the sort field by _id, the same tie-breaker buildSort() ends in.
 */
function buildKeysetFilter(sort, { value, id }) {
    const field = SORT_FIELDS[sort.replace(/^-/, '')];
    if (!field) throw new Error(`unsupported sort: ${sort}`);
    const [orEqual, strictly] = sort.startsWith('-') ? ['$lte', '$lt'] : ['$gte', '$gt'];
    return {
        [field]: trusted({ [orEqual]: value }),
        $or: [{ [field]: trusted({ [strictly]: value }) }, { _id: trusted({ [strictly]: id }) }],
    };
}

/** Where a page ended, as { value, id }: what a cursor for the next page records. */
function positionOf(doc, sort) {
    return { value: doc[SORT_FIELDS[sort.replace(/^-/, '')]], id: String(doc._id) };
}

function createTripRepository(TripModel) {
    return {
        /**
         * One page of trips matching the criteria, plus the total number that
         * match and, if more follow, the position the page ended at (next).
         *
         * Pass skip for offset paging (page numbers), or after (a position
         * from a previous page's next) for keyset paging.
         */
        async list({ criteria = {}, sort = 'start', skip = 0, limit = 20, after } = {}) {
            const filter = buildFilter(criteria);
            const query = after ? { $and: [filter, buildKeysetFilter(sort, after)] } : filter;
            // Keyset pages fetch one extra trip to learn whether another page follows.
            const [docs, total] = await Promise.all([
                TripModel.find(query).sort(buildSort(sort)).skip(after ? 0 : skip).limit(after ? limit + 1 : limit).lean(),
                TripModel.countDocuments(filter),
            ]);
            const more = after ? docs.length > limit : skip + docs.length < total;
            const page = docs.slice(0, limit);
            return {
                items: page.map(toApiTrip),
                total,
                next: more && page.length ? positionOf(page[page.length - 1], sort) : null,
            };
        },

        async findByCode(code) {
            const doc = await TripModel.findOne({ code: String(code) }).lean();
            return doc ? toApiTrip(doc) : null;
        },

        async create(stored) {
            try {
                const doc = await TripModel.create(pick(stored));
                return toApiTrip(doc.toObject());
            } catch (err) {
                throw translateError(err, `Trip ${stored.code} already exists`);
            }
        },

        /**
         * Apply changes to a trip. A capacity change is applied only if it still
         * covers the seats already booked; the check and the write are one
         * atomic operation, so a booking cannot slip in between them.
         *
         * Returns { status: 'updated', trip } | { status: 'not_found' }
         *       | { status: 'capacity_below_booked', seatsBooked }
         */
        async updateByCode(code, changes) {
            const filter = { code: String(code) };
            if (changes.capacity !== undefined) filter.seatsBooked = trusted({ $lte: changes.capacity });
            try {
                const doc = await TripModel.findOneAndUpdate(
                    filter,
                    { $set: pick(changes) },
                    { returnDocument: 'after', runValidators: true }
                ).lean();
                if (doc) return { status: 'updated', trip: toApiTrip(doc) };
            } catch (err) {
                throw translateError(err);
            }
            const current = await TripModel.findOne({ code: String(code) }).lean();
            if (!current) return { status: 'not_found' };
            return { status: 'capacity_below_booked', seatsBooked: current.seatsBooked };
        },

        /**
         * Delete a trip that has no booked seats (checked atomically).
         * Returns 'deleted' | 'not_found' | 'has_bookings'.
         */
        async deleteByCode(code) {
            const result = await TripModel.deleteOne({ code: String(code), seatsBooked: 0 });
            if (result.deletedCount > 0) return 'deleted';
            const exists = await TripModel.exists({ code: String(code) });
            return exists ? 'has_bookings' : 'not_found';
        },
    };
}

// Only the fields an administrator may set ever reach the database.
function pick(data) {
    const out = {};
    for (const field of TRIP_FIELDS) if (data[field] !== undefined) out[field] = data[field];
    return out;
}

module.exports = { createTripRepository, buildFilter, buildSort, buildKeysetFilter, positionOf, SORT_FIELDS };
