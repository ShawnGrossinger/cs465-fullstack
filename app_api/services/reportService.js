'use strict';
/**
 * Administrator reports: revenue by trip, occupancy of upcoming trips, and
 * bookings by month. The aggregation happens in the database; this layer
 * adds totals and formats integer cents as exact decimal strings.
 */
const { ValidationError } = require('../utils/errors');
const { formatCents } = require('../utils/money');

function withMoney({ revenueCents, ...row }) {
    return { ...row, revenue: formatCents(revenueCents) };
}

function createReportService({ reportRepository, clock = () => new Date() }) {
    return {
        async summary({ from, to } = {}) {
            if (from && to && from > to) {
                throw new ValidationError('Request validation failed', [{ field: 'from', message: 'from must not be later than to' }]);
            }
            const range = { from, to };
            const [revenueByTrip, occupancy, bookingsByMonth] = await Promise.all([
                reportRepository.revenueByTrip(range),
                reportRepository.occupancy(clock()),
                reportRepository.bookingsByMonth(range),
            ]);

            const totals = bookingsByMonth.reduce(
                (sum, month) => ({
                    bookings: sum.bookings + month.bookings,
                    seats: sum.seats + month.seats,
                    revenueCents: sum.revenueCents + month.revenueCents,
                }),
                { bookings: 0, seats: 0, revenueCents: 0 }
            );

            return {
                range: { from: from ?? null, to: to ?? null },
                totals: withMoney(totals),
                revenueByTrip: revenueByTrip.map(withMoney),
                occupancy: occupancy.map((trip) => ({
                    ...trip,
                    // One decimal place, computed from integers: 3 of 24 seats is 12.5.
                    occupancyPercent: Math.round((trip.seatsBooked * 1000) / trip.capacity) / 10,
                })),
                bookingsByMonth: bookingsByMonth.map(withMoney),
            };
        },
    };
}

module.exports = { createReportService };
