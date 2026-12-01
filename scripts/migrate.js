#!/usr/bin/env node
'use strict';
/**
 * Migrate the database to schema version 2 (see app_api/db/migrations.js).
 *
 *   npm run migrate -- --dry-run   report what would change; write nothing
 *   npm run migrate                convert trips, attach validators, build indexes
 *
 * Connect with an account that may change collections and indexes (the
 * database owner), not the application's least-privilege account.
 * Exits with status 1 if any trip needs manual attention.
 */
const { loadConfigFromEnvironment } = require('../app_api/config');
const { connect, disconnect, redact } = require('../app_api/db/connection');
const { migrate } = require('../app_api/db/migrations');

function parseArgs(argv) {
    const args = { dryRun: false };
    for (const arg of argv) {
        if (arg === '--dry-run') args.dryRun = true;
        else if (arg === '--help' || arg === '-h') args.help = true;
        else throw new Error(`Unknown argument: ${arg}`);
    }
    return args;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log('Usage: npm run migrate [-- --dry-run]');
        return 0;
    }
    const config = loadConfigFromEnvironment();
    const quiet = { log: () => {}, error: console.error };
    const connection = await connect(config.db.uri, quiet);
    console.log(`${args.dryRun ? 'Dry run against' : 'Migrating'} ${redact(config.db.uri)}`);

    try {
        const report = await migrate(connection.db, { dryRun: args.dryRun, log: console });
        for (const failure of report.trips.failed) {
            console.error(`  cannot convert trip ${failure.code ?? failure._id}: ${failure.problems.join('; ')}`);
        }
        for (const dup of report.duplicateCodes) {
            console.error(`  trip code ${dup.code} is used by ${dup.count} trips`);
        }
        if (!report.ok) {
            console.error(`Stopped before ${report.stoppedBefore}. Fix the trips above and run the migration again.`);
            return 1;
        }
        console.log(args.dryRun ? 'Dry run complete; nothing was written.' : 'Migration complete.');
        return 0;
    } finally {
        await disconnect();
    }
}

main()
    .then((code) => process.exit(code))
    .catch((err) => {
        console.error(err.message);
        process.exit(1);
    });
