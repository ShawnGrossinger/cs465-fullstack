'use strict';
/**
 * Request schemas.
 *
 * Every endpoint describes exactly which fields it accepts. Unknown fields
 * (for example "_id" or "role") are stripped, values are type-checked and
 * trimmed, and trip descriptions are sanitized as part of validation. Query
 * strings are validated too, so a value such as ?resort[$ne]=x (which Express
 * parses into an object) is rejected here instead of reaching a database query.
 */
const Joi = require('joi');
const { sanitizeDescription } = require('../utils/sanitize');
const { parsePriceToCents } = require('../utils/money');
const { LIMITS } = require('../models/travlr');
const { MAX_SEATS_PER_BOOKING } = require('../models/booking');

const TRIP_CODE = /^[A-Z0-9]{3,20}$/;
const IMAGE_FILE = /^[\w-]{1,80}\.(jpe?g|png|gif|webp)$/i;

const tripCode = Joi.string().trim().uppercase().pattern(TRIP_CODE).messages({
    'string.pattern.base': '{{#label}} must be 3 to 20 letters or digits',
});

const description = Joi.string().trim().min(1).max(5000).custom((value, helpers) => {
    const clean = sanitizeDescription(value);
    return clean ? clean : helpers.error('description.empty');
}).messages({
    'description.empty': '{{#label}} must contain text after unsafe HTML is removed',
});

// A price as a string ("799" or "799.00") or a number with at most two
// decimal places. It is converted to integer cents before it is stored.
const price = Joi.alternatives().try(Joi.string().trim(), Joi.number()).custom((value, helpers) => (
    parsePriceToCents(value) === null ? helpers.error('price.invalid') : value
)).messages({
    'price.invalid': '{{#label}} must be a price such as 799 or 799.00',
    'alternatives.types': '{{#label}} must be a price such as 799 or 799.00',
});

const wholeNumber = (min, max) => Joi.number().integer().min(min).max(max);

const tripFields = {
    name: Joi.string().trim().min(1).max(100).required(),
    start: Joi.date().iso().required(),
    resort: Joi.string().trim().min(1).max(100).required(),
    nights: wholeNumber(1, LIMITS.maxNights).required(),
    // A trip of N nights lasts N or N + 1 days. (When nights itself is
    // missing or invalid, that is reported once, on nights.)
    days: Joi.number().integer().min(1).max(LIMITS.maxNights + 1).required().when('nights', {
        is: Joi.number().integer().required(),
        then: Joi.number()
            .min(Joi.ref('nights'))
            .max(Joi.ref('nights', { adjust: (nights) => nights + 1 }))
            .messages({
                'number.min': '{{#label}} must be the number of nights or one more',
                'number.max': '{{#label}} must be the number of nights or one more',
            }),
    }),
    perPerson: price.required(),
    // Seats for sale. Optional on update, where it keeps the current value.
    capacity: wholeNumber(1, LIMITS.maxCapacity),
    image: Joi.string().trim().pattern(IMAGE_FILE).required().messages({
        'string.pattern.base': '{{#label}} must be an image file name such as reef1.jpg',
    }),
    description: description.required(),
};

const SORTS = ['start', '-start', 'price', '-price', 'name', '-name'];

const email = Joi.string().trim().lowercase().email({ tlds: { allow: false } }).max(254);

module.exports = {
    SORTS,
    tripCodeParams: Joi.object({ tripCode: tripCode.required() }),

    // POST creates a whole trip. New trips have 20 seats unless told otherwise.
    createTrip: Joi.object({ code: tripCode.required(), ...tripFields, capacity: tripFields.capacity.default(20) }),

    // PUT replaces a whole trip; the code comes from the URL and may be repeated in the body.
    updateTrip: Joi.object({ code: tripCode, ...tripFields }),

    // GET /api/trips?resort=&minPrice=&maxPrice=&from=&to=&sort=&page=&limit=
    listTrips: Joi.object({
        resort: Joi.string().trim().min(1).max(100),
        minPrice: price,
        maxPrice: price,
        from: Joi.date().iso(),
        to: Joi.date().iso(),
        sort: Joi.string().valid(...SORTS).default('start'),
        // Either a page number (offset paging) or a cursor (keyset paging), not both.
        // The cursor's contents are checked by the trip service (utils/cursor.js).
        page: wholeNumber(1, 10000),
        after: Joi.string().pattern(/^[A-Za-z0-9_-]+$/).max(400).messages({
            'string.pattern.base': '{{#label}} must be a cursor returned by this API',
        }),
        limit: wholeNumber(1, 100).default(20),
    }).oxor('page', 'after').messages({
        'object.oxor': 'use either page or after, not both',
    }),

    // POST /api/trips/:tripCode/bookings
    createBooking: Joi.object({
        seats: wholeNumber(1, MAX_SEATS_PER_BOOKING).default(1),
    }),

    bookingReferenceParams: Joi.object({
        reference: Joi.string().trim().uppercase().pattern(/^TRV-[A-Z2-9]{8}$/).required().messages({
            'string.pattern.base': '{{#label}} must be a booking reference such as TRV-7KQ2M9XD',
        }),
    }),

    // GET /api/reports/summary?from=&to= (booking dates)
    reportRange: Joi.object({
        from: Joi.date().iso(),
        to: Joi.date().iso(),
    }),

    login: Joi.object({
        email: email.required(),
        // Upper bound keeps an attacker from forcing very expensive hashing work.
        password: Joi.string().min(1).max(1024).required(),
    }),

    register: Joi.object({
        name: Joi.string().trim().min(1).max(100).required(),
        email: email.required(),
        password: Joi.string().min(12).max(128).required(),
    }),
};
