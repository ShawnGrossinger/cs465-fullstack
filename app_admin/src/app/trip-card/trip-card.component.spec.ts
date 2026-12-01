import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';

import { TripCardComponent } from './trip-card.component';
import { adminToken, customerToken, sampleTrip, storageProvider } from '../testing/test-helpers';

describe('TripCardComponent', () => {
  function render(token?: string): ComponentFixture<TripCardComponent> {
    TestBed.configureTestingModule({
      imports: [TripCardComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), storageProvider(token)]
    });
    const fixture = TestBed.createComponent(TripCardComponent);
    fixture.componentInstance.trip = { ...sampleTrip };
    fixture.detectChanges();
    return fixture;
  }

  const editButton = (f: ComponentFixture<TripCardComponent>) =>
    (f.nativeElement as HTMLElement).querySelector('button');

  it('shows the trip details', () => {
    const text = (render().nativeElement as HTMLElement).textContent;
    expect(text).toContain('Gale Reef');
    expect(text).toContain('$799.00');
    expect(text).toContain('4 nights / 5 days');
    expect(text).toContain('18 of 24 seats available');
  });

  it('marks a sold-out trip', () => {
    TestBed.configureTestingModule({
      imports: [TripCardComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), storageProvider()]
    });
    const fixture = TestBed.createComponent(TripCardComponent);
    fixture.componentInstance.trip = { ...sampleTrip, seatsAvailable: 0 };
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Sold out');
  });

  it('hides the Edit button from visitors and customers', () => {
    expect(editButton(render())).toBeNull();
    TestBed.resetTestingModule();
    expect(editButton(render(customerToken()))).toBeNull();
  });

  it('administrators can edit, and the trip code goes in the URL', () => {
    const fixture = render(adminToken());
    const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
    editButton(fixture)!.click();
    expect(navigate).toHaveBeenCalledWith(['edit-trip', 'GALR210214']);
  });
});
