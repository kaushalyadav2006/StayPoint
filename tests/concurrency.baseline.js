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
const razorpayService = require("../utils/razorpay.js");
const mailerService = require("../utils/mailer.js");
const { priceQuote } = require("../utils/bookingPricing.js");
const { generatePaymentReceiptPdf } = require("../utils/receiptPdf.js");
if (!process.env.MAP_TOKEN) {
  process.env.MAP_TOKEN = "pk.eyJ1Ijoic21va2UiLCJhIjoic21va2UifQ.c21va2U";
}
const listingsController = require("../controllers/listings.js");

function extractDatabaseName(mongoUri) {
  const withoutQuery = String(mongoUri || "").split("?")[0].trim();
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^/]+)$/i.exec(withoutQuery);
  return match ? decodeURIComponent(match[1]).trim() : "";
}

function parsePositiveInt(rawValue, fallback) {
  const parsed = Number(rawValue);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseCliArgs(argv) {
  let guests = parsePositiveInt(process.env.CONCURRENCY_GUESTS, 20);
  let runs = parsePositiveInt(process.env.CONCURRENCY_RUNS, 10);
  const positionals = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--guests=")) {
      guests = parsePositiveInt(arg.slice("--guests=".length), guests);
    } else if (arg === "--guests" && argv[i + 1]) {
      guests = parsePositiveInt(argv[++i], guests);
    } else if (arg.startsWith("--runs=")) {
      runs = parsePositiveInt(arg.slice("--runs=".length), runs);
    } else if (arg === "--runs" && argv[i + 1]) {
      runs = parsePositiveInt(argv[++i], runs);
    } else if (/^\d+$/.test(arg)) {
      positionals.push(Number(arg));
    }
  }

  if (positionals.length >= 1) guests = parsePositiveInt(positionals[0], guests);
  if (positionals.length >= 2) runs = parsePositiveInt(positionals[1], runs);
  return { guests, runs };
}

function validateTestMongoUrl(rawUrl) {
  const testMongoUrl = String(rawUrl || "").trim();
  if (!testMongoUrl) {
    throw new Error(
      "Refusing to run: TEST_MONGO_URL is missing in .env (must point to a test database whose name contains 'test').",
    );
  }
  const dbName = extractDatabaseName(testMongoUrl);
  if (!dbName || !dbName.toLowerCase().includes("test")) {
    throw new Error(
      `Refusing to run: database name "${dbName || "(none)"}" in TEST_MONGO_URL must contain "test".`,
    );
  }
  return { testMongoUrl, dbName };
}

// Stub Razorpay & Mailer on the shared module exports before loading the controller.
let runRefundCount = 0;
let runOrderCount = 0;
let refundSeq = 0;
let orderSeq = 0;

razorpayService.isRazorpayConfigured = () => true;
razorpayService.getRazorpayCredentials = () => ({
  keyId: "rzp_test_stub",
  keySecret: "rzp_secret_stub",
});
razorpayService.getRazorpayWebhookSecret = () => "wh_secret_stub";
razorpayService.verifyRazorpaySignature = () => true;
razorpayService.verifyRazorpayWebhookSignature = () => true;
razorpayService.createRazorpayOrder = async ({ amountInPaise }) => {
  runOrderCount += 1;
  orderSeq += 1;
  return {
    id: `order_test_${orderSeq}`,
    amount: amountInPaise,
    currency: "INR",
  };
};
razorpayService.refundRazorpayPayment = async ({ paymentId }) => {
  runRefundCount += 1;
  refundSeq += 1;
  return {
    id: `rfnd_test_${refundSeq}_${paymentId}`,
    status: "processed",
  };
};
razorpayService.getRazorpayClient = () => {
  throw new Error("Real Razorpay client is disabled in concurrency tests.");
};

mailerService.deliverMail = async () => ({ sent: false, stubbed: true });
mailerService.sendBookingConfirmationEmail = async () => ({ sent: false, stubbed: true });
mailerService.sendHostNewBookingEmail = async () => ({ sent: false, stubbed: true });
mailerService.sendBookingStatusUpdateEmail = async () => ({ sent: false, stubbed: true });
mailerService.sendPasswordResetEmail = async () => ({ sent: false, stubbed: true });
mailerService.sendWelcomeEmail = async () => ({ sent: false, stubbed: true });
mailerService.sendRecoveryOtpEmail = async () => ({ sent: false, stubbed: true });

