'use strict';
/**
 * Trip controllers: translate HTTP to service calls and back. No validation,
 * business rules, or database access lives here any more; errors thrown by
 * the service are forwarded to the central error handler.
 */
const { asyncHandler } = require('./asyncHandler');

function createTripsController(tripService) {
    return {
        // GET /api/trips?resort=&minPrice=&maxPrice=&from=&to=&sort=&page=|after=&limit=
        // The body stays a plain array (as before); paging information travels
        // in headers: X-Total-Count, X-Next-Cursor, and an RFC 8288 Link header.
        list: asyncHandler(async (req, res) => {
            const query = req.validated.query;
            const { items, total, page, limit, next } = await tripService.list(query);
            res.set('X-Total-Count', String(total));
            if (next) res.set('X-Next-Cursor', next);
            const links = page === null
                ? cursorLinks(req, { limit, next })
                : pageLinks(req, { page, limit, total });
            if (links) res.set('Link', links);
            res.status(200).json(items);
        }),

        // GET /api/trips/:tripCode -> one trip object (previously a one-element array)
        getByCode: asyncHandler(async (req, res) => {
            res.status(200).json(await tripService.getByCode(req.validated.params.tripCode));
        }),

        // POST /api/trips -> 201 Created with a Location header
        create: asyncHandler(async (req, res) => {
            const trip = await tripService.create(req.validated.body);
            res.status(201)
                .location(`${req.baseUrl}/trips/${encodeURIComponent(trip.code)}`)
                .json(trip);
        }),

        // PUT /api/trips/:tripCode -> 200 with the updated trip (previously 201 with the old one)
        update: asyncHandler(async (req, res) => {
            const trip = await tripService.update(req.validated.params.tripCode, req.validated.body);
            res.status(200).json(trip);
        }),

        // DELETE /api/trips/:tripCode -> 204 No Content
        remove: asyncHandler(async (req, res) => {
            await tripService.remove(req.validated.params.tripCode);
            res.status(204).end();
        }),
    };
}

// A relative link to this listing with the caller's filters and sort, plus
// the given paging parameters (always appended last, in a fixed order).
function listUrl(req, paging) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(req.query)) {
        if (typeof value === 'string' && !['page', 'after', 'limit'].includes(key)) params.set(key, value);
    }
    for (const [key, value] of Object.entries(paging)) params.set(key, String(value));
    return `<${req.baseUrl}${req.path}?${params}>`;
}

// Page-number links to the neighboring pages.
function pageLinks(req, { page, limit, total }) {
    const lastPage = Math.max(1, Math.ceil(total / limit));
    const url = (p) => listUrl(req, { page: p, limit });
    const links = [];
    if (page > 1) links.push(`${url(1)}; rel="first"`, `${url(page - 1)}; rel="prev"`);
    if (page < lastPage) links.push(`${url(page + 1)}; rel="next"`, `${url(lastPage)}; rel="last"`);
    return links.join(', ');
}

// Cursor links: back to the start, and on to the next page if there is one.
// (Keyset paging only moves forward, so there are no prev or last links.)
function cursorLinks(req, { limit, next }) {
    const links = [`${listUrl(req, { limit })}; rel="first"`];
    if (next) links.push(`${listUrl(req, { after: next, limit })}; rel="next"`);
    return links.join(', ');
}

module.exports = { createTripsController };
