require("dotenv").config({ quiet: true });
for (const key of [
  "GMAIL_CLIENT_ID",
  "GMAIL_CLIENT_SECRET",
  "GMAIL_REFRESH_TOKEN",
  "EMAIL_FROM",
]) {
  delete process.env[key];
}

const assert = require("assert");
const mongoose = require("mongoose");
const Listing = require("../models/listing.js");
const Booking = require("../models/booking.js");
const BookingExtensionHold = require("../models/bookingExtensionHold.js");
const HostBlock = require("../models/hostBlock.js");
const Review = require("../models/review.js");
const User = require("../models/user.js");
const { priceQuote } = require("../utils/bookingPricing.js");
const {
  resolveBookingCheckInAccess,
} = require("../utils/checkInAccess.js");
const { computeHostAnalytics } = require("../utils/hostEarnings.js");
const { generatePaymentReceiptPdf } = require("../utils/receiptPdf.js");
const mailerService = require("../utils/mailer.js");

if (!process.env.MAP_TOKEN) {
  process.env.MAP_TOKEN = "pk.eyJ1Ijoic21va2UiLCJhIjoic21va2UifQ.c21va2U";
}

const bookingController = require("../controllers/bookings.js");
const listingsController = require("../controllers/listings.js");
const reviewsController = require("../controllers/reviews.js");

function extractDatabaseName(mongoUri) {
  const withoutQuery = String(mongoUri || "").split("?")[0].trim();
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^/]+)$/i.exec(withoutQuery);
  return match ? decodeURIComponent(match[1]).trim() : "";
}

function validateTestMongoUrl(rawUrl) {
  const testMongoUrl = String(rawUrl || "").trim();
  if (!testMongoUrl) {
    throw new Error("Refusing to run: TEST_MONGO_URL is missing.");
  }
  const dbName = extractDatabaseName(testMongoUrl);
  if (!dbName || !dbName.toLowerCase().includes("test")) {
    throw new Error(`Refusing to run: DB name "${dbName}" must contain "test".`);
  }
  return { testMongoUrl, dbName };
}

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    rendered: null,
    redirected: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    render(view, data) {
      this.rendered = { view, data };
      return this;
    },
    redirect(statusOrUrl, maybeUrl) {
      this.statusCode = typeof statusOrUrl === "number" ? statusOrUrl : 302;
      this.redirected = maybeUrl || statusOrUrl;
      return this;
    },
  };
}

function createMockReq({
  user,
  params = {},
  body = {},
  query = {},
  headers = { accept: "application/json" },
  xhr = true,
  originalUrl = "",
} = {}) {
  const flashMessages = [];
  return {
    user,
    params,
    body,
    query,
    headers,
    xhr,
    originalUrl,
    flashMessages,
    flash(type, msg) {
      flashMessages.push({ type, msg });
    },
    get() {
      return "";
    },
  };
}

function futureUtcDate(daysFromToday, hour = 14, minute = 0) {
  const now = new Date();
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + daysFromToday,
      hour,
      minute,
      0,
      0,
    ),
  );
}

