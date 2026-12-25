# StayPoint

[![Node.js](https://img.shields.io/badge/Node.js-22.x-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-Mongoose-47A248?logo=mongodb&logoColor=white)](https://www.mongodb.com/)
[![Razorpay](https://img.shields.io/badge/Payments-Razorpay-0C2451?logo=razorpay&logoColor=white)](https://razorpay.com/)
[![License](https://img.shields.io/badge/License-ISC-blue.svg)](#license)

StayPoint is a full-stack travel accommodation and booking platform built with Node.js, Express, MongoDB, and EJS. It supports race-condition-safe 15-minute room holds, custom & hourly stay durations, Indian GST tariff slabs, a Smart Booking Extension Engine, host calendar blocking, automated check-in PIN/QR passes, verified stay reviews, and Razorpay checkout with webhook reconciliation.

**Live application:** [StayPoint on Render](https://staypoint-3fj2.onrender.com/listings)

## Table of Contents

- [Features](#features)
- [Technology Stack](#technology-stack)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Available Scripts](#available-scripts)
- [Main Routes](#main-routes)
- [Booking, Hold, and Extension Lifecycle](#booking-hold-and-extension-lifecycle)
- [Deployment](#deployment)
- [Testing](#testing)
- [Security](#security)
- [Contributing](#contributing)
- [License](#license)
- [Author](#author)

## Features

### Discovery & Real-Time Availability

- Real-time search availability filtering by dates, check-in/check-out times, guest capacity (`guests <= maxGuests`), category, and country
- Centralized interval capacity engine evaluating half-open `[startAt, endAt)` intervals across confirmed bookings, active 15-minute payment holds, active extension holds, and host-blocked slots (`HostBlock`)
- **Sold Out** badges on listings unavailable for the browse window, plus **Up to N guests** capacity indicators and eligible stay discount badges
- Short, readable listing URLs generated from each property's title
- Interactive Mapbox location pinning, reverse-geocoding, and listing maps
- Cloudinary-hosted multi-image galleries with drag-and-drop photo ordering
- Guest wishlist for saving preferred properties

### Bookings, Quick Stay Presets & Visual Calendar

- **One-Click Stay Presets** on listing pages:
  - **Day Use (6 hours)** (`11:00–17:00`)
  - **Half Day (12 hours)** (`09:00–21:00`)
  - **Standard Night** (`14:00` day 1 to `11:00` day 2)
  - **1.5 Days (36 hours)** (`09:00` day 1 to `21:00` day 2)
- **Visual Availability Calendar** showing available, booked, blocked, temporarily held, and multi-room partial availability slots
- **Unified Pricing & Indian Hotel GST Slabs**:
  - Single quote engine (`priceQuote`) shared across search, checkout review dialog, Razorpay order verification, email receipts, and PDFs
  - Automatic Indian hotel GST slabs on effective nightly tariff (`0%` up to ₹1,000, `5%` up to ₹7,500, `18%` above ₹7,500, or host tax-exempt `0%`)
- **Long-Stay & Weekday Discounts**:
  - Server-side non-stackable discounts (`3+ nights`, `Weekly 7+`, `Monthly 28+`, and `Weekday Mon–Thu` selecting the single highest eligible discount) applied before GST
- **Guest Capacity Enforcement**: Server-side and client-side rejection when requested guests exceed `listing.maxGuests`

### Smart Booking Extension Engine

- **Zero-Refund Pre-Payment Check**: Validates `[oldEndAt, newEndAt)` under `acquireListingBookingLock` (accounting for confirmed stays, active holds, host blocks, multi-room capacity, and turnover cleaning buffer) before creating any Razorpay order; returns `409 Conflict` if sold out without altering the original confirmed stay
- **Atomic 15-Minute Extension Hold (`BookingExtensionHold`)**: Locks capacity before Razorpay order creation, displays a live 15-minute payment countdown, and automatically expires stale holds in background cleanup
- **Smart Fallbacks**:
  - **Partial Extension Suggestion** when full night is unavailable (e.g. extending until next check-in minus buffer)
  - **Multi-Room Support** displaying *"Room change may apply for the extended duration"* when moving across rooms
  - **Nearby Available Stays Redirect** preserving `?startAt=...&endAt=...` when a property is sold out
- **Concurrency & Idempotency**: Database transactions (with standalone fallback via `runWithOptionalTransaction`), webhook idempotency, payment-vs-expiry race protection, and automatic hold release on failed/abandoned checkout

### Host Dashboard, Calendar Blocking & Earnings

- **Host Calendar Blocking** (`/host/listings/:id/calendar`): Block full days, date ranges, or hourly slots for `Offline Booking`, `Maintenance`, or `Personal Use`; supports partial room blocking on multi-room properties and prevents blocking over confirmed bookings or active holds (`409 Conflict`)
- **Host Earnings & Analytics Dashboard** (`/host/bookings`): Monthly revenue, gross revenue, 10% platform commission deduction, net earnings, pending vs. settled payouts, upcoming check-ins/check-outs, and hourly/multi-room **occupancy percentage**
- **Listing Quick Controls**: Quick-edit nightly price, manage capacity & discounts, and review/confirm/decline unpaid booking requests

### Automated Check-in Guide, 4-Digit PIN/QR & Verified Reviews

- **Automated Check-in Guide & Access Pass**: Hosts save arrival instructions, directions, Wi-Fi credentials, parking info, gate code, and smart door code per listing
- **Window-Gated Security**: Each confirmed paid booking receives a unique 4-digit check-in PIN and QR verification SVG unlocked **only** for the authorized guest during `[startAt - 24h, endAt)`; automatically expires on checkout or cancellation
- **Brute-Force Protection**: Host check-in PIN verification (`/bookings/:id/checkin/verify-pin`) uses constant-time hash comparison and locks after 5 invalid attempts for 15 minutes
- **Verified Stay Reviews**: Only guests with a completed, confirmed, paid stay (`endAt <= now`) can submit **1 verified review per booking**, badged with `Verified`

### Cancellation Policy & Refunds

Refund calculations use the pre-GST stay subtotal:

| Cancellation timing | Guest refund |
| --- | --- |
| At least 7 calendar days before check-in | Full paid amount, with no cancellation fee |
| 2–6 calendar days before check-in | 90% of the pre-GST stay subtotal, capped at a ₹500 cancellation fee |
| Less than 2 calendar days before check-in | 50% of the pre-GST stay subtotal |
| After check-in or no-show | No refund |

Paid host cancellations and capacity conflicts receive automatic full refunds. Unpaid pending requests can be declined by the host.

### Receipts & Notifications

- **PDFKit Receipts**: Official payment receipts, cancellation/refund receipts, discount line items, and embedded Check-in Pass (4-digit PIN, vector QR code, and arrival guide when inside the unlock window)
- **Gmail API Notifications**: Automated emails with PDF receipts attached for booking confirmations, host alerts, status updates, and OTP password resets

## Technology Stack

| Area | Technologies |
| --- | --- |
| Backend | Node.js 22, Express 5 |
| Database | MongoDB, Mongoose |
| Views & UI | EJS, EJS-Mate, Bootstrap 5, Vanilla JS |
| Authentication | Passport Local, passport-local-mongoose |
| Sessions | express-session, connect-mongo |
| Payments | Razorpay Orders, HMAC-SHA256 verification, Webhooks |
| Images | Cloudinary, Multer |
| Maps | Mapbox SDK |
| Documents | PDFKit (with vector QR matrix rendering) |
| Email | Gmail API over HTTPS |
| Validation | Joi |
| Security | Helmet, express-rate-limit, timingSafeEqual HMAC checks |

## Project Structure

```text
CollegeProject/
├── app.js                         # Express app, Helmet/session config, health route, cleanup scheduler
├── cloudConfig.js                 # Cloudinary storage setup
├── schema.js                      # Joi schemas for listings, bookings, reviews, discounts & check-in guides
├── middleware.js                  # Auth, host/guest ownership guards, Joi validators, rate limiters
├── controllers/
│   ├── bookings.js                # Centralized availability, holds, Razorpay checkout/webhooks, extensions, calendar blocks, PIN verification
│   ├── listings.js                # Search/availability filtering, CRUD, location suggestions, wishlist
│   ├── reviews.js                 # Verified-stay review creation & deletion
│   └── user.js                    # Signup, login, OTP recovery, profile & host listing dashboard
├── models/
│   ├── booking.js                 # Booking intervals, pricing/discount/commission snapshots, check-in PIN hash, extensions
│   ├── bookingExtensionHold.js    # Atomic 15-minute extension hold records
│   ├── hostBlock.js               # Host calendar blocks (date range, full day, hourly, multi-room)
│   ├── listing.js                 # Property details, rooms, maxGuests, discounts, checkInGuide, booking lock fields
│   ├── review.js                  # Reviews linked to verified bookings (unique booking index)
│   └── user.js                    # User accounts, roles, and wishlist
├── routes/
│   ├── listing.js                 # Listing, pre-booking payment, wishlist routes
│   ├── review.js                  # Verified review routes
│   └── user.js                    # Account, guest bookings, extensions, PIN verify, host calendar/blocks/settings
├── utils/
│   ├── bookingPricing.js          # Single priceQuote() engine, GST slabs, non-stackable discounts, cancellation math
│   ├── bookingExtensions.js       # Extension targets, partial stay suggestions, turnover buffer, hold expiry cleanup
│   ├── checkInAccess.js           # Check-in PIN/QR generation, 24h window gating, brute-force lockout protection
│   ├── hostEarnings.js            # Commission calculation, monthly revenue & hourly/multi-room occupancy analytics
│   ├── razorpay.js                # Razorpay order/refund APIs and HMAC signature/webhook verification
│   ├── receiptPdf.js              # PDF receipt + vector QR Check-in Pass generation
│   ├── mailer.js                  # Gmail API email delivery with PDF attachments
│   ├── accountMode.js             # Guest/host account mode helpers
│   ├── listingMapUrl.js           # Map URL generation
│   ├── ExpressError.js            # HTTP error wrapper
│   └── wrapAsync.js               # Async Express error forwarding
├── views/                         # EJS templates (listings, show, booking-details, host-bookings, host-calendar, profile)
├── public/                        # Client JS (booking.js, visualCalendar.js, bookingExtension.js, heroSearch.js, filterScroll.js), CSS, assets
├── init/                          # Seed and database initialization scripts
└── tests/
    ├── smoke.test.js              # Offline unit, pricing, PDF & EJS smoke tests
    ├── concurrency.baseline.js    # Concurrency race condition & atomic pre-order hold test harness
    ├── extension.test.js          # 18-case Smart Booking Extension Engine integration test suite
    └── features.test.js           # Integration suite for search, blocks, presets, PIN/QR, discounts, reviews & earnings
```

## Getting Started

### Prerequisites

- Node.js 22.x
- npm
- MongoDB Atlas or local MongoDB
- Cloudinary account (for image uploads)
- Mapbox access token
- Razorpay Test API credentials
- Gmail API OAuth credentials (for production email delivery)

### Installation

1. Clone the repository:

```bash
git clone https://github.com/kaushalyadav2006/CollegeProject.git
cd CollegeProject
```

2. Install dependencies:

```bash
npm install
```

3. Create a `.env` file in the project root:

```env
ATLASDB_URL=mongodb+srv://<username>:<password>@<cluster>/<database>
TEST_MONGO_URL=mongodb://127.0.0.1:27017/staypoint_test
SECRET=replace_with_a_long_random_secret
MAP_TOKEN=pk.<your_mapbox_public_token>

CLOUD_NAME=<cloudinary_cloud_name>
CLOUD_API_KEY=<cloudinary_api_key>
CLOUD_API_SECRET=<cloudinary_api_secret>

RAZORPAY_KEY_ID=rzp_test_<id>
RAZORPAY_KEY_SECRET=<razorpay_key_secret>
RAZORPAY_WEBHOOK_SECRET=<razorpay_webhook_secret>

GMAIL_CLIENT_ID=<oauth_client_id>
GMAIL_CLIENT_SECRET=<oauth_client_secret>
GMAIL_REFRESH_TOKEN=<oauth_refresh_token>
EMAIL_FROM=StayPoint Bookings <authorized-sender@gmail.com>

PORT=8080
NODE_ENV=development
```

`MONGO_URI` can be used instead of `ATLASDB_URL`.

4. Start the application:

```bash
npm start
```

The app runs at `http://localhost:8080` (`/` redirects to `/listings`).

## Environment Variables

| Variable | Required | Purpose |
| --- | :---: | --- |
| `ATLASDB_URL` or `MONGO_URI` | Yes | Primary MongoDB connection string |
| `TEST_MONGO_URL` | For DB tests | Test database URI (database name must contain `test`) |
| `SECRET` | Yes | Express session signing and application HMAC secret |
| `MAP_TOKEN` | Yes | Mapbox public access token |
| `CLOUD_NAME`, `CLOUD_API_KEY`, `CLOUD_API_SECRET` | For uploads | Cloudinary image upload credentials |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | For payments | Razorpay order creation, refunds, and signature verification |
| `RAZORPAY_WEBHOOK_SECRET` | For webhooks | Validates incoming `/webhooks/razorpay` events |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `EMAIL_FROM` | For email | Gmail OAuth email delivery |
| `PORT` | No | Server port (defaults to `8080`) |
| `NODE_ENV` | No | Set to `production` when deployed |

Do not commit `.env` or production secrets.

## Available Scripts

```bash
npm start                          # Start the application (node app.js)
npm test                           # Run offline smoke tests (tests/smoke.test.js)
npm run test:concurrency -- 20 10  # Run 20-guest, 10-run concurrency & hold harness
npm run test:extension             # Run all 18 Smart Booking Extension tests
npm run test:features              # Run Task 2 integration tests (search, blocks, presets, PIN/QR, discounts, reviews, analytics)
```

## Main Routes

### Listings & Verified Reviews

| Method | Route | Purpose |
| --- | --- | --- |
| `GET / POST` | `/listings` | Browse/search available listings (by query, category, country, guests, interval) or create listing |
| `GET` | `/listings/new`, `/listings/:slug/edit` | Render listing creation and edit forms |
| `GET / PUT / DELETE` | `/listings/:slug` | View listing details (with visual calendar & presets), update, or delete |
| `GET / POST` | `/listings/wishlist`, `/listings/:id/wishlist` | View or toggle saved stays |
| `GET` | `/listings/suggestions` | Location autocomplete suggestions |
| `POST / DELETE` | `/listings/:id/reviews`, `/listings/:id/reviews/:reviewId` | Submit a verified-stay review or remove own review |

### Bookings, Extensions, Check-in & Host Management

| Method | Route | Purpose |
| --- | --- | --- |
| `POST` | `/listings/:id/bookings` | Create an unpaid booking fallback |
| `POST` | `/listings/:id/bookings/payment/order` | Acquire 15m hold & create Razorpay order |
| `POST` | `/listings/:id/bookings/payment/verify` | Verify Razorpay payment & finalize booking |
| `POST` | `/listings/:id/bookings/payment/failed` | Record failure and release hold |
| `GET` | `/bookings`, `/bookings/:id` | Guest booking list & booking details (including Check-in Pass & Extension panel) |
| `GET` | `/bookings/:id/receipt` | Download PDF receipt (includes PIN/QR & arrival guide when unlocked) |
| `POST` | `/bookings/:id/extensions/check` | Pre-payment extension availability check (`+6h`, `+1 night`, partial fallback) |
| `POST` | `/bookings/:id/extensions/hold` | Create 15-minute `BookingExtensionHold` + Razorpay extension order |
| `POST` | `/bookings/:id/extensions/:holdId/verify` | Verify Razorpay extension payment & extend booking transactionally |
| `POST` | `/bookings/:id/extensions/:holdId/fail` | Release failed/abandoned extension hold without harming original booking |
| `POST / PATCH` | `/bookings/:id/cancel` | Cancel an eligible booking and trigger refund |
| `POST` | `/bookings/:id/checkin/verify-pin` | Host verification of guest 4-digit check-in PIN (rate/attempt-limited) |
| `GET` | `/host/bookings`, `/profile/listings` | Host revenue/occupancy analytics, bookings & property management |
| `POST` | `/host/bookings/:id/confirm`, `/host/bookings/:id/decline` | Confirm or decline unpaid bookings |
| `GET` | `/host/listings/:id/calendar` | Visual host calendar, active blocks, bookings, guide & discount editor |
| `POST` | `/host/listings/:id/blocks` | Create `HostBlock` (`409` if overlapping confirmed bookings or active holds) |
| `POST` | `/host/listings/:id/blocks/:blockId/release` | Release an active host calendar block |
| `POST` | `/host/listings/:id/guide` | Update listing check-in guide & access codes |
| `POST` | `/host/listings/:id/settings` | Update `maxGuests` and stay discount percentages |
| `POST` | `/webhooks/razorpay` | Idempotent Razorpay payment, booking, and extension webhook handler |
| `GET` | `/health` | Application and MongoDB readiness health check |

## Booking, Hold, and Extension Lifecycle

1. Guest selects dates/times or a quick stay preset; search, booking preview, and backend validation all run the same `priceQuote()` and centralized inventory logic.
2. Submitting payment acquires a listing lock (`acquireListingBookingLock`), checks `[startAt, endAt)` across confirmed stays, holds, extension holds, and host blocks, and creates a **15-minute hold** before generating a Razorpay order.
3. On Razorpay verification (or webhook reconciliation), availability is re-checked under the lock, the stay is confirmed, commission/net earnings snapshots and encrypted check-in PIN hashes are saved, and confirmation emails + PDF receipts are sent.
4. For extensions (`+6 hours` or `+1 night`), availability is checked strictly on `[oldEndAt, newEndAt)` with zero pre-payment charges; unavailable extensions return `409 Conflict` with partial-extension or nearby-stays fallbacks while keeping the original booking untouched.

## Deployment

### Render

- **Runtime:** Node (`22.x`)
- **Build command:** `npm install`
- **Start command:** `npm start`
- **Health check path:** `/health`

Set `NODE_ENV=production` and configure all required environment variables in the Render dashboard. Register `/webhooks/razorpay` in the Razorpay Dashboard using `RAZORPAY_WEBHOOK_SECRET`.

## Testing

- **Offline Smoke Suite (`npm test`)**: Runs `tests/smoke.test.js` without needing a live MongoDB instance or external Razorpay/Gmail calls.
- **Database Integration Suites**: Point `TEST_MONGO_URL` to a MongoDB test database (database name must contain `"test"`) and run:

```bash
npm run test:features
npm run test:extension
npm run test:concurrency -- 20 10
```

## Security

- Helmet security headers and strict CSP configuration
- MongoDB-backed sessions (`httpOnly`, `sameSite`, `secure` in production)
- Passport authentication + rate-limited auth and payment routes
- Joi schema validation + server-side price, GST, discount, and guest-capacity enforcement
- Constant-time (`crypto.timingSafeEqual`) verification for Razorpay HMAC signatures and guest check-in PINs
- Window-gated check-in secrets (`[startAt - 24h, endAt)`) and 5-attempt / 15-minute lockout on failed PIN checks
- Secrets loaded strictly from environment variables

## Contributing

1. Fork the repository.
2. Create a focused feature branch.
3. Make your changes and run the relevant tests (`npm test`, `npm run test:features`, `npm run test:extension`).
4. Open a pull request with a clear summary and verification notes.

## License

This project is licensed under the ISC License.

## Author

**Kaushal Yadav**

- GitHub: [@kaushalyadav2006](https://github.com/kaushalyadav2006)
