import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { AddTripComponent } from './add-trip.component';
import { environment } from '../../environments/environment';
import { adminToken, sampleTripForm, storageProvider } from '../testing/test-helpers';

describe('AddTripComponent', () => {
  function render() {
    TestBed.configureTestingModule({
      imports: [AddTripComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), storageProvider(adminToken())]
    });
    const fixture = TestBed.createComponent(AddTripComponent);
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, http: TestBed.inject(HttpTestingController) };
  }

  it('does not call the API while required fields are empty', () => {
    const { component, http } = render();
    component.onSubmit();
    http.expectNone(`${environment.apiBaseUrl}/trips`);
    expect(component.addForm.valid).toBeFalse();
  });

  it('sends typed values: whole numbers for nights, days, and seats', () => {
    const { component, http } = render();
    component.addForm.setValue(sampleTripForm);
    component.onSubmit();
    const req = http.expectOne(`${environment.apiBaseUrl}/trips`);
    expect(req.request.body).toEqual(jasmine.objectContaining({ nights: 4, days: 5, capacity: 24, perPerson: '799.00' }));
    req.flush({});
  });

  it('will not send a trip whose days do not match its nights, or a malformed price', () => {
    const { component, http } = render();
    component.addForm.setValue({ ...sampleTripForm, nights: 4, days: 7 });
    component.onSubmit();
    expect(component.addForm.errors?.['daysMismatch']).toBeTrue();

    component.addForm.setValue({ ...sampleTripForm, perPerson: '799.999' });
    component.onSubmit();
    expect(component.f['perPerson'].errors?.['pattern']).toBeTruthy();
    http.expectNone(`${environment.apiBaseUrl}/trips`);
  });

  it('shows the reason when the API refuses the trip', () => {
    const { fixture, component, http } = render();
    component.addForm.setValue(sampleTripForm);
    component.onSubmit();
    http.expectOne(`${environment.apiBaseUrl}/trips`).flush(
      { status: 409, code: 'CONFLICT', message: 'Trip GALR210214 already exists' },
      { status: 409, statusText: 'Conflict' });
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('.alert-danger')?.textContent)
      .toContain('Trip GALR210214 already exists');
  });
});