const {
  finalizePaidBooking,
  createPreBookingPaymentOrder,
  verifyPreBookingPayment,
  handleRazorpayWebhook,
} = require("../controllers/bookings.js");

function makeBookingPayload(
  guestNumber,
  { checkIn = "2027-09-10", checkOut = "2027-09-12", startAt, endAt, startTime, endTime } = {},
) {
  const guestName = `Guest ${guestNumber}`;
  return {
    guestName,
    guestNames: [guestName],
    guestAges: [25 + (guestNumber % 20)],
    guestGenders: ["male"],
    guestEmail: `guest${guestNumber}@example.test`,
    guestPhone: `987654${String(guestNumber).padStart(4, "0")}`,
    checkIn,
    checkOut,
    ...(startAt ? { startAt } : {}),
    ...(endAt ? { endAt } : {}),
    ...(startTime ? { startTime } : {}),
    ...(endTime ? { endTime } : {}),
    guests: 1,
  };
}

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

async function runStep1Trial(runIndex, guestCount) {
  const hostId = new mongoose.Types.ObjectId();
  const checkIn = new Date("2027-09-10T00:00:00.000Z");
  const checkOut = new Date("2027-09-12T00:00:00.000Z");

  const listing = await Listing.create({
    title: `Step 1 Concurrency Stay #${runIndex}`,
    description: "Paid-pending concurrency test listing with 1 room",
    price: 2500,
    totalRooms: 1,
    location: "Goa",
    country: "India",
    owner: hostId,
    geometry: {
      type: "Point",
      coordinates: [73.8278, 15.4909],
    },
  });

  const bookingDocs = [];
  try {
    const payloads = Array.from({ length: guestCount }, (_, idx) => {
      const guestNumber = idx + 1;
      const guestName = `Guest ${guestNumber}`;
      return {
        listing: listing._id,
        guest: new mongoose.Types.ObjectId(),
        guestName,
        guestNames: [guestName],
        guestDetails: [{ name: guestName, age: 25 + (idx % 20), gender: "male" }],
        guestEmail: `guest${guestNumber}@example.test`,
        guestPhone: `987654${String(guestNumber).padStart(4, "0")}`,
        checkIn,
        checkOut,
        startAt: new Date("2027-09-10T14:00:00.000Z"),
        endAt: new Date("2027-09-12T11:00:00.000Z"),
        guests: 1,
        totalAmount: 5900,
        status: "pending",
        paymentStatus: "paid",
        razorpayOrderId: `order_step1_r${runIndex}_g${guestNumber}`,
        razorpayPaymentId: `pay_step1_r${runIndex}_g${guestNumber}`,
        paidAt: new Date(),
      };
    });

    const createdBookings = await Booking.insertMany(payloads);
    bookingDocs.push(...createdBookings);

    runRefundCount = 0;
    await Promise.all(createdBookings.map((booking) => finalizePaidBooking(booking)));

    const finalBookings = await Booking.find({ listing: listing._id }).lean();
    const confirmed = finalBookings.filter((b) => b.status === "confirmed").length;
    const refunds = runRefundCount;
    return {
      run: runIndex,
      confirmed,
      refunds,
      oversold: confirmed > 1,
      lostSale: confirmed === 0,
    };
  } finally {
    const bookingIds = bookingDocs.map((b) => b._id);
    await Booking.deleteMany({
      $or: [{ listing: listing._id }, { _id: { $in: bookingIds } }],
    });
    await Listing.deleteOne({ _id: listing._id });
  }
}

