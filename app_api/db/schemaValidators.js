'use strict';
/**
 * Collection validators enforced by MongoDB itself.
 *
 * Mongoose validation only protects writes made through this application.
 * These rules are attached to the collections (collMod), so a migration
 * script, the mongo shell, or another service is held to the same contract.
 * Integers are checked with multipleOf: 1 so a whole number typed in mongosh
 * (stored as a double) is still accepted, while 4.5 nights is not.
 */
const { LIMITS } = require('../models/travlr');
const { STATUSES, MAX_SEATS_PER_BOOKING } = require('../models/booking');
const { ROLES } = require('../models/user');

const NUMBER = ['int', 'long', 'double'];
const wholeNumber = (minimum, maximum) => ({ bsonType: NUMBER, minimum, maximum, multipleOf: 1 });
const text = (maxLength, extra = {}) => ({ bsonType: 'string', minLength: 1, maxLength, ...extra });

const trips = {
    $jsonSchema: {
        bsonType: 'object',
        required: ['code', 'name', 'start', 'resort', 'image', 'description', 'nights', 'days',
            'priceCents', 'capacity', 'seatsBooked', 'schemaVersion'],
        properties: {
            code: text(20, { pattern: '^[A-Z0-9]{3,20}$' }),
            name: text(100),
            start: { bsonType: 'date' },
            resort: text(100),
            image: text(100),
            description: text(20000),
            nights: wholeNumber(1, LIMITS.maxNights),
            days: wholeNumber(1, LIMITS.maxNights + 1),
            priceCents: wholeNumber(0, LIMITS.maxPriceCents),
            capacity: wholeNumber(1, LIMITS.maxCapacity),
            seatsBooked: wholeNumber(0, LIMITS.maxCapacity),
            schemaVersion: { enum: [2] },
            // Removed in schema version 2; a trip still carrying them was not migrated.
            perPerson: { not: {} },
            length: { not: {} },
        },
    },
    // Rules that compare two fields, which $jsonSchema cannot express.
    $expr: {
        $and: [
            { $gte: ['$days', '$nights'] },
            { $lte: ['$days', { $add: ['$nights', 1] }] },
            { $lte: ['$seatsBooked', '$capacity'] },
        ],
    },
};

const bookings = {
    $jsonSchema: {
        bsonType: 'object',
        required: ['reference', 'tripId', 'tripCode', 'userId', 'seats', 'unitPriceCents', 'totalCents', 'status', 'createdAt'],
        properties: {
            reference: text(12, { pattern: '^TRV-[A-Z2-9]{8}$' }),
            tripId: { bsonType: 'objectId' },
            tripCode: text(20),
            userId: { bsonType: 'objectId' },
            seats: wholeNumber(1, MAX_SEATS_PER_BOOKING),
            unitPriceCents: wholeNumber(0, LIMITS.maxPriceCents),
            totalCents: wholeNumber(0, LIMITS.maxPriceCents * MAX_SEATS_PER_BOOKING),
            status: { enum: [...STATUSES] },
            createdAt: { bsonType: 'date' },
            cancelledAt: { bsonType: 'date' },
        },
    },
    $expr: { $eq: ['$totalCents', { $multiply: ['$seats', '$unitPriceCents'] }] },
};

const users = {
    $jsonSchema: {
        bsonType: 'object',
        required: ['email', 'name'],
        properties: {
            email: text(254),
            name: text(100),
            // Accounts created before roles existed have no role and are customers.
            role: { enum: [...ROLES] },
            hash: { bsonType: 'string' },
            salt: { bsonType: 'string' },
            iterations: wholeNumber(1000, 100000000),
        },
    },
};

const VALIDATORS = Object.freeze({ trips, bookings, users });

module.exports = { VALIDATORS };
