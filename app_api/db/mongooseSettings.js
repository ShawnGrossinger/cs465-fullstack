'use strict';
/**
 * Global Mongoose settings, applied once before any model is used.
 *
 * sanitizeFilter: any object in a query filter whose keys start with "$"
 *   (for example { $ne: null } arriving in a request) is wrapped in $eq and
 *   compared as a literal value instead of being run as an operator. Code in
 *   the repositories that really means to use an operator marks it with
 *   mongoose.trusted(), so every operator in a query is a deliberate choice.
 *   This is a second line of defense behind request validation.
 *
 * strictQuery: filter keys that are not in the schema are dropped instead of
 *   being sent to the database.
 */
const mongoose = require('mongoose');

mongoose.set('sanitizeFilter', true);
mongoose.set('strictQuery', true);

module.exports = mongoose;