async function runHoldFlowTrial(runIndex, guestCount) {
  const hostId = new mongoose.Types.ObjectId();
  const listing = await Listing.create({
    title: `Step 2 Hold Flow Stay #${runIndex}`,
    description: "Pre-order hold concurrency test listing with 1 room",
    price: 2500,
    totalRooms: 1,
    location: "Goa",
    country: "India",
    owner: hostId,
    geometry: {
      type: "Point",
      coordinates: [73.8278, 15.4909],
    },
  });

  try {
    runOrderCount = 0;
    runRefundCount = 0;

    const guestSessions = Array.from({ length: guestCount }, (_, idx) => ({
      guestNumber: idx + 1,
      userId: new mongoose.Types.ObjectId(),
      session: {},
      res: createMockRes(),
    }));

    // 1. All N guests race to hold the room & create a Razorpay order simultaneously.
    await Promise.all(
      guestSessions.map((g) =>
        createPreBookingPaymentOrder(
          {
            params: { id: String(listing._id) },
            user: { _id: g.userId, username: `guest${g.guestNumber}`, email: `guest${g.guestNumber}@example.test` },
            body: { booking: makeBookingPayload(g.guestNumber) },
            session: g.session,
          },
          g.res,
        ),
      ),
    );

    const winners = guestSessions.filter((g) => g.res.statusCode === 200 && g.res.body?.ok);
    const blockedBeforeOrder = guestSessions.filter((g) => g.res.statusCode === 409).length;

    // 2. Winners verify payment to confirm their holds.
    for (const winner of winners) {
      const verifyRes = createMockRes();
      await verifyPreBookingPayment(
        {
          params: { id: String(listing._id) },
          user: { _id: winner.userId },
          body: {
            razorpay_order_id: winner.res.body.orderId,
            razorpay_payment_id: `pay_hold_r${runIndex}_g${winner.guestNumber}`,
            razorpay_signature: "sig_test_valid",
          },
          session: winner.session,
        },
        verifyRes,
      );
      assert.strictEqual(verifyRes.statusCode, 200);
      assert.strictEqual(verifyRes.body.status, "confirmed");
    }

    const finalBookings = await Booking.find({ listing: listing._id }).lean();
    const confirmed = finalBookings.filter((b) => b.status === "confirmed").length;
    const heldDocs = finalBookings.filter((b) => b.startAt && b.endAt).length;

    return {
      run: runIndex,
      ordersCreated: runOrderCount,
      blockedBeforeOrder,
      confirmed,
      refunds: runRefundCount,
      oversold: confirmed > 1,
      lostSale: confirmed === 0,
      hasStartEndTimestamps: heldDocs === confirmed && confirmed === 1,
    };
  } finally {
    await Booking.deleteMany({ listing: listing._id });
    await Listing.deleteOne({ _id: listing._id });
  }
}

