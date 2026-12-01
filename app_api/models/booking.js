'use strict';
/**
 * Booking model: one customer's reservation of seats on one trip.
 *
 * The price is copied onto the booking when it is made (unitPriceCents), so a
 * later price change does not rewrite what a customer already agreed to pay,
 * and revenue reports add up exactly what was charged.
 */
const mongoose = require('../db/mongooseSettings');

const STATUSES = Object.freeze(['confirmed', 'cancelled']);
const MAX_SEATS_PER_BOOKING = 10;

const bookingSchema = new mongoose.Schema({
    reference: { type: String, required: true, match: /^TRV-[A-Z2-9]{8}$/ },
    tripId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'trips' },
    tripCode: { type: String, required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'users' },
    seats: { type: Number, required: true, min: 1, max: MAX_SEATS_PER_BOOKING, validate: Number.isInteger },
    unitPriceCents: { type: Number, required: true, min: 0, validate: Number.isInteger },
    totalCents: { type: Number, required: true, min: 0, validate: Number.isInteger },
    status: { type: String, required: true, enum: STATUSES, default: 'confirmed' },
    cancelledAt: { type: Date },
}, {
    timestamps: true,
    autoIndex: false,
    // The collection is created by the migration (with its validator). The
    // application's database account is not allowed to create collections.
    autoCreate: false,
});

const Booking = mongoose.models.bookings || mongoose.model('bookings', bookingSchema);
module.exports = Booking;
module.exports.STATUSES = STATUSES;
module.exports.MAX_SEATS_PER_BOOKING = MAX_SEATS_PER_BOOKING;