async function run() {
  const { testMongoUrl, dbName } = validateTestMongoUrl(process.env.TEST_MONGO_URL);
  console.log(`Starting TASK 2 feature test suite on db="${dbName}"`);

  // Silence emails cleanly in test runs.
  mailerService.sendBookingConfirmationEmail = async () => ({ sent: false });
  mailerService.sendHostNewBookingEmail = async () => ({ sent: false });
  mailerService.sendBookingStatusUpdateEmail = async () => ({ sent: false });

  await mongoose.connect(testMongoUrl, { serverSelectionTimeoutMS: 5000 });

  const suffix = String(Date.now());
  const createdListingIds = [];
  const createdUserIds = [];

  try {
    const [hostUser, guestOne, guestTwo, intruder] = await User.create([
      {
        username: `host_${suffix}`,
        email: `host_${suffix}@example.com`,
        role: "host",
      },
      {
        username: `guest1_${suffix}`,
        email: `guest1_${suffix}@example.com`,
        role: "guest",
      },
      {
        username: `guest2_${suffix}`,
        email: `guest2_${suffix}@example.com`,
        role: "guest",
      },
      {
        username: `intruder_${suffix}`,
        email: `intruder_${suffix}@example.com`,
        role: "guest",
      },
    ]);
    createdUserIds.push(hostUser._id, guestOne._id, guestTwo._id, intruder._id);

    const singleRoomListing = await Listing.create({
      title: `Single Suite ${suffix}`,
      description: "Test suite single room",
      location: "Jaipur",
      country: "India",
      price: 2000,
      totalRooms: 1,
      maxGuests: 2,
      discounts: {
        longStay3Percent: 10,
        weeklyPercent: 15,
        monthlyPercent: 25,
        weekdayPercent: 5,
      },
      checkInGuide: {
        arrivalInstructions: "Use smart keypad beside brass mailbox.",
        directions: "500m east of Hawa Mahal gate.",
        wifiName: "StayPoint_Jaipur",
        wifiPassword: "secretwifi99",
        parkingInfo: "Slot P2 covered basement",
        gateCode: "9081#",
        doorCode: "4411*",
      },
      owner: hostUser._id,
      geometry: { type: "Point", coordinates: [75.7873, 26.9124] },
      category: "Rooms",
    });

    const multiRoomListing = await Listing.create({
      title: `Multi Villa ${suffix}`,
      description: "Test suite multi room",
      location: "Jaipur",
      country: "India",
      price: 3000,
      totalRooms: 2,
      maxGuests: 6,
      owner: hostUser._id,
      geometry: { type: "Point", coordinates: [75.7873, 26.9124] },
      category: "Amazing Pools",
    });
    createdListingIds.push(singleRoomListing._id, multiRoomListing._id);

    // ---------------------------------------------------------
    // TEST 1 & 2: Search availability, HostBlock, and Concurrency
    // ---------------------------------------------------------
    const sStart = futureUtcDate(10, 14, 0);
    const sEnd = futureUtcDate(12, 11, 0);
    const sCheckIn = sStart.toISOString().slice(0, 10);
    const sCheckOut = sEnd.toISOString().slice(0, 10);

    // Seed a confirmed booking on singleRoomListing for days 10..12.
    const confirmedBooking = await Booking.create({
      listing: singleRoomListing._id,
      guest: guestOne._id,
      guestName: "Guest One",
      guestNames: ["Guest One"],
      guestDetails: [{ name: "Guest One", age: 29, gender: "male" }],
      guestEmail: guestOne.email,
      guestPhone: "9876543210",
      checkIn: new Date(`${sCheckIn}T00:00:00.000Z`),
      checkOut: new Date(`${sCheckOut}T00:00:00.000Z`),
      startAt: sStart,
      endAt: sEnd,
      guests: 1,
      subtotal: 4000,
      gstRate: 0.05,
      gstAmount: 200,
      totalAmount: 4200,
      status: "confirmed",
      paymentStatus: "paid",
      confirmedAt: new Date(),
    });

    // Search for [days 10..12] with guests=2 -> singleRoomListing must be excluded, multiRoomListing included.
    {
      const req = createMockReq({
        query: {
          q: suffix,
          checkIn: sCheckIn,
          checkOut: sCheckOut,
          guests: "2",
        },
        headers: {},
      });
      const res = createMockRes();
      await listingsController.index(req, res);
      assert.strictEqual(res.rendered.view, "listings/index.ejs");
      const ids = res.rendered.data.allListings.map((l) => String(l._id));
      assert(!ids.includes(String(singleRoomListing._id)), "Booked single-room listing must be filtered out");
      assert(ids.includes(String(multiRoomListing._id)), "Available multi-room listing must appear");
    }

    // Search with guests=4 (no dates) -> singleRoomListing (maxGuests=2) must be filtered out!
    {
      const req = createMockReq({
        query: { q: suffix, guests: "4" },
        headers: {},
      });
      const res = createMockRes();
      await listingsController.index(req, res);
      const ids = res.rendered.data.allListings.map((l) => String(l._id));
      assert(!ids.includes(String(singleRoomListing._id)), "maxGuests=2 must be hidden for guests=4");
      assert(ids.includes(String(multiRoomListing._id)), "maxGuests=6 must appear for guests=4");
    }

    // Host attempts to block confirmed booking window on singleRoomListing -> 409 Conflict & confirmed booking stays intact!
    {
      const req = createMockReq({
        user: hostUser,
        params: { id: String(singleRoomListing._id) },
        body: {
          checkIn: sCheckIn,
          checkOut: sCheckOut,
          reason: "Maintenance",
          roomsBlocked: 1,
        },
      });
      const res = createMockRes();
      await bookingController.createHostBlock(req, res);
      assert.strictEqual(res.statusCode, 409);
      const untouched = await Booking.findById(confirmedBooking._id);
      assert.strictEqual(untouched.status, "confirmed");
      assert.strictEqual(untouched.endAt.getTime(), sEnd.getTime());
    }

    // Host blocks day 15..16 (1 room) on singleRoomListing with Maintenance -> 201 Created, search hides it!
    const bStart = futureUtcDate(15, 14, 0);
    const bEnd = futureUtcDate(16, 11, 0);
    let createdBlockId = null;
    {
      const req = createMockReq({
        user: hostUser,
        params: { id: String(singleRoomListing._id) },
        body: {
          startAt: bStart.toISOString(),
          endAt: bEnd.toISOString(),
          reason: "Offline Booking",
          scope: "date_range",
          roomsBlocked: 1,
          notes: "Phone walk-in",
        },
      });
      const res = createMockRes();
      await bookingController.createHostBlock(req, res);
      assert.strictEqual(res.statusCode, 201);
      createdBlockId = res.body.block._id;

      // Search must exclude singleRoomListing for blocked dates!
      const sReq = createMockReq({
        query: {
          q: suffix,
          startAt: bStart.toISOString(),
          endAt: bEnd.toISOString(),
          guests: "1",
        },
        headers: {},
      });
      const sRes = createMockRes();
      await listingsController.index(sReq, sRes);
      const ids = sRes.rendered.data.allListings.map((l) => String(l._id));
      assert(!ids.includes(String(singleRoomListing._id)), "Host-blocked listing must not appear in search");
    }

    // Active BookingExtensionHold conflict -> host block must return 409!
    {
      const extStart = futureUtcDate(20, 11, 0);
      const extEnd = futureUtcDate(20, 17, 0);
      await BookingExtensionHold.create({
        bookingId: confirmedBooking._id,
        listingId: singleRoomListing._id,
        guestId: guestOne._id,
        oldEndAt: extStart,
        newEndAt: extEnd,
        oldCheckOut: futureUtcDate(20, 0, 0),
        newCheckOut: futureUtcDate(20, 0, 0),
        extensionType: "hours_6",
        durationLabel: "6 hours",
        subtotal: 500,
        gstRate: 0.05,
        gstAmount: 25,
        amount: 525,
        status: "PENDING",
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      });
      const req = createMockReq({
        user: hostUser,
        params: { id: String(singleRoomListing._id) },
        body: {
          startAt: extStart.toISOString(),
          endAt: extEnd.toISOString(),
          reason: "Personal Use",
          scope: "hourly",
          roomsBlocked: 1,
        },
      });
      const res = createMockRes();
      await bookingController.createHostBlock(req, res);
      assert.strictEqual(res.statusCode, 409);
    }

    // Multi-room partial host blocking + concurrency race: 2 rooms on day 25..26 -> two concurrent 1-room blocks succeed vs third fails, or two 2-room race -> 1 wins & 1 gets 409.
    {
      const mStart = futureUtcDate(25, 14, 0);
      const mEnd = futureUtcDate(26, 11, 0);
      const r1 = createMockReq({
        user: hostUser,
        params: { id: String(multiRoomListing._id) },
        body: { startAt: mStart.toISOString(), endAt: mEnd.toISOString(), reason: "Maintenance", roomsBlocked: 1 },
      });
      const r2 = createMockReq({
        user: hostUser,
        params: { id: String(multiRoomListing._id) },
        body: { startAt: mStart.toISOString(), endAt: mEnd.toISOString(), reason: "Personal Use", roomsBlocked: 1 },
      });
      const r3 = createMockReq({
        user: hostUser,
        params: { id: String(multiRoomListing._id) },
        body: { startAt: mStart.toISOString(), endAt: mEnd.toISOString(), reason: "Offline Booking", roomsBlocked: 1 },
      });
      const res1 = createMockRes();
      const res2 = createMockRes();
      const res3 = createMockRes();
      await Promise.all([
        bookingController.createHostBlock(r1, res1),
        bookingController.createHostBlock(r2, res2),
        bookingController.createHostBlock(r3, res3),
      ]);
      const statuses = [res1.statusCode, res2.statusCode, res3.statusCode].sort();
      assert.deepStrictEqual(statuses, [201, 201, 409], "Concurrent multi-room blocks must never exceed totalRooms");
    }

    // Release block -> singleRoomListing becomes available again!
    {
      const req = createMockReq({
        user: hostUser,
        params: { id: String(singleRoomListing._id), blockId: String(createdBlockId) },
      });
      const res = createMockRes();
      await bookingController.releaseHostBlock(req, res);
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body.block.status, "RELEASED");

      const sReq = createMockReq({
        query: { q: suffix, startAt: bStart.toISOString(), endAt: bEnd.toISOString(), guests: "1" },
        headers: {},
      });
      const sRes = createMockRes();
      await listingsController.index(sReq, sRes);
      const ids = sRes.rendered.data.allListings.map((l) => String(l._id));
      assert(ids.includes(String(singleRoomListing._id)), "Released block should restore search availability");
    }

    // ---------------------------------------------------------
    // TEST 3 & 5: Quick Stay Presets, Non-stackable Discounts & maxGuests Cap
    // ---------------------------------------------------------
    {
      const pDay = futureUtcDate(30, 0, 0);
      const q6h = priceQuote({
        listing: singleRoomListing,
        startAt: new Date(pDay.getTime() + 11 * 3600000),
        endAt: new Date(pDay.getTime() + 17 * 3600000),
      });
      const q12h = priceQuote({
        listing: singleRoomListing,
        startAt: new Date(pDay.getTime() + 9 * 3600000),
        endAt: new Date(pDay.getTime() + 21 * 3600000),
      });
      const q1Night = priceQuote({
        listing: singleRoomListing,
        startAt: new Date(pDay.getTime() + 14 * 3600000),
        endAt: new Date(pDay.getTime() + 35 * 3600000),
      });
      const q36h = priceQuote({
        listing: singleRoomListing,
        startAt: new Date(pDay.getTime() + 9 * 3600000),
        endAt: new Date(pDay.getTime() + 45 * 3600000),
      });
      assert.strictEqual(q6h.billableUnits, 0.25);
      assert.strictEqual(q6h.baseSubtotal, 500);
      assert.strictEqual(q12h.billableUnits, 0.5);
      assert.strictEqual(q12h.baseSubtotal, 1000);
      assert.strictEqual(q1Night.billableUnits, 1);
      assert.strictEqual(q36h.billableUnits, 1.5);
      assert.strictEqual(q36h.baseSubtotal, 3000);

      // 8-night stay -> eligible for both 3+ (10%) and weekly (15%) -> must pick highest single (15%, NOT 25% stacked!)
      const qWeek = priceQuote({
        listing: singleRoomListing,
        startAt: futureUtcDate(35, 14, 0),
        endAt: futureUtcDate(43, 11, 0),
      });
      assert.strictEqual(qWeek.baseSubtotal, 16000);
      assert.strictEqual(qWeek.discountPercent, 15);
      assert.strictEqual(qWeek.discountAmount, 2400);
      assert.strictEqual(qWeek.subtotal, 13600);
      assert.strictEqual(qWeek.gstAmount, Math.round(13600 * 0.05));

      // Booking exceeding maxGuests (= 2) must be rejected cleanly with 400!
      const overGuestHold = await bookingController.acquireRoomHold({
        listingId: String(singleRoomListing._id),
        userId: guestTwo._id,
        bookingPayload: {
          checkIn: futureUtcDate(45, 0, 0).toISOString().slice(0, 10),
          checkOut: futureUtcDate(46, 0, 0).toISOString().slice(0, 10),
          guests: 3,
          guestNames: ["A One", "B Two", "C Three"],
          guestAges: ["25", "26", "27"],
          guestGenders: ["male", "female", "male"],
          guestEmail: guestTwo.email,
          guestPhone: "9876543211",
        },
      });
      assert.strictEqual(overGuestHold.ok, false);
      assert.strictEqual(overGuestHold.statusCode, 400);
    }

    // ---------------------------------------------------------
    // TEST 4: Check-in Guide, 4-Digit PIN/QR, Gating & Brute-Force Protection
    // ---------------------------------------------------------
    {
      // Confirm credentials generated via finalizePaidBooking flow:
      const holdCheck = await bookingController.acquireRoomHold({
        listingId: String(singleRoomListing._id),
        userId: guestTwo._id,
        bookingPayload: {
          checkIn: futureUtcDate(2, 0, 0).toISOString().slice(0, 10),
          checkOut: futureUtcDate(3, 0, 0).toISOString().slice(0, 10),
          guests: 1,
          guestNames: ["Guest Two"],
          guestAges: ["31"],
          guestGenders: ["female"],
          guestEmail: guestTwo.email,
          guestPhone: "9876543219",
        },
      });
      assert.strictEqual(holdCheck.ok, true);
      const paidHold = await Booking.findByIdAndUpdate(
        holdCheck.booking._id,
        {
          $set: {
            paymentStatus: "paid",
            razorpayOrderId: `order_${suffix}`,
            razorpayPaymentId: `pay_${suffix}`,
            paidAt: new Date(),
          },
        },
        { returnDocument: "after" },
      );
      const finalOutcome = await bookingController.finalizePaidBooking(paidHold);
      assert.strictEqual(finalOutcome.confirmed, true);

      const confirmedWithPass = await Booking.findById(paidHold._id)
        .populate("listing")
        .populate("guest");
      assert(confirmedWithPass.checkInSecret && confirmedWithPass.checkInPinHash);

      // Before checkIn - 24h (48h away -> locked!)
      const lockedState = resolveBookingCheckInAccess(confirmedWithPass, {
        now: new Date(confirmedWithPass.startAt.getTime() - 30 * 3600000),
      });
      assert.strictEqual(lockedState.state, "locked");
      assert.strictEqual(lockedState.unlocked, false);
      assert.strictEqual(lockedState.pin, null);
      assert.strictEqual(lockedState.guide, null);

      // Inside [startAt - 24h, endAt) -> unlocked with PIN, QR SVG, and Wi-Fi/Door codes!
      const insideWindowTime = new Date(confirmedWithPass.startAt.getTime() - 2 * 3600000);
      const unlockedState = resolveBookingCheckInAccess(confirmedWithPass, {
        now: insideWindowTime,
      });
      assert.strictEqual(unlockedState.state, "unlocked");
      assert.strictEqual(unlockedState.unlocked, true);
      assert(/^\d{4}$/.test(unlockedState.pin));
      assert(unlockedState.qrSvg.includes("<svg"));
      assert.strictEqual(unlockedState.guide.parkingInfo, "Slot P2 covered basement");
      assert.strictEqual(
        unlockedState.guide.arrivalInstructions,
        "Use smart keypad beside brass mailbox.",
      );
      assert.strictEqual(unlockedState.guide.wifiName, undefined);
      assert.strictEqual(unlockedState.guide.doorCode, undefined);
      assert.strictEqual(unlockedState.guide.gateCode, undefined);

      // After checkout -> expired!
      const expiredState = resolveBookingCheckInAccess(confirmedWithPass, {
        now: new Date(confirmedWithPass.endAt.getTime() + 60000),
      });
      assert.strictEqual(expiredState.state, "expired");
      assert.strictEqual(expiredState.unlocked, false);
      assert.strictEqual(expiredState.pin, null);

      // Cancelled booking -> expired immediately even in window!
      const cancelledCopy = confirmedWithPass.toObject();
      cancelledCopy.status = "cancelled";
      const cancelledState = resolveBookingCheckInAccess(cancelledCopy, {
        now: insideWindowTime,
      });
      assert.strictEqual(cancelledState.state, "expired");
      assert.strictEqual(cancelledState.pin, null);

      // Intruder cannot view booking details!
      {
        const req = createMockReq({
          user: intruder,
          params: { id: String(confirmedWithPass._id) },
          headers: {},
        });
        const res = createMockRes();
        await bookingController.renderBookingDetails(req, res);
        assert.strictEqual(res.redirected, "/bookings");
        assert.strictEqual(res.rendered, null);
      }

      // Wrong PIN 5 times locks verification, and non-host is blocked (403).
      {
        const intruderPinReq = createMockReq({
          user: intruder,
          params: { id: String(confirmedWithPass._id) },
          body: { pin: "0000" },
        });
        const intruderPinRes = createMockRes();
        await bookingController.verifyBookingCheckInPin(intruderPinReq, intruderPinRes);
        assert.strictEqual(intruderPinRes.statusCode, 403);

        // Move startAt so now is inside check-in window for live controller verification:
        await Booking.findByIdAndUpdate(confirmedWithPass._id, {
          $set: {
            startAt: new Date(Date.now() + 2 * 3600000),
            endAt: new Date(Date.now() + 26 * 3600000),
          },
        });
        const wrongPin = unlockedState.pin === "0000" ? "9999" : "0000";
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          const pinReq = createMockReq({
            user: hostUser,
            params: { id: String(confirmedWithPass._id) },
            body: { pin: wrongPin },
          });
          const pinRes = createMockRes();
          await bookingController.verifyBookingCheckInPin(pinReq, pinRes);
          if (attempt < 5) assert.strictEqual(pinRes.statusCode, 401);
          else assert.strictEqual(pinRes.statusCode, 429);
        }

        // During lockout, even real PIN is rejected with 429!
        const realDuringLockReq = createMockReq({
          user: hostUser,
          params: { id: String(confirmedWithPass._id) },
          body: { pin: unlockedState.pin },
        });
        const realDuringLockRes = createMockRes();
        await bookingController.verifyBookingCheckInPin(realDuringLockReq, realDuringLockRes);
        assert.strictEqual(realDuringLockRes.statusCode, 429);

        // Reset lockout & verify valid PIN succeeds!
        await Booking.findByIdAndUpdate(confirmedWithPass._id, {
          $set: { checkInVerifyAttempts: 0, checkInVerifyLockedUntil: null },
        });
        const validPinReq = createMockReq({
          user: hostUser,
          params: { id: String(confirmedWithPass._id) },
          body: { pin: unlockedState.pin },
        });
        const validPinRes = createMockRes();
        await bookingController.verifyBookingCheckInPin(validPinReq, validPinRes);
        assert.strictEqual(validPinRes.statusCode, 200);
        assert.strictEqual(validPinRes.body.verified, true);
      }

      // Receipt PDF generation succeeds cleanly with Check-in Pass when inside window.
      const unlockedBookingObj = await Booking.findById(confirmedWithPass._id).populate("listing");
      const pdfBuf = await generatePaymentReceiptPdf(unlockedBookingObj);
      assert(Buffer.isBuffer(pdfBuf) && pdfBuf.length > 1000);
    }

    // ---------------------------------------------------------
    // TEST 6: Verified Reviews & Host Earnings / Hourly+Multi-Room Occupancy
    // ---------------------------------------------------------
    {
      // Non-stayed intruder cannot create a review
      const unauthRevReq = createMockReq({
        user: intruder,
        params: { id: String(singleRoomListing._id) },
        body: { review: { rating: 5, comment: "Fake stay review" } },
      });
      const unauthRevRes = createMockRes();
      await reviewsController.createReview(unauthRevReq, unauthRevRes);
      const revCountBefore = await Review.countDocuments({ listing: singleRoomListing._id });
      assert.strictEqual(revCountBefore, 0);

      // Completed stay for guestOne (ended yesterday)
      const now = new Date();
      const completedEnd = new Date(now.getTime() - 2 * 3600000);
      const completedStart = new Date(now.getTime() - 14 * 3600000); // 12h hourly completed stay!
      const completedBooking = await Booking.create({
        listing: singleRoomListing._id,
        guest: guestOne._id,
        guestName: "Guest One",
        guestNames: ["Guest One"],
        guestDetails: [{ name: "Guest One", age: 29, gender: "male" }],
        guestEmail: guestOne.email,
        guestPhone: "9876543210",
        checkIn: completedStart,
        checkOut: completedEnd,
        startAt: completedStart,
        endAt: completedEnd,
        guests: 1,
        subtotal: 1000,
        gstRate: 0,
        gstAmount: 0,
        totalAmount: 1000,
        platformCommissionRate: 0.1,
        platformCommissionAmount: 100,
        hostNetEarnings: 900,
        payoutStatus: "pending",
        status: "confirmed",
        paymentStatus: "paid",
        confirmedAt: new Date(now.getTime() - 16 * 3600000),
      });

      const validRevReq = createMockReq({
        user: guestOne,
        params: { id: String(singleRoomListing._id) },
        body: {
          bookingId: String(completedBooking._id),
          review: { rating: 5, comment: "Spotless room and smooth check-in!" },
        },
      });
      const validRevRes = createMockRes();
      await reviewsController.createReview(validRevReq, validRevRes);
      const savedReview = await Review.findOne({ booking: completedBooking._id });
      assert(savedReview && savedReview.verifiedStay === true);

      // 2nd review for the SAME completed booking must be blocked!
      const dupRevReq = createMockReq({
        user: guestOne,
        params: { id: String(singleRoomListing._id) },
        body: {
          bookingId: String(completedBooking._id),
          review: { rating: 4, comment: "Trying a duplicate review" },
        },
      });
      const dupRevRes = createMockRes();
      await reviewsController.createReview(dupRevReq, dupRevRes);
      const revCountAfter = await Review.countDocuments({ listing: singleRoomListing._id });
      assert.strictEqual(revCountAfter, 1, "Only one verified review per completed booking");

      // Host Analytics unit verification for hourly + multi-room occupancy:
      const monthAnchor = new Date(Date.UTC(2026, 5, 10, 12, 0, 0)); // June 2026 (30 days = 720h)
      const analyticsSample = computeHostAnalytics({
        listings: [{ _id: "L1", title: "Twin Villa", totalRooms: 2 }], // 2 rooms * 720h = 1440 room-hours
        bookings: [
          {
            _id: "B1",
            listing: { _id: "L1", title: "Twin Villa" },
            status: "confirmed",
            paymentStatus: "paid",
            startAt: new Date(Date.UTC(2026, 5, 5, 9, 0, 0)),
            endAt: new Date(Date.UTC(2026, 5, 5, 21, 0, 0)), // 12h hourly
            subtotal: 2000,
            totalAmount: 2100,
            platformCommissionAmount: 200,
            hostNetEarnings: 1800,
            payoutStatus: "pending",
          },
          {
            _id: "B2",
            listing: { _id: "L1", title: "Twin Villa" },
            status: "confirmed",
            paymentStatus: "paid",
            startAt: new Date(Date.UTC(2026, 5, 6, 9, 0, 0)),
            endAt: new Date(Date.UTC(2026, 5, 9, 9, 0, 0)), // 72h (3 days)
            subtotal: 6000,
            totalAmount: 6300,
            platformCommissionAmount: 600,
            hostNetEarnings: 5400,
            payoutStatus: "paid_out",
          },
        ],
        now: monthAnchor,
      });
      assert.strictEqual(analyticsSample.grossRevenue, 8400);
      assert.strictEqual(analyticsSample.monthlyRevenue, 7200);
      assert.strictEqual(analyticsSample.commissionTotal, 800);
      assert.strictEqual(analyticsSample.netEarnings, 7200);
      assert.strictEqual(analyticsSample.pendingPayouts, 1800);
      assert.strictEqual(analyticsSample.settledPayouts, 5400);
      assert.strictEqual(analyticsSample.bookedRoomHoursThisMonth, 84);
      assert.strictEqual(analyticsSample.totalCapacityRoomHoursThisMonth, 1440);
      assert.strictEqual(analyticsSample.occupancyPercent, 5.8);

      // End-to-end controller renderHostBookings provides hostAnalytics!
      const hostReq = createMockReq({ user: hostUser, headers: {} });
      const hostRes = createMockRes();
      await bookingController.renderHostBookings(hostReq, hostRes);
      assert.strictEqual(hostRes.rendered.view, "users/host-bookings.ejs");
      assert(hostRes.rendered.data.hostAnalytics);
      assert(hostRes.rendered.data.hostAnalytics.confirmedBookings >= 3);
    }

    // ---------------------------------------------------------
    // TEST 7: Create & Edit Listing + New Booking Price (no removed fields)
    // ---------------------------------------------------------
    {
      const createReq = createMockReq({
        user: hostUser,
        body: {
          listing: {
            title: `Wizard Villa ${suffix}`,
            category: "Mountains",
            description: "Scenic quiet villa in the hills",
            totalRooms: "2",
            maxGuestsPerRoom: "3",
            country: "India",
            location: "Manali",
            longitude: "77.1892",
            latitude: "32.2432",
            coordsPinned: "true",
            price: "2500",
            gstRate: "",
            discounts: {
              longStay3Percent: "10",
              weeklyPercent: "20",
              monthlyPercent: "50",
              weekdayPercent: "30",
            },
            checkInGuide: {
              arrivalInstructions: "Meet host at main gate",
              parkingInfo: "Covered carport slot 1",
              directions: "200m above Mall Road",
              wifiName: "ShouldBeIgnored",
              gateCode: "9999",
            },
          },
        },
      });
      createReq.files = [
        { path: "https://example.com/wizard-cover.jpg", filename: `wiz_1_${suffix}` },
        { path: "https://example.com/wizard-room.jpg", filename: `wiz_2_${suffix}` },
      ];
      const createRes = createMockRes();
      await listingsController.createNewListing(createReq, createRes);
      assert.strictEqual(createRes.redirected, "/listings");

      const createdListing = await Listing.findOne({ title: `Wizard Villa ${suffix}` }).lean();
      assert(createdListing);
      createdListingIds.push(createdListing._id);
      assert.strictEqual(createdListing.totalRooms, 2);
      assert.strictEqual(createdListing.maxGuestsPerRoom, 3);
      assert.strictEqual(createdListing.maxGuests, 6);
      assert.strictEqual(createdListing.gstRate, null);
      assert.strictEqual(createdListing.images.length, 2);
      assert.strictEqual(createdListing.discounts.longStay3Percent, 10);
      assert.strictEqual(createdListing.discounts.weeklyPercent, 20);
      assert.strictEqual(createdListing.discounts.monthlyPercent || 0, 0);
      assert.strictEqual(createdListing.discounts.weekdayPercent || 0, 0);
      assert.strictEqual(createdListing.checkInGuide.parkingInfo, "Covered carport slot 1");
      assert.strictEqual(createdListing.checkInGuide.wifiName || "", "");
      assert.strictEqual(createdListing.checkInGuide.gateCode || "", "");

      // Edit listing updates price, discounts, and guide cleanly
      const editReq = createMockReq({
        user: hostUser,
        params: { id: createdListing.slug },
        body: {
          listing: {
            title: `Wizard Villa Updated ${suffix}`,
            category: "Mountains",
            description: "Updated description",
            totalRooms: "3",
            maxGuestsPerRoom: "2",
            country: "India",
            location: "Manali",
            longitude: "77.1892",
            latitude: "32.2432",
            coordsPinned: "true",
            price: "3000",
            gstRate: "0",
            discounts: { longStay3Percent: "12", weeklyPercent: "18" },
            checkInGuide: {
              arrivalInstructions: "Updated arrival note",
              parkingInfo: "Covered slot 2",
              directions: "Updated directions",
            },
          },
        },
      });
      const editRes = createMockRes();
      await listingsController.updateListing(editReq, editRes);
      const updatedListing = await Listing.findById(createdListing._id).lean();
      assert.strictEqual(updatedListing.title, `Wizard Villa Updated ${suffix}`);
      assert.strictEqual(updatedListing.price, 3000);
      assert.strictEqual(updatedListing.gstRate, null);
      assert.strictEqual(updatedListing.totalRooms, 3);
      assert.strictEqual(updatedListing.maxGuests, 6);
      assert.strictEqual(updatedListing.discounts.longStay3Percent, 12);
      assert.strictEqual(updatedListing.discounts.weeklyPercent, 18);

      // New booking price uses 3+ night discount (12%), automatic 5% GST, zero child/infant surcharge
      const quote3N = priceQuote({
        listing: updatedListing,
        startAt: futureUtcDate(15, 14, 0),
        endAt: futureUtcDate(18, 11, 0),
        children: 2,
        infants: 1,
      });
      assert.strictEqual(quote3N.baseSubtotal, 9000);
      assert.strictEqual(quote3N.discountPercent, 12);
      assert.strictEqual(quote3N.discountAmount, 1080);
      assert.strictEqual(quote3N.subtotal, 7920);
      assert.strictEqual(quote3N.childChargeAmount, 0);
      assert.strictEqual(quote3N.infantChargeAmount, 0);
      assert.strictEqual(quote3N.gstAmount, Math.round(7920 * 0.05));
      assert.strictEqual(quote3N.totalAmount, 7920 + Math.round(7920 * 0.05));

      // Location pin rules: unpinned new listing is rejected without silent geocode fallback
      const unpinnedCreateReq = createMockReq({
        user: hostUser,
        body: {
          listing: {
            title: `Unpinned Stay ${suffix}`,
            description: "Should require map pin",
            totalRooms: "1",
            maxGuests: "2",
            country: "India",
            location: "Ganga Nagar, Meerut",
            longitude: "78.9629",
            latitude: "20.5937",
            coordsPinned: "false",
            price: "1500",
          },
        },
      });
      unpinnedCreateReq.files = [
        { path: "https://example.com/unpinned.jpg", filename: `unpinned_${suffix}` },
      ];
      const unpinnedCreateRes = createMockRes();
      await listingsController.createNewListing(unpinnedCreateReq, unpinnedCreateRes);
      assert.strictEqual(unpinnedCreateRes.redirected, "/listings/new");
      const shouldNotExist = await Listing.findOne({ title: `Unpinned Stay ${suffix}` }).lean();
      assert.strictEqual(shouldNotExist, null);

      // Editing location/country text without moving the pin preserves existing coordinates
      const textOnlyEditReq = createMockReq({
        user: hostUser,
        params: { id: createdListing.slug },
        body: {
          listing: {
            title: `Wizard Villa Updated ${suffix}`,
            category: "Mountains",
            description: "Updated description",
            totalRooms: "3",
            maxGuestsPerRoom: "2",
            country: "India",
            location: "Ganga Nagar, Meerut",
            longitude: "77.75674",
            latitude: "29.008104",
            coordsPinned: "false",
            price: "3000",
          },
        },
      });
      const textOnlyEditRes = createMockRes();
      await listingsController.updateListing(textOnlyEditReq, textOnlyEditRes);
      const afterTextEdit = await Listing.findById(createdListing._id).lean();
      assert.strictEqual(afterTextEdit.location, "Ganga Nagar, Meerut");
      assert.deepStrictEqual(afterTextEdit.geometry.coordinates, [77.1892, 32.2432]);

      // Explicitly pinning new coordinates updates saved geometry
      const repinEditReq = createMockReq({
        user: hostUser,
        params: { id: createdListing.slug },
        body: {
          listing: {
            title: `Wizard Villa Updated ${suffix}`,
            category: "Mountains",
            description: "Updated description",
            totalRooms: "3",
            maxGuestsPerRoom: "2",
            country: "India",
            location: "Ganga Nagar, Meerut",
            longitude: "77.75674",
            latitude: "29.008104",
            coordsPinned: "true",
            price: "3000",
          },
        },
      });
      const repinEditRes = createMockRes();
      await listingsController.updateListing(repinEditReq, repinEditRes);
      const afterRepin = await Listing.findById(createdListing._id).lean();
      assert.deepStrictEqual(afterRepin.geometry.coordinates, [77.75674, 29.008104]);

      // Multi-room booking, server booking-quote, arrival time, and host approval timing requests
      const checkInFuture = futureUtcDate(35, 14, 0).toISOString().slice(0, 10);
      const checkOutFuture = futureUtcDate(37, 11, 0).toISOString().slice(0, 10);
      const multiCreateReq = createMockReq({
        user: guestOne,
        params: { id: String(createdListing._id) },
        body: {
          booking: {
            guestName: "Multi Room Guest",
            guestEmail: guestOne.email,
            guestPhone: "9876543210",
            checkIn: checkInFuture,
            checkOut: checkOutFuture,
            startTime: "14:00",
            endTime: "11:00",
            guests: "4",
            adults: "4",
            roomsBooked: "2",
            arrivalTime: "16:30",
            earlyCheckInRequested: "true",
            lateCheckOutRequested: "false",
            specialRequests: "Prefer rooms near garden",
          },
        },
      });
      const multiCreateRes = createMockRes();
      await bookingController.createBooking(multiCreateReq, multiCreateRes);
      const multiBooking = await Booking.findOne({
        listing: createdListing._id,
        guest: guestOne._id,
        roomsBooked: 2,
      });
      assert(multiBooking, "Multi-room booking should be created");
      assert.strictEqual(multiBooking.roomsBooked, 2);
      assert.strictEqual(multiBooking.arrivalTime, "16:30");
      assert.strictEqual(multiBooking.specialRequests, "Prefer rooms near garden");
      assert.strictEqual(multiBooking.timingRequest.earlyCheckInRequested, true);
      assert.strictEqual(multiBooking.timingRequest.lateCheckOutRequested, false);
      assert.strictEqual(multiBooking.timingRequest.status, "pending");

      // Confirm payment so the 2 rooms count toward active listing inventory
      await Booking.updateOne(
        { _id: multiBooking._id },
        { $set: { status: "confirmed", paymentStatus: "paid", confirmedAt: new Date() } },
      );

      // Server quote reports only 1 of 3 rooms left for those overlapping dates
      const quoteRes2 = createMockRes();
      await bookingController.getListingBookingQuote(
        createMockReq({
          user: guestTwo,
          params: { id: String(createdListing._id) },
          query: {
            checkIn: checkInFuture,
            checkOut: checkOutFuture,
            startTime: "14:00",
            endTime: "11:00",
            roomsBooked: "2",
            adults: "2",
          },
        }),
        quoteRes2,
      );
      assert.strictEqual(quoteRes2.statusCode, 200);
      assert.strictEqual(quoteRes2.body.totalRooms, 3);
      assert.strictEqual(quoteRes2.body.remainingRooms, 1);
      assert.strictEqual(quoteRes2.body.available, false);

      const quoteRes1 = createMockRes();
      await bookingController.getListingBookingQuote(
        createMockReq({
          user: guestTwo,
          params: { id: String(createdListing._id) },
          query: {
            checkIn: checkInFuture,
            checkOut: checkOutFuture,
            startTime: "14:00",
            endTime: "11:00",
            roomsBooked: "1",
            adults: "2",
          },
        }),
        quoteRes1,
      );
      assert.strictEqual(quoteRes1.statusCode, 200);
      assert.strictEqual(quoteRes1.body.available, true);
      assert.strictEqual(quoteRes1.body.quote.roomsBooked, 1);

      // Non-host cannot approve timing request; host approval updates status
      const intruderTimingRes = createMockRes();
      await bookingController.decideBookingTimingRequest(
        createMockReq({
          user: intruder,
          params: { id: String(multiBooking._id) },
          body: { decision: "approved" },
          headers: { accept: "application/json" },
        }),
        intruderTimingRes,
      );
      assert.strictEqual(intruderTimingRes.statusCode, 403);

      const hostTimingRes = createMockRes();
      await bookingController.decideBookingTimingRequest(
        createMockReq({
          user: hostUser,
          params: { id: String(multiBooking._id) },
          body: { decision: "approved", hostNote: "Room ready by 12:30 PM" },
          headers: { accept: "application/json" },
        }),
        hostTimingRes,
      );
      assert.strictEqual(hostTimingRes.statusCode, 200);
      const reviewedMulti = await Booking.findById(multiBooking._id).lean();
      assert.strictEqual(reviewedMulti.timingRequest.status, "approved");
      assert.strictEqual(reviewedMulti.timingRequest.hostNote, "Room ready by 12:30 PM");

      // Per-room guest limits (createdListing has totalRooms=3, maxGuestsPerRoom=2):
      // Test 1, 2, and 3 rooms + over-limit + <1 adult/room + counting all children + booking changes
      const limitCheckIn = futureUtcDate(50, 14, 0).toISOString().slice(0, 10);
      const limitCheckOut = futureUtcDate(51, 11, 0).toISOString().slice(0, 10);

      // 1 room (limit 2): 1 adult + 1 child allowed; 2 adults + 1 child & 1 adult + 2 children rejected with Add another room
      const r1OkQuote = createMockRes();
      await bookingController.getListingBookingQuote(
        createMockReq({
          user: guestTwo,
          params: { id: String(createdListing._id) },
          query: { checkIn: limitCheckIn, checkOut: limitCheckOut, roomsBooked: "1", adults: "1", children: "1" },
        }),
        r1OkQuote,
      );
      assert.strictEqual(r1OkQuote.body.available, true);

      // Infants (Under 2) are NOT included in room guest limit: 2 adults + 1 infant allowed in 1 room (max 2)
      const r1WithInfantQuote = createMockRes();
      await bookingController.getListingBookingQuote(
        createMockReq({
          user: guestTwo,
          params: { id: String(createdListing._id) },
          query: { checkIn: limitCheckIn, checkOut: limitCheckOut, roomsBooked: "1", adults: "2", children: "0", infants: "1" },
        }),
        r1WithInfantQuote,
      );
      assert.strictEqual(r1WithInfantQuote.body.available, true);

      const r1OverHold = await bookingController.acquireRoomHold({
        listingId: String(createdListing._id),
        userId: guestTwo._id,
        bookingPayload: {
          guestName: "Over One",
          guestEmail: guestTwo.email,
          guestPhone: "9876543211",
          checkIn: limitCheckIn,
          checkOut: limitCheckOut,
          roomsBooked: "1",
          adults: "1",
          children: "2", // All children count: 1 + 2 = 3 > 1*2
        },
      });
      assert.strictEqual(r1OverHold.ok, false);
      assert.strictEqual(r1OverHold.statusCode, 400);
      assert(r1OverHold.message.includes("Add another room"));

      const r1OverQuote = createMockRes();
      await bookingController.getListingBookingQuote(
        createMockReq({
          user: guestTwo,
          params: { id: String(createdListing._id) },
          query: { checkIn: limitCheckIn, checkOut: limitCheckOut, roomsBooked: "1", adults: "2", children: "1" },
        }),
        r1OverQuote,
      );
      assert.strictEqual(r1OverQuote.body.available, false);
      assert.strictEqual(r1OverQuote.body.canAddRoom, true);
      assert.strictEqual(r1OverQuote.body.quote.roomsBooked, 1);

      // 2 rooms (limit 4): 2 adults + 2 children OK; 1 adult + 2 children (< 1 adult/room) rejected; 3 adults + 2 children (5>4) rejected
      const r2OkQuote = createMockRes();
      await bookingController.getListingBookingQuote(
        createMockReq({
          user: guestTwo,
          params: { id: String(createdListing._id) },
          query: { checkIn: limitCheckIn, checkOut: limitCheckOut, roomsBooked: "2", adults: "2", children: "2" },
        }),
        r2OkQuote,
      );
      assert.strictEqual(r2OkQuote.body.available, true);

      const r2MinAdult = await bookingController.acquireRoomHold({
        listingId: String(createdListing._id),
        userId: guestTwo._id,
        bookingPayload: {
          guestName: "Single Adult",
          guestEmail: guestTwo.email,
          guestPhone: "9876543211",
          checkIn: limitCheckIn,
          checkOut: limitCheckOut,
          roomsBooked: "2",
          adults: "1",
          children: "2",
        },
      });
      assert.strictEqual(r2MinAdult.ok, false);
      assert.strictEqual(r2MinAdult.statusCode, 400);
      assert(r2MinAdult.message.includes("1 adult is required per room"));

      const r2Over = await bookingController.acquireRoomHold({
        listingId: String(createdListing._id),
        userId: guestTwo._id,
        bookingPayload: {
          guestName: "Over Two",
          guestEmail: guestTwo.email,
          guestPhone: "9876543211",
          checkIn: limitCheckIn,
          checkOut: limitCheckOut,
          roomsBooked: "2",
          adults: "3",
          children: "2",
        },
      });
      assert.strictEqual(r2Over.ok, false);
      assert.strictEqual(r2Over.statusCode, 400);

      // 3 rooms (limit 6): 3 adults + 3 children OK; 2 adults + 4 children rejected; 4 adults + 3 children (7>6) rejected with canAddRoom=false
      const r3OkHold = await bookingController.acquireRoomHold({
        listingId: String(createdListing._id),
        userId: guestTwo._id,
        bookingPayload: {
          guestName: "Three Rooms",
          guestEmail: guestTwo.email,
          guestPhone: "9876543211",
          checkIn: limitCheckIn,
          checkOut: limitCheckOut,
          roomsBooked: "3",
          adults: "3",
          children: "3",
        },
      });
      assert.strictEqual(r3OkHold.ok, true);
      assert.strictEqual(r3OkHold.booking.roomsBooked, 3);
      assert.strictEqual(r3OkHold.booking.guests, 6);

      // Modifying that booking past limits via createBookingPaymentOrder (over-limit or <1 adult/room) is rejected
      const r3ChangeOver = await bookingController.acquireRoomHold({
        listingId: String(createdListing._id),
        userId: guestTwo._id,
        existingBookingId: r3OkHold.booking._id,
        bookingPayload: {
          guestName: "Three Rooms",
          guestEmail: guestTwo.email,
          guestPhone: "9876543211",
          checkIn: limitCheckIn,
          checkOut: limitCheckOut,
          roomsBooked: "3",
          adults: "4",
          children: "3", // 7 > 3*2
        },
      });
      assert.strictEqual(r3ChangeOver.ok, false);
      assert.strictEqual(r3ChangeOver.statusCode, 400);

      const r3ChangeMinAdult = await bookingController.acquireRoomHold({
        listingId: String(createdListing._id),
        userId: guestTwo._id,
        existingBookingId: r3OkHold.booking._id,
        bookingPayload: {
          guestName: "Three Rooms",
          guestEmail: guestTwo.email,
          guestPhone: "9876543211",
          checkIn: limitCheckIn,
          checkOut: limitCheckOut,
          roomsBooked: "3",
          adults: "2",
          children: "4",
        },
      });
      assert.strictEqual(r3ChangeMinAdult.ok, false);
      assert.strictEqual(r3ChangeMinAdult.statusCode, 400);

      const r3QuoteOver = createMockRes();
      await bookingController.getListingBookingQuote(
        createMockReq({
          user: guestTwo,
          params: { id: String(createdListing._id) },
          query: { checkIn: limitCheckIn, checkOut: limitCheckOut, roomsBooked: "3", adults: "4", children: "3" },
        }),
        r3QuoteOver,
      );
      assert.strictEqual(r3QuoteOver.body.available, false);
      assert.strictEqual(r3QuoteOver.body.canAddRoom, false);
    }

    console.log("ALL 6 TASK 2 FEATURE TEST SUITES PASSED!");
  } finally {
    const reviews = await Review.find({ listing: { $in: createdListingIds } }).select("_id").lean();
    await Promise.all([
      HostBlock.deleteMany({ listingId: { $in: createdListingIds } }),
      BookingExtensionHold.deleteMany({ listingId: { $in: createdListingIds } }),
      Booking.deleteMany({ listing: { $in: createdListingIds } }),
      Review.deleteMany({ _id: { $in: reviews.map((r) => r._id) } }),
      Listing.deleteMany({ _id: { $in: createdListingIds } }),
      User.deleteMany({ _id: { $in: createdUserIds } }),
    ]);
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error("Feature test suite failed:", err);
  process.exitCode = 1;
});