async function runIntervalAndDoubleRefundChecks() {
  const hostId = new mongoose.Types.ObjectId();
  const listing = await Listing.create({
    title: "Interval & Double-Refund Verification Stay",
    description: "Verifies startAt/endAt timestamps and concurrent verify+webhook refunds",
    price: 3000,
    totalRooms: 1,
    location: "Goa",
    country: "India",
    owner: hostId,
    geometry: {
      type: "Point",
      coordinates: [73.8278, 15.4909],
    },
  });

  try {
    // A. Same-day turnover (11:00 checkout vs 14:00 check-in) succeeds; overlapping hour conflicts.
    const guestA = new mongoose.Types.ObjectId();
    const guestB = new mongoose.Types.ObjectId();
    const guestC = new mongoose.Types.ObjectId();
    const sessionA = {};
    const sessionB = {};
    const sessionC = {};
    const resA = createMockRes();
    const resB = createMockRes();
    const resC = createMockRes();

    await createPreBookingPaymentOrder(
      {
        params: { id: String(listing._id) },
        user: { _id: guestA },
        body: {
          booking: makeBookingPayload(1, {
            checkIn: "2027-10-01",
            checkOut: "2027-10-03",
            startAt: "2027-10-01T14:00:00.000Z",
            endAt: "2027-10-03T11:00:00.000Z",
          }),
        },
        session: sessionA,
      },
      resA,
    );
    assert.strictEqual(resA.statusCode, 200);

    // Same checkout day 14:00 check-in -> no overlap with 11:00 checkout.
    await createPreBookingPaymentOrder(
      {
        params: { id: String(listing._id) },
        user: { _id: guestB },
        body: {
          booking: makeBookingPayload(2, {
            checkIn: "2027-10-03",
            checkOut: "2027-10-05",
            startAt: "2027-10-03T14:00:00.000Z",
            endAt: "2027-10-05T11:00:00.000Z",
          }),
        },
        session: sessionB,
      },
      resB,
    );
    assert.strictEqual(resB.statusCode, 200);

    // Early check-in at 10:00 on Oct 3 overlaps Guest A's 11:00 checkout -> rejected before order.
    await createPreBookingPaymentOrder(
      {
        params: { id: String(listing._id) },
        user: { _id: guestC },
        body: {
          booking: makeBookingPayload(3, {
            checkIn: "2027-10-03",
            checkOut: "2027-10-04",
            startAt: "2027-10-03T10:00:00.000Z",
            endAt: "2027-10-04T11:00:00.000Z",
          }),
        },
        session: sessionC,
      },
      resC,
    );
    assert.strictEqual(resC.statusCode, 409);

    // B. Concurrent verifyPreBookingPayment + handleRazorpayWebhook on an expired hold -> single refund only.
    const expiredGuest = new mongoose.Types.ObjectId();
    const replacementGuest = new mongoose.Types.ObjectId();
    const expiredSession = {};
    const replacementSession = {};
    const expiredOrderRes = createMockRes();

    await createPreBookingPaymentOrder(
      {
        params: { id: String(listing._id) },
        user: { _id: expiredGuest },
        body: {
          booking: makeBookingPayload(4, {
            checkIn: "2027-11-10",
            checkOut: "2027-11-12",
          }),
        },
        session: expiredSession,
      },
      expiredOrderRes,
    );
    assert.strictEqual(expiredOrderRes.statusCode, 200);

    // Force hold expiry, then let replacementGuest acquire and confirm the room.
    await Booking.updateOne(
      { _id: expiredOrderRes.body.bookingId },
      { $set: { holdExpiresAt: new Date(Date.now() - 60 * 1000) } },
    );

    const replacementOrderRes = createMockRes();
    await createPreBookingPaymentOrder(
      {
        params: { id: String(listing._id) },
        user: { _id: replacementGuest },
        body: {
          booking: makeBookingPayload(5, {
            checkIn: "2027-11-10",
            checkOut: "2027-11-12",
          }),
        },
        session: replacementSession,
      },
      replacementOrderRes,
    );
    assert.strictEqual(replacementOrderRes.statusCode, 200);

    const replacementVerifyRes = createMockRes();
    await verifyPreBookingPayment(
      {
        params: { id: String(listing._id) },
        user: { _id: replacementGuest },
        body: {
          razorpay_order_id: replacementOrderRes.body.orderId,
          razorpay_payment_id: "pay_replacement_ok",
          razorpay_signature: "sig_ok",
        },
        session: replacementSession,
      },
      replacementVerifyRes,
    );
    assert.strictEqual(replacementVerifyRes.statusCode, 200);
    assert.strictEqual(replacementVerifyRes.body.status, "confirmed");

    // Race verifyPreBookingPayment AND webhook payment.captured for the expired hold.
    runRefundCount = 0;
    const lateVerifyRes = createMockRes();
    const webhookRes = createMockRes();
    const latePaymentId = `pay_expired_${crypto.randomBytes(4).toString("hex")}`;

    await Promise.all([
      verifyPreBookingPayment(
        {
          params: { id: String(listing._id) },
          user: { _id: expiredGuest },
          body: {
            razorpay_order_id: expiredOrderRes.body.orderId,
            razorpay_payment_id: latePaymentId,
            razorpay_signature: "sig_late",
          },
          session: expiredSession,
        },
        lateVerifyRes,
      ),
      handleRazorpayWebhook(
        {
          headers: { "x-razorpay-signature": "wh_sig_valid" },
          body: {
            event: "payment.captured",
            payload: {
              payment: {
                entity: {
                  id: latePaymentId,
                  order_id: expiredOrderRes.body.orderId,
                  amount: expiredOrderRes.body.amount,
                  notes: {
                    bookingId: expiredOrderRes.body.bookingId,
                    listingId: String(listing._id),
                    guestId: String(expiredGuest),
                  },
                },
              },
            },
          },
        },
        webhookRes,
      ),
    ]);

    assert.strictEqual(runRefundCount, 1, "Expired hold race must issue exactly 1 refund (no double refund).");
    const expiredDoc = await Booking.findById(expiredOrderRes.body.bookingId).lean();
    assert.strictEqual(expiredDoc.status, "cancelled");
    assert.strictEqual(expiredDoc.paymentStatus, "refunded");

    return {
      intervalOverlapPassed: true,
      doubleRefundGuardPassed: true,
      expiredRaceRefunds: runRefundCount,
    };
  } finally {
    await Booking.deleteMany({ listing: listing._id });
    await Listing.deleteOne({ _id: listing._id });
  }
}

