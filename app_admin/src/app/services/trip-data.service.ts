import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable, map } from 'rxjs';

import { Trip, TripInput, TripPage, TripSort } from '../models/trip';
import { ReportSummary } from '../models/report';
import { User } from '../models/user';
import { AuthResponse } from '../models/auth-response';
import { environment } from '../../environments/environment';

@Injectable({
  providedIn: 'root'
})
export class TripDataService {

  // The API address comes from the environment files instead of being
  // hard-coded here, so a deployment only changes configuration.
  readonly baseUrl = environment.apiBaseUrl;
  private readonly tripsUrl = `${this.baseUrl}/trips`;

  constructor(private http: HttpClient) {}

  // One page of trips. The API returns the page as an array and the total
  // number of matching trips in the X-Total-Count header.
  getTripsPage(options: { page: number, limit: number, sort: TripSort }): Observable<TripPage> {
    const params = new HttpParams()
      .set('page', options.page)
      .set('limit', options.limit)
      .set('sort', options.sort);
    return this.http.get<Trip[]>(this.tripsUrl, { params, observe: 'response' }).pipe(
      map((response) => {
        const trips = response.body ?? [];
        const total = Number(response.headers.get('X-Total-Count'));
        return { trips, total: Number.isFinite(total) && response.headers.has('X-Total-Count') ? total : trips.length };
      })
    );
  }

  addTrip(formData: TripInput): Observable<Trip> {
    return this.http.post<Trip>(this.tripsUrl, formData);
  }

  // The API now returns a single trip object (it used to return an array).
  getTrip(tripCode: string): Observable<Trip> {
    return this.http.get<Trip>(this.tripUrl(tripCode));
  }

  // The trip code is passed separately so the URL never depends on form data.
  updateTrip(tripCode: string, formData: TripInput): Observable<Trip> {
    return this.http.put<Trip>(this.tripUrl(tripCode), formData);
  }

  // The API answers 204 No Content.
  deleteTrip(tripCode: string): Observable<void> {
    return this.http.delete<void>(this.tripUrl(tripCode));
  }

  // Administrator reports; from and to are yyyy-MM-dd dates and both optional.
  getReportSummary(range: { from?: string, to?: string } = {}): Observable<ReportSummary> {
    let params = new HttpParams();
    if (range.from) params = params.set('from', range.from);
    if (range.to) params = params.set('to', range.to);
    return this.http.get<ReportSummary>(`${this.baseUrl}/reports/summary`, { params });
  }

  // Call to our /login endpoint, returns JWT
  login(user: User, passwd: string): Observable<AuthResponse> {
    return this.handleAuthAPICall('login', user, passwd);
  }

  // Call to our /register endpoint, creates user and returns JWT
  register(user: User, passwd: string): Observable<AuthResponse> {
    return this.handleAuthAPICall('register', user, passwd);
  }

  // helper method to process both login and register methods
  handleAuthAPICall(endpoint: string, user: User, passwd: string): Observable<AuthResponse> {
    const formData = {
      name: user.name,
      email: user.email,
      password: passwd
    };
    return this.http.post<AuthResponse>(`${this.baseUrl}/${endpoint}`, formData);
  }

  private tripUrl(tripCode: string): string {
    return `${this.tripsUrl}/${encodeURIComponent(tripCode)}`;
  }
}
