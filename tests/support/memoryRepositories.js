'use strict';
/**
 * In-memory repositories with the same contracts as the MongoDB ones in
 * app_api/repositories. Because the application receives its repositories as
 * a dependency, the API tests run the real routes, middleware, controllers,
 * and services without needing a database server.
 *
 * They share the MongoDB repositories' mapping functions (toApiTrip,
 * toApiBooking), so the API returns identical shapes either way. Database
 * behavior that only MongoDB can prove (transactions under concurrency,
 * indexes, validators, aggregation) is tested against a real server in
 * tests/db.
 */
const crypto = require('crypto');
const { ConflictError } = require('../../app_api/utils/errors');
const { toApiTrip, toStoredTrip, TRIP_FIELDS } = require('../../app_api/repositories/tripMapping');
const { toApiBooking, randomReference } = require('../../app_api/repositories/bookingRepository');
const { SORT_FIELDS, positionOf } = require('../../app_api/repositories/tripRepository');

const newId = () => crypto.randomBytes(12).toString('hex'); // looks like an ObjectId
const clone = (o) => (o ? structuredClone(o) : null);

/** Sample trips (API format, as in data/trips.json) -> stored documents. */
function toStoredSeed(trip) {
    const stored = toStoredTrip({ capacity: 20, ...trip });
    stored.start = new Date(stored.start);
    const now = new Date();
    return { _id: newId(), ...stored, seatsBooked: 0, createdAt: now, updatedAt: now };
}

function compareBy(sort) {
    const direction = sort.startsWith('-') ? -1 : 1;
    const field = SORT_FIELDS[sort.replace(/^-/, '')];
    return (a, b) => {
        const x = a[field] instanceof Date ? a[field].getTime() : a[field];
        const y = b[field] instanceof Date ? b[field].getTime() : b[field];
        if (x < y) return -direction;
        if (x > y) return direction;
        return a._id < b._id ? -direction : a._id > b._id ? direction : 0;
    };
}

function createMemoryTripRepository(seed = []) {
    const docs = seed.map(toStoredSeed);
    const byCode = (code) => docs.find((t) => t.code === code);

    return {
        docs, // shared with the booking and report repositories
        all: () => docs.map(toApiTrip), // test helper

        async list({ criteria = {}, sort = 'start', skip = 0, limit = 20, after } = {}) {
            const compare = compareBy(sort);
            const matches = docs.filter((t) => (
                (criteria.resort === undefined || t.resort === criteria.resort)
                && (criteria.minPriceCents === undefined || t.priceCents >= criteria.minPriceCents)
                && (criteria.maxPriceCents === undefined || t.priceCents <= criteria.maxPriceCents)
                && (!criteria.from || t.start >= criteria.from)
                && (!criteria.to || t.start <= criteria.to)
            )).sort(compare);
            // Keyset paging: everything strictly after the position, in sort order.
            const field = SORT_FIELDS[sort.replace(/^-/, '')];
            const from = after ? matches.filter((t) => compare(t, { [field]: after.value, _id: after.id }) > 0) : matches.slice(skip);
            const page = from.slice(0, limit);
            const last = page[page.length - 1];
            return {
                items: page.map(toApiTrip),
                total: matches.length,
                next: from.length > limit ? positionOf(last, sort) : null,
            };
        },

        async findByCode(code) {
            const trip = byCode(code);
            return trip ? toApiTrip(trip) : null;
        },

        async create(stored) {
            if (byCode(stored.code)) throw new ConflictError(`Trip ${stored.code} already exists`);
            const now = new Date();
            const trip = { _id: newId(), seatsBooked: 0, createdAt: now, updatedAt: now };
            for (const field of TRIP_FIELDS) if (stored[field] !== undefined) trip[field] = clone(stored[field]);
            trip.start = new Date(trip.start);
            docs.push(trip);
            return toApiTrip(trip);
        },

        async updateByCode(code, changes) {
            const trip = byCode(code);
            if (!trip) return { status: 'not_found' };
            if (changes.capacity !== undefined && changes.capacity < trip.seatsBooked) {
                return { status: 'capacity_below_booked', seatsBooked: trip.seatsBooked };
            }
            for (const field of TRIP_FIELDS) if (changes[field] !== undefined) trip[field] = clone(changes[field]);
            trip.start = new Date(trip.start);
            trip.updatedAt = new Date();
            return { status: 'updated', trip: toApiTrip(trip) };
        },

        async deleteByCode(code) {
            const i = docs.findIndex((t) => t.code === code);
            if (i < 0) return 'not_found';
            if (docs[i].seatsBooked > 0) return 'has_bookings';
            docs.splice(i, 1);
            return 'deleted';
        },
    };
}

