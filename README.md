# StayPoint

[![Node.js](https://img.shields.io/badge/Node.js-22.x-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-Mongoose-47A248?logo=mongodb&logoColor=white)](https://www.mongodb.com/)
[![Razorpay](https://img.shields.io/badge/Payments-Razorpay-0C2451?logo=razorpay&logoColor=white)](https://razorpay.com/)
[![License](https://img.shields.io/badge/License-ISC-blue.svg)](#license)

StayPoint is a full-stack travel accommodation and booking platform built with Node.js, Express, MongoDB, and EJS. Guests can discover stays, manage bookings, and pay securely through Razorpay, while hosts can publish listings, track occupancy, confirm or decline requests, and manage availability.

**Live application:** [StayPoint on Render](https://staypoint-3fj2.onrender.com/listings)

## Table of Contents

- [Features](#features)
- [Technology Stack](#technology-stack)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Available Scripts](#available-scripts)
- [Main Routes](#main-routes)
- [Booking and Refund Flow](#booking-and-refund-flow)
- [Deployment](#deployment)
- [Testing](#testing)
- [Security](#security)
- [Contributing](#contributing)
- [License](#license)
- [Author](#author)

## Features

### Discovery and Listings

- Search and browse accommodations with category, location, and sorting support
- Short, readable listing URLs generated from each property's title
- Interactive Mapbox location selection and listing maps
- Cloudinary-hosted listing images with support for multiple photos and image ordering
- Listing details, descriptions, prices, room capacity, host contacts, and guest reviews
- Guest wishlist for saving preferred properties

### Accounts and Profiles

- Username and password authentication with Passport
- OTP-based password recovery and reset-token support
- Profile details, avatar uploads, preferences, phone, and email settings
- Host account mode for users who publish properties
- Guest and host navigation states from a single account

### Booking Management

- Date, guest count, guest details, and room availability validation
- Pay-first checkout so capacity is checked before a booking is confirmed
- Host booking dashboard with confirmation and decline actions
- Guest booking history, booking details, receipts, and cancellations
- Automatic handling of unavailable inventory after payment
- Protection against duplicate payments and duplicate confirmation emails

### Razorpay Payments

- Razorpay Standard Checkout
- Server-side HMAC-SHA256 payment signature verification
- Razorpay webhook reconciliation with raw-body validation
- Payment failure recording
- Automatic refunds for cancellations, host actions, and capacity conflicts

### Cancellation Policy

Refund calculations use the pre-GST stay subtotal:

| Cancellation timing | Guest refund |
| --- | --- |
| At least 7 calendar days before check-in | Full paid amount, with no cancellation fee |
| 2-6 calendar days before check-in | 90% of the pre-GST stay subtotal, capped at a ₹500 cancellation fee |
| Less than 2 calendar days before check-in | 50% of the pre-GST stay subtotal |
| After check-in or no-show | No refund |

Paid host cancellations and bookings that cannot be accommodated receive a full refund. Unpaid requests can be declined by the host.

### Receipts and Notifications

- PDF payment receipts for confirmed bookings
- PDF cancellation and refund receipts
- Gmail API email delivery for booking, receipt, cancellation, and password recovery notifications
- Offline-safe mail and signature behavior in the smoke test suite

## Technology Stack

| Area | Technologies |
| --- | --- |
| Backend | Node.js 22, Express 5 |
| Database | MongoDB, Mongoose |
| Views | EJS, EJS-Mate, Bootstrap 5 |
| Authentication | Passport Local, passport-local-mongoose |
| Sessions | express-session, connect-mongo |
| Payments | Razorpay SDK and webhooks |
| Images | Cloudinary, Multer |
| Maps | Mapbox SDK |
| Documents | PDFKit |
| Email | Gmail API over HTTPS |
| Validation | Joi |
| Security | Helmet, express-rate-limit, HMAC verification |

## Project Structure

```text
CollegeProject/
├── app.js                 # Server setup, middleware, health route, and database connection
├── cloudConfig.js         # Cloudinary configuration
├── schema.js              # Joi request schemas
├── middleware.js          # Authentication, authorization, validation, and rate limits
├── controllers/
│   ├── bookings.js        # Booking, payment, cancellation, and receipt flows
│   ├── listings.js        # Listing search, CRUD, and wishlist operations
│   ├── reviews.js         # Guest review operations
│   └── user.js            # Accounts, profiles, recovery, and host dashboards
├── models/
│   ├── booking.js         # Booking, payment, and refund data
│   ├── listing.js         # Listing and inventory data
│   ├── review.js          # Listing review data
│   └── user.js            # User account data
├── routes/
│   ├── listing.js         # Listing, booking, and payment endpoints
│   ├── review.js          # Review endpoints
│   └── user.js           # Account and host/guest dashboard endpoints
├── utils/
│   ├── bookingPricing.js  # GST and cancellation calculations
│   ├── razorpay.js        # Razorpay orders and verification
│   ├── receiptPdf.js      # PDF receipt generation
│   ├── mailer.js          # Gmail API email delivery
│   ├── listingMapUrl.js   # Map URL generation
│   └── wrapAsync.js       # Async route error forwarding
├── views/                 # EJS layouts and page templates
├── public/                # Browser JavaScript, CSS, and logo assets
├── init/                  # Database seed and initialization utilities
└── tests/smoke.test.js     # Offline smoke and behavior checks
```

## Getting Started

### Prerequisites

- Node.js 22.x
- npm
- MongoDB Atlas or a local MongoDB deployment
- A Cloudinary account
- A Mapbox access token
- Razorpay Test API credentials
- Gmail API OAuth credentials for production email delivery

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

`MONGO_URI` can be used instead of `ATLASDB_URL`; the application accepts either name.

4. Start the application:

```bash
npm start
```

The application will be available at `http://localhost:8080`. The `/` route redirects to `/listings`.

## Environment Variables

| Variable | Required | Purpose |
| --- | :---: | --- |
| `ATLASDB_URL` or `MONGO_URI` | Yes | MongoDB connection string |
| `SECRET` | Yes | Express session signing and application HMAC secret |
| `MAP_TOKEN` | Yes | Mapbox public token |
| `CLOUD_NAME` | For uploads | Cloudinary cloud name |
| `CLOUD_API_KEY` | For uploads | Cloudinary API key |
| `CLOUD_API_SECRET` | For uploads | Cloudinary API secret |
| `RAZORPAY_KEY_ID` | For payments | Razorpay API key ID |
| `RAZORPAY_KEY_SECRET` | For payments | Razorpay API key secret |
| `RAZORPAY_WEBHOOK_SECRET` | For webhooks | Secret used to validate Razorpay webhook signatures |
| `GMAIL_CLIENT_ID` | For email | Google OAuth client ID |
| `GMAIL_CLIENT_SECRET` | For email | Google OAuth client secret |
| `GMAIL_REFRESH_TOKEN` | For email | Authorized Gmail account refresh token |
| `EMAIL_FROM` | For email | Sender name and authorized Gmail address |
| `PORT` | No | Server port; defaults to `8080` |
| `NODE_ENV` | No | Set to `production` when deployed |

Do not commit `.env` or production credentials. Google OAuth apps in Testing status may have refresh tokens that expire after 7 days.

## Available Scripts

```bash
npm start  # Start the application with node app.js
npm test   # Run the offline smoke test suite
```

## Main Routes

### Listings and Reviews

| Method | Route | Purpose |
| --- | --- | --- |
| `GET /POST` | `/listings` | Browse or create listings |
| `GET /listings/new` | `/listings/new` | Host listing form |
| `GET /PUT /DELETE` | `/listings/:slug` | View, update, or remove a listing |
| `GET` | `/listings/:slug/edit` | Edit a listing |
| `GET /POST` | `/listings/wishlist`, `/listings/:id/wishlist` | View or update wishlist |
| `GET` | `/listings/suggestions` | Location suggestions |
| `POST /DELETE` | `/listings/:id/reviews`, `/listings/:id/reviews/:reviewId` | Add or remove reviews |

### Accounts

| Method | Route | Purpose |
| --- | --- | --- |
| `GET /POST` | `/signup`, `/login` | Create or authenticate an account |
| `GET` | `/logout` | Sign out |
| `GET /POST` | `/forgot`, `/forgot/request-otp`, `/forgot/verify-otp` | Recover an account |
| `GET /POST` | `/reset-password/:token` | Reset an account password |
| `GET /POST /DELETE` | `/profile`, `/profile/*`, `/profile/avatar` | Update profile and account settings |

### Bookings and Payments

| Method | Route | Purpose |
| --- | --- | --- |
| `POST` | `/listings/:id/bookings` | Create an unpaid booking fallback |
| `POST` | `/listings/:id/bookings/payment/order` | Create a Razorpay pre-booking order |
| `POST` | `/listings/:id/bookings/payment/verify` | Verify and confirm payment |
| `POST` | `/listings/:id/bookings/payment/failed` | Record a payment failure |
| `GET` | `/bookings`, `/bookings/:id` | View guest bookings and booking details |
| `GET` | `/bookings/:id/receipt` | Download a PDF payment receipt |
| `POST /PATCH` | `/bookings/:id/cancel` | Cancel an eligible booking |
| `GET` | `/host/bookings`, `/profile/listings` | View host activity and listings |
| `POST` | `/host/bookings/:id/confirm`, `/host/bookings/:id/decline` | Confirm or decline a booking |
| `POST` | `/webhooks/razorpay` | Receive and validate Razorpay webhooks |
| `GET` | `/health` | Check application and database health |

## Booking and Refund Flow

1. A guest selects dates, guest details, and the number of rooms.
2. The server validates the stay and calculates the subtotal and 18% GST.
3. A Razorpay order is created and presented through checkout.
4. Razorpay payment is verified server-side using HMAC-SHA256.
5. Room capacity is checked again before final confirmation.
6. If capacity is available, the booking is confirmed and guests and hosts receive notifications.
7. If capacity is unavailable, the payment is refunded automatically.
8. Cancellations calculate the policy fee, refund the remaining amount, and generate a PDF receipt.

## Deployment

### Render

Use these settings for a Render Web Service:

- **Runtime:** Node
- **Build command:** `npm install`
- **Start command:** `npm start`
- **Health check path:** `/health`
- **Node version:** `22.x`

Add all required environment variables in the Render dashboard. Set `NODE_ENV=production` so secure session cookies are enabled and the application trusts the proxy configuration.

The deployment also needs Razorpay webhook configuration:

1. Register `/webhooks/razorpay` as the webhook endpoint.
2. Set the Razorpay webhook secret to `RAZORPAY_WEBHOOK_SECRET`.
3. Subscribe to the payment events used by your checkout and reconciliation flow.

## Testing

Run the smoke test suite:

```bash
npm test
```

The suite checks pricing and refund calculations, booking validation defaults, account-mode rules, HMAC verification, Razorpay and mail helpers, EJS rendering, and route/template behavior without requiring a live database or external payment service.

## Security

- Helmet CSP headers and secure response defaults
- MongoDB-backed encrypted session storage
- HTTP-only, same-site session cookies
- Secure cookies in production
- Password authentication with Passport
- Joi input validation
- Auth and payment route rate limiting
- Constant-time HMAC payment signature verification
- Cloudinary upload restrictions
- Credentials loaded only from environment variables

Never expose `.env`, Razorpay secrets, Gmail refresh tokens, Cloudinary secrets, or the session secret in source control or browser code.

## Contributing

1. Fork the repository.
2. Create a focused feature branch.
3. Make your changes and run `npm test`.
4. Open a pull request with a clear summary and testing notes.

## License

This project is licensed under the ISC License.

## Author

**Kaushal Yadav**

- GitHub: [@kaushalyadav2006](https://github.com/kaushalyadav2006)
