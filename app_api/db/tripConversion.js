'use strict';
/**
 * Converting a CS 465 trip document (schema version 1, every value a string)
 * into schema version 2. Pure functions, so every rule is unit-tested without
 * a database.
 */
const { parsePriceToCents } = require('../utils/money');
const { LIMITS, SCHEMA_VERSION } = require('../models/travlr');

const DEFAULT_CAPACITY = 20;
const LENGTH_PATTERN = /^\s*(\d{1,2})\s*nights?\s*[/,]\s*(\d{1,2})\s*days?\s*$/i;

/** "4 nights / 5 days" -> { nights: 4, days: 5 }, or null. */
function parseLegacyLength(text) {
    const match = LENGTH_PATTERN.exec(String(text ?? ''));
    if (!match) return null;
    const nights = Number(match[1]);
    const days = Number(match[2]);
    if (nights < 1 || nights > LIMITS.maxNights || days < nights || days > nights + 1) return null;
    return { nights, days };
}

/** "$1,199.00" -> 119900, or null. Currency signs and thousands separators are allowed in old data. */
function parseLegacyPrice(text) {
    if (typeof text === 'number') return parsePriceToCents(text);
    return parsePriceToCents(String(text ?? '').trim().replace(/^\$/, '').replace(/,/g, ''));
}

const isWhole = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const nonEmpty = (s) => typeof s === 'string' && s.trim().length > 0;

/**
 * Work out the update that brings one trip to schema version 2.
 *
 * Returns { ok: true, set, unset } or { ok: false, problems: [...] }. Values
 * that are already typed (from a partly migrated document) are kept.
 */
function convertLegacyTrip(doc, { defaultCapacity = DEFAULT_CAPACITY, now = new Date() } = {}) {
    const problems = [];
    const set = {};

    const code = String(doc.code ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9]{3,20}$/.test(code)) problems.push(`code "${doc.code}" is not 3 to 20 letters or digits`);
    else set.code = code;

    for (const field of ['name', 'resort', 'image', 'description']) {
        if (!nonEmpty(doc[field])) problems.push(`${field} is missing`);
    }

    const start = doc.start instanceof Date ? doc.start : new Date(doc.start);
    if (doc.start == null || Number.isNaN(start.getTime())) problems.push(`start "${doc.start}" is not a date`);
    else set.start = start;

    const priceCents = isWhole(doc.priceCents, 0, LIMITS.maxPriceCents) ? doc.priceCents : parseLegacyPrice(doc.perPerson);
    if (priceCents === null) problems.push(`price "${doc.perPerson}" is not a price`);
    else set.priceCents = priceCents;

    const duration = isWhole(doc.nights, 1, LIMITS.maxNights) && isWhole(doc.days, doc.nights, doc.nights + 1)
        ? { nights: doc.nights, days: doc.days }
        : parseLegacyLength(doc.length);
    if (!duration) problems.push(`length "${doc.length}" is not in the form "4 nights / 5 days"`);
    else Object.assign(set, duration);

    const capacity = isWhole(doc.capacity, 1, LIMITS.maxCapacity) ? doc.capacity : defaultCapacity;
    const seatsBooked = isWhole(doc.seatsBooked, 0, capacity) ? doc.seatsBooked : 0;
    Object.assign(set, { capacity, seatsBooked, schemaVersion: SCHEMA_VERSION, updatedAt: now });
    if (!(doc.createdAt instanceof Date)) {
        set.createdAt = typeof doc._id?.getTimestamp === 'function' ? doc._id.getTimestamp() : now;
    }

    if (problems.length) return { ok: false, problems };

    const unset = {};
    for (const legacy of ['perPerson', 'length']) if (legacy in doc) unset[legacy] = '';
    return { ok: true, set, unset };
}

module.exports = { convertLegacyTrip, parseLegacyLength, parseLegacyPrice, DEFAULT_CAPACITY };