async function runQuoteParityDbCheck() {
  const hostId = new mongoose.Types.ObjectId();
  const guestId = new mongoose.Types.ObjectId();
  const listing = await Listing.create({
    title: "Quote Parity Test Loft",
    description: "DB-backed search/checkout/receipt quote parity test",
    price: 4000,
    totalRooms: 1,
    location: "QuoteParityCity",
    country: "India",
    owner: hostId,
    geometry: {
      type: "Point",
      coordinates: [73.8278, 15.4909],
    },
  });

  const capturedOrders = [];
  razorpayService.createRazorpayOrder = async ({ amountInPaise }) => {
    capturedOrders.push(amountInPaise);
    return {
      id: `order_parity_${crypto.randomUUID().slice(0, 8)}`,
      amount: amountInPaise,
      currency: "INR",
    };
  };

  try {
    let renderedView;
    let renderedData;
    await listingsController.index(
      {
        query: {
          q: "QuoteParityCity",
          checkIn: "2027-08-05",
          checkOut: "2027-08-05",
          startTime: "10:00",
          endTime: "16:00",
        },
        flash: () => {},
      },
      {
        render: (view, data) => {
          renderedView = view;
          renderedData = data;
        },
        redirect: (url) => {
          throw new Error(`Unexpected redirect during parity search: ${url}`);
        },
      },
    );

    assert.strictEqual(renderedView, "listings/index.ejs");
    const searchQuote = renderedData.listingQuotes[String(listing._id)];
    assert(searchQuote, "Search must compute listingQuotes entry via priceQuote().");
    assert.strictEqual(searchQuote.isCustomDuration, true);
    assert.strictEqual(searchQuote.durationLabel, "6 hours");
    assert.strictEqual(searchQuote.gstRate, 0.05);
    assert.strictEqual(searchQuote.totalAmount, 1050);

    const checkoutRes = createMockRes();
    await createPreBookingPaymentOrder(
      {
        params: { id: String(listing._id) },
        user: { _id: guestId },
        body: {
          booking: makeBookingPayload(1, {
            checkIn: "2027-08-05",
            checkOut: "2027-08-05",
            startTime: "10:00",
            endTime: "16:00",
          }),
        },
        session: {},
      },
      checkoutRes,
    );
    assert.strictEqual(checkoutRes.statusCode, 200);
    assert.strictEqual(checkoutRes.body.amount, searchQuote.totalAmount * 100);
    assert.strictEqual(capturedOrders[0], searchQuote.totalAmount * 100);

    const booking = await Booking.findById(checkoutRes.body.bookingId)
      .populate("listing")
      .lean();
    assert.strictEqual(booking.gstRate, 0.05);
    assert.strictEqual(booking.subtotal, 1000);
    assert.strictEqual(booking.gstAmount, 50);
    assert.strictEqual(booking.totalAmount, searchQuote.totalAmount);

    // Simulate host changing listing rate/tax later; booking snapshot remains invariant
    await Listing.updateOne(
      { _id: listing._id },
      { $set: { price: 9500, gstRate: null } },
    );
    const refreshedBooking = await Booking.findById(checkoutRes.body.bookingId)
      .populate("listing")
      .lean();
    const bookingQuote = priceQuote(refreshedBooking);
    assert.strictEqual(bookingQuote.gstRate, 0.05);
    assert.strictEqual(bookingQuote.totalAmount, searchQuote.totalAmount);

    const emailContent = mailerService.buildBookingConfirmationEmailContent({
      ...refreshedBooking,
      status: "confirmed",
      paymentStatus: "paid",
      razorpayPaymentId: "pay_parity_db",
    });
    assert(emailContent.text.includes("1,050"));
    assert(emailContent.text.includes("GST (5%)"));
    assert(emailContent.text.includes("6 hours"));

    const pdfBuffer = await generatePaymentReceiptPdf({
      ...refreshedBooking,
      status: "confirmed",
      paymentStatus: "paid",
      razorpayPaymentId: "pay_parity_db",
    });
    assert(Buffer.isBuffer(pdfBuffer) && pdfBuffer.subarray(0, 5).toString("utf8") === "%PDF-");

    return {
      searchTotal: searchQuote.totalAmount,
      checkoutTotal: Math.round(checkoutRes.body.amount / 100),
      receiptTotal: bookingQuote.totalAmount,
      matched:
        searchQuote.totalAmount === Math.round(checkoutRes.body.amount / 100) &&
        searchQuote.totalAmount === bookingQuote.totalAmount,
    };
  } finally {
    await Booking.deleteMany({ listing: listing._id });
    await Listing.deleteOne({ _id: listing._id });
  }
}

