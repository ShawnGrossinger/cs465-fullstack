import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';

import { TripDataService } from '../services/trip-data.service';
import { ReportSummary } from '../models/report';
import { describeApiError } from '../utils/api-error';

/**
 * Administrator dashboard: revenue by trip, occupancy of upcoming trips, and
 * bookings by month. Every number comes from MongoDB aggregation pipelines
 * (GET /api/reports/summary); this component only lays them out.
 */
@Component({
  selector: 'app-reports',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './reports.component.html',
  styleUrl: './reports.component.css'
})
export class ReportsComponent implements OnInit {

  summary?: ReportSummary;
  errorMessage = '';
  loading = false;
  from = '';
  to = '';

  constructor(private tripDataService: TripDataService) { }

  ngOnInit(): void {
    this.load();
  }

  public applyRange(from: string, to: string): void {
    this.from = from;
    this.to = to;
    this.load();
  }

  public clearRange(): void {
    this.applyRange('', '');
  }

  /** Width of a bar, as a percentage of the largest value in its table. */
  public barWidth(value: string | number, values: (string | number)[]): string {
    const max = Math.max(...values.map(Number), 0);
    return max > 0 ? `${(Number(value) / max) * 100}%` : '0%';
  }

  get maxRevenues(): string[] {
    return this.summary?.revenueByTrip.map((row) => row.revenue) ?? [];
  }

  get maxMonthlyRevenues(): string[] {
    return this.summary?.bookingsByMonth.map((row) => row.revenue) ?? [];
  }

  private load(): void {
    this.loading = true;
    this.errorMessage = '';
    this.tripDataService.getReportSummary({ from: this.from || undefined, to: this.to || undefined })
      .subscribe({
        next: (summary) => {
          this.summary = summary;
          this.loading = false;
        },
        error: (error: unknown) => {
          this.errorMessage = describeApiError(error);
          this.loading = false;
        }
      });
  }
}
