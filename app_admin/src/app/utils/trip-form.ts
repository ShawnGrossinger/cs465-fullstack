import { AbstractControl, FormBuilder, FormGroup, ValidationErrors, ValidatorFn, Validators } from '@angular/forms';

// The same rules the API applies (app_api/validation/schemas.js), checked in
// the browser first so most mistakes are caught before a request is sent.
export const PRICE_PATTERN = /^\d{1,6}(\.\d{1,2})?$/;

/** A trip of N nights lasts N or N + 1 days. */
export const daysMatchNights: ValidatorFn = (group: AbstractControl): ValidationErrors | null => {
  const nights = Number(group.get('nights')?.value);
  const days = Number(group.get('days')?.value);
  if (!Number.isInteger(nights) || !Number.isInteger(days) || group.get('days')?.value === '') {
    return null;
  }
  return days === nights || days === nights + 1 ? null : { daysMismatch: true };
};

/** The trip form used by both the add and edit pages. */
export function buildTripForm(formBuilder: FormBuilder, code = ''): FormGroup {
  return formBuilder.group({
    code: [code, Validators.required],
    name: ['', Validators.required],
    nights: [4, [Validators.required, Validators.min(1), Validators.max(60)]],
    days: [5, [Validators.required, Validators.min(1), Validators.max(61)]],
    start: ['', Validators.required],
    resort: ['', Validators.required],
    perPerson: ['', [Validators.required, Validators.pattern(PRICE_PATTERN)]],
    capacity: [20, [Validators.required, Validators.min(1), Validators.max(500)]],
    image: ['', Validators.required],
    description: ['', Validators.required],
  }, { validators: daysMatchNights });
}
