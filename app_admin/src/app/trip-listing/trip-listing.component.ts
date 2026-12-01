import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';

import { TripCardComponent } from '../trip-card/trip-card.component';
import { TripDataService } from '../services/trip-data.service';
import { AuthenticationService } from '../services/authentication.service';
import { Trip, TripSort } from '../models/trip';
import { describeApiError } from '../utils/api-error';

@Component({
  selector: 'app-trip-listing',
  standalone: true,
  imports: [CommonModule, TripCardComponent],
  templateUrl: './trip-listing.component.html',
  styleUrl: './trip-listing.component.css'
  // (The component-level TripDataService provider was removed: it created a
  // second copy of a service that is already provided app-wide.)
})
export class TripListingComponent implements OnInit {

  // The list is fetched one page at a time, sorted by the API (and by its
  // indexes), instead of downloading every trip.
  readonly pageSize = 12;
  readonly sortOptions: { value: TripSort, label: string }[] = [
    { value: 'start', label: 'Start date (soonest first)' },
    { value: '-start', label: 'Start date (latest first)' },
    { value: 'price', label: 'Price (lowest first)' },
    { value: '-price', label: 'Price (highest first)' },
    { value: 'name', label: 'Name (A to Z)' },
  ];

  trips: Trip[] = [];
  total = 0;
  page = 1;
  sort: TripSort = 'start';
  message: string = '';
  errorMessage: string = '';

  constructor(
    private tripDataService: TripDataService,
    private router: Router,
    private authenticationService: AuthenticationService
  ) { }

  get pageCount(): number {
    return Math.max(1, Math.ceil(this.total / this.pageSize));
  }

  public addTrip(): void {
    this.router.navigate(['add-trip']);
  }

  // Only administrators see the Add Trip button.
  public isAdmin(): boolean {
    return this.authenticationService.isAdmin();
  }

  public changeSort(sort: string): void {
    this.sort = sort as TripSort;
    this.page = 1;
    this.loadTrips();
  }

  public goToPage(page: number): void {
    if (page < 1 || page > this.pageCount || page === this.page) {
      return;
    }
    this.page = page;
    this.loadTrips();
  }

  private loadTrips(): void {
    this.errorMessage = '';
    this.tripDataService.getTripsPage({ page: this.page, limit: this.pageSize, sort: this.sort })
      .subscribe({
        next: ({ trips, total }) => {
          this.trips = trips;
          this.total = total;
          const first = (this.page - 1) * this.pageSize + 1;
          this.message = total === 0
            ? 'There were no trips retrieved from the database'
            : `Showing trips ${first} to ${first + trips.length - 1} of ${total}.`;
        },
        error: (error: unknown) => {
          this.errorMessage = describeApiError(error);
        }
      });
  }

  ngOnInit(): void {
    this.loadTrips();
  }
}
