'use strict';
/**
 * Booking controllers. The caller's identity always comes from the verified
 * token (req.auth.sub), never from the request body.
 */
const { asyncHandler } = require('./asyncHandler');

function createBookingsController(bookingService) {
    return {
        // POST /api/trips/:tripCode/bookings { seats } -> 201 with the booking
        create: asyncHandler(async (req, res) => {
            const booking = await bookingService.book({
                userId: req.auth.sub,
                tripCode: req.validated.params.tripCode,
                seats: req.validated.body.seats,
            });
            res.status(201)
                .location(`${req.baseUrl}/bookings/${booking.reference}`)
                .json(booking);
        }),

        // GET /api/bookings/mine
        listMine: asyncHandler(async (req, res) => {
            res.status(200).json(await bookingService.listMine({ userId: req.auth.sub }));
        }),

        // GET /api/bookings/:reference (the owner or an administrator)
        get: asyncHandler(async (req, res) => {
            res.status(200).json(await bookingService.get({ userId: req.auth.sub, reference: req.validated.params.reference }));
        }),

        // DELETE /api/bookings/:reference -> 200 with the cancelled booking
        cancel: asyncHandler(async (req, res) => {
            res.status(200).json(await bookingService.cancel({ userId: req.auth.sub, reference: req.validated.params.reference }));
        }),
    };
}

module.exports = { createBookingsController };
