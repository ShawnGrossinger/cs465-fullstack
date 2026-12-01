'use strict';
/**
 * The application's database account can do its job and nothing more.
 *
 * Needs a MongoDB server with authentication enabled and an administrator:
 *   MONGO_ADMIN_URI=mongodb://root:<password>@127.0.0.1:27017/?authSource=admin
 * Skipped when MONGO_ADMIN_URI is not set (the CI workflow runs it in its own job).
 */
const { mongo } = require('../../app_api/db/mongooseSettings');
const { migrate } = require('../../app_api/db/migrations');
const { ensureAppRole, ensureAppUser, APP_USER } = require('../../scripts/create-db-users');

const ADMIN_URI = process.env.MONGO_ADMIN_URI;
const DB_NAME = 'travlr_auth_test';
const APP_PASSWORD = 'ci-only-app-password-0123456789';
const describeWithAuth = ADMIN_URI ? describe : describe.skip;

// See tests/support/db.js: Jest's sandbox needs the os module handed to the driver.
const clientOptions = { serverSelectionTimeoutMS: 5000, runtimeAdapters: { os: require('os') } };
const UNAUTHORIZED = 13;

describeWithAuth('least-privilege application account', () => {
    let adminClient;
    let appClient;
    let appDb;

    beforeAll(async () => {
        adminClient = await new mongo.MongoClient(ADMIN_URI, clientOptions).connect();
        const ownerDb = adminClient.db(DB_NAME);
        await ownerDb.dropDatabase();
        expect((await migrate(ownerDb)).ok).toBe(true); // run as the owner: collections, validators, indexes
        await ensureAppRole(ownerDb);
        await ensureAppUser(ownerDb, { password: APP_PASSWORD });

        const host = new URL(ADMIN_URI).host;
        appClient = await new mongo.MongoClient(
            `mongodb://${APP_USER}:${APP_PASSWORD}@${host}/${DB_NAME}?authSource=${DB_NAME}`, clientOptions
        ).connect();
        appDb = appClient.db(DB_NAME);
    });

    afterAll(async () => {
        await appClient?.close();
        if (adminClient) {
            await adminClient.db(DB_NAME).dropDatabase();
            await adminClient.close();
        }
    });

    const trip = {
        code: 'AUTH000001', name: 'Auth Reef', start: new Date('2027-01-01'), resort: 'Locked Bay', image: 'reef1.jpg',
        description: 'x', nights: 3, days: 4, priceCents: 50000, capacity: 10, seatsBooked: 0, schemaVersion: 2,
    };

    test('can read and write documents in its own collections', async () => {
        const trips = appDb.collection('trips');
        await trips.insertOne({ ...trip });
        await trips.updateOne({ code: 'AUTH000001' }, { $inc: { seatsBooked: 2 } });
        expect((await trips.findOne({ code: 'AUTH000001' })).seatsBooked).toBe(2);
        expect(await trips.countDocuments({})).toBe(1);
        await trips.deleteOne({ code: 'AUTH000001' });
        await appDb.collection('users').insertOne({ name: 'U', email: 'u@travlr.test' });
        await appDb.collection('users').deleteMany({});
    });

    test.each([
        ['drop a collection', (db) => db.collection('trips').drop()],
        ['drop the database', (db) => db.dropDatabase()],
        ['create an index', (db) => db.collection('trips').createIndex({ resort: 1 })],
        ['remove the validator', (db) => db.command({ collMod: 'trips', validator: {} })],
        ['create a collection', (db) => db.createCollection('scratch')],
        ['create a user', (db) => db.command({ createUser: 'intruder', pwd: 'intruder-password-123', roles: ['dbOwner'] })],
        ['grant itself more roles', (db) => db.command({ grantRolesToUser: APP_USER, roles: ['dbOwner'] })],
    ])('cannot %s', async (_label, action) => {
        await expect(action(appDb)).rejects.toMatchObject({ code: UNAUTHORIZED });
    });

    test('cannot read any other database', async () => {
        await expect(appClient.db('admin').collection('system.users').findOne({})).rejects.toMatchObject({ code: UNAUTHORIZED });
        await expect(appClient.db('travlr_other').collection('trips').findOne({})).rejects.toMatchObject({ code: UNAUTHORIZED });
    });

    test('the collection validator still applies to the application account', async () => {
        await expect(appDb.collection('trips').insertOne({ ...trip, code: 'AUTH000002', priceCents: 'free' }))
            .rejects.toMatchObject({ code: 121 });
    });
});
