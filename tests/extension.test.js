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
const crypto = require("crypto");
const mongoose = require("mongoose");
const Listing = require("../models/listing.js");
const Booking = require("../models/booking.js");
const BookingExtensionHold = require("../models/bookingExtensionHold.js");
const razorpayService = require("../utils/razorpay.js");
const mailerService = require("../utils/mailer.js");
const { cleanupExpiredExtensionHolds } = require("../utils/bookingExtensions.js");

if (!process.env.MAP_TOKEN) {
  process.env.MAP_TOKEN = "pk.eyJ1Ijoic21va2UiLCJhIjoic21va2UifQ.c21va2U";
}

const bookingController = require("../controllers/bookings.js");
const listingsController = require("../controllers/listings.js");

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
    throw new Error(
      `Refusing to run: DB name "${dbName}" must contain "test".`,
    );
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
    redirect(url) {
      this.redirected = url;
      return this;
    },
  };
}

function createListingFixture({
  title = "Extension Test Stay",
  price = 4000,
  totalRooms = 1,
  location = "ExtTestCity",
  turnoverBufferMinutes = 0,
  discounts,
  extensionPricing,
} = {}) {
  return Listing.create({
    title,
    description: "Booking extension integration test listing",
    price,
    totalRooms,
    turnoverBufferMinutes,
    ...(discounts ? { discounts } : {}),
    ...(extensionPricing ? { extensionPricing } : {}),
    location,
    country: "India",
    owner: new mongoose.Types.ObjectId(),
    geometry: { type: "Point", coordinates: [73.8278, 15.4909] },
  });
}

function createConfirmedBookingFixture({
  listingId,
  guestId = new mongoose.Types.ObjectId(),
  startAt = new Date("2027-07-10T14:00:00.000Z"),
  endAt = new Date("2027-07-11T11:00:00.000Z"),
  totalAmount = 4200,
  subtotal = 4000,
  gstRate = 0.05,
  gstAmount = 200,
} = {}) {
  return Booking.create({
    listing: listingId,
    guest: guestId,
    guestName: "Test Guest",
    guestNames: ["Test Guest"],
    guestDetails: [{ name: "Test Guest", age: 29, gender: "male" }],
    guestEmail: "extguest@example.test",
    guestPhone: "9876543210",
    checkIn: new Date(Date.UTC(startAt.getUTCFullYear(), startAt.getUTCMonth(), startAt.getUTCDate())),
    checkOut: new Date(Date.UTC(endAt.getUTCFullYear(), endAt.getUTCMonth(), endAt.getUTCDate())),
    startAt,
    endAt,
    guests: 1,
    subtotal,
    gstRate,
    gstAmount,
    totalAmount,
    status: "confirmed",
    paymentStatus: "paid",
    razorpayOrderId: `order_orig_${crypto.randomUUID().slice(0, 8)}`,
    razorpayPaymentId: `pay_orig_${crypto.randomUUID().slice(0, 8)}`,
    confirmedAt: new Date(),
  });
}

