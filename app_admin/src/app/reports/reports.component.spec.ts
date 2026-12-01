import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { ReportsComponent } from './reports.component';
import { environment } from '../../environments/environment';
import { adminToken, sampleReport, storageProvider } from '../testing/test-helpers';

describe('ReportsComponent', () => {
  const reportUrl = `${environment.apiBaseUrl}/reports/summary`;

  function render() {
    TestBed.configureTestingModule({
      imports: [ReportsComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), storageProvider(adminToken())]
    });
    const fixture = TestBed.createComponent(ReportsComponent);
    fixture.detectChanges();
    return { fixture, http: TestBed.inject(HttpTestingController) };
  }
  const text = (f: ComponentFixture<ReportsComponent>) => (f.nativeElement as HTMLElement).textContent ?? '';

  it('shows totals, revenue by trip, occupancy, and bookings by month', () => {
    const { fixture, http } = render();
    http.expectOne((r) => r.url === reportUrl).flush(sampleReport);
    fixture.detectChanges();

    expect(text(fixture)).toContain('$8,394.00');
    expect(text(fixture)).toContain("Claire's Reef");
    expect(text(fixture)).toContain('3 of 12');
    expect(text(fixture)).toContain('25%');
    expect(text(fixture)).toContain('October 2026');
    const rows = (fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr');
    expect(rows.length).toBe(5);
  });

  it('scales bars to the largest value in each table', () => {
    const { fixture } = render();
    expect(fixture.componentInstance.barWidth('2397.00', ['5997.00', '2397.00'])).toBe(`${(2397 / 5997) * 100}%`);
    expect(fixture.componentInstance.barWidth(0, [0, 0])).toBe('0%');
  });

  it('asks again with a date range', () => {
    const { fixture, http } = render();
    http.expectOne((r) => r.url === reportUrl).flush(sampleReport);
    fixture.componentInstance.applyRange('2026-11-01', '2026-11-30');
    const req = http.expectOne((r) => r.url === reportUrl);
    expect(req.request.params.get('from')).toBe('2026-11-01');
    expect(req.request.params.get('to')).toBe('2026-11-30');
    req.flush({ ...sampleReport, revenueByTrip: [], bookingsByMonth: [] });
    fixture.detectChanges();
    expect(text(fixture)).toContain('No confirmed bookings in this range.');
  });

  it('explains a refusal from the API', () => {
    const { fixture, http } = render();
    http.expectOne((r) => r.url === reportUrl).flush(
      { status: 403, code: 'FORBIDDEN', message: 'You do not have permission to perform this action' },
      { status: 403, statusText: 'Forbidden' });
    fixture.detectChanges();
    expect(text(fixture)).toContain('You do not have permission');
  });
});
