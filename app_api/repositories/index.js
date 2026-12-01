'use strict';
const Trip = require('../models/travlr');
const User = require('../models/user');
const Booking = require('../models/booking');
const { createTripRepository } = require('./tripRepository');
const { createUserRepository } = require('./userRepository');
const { createBookingRepository } = require('./bookingRepository');
const { createReportRepository } = require('./reportRepository');

/** The MongoDB-backed repositories used by the running server. */
function createMongoRepositories() {
    return {
        trips: createTripRepository(Trip),
        users: createUserRepository(User),
        bookings: createBookingRepository({ TripModel: Trip, BookingModel: Booking }),
        reports: createReportRepository({ TripModel: Trip, BookingModel: Booking }),
    };
}

module.exports = { createMongoRepositories };
