'use strict';
/**
 * Bring a database up to schema version 2:
 *
 *   1. convert every version 1 trip (string prices and lengths) to typed values
 *   2. check that no two trips share a code
 *   3. attach the collection validators (db/schemaValidators.js)
 *   4. create the indexes (db/indexes.js), dropping the CS 465 ones they replace
 *
 * Every step is idempotent: running the migration again finds nothing to do.
 * With dryRun, nothing is written; the report says what would change.
 * The migration stops before step 3 if any trip could not be converted or
 * any code is duplicated, because those trips would violate the new rules.
 *
 * Uses the MongoDB driver directly (not Mongoose models) so it reads
 * documents exactly as they are stored, whatever schema they follow.
 */
const { convertLegacyTrip } = require('./tripConversion');
const { VALIDATORS } = require('./schemaValidators');
const { INDEXES, LEGACY_INDEXES } = require('./indexes');
const { SCHEMA_VERSION } = require('../models/travlr');

const silent = { log() {} };

async function migrateTrips(db, { dryRun = false, batchSize = 500, log = silent, now = new Date() } = {}) {
    const trips = db.collection('trips');
    const report = { scanned: 0, converted: 0, failed: [] };
    let lastId = null;

    // Walk the unconverted trips in _id order, one batch at a time, so the
    // documents being updated never shift under an open cursor.
    for (;;) {
        const filter = { schemaVersion: { $ne: SCHEMA_VERSION } };
        if (lastId) filter._id = { $gt: lastId };
        const batch = await trips.find(filter).sort({ _id: 1 }).limit(batchSize).toArray();
        if (batch.length === 0) break;
        lastId = batch[batch.length - 1]._id;

        const writes = [];
        for (const doc of batch) {
            report.scanned += 1;
            const result = convertLegacyTrip(doc, { now });
            if (!result.ok) {
                report.failed.push({ _id: String(doc._id), code: doc.code, problems: result.problems });
                continue;
            }
            report.converted += 1;
            const update = { $set: result.set };
            if (Object.keys(result.unset).length) update.$unset = result.unset;
            // The version check makes each write safe to repeat.
            writes.push({ updateOne: { filter: { _id: doc._id, schemaVersion: { $ne: SCHEMA_VERSION } }, update } });
        }
        if (!dryRun && writes.length) await trips.bulkWrite(writes, { ordered: false });
        log.log(`trips: scanned ${report.scanned}, ${dryRun ? 'would convert' : 'converted'} ${report.converted}`);
    }
    return report;
}

/** Trip codes stored more than once (they would block the unique index). */
async function findDuplicateCodes(db) {
    return db.collection('trips').aggregate([
        { $group: { _id: { $toUpper: '$code' }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $sort: { _id: 1 } },
        { $project: { _id: 0, code: '$_id', count: 1 } },
    ]).toArray();
}

async function ensureCollection(db, name) {
    const existing = await db.listCollections({ name }, { nameOnly: true }).toArray();
    if (existing.length === 0) await db.createCollection(name);
}

async function applyValidators(db, { dryRun = false, log = silent } = {}) {
    const applied = [];
    for (const [name, validator] of Object.entries(VALIDATORS)) {
        if (!dryRun) {
            await ensureCollection(db, name);
            await db.command({ collMod: name, validator, validationLevel: 'strict', validationAction: 'error' });
        }
        applied.push(name);
        log.log(`validator: ${name} ${dryRun ? 'would be applied' : 'applied'}`);
    }
    return applied;
}

async function ensureIndexes(db, { dryRun = false, log = silent } = {}) {
    const changes = { dropped: [], created: [] };
    for (const [name, specs] of Object.entries(INDEXES)) {
        if (!dryRun) await ensureCollection(db, name);
        const collection = db.collection(name);
        const existing = dryRun ? await collection.indexes().catch(() => []) : await collection.indexes();
        const existingNames = new Set(existing.map((ix) => ix.name));

        for (const legacy of LEGACY_INDEXES[name] || []) {
            if (!existingNames.has(legacy)) continue;
            if (!dryRun) await collection.dropIndex(legacy);
            changes.dropped.push(`${name}.${legacy}`);
        }
        const missing = specs.filter((spec) => !existingNames.has(spec.name));
        if (missing.length && !dryRun) {
            await collection.createIndexes(missing.map(({ name: ixName, key, unique }) => ({ name: ixName, key, ...(unique ? { unique } : {}) })));
        }
        changes.created.push(...missing.map((spec) => `${name}.${spec.name}`));
    }
    log.log(`indexes: ${dryRun ? 'would drop' : 'dropped'} [${changes.dropped.join(', ')}], ${dryRun ? 'would create' : 'created'} [${changes.created.join(', ')}]`);
    return changes;
}

/**
 * Run the whole migration. Returns a report; report.ok is false if the
 * database still needs manual attention (unconvertible trips or duplicates).
 */
async function migrate(db, { dryRun = false, log = silent, now = new Date() } = {}) {
    const report = { dryRun, ok: true };
    report.trips = await migrateTrips(db, { dryRun, log, now });
    report.duplicateCodes = await findDuplicateCodes(db);

    if (report.trips.failed.length || report.duplicateCodes.length) {
        report.ok = false;
        report.stoppedBefore = 'validators and indexes';
        return report;
    }
    report.validators = await applyValidators(db, { dryRun, log });
    report.indexes = await ensureIndexes(db, { dryRun, log });
    return report;
}

module.exports = { migrate, migrateTrips, findDuplicateCodes, applyValidators, ensureIndexes };
