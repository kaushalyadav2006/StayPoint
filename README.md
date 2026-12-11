# StayPoint

StayPoint is a full-stack travel stay & booking web application built with Node.js, Express, MongoDB (Mongoose), and EJS templates. It supports property listings with multi-image Cloudinary uploads, interactive Mapbox maps, guest reviews, user profiles, **pay-first Razorpay booking checkout**, automated GST breakdowns, **PDF receipts**, **email notifications**, and **automatic Razorpay refunds**.

**Live demo (Render)**: `https://staypoint-3fj2.onrender.com/listings`

## Tech Stack

- **Node.js** (v22 recommended) & **Express.js**
- **MongoDB** + **Mongoose** + **connect-mongo** session store
- **EJS** + **EJS-Mate** + **Bootstrap 5** (light & dark mode UI)
- **Passport Local** (`passport-local-mongoose`) authentication & email-verified password resets
- **Razorpay** (`razorpay` SDK) Standard Checkout + webhook reconciliation
- **PDFKit** (`pdfkit`) for payment & cancellation refund receipts
- **Nodemailer** (`nodemailer`) for booking, host alert, and status emails
- **Cloudinary** + **Multer** for image uploads
- **Mapbox SDK** for geocoding & location maps
- **Security**: `helmet` CSP headers, `express-rate-limit` on auth & payment routes, constant-time HMAC verification, and **Joi** validation

## Key Features

- **Auth & Profile**: Sign up with username, email & 10-digit phone; log in with any of the three; email-verified password reset; role toggle (`Become a Host`); wishlist; My Trips; My Listings; Profile & Preferences.
- **Listings & Reviews**: Browse/filter/sort stays, multi-room capacity tracking, interactive Mapbox pinpicker, Cloudinary multi-photo upload & reordering, guest reviews.
- **Pay-First Booking & Razorpay Checkout**:
  - Calculates stay subtotal + **18% GST** (`totalAmount`).
  - Opens Razorpay Checkout before sending the request to the host; verifies HMAC-SHA256 payment signatures on the backend (plus `/webhooks/razorpay` reconciliation).
  - Automatically confirms a paid booking when room capacity is available; if capacity is no longer available, the payment is fully refunded.
  - Prevents duplicate payments and duplicate confirmation/host emails via atomic MongoDB updates.
- **Cancellations, Refunds & PDF Receipts**:
  - Paid guest cancellations use a timing-based policy: full refund at least 7 calendar days before check-in; 10% of the pre-GST stay subtotal (capped at ₹500) 2–6 calendar days before; and 50% of the pre-GST stay subtotal less than 2 calendar days before.
  - No-shows are non-refundable, and cancellations are not available after the check-in date. Host cancellations and paid bookings that cannot be accommodated receive a full refund with no guest fee.
  - Hosts can decline unpaid booking requests, but cannot decline paid bookings or delete a listing while an upcoming paid booking exists. Guests retain control of cancelling their own eligible bookings.
  - Guests and hosts can download **Official Payment Receipts** (`StayPoint-Receipt-*.pdf`) and **Cancellation & Refund PDFs** (`StayPoint-Cancellation-Refund-*.pdf`).
- **Email Alerts**: Automated guest payment receipt and confirmation, host booking notifications, cancellation/refund emails, and password reset links.

## Project Structure

- `app.js` — Express server setup, Helmet CSP, `/webhooks/razorpay` raw-body route, sessions, Passport, and error handling
- `routes/` — `listing.js`, `review.js`, `user.js`
- `controllers/` — `bookings.js`, `listings.js`, `reviews.js`, `user.js`
- `models/` — `booking.js`, `listing.js`, `review.js`, `user.js`
- `utils/` — `bookingPricing.js`, `razorpay.js`, `receiptPdf.js`, `mailer.js`, `wrapAsync.js`, `ExpressError.js`
- `views/` — EJS templates (`views/listings/*`, `views/users/*`, `views/legal.ejs`, layouts/includes)
- `public/` — static CSS, client JS (`booking.js`, `razorpayPayment.js`, etc.), and brand assets
- `tests/smoke.test.js` — offline unit & template verification suite

