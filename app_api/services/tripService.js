'use strict';
/**
 * Trip business rules. Knows nothing about HTTP or MongoDB: it receives
 * validated data, applies the rules, and throws application errors.
 */
const { NotFoundError, ConflictError, ValidationError } = require('../utils/errors');
const { parsePriceToCents } = require('../utils/money');
const { encodeCursor, decodeCursor } = require('../utils/cursor');
const { toStoredTrip } = require('../repositories/tripMapping');

function createTripService({ tripRepository }) {
    const notFound = (code) => new NotFoundError(`Trip ${code} not found`);

    return {
        /**
         * One page of trips. query is the validated query string:
         * { resort, minPrice, maxPrice, from, to, sort, page, after, limit }.
         *
         * Pages are chosen by number (page, offset paging) or by cursor (after,
         * keyset paging, from a previous page's next). Returns
         * { items, total, page, limit, next }, where next is the cursor for the
         * following page, or null on the last page; page is null in cursor mode.
         */
        async list(query = {}) {
            const { resort, minPrice, maxPrice, from, to, sort = 'start', limit = 20 } = query;
            const criteria = { resort, from, to };
            if (minPrice !== undefined) criteria.minPriceCents = parsePriceToCents(minPrice);
            if (maxPrice !== undefined) criteria.maxPriceCents = parsePriceToCents(maxPrice);

            const details = [];
            if (criteria.minPriceCents > criteria.maxPriceCents) {
                details.push({ field: 'minPrice', message: 'minPrice must not be greater than maxPrice' });
            }
            if (from && to && from > to) details.push({ field: 'from', message: 'from must not be later than to' });
            let after;
            if (query.after !== undefined) {
                after = decodeCursor(query.after, sort);
                if (!after) details.push({ field: 'after', message: 'after must be a cursor returned by this API for the same sort' });
            }
            if (details.length) throw new ValidationError('Request validation failed', details);

            const page = after ? null : (query.page ?? 1);
            const result = await tripRepository.list({
                criteria, sort, limit, after, skip: after ? 0 : (page - 1) * limit,
            });
            const next = result.next ? encodeCursor({ sort, ...result.next }) : null;
            return { items: result.items, total: result.total, page, limit, next };
        },

        async getByCode(code) {
            const trip = await tripRepository.findByCode(code);
            if (!trip) throw notFound(code);
            return trip;
        },

        // A duplicate code is rejected by the unique index (409), which also
        // closes the race between two simultaneous creates.
        create(data) {
            return tripRepository.create(toStoredTrip(data));
        },

        async update(code, data) {
            const { code: bodyCode, ...changes } = data;
            if (bodyCode !== undefined && bodyCode !== code) {
                throw new ValidationError('Trip code cannot be changed', [
                    { field: 'code', message: 'code must match the trip code in the URL' },
                ]);
            }
            const result = await tripRepository.updateByCode(code, toStoredTrip(changes));
            if (result.status === 'not_found') throw notFound(code);
            if (result.status === 'capacity_below_booked') {
                throw new ConflictError(
                    `Trip ${code} already has ${result.seatsBooked} seat(s) booked; capacity cannot be lower than that`
                );
            }
            return result.trip;
        },

        async remove(code) {
            const result = await tripRepository.deleteByCode(code);
            if (result === 'not_found') throw notFound(code);
            if (result === 'has_bookings') {
                throw new ConflictError(`Trip ${code} has booked seats; cancel its bookings before deleting it`);
            }
        },
    };
}

module.exports = { createTripService };
