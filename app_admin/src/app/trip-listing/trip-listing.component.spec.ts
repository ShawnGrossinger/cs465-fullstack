import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { TripListingComponent } from './trip-listing.component';
import { environment } from '../../environments/environment';
import { adminToken, customerToken, sampleTrip, storageProvider } from '../testing/test-helpers';

describe('TripListingComponent', () => {
  function render(token?: string) {
    TestBed.configureTestingModule({
      imports: [TripListingComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), storageProvider(token)]
    });
    const fixture = TestBed.createComponent(TripListingComponent);
    fixture.detectChanges();
    return { fixture, http: TestBed.inject(HttpTestingController) };
  }
  const el = (f: ComponentFixture<TripListingComponent>) => f.nativeElement as HTMLElement;
  const tripsUrl = `${environment.apiBaseUrl}/trips`;

  const tripsRequest = (http: HttpTestingController) => http.expectOne((r) => r.url === tripsUrl);

  it('renders a card for each trip on the page and says how many there are', () => {
    const { fixture, http } = render();
    const req = tripsRequest(http);
    expect(req.request.params.get('page')).toBe('1');
    expect(req.request.params.get('limit')).toBe('12');
    expect(req.request.params.get('sort')).toBe('start');
    req.flush([sampleTrip, { ...sampleTrip, code: 'DAWR210315', name: "Dawson's Reef" }], { headers: { 'X-Total-Count': '2' } });
    fixture.detectChanges();
    expect(el(fixture).querySelectorAll('app-trip-card').length).toBe(2);
    expect(fixture.componentInstance.message).toBe('Showing trips 1 to 2 of 2.');
    expect(el(fixture).querySelector('.pagination')).toBeNull(); // one page only
  });

  it('pages through the trips', () => {
    const { fixture, http } = render();
    tripsRequest(http).flush(Array(12).fill(sampleTrip), { headers: { 'X-Total-Count': '30' } });
    fixture.detectChanges();
    expect(el(fixture).querySelector('.pagination')?.textContent).toContain('Page 1 of 3');

    fixture.componentInstance.goToPage(2);
    const req = tripsRequest(http);
    expect(req.request.params.get('page')).toBe('2');
    req.flush(Array(12).fill(sampleTrip), { headers: { 'X-Total-Count': '30' } });
    expect(fixture.componentInstance.message).toBe('Showing trips 13 to 24 of 30.');

    fixture.componentInstance.goToPage(4); // past the last page: no request
    http.expectNone((r) => r.url === tripsUrl);
  });

  it('changing the sort starts again at page 1', () => {
    const { fixture, http } = render();
    tripsRequest(http).flush(Array(12).fill(sampleTrip), { headers: { 'X-Total-Count': '30' } });
    fixture.componentInstance.goToPage(3);
    tripsRequest(http).flush([sampleTrip], { headers: { 'X-Total-Count': '30' } });

    fixture.componentInstance.changeSort('-price');
    const req = tripsRequest(http);
    expect(req.request.params.get('sort')).toBe('-price');
    expect(req.request.params.get('page')).toBe('1');
    req.flush([], { headers: { 'X-Total-Count': '0' } });
  });

  it('shows Add Trip only to administrators', () => {
    let { fixture, http } = render(customerToken());
    tripsRequest(http).flush([]);
    fixture.detectChanges();
    expect(el(fixture).textContent).not.toContain('Add Trip');

    TestBed.resetTestingModule();
    ({ fixture, http } = render(adminToken()));
    tripsRequest(http).flush([]);
    fixture.detectChanges();
    expect(el(fixture).textContent).toContain('Add Trip');
  });

  it('tells the user when the API cannot be reached', () => {
    const { fixture, http } = render();
    tripsRequest(http).error(new ProgressEvent('error'), { status: 0 });
    fixture.detectChanges();
    expect(el(fixture).querySelector('.alert-danger')?.textContent).toContain('Cannot reach the Travlr API');
  });
});
