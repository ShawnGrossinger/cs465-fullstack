# Travlr Getaways — Full Stack Travel Booking Application

A full stack web application built on the **MEAN stack** (MongoDB, Express, Angular, Node.js) for the fictional client Travlr Getaways. The project was developed incrementally across CS 465, from a static customer-facing site through a database-backed REST API to a secured single-page administration application, and then re-engineered in CS 499: [Enhancement One](#cs-499-enhancement-one-software-design-and-engineering) redesigned the application for security and maintainability, and [Enhancement Three](#cs-499-enhancement-three-databases) rebuilt its data tier with typed data, transactional bookings, indexed queries, and reports.

## Overview

The application has three tiers that communicate through a single REST API:

- **Customer-facing website** — a server-rendered Express application using the Handlebars (HBS) templating engine.
- **Administrator single-page application (SPA)** — an Angular application that lets administrators manage trips and read booking reports.
- **REST API and database** — an Express API backed by MongoDB through Mongoose, consumed by both front ends and secured with JSON Web Tokens (JWT) and role-based access control.

## Features

- Server-rendered customer site with reusable Handlebars partials
- RESTful API exposing trip data as JSON, documented in OpenAPI 3 (`app_api/openapi.yaml`, served at `/api/openapi.yaml`)
- Layered API: routes → middleware → controllers → services → repositories
- Role-based access control: only administrators can create, edit, or delete trips
- Request validation on every endpoint and allowlist sanitization of trip descriptions
- PBKDF2-SHA512 password hashing at OWASP's recommended work factor, with automatic upgrade of older hashes
- Rate limiting on login and registration, security headers (helmet, Content Security Policy), CORS allowlist
- Angular admin SPA with an administrator route guard, user-facing error messages, a sorted and paged trip list, and a reports dashboard
- Typed trip data (integer cents, whole-number nights and days, seat capacity) enforced by MongoDB collection validators, with a dry-run migration from the CS 465 format
- Seat bookings written in multi-document transactions, so a trip cannot be oversold
- Filtering, sorting, and pagination of trips, each served by a compound index
- Revenue, occupancy, and monthly booking reports computed by aggregation pipelines
- A least-privilege database account and query-operator injection protection
- Automated tests for the API (Jest, Supertest), the database layer, and the Angular app (Jasmine, Karma), run by GitHub Actions on every push

## Technology Stack

| Tier | Technology |
|------|-----------|
| Database | MongoDB, Mongoose ODM |
| Server | Node.js, Express, Joi (validation), helmet, express-rate-limit, sanitize-html |
| Customer front end | Handlebars (HBS), HTML, CSS |
| Admin front end | Angular (TypeScript), Bootstrap |
| Authentication | JSON Web Tokens, Node `crypto` (PBKDF2) |
| Testing and CI | Jest, Supertest, Jasmine, Karma, GitHub Actions |

## Getting Started

### Prerequisites
- Node.js 20.19+ or 22.12+ (needed to load sanitize-html's HTML parser)
- MongoDB 5.0 or later (7 recommended), running as a **replica set**, because bookings use transactions. A single node is enough:
  ```bash
  mongod --replSet rs0 --dbpath <data-dir>            # or: docker run -d -p 27017:27017 mongo:7 --replSet rs0
  mongosh --eval 'rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "127.0.0.1:27017" }] })'
  ```
  and set `MONGODB_URI=mongodb://127.0.0.1:27017/travlr?replicaSet=rs0` in `.env`.
- Angular CLI (`npm install -g @angular/cli`) for `ng serve`

### Setup
```bash
# 1. Install server dependencies
npm install

# 2. Install admin SPA dependencies
cd app_admin && npm install && cd ..

# 3. Create .env from the template and add a JWT secret (.env is git-ignored)
cp .env.example .env
echo "JWT_SECRET=$(openssl rand -hex 32)" >> .env

# 4. Create the collections, validators, and indexes, and load the sample trips
npm run seed          # runs the migration first; refuses production and databases with bookings

# 5. Create an administrator (you will be prompted for a password)
npm run create-admin -- --email admin@example.com --name "Site Admin"
```

### Running
```bash
# Terminal 1 — Express server (customer site + API) on http://localhost:3000
npm start

# Terminal 2 — Angular admin SPA on http://localhost:4200
cd app_admin && ng serve
```

The server checks its configuration at startup and refuses to start with a missing or short `JWT_SECRET` or a weakened password work factor. All settings are listed in `.env.example`.

### Running the tests
```bash
npm test               # API, customer site, and unit tests — no database needed
npm run test:coverage  # same, with a coverage report
npm run test:db        # migration, validators, transactions, indexes, and reports against MongoDB
                       # (uses MONGO_TEST_URI, default mongodb://127.0.0.1:27017/travlr_test?replicaSet=rs0;
                       #  the database name must end in _test because it is wiped)
npm run explain        # query plans on 100,000 generated trips (see docs/query-plans.md)
cd app_admin && npm test -- --watch=false --browsers=ChromeHeadlessCI   # Angular tests
```

## Project Structure
```
travlr/
├── app.js                 # createApp(): wires the layers and security middleware together
├── bin/www                # entry point: config check, DB connect, start, graceful shutdown
├── app_api/
│   ├── config/            # validated configuration from the environment
│   ├── routes/            # endpoint → middleware pipeline
│   ├── middleware/        # authenticate, requireRole, validate, rate limits, error handler
│   ├── controllers/       # HTTP in / HTTP out only
│   ├── services/          # business rules, passwords, tokens
│   ├── repositories/      # the only code that talks to MongoDB
│   ├── validation/        # Joi request schemas
│   ├── models/            # Mongoose schemas (trips, users, bookings) and the seed script
│   ├── db/                # connection, migration, collection validators, index list, legacy conversion
│   ├── utils/             # error types, sanitizer, structured logger
│   └── openapi.yaml       # API documentation
├── app_server/            # customer website (routes, controllers, HBS views)
├── app_admin/             # Angular admin SPA
├── scripts/               # create-admin, migrate, create-db-users, explain-queries
├── docs/query-plans.md    # measured query plans before and after the indexes
├── tests/                 # api/, site/, unit/, db/, support/
├── .github/workflows/     # CI pipeline
├── public/                # static assets for the customer site
└── data/                  # seed data (trips.json)
```

## CS 499 Enhancement One: Software Design and Engineering

A code review of the CS 465 version found design flaws that were also security vulnerabilities. Each one is listed below with its fix and the tests that keep it fixed.

| Finding in the original | Change | Verified by |
|---|---|---|
| Anyone could call `/api/register` and the token it returned could create, edit, and delete trips (no roles) | `role` on users; trip writes require `admin`, re-checked against the database on every write; registration creates customers only; `npm run create-admin` | `tests/api/accessControl.test.js` |
| Trip descriptions were stored without validation and rendered unescaped (`{{{this.description}}}`), so a script in a description ran on the public travel page | Joi validation strips unknown fields and checks every value; descriptions pass an HTML allowlist when saved **and** when rendered; Content Security Policy | `tests/api/trips.test.js`, `tests/site/travel.test.js` |
| PBKDF2 at 1,000 iterations, synchronous (blocks the event loop), compared with `===` | 220,000 iterations (OWASP), async hashing, `crypto.timingSafeEqual`, per-user work factor with upgrade at next login, equal-time response for unknown accounts | `tests/api/auth.test.js`, `tests/unit/services.test.js` |
| No limit on login attempts | Rate limits on `/login` (failed attempts only) and `/register` | `tests/api/auth.test.js` |
| Controllers mixed HTTP, validation, and queries; inconsistent responses (`err` undefined, 200 + `[]` for a missing trip, 201 + old document on update) | Layered architecture, central error handler with one JSON error shape, correct status codes | `tests/api/trips.test.js`, `tests/api/hardening.test.js` |
| Hard-coded URLs and CORS origin; database connected as a side effect of `require`; shutdown handler never called | Validated config module, explicit connection management, graceful shutdown on SIGINT/SIGTERM | `tests/unit/services.test.js` |
| Admin app: no route guards, trip code passed through `localStorage`, token sent with every request, errors only logged | `adminGuard`, `edit-trip/:tripCode`, token sent only to the API, sign-out on 401, safe `returnUrl`, error messages | `app_admin/src/**/*.spec.ts` |
| No automated tests (the 8 generated Angular specs all failed) | 77 server-side tests, database integration tests, 41 Angular tests, GitHub Actions | CI |
| `npm audit`: 3 critical, 2 high, 2 moderate advisories | Updated dependencies; one moderate advisory remains (see below) | CI audit step |

### Upgrading an existing installation
- **Promote your existing account**, or it will be treated as a customer: `npm run create-admin -- --email you@example.com --promote`
- **Log in again.** Tokens now carry an issuer, audience, and role, so tokens issued by the old version are rejected.
- Passwords created by the old version keep working and are rehashed at the stronger work factor on the next login.
- API changes for any other client: `GET /api/trips/{code}` returns one object (404 if missing); `PUT` returns 200 with the updated trip; `DELETE` returns 204; `POST /api/register` returns 201. See `app_api/openapi.yaml`.

### Known issues and risk decisions
- **hbs (moderate, GHSA-7f5c-rpf4-86p8, no patch exists).** The issue requires request data to reach `res.render()` options. Travlr only renders fixed objects built in its own controllers, so it is not exposed. Replacing the view engine is noted for future work.
- **Angular 19 is past end of support.** `npm audit` in `app_admin` reports high-severity advisories whose fixes exist only in Angular 20+. Most concern features this app does not use (server-side rendering, hydration, i18n), but the right fix is a framework upgrade, planned as follow-up work.
- **sanitize-html is kept at the latest version (2.18.2)** because earlier versions have XSS bypass advisories. Its parser is published only as an ES module, so Node 20.19+/22.12+ is required, and Jest transpiles that one dependency (`tests/support/jest.shared.js`).
- **Tokens are stored in `localStorage`**, as in the original design. The new Content Security Policy and sanitization reduce the XSS risk that makes this dangerous; moving to an HttpOnly cookie would also require CSRF protection and is noted for future work.

## CS 499 Enhancement Three: Databases

The CS 465 data tier stored every value as a string, had no bookings, ran every query as a full collection scan, and connected to MongoDB with no credentials. Each finding is listed with its fix and the tests that keep it fixed.

| Finding in the original | Change | Verified by |
|---|---|---|
| Prices (`"799.00"`) and lengths (`"4 nights / 5 days"`) were strings: no exact totals, no range filters, no validation | `priceCents` (integer cents, parsed without floating point), whole-number `nights` and `days`, `capacity`, `seatsBooked`, timestamps; API keeps exact decimal strings | `tests/unit/dataTypes.test.js`, `tests/api/tripQueries.test.js` |
| Rules lived only in Mongoose, so any other client could write anything | `$jsonSchema` plus `$expr` collection validators (types, ranges, days vs nights, seats vs capacity, booking totals), applied by the migration | `tests/db/migration.db.test.js` (raw driver inserts rejected) |
| No migration path; trip codes not unique | `npm run migrate [-- --dry-run]`: idempotent batch conversion, report of trips it cannot convert, duplicate-code check, then validators and indexes; replaces the old non-unique indexes | `tests/db/migration.db.test.js` |
| No bookings | `bookings` collection; `POST /api/trips/:code/bookings`, `GET /api/bookings/mine`, `GET` and `DELETE /api/bookings/:reference` | `tests/api/bookings.test.js` |
| Nothing kept two writes consistent | Seat count and booking record in one multi-document transaction; conditional increment prevents overselling; cancellation returns seats in a transaction | `tests/db/bookings.db.test.js`: 50 simultaneous requests for 10 seats → exactly 10 bookings; rollback when the insert fails |
| `GET /api/trips` returned every trip, unsorted, by collection scan | Filters (resort, price, dates), sorts (start, price, name), and two kinds of paging: by number (`page`) or by cursor (`after`, keyset paging) with `X-Total-Count`, `X-Next-Cursor`, and `Link`; each sort served by a compound index ending in `_id` | `tests/db/queries.db.test.js` (explain: index scan, no in-memory sort; cursor pages match offset pages and seek instead of skipping); `tests/api/tripCursors.test.js`; [`docs/query-plans.md`](docs/query-plans.md) |
| No reporting | `GET /api/reports/summary` (admin): revenue by trip with `$lookup`, occupancy, bookings by month with `$dateTrunc`; Angular Reports page | `tests/api/reports.test.js`, `tests/db/reports.db.test.js` (pipelines match a reference implementation on random data) |
| Query values could become operators (`?resort[$ne]=x`) | Query strings validated; Mongoose `sanitizeFilter` and `strictQuery`, with deliberate operators marked `trusted()` | `tests/api/tripQueries.test.js`, `tests/db/repositories.db.test.js` |
| No database authentication; the app could do anything | `npm run create-db-users`: `travlrApp` role with only find, insert, update, and remove on its three collections; schema changes belong to the migration account | `tests/db/leastPrivilege.db.test.js` (CI job with authentication enabled) |
| Seed script deleted every trip without asking | Refuses `NODE_ENV=production` and databases with bookings; replaces trips only with `--reset`; validates sample data like the API | `tests/unit/dataTypes.test.js` |

On 100,000 trips, the first page of each listing went from examining all 100,000 documents to examining exactly the 20 it returns, and page 1,500 requested by cursor reads about as many index entries as page 1 instead of walking 30,000 ([full results](docs/query-plans.md)).

### Upgrading an existing installation
1. Start MongoDB as a replica set (see Prerequisites).
2. `npm run migrate -- --dry-run`, fix any trip it cannot convert, then `npm run migrate` (connect as the database owner).
3. `npm run create-db-users` (as an administrator), then point `MONGODB_URI` at `travlr_app`.
4. API clients: trips now take `nights`, `days`, and `capacity` instead of `length`; `GET /api/trips` returns one page (default 20) with the total in `X-Total-Count` and, when another page follows, its cursor in `X-Next-Cursor` (send it back as `after`). See `app_api/openapi.yaml` (version 3.1).

### Known limitations
- **Page numbers still walk.** `page=N` walks every index key before the page it returns (30,000 keys for page 1,500 of 100,000 trips). The admin table keeps page numbers because people jump to a page by number and the screens only show early pages; clients that read deep into a listing should follow `X-Next-Cursor`, which seeks straight to the page. Cursors only move forward.
- **Price range sorted by date** has no dedicated index and reads about 8 entries per result, a deliberate trade-off against another index that every write would maintain.
- **Transactions need a replica set.** A standalone `mongod` can serve trips but not bookings.
- **Mongoose `sanitizeFilter` advisories (2026).** CVE-2026-42334 (`$nor`), CVE-2026-125120 (`countDocuments`), and CVE-2026-125119 (connection-level setting) are fixed in the Mongoose version used here, the setting is global rather than per connection, and `tests/db/repositories.db.test.js` fails if a downgrade reopens them. In December 2026 the CI dependency audit flagged two more, CVE-2026-142595 (internal top-level operators such as `$_internalSchemaXor` carried unsanitized sub-filters) and CVE-2026-142596 (`sanitizeProjection` bypasses); Mongoose was upgraded from 9.12.1 to 9.13.3, which fixes both, and a regression test covers the first. Travlr never takes projections from requests, so the second did not reach it. The API also never relies on `sanitizeFilter` alone: request values are validated and filters are built from typed values.

---

# Project Reflection

## Architecture

This project used two distinct styles of front-end development against the same back end. The customer-facing site is a **server-rendered Express application**: a request hits an Express route, a controller fetches data, and the Handlebars engine compiles a template into complete HTML on the server before sending it to the browser. Very little JavaScript runs on the client, which keeps the first load fast and the pages easy for search engines to index. The administrator side is an **Angular single-page application**. It loads once and then renders everything in the browser, updating the view in place as the user moves between the trip list, the add form, and the edit form; it communicates with the server only by exchanging JSON over the REST API. The SPA delivers a richer, application-like experience at the cost of a heavier initial download and a dependency on client-side JavaScript. JavaScript is the common thread that makes both possible — Node and Express run JavaScript on the server, and Angular is written in TypeScript that compiles to JavaScript in the browser — so the entire stack is built in one language.

The back end uses the **NoSQL MongoDB database** because its document model fits the rest of the stack naturally. MongoDB stores data as flexible, JSON-like documents rather than rows in fixed tables, so a trip is kept as a single self-contained document that maps directly onto a JavaScript object with no translation layer. Because every tier — browser, server, and database — speaks JSON, data flows end to end without conversion. Mongoose sits on top of MongoDB to add the structure and validation that a schema-less store would otherwise lack, and the document model scales horizontally to support the high connection volume the client expects.

## Functionality

**JSON** (JavaScript Object Notation) and **JavaScript** are related but different. JavaScript is a full programming language with logic, functions, and behavior; JSON is only a text-based *data format* for representing structured data. JSON borrows JavaScript's object-literal syntax but is stricter — keys must be quoted strings, only a small set of value types is allowed, and it contains no functions or executable code. That neutrality is exactly why JSON ties the front end and back end together: the API returns trip data as JSON, the browser parses it into JavaScript objects it can render, and Mongoose marshals the same data between JSON documents in MongoDB and JavaScript objects in the server. JSON is the shared contract every tier agrees on.

I refactored code repeatedly to improve structure and reduce duplication. The static HTML site was refactored into an **MVC structure** with routes, controllers, and views, and the repeated page header and footer were pulled into reusable **Handlebars partials**. The hardcoded trip markup was then replaced with a single templated loop driven by JSON data. Later, the database-access code was refactored out of the website into a **separate API application** (`app_api`) so the data layer could serve multiple clients, and the website controller was changed to consume that API over HTTP instead of reading a file. In the Angular app, the trip-rendering markup was refactored out of the listing into a reusable **trip-card component**, the login and register calls were refactored into one shared helper method, and the logic for attaching the security token was centralized in a single **HTTP interceptor** rather than repeated on every API call. The benefit of reusable UI components is that each piece is written and tested once and then used anywhere; the interface stays consistent, a change is made in one place instead of many, and each class stays small and focused on a single responsibility, which makes the whole application easier to maintain and debug.

## Testing

In a full stack application, **methods** are the HTTP verbs — GET to read, POST to create, PUT to update, and DELETE to remove — and each one is mapped to a controller function. **Endpoints** are the URLs the API exposes, such as `/api/trips`, `/api/trips/:tripCode`, `/api/login`, and `/api/register`; each endpoint pairs a URL with the methods it accepts. I tested these from the outside in. First I exercised the endpoints in isolation using Postman and the browser: a GET to `/api/trips` returned the trip list as JSON with a 200 status, a PUT returned a 201, and each change was confirmed both in MongoDB Compass and in the Express server log, which records every request's method and status code. Only after the API was verified did I test the same operations through the Angular interface.

Adding a **security** layer made testing more involved. The write endpoints are protected and require a JSON Web Token presented as a Bearer token, so testing them means first calling `/api/login` to obtain a fresh token and then supplying it on Postman's Authorization tab — and, just as importantly, testing the failure cases: a request with no token, a tampered token, or an expired token must be rejected with a 401. The key lesson is that security has to be enforced on the **server**. The Angular app hides the Add and Edit controls when no one is logged in, but that is only a convenience; the real protection is the authentication middleware on the API, because browser-based rules like CORS do not stop a tool such as Postman or curl. Authentication confirms *who* the caller is, and the server must verify that on every protected request.

## Reflection

This course gave me hands-on experience building and securing a complete full stack application rather than isolated pieces, which is exactly the kind of end-to-end understanding I want as I move toward systems and security engineering roles. I learned to design a REST API around a NoSQL data model, to structure an application with MVC and separation of concerns, and to build a modern front end as an Angular single-page application. The security module was the most valuable to me: implementing JWT authentication, hashing passwords with a per-user salt, protecting routes with middleware, and keeping secrets out of version control connected directly to my interest in security engineering and gave me a concrete, working example to point to. Alongside those, I practiced a disciplined Git workflow, branching for each stage of development and keeping a clean commit history. Together these skills — full stack development, API design, authentication fundamentals, and version control — make me a more well-rounded and marketable candidate as I pursue a software and security engineering career.
