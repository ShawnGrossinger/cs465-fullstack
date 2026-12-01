'use strict';
/**
 * Shared setup for the database tests (tests/db), which run against a real
 * MongoDB server:
 *
 *   MONGO_TEST_URI=mongodb://127.0.0.1:27017/travlr_test?replicaSet=rs0 npm run test:db
 *
 * Bookings use transactions, which MongoDB allows only on a replica set; a
 * single-node replica set is enough (see the CI workflow for how to start one).
 */
const mongoose = require('../../app_api/db/mongooseSettings');

const TEST_URI = process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27017/travlr_test?replicaSet=rs0';

function databaseName(uri) {
    return new URL(uri).pathname.replace(/^\//, '');
}

async function connectTestDb(uri = TEST_URI) {
    const name = databaseName(uri);
    if (!name.endsWith('_test')) {
        throw new Error(`Refusing to run: database "${name}" does not end in _test (the tests wipe it)`);
    }
    await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 5000,
        // The MongoDB driver used by Mongoose 9 loads the os module with a dynamic import(), which
        // Jest's sandbox cannot run. The failure is swallowed, the handshake goes out
        // without its required "driver" metadata, and the server rejects it with
        // "Missing required sub-document 'driver'". Handing the driver the os module
        // directly avoids the dynamic import. (The app itself runs under plain Node,
        // where the import works, so only the tests need this.)
        runtimeAdapters: { os: require('os') },
    });
    return mongoose.connection.db;
}

/** Empty the application's collections, keeping their validators and indexes. */
async function clearCollections(db) {
    await Promise.all(['trips', 'users', 'bookings'].map((name) => db.collection(name).deleteMany({})));
}

async function dropCollections(db) {
    const existing = await db.listCollections({}, { nameOnly: true }).toArray();
    await Promise.all(existing.map(({ name }) => db.dropCollection(name)));
}

module.exports = { TEST_URI, connectTestDb, clearCollections, dropCollections, mongoose };
