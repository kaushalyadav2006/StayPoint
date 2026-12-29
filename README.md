# StayPoint

[![Node.js](https://img.shields.io/badge/Node.js-22.x-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-Mongoose-47A248?logo=mongodb&logoColor=white)](https://www.mongodb.com/)
[![Razorpay](https://img.shields.io/badge/Payments-Razorpay-0C2451?logo=razorpay&logoColor=white)](https://razorpay.com/)
[![License](https://img.shields.io/badge/License-ISC-blue.svg)](#license)

StayPoint is a full-stack travel accommodation and booking platform built with Node.js, Express 5, MongoDB, and EJS. It features race-condition-safe 15-minute room holds, IST (`Asia/Kolkata`) date-time scheduling with hourly & custom stays, Indian GST tariff slabs, third-party & multi-guest management, a Smart Booking Extension Engine, host calendar blocking, window-gated PIN/QR check-in passes, verified stay reviews, role switching between Guest and Host modes, and Razorpay checkout with webhook reconciliation.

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

### Discovery, Filtering & Responsive UX

- **Real-Time Availability Search**: Filter by location/title (`q`), category, country, guest count, and IST (`Asia/Kolkata`) date-time intervals (`startAt` / `endAt`)
- **Centralized Inventory Engine**: Evaluates half-open `[startAt, endAt)` intervals across confirmed bookings, active 15-minute payment holds, active extension holds, and host-blocked slots (`HostBlock`)
- **Rich Sorting & Price Display**: Sort stays by **Featured**, **Price: Low to High**, **Price: High to Low**, **Top Rated**, **Recently Added**, and **Most Popular** (aggregated from active/confirmed bookings and reviews), plus an opt-in **All-in price with GST** selector button
- **Recently Viewed & Weekend Discovery**: Cross-viewport `Recently viewed` rail (desktop & mobile) with clickable cards, wishlist heart sync, and clear control, alongside a conditional mobile long-stay offer banner and `Stays in [city] this weekend` showcase
- **Adaptive Breakpoints & Dark Mode**:
  - Mobile (`< 768px`): Unified search pill with embedded filter menu, full-screen `Where / When / Who` search overlay, sideways category chips, sticky bottom navigation bar, and wishlist view
  - Tablet (`768px–992px`): Compact navbar search pill with single-row expand overlay, pill category bar with `All` reset, and 3-column listing grid
  - Desktop (`>= 993px`): Hero search bar with sticky header search morph, category bar, Recently Viewed rail, and 3–4 column listing grid
  - Persistent light/dark theme across all views and profile settings
- **Property Galleries & Maps**: Interactive Mapbox location pinning/reverse-geocoding, short slug URLs, Cloudinary multi-image upload (`5`-step listing wizard), and `Sold Out` / multi-night discount badges

### Bookings, Stay Lengths, Co-Guests & Booking for Someone Else

- **Flexible Stay Lengths**: Supports `Standard night` (`2 PM`–`11 AM` IST), `Day use (3h)`, `Day use (6h)`, `Half day (12h)`, and `Custom times` (including same-day and past-midnight validation), alongside live visual availability calendars
- **Room & Guest Capacity**: Enforces per-room guest limits (`totalRooms × maxGuestsPerRoom`) with optional extra child/infant nightly charges (`guestPricing`) and infant exclusions where configured
- **Booking for Someone Else & Self-Overlap Handling**: Allows guests with overlapping stays (or booking for friends/family) to book under another guest's name and phone/email with abuse caps and self-overlap warnings
- **Co-Guest & Lead-Guest Management**: Add or remove guests on confirmed bookings (`/bookings/:id/guests`), request/approve lead-guest changes, and submit early check-in / late check-out timing requests
- **Unified Pricing & Indian Hotel GST Slabs**:
  - Single `priceQuote()` engine shared across search cards, booking estimates, review dialogs, Razorpay orders, email receipts, and PDFs
  - Indian GST tariff slabs: **5% GST** up to ₹7,500 effective nightly rate and **18% GST** above ₹7,500 (or host tax-exempt `0%`)
  - Non-stackable stay discounts (`3+ nights`, `Weekly 7+`, `Monthly 28+`, `Weekday Mon–Thu` taking the single highest eligible discount before GST)

### Smart Booking Extension Engine

- **Zero-Refund Pre-Payment Check**: Validates `[oldEndAt, newEndAt)` under `acquireListingBookingLock` (accounting for confirmed bookings, holds, host blocks, multi-room capacity, and turnover cleaning buffer) before creating any Razorpay order; returns `409 Conflict` if unavailable without affecting the existing stay
- **Atomic 15-Minute Extension Hold (`BookingExtensionHold`)**: Locks extension capacity (`+6 hours`, `+12 hours`, `+1 night`) before Razorpay checkout with automatic background hold expiration cleanup
- **Smart Fallbacks**: Partial-extension suggestions (up to the next check-in minus buffer), multi-room transfer notices, and nearby available stays links preserving `?startAt=...&endAt=...`
- **Concurrency & Idempotency**: Optional MongoDB transactions (`runWithOptionalTransaction`), webhook idempotency, payment-vs-expiry guards, and hold release on failed/cancelled checkout

### Host Dashboard, Account Modes & Settings

- **Unified Account with Guest / Host Modes**: Guests can upgrade via **Become a Host** and switch seamlessly between Guest and Host views (`/profile/switch-mode`)
- **Host Calendar Blocking** (`/host/listings/:id/calendar`): Block full days, date ranges, or hourly slots for `Offline Booking`, `Maintenance`, or `Personal Use`, supporting multi-room partial blocks while guarding against confirmed stays (`409 Conflict`)
- **Host Analytics & Booking Queue** (`/host/bookings`, `/profile/listings`): Monthly and gross revenue, 10% platform commission breakdown, net payouts, occupancy metrics, quick-edit pricing, booking confirm/decline, timing-request approvals, lead-guest handoff decisions, and `Pause all listings`
- **Profile, Security & Account Deletion** (`/profile`): Edit profile/avatar, manage phone number and OTP-verified email changes, update passwords, configure notification and review-anonymization / host-contact privacy toggles, and permanently delete eligible accounts (`utils/accountDeletion.js`)

### Automated Check-in Pass, Verified Reviews & Cancellation Previews

- **Window-Gated Check-in Pass**: Hosts configure arrival instructions, directions, Wi-Fi, parking, gate code, and door code per listing. Confirmed paid bookings unlock a unique **4-digit PIN** and **QR code** strictly inside `[startAt - 24h, endAt)`, visible on `/bookings/:id` and in PDF receipts
- **Brute-Force Protected PIN Verification**: `/bookings/:id/checkin/verify-pin` uses constant-time hash comparison and locks for 15 minutes after 5 failed attempts
- **Cancellation Fee Preview & Policy**: Interactive pre-cancellation breakdown on `/bookings/:id` and `/profile` matching server-side refund math:

| Cancellation timing | Guest refund |
| --- | --- |
| 7+ days before check-in | Full refund (no cancellation fee) |
| 2–6 days before check-in | Stay subtotal minus 10% fee (capped at ₹500) + full GST refund |
| 0–1 days before check-in | 50% of stay subtotal + full GST refund |
| After check-in / no-show | No refund |

- **Verified Stay Reviews**: Guests with completed confirmed paid stays (`endAt <= now`) can post **1 verified review per booking**, displayed with a `Verified` badge (and anonymized as `"StayPoint guest"` when privacy mode is disabled)

### Receipts & Notifications

- **PDFKit Receipts** (`/bookings/:id/receipt`): Official payment & refund receipts, discount line items, GST breakdowns, and embedded Check-in Pass (PIN, vector QR code, and arrival guide when inside the active window)
- **Gmail API Notifications**: Automated transactional emails with PDF attachments for booking confirmations, extensions, host alerts, status updates, and OTP password/email verification

## Technology Stack

| Area | Technologies |
| --- | --- |
| Backend | Node.js 22, Express 5 |
| Database | MongoDB, Mongoose 9 |
| Views & UI | EJS, EJS-Mate, Bootstrap 5, Vanilla JS |
| Authentication | Passport Local, passport-local-mongoose |
| Sessions | express-session, connect-mongo |
| Payments | Razorpay Orders, HMAC-SHA256 verification, Webhooks |
| Images | Cloudinary, Multer |
| Maps | Mapbox SDK |
| Documents | PDFKit (with vector QR matrix rendering) |
| Email | Gmail API over HTTPS |
| Validation | Joi |
| Security | Helmet, express-rate-limit, `crypto.timingSafeEqual` |

## Project Structure

```text
CollegeProject/
├── app.js                                 # Express setup, Helmet/session config, health route, cleanup intervals
├── cloudConfig.js                         # Cloudinary + Multer storage config
├── middleware.js                          # Auth, role/owner guards, Joi validators, rate limiters
├── schema.js                              # Joi validation schemas
├── controllers/
│   ├── bookings.js                        # Availability engine, holds, Razorpay checkout/webhooks, extensions, blocks, PIN verify
│   ├── listings.js                        # Search/filter/sort, listing CRUD, suggestions, recently viewed data
│   ├── reviews.js                         # Verified-stay review listing, creation & deletion
│   └── user.js                            # Auth, OTP recovery, profile/settings, Guest/Host switching, account deletion
├── models/
│   ├── booking.js                         # Bookings, IST intervals, pricing/commission snapshots, guests, check-in PIN hash
│   ├── bookingExtensionHold.js            # Atomic 15-minute extension holds
│   ├── hostBlock.js                       # Host calendar blocks (full-day, range, hourly, partial rooms)
│   ├── listing.js                         # Listings, rooms, per-room guest caps, discounts, checkInGuide, booking locks
│   ├── review.js                          # Verified stay reviews (unique booking index)
│   └── user.js                            # User accounts, Guest/Host role/mode, preferences, OTP fields
├── routes/
│   ├── listing.js                         # Listing, wishlist, quote, and pre-booking payment routes
│   ├── review.js                          # Verified review routes
│   └── user.js                            # Auth, profile, settings, bookings, extensions, PIN verify & host calendar routes
├── scripts/
│   └── cleanupDeletedAccounts.js          # Account deletion cleanup script
├── init/                                  # Database seed and setup scripts
├── utils/
│   ├── accountDeletion.js                 # Deletion eligibility checks & anonymization/cleanup helpers
│   ├── accountMode.js                     # Guest/Host role & mode resolution helpers
│   ├── bookingExtensions.js               # Extension quote calculations, partial fallbacks & hold cleanup
│   ├── bookingPricing.js                  # Shared IST calendar & priceQuote() engine, GST slabs & cancellation math
│   ├── checkInAccess.js                   # Check-in PIN/QR generation, 24h window gating & attempt lockouts
│   ├── ExpressError.js                    # HTTP error wrapper
│   ├── guestManagement.js                 # Per-room capacity, co-guest validation & third-party booking helpers
│   ├── hostEarnings.js                    # Host commission, revenue & occupancy calculations
│   ├── listingMapUrl.js                   # External Google Maps directions URL helper
│   ├── mailer.js                          # Gmail API OAuth email delivery & PDF attachments
│   ├── mobileDestinations.js              # Suggested DB city aggregation for mobile search overlay
│   ├── privacy.js                         # Public review sanitization & contact sharing helpers
│   ├── razorpay.js                        # Razorpay order/refund wrappers & HMAC verification
│   ├── receiptPdf.js                      # PDFKit receipts & vector QR Check-in Pass generation
│   └── wrapAsync.js                       # Async route error wrapper
├── views/
│   ├── includes/                          # Navbar, profile-menu, mobile-search-modal, flash, footer, cancel dialog
│   ├── layouts/                           # Main EJS-Mate boilerplate layout
│   ├── listings/                          # Index, show, new, edit, wishlist, booking review/policy partials
│   ├── users/                             # Profile, bookings, booking-details, host-bookings, host-calendar, auth pages
│   └── legal.ejs                          # Privacy policy & terms pages
├── public/
│   ├── css/                               # Modular page/feature stylesheets: style.css, auth.css, listing-show.css,
│   │                                      # bookings.css, wishlist.css, listing-forms.css, profile.css, legal.css,
│   │                                      # listing-redesign.css, mobile.css, booking-details.css, navbar.css, filter.css, rating.css
│   └── js/                                # booking.js, bookingExtension.js, bookingCancellationPreview.js, filterScroll.js,
│                                          # heroSearch.js, listings.js, mobileSearch.js, profile.js, taxInfo.js, theme.js, visualCalendar.js, etc.
└── tests/
    ├── smoke.test.js                      # Offline unit, pricing, GST, PDF & EJS rendering smoke tests
    ├── concurrency.baseline.js            # Multi-guest concurrency & atomic hold race harness
    ├── extension.test.js                  # Smart Booking Extension Engine integration suite
    ├── features.test.js                   # End-to-end suite (search, blocks, presets, PIN/QR, discounts, reviews, analytics)
    ├── guestManagement.test.js            # Co-guest, lead-guest handoff & capacity tests
    ├── bookingSomeoneElseAndReminders.test.js # Third-party bookings, self-overlap reminders & concurrency suite
    ├── accountDeletion.test.js            # Account deletion eligibility & cleanup tests
    └── settings.test.js                   # Settings, OTP email change, security & preference persistence tests
```

## Getting Started

### Prerequisites

- Node.js 22.x
- npm
- MongoDB Atlas or local MongoDB
- Cloudinary account (for listing & avatar image uploads)
- Mapbox access token
- Razorpay Test API credentials
- Gmail API OAuth credentials (for email delivery)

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
npm run test:extension             # Run Smart Booking Extension Engine integration tests
npm run test:features              # Run core booking, block, preset, PIN/QR, discount & review tests
npm run test:guests                # Run guest management & lead-guest handoff tests
npm run test:someone-else          # Run third-party booking, self-overlap & concurrency tests
npm run test:account               # Run account deletion eligibility & cleanup tests
npm run test:settings              # Run profile settings, security & OTP tests
```

## Main Routes

### Listings & Verified Reviews

| Method | Route | Purpose |
| --- | --- | --- |
| `GET / POST` | `/listings` | Browse/search/sort listings (`q`, `category`, `country`, `sort`, `guests`, `startAt`/`endAt`, `offer`) or create listing |
| `GET` | `/listings/new`, `/listings/:id/edit` | Render 5-step listing creation and edit wizards |
| `GET / PUT / DELETE` | `/listings/:id` | View listing details (visual calendar, presets, reviews), update, or delete |
| `GET / POST` | `/listings/:id/booking-quote` | Live server quote calculation for stay dates/times & guest breakdown |
| `GET` | `/listings/wishlist` | View wishlist page (`localStorage`-synced saved stays) |
| `GET` | `/listings/suggestions` | Location autocomplete suggestions |
| `GET / POST / DELETE` | `/listings/:id/reviews`, `/listings/:id/reviews/:reviewId` | List sanitized reviews, submit verified-stay review, or remove own review |

### Bookings, Extensions, Guests, Check-in & Host Management

| Method | Route | Purpose |
| --- | --- | --- |
| `POST` | `/listings/:id/bookings` | Create fallback booking request |
| `POST` | `/listings/:id/bookings/payment/order` | Acquire 15-minute hold & create Razorpay order |
| `POST` | `/listings/:id/bookings/payment/verify` | Verify Razorpay payment & finalize booking |
| `POST` | `/listings/:id/bookings/payment/failed` | Record payment failure & release hold |
| `GET` | `/bookings`, `/bookings/:id` | Guest trips list & booking details (Arrival Pass PIN/QR, Extensions, Co-guests) |
| `GET` | `/bookings/:id/receipt` | Download PDF receipt (includes PIN/QR & arrival guide when unlocked) |
| `POST` | `/bookings/:id/guests`, `POST / DELETE /bookings/:id/guests/:guestIndex` | Add, edit, or remove co-guests on a booking |
| `POST` | `/bookings/:id/lead-guest/request`, `/bookings/:id/lead-guest/decision` | Request lead-guest change (guest) or approve/decline (host) |
| `POST` | `/bookings/:id/extensions/check` | Pre-payment extension availability check (`+6h`, `+12h`, `+1 night`, partial fallback) |
| `POST` | `/bookings/:id/extensions/hold` | Create 15-minute `BookingExtensionHold` + Razorpay extension order |
| `POST` | `/bookings/:id/extensions/:holdId/verify` | Verify Razorpay extension payment & extend booking transactionally |
| `POST` | `/bookings/:id/extensions/:holdId/fail` | Release failed/abandoned extension hold without altering original stay |
| `POST / PATCH` | `/bookings/:id/cancel` | Cancel eligible booking and trigger Razorpay refund |
| `POST` | `/bookings/:id/checkin/verify-pin` | Host verification of guest 4-digit check-in PIN (attempt-limited) |
| `GET` | `/host/bookings`, `/profile/listings` | Host revenue/occupancy analytics, bookings & property management |
| `POST` | `/host/bookings/:id/confirm`, `/host/bookings/:id/decline` | Confirm or decline unpaid booking requests |
| `POST` | `/host/bookings/:id/timing-request/decision` | Approve or decline guest early check-in / late check-out requests |
| `GET` | `/host/listings/:id/calendar` | Visual host calendar, active blocks, bookings, guide & discount editor |
| `POST` | `/host/listings/:id/blocks` | Create `HostBlock` (`409` if overlapping confirmed stays or active holds) |
| `POST` | `/host/listings/:id/blocks/:blockId/release` | Release an active host calendar block |
| `POST` | `/host/listings/:id/guide` | Update listing check-in guide & access codes |
| `POST` | `/host/listings/:id/settings` | Update `maxGuestsPerRoom`, `totalRooms`, and stay discount percentages |

### Accounts, Profile & Platform Endpoints

| Method | Route | Purpose |
| --- | --- | --- |
| `GET / POST` | `/signup`, `/login`, `/logout` | Account registration, Passport authentication, and session logout |
| `GET / POST` | `/forgot`, `/forgot/request-otp`, `/forgot/verify-otp`, `/reset-password/:token` | OTP-based password recovery |
| `GET / POST` | `/profile`, `/profile/update`, `/profile/avatar` | View dashboard (Guest/Host modes), edit profile, upload/remove avatar |
| `POST` | `/profile/become-host`, `/profile/switch-mode` | Enable hosting on account & switch between Guest and Host modes |
| `POST` | `/profile/settings/*` | Update phone, OTP-verified email change, password & notification/privacy settings |
| `POST` | `/profile/listings/pause`, `/profile/listings/:id/price` | Pause all active listings or quick-update nightly rate |
| `POST / DELETE` | `/profile/account`, `/profile/delete-account` | Permanently delete eligible user account |
| `POST` | `/webhooks/razorpay` | Idempotent Razorpay payment, booking, and extension webhook handler |
| `GET` | `/privacy`, `/terms`, `/health` | Legal pages and MongoDB readiness health check |

## Booking, Hold, and Extension Lifecycle

1. Guest selects dates/times or a quick stay length (`Standard night`, `3h`, `6h`, `12h`, or `Custom times`); live quotes, search cards, and backend validation all run the shared `priceQuote()` and IST centralized inventory logic.
2. Submitting payment acquires a listing lock (`acquireListingBookingLock`), checks `[startAt, endAt)` across confirmed stays, holds, extension holds, and host blocks, and creates a **15-minute hold** before generating a Razorpay order.
3. On Razorpay verification (or webhook reconciliation), availability is re-checked under the lock, the stay is confirmed, commission/net earnings snapshots and encrypted check-in PIN hashes are saved, and confirmation emails + PDF receipts are dispatched.
4. For extensions (`+6 hours`, `+12 hours`, or `+1 night`), availability is checked strictly on `[oldEndAt, newEndAt)` with zero pre-payment charges; unavailable extensions return `409 Conflict` with partial-extension or nearby-stays fallbacks while keeping the original booking untouched.

## Deployment

### Render

- **Runtime:** Node (`22.x`)
- **Build command:** `npm install`
- **Start command:** `npm start`
- **Health check path:** `/health`

Set `NODE_ENV=production` and configure all required environment variables in the Render dashboard. Register `/webhooks/razorpay` in the Razorpay Dashboard using `RAZORPAY_WEBHOOK_SECRET`.

## Testing

- **Offline Smoke Suite (`npm test`)**: Runs `tests/smoke.test.js` without needing a live MongoDB instance or external Razorpay/Gmail calls.
- **Database Integration Suites**: Point `TEST_MONGO_URL` to a MongoDB test database (database name must contain `"test"`) and run any of:

```bash
npm run test:features
npm run test:extension
npm run test:guests
npm run test:someone-else
npm run test:account
npm run test:settings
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