## Local Development

### Prerequisites

- **Node.js** `22.22.2+`
- **MongoDB** URI (Atlas recommended)
- **Cloudinary** credentials, **Mapbox** token, and **Razorpay** Test API keys
- *(Optional)* **SMTP** credentials (e.g., Gmail App Password) for real inbox email delivery

### Setup

1. Install dependencies:

```bash
npm install
```

2. Create a `.env` file in the project root:

```env
# Database & Session
MONGO_URI="your_mongodb_connection_string"
SECRET="a_long_random_session_secret"

# Cloudinary
CLOUD_NAME="your_cloudinary_cloud_name"
CLOUD_API_KEY="your_cloudinary_api_key"
CLOUD_API_SECRET="your_cloudinary_api_secret"

# Mapbox
MAP_TOKEN="your_mapbox_token"

# Razorpay (Test or Live)
RAZORPAY_KEY_ID="rzp_test_..."
RAZORPAY_KEY_SECRET="your_razorpay_key_secret"
RAZORPAY_WEBHOOK_SECRET="your_razorpay_webhook_secret"

# Email / SMTP (required to deliver booking, password-reset, and signup welcome emails)
SMTP_HOST="smtp.gmail.com"
SMTP_PORT=587
SMTP_USER="your_email@gmail.com"
SMTP_PASS="your_16_char_app_password"
EMAIL_FROM="StayPoint Bookings <your_email@gmail.com>"
```

Booking, password-reset, and signup welcome emails are not delivered until valid SMTP credentials are configured. For Gmail, use a Google App Password; never commit real credentials.
Signup does not wait for the welcome email to send, so SMTP delays will not block account creation or the redirect.

3. Run verification tests & start the server:

```bash
npm test
npm start
```

4. Open `http://localhost:8080/listings`.

## Main Routes

### Auth, Profile & Legal
- `GET/POST /signup`, `GET/POST /login`, `GET /logout`
- `GET /forgot`, `POST /forgot/username`, `POST /forgot/password`, `GET/POST /reset-password/:token`
- `GET /profile`, `POST /profile/update`, `POST /profile/become-host`, `POST/DELETE /profile/avatar`
- `GET /privacy`, `GET /terms`

### Listings & Reviews
- `GET/POST /listings`, `GET /listings/new`, `GET/PUT/DELETE /listings/:id`, `GET /listings/:id/edit`
- `GET /listings/wishlist`, `POST /listings/:id/wishlist`
- `POST /listings/:id/reviews`, `DELETE /listings/:id/reviews/:reviewId`

### Bookings, Payments & Webhooks
- `GET /listings/:id` (booking form and review step), `POST /listings/:id/bookings` (non-JS fallback)
- `POST /listings/:id/bookings/payment/order`, `POST /listings/:id/bookings/payment/verify`, `POST /listings/:id/bookings/payment/failed`
- `GET /bookings`, `GET /bookings/:id`, `GET /bookings/:id/receipt`, `POST /bookings/:id/cancel`
- `POST /bookings/:id/payment/order`, `POST /bookings/:id/payment/verify`, `POST /bookings/:id/payment/failed`
- `GET /host/bookings`, `POST /host/bookings/:id/confirm`, `POST /host/bookings/:id/decline`, `GET /profile/listings`
- `POST /webhooks/razorpay` (raw-body HMAC verified webhook)

## Deploy (Render)

- **Build command**: `npm install`
- **Start command**: `npm start` (`node app.js`)
- **Environment variables**: Add `MONGO_URI` (or `ATLASDB_URL`), `SECRET`, `CLOUD_NAME`, `CLOUD_API_KEY`, `CLOUD_API_SECRET`, `MAP_TOKEN`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, and `SMTP_*` / `EMAIL_FROM` in the Render dashboard.

## License

ISC

## Author

Kaushal Yadav
