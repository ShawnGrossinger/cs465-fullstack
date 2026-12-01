'use strict';
/**
 * Reports computed inside MongoDB with aggregation pipelines, so the
 * database does the grouping and summing and only the small results cross
 * the network. All money stays in integer cents until the service formats it.
 */

/** Match confirmed bookings made in [from, to]. */
function confirmedBetween({ from, to } = {}) {
    const match = { status: 'confirmed' };
    const createdAt = {};
    if (from instanceof Date) createdAt.$gte = from;
    if (to instanceof Date) createdAt.$lte = to;
    if (Object.keys(createdAt).length) match.createdAt = createdAt;
    return { $match: match };
}

const PIPELINES = {
    // Revenue, seats, and bookings per trip, highest revenue first, with the
    // trip's name joined in from the trips collection.
    revenueByTrip: (range, limit = 10) => [
        confirmedBetween(range),
        { $group: { _id: '$tripCode', bookings: { $sum: 1 }, seats: { $sum: '$seats' }, revenueCents: { $sum: '$totalCents' } } },
        { $sort: { revenueCents: -1, _id: 1 } },
        { $limit: limit },
        { $lookup: { from: 'trips', localField: '_id', foreignField: 'code', as: 'trip', pipeline: [{ $project: { _id: 0, name: 1 } }] } },
        { $project: { _id: 0, tripCode: '$_id', name: { $ifNull: [{ $first: '$trip.name' }, null] }, bookings: 1, seats: 1, revenueCents: 1 } },
    ],

    // Upcoming trips, fullest first (by share of seats booked). The
    // percentage is rounded by the service, not here: MongoDB's $round rounds
    // halves to even, and the report should round them the usual way.
    occupancy: (now, limit = 10) => [
        { $match: { start: { $gte: now } } },
        { $addFields: { ratio: { $divide: ['$seatsBooked', '$capacity'] } } },
        { $sort: { ratio: -1, start: 1, code: 1 } },
        { $limit: limit },
        { $project: { _id: 0, code: 1, name: 1, start: 1, capacity: 1, seatsBooked: 1 } },
    ],

    // Bookings, seats, and revenue per calendar month (UTC).
    bookingsByMonth: (range) => [
        confirmedBetween(range),
        { $group: {
            _id: { $dateTrunc: { date: '$createdAt', unit: 'month' } },
            bookings: { $sum: 1 }, seats: { $sum: '$seats' }, revenueCents: { $sum: '$totalCents' },
        } },
        { $sort: { _id: 1 } },
        { $project: { _id: 0, month: { $dateToString: { date: '$_id', format: '%Y-%m' } }, bookings: 1, seats: 1, revenueCents: 1 } },
    ],
};

function createReportRepository({ TripModel, BookingModel }) {
    return {
        revenueByTrip: (range) => BookingModel.aggregate(PIPELINES.revenueByTrip(range)),
        occupancy: (now = new Date()) => TripModel.aggregate(PIPELINES.occupancy(now)),
        bookingsByMonth: (range) => BookingModel.aggregate(PIPELINES.bookingsByMonth(range)),
    };
}

module.exports = { createReportRepository, PIPELINES };
