#!/usr/bin/env node
'use strict';
/**
 * Create (or update) the application's least-privilege database account.
 *
 *   MONGODB_URI=mongodb://admin:...@host/travlr?authSource=admin \
 *   APP_DB_PASSWORD=... npm run create-db-users
 *
 * The CS 465 application connected without any credentials. This script
 * creates a role, travlrApp, that may only find, insert, update, and remove
 * documents in the three collections the application uses, and a user,
 * travlr_app, that holds only that role. The application cannot drop or
 * create collections, change validators, build indexes, read other
 * databases, or manage users; those jobs belong to the migration account.
 *
 * Then point the application at the new account:
 *   MONGODB_URI=mongodb://travlr_app:<password>@host/travlr?authSource=travlr
 */
const readline = require('readline');
const { loadConfigFromEnvironment } = require('../app_api/config');
const { connect, disconnect, redact } = require('../app_api/db/connection');

const APP_ROLE = 'travlrApp';
const APP_USER = 'travlr_app';
const APP_COLLECTIONS = ['trips', 'users', 'bookings'];
const APP_ACTIONS = ['find', 'insert', 'update', 'remove'];

function appPrivileges(dbName) {
    return APP_COLLECTIONS.map((collection) => ({ resource: { db: dbName, collection }, actions: APP_ACTIONS }));
}

/** Create or update the travlrApp role in the application's database. */
async function ensureAppRole(db) {
    const privileges = appPrivileges(db.databaseName);
    const { roles } = await db.command({ rolesInfo: APP_ROLE });
    if (roles.length) await db.command({ updateRole: APP_ROLE, privileges, roles: [] });
    else await db.command({ createRole: APP_ROLE, privileges, roles: [] });
}

/** Create or update the application user; it holds the travlrApp role and nothing else. */
async function ensureAppUser(db, { username = APP_USER, password }) {
    if (!password || password.length < 16) throw new Error('The application password must be at least 16 characters');
    const roles = [{ role: APP_ROLE, db: db.databaseName }];
    const { users } = await db.command({ usersInfo: username });
    if (users.length) await db.command({ updateUser: username, pwd: password, roles });
    else await db.command({ createUser: username, pwd: password, roles });
}

function promptHidden(question) {
    return new Promise((resolve) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
        rl._writeToOutput = (text) => {
            if (text.includes(question)) rl.output.write(text);
        };
        rl.question(question, (answer) => {
            rl.close();
            process.stdout.write('\n');
            resolve(answer);
        });
    });
}

async function main() {
    const config = loadConfigFromEnvironment();
    const connection = await connect(config.db.uri, { log: () => {}, error: console.error });
    try {
        const db = connection.db;
        const password = process.env.APP_DB_PASSWORD || (await promptHidden(`Password for ${APP_USER} (16+ characters): `));
        await ensureAppRole(db);
        await ensureAppUser(db, { password });
        console.log(`Role ${APP_ROLE} and user ${APP_USER} are ready in database "${db.databaseName}" (${redact(config.db.uri)}).`);
        console.log(`Connect the application with: mongodb://${APP_USER}:<password>@<host>/${db.databaseName}?authSource=${db.databaseName}`);
        return 0;
    } finally {
        await disconnect();
    }
}

if (require.main === module) {
    main()
        .then((code) => process.exit(code))
        .catch((err) => {
            console.error(err.message);
            process.exit(1);
        });
}

module.exports = { ensureAppRole, ensureAppUser, appPrivileges, APP_ROLE, APP_USER, APP_ACTIONS, APP_COLLECTIONS };
