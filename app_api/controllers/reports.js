'use strict';
const { asyncHandler } = require('./asyncHandler');

function createReportsController(reportService) {
    return {
        // GET /api/reports/summary?from=&to= (administrators only)
        summary: asyncHandler(async (req, res) => {
            res.status(200).json(await reportService.summary(req.validated.query));
        }),
    };
}

module.exports = { createReportsController };