function createMemoryBookingRepository(tripRepository, { newReference = randomReference } = {}) {
    const bookings = [];
    const visible = (b, userId, isAdmin) => isAdmin || b.userId === String(userId);

    return {
        docs: bookings, // shared with the report repository
        all: () => bookings.map(toApiBooking), // test helper

        // Single-threaded JavaScript makes this check-and-write atomic, which
        // is what the MongoDB transaction guarantees on a real server.
        async create({ tripCode, userId, seats, now = new Date() }) {
            const trip = tripRepository.docs.find((t) => t.code === tripCode);
            if (!trip) return { status: 'not_found' };
            if (trip.start <= now) return { status: 'departed' };
            if (trip.seatsBooked + seats > trip.capacity) {
                return { status: 'sold_out', seatsAvailable: trip.capacity - trip.seatsBooked };
            }
            trip.seatsBooked += seats;
            const booking = {
                _id: newId(),
                reference: newReference(),
                tripId: trip._id,
                tripCode: trip.code,
                userId: String(userId),
                seats,
                unitPriceCents: trip.priceCents,
                totalCents: trip.priceCents * seats,
                status: 'confirmed',
                createdAt: now,
                updatedAt: now,
            };
            bookings.push(booking);
            return { status: 'booked', booking: toApiBooking(booking) };
        },

        async cancel({ reference, userId, isAdmin = false, now = new Date() }) {
            const booking = bookings.find((b) => b.reference === reference && visible(b, userId, isAdmin));
            if (!booking) return { status: 'not_found' };
            if (booking.status !== 'confirmed') return { status: 'already_cancelled' };
            booking.status = 'cancelled';
            booking.cancelledAt = now;
            const trip = tripRepository.docs.find((t) => t._id === booking.tripId);
            if (trip) trip.seatsBooked -= booking.seats;
            return { status: 'cancelled', booking: toApiBooking(booking) };
        },

        async findByReference({ reference, userId, isAdmin = false }) {
            const booking = bookings.find((b) => b.reference === reference && visible(b, userId, isAdmin));
            return booking ? toApiBooking(booking) : null;
        },

        async listByUser(userId) {
            return bookings
                .filter((b) => b.userId === String(userId))
                .sort((a, b) => b.createdAt - a.createdAt)
                .map(toApiBooking);
        },
    };
}

/** The same reports as reportRepository.js's aggregation pipelines, in JavaScript. */
function createMemoryReportRepository(tripRepository, bookingRepository) {
    const confirmedBetween = ({ from, to } = {}) => bookingRepository.docs.filter((b) => (
        b.status === 'confirmed' && (!from || b.createdAt >= from) && (!to || b.createdAt <= to)
    ));
    const groupBy = (rows, keyOf) => {
        const groups = new Map();
        for (const b of rows) {
            const key = keyOf(b);
            const g = groups.get(key) || { bookings: 0, seats: 0, revenueCents: 0 };
            g.bookings += 1;
            g.seats += b.seats;
            g.revenueCents += b.totalCents;
            groups.set(key, g);
        }
        return [...groups.entries()];
    };

    return {
        async revenueByTrip(range) {
            return groupBy(confirmedBetween(range), (b) => b.tripCode)
                .sort(([codeA, a], [codeB, b]) => b.revenueCents - a.revenueCents || (codeA < codeB ? -1 : 1))
                .slice(0, 10)
                .map(([tripCode, g]) => ({
                    ...g,
                    tripCode,
                    name: tripRepository.docs.find((t) => t.code === tripCode)?.name ?? null,
                }));
        },

        async occupancy(now = new Date()) {
            return tripRepository.docs
                .filter((t) => t.start >= now)
                .sort((a, b) => (b.seatsBooked / b.capacity) - (a.seatsBooked / a.capacity)
                    || a.start - b.start || (a.code < b.code ? -1 : 1))
                .slice(0, 10)
                .map((t) => ({ code: t.code, name: t.name, start: t.start, capacity: t.capacity, seatsBooked: t.seatsBooked }));
        },

        async bookingsByMonth(range) {
            return groupBy(confirmedBetween(range), (b) => b.createdAt.toISOString().slice(0, 7))
                .sort(([a], [b]) => (a < b ? -1 : 1))
                .map(([month, g]) => ({ ...g, month }));
        },
    };
}

function createMemoryUserRepository() {
    const users = [];
    const sameEmail = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
    return {
        all: () => users.map(clone), // test helper
        async findByEmail(email) { return clone(users.find((u) => sameEmail(u.email, email))); },
        async findById(id) { return clone(users.find((u) => u.id === id)); },
        async create(data) {
            if (users.some((u) => sameEmail(u.email, data.email))) {
                throw new ConflictError('An account with that email already exists');
            }
            const user = { id: newId(), role: 'customer', ...data, email: String(data.email).toLowerCase() };
            users.push(user);
            return clone(user);
        },
        async updatePassword(id, { hash, salt, iterations }) {
            const user = users.find((u) => u.id === id);
            if (user) Object.assign(user, { hash, salt, iterations });
        },
        async setRole(id, role) {
            const user = users.find((u) => u.id === id);
            if (user) user.role = role;
        },
        // test helpers: insert a raw record (e.g. a legacy account), delete an account
        insertRaw(record) {
            const user = { id: newId(), ...record };
            users.push(user);
            return clone(user);
        },
        remove(id) {
            const i = users.findIndex((u) => u.id === id);
            if (i >= 0) users.splice(i, 1);
        },
    };
}

/** All four repositories, sharing their data the way the collections do. */
function createMemoryRepositories({ trips = [] } = {}) {
    const tripRepo = createMemoryTripRepository(trips);
    const bookingRepo = createMemoryBookingRepository(tripRepo);
    return {
        trips: tripRepo,
        users: createMemoryUserRepository(),
        bookings: bookingRepo,
        reports: createMemoryReportRepository(tripRepo, bookingRepo),
    };
}

module.exports = {
    createMemoryRepositories,
    createMemoryTripRepository,
    createMemoryUserRepository,
    createMemoryBookingRepository,
    createMemoryReportRepository,
};
