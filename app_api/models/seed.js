#!/usr/bin/env node
'use strict';
/**
 * Load the sample trips in data/trips.json into a development database.
 *
 *   npm run seed                 refuses if the database already has trips
 *   npm run seed -- --reset      replaces the existing trips
 *
 * Safety rules (the CS 465 version deleted every trip without asking):
 *   - never runs when NODE_ENV is production
 *   - never runs against a database that holds bookings, because replacing
 *     trips would leave those bookings pointing at nothing
 *   - replaces existing trips only when --reset is given
 * The sample data is validated with the same schema the API uses, and the
 * database is migrated first so validators and indexes are in place.
 */
const fs = require('fs');
const path = require('path');
const { loadConfigFromEnvironment } = require('../config');
const { connect, disconnect, redact } = require('../db/connection');
const { migrate } = require('../db/migrations');
const schemas = require('../validation/schemas');
const { toStoredTrip } = require('../repositories/tripMapping');
const Trip = require('./travlr');

const SEED_FILE = path.join(__dirname, '..', '..', 'data', 'trips.json');

/** Decide whether seeding may go ahead. Exported for the unit tests. */
function checkSeedAllowed({ env, existingTrips, existingBookings, reset }) {
    if (env === 'production') return 'Refusing to seed: NODE_ENV is production.';
    if (existingBookings > 0) {
        return `Refusing to seed: the database has ${existingBookings} booking(s) that would be left without trips.`;
    }
    if (existingTrips > 0 && !reset) {
        return `The database already has ${existingTrips} trip(s). Run "npm run seed -- --reset" to replace them.`;
    }
    return null;
}

/** Validate the sample trips exactly as POST /api/trips would. */
function loadSeedTrips(file = SEED_FILE) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw.map((trip, i) => {
        const { value, error } = schemas.createTrip.validate(trip, { abortEarly: false, stripUnknown: true });
        if (error) throw new Error(`data/trips.json entry ${i + 1}: ${error.message}`);
        return toStoredTrip(value);
    });
}

async function main(argv) {
    const reset = argv.includes('--reset');
    const config = loadConfigFromEnvironment();
    const trips = loadSeedTrips();

    const connection = await connect(config.db.uri, { log: () => {}, error: console.error });
    try {
        const db = connection.db;
        const refusal = checkSeedAllowed({
            env: config.env,
            existingTrips: await db.collection('trips').countDocuments(),
            existingBookings: await db.collection('bookings').countDocuments(),
            reset,
        });
        if (refusal) {
            console.error(refusal);
            return 1;
        }
        const report = await migrate(db);
        if (!report.ok) {
            console.error('The database needs migrating first: run "npm run migrate -- --dry-run" for details.');
            return 1;
        }
        await Trip.deleteMany({});
        await Trip.insertMany(trips);
        console.log(`Seeded ${trips.length} trips into ${redact(config.db.uri)}`);
        return 0;
    } finally {
        await disconnect();
    }
}

if (require.main === module) {
    main(process.argv.slice(2))
        .then((code) => process.exit(code))
        .catch(async (err) => {
            console.error(`Seeding failed: ${err.message}`);
            await disconnect().catch(() => {});
            process.exit(1);
        });
}

module.exports = { checkSeedAllowed, loadSeedTrips };
