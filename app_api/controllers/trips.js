'use strict';
/**
 * Trip controllers: translate HTTP to service calls and back. No validation,
 * business rules, or database access lives here any more; errors thrown by
 * the service are forwarded to the central error handler.
 */
const { asyncHandler } = require('./asyncHandler');

function createTripsController(tripService) {
    return {
        // GET /api/trips?resort=&minPrice=&maxPrice=&from=&to=&sort=&page=&limit=
        // The body stays a plain array (as before); paging information travels
        // in headers: X-Total-Count and an RFC 8288 Link header.
        list: asyncHandler(async (req, res) => {
            const query = req.validated.query;
            const { items, total, page, limit } = await tripService.list(query);
            res.set('X-Total-Count', String(total));
            const links = pageLinks(req, query, { page, limit, total });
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

// Relative links to the neighboring pages, keeping the caller's filters.
function pageLinks(req, query, { page, limit, total }) {
    const lastPage = Math.max(1, Math.ceil(total / limit));
    const url = (p) => {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(req.query)) {
            if (typeof value === 'string' && key !== 'page' && key !== 'limit') params.set(key, value);
        }
        params.set('page', String(p));
        params.set('limit', String(limit));
        return `<${req.baseUrl}${req.path}?${params}>`;
    };
    const links = [];
    if (page > 1) links.push(`${url(1)}; rel="first"`, `${url(page - 1)}; rel="prev"`);
    if (page < lastPage) links.push(`${url(page + 1)}; rel="next"`, `${url(lastPage)}; rel="last"`);
    return links.join(', ');
}

module.exports = { createTripsController };
