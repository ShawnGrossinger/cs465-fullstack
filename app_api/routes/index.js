'use strict';
/**
 * API routes. Each route reads as its security and validation pipeline:
 *
 *   rate limit -> authenticate -> requireRole -> validate -> controller
 *
 * Authentication runs before validation so an unauthenticated caller gets a
 * 401 and learns nothing about which fields the endpoint expects.
 */
const path = require('path');
const express = require('express');
const schemas = require('../validation/schemas');
const { validate } = require('../middleware/validate');

const OPENAPI_SPEC = path.join(__dirname, '..', 'openapi.yaml');

function createApiRouter({ tripsController, bookingsController, reportsController, authController, authenticate, requireRole, rateLimiters }) {
    const router = express.Router();
    const adminOnly = [authenticate, requireRole('admin')];
    const tripCode = validate({ params: schemas.tripCodeParams });

    router.post('/login', rateLimiters.login, validate({ body: schemas.login }), authController.login);
    router.post('/register', rateLimiters.register, validate({ body: schemas.register }), authController.register);

    router.route('/trips')
        .get(validate({ query: schemas.listTrips }), tripsController.list)
        .post(...adminOnly, validate({ body: schemas.createTrip }), tripsController.create);

    router.route('/trips/:tripCode')
        .get(tripCode, tripsController.getByCode)
        .put(...adminOnly, validate({ params: schemas.tripCodeParams, body: schemas.updateTrip }), tripsController.update)
        .delete(...adminOnly, tripCode, tripsController.remove);

    // Bookings: any signed-in account. Ownership is checked in the service.
    router.post('/trips/:tripCode/bookings', authenticate,
        validate({ params: schemas.tripCodeParams, body: schemas.createBooking }), bookingsController.create);
    router.get('/bookings/mine', authenticate, bookingsController.listMine);
    const bookingRef = validate({ params: schemas.bookingReferenceParams });
    router.route('/bookings/:reference')
        .get(authenticate, bookingRef, bookingsController.get)
        .delete(authenticate, bookingRef, bookingsController.cancel);

    // Reports: administrators only.
    router.get('/reports/summary', ...adminOnly, validate({ query: schemas.reportRange }), reportsController.summary);

    // Machine-readable API documentation (OpenAPI 3).
    router.get('/openapi.yaml', (req, res) => res.type('application/yaml').sendFile(OPENAPI_SPEC));

    return router;
}

module.exports = { createApiRouter };
