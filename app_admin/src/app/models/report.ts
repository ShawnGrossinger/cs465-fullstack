// Shape of GET /api/reports/summary (see app_api/services/reportService.js).
export interface ReportTotals {
  bookings: number,
  seats: number,
  revenue: string
}

export interface TripRevenue extends ReportTotals {
  tripCode: string,
  name: string | null
}

export interface TripOccupancy {
  code: string,
  name: string,
  start: string,
  capacity: number,
  seatsBooked: number,
  occupancyPercent: number
}

export interface MonthlyBookings extends ReportTotals {
  month: string // "2026-11"
}

export interface ReportSummary {
  range: { from: string | null, to: string | null },
  totals: ReportTotals,
  revenueByTrip: TripRevenue[],
  occupancy: TripOccupancy[],
  bookingsByMonth: MonthlyBookings[]
}
