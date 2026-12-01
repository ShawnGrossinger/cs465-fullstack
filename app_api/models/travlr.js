'use strict';
/**
 * Trip model (schema version 2).
 *
 * The CS 465 schema stored every value as a string: prices ("799.00") could
 * not be summed or range-filtered correctly, lengths ("4 nights / 5 days")
 * could not be searched, and trip codes were not unique. Version 2 stores
 * typed values. The same rules are also enforced inside MongoDB by a
 * $jsonSchema validator (db/schemaValidators.js), so a script or shell that
 * bypasses Mongoose still cannot write a malformed trip.
 */
const mongoose = require('../db/mongooseSettings');

const SCHEMA_VERSION = 2;
const LIMITS = Object.freeze({
    maxNights: 60,
    maxCapacity: 500,
    maxPriceCents: 99999999,
});

const integer = (field) => ({
    validator: Number.isInteger,
    message: `${field} must be a whole number`,
});

const tripSchema = new mongoose.Schema({
    code: { type: String, required: true, trim: true, uppercase: true, match: /^[A-Z0-9]{3,20}$/ },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    start: { type: Date, required: true },
    resort: { type: String, required: true, trim: true, maxlength: 100 },
    image: { type: String, required: true, trim: true, maxlength: 100 },
    description: { type: String, required: true, maxlength: 20000 },
    nights: { type: Number, required: true, min: 1, max: LIMITS.maxNights, validate: integer('nights') },
    days: {
        type: Number,
        required: true,
        min: 1,
        max: LIMITS.maxNights + 1,
        validate: [
            integer('days'),
            {
                // Runs on create; updates go through the database validator, which
                // checks the same rule with $expr.
                validator(days) {
                    return typeof this.nights !== 'number' || (days >= this.nights && days <= this.nights + 1);
                },
                message: 'days must equal nights or nights + 1',
            },
        ],
    },
    priceCents: { type: Number, required: true, min: 0, max: LIMITS.maxPriceCents, validate: integer('priceCents') },
    capacity: { type: Number, required: true, min: 1, max: LIMITS.maxCapacity, validate: integer('capacity') },
    // Seats held by confirmed bookings. Changed only inside booking transactions.
    seatsBooked: { type: Number, required: true, default: 0, min: 0, validate: integer('seatsBooked') },
    schemaVersion: { type: Number, required: true, default: SCHEMA_VERSION },
}, {
    timestamps: true,
    // Indexes are created by the migration script (db/indexes.js), which can
    // report duplicate codes first, not implicitly when the app starts.
    autoIndex: false,
    // The collection is created by the migration (with its validator). The
    // application's database account is not allowed to create collections.
    autoCreate: false,
});

const Trip = mongoose.models.trips || mongoose.model('trips', tripSchema);
module.exports = Trip;
module.exports.SCHEMA_VERSION = SCHEMA_VERSION;
module.exports.LIMITS = LIMITS;