async function run() {
  const { testMongoUrl, dbName } = validateTestMongoUrl(process.env.TEST_MONGO_URL);
  console.log(`Running Smart Extension Engine tests on db="${dbName}"...`);
  await mongoose.connect(testMongoUrl, { serverSelectionTimeoutMS: 5000 });

  // Stub external services safely
  mailerService.deliverMail = async () => ({ sent: false, stubbed: true });
  mailerService.sendBookingConfirmationEmail = async () => ({ sent: true, stubbed: true });
  razorpayService.isRazorpayConfigured = () => true;
  razorpayService.getRazorpayKeyId = () => "rzp_test_extension";
  razorpayService.getRazorpayWebhookSecret = () => "whsec_extension_test";

  let orderCalls = 0;
  let refundCalls = 0;
  let shouldFailOrderCreation = false;

  razorpayService.createRazorpayOrder = async ({ amountInPaise, receipt, notes }) => {
    orderCalls += 1;
    if (shouldFailOrderCreation) {
      const err = new Error("Razorpay gateway unavailable");
      err.statusCode = 502;
      throw err;
    }
    return {
      id: `order_ext_${crypto.randomUUID().slice(0, 10)}`,
      amount: amountInPaise,
      currency: "INR",
      receipt,
      notes,
    };
  };
  razorpayService.verifyRazorpaySignature = ({ orderId, paymentId, signature }) =>
    Boolean(orderId && paymentId && signature === `valid_sig_${orderId}_${paymentId}`);
  razorpayService.verifyRazorpayWebhookSignature = () => true;
  razorpayService.refundRazorpayPayment = async ({ paymentId }) => {
    refundCalls += 1;
    return { id: `rfnd_ext_${paymentId}` };
  };

  const createdListingIds = [];
  const createdBookingIds = [];

  try {
    // 1. Available +6-hour extension & 6. Successful extension updates original booking
    {
      const listing = await createListingFixture({ price: 4000, totalRooms: 1 });
      createdListingIds.push(listing._id);
      const guestId = new mongoose.Types.ObjectId();
      const booking = await createConfirmedBookingFixture({
        listingId: listing._id,
        guestId,
        startAt: new Date("2027-07-10T14:00:00.000Z"),
        endAt: new Date("2027-07-11T11:00:00.000Z"),
        totalAmount: 4200,
      });
      createdBookingIds.push(booking._id);

      const checkRes = createMockRes();
      await bookingController.checkBookingExtension(
        { params: { id: String(booking._id) }, user: { _id: guestId, username: "g1" }, body: { type: "hours_6" } },
        checkRes,
      );
      assert.strictEqual(checkRes.statusCode, 200);
      assert.strictEqual(checkRes.body.available, true);
      assert.strictEqual(checkRes.body.durationLabel, "6 hours");
      assert.strictEqual(checkRes.body.baseSubtotal, 1200); // 30% of 4000 nightly
      assert.strictEqual(checkRes.body.totalAmount, 1260); // 1200 + 5% GST
      assert.strictEqual(checkRes.body.roomChangeRequired, false);

      const holdRes = createMockRes();
      await bookingController.createBookingExtensionHold(
        { params: { id: String(booking._id) }, user: { _id: guestId, username: "g1" }, body: { type: "hours_6" } },
        holdRes,
      );
      assert.strictEqual(holdRes.statusCode, 200);
      assert(holdRes.body.holdId);
      assert(holdRes.body.orderId);

      const paymentId = "pay_ext_6h_1";
      const verifyRes = createMockRes();
      await bookingController.verifyBookingExtensionPayment(
        {
          params: { id: String(booking._id), holdId: holdRes.body.holdId },
          user: { _id: guestId },
          body: {
            razorpay_order_id: holdRes.body.orderId,
            razorpay_payment_id: paymentId,
            razorpay_signature: `valid_sig_${holdRes.body.orderId}_${paymentId}`,
          },
        },
        verifyRes,
      );
      assert.strictEqual(verifyRes.statusCode, 200);
      assert.strictEqual(verifyRes.body.totalAmount, 5460);

      const updated = await Booking.findById(booking._id).lean();
      assert.strictEqual(updated.endAt.toISOString(), "2027-07-11T17:00:00.000Z");
      assert.strictEqual(updated.totalAmount, 5460);
      assert.strictEqual(updated.extensions.length, 1);

      const holdDoc = await BookingExtensionHold.findById(holdRes.body.holdId).lean();
      assert.strictEqual(holdDoc.status, "PAID");
      console.log("PASS Test 1 & 6: Available +6h extension & original booking updated");
    }

    // 2. Available +1-night extension
    {
      const listing = await createListingFixture({ price: 4000, totalRooms: 1 });
      createdListingIds.push(listing._id);
      const guestId = new mongoose.Types.ObjectId();
      const booking = await createConfirmedBookingFixture({
        listingId: listing._id,
        guestId,
        startAt: new Date("2027-07-15T14:00:00.000Z"),
        endAt: new Date("2027-07-16T11:00:00.000Z"),
        totalAmount: 4200,
      });
      createdBookingIds.push(booking._id);

      const checkRes = createMockRes();
      await bookingController.checkBookingExtension(
        { params: { id: String(booking._id) }, user: { _id: guestId }, body: { type: "night_1" } },
        checkRes,
      );
      assert.strictEqual(checkRes.statusCode, 200);
      assert.strictEqual(checkRes.body.newEndAt, "2027-07-17T11:00:00.000Z");
      assert.strictEqual(checkRes.body.totalAmount, 4200);
      console.log("PASS Test 2: Available +1-night extension");
    }

    // 3, 4, 5. Fully unavailable => 409, no Razorpay order created, original booking unchanged
    {
      const listing = await createListingFixture({ price: 4000, totalRooms: 1 });
      createdListingIds.push(listing._id);
      const guest1 = new mongoose.Types.ObjectId();
      const booking1 = await createConfirmedBookingFixture({
        listingId: listing._id,
        guestId: guest1,
        startAt: new Date("2027-07-20T14:00:00.000Z"),
        endAt: new Date("2027-07-21T11:00:00.000Z"),
        totalAmount: 4200,
      });
      const booking2 = await createConfirmedBookingFixture({
        listingId: listing._id,
        startAt: new Date("2027-07-21T11:00:00.000Z"), // starts immediately at 11:00
        endAt: new Date("2027-07-22T11:00:00.000Z"),
        totalAmount: 4200,
      });
      createdBookingIds.push(booking1._id, booking2._id);

      const ordersBefore = orderCalls;
      const holdRes = createMockRes();
      await bookingController.createBookingExtensionHold(
        { params: { id: String(booking1._id) }, user: { _id: guest1 }, body: { type: "hours_6" } },
        holdRes,
      );
      assert.strictEqual(holdRes.statusCode, 409);
      assert.strictEqual(holdRes.body.available, false);
      assert.strictEqual(orderCalls, ordersBefore, "No Razorpay order when unavailable");

      const originalAfter = await Booking.findById(booking1._id).lean();
      assert.strictEqual(originalAfter.endAt.toISOString(), "2027-07-21T11:00:00.000Z");
      assert.strictEqual(originalAfter.totalAmount, 4200);
      assert.strictEqual(originalAfter.status, "confirmed");
      console.log("PASS Tests 3, 4 & 5: 409 on unavailable, 0 orders, original booking intact");
    }

    // 7 & 12. Failed payment & Razorpay order failure release only extension hold (never refund / never touch booking)
    {
      const listing = await createListingFixture({ price: 4000, totalRooms: 1 });
      createdListingIds.push(listing._id);
      const guestId = new mongoose.Types.ObjectId();
      const booking = await createConfirmedBookingFixture({
        listingId: listing._id,
        guestId,
        startAt: new Date("2027-07-25T14:00:00.000Z"),
        endAt: new Date("2027-07-26T11:00:00.000Z"),
        totalAmount: 4200,
      });
      createdBookingIds.push(booking._id);

      const refundsBefore = refundCalls;
      // 12: Razorpay order creation failure releases hold
      shouldFailOrderCreation = true;
      const failOrderRes = createMockRes();
      await bookingController.createBookingExtensionHold(
        { params: { id: String(booking._id) }, user: { _id: guestId }, body: { type: "hours_6" } },
        failOrderRes,
      );
      shouldFailOrderCreation = false;
      assert.strictEqual(failOrderRes.statusCode, 502);
      const failedOrderHold = await BookingExtensionHold.findOne({ bookingId: booking._id }).lean();
      assert.strictEqual(failedOrderHold.status, "CANCELLED");

      // 7: Client payment failed releases only extension hold
      const holdRes = createMockRes();
      await bookingController.createBookingExtensionHold(
        { params: { id: String(booking._id) }, user: { _id: guestId }, body: { type: "hours_6" } },
        holdRes,
      );
      assert.strictEqual(holdRes.statusCode, 200);

      const failRes = createMockRes();
      await bookingController.failOrCancelBookingExtensionHold(
        {
          params: { id: String(booking._id), holdId: holdRes.body.holdId },
          user: { _id: guestId },
          body: { reason: "Card declined" },
        },
        failRes,
      );
      assert.strictEqual(failRes.statusCode, 200);
      assert.strictEqual(failRes.body.released, true);
      assert.strictEqual(failRes.body.status, "CANCELLED");
      assert.strictEqual(refundCalls, refundsBefore, "Must never refund unpaid failed payment");

      const intactBooking = await Booking.findById(booking._id).lean();
      assert.strictEqual(intactBooking.status, "confirmed");
      assert.strictEqual(intactBooking.endAt.toISOString(), "2027-07-26T11:00:00.000Z");
      console.log("PASS Tests 7 & 12: Order failure & payment failure release only hold");
    }

    // 8 & 9. Abandoned hold blocks concurrent booking until expired at 15 min, then cleanup frees it
    {
      const listing = await createListingFixture({ price: 4000, totalRooms: 1 });
      createdListingIds.push(listing._id);
      const guest1 = new mongoose.Types.ObjectId();
      const guest2 = new mongoose.Types.ObjectId();
      const booking = await createConfirmedBookingFixture({
        listingId: listing._id,
        guestId: guest1,
        startAt: new Date("2027-08-01T14:00:00.000Z"),
        endAt: new Date("2027-08-02T11:00:00.000Z"),
      });
      createdBookingIds.push(booking._id);

      const holdRes = createMockRes();
      await bookingController.createBookingExtensionHold(
        { params: { id: String(booking._id) }, user: { _id: guest1 }, body: { type: "night_1" } },
        holdRes,
      );
      assert.strictEqual(holdRes.statusCode, 200);

      // 9: Concurrent normal booking during active 15m extension hold is blocked (409)
      const competingHold = await bookingController.acquireRoomHold({
        listingId: String(listing._id),
        userId: guest2,
        bookingPayload: {
          guestName: "Competing Guest",
          guestNames: ["Competing Guest"],
          guestAges: [28],
          guestGenders: ["female"],
          guestEmail: "comp@example.test",
          guestPhone: "9876543211",
          checkIn: "2027-08-02",
          checkOut: "2027-08-03",
          startTime: "14:00",
          endTime: "11:00",
          guests: 1,
        },
      });
      assert.strictEqual(competingHold.ok, false);
      assert.strictEqual(competingHold.statusCode, 409);

      // 8: Simulate 15+ minutes passing => cleanup worker marks EXPIRED => competing booking succeeds
      await BookingExtensionHold.updateOne(
        { _id: holdRes.body.holdId },
        { $set: { expiresAt: new Date(Date.now() - 1000) } },
      );
      const cleanup = await cleanupExpiredExtensionHolds(new Date());
      assert(cleanup.modifiedCount >= 1);
      const expiredHold = await BookingExtensionHold.findById(holdRes.body.holdId).lean();
      assert.strictEqual(expiredHold.status, "EXPIRED");

      const retryHold = await bookingController.acquireRoomHold({
        listingId: String(listing._id),
        userId: guest2,
        bookingPayload: {
          guestName: "Competing Guest",
          guestNames: ["Competing Guest"],
          guestAges: [28],
          guestGenders: ["female"],
          guestEmail: "comp@example.test",
          guestPhone: "9876543211",
          checkIn: "2027-08-02",
          checkOut: "2027-08-03",
          startTime: "14:00",
          endTime: "11:00",
          guests: 1,
        },
      });
      assert.strictEqual(retryHold.ok, true);
      createdBookingIds.push(retryHold.booking._id);
      console.log("PASS Tests 8 & 9: Active hold blocks concurrent booking; 15m expiry frees slot");
    }

    // 10. Duplicate Razorpay webhook does not extend twice
    {
      const listing = await createListingFixture({ price: 4000, totalRooms: 1 });
      createdListingIds.push(listing._id);
      const guestId = new mongoose.Types.ObjectId();
      const booking = await createConfirmedBookingFixture({
        listingId: listing._id,
        guestId,
        startAt: new Date("2027-08-10T14:00:00.000Z"),
        endAt: new Date("2027-08-11T11:00:00.000Z"),
        totalAmount: 4200,
      });
      createdBookingIds.push(booking._id);

      const holdRes = createMockRes();
      await bookingController.createBookingExtensionHold(
        { params: { id: String(booking._id) }, user: { _id: guestId }, body: { type: "hours_6" } },
        holdRes,
      );
      const webhookPayload = {
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: "pay_ext_webhook_dup",
              order_id: holdRes.body.orderId,
              amount: holdRes.body.amountInPaise,
              notes: { purpose: "booking_extension", extensionHoldId: holdRes.body.holdId },
            },
          },
          order: { entity: { id: holdRes.body.orderId, amount: holdRes.body.amountInPaise } },
        },
      };
      const wRes1 = createMockRes();
      const wRes2 = createMockRes();
      await Promise.all([
        bookingController.handleRazorpayWebhook(
          { headers: { "x-razorpay-signature": "valid" }, body: webhookPayload },
          wRes1,
        ),
        bookingController.handleRazorpayWebhook(
          { headers: { "x-razorpay-signature": "valid" }, body: webhookPayload },
          wRes2,
        ),
      ]);
      const finalBooking = await Booking.findById(booking._id).lean();
      assert.strictEqual(finalBooking.totalAmount, 5460, "Must extend once, never twice");
      assert.strictEqual(finalBooking.endAt.toISOString(), "2027-08-11T17:00:00.000Z");
      assert.strictEqual(finalBooking.extensions.length, 1);
      console.log("PASS Test 10: Duplicate Razorpay webhook is strictly idempotent");
    }

    // 11. Payment success racing with hold expiry (Case A: still free => confirm; Case B: expired & taken => auto-refund extension only)
    {
      const listing = await createListingFixture({ price: 4000, totalRooms: 1 });
      createdListingIds.push(listing._id);
      const guestA = new mongoose.Types.ObjectId();
      const bookingA = await createConfirmedBookingFixture({
        listingId: listing._id,
        guestId: guestA,
        startAt: new Date("2027-08-15T14:00:00.000Z"),
        endAt: new Date("2027-08-16T11:00:00.000Z"),
        totalAmount: 4200,
      });
      createdBookingIds.push(bookingA._id);

      // Case A: Hold expired timestamp & cleanup marked EXPIRED, capacity still free => captured payment confirms extension!
      const holdA = createMockRes();
      await bookingController.createBookingExtensionHold(
        { params: { id: String(bookingA._id) }, user: { _id: guestA }, body: { type: "hours_6" } },
        holdA,
      );
      await BookingExtensionHold.updateOne(
        { _id: holdA.body.holdId },
        { $set: { expiresAt: new Date(Date.now() - 1000) } },
      );
      await cleanupExpiredExtensionHolds(new Date());
      const verifyA = createMockRes();
      await bookingController.verifyBookingExtensionPayment(
        {
          params: { id: String(bookingA._id), holdId: holdA.body.holdId },
          user: { _id: guestA },
          body: {
            razorpay_order_id: holdA.body.orderId,
            razorpay_payment_id: "pay_race_free",
            razorpay_signature: `valid_sig_${holdA.body.orderId}_pay_race_free`,
          },
        },
        verifyA,
      );
      assert.strictEqual(verifyA.statusCode, 200);
      assert.strictEqual(verifyA.body.totalAmount, 5460);

      // Case B: Hold expired AND taken by another guest before late payment arrives => refunds extension only, booking A untouched
      const holdB = createMockRes();
      await bookingController.createBookingExtensionHold(
        { params: { id: String(bookingA._id) }, user: { _id: guestA }, body: { type: "hours_6" } },
        holdB,
      );
      await BookingExtensionHold.updateOne(
        { _id: holdB.body.holdId },
        { $set: { expiresAt: new Date(Date.now() - 1000) } },
      );
      await cleanupExpiredExtensionHolds(new Date());
      // Another booking takes 17:00..23:00
      const blocker = await createConfirmedBookingFixture({
        listingId: listing._id,
        startAt: new Date("2027-08-16T17:00:00.000Z"),
        endAt: new Date("2027-08-17T11:00:00.000Z"),
      });
      createdBookingIds.push(blocker._id);

      const refundsBefore = refundCalls;
      const lateVerify = createMockRes();
      await bookingController.verifyBookingExtensionPayment(
        {
          params: { id: String(bookingA._id), holdId: holdB.body.holdId },
          user: { _id: guestA },
          body: {
            razorpay_order_id: holdB.body.orderId,
            razorpay_payment_id: "pay_race_taken",
            razorpay_signature: `valid_sig_${holdB.body.orderId}_pay_race_taken`,
          },
        },
        lateVerify,
      );
      assert.strictEqual(lateVerify.statusCode, 409);
      assert.strictEqual(lateVerify.body.refunded, true);
      assert.strictEqual(refundCalls, refundsBefore + 1);
      const afterBookingA = await Booking.findById(bookingA._id).lean();
      assert.strictEqual(afterBookingA.status, "confirmed");
      assert.strictEqual(afterBookingA.endAt.toISOString(), "2027-08-16T17:00:00.000Z");
      console.log("PASS Test 11: Payment vs hold expiry race (confirm if free, auto-refund if taken)");
    }

    // 13 & 16. Partial extension suggestion + Nearby available stays search & redirect params
    {
      const stayFull = await createListingFixture({
        title: "Sold Out Villa",
        price: 4000,
        totalRooms: 1,
        location: "GoaExtZone",
        turnoverBufferMinutes: 60, // 1h cleaning buffer before next check-in at 16:00 => available until 15:00 (+4h)
      });
      const stayNearbyAvailable = await createListingFixture({
        title: "Nearby Available Villa",
        price: 3500,
        totalRooms: 1,
        location: "GoaExtZone",
      });
      createdListingIds.push(stayFull._id, stayNearbyAvailable._id);

      const guestId = new mongoose.Types.ObjectId();
      const origBooking = await createConfirmedBookingFixture({
        listingId: stayFull._id,
        guestId,
        startAt: new Date("2027-08-20T14:00:00.000Z"),
        endAt: new Date("2027-08-21T11:00:00.000Z"),
      });
      const nextBooking = await createConfirmedBookingFixture({
        listingId: stayFull._id,
        startAt: new Date("2027-08-21T16:00:00.000Z"), // 4:00 PM UTC next check-in
        endAt: new Date("2027-08-22T11:00:00.000Z"),
      });
      createdBookingIds.push(origBooking._id, nextBooking._id);

      const checkPartialRes = createMockRes();
      await bookingController.checkBookingExtension(
        { params: { id: String(origBooking._id) }, user: { _id: guestId }, body: { type: "night_1" } },
        checkPartialRes,
      );
      assert.strictEqual(checkPartialRes.statusCode, 409);
      assert(checkPartialRes.body.partialSuggestion, "Must return partial extension suggestion");
      assert.strictEqual(checkPartialRes.body.partialSuggestion.endAt, "2027-08-21T15:00:00.000Z");
      assert(checkPartialRes.body.partialSuggestion.message.includes("3:00 PM UTC"));
      assert(checkPartialRes.body.partialSuggestion.message.includes("4 hours"));

      // Nearby redirect URL preserves startAt=oldEndAt&endAt=newEndAt & filters index results by availability
      const nearby = checkPartialRes.body.nearbyStays;
      assert(nearby && nearby.redirectUrl.includes("startAt=2027-08-21T11%3A00%3A00.000Z"));
      assert(nearby.redirectUrl.includes("endAt=2027-08-22T11%3A00%3A00.000Z"));

      const indexRes = createMockRes();
      await listingsController.index(
        {
          query: {
            q: "GoaExtZone",
            startAt: "2027-08-21T11:00:00.000Z",
            endAt: "2027-08-22T11:00:00.000Z",
          },
          flash: () => {},
        },
        indexRes,
      );
      assert.strictEqual(indexRes.rendered.view, "listings/index.ejs");
      const returnedIds = indexRes.rendered.data.allListings.map((l) => String(l._id));
      assert(!returnedIds.includes(String(stayFull._id)), "Sold-out stay excluded");
      assert(returnedIds.includes(String(stayNearbyAvailable._id)), "Nearby available stay shown");

      // Accepting partial suggestion creates a valid hold & pays cleanly
      const acceptPartialRes = createMockRes();
      await bookingController.createBookingExtensionHold(
        {
          params: { id: String(origBooking._id) },
          user: { _id: guestId },
          body: { type: "partial", endAt: checkPartialRes.body.partialSuggestion.endAt },
        },
        acceptPartialRes,
      );
      assert.strictEqual(acceptPartialRes.statusCode, 200);
      console.log("PASS Tests 13 & 16: Partial extension (+4h before 4PM with 1h buffer) & nearby availability search");
    }

    // 14 & 15. Multi-room extension availability + Room-change warning
    {
      const multiListing = await createListingFixture({ price: 4000, totalRooms: 2 });
      createdListingIds.push(multiListing._id);
      const guestA = new mongoose.Types.ObjectId();
      const bookingA = await createConfirmedBookingFixture({
        listingId: multiListing._id,
        guestId: guestA,
        startAt: new Date("2027-09-01T14:00:00.000Z"),
        endAt: new Date("2027-09-02T11:00:00.000Z"),
      });
      // Another guest takes 1 of the 2 rooms starting at 11:00 => 1 room still free!
      const bookingB = await createConfirmedBookingFixture({
        listingId: multiListing._id,
        startAt: new Date("2027-09-02T11:00:00.000Z"),
        endAt: new Date("2027-09-03T11:00:00.000Z"),
      });
      createdBookingIds.push(bookingA._id, bookingB._id);

      const multiCheck = createMockRes();
      await bookingController.checkBookingExtension(
        { params: { id: String(bookingA._id) }, user: { _id: guestA }, body: { type: "night_1" } },
        multiCheck,
      );
      assert.strictEqual(multiCheck.statusCode, 200);
      assert.strictEqual(multiCheck.body.available, true);
      assert.strictEqual(multiCheck.body.roomChangeRequired, true);
      assert.strictEqual(
        multiCheck.body.roomChangeNotice,
        "Room change may apply for the extended duration.",
      );
      console.log("PASS Tests 14 & 15: Multi-room extension succeeds with room-change warning");
    }

    // 17 & 18. Two simultaneous extension attempts for last room + multiple overlapping bookings
    {
      const raceListing = await createListingFixture({ price: 4000, totalRooms: 2 });
      createdListingIds.push(raceListing._id);
      const guest1 = new mongoose.Types.ObjectId();
      const guest2 = new mongoose.Types.ObjectId();
      const b1 = await createConfirmedBookingFixture({
        listingId: raceListing._id,
        guestId: guest1,
        startAt: new Date("2027-09-10T14:00:00.000Z"),
        endAt: new Date("2027-09-11T11:00:00.000Z"),
      });
      const b2 = await createConfirmedBookingFixture({
        listingId: raceListing._id,
        guestId: guest2,
        startAt: new Date("2027-09-10T14:00:00.000Z"),
        endAt: new Date("2027-09-11T11:00:00.000Z"),
      });
      // Already 1 room occupied in the extension interval => only 1 room remains for b1 OR b2!
      const b3 = await createConfirmedBookingFixture({
        listingId: raceListing._id,
        startAt: new Date("2027-09-11T12:00:00.000Z"),
        endAt: new Date("2027-09-12T11:00:00.000Z"),
      });
      createdBookingIds.push(b1._id, b2._id, b3._id);

      const r1 = createMockRes();
      const r2 = createMockRes();
      await Promise.all([
        bookingController.createBookingExtensionHold(
          { params: { id: String(b1._id) }, user: { _id: guest1 }, body: { type: "night_1" } },
          r1,
        ),
        bookingController.createBookingExtensionHold(
          { params: { id: String(b2._id) }, user: { _id: guest2 }, body: { type: "night_1" } },
          r2,
        ),
      ]);

      const statuses = [r1.statusCode, r2.statusCode].sort();
      assert.deepStrictEqual(statuses, [200, 409], "Strictly 1 concurrent extension acquires the last room");
      console.log("PASS Tests 17 & 18: Concurrent extension race & overlapping interval peak check");
    }

    // 19 & 20. Hybrid Dynamic Extension Pricing (+6h rule/cap, +12h hourly/60% fallback, +1 night, custom min/rates, non-stackable discounts, pre-order revalidation)
    {
      const hybridListing = await createListingFixture({
        title: "Hybrid Pricing Suite",
        price: 4000,
        totalRooms: 1,
        discounts: {
          longStay3Percent: 10,
          weeklyPercent: 20,
          weekdayPercent: 5,
        },
        extensionPricing: {
          hourlyRate: 100, // 6*100 = 600 < 30% (1200) -> +6h uses 1200; +12h uses 12*100 = 1200
          minCharge: 0,
          hours6Percent: 30,
          hours12Percent: 60,
        },
      });

      const guestHybrid = new mongoose.Types.ObjectId();
      // 3-night stay on Fri..Mon, so cumulative stay qualifies for 10% (single best non-stackable discount)
      const hybridBooking = await createConfirmedBookingFixture({
        listingId: hybridListing._id,
        guestId: guestHybrid,
        startAt: new Date("2027-09-17T14:00:00.000Z"), // Fri
        endAt: new Date("2027-09-20T11:00:00.000Z"), // Mon
        subtotal: 10800,
        totalAmount: 11340,
      });
      createdBookingIds.push(hybridBooking._id);

      // +6h with hourlyRate=100 (600 < 30%*4000=1200): uses 1200 floor -> 10% single discount => 1080 subtotal, +5% GST (54) = 1134 (zero hidden fees, zero duplicate discount)
      const res6Floor = createMockRes();
      await bookingController.checkBookingExtension(
        { params: { id: String(hybridBooking._id) }, user: { _id: guestHybrid }, body: { type: "hours_6" } },
        res6Floor,
      );
      assert.strictEqual(res6Floor.statusCode, 200);
      assert.strictEqual(res6Floor.body.nightlyRate, 4000);
      assert.strictEqual(res6Floor.body.hourlyRateApplied, 100);
      assert(res6Floor.body.pricingFormulaDetail && res6Floor.body.pricingFormulaDetail.includes("1,200"));
      assert.strictEqual(res6Floor.body.baseSubtotal, 1200);
      assert.strictEqual(res6Floor.body.discountPercent, 10);
      assert.strictEqual(res6Floor.body.discountAmount, 120);
      assert.strictEqual(res6Floor.body.subtotal, 1080);
      assert.strictEqual(res6Floor.body.gstAmount, 54);
      assert.strictEqual(res6Floor.body.totalAmount, 1134);
      assert.strictEqual(
        res6Floor.body.baseSubtotal - res6Floor.body.discountAmount + res6Floor.body.gstAmount,
        res6Floor.body.totalAmount,
      );

      // Verify pre-payment order revalidation produces exact Razorpay amountInPaise matching totalAmount * 100
      const floorHoldRes = createMockRes();
      await bookingController.createBookingExtensionHold(
        { params: { id: String(hybridBooking._id) }, user: { _id: guestHybrid }, body: { type: "hours_6" } },
        floorHoldRes,
      );
      assert.strictEqual(floorHoldRes.statusCode, 200);
      assert.strictEqual(floorHoldRes.body.amountInPaise, floorHoldRes.body.totalAmount * 100);
      assert.strictEqual(floorHoldRes.body.totalAmount, 1134);
      await BookingExtensionHold.findByIdAndUpdate(floorHoldRes.body.holdId, { $set: { status: "CANCELLED" } });

      // Host updates hourlyRate=500 -> +6h uses 6*500=3000 (>1200), +6h with hourlyRate=900 caps at 4000 nightly rate
      await Listing.findByIdAndUpdate(hybridListing._id, {
        $set: { "extensionPricing.hourlyRate": 500 },
      });
      const res6Hourly = createMockRes();
      await bookingController.checkBookingExtension(
        { params: { id: String(hybridBooking._id) }, user: { _id: guestHybrid }, body: { type: "hours_6" } },
        res6Hourly,
      );
      assert.strictEqual(res6Hourly.body.baseSubtotal, 3000);

      // Test +6h cap at nightlyRate (4000) & revalidation right before creating Razorpay order!
      await Listing.findByIdAndUpdate(hybridListing._id, {
        $set: { "extensionPricing.hourlyRate": 900 },
      });
      const holdCapRes = createMockRes();
      await bookingController.createBookingExtensionHold(
        { params: { id: String(hybridBooking._id) }, user: { _id: guestHybrid }, body: { type: "hours_6" } },
        holdCapRes,
      );
      assert.strictEqual(holdCapRes.statusCode, 200);
      assert.strictEqual(holdCapRes.body.baseSubtotal, 4000, "+6h must cap at applicable nightly rate (4000)");
      assert.strictEqual(holdCapRes.body.subtotal, 3600);
      assert.strictEqual(holdCapRes.body.amount, Math.round(3600 * 1.05));
      await BookingExtensionHold.findByIdAndUpdate(holdCapRes.body.holdId, { $set: { status: "CANCELLED" } });

      // Test +12h: configured hourly rate (250 * 12 = 3000) vs no hourlyRate -> 60% nightly fallback (2400)
      await Listing.findByIdAndUpdate(hybridListing._id, {
        $set: { "extensionPricing.hourlyRate": 250 },
      });
      const res12Hourly = createMockRes();
      await bookingController.checkBookingExtension(
        { params: { id: String(hybridBooking._id) }, user: { _id: guestHybrid }, body: { type: "hours_12" } },
        res12Hourly,
      );
      assert.strictEqual(res12Hourly.body.baseSubtotal, 3000);

      await Listing.findByIdAndUpdate(hybridListing._id, {
        $set: { "extensionPricing.hourlyRate": null },
      });
      const res12Fallback = createMockRes();
      await bookingController.checkBookingExtension(
        { params: { id: String(hybridBooking._id) }, user: { _id: guestHybrid }, body: { type: "hours_12" } },
        res12Fallback,
      );
      assert.strictEqual(res12Fallback.body.baseSubtotal, 2400, "+12h without hourly rate uses 60% nightly fallback");

      // Test host custom minCharge + +1 night (100% nightly)
      await Listing.findByIdAndUpdate(hybridListing._id, {
        $set: { "extensionPricing.minCharge": 1600 },
      });
      const resMin6h = createMockRes();
      await bookingController.checkBookingExtension(
        { params: { id: String(hybridBooking._id) }, user: { _id: guestHybrid }, body: { type: "hours_6" } },
        resMin6h,
      );
      assert.strictEqual(resMin6h.body.baseSubtotal, 1600, "Custom minCharge overrides lower 30% floor");

      const resNight1 = createMockRes();
      await bookingController.checkBookingExtension(
        { params: { id: String(hybridBooking._id) }, user: { _id: guestHybrid }, body: { type: "night_1" } },
        resNight1,
      );
      assert.strictEqual(resNight1.body.baseSubtotal, 4000, "+1 night charges 100% of applicable nightly rate");

      console.log("PASS Tests 19 & 20: Hybrid dynamic extension pricing (+6h cap, +12h fallback, +1 night, custom min, discounts & pre-order revalidation)");
    }

    console.log("\nALL 20 SMART EXTENSION TESTS PASSED");
  } finally {
    await BookingExtensionHold.deleteMany({ listingId: { $in: createdListingIds } }).catch(() => {});
    await Booking.deleteMany({ _id: { $in: createdBookingIds } }).catch(() => {});
    await Booking.deleteMany({ listing: { $in: createdListingIds } }).catch(() => {});
    await Listing.deleteMany({ _id: { $in: createdListingIds } }).catch(() => {});
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
