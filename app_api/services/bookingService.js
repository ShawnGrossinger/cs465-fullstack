'use strict';
/**
 * Booking rules. The seat check and the booking record are made atomic by the
 * repository's transaction; this layer decides who may book and cancel, and
 * turns each outcome into the right error.
 */
const { NotFoundError, ConflictError, UnauthorizedError } = require('../utils/errors');

function createBookingService({ bookingRepository, userRepository, clock = () => new Date() }) {
    // The token says who is calling; the account record says what they may do
    // now (a deleted account cannot book, a demoted admin cannot cancel others).
    async function loadAccount(userId) {
        const account = await userRepository.findById(userId);
        if (!account) throw new UnauthorizedError('Account not found');
        return account;
    }

    const bookingNotFound = (reference) => new NotFoundError(`Booking ${reference} not found`);

    return {
        async book({ userId, tripCode, seats }) {
            const account = await loadAccount(userId);
            const result = await bookingRepository.create({ tripCode, userId: account.id, seats, now: clock() });
            switch (result.status) {
                case 'booked':
                    return result.booking;
                case 'not_found':
                    throw new NotFoundError(`Trip ${tripCode} not found`);
                case 'departed':
                    throw new ConflictError(`Trip ${tripCode} has already started and can no longer be booked`);
                case 'sold_out':
                    throw new ConflictError(result.seatsAvailable > 0
                        ? `Only ${result.seatsAvailable} seat(s) left on trip ${tripCode}`
                        : `Trip ${tripCode} is sold out`);
                default:
                    throw new Error(`unexpected booking result: ${result.status}`);
            }
        },

        async cancel({ userId, reference }) {
            const account = await loadAccount(userId);
            const result = await bookingRepository.cancel({
                reference, userId: account.id, isAdmin: account.role === 'admin', now: clock(),
            });
            if (result.status === 'not_found') throw bookingNotFound(reference);
            if (result.status === 'already_cancelled') throw new ConflictError(`Booking ${reference} is already cancelled`);
            return result.booking;
        },

        async get({ userId, reference }) {
            const account = await loadAccount(userId);
            const booking = await bookingRepository.findByReference({
                reference, userId: account.id, isAdmin: account.role === 'admin',
            });
            if (!booking) throw bookingNotFound(reference);
            return booking;
        },

        async listMine({ userId }) {
            const account = await loadAccount(userId);
            return bookingRepository.listByUser(account.id);
        },
    };
}

module.exports = { createBookingService };
