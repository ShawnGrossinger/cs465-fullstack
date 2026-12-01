'use strict';
/**
 * Money is stored as an integer number of cents.
 *
 * Binary floating point cannot represent most decimal prices exactly
 * (0.1 + 0.2 !== 0.3), so prices never pass through a float on their way into
 * the database: "1199.99" is split at the decimal point and rebuilt as the
 * integer 119999. Totals are then exact integer arithmetic.
 */

// Up to 6 whole digits and 2 decimal places: 0.00 to 999,999.99.
const PRICE_PATTERN = /^(\d{1,6})(?:\.(\d{1,2}))?$/;
const MAX_CENTS = 99999999;

/**
 * Convert a price such as "799", "799.5", "799.50", or 799.5 to cents.
 * Returns null if the value is not a valid non-negative price.
 */
function parsePriceToCents(value) {
    let text;
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || value < 0) return null;
        // A number can only be accepted if it has at most two decimal places.
        if (Math.round(value * 100) / 100 !== value) return null;
        text = value.toFixed(2);
    } else if (typeof value === 'string') {
        text = value.trim();
    } else {
        return null;
    }
    const match = PRICE_PATTERN.exec(text);
    if (!match) return null;
    const cents = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
    return cents <= MAX_CENTS ? cents : null;
}

/** 79950 -> "799.50" (no currency symbol, no thousands separators). */
function formatCents(cents) {
    if (!Number.isInteger(cents) || cents < 0) throw new TypeError(`invalid cents value: ${cents}`);
    const whole = Math.floor(cents / 100);
    const fraction = String(cents % 100).padStart(2, '0');
    return `${whole}.${fraction}`;
}

module.exports = { parsePriceToCents, formatCents, PRICE_PATTERN, MAX_CENTS };
