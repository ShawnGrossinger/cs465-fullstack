export type TripSort = 'start' | '-start' | 'price' | '-price' | 'name' | '-name';

export interface Trip {
  _id: string,            // Internal primary key in MongoDB
  code: string,
  name: string,
  nights: number,
  days: number,
  length: string,         // Read-only, worked out by the API ("4 nights / 5 days")
  start: Date,
  resort: string,
  perPerson: string,      // Exact decimal string ("799.00"); stored as integer cents
  capacity: number,
  seatsAvailable: number, // Read-only: capacity minus seats booked
  image: string,
  description: string
}

/** The fields the admin forms send when creating or updating a trip. */
export type TripInput = Omit<Trip, '_id' | 'length' | 'seatsAvailable'>;

/** One page of trips and how many trips there are in total. */
export interface TripPage {
  trips: Trip[],
  total: number
}
