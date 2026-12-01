'use strict';
/**
 * Data-access layer for bookings.
 *
 * Booking seats changes two collections: the trip's seat count goes up and a
 * booking record is written. Both happen inside one multi-document
 * transaction, so either both are saved or neither is. A failure after the
 * seats are taken (for example the booking insert being rejected) rolls the
 * seat count back instead of leaving seats that belong to nobody.
 *
 * Overselling is prevented by the conditional update itself: the trip is
 * updated only if seatsBooked + seats still fits within capacity, and
 * MongoDB applies that check and the increment atomically. When many
 * customers book the last seats at once, conflicting transactions are
 * retried by the driver and re-evaluate the condition.
 *
 * MongoDB transactions need a replica set (a single-node one is enough).
 */
const crypto = require('crypto');
const mongoose = require('../db/mongooseSettings');
const { translateError } = require('./translateError');
const { formatCents } = require('../utils/money');

const { trusted } = mongoose;

// No I, O, 0, or 1, which are easy to misread.
const REFERENCE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomReference() {
    let ref = 'TRV-';
    for (let i = 0; i < 8; i++) ref += REFERENCE_ALPHABET[crypto.randomInt(REFERENCE_ALPHABET.length)];
    return ref;
}

function toApiBooking(doc) {
    const booking = {
        reference: doc.reference,
        tripCode: doc.tripCode,
        seats: doc.seats,
        unitPrice: formatCents(doc.unitPriceCents),
        total: formatCents(doc.totalCents),
        status: doc.status,
        createdAt: doc.createdAt,
    };
    if (doc.cancelledAt) booking.cancelledAt = doc.cancelledAt;
    return booking;
}

function createBookingRepository({ TripModel, BookingModel, connection = mongoose.connection, newReference = randomReference }) {
    async function inTransaction(work) {
        const session = await connection.startSession();
        try {
            let result;
            // withTransaction retries the whole function on transient errors
            // (such as a write conflict with another booking), so the result is
            // recomputed on every attempt.
            await session.withTransaction(async () => {
                result = await work(session);
            });
            return result;
        } finally {
            await session.endSession();
        }
    }

    return {
        /**
         * Returns { status: 'booked', booking } | { status: 'not_found' }
         *       | { status: 'departed' } | { status: 'sold_out', seatsAvailable }
         */
        async create({ tripCode, userId, seats, now = new Date() }) {
            try {
                return await inTransaction(async (session) => {
                    const trip = await TripModel.findOneAndUpdate(
                        {
                            code: String(tripCode),
                            start: trusted({ $gt: now }),
                            $expr: trusted({ $lte: [{ $add: ['$seatsBooked', seats] }, '$capacity'] }),
                        },
                        { $inc: { seatsBooked: seats } },
                        { session, returnDocument: 'after' }
                    ).lean();

                    if (!trip) {
                        const current = await TripModel.findOne({ code: String(tripCode) }, null, { session }).lean();
                        if (!current) return { status: 'not_found' };
                        if (current.start <= now) return { status: 'departed' };
                        return { status: 'sold_out', seatsAvailable: current.capacity - current.seatsBooked };
                    }

                    const [booking] = await BookingModel.create([{
                        reference: newReference(),
                        tripId: trip._id,
                        tripCode: trip.code,
                        userId,
                        seats,
                        unitPriceCents: trip.priceCents,
                        totalCents: trip.priceCents * seats,
                        status: 'confirmed',
                    }], { session });
                    return { status: 'booked', booking: toApiBooking(booking.toObject()) };
                });
            } catch (err) {
                throw translateError(err);
            }
        },

        /**
         * Cancel a confirmed booking and give its seats back, in one transaction.
         * Customers can cancel only their own bookings; an administrator can
         * cancel any. Someone else's booking is reported as not found.
         *
         * Returns { status: 'cancelled', booking } | { status: 'not_found' }
         *       | { status: 'already_cancelled' }
         */
        async cancel({ reference, userId, isAdmin = false, now = new Date() }) {
            const owner = isAdmin ? {} : { userId: String(userId) };
            return inTransaction(async (session) => {
                const booking = await BookingModel.findOneAndUpdate(
                    { reference: String(reference), status: 'confirmed', ...owner },
                    { $set: { status: 'cancelled', cancelledAt: now } },
                    { session, returnDocument: 'after' }
                ).lean();

                if (!booking) {
                    const current = await BookingModel.findOne({ reference: String(reference), ...owner }, null, { session }).lean();
                    return current ? { status: 'already_cancelled' } : { status: 'not_found' };
                }

                await TripModel.updateOne(
                    { _id: booking.tripId },
                    { $inc: { seatsBooked: -booking.seats } },
                    { session }
                );
                return { status: 'cancelled', booking: toApiBooking(booking) };
            });
        },

        /** One booking, if it exists and the caller may see it. */
        async findByReference({ reference, userId, isAdmin = false }) {
            const owner = isAdmin ? {} : { userId: String(userId) };
            const doc = await BookingModel.findOne({ reference: String(reference), ...owner }).lean();
            return doc ? toApiBooking(doc) : null;
        },

        /** A customer's bookings, newest first. */
        async listByUser(userId, { limit = 100 } = {}) {
            const docs = await BookingModel.find({ userId: String(userId) }).sort({ createdAt: -1 }).limit(limit).lean();
            return docs.map(toApiBooking);
        },
    };
}

module.exports = { createBookingRepository, toApiBooking, randomReference, REFERENCE_ALPHABET };
