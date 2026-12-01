'use strict';
/**
 * How a stored trip document becomes the object the API returns.
 *
 * The database keeps typed values (priceCents, nights, days, capacity,
 * seatsBooked). The API keeps the price as an exact decimal string
 * ("799.00"), adds a human-readable length for display, and reports seats
 * still available rather than seats booked. Both the MongoDB repository and
 * the in-memory test repository use this one mapping, so they cannot drift.
 */
const { formatCents, parsePriceToCents } = require('../utils/money');

// Fields an administrator sets. (seatsBooked is changed only by bookings.)
const TRIP_FIELDS = ['code', 'name', 'start', 'resort', 'image', 'description', 'nights', 'days', 'priceCents', 'capacity'];

/**
 * Validated API input -> the fields stored in the database. The price string
 * was already checked by the request schema, so it always converts.
 * Fields that were not supplied (for example capacity on an update) are left out.
 */
function toStoredTrip(input) {
    const stored = {};
    for (const field of TRIP_FIELDS) {
        if (field === 'priceCents') continue;
        if (input[field] !== undefined) stored[field] = input[field];
    }
    if (input.perPerson !== undefined) {
        const cents = parsePriceToCents(input.perPerson);
        if (cents === null) throw new TypeError(`unvalidated price reached the mapping: ${input.perPerson}`);
        stored.priceCents = cents;
    }
    return stored;
}

function formatLength(nights, days) {
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    return `${plural(nights, 'night')} / ${plural(days, 'day')}`;
}

function toApiTrip(doc) {
    return {
        _id: String(doc._id),
        code: doc.code,
        name: doc.name,
        start: doc.start,
        resort: doc.resort,
        image: doc.image,
        description: doc.description,
        nights: doc.nights,
        days: doc.days,
        length: formatLength(doc.nights, doc.days),
        perPerson: formatCents(doc.priceCents),
        capacity: doc.capacity,
        seatsAvailable: doc.capacity - (doc.seatsBooked || 0),
    };
}

module.exports = { TRIP_FIELDS, toApiTrip, toStoredTrip, formatLength };