async function main() {
  const { guests, runs } = parseCliArgs(process.argv.slice(2));
  const { testMongoUrl, dbName } = validateTestMongoUrl(process.env.TEST_MONGO_URL);

  console.log(
    `Running concurrency & holds suite: db="${dbName}", rooms=1, guests=${guests}, runs=${runs}\n`,
  );
  await mongoose.connect(testMongoUrl, {
    serverSelectionTimeoutMS: 5000,
  });

  const step1Results = [];
  const holdResults = [];
  let intervalChecks;
  let parityCheck;
  try {
    console.log("--- Part 1: Step-1 Finalize Race Check (Paid Pending Bookings) ---");
    for (let run = 1; run <= runs; run += 1) {
      const result = await runStep1Trial(run, guests);
      step1Results.push(result);
      console.log(
        `Run ${String(result.run).padStart(2, " ")}/${runs} | confirmed=${result.confirmed} | refunds=${result.refunds} | oversold=${result.oversold} | lost_sale=${result.lostSale}`,
      );
    }

    console.log("\n--- Part 2: Hold-Before-Order Flow (Pre-Order Room Holds) ---");
    for (let run = 1; run <= runs; run += 1) {
      const result = await runHoldFlowTrial(run, guests);
      holdResults.push(result);
      console.log(
        `Run ${String(result.run).padStart(2, " ")}/${runs} | orders=${result.ordersCreated} | blocked_pre_pay=${result.blockedBeforeOrder} | confirmed=${result.confirmed} | refunds=${result.refunds} | oversold=${result.oversold} | lost_sale=${result.lostSale}`,
      );
    }

    intervalChecks = await runIntervalAndDoubleRefundChecks();
    parityCheck = await runQuoteParityDbCheck();
  } finally {
    await mongoose.disconnect();
  }

  const step1Confirmed = step1Results.reduce((sum, r) => sum + r.confirmed, 0);
  const step1Refunds = step1Results.reduce((sum, r) => sum + r.refunds, 0);
  const step1ExactOne = step1Results.filter((r) => r.confirmed === 1).length;
  const step1Oversold = step1Results.filter((r) => r.oversold).length;
  const step1LostSale = step1Results.filter((r) => r.lostSale).length;

  const holdOrders = holdResults.reduce((sum, r) => sum + r.ordersCreated, 0);
  const holdBlocked = holdResults.reduce((sum, r) => sum + r.blockedBeforeOrder, 0);
  const holdConfirmed = holdResults.reduce((sum, r) => sum + r.confirmed, 0);
  const holdRefunds = holdResults.reduce((sum, r) => sum + r.refunds, 0);
  const holdExactOne = holdResults.filter((r) => r.confirmed === 1).length;
  const holdOversold = holdResults.filter((r) => r.oversold).length;
  const holdLostSale = holdResults.filter((r) => r.lostSale).length;

  console.log("\n=== Step 1 vs Step 2 Improvement Summary ===");
  console.log(
    `Step 1 (finalize lock only):   exact-1=${step1ExactOne}/${runs} | confirmed=${step1Confirmed} | refunds=${step1Refunds} | oversold=${step1Oversold} | lost_sale=${step1LostSale}`,
  );
  console.log(
    `Step 2 (pre-order room holds): exact-1=${holdExactOne}/${runs} | confirmed=${holdConfirmed} | orders=${holdOrders} | blocked_pre_pay=${holdBlocked} | refunds=${holdRefunds} | oversold=${holdOversold} | lost_sale=${holdLostSale}`,
  );
  console.log(
    `Interval timestamps (startAt/endAt): ${intervalChecks.intervalOverlapPassed ? "PASS" : "FAIL"}`,
  );
  console.log(
    `Double-refund guard (verify+webhook): ${intervalChecks.doubleRefundGuardPassed ? "PASS" : "FAIL"} (refunds=${intervalChecks.expiredRaceRefunds})`,
  );
  console.log(
    `Search=Checkout=Receipt custom-duration parity: ${parityCheck.matched ? "PASS" : "FAIL"} (search=₹${parityCheck.searchTotal}, checkout=₹${parityCheck.checkoutTotal}, receipt=₹${parityCheck.receiptTotal})`,
  );
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
