const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const ejs = require("ejs");
const mongoose = require("mongoose");
const { bookingSchema, listingSchema, reviewSchema } = require("../schema.js");

if (!process.env.MAP_TOKEN) {
  process.env.MAP_TOKEN = "pk.eyJ1Ijoic21va2UiLCJhIjoic21va2UifQ.c21va2U";
}

const Booking = require("../models/booking.js");
const BookingExtensionHold = require("../models/bookingExtensionHold.js");
const HostBlock = require("../models/hostBlock.js");
const Listing = require("../models/listing.js");
const User = require("../models/user.js");
const listingsController = require("../controllers/listings.js");
const { computeHostAnalytics } = require("../utils/hostEarnings.js");
const {
  computeExtensionQuote,
  buildPartialExtensionSuggestion,
} = require("../utils/bookingExtensions.js");
const { ensureBookingCheckInCredentials, verifyBookingCheckInPinAttempt } = require("../utils/checkInAccess.js");
const { sanitizeBookingContactForViewer } = require("../utils/privacy.js");
const {
  priceQuote,
  computeGuestCancellationDetails,
  computeRefundDetails,
  formatIstDisplayDateTime,
} = require("../utils/bookingPricing.js");
const getListingMapUrl = require("../utils/listingMapUrl.js");
const razorpayService = require("../utils/razorpay.js");
const { generatePaymentReceiptPdf } = require("../utils/receiptPdf.js");
const mailerService = require("../utils/mailer.js");
const {
  canSwitchAccountMode,
  resolveActiveAccountMode,
} = require("../utils/accountMode.js");
const userRouter = require("../routes/user.js");
const listingRouter = require("../routes/listing.js");
const bookingController = require("../controllers/bookings.js");
const userController = require("../controllers/user.js");

function decodeMimeTextPart(rawMime) {
  const textPart = rawMime.match(
    /Content-Type: text\/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n--/,
  );
  assert(textPart, "Expected a base64-encoded plain-text MIME part.");
  return Buffer.from(textPart[1].replace(/\r\n/g, ""), "base64").toString(
    "utf8",
  );
}

async function run() {
  // 0. Host/Guest mode switching is UI state, not a role change
  assert.strictEqual(resolveActiveAccountMode({ role: "host" }), "host");
  assert.strictEqual(
    resolveActiveAccountMode({ role: "host" }, "guest"),
    "guest",
  );
  assert.strictEqual(
    resolveActiveAccountMode({ role: "guest" }, "host"),
    "guest",
  );
  assert.strictEqual(canSwitchAccountMode({ role: "host" }, "guest"), true);
  assert.strictEqual(canSwitchAccountMode({ role: "guest" }, "host"), false);
  assert.strictEqual(canSwitchAccountMode({ role: "host" }, "admin"), false);

  // 1. Booking pricing & cancellation fee calculations (Indian Hotel GST slabs)
  const checkIn = new Date("2027-06-10T00:00:00.000Z");
  const checkOut = new Date("2027-06-13T00:00:00.000Z");
  const breakdown = priceQuote({
    checkIn,
    checkOut,
    listing: { price: 4000 }, // ₹1,001–₹7,500 => 5% GST
  });
  assert.strictEqual(breakdown.nights, 3);
  assert.strictEqual(breakdown.isCustomDuration, false);
  assert.strictEqual(breakdown.durationLabel, "3 nights");
  assert.strictEqual(breakdown.gstRate, 0.05);
  assert.strictEqual(breakdown.gstPercent, 5);
  assert.strictEqual(breakdown.gstLabel, "GST (5%)");
  assert.strictEqual(breakdown.subtotal, 12000);
  assert.strictEqual(breakdown.gstAmount, 600);
  assert.strictEqual(breakdown.totalAmount, 12600);

  // Indian hotel GST tariff slabs (Sec 9(5) ECO): <= 7,500 => 5%, > 7,500 => 18% (no 0% exempt override for new/listing quotes; stored booking snapshots preserved)
  const budgetSlabQuote = priceQuote({ listing: { price: 900 }, nights: 2 });
  assert.strictEqual(budgetSlabQuote.gstRate, 0.05);
  assert.strictEqual(budgetSlabQuote.gstPercent, 5);
  assert.strictEqual(budgetSlabQuote.gstAmount, 90);
  assert.strictEqual(budgetSlabQuote.totalAmount, 1890);

  const luxurySlabQuote = priceQuote({ listing: { price: 8000 }, nights: 2 });
  assert.strictEqual(luxurySlabQuote.gstRate, 0.18);
  assert.strictEqual(luxurySlabQuote.gstPercent, 18);
  assert.strictEqual(luxurySlabQuote.subtotal, 16000);
  assert.strictEqual(luxurySlabQuote.gstAmount, 2880);
  assert.strictEqual(luxurySlabQuote.totalAmount, 18880);

  const exemptAttemptQuote = priceQuote({
    listing: { price: 4000, gstRate: 0 },
    nights: 2,
  });
  assert.strictEqual(exemptAttemptQuote.gstRate, 0.05);
  assert.strictEqual(exemptAttemptQuote.gstAmount, 400);
  assert.strictEqual(exemptAttemptQuote.totalAmount, 8400);

  const historicalZeroSnapshot = priceQuote({
    listing: { price: 4000 },
    startAt: "2026-01-10T14:00:00.000Z",
    endAt: "2026-01-12T11:00:00.000Z",
    subtotal: 1800,
    gstRate: 0,
    gstAmount: 0,
    totalAmount: 1800,
  });
  assert.strictEqual(historicalZeroSnapshot.gstRate, 0);
  assert.strictEqual(historicalZeroSnapshot.gstAmount, 0);
  assert.strictEqual(historicalZeroSnapshot.totalAmount, 1800);

  const snapshotQuote = priceQuote({
    listing: { price: 9000 }, // host changed listing later, booking preserves old snapshot
    startAt: "2027-06-10T14:00:00.000Z",
    endAt: "2027-06-12T11:00:00.000Z",
    subtotal: 8000,
    gstRate: 0.05,
    gstAmount: 400,
    totalAmount: 8400,
  });
  assert.strictEqual(snapshotQuote.gstRate, 0.05);
  assert.strictEqual(snapshotQuote.subtotal, 8000);
  assert.strictEqual(snapshotQuote.gstAmount, 400);
  assert.strictEqual(snapshotQuote.totalAmount, 8400);

  // Custom sub-day and cross-day durations via unified priceQuote()
  const threeHourQuote = priceQuote({
    listing: { price: 4000 },
    startAt: "2027-06-10T11:00:00.000Z",
    endAt: "2027-06-10T14:00:00.000Z",
  });
  assert.strictEqual(threeHourQuote.isCustomDuration, true);
  assert.strictEqual(threeHourQuote.durationLabel, "3 hours");
  assert.strictEqual(threeHourQuote.billableUnits, 0.25);
  assert.strictEqual(threeHourQuote.subtotal, 1000);
  assert.strictEqual(threeHourQuote.gstRate, 0.05);
  assert.strictEqual(threeHourQuote.totalAmount, 1050);

  const twoRoomQuote = priceQuote({
    listing: { price: 4000 },
    roomsBooked: 2,
    nights: 2,
  });
  assert.strictEqual(twoRoomQuote.roomsBooked, 2);
  assert.strictEqual(twoRoomQuote.subtotal, 16000);
  assert.strictEqual(twoRoomQuote.gstRate, 0.05);
  assert.strictEqual(twoRoomQuote.gstAmount, 800);
  assert.strictEqual(twoRoomQuote.totalAmount, 16800);

  const sixHourQuote = priceQuote({
    listing: { price: 4000 },
    startAt: "2027-06-10T10:00:00.000Z",
    endAt: "2027-06-10T16:00:00.000Z",
  });
  assert.strictEqual(sixHourQuote.isCustomDuration, true);
  assert.strictEqual(sixHourQuote.durationLabel, "6 hours");
  assert.strictEqual(sixHourQuote.gstRate, 0.05);
  assert.strictEqual(sixHourQuote.subtotal, 1000);
  assert.strictEqual(sixHourQuote.gstAmount, 50);
  assert.strictEqual(sixHourQuote.totalAmount, 1050);

  const thirtyHourQuote = priceQuote({
    listing: { price: 4000 },
    checkIn: "2027-06-10",
    checkOut: "2027-06-11",
    startTime: "10:00",
    endTime: "16:00",
  });
  assert.strictEqual(thirtyHourQuote.isCustomDuration, true);
  assert.strictEqual(thirtyHourQuote.durationLabel, "1 day 6 hrs");
  assert.strictEqual(thirtyHourQuote.gstRate, 0.05);
  assert.strictEqual(thirtyHourQuote.subtotal, 5000);
  assert.strictEqual(thirtyHourQuote.gstAmount, 250);
  assert.strictEqual(thirtyHourQuote.totalAmount, 5250);

  // 36h (1.5 days) => 1 full day + 50% half-day extension = 1.5x, labeled "1 day 12 hrs" (+ 5% GST)
  const thirtySixHourQuote = priceQuote({
    listing: { price: 1000 },
    startAt: "2027-06-10T10:00:00.000Z",
    endAt: "2027-06-11T22:00:00.000Z",
  });
  assert.strictEqual(thirtySixHourQuote.durationLabel, "1 day 12 hrs");
  assert.strictEqual(thirtySixHourQuote.billableUnits, 1.5);
  assert.strictEqual(thirtySixHourQuote.subtotal, 1500);
  assert.strictEqual(thirtySixHourQuote.gstRate, 0.05);
  assert.strictEqual(thirtySixHourQuote.gstAmount, 75);
  assert.strictEqual(thirtySixHourQuote.totalAmount, 1575);

  // 92h (3d 20h, >12h remainder => 4x) & overnight 16h floor (>= 1x)
  const ninetyTwoHourQuote = priceQuote({
    listing: { price: 1000 },
    startAt: "2027-06-10T10:00:00.000Z",
    endAt: "2027-06-14T06:00:00.000Z",
  });
  assert.strictEqual(ninetyTwoHourQuote.durationLabel, "3 days 20 hrs");
  assert.strictEqual(ninetyTwoHourQuote.billableUnits, 4);
  assert.strictEqual(ninetyTwoHourQuote.subtotal, 4000);
  assert.strictEqual(ninetyTwoHourQuote.gstAmount, 200);
  assert.strictEqual(ninetyTwoHourQuote.totalAmount, 4200);

  const overnightFloorQuote = priceQuote({
    listing: { price: 4000 },
    startAt: "2027-06-10T22:00:00.000+05:30",
    endAt: "2027-06-11T08:00:00.000+05:30",
  });
  assert.strictEqual(overnightFloorQuote.durationLabel, "10 hours");
  assert.strictEqual(overnightFloorQuote.billableUnits, 1);
  assert.strictEqual(overnightFloorQuote.subtotal, 4000);

  // IST display formatting & 2:00 PM / 11:00 AM IST turnover sanity check
  const istTurnoverQuote = priceQuote({
    listing: { price: 4000 },
    checkIn: "2027-06-10",
    checkOut: "2027-06-12",
  });
  assert.strictEqual(istTurnoverQuote.isCustomDuration, false);
  assert.strictEqual(istTurnoverQuote.nights, 2);
  assert.strictEqual(istTurnoverQuote.startAt.toISOString(), "2027-06-10T08:30:00.000Z");
  assert.strictEqual(istTurnoverQuote.endAt.toISOString(), "2027-06-12T05:30:00.000Z");
  assert(formatIstDisplayDateTime("2027-06-10T08:30:00.000Z").includes("14:00 IST"));

  const sameDaySchemaValidation = bookingSchema.validate({
    booking: {
      guestNames: ["Smoke Test"],
      guestAges: [28],
      guestGenders: ["male"],
      guestEmail: "smoke@example.com",
      guestPhone: "9876543210",
      checkIn: "2027-06-10",
      checkOut: "2027-06-10",
      startTime: "10:00",
      endTime: "16:00",
      startAt: "2027-06-10T10:00:00.000Z",
      endAt: "2027-06-10T16:00:00.000Z",
      guests: 1,
    },
  });
  assert.strictEqual(
    sameDaySchemaValidation.error,
    undefined,
    "Expected bookingSchema to allow same-day custom duration when startAt < endAt",
  );

  const refundBreakdown = computeRefundDetails({
    totalAmount: 1180,
    cancellationFee: 100,
  });
  assert.strictEqual(refundBreakdown.totalPaid, 1180);
  assert.strictEqual(refundBreakdown.cancellationFee, 100);
  assert.strictEqual(refundBreakdown.refundAmount, 1080);

  const cancellationNow = new Date("2027-06-01T18:00:00.000Z");
  const cancellationBooking = {
    checkIn: new Date("2027-06-08T00:00:00.000Z"),
    checkOut: new Date("2027-06-09T00:00:00.000Z"),
    gstRate: 0.18,
    totalAmount: 1180,
    listing: { price: 1000 },
  };
  const freeCancellation = computeGuestCancellationDetails(
    cancellationBooking,
    cancellationNow,
  );
  assert.strictEqual(freeCancellation.daysUntilCheckIn, 7);
  assert.strictEqual(freeCancellation.cancellationFee, 0);
  assert.strictEqual(freeCancellation.refundAmount, 1180);

  const standardCancellation = computeGuestCancellationDetails(
    {
      ...cancellationBooking,
      checkIn: new Date("2027-06-03T00:00:00.000Z"),
    },
    cancellationNow,
  );
  assert.strictEqual(standardCancellation.cancellationFee, 100);
  assert.strictEqual(standardCancellation.refundAmount, 1080);

  const cappedCancellation = computeGuestCancellationDetails(
    {
      ...cancellationBooking,
      totalAmount: 42480,
      listing: { price: 6000 },
      checkIn: new Date("2027-06-03T00:00:00.000Z"),
    },
    cancellationNow,
  );
  assert.strictEqual(cappedCancellation.cancellationFee, 500);

  const lateCancellation = computeGuestCancellationDetails(
    {
      ...cancellationBooking,
      checkIn: new Date("2027-06-02T00:00:00.000Z"),
      checkOut: new Date("2027-06-03T00:00:00.000Z"),
    },
    cancellationNow,
  );
  assert.strictEqual(lateCancellation.cancellationFee, 500);
  assert.strictEqual(lateCancellation.refundAmount, 680);

  const noShowCancellation = computeGuestCancellationDetails(
    {
      ...cancellationBooking,
      checkIn: new Date("2027-05-31T00:00:00.000Z"),
      checkOut: new Date("2027-06-01T00:00:00.000Z"),
    },
    cancellationNow,
  );
  assert.strictEqual(noShowCancellation.cancellationFee, 1180);
  assert.strictEqual(noShowCancellation.refundAmount, 0);
  assert.strictEqual(standardCancellation.tierCode, "moderate_10");
  assert(standardCancellation.feeRuleLabel.includes("10%"));
  assert(standardCancellation.feeCalculationDetail.includes("100"));
  assert.strictEqual(lateCancellation.tierCode, "late_50");
  assert(lateCancellation.feeCalculationDetail.includes("50%"));

  const cancelPreviewDialogHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/includes/cancel-booking-preview-dialog.ejs"),
    {
      cancelDialogData: {
        title: "Seafront Villa",
        location: "Goa, India",
        refLabel: "Booking #TEST1234",
        imageUrl: "",
        checkInLabel: "3 Jun 2027",
        checkOutLabel: "4 Jun 2027",
        durationLabel: "1 night",
        guestsLabel: "2 guests",
        isPaid: true,
        totalAmount: 1180,
        preview: standardCancellation,
        cancelAction: "/bookings/test/cancel",
        redirectTo: "/bookings",
      },
    },
  );
  assert(cancelPreviewDialogHtml.includes("Stay subtotal (before GST)"));
  assert(cancelPreviewDialogHtml.includes("GST paid (100% refunded)"));
  assert(cancelPreviewDialogHtml.includes("Cancellation charge deducted"));
  assert(cancelPreviewDialogHtml.includes(standardCancellation.feeRuleLabel));
  assert(cancelPreviewDialogHtml.includes("Estimated refund"));

  // 2. Booking schema defaults
  const sampleBooking = new Booking({
    listing: new mongoose.Types.ObjectId(),
    guest: new mongoose.Types.ObjectId(),
    guestName: "Smoke Test",
    guestNames: ["Smoke Test", "Second Guest"],
    guestDetails: [
      { name: "Smoke Test", age: 35, gender: "male" },
      { name: "Second Guest", age: 29, gender: "prefer-not-to-say" },
    ],
    guestEmail: "smoke@example.com",
    guestPhone: "9876543210",
    checkIn,
    checkOut,
    guests: 2,
    totalAmount: 1180,
  });
  await sampleBooking.validate();
  const sampleListing = new Listing({
    title: "Cozy House in Goa",
    location: "Goa",
    country: "India",
    geometry: { type: "Point", coordinates: [73.8, 15.3] },
  });
  await sampleListing.validate();
  assert.match(sampleListing.slug, /^cozy-house-in-goa-[a-f0-9]{8}$/);
  assert(sampleListing.slug.length <= 33);
  assert.deepStrictEqual(sampleBooking.guestNames, [
    "Smoke Test",
    "Second Guest",
  ]);
  assert.deepStrictEqual(
    sampleBooking.guestDetails.map(({ age, gender }) => ({ age, gender })),
    [
      { age: 35, gender: "male" },
      { age: 29, gender: "prefer-not-to-say" },
    ],
  );
  assert.strictEqual(sampleBooking.paymentStatus, "unpaid");
  assert.strictEqual(sampleBooking.cancellationFee, 0);
  assert.strictEqual(sampleBooking.hostNotificationSent, false);
  assert.strictEqual(
    sampleBooking.startAt.toISOString(),
    "2027-06-10T08:30:00.000Z",
  );
  assert.strictEqual(
    sampleBooking.endAt.toISOString(),
    "2027-06-13T05:30:00.000Z",
  );
  const customIntervalBooking = new Booking({
    listing: new mongoose.Types.ObjectId(),
    guest: new mongoose.Types.ObjectId(),
    guestName: "Interval Guest",
    guestNames: ["Interval Guest"],
    guestDetails: [{ name: "Interval Guest", age: 27, gender: "female" }],
    guestEmail: "interval@example.com",
    guestPhone: "9876543210",
    checkIn: new Date("2027-06-15T00:00:00.000Z"),
    checkOut: new Date("2027-06-15T00:00:00.000Z"),
    startAt: new Date("2027-06-15T10:00:00.000Z"),
    endAt: new Date("2027-06-15T18:00:00.000Z"),
    guests: 1,
    totalAmount: 1180,
  });
  await customIntervalBooking.validate();
  assert.strictEqual(
    customIntervalBooking.startAt.toISOString(),
    "2027-06-15T10:00:00.000Z",
  );
  assert.strictEqual(
    customIntervalBooking.endAt.toISOString(),
    "2027-06-15T18:00:00.000Z",
  );
  assert.deepStrictEqual(
    bookingController.normalizeBookingGuestNames(
      { guestNames: [" Guest One ", "Guest Two"] },
      2,
    ),
    ["Guest One", "Guest Two"],
  );
  assert.strictEqual(
    bookingController.normalizeBookingGuestNames(
      { guestNames: ["Guest One"] },
      2,
    ),
    null,
  );
  assert.deepStrictEqual(
    bookingController.normalizeBookingGuestDetails(
      {
        guestNames: ["Guest One", "Guest Two"],
        guestAges: ["35", "0"],
        guestGenders: ["male", "prefer-not-to-say"],
      },
      2,
    ),
    [
      {
        name: "Guest One",
        category: "adult",
        age: 35,
        gender: "male",
        isPrimary: true,
      },
      {
        name: "Guest Two",
        category: "adult",
        age: 0,
        gender: "prefer-not-to-say",
        isPrimary: false,
      },
    ],
  );
  assert.strictEqual(
    bookingController.normalizeBookingGuestDetails(
      {
        guestNames: ["Guest One"],
        guestAges: ["121"],
        guestGenders: ["female"],
      },
      1,
    ),
    null,
  );
  assert.strictEqual(
    bookingController.normalizeBookingGuestDetails(
      {
        guestNames: ["Guest One", "Guest Two"],
        guestAges: ["35"],
        guestGenders: ["male", "female"],
      },
      2,
    ),
    null,
  );
  assert.strictEqual(
    bookingController.normalizeBookingGuestDetails(
      {
        guestNames: ["Guest One"],
        guestAges: ["35"],
        guestGenders: ["other"],
      },
      1,
    ),
    null,
  );
  assert.strictEqual(
    bookingController.normalizeBookingGuestNames(
      { guestNames: ["Guest One", ""] },
      2,
    ),
    null,
  );
  const multiGuestBookingInput = bookingSchema.validate({
    booking: {
      guestNames: ["Guest One", "Guest Two"],
      guestAges: [35, 29],
      guestGenders: ["male", "female"],
      guestEmail: "smoke@example.com",
      guestPhone: "9876543210",
      checkIn: "2027-06-10",
      checkOut: "2027-06-13",
      guests: 2,
    },
  });
  assert.strictEqual(multiGuestBookingInput.error, undefined);
  assert.strictEqual(
    bookingController.canHostDeclineBooking({
      status: "pending",
      paymentStatus: "unpaid",
    }),
    true,
  );
  assert.strictEqual(
    bookingController.canHostDeclineBooking({
      status: "pending",
      paymentStatus: "paid",
    }),
    false,
  );
  assert.strictEqual(
    bookingController.canHostDeclineBooking({
      status: "confirmed",
      paymentStatus: "unpaid",
    }),
    false,
  );
  const overlappingStay = [
    {
      checkIn: new Date("2027-06-10T00:00:00.000Z"),
      checkOut: new Date("2027-06-12T00:00:00.000Z"),
    },
  ];
  assert.strictEqual(
    bookingController.hasAvailableRoomCapacity(
      overlappingStay,
      1,
      checkIn,
      checkOut,
    ),
    false,
  );
  assert.strictEqual(
    bookingController.hasAvailableRoomCapacity(
      overlappingStay,
      2,
      checkIn,
      checkOut,
    ),
    true,
  );

  // 3. Razorpay checkout & webhook HMAC signature checks
  const prevSecret = process.env.RAZORPAY_KEY_SECRET;
  const prevWhSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  process.env.RAZORPAY_KEY_SECRET = "smoke_test_secret";
  process.env.RAZORPAY_WEBHOOK_SECRET = "smoke_wh_secret";
  try {
    const validSig = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update("order_1|pay_1")
      .digest("hex");
    assert.strictEqual(
      razorpayService.verifyRazorpaySignature({
        orderId: "order_1",
        paymentId: "pay_1",
        signature: validSig,
      }),
      true,
    );
    assert.strictEqual(
      razorpayService.verifyRazorpaySignature({
        orderId: "order_1",
        paymentId: "pay_1",
        signature: "bad_sig",
      }),
      false,
    );

    const rawBody = Buffer.from('{"event":"payment.captured"}');
    const validWhSig = crypto
      .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(rawBody)
      .digest("hex");
    assert.strictEqual(
      razorpayService.verifyRazorpayWebhookSignature(rawBody, validWhSig),
      true,
    );
    assert.strictEqual(
      razorpayService.verifyRazorpayWebhookSignature(rawBody, "wrong_sig"),
      false,
    );
  } finally {
    if (prevSecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = prevSecret;
    if (prevWhSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
    else process.env.RAZORPAY_WEBHOOK_SECRET = prevWhSecret;
  }

  // 4. PDF generation (paid + cancelled/refunded)
  const listingMock = {
    _id: new mongoose.Types.ObjectId(),
    title: "Smoke Villa",
    location: "Goa",
    country: "India",
    geometry: { type: "Point", coordinates: [73.8278, 15.4909] },
    price: 1000,
    owner: { username: "host_demo", email: "host@example.com" },
  };
  assert.strictEqual(
    getListingMapUrl(listingMock),
    "https://www.google.com/maps/search/?api=1&query=15.4909%2C73.8278",
  );
  assert.strictEqual(
    getListingMapUrl({ location: "Goa", country: "India" }),
    "https://www.google.com/maps/search/?api=1&query=Goa%2C%20India",
  );
  assert.strictEqual(getListingMapUrl({}), null);
  const paidPdf = await generatePaymentReceiptPdf({
    _id: sampleBooking._id,
    listing: listingMock,
    guest: { username: "guest_demo", email: "guest@example.com" },
    guestName: "Smoke Test",
    guestEmail: "smoke@example.com",
    guestPhone: "9876543210",
    checkIn,
    checkOut,
    guests: 2,
    totalAmount: 1180,
    paymentStatus: "paid",
    razorpayPaymentId: "pay_1",
    razorpayOrderId: "order_1",
  });
  assert.strictEqual(paidPdf.toString("ascii", 0, 5), "%PDF-");

  const refundPdf = await generatePaymentReceiptPdf({
    _id: sampleBooking._id,
    listing: listingMock,
    guest: { username: "guest_demo", email: "guest@example.com" },
    guestName: "Smoke Test",
    guestEmail: "smoke@example.com",
    guestPhone: "9876543210",
    checkIn,
    checkOut,
    guests: 2,
    totalAmount: 1180,
    status: "cancelled",
    paymentStatus: "refunded",
    cancellationFee: 200,
    refundAmount: 980,
    refundId: "rfnd_1",
    razorpayPaymentId: "pay_1",
    razorpayOrderId: "order_1",
  });
  assert.strictEqual(refundPdf.toString("ascii", 0, 5), "%PDF-");

  const gmailCredentialKeys = [
    "GMAIL_CLIENT_ID",
    "GMAIL_CLIENT_SECRET",
    "GMAIL_REFRESH_TOKEN",
  ];
  const savedGmailCredentials = Object.fromEntries(
    gmailCredentialKeys.map((key) => [key, process.env[key]]),
  );
  for (const key of gmailCredentialKeys) delete process.env[key];
  try {
    await assert.rejects(
      mailerService.deliverMail({
        to: "traveler@example.com",
        subject: "StayPoint test",
        text: "Test",
        html: "<p>Test</p>",
      }),
      /GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, and GMAIL_REFRESH_TOKEN must be configured/,
    );
  } finally {
    for (const [key, value] of Object.entries(savedGmailCredentials)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  // 5. Email builder checks
  const mailGuestDetails = [
    { name: "Smoke Test", age: 30, gender: "male" },
    { name: "Second Guest", age: 25, gender: "prefer-not-to-say" },
  ];
  const hostMail = mailerService.buildHostNewBookingEmailContent({
    _id: sampleBooking._id,
    listing: listingMock,
    guestName: "Smoke Test",
    guestNames: ["Smoke Test", "Second Guest"],
    guestDetails: mailGuestDetails,
    guestEmail: "smoke@example.com",
    guestPhone: "9876543210",
    checkIn,
    checkOut,
    guests: 2,
    totalAmount: 1180,
    razorpayPaymentId: "pay_1",
  });
  assert(hostMail.subject.includes("New Paid Booking Request"));
  const confirmedHostMail = mailerService.buildHostNewBookingEmailContent({
    _id: sampleBooking._id,
    listing: listingMock,
    guestName: "Smoke Test",
    guestNames: ["Smoke Test", "Second Guest"],
    guestDetails: mailGuestDetails,
    guestEmail: "smoke@example.com",
    guestPhone: "9876543210",
    checkIn,
    checkOut,
    guests: 2,
    totalAmount: 1180,
    paymentStatus: "paid",
    status: "confirmed",
    razorpayPaymentId: "pay_1",
  });
  assert(confirmedHostMail.subject.includes("New Confirmed Booking"));
  assert(confirmedHostMail.text.includes("No action is needed"));
  assert(confirmedHostMail.html.includes(">CONFIRMED</span>"));
  assert(confirmedHostMail.html.includes("Open host bookings"));
  assert(confirmedHostMail.html.includes("/host/bookings"));
  assert(
    confirmedHostMail.text.includes(
      "Guest 1: Name: Smoke Test · Age: 30 · Gender: Male",
    ),
  );
  assert(
    confirmedHostMail.text.includes(
      "Guest 2: Name: Second Guest · Age: 25 · Gender: Prefer not to say",
    ),
  );
  assert(confirmedHostMail.html.includes("Guest 1"));
  assert(confirmedHostMail.html.includes(">25</td>"));
  assert(confirmedHostMail.html.includes(">Prefer not to say</td>"));
  const confirmedGuestMail = mailerService.buildBookingConfirmationEmailContent(
    {
      _id: sampleBooking._id,
      listing: listingMock,
      guestName: "Smoke Test",
      guestNames: ["Smoke Test", "Second Guest"],
      guestDetails: mailGuestDetails,
      guestEmail: "smoke@example.com",
      guestPhone: "9876543210",
      checkIn,
      checkOut,
      guests: 2,
      totalAmount: 1180,
      paymentStatus: "paid",
      status: "confirmed",
      razorpayPaymentId: "pay_1",
    },
  );
  assert(confirmedGuestMail.text.includes("booking is confirmed"));
  assert(confirmedGuestMail.html.includes("View booking details"));
  assert(confirmedGuestMail.html.includes("/bookings/"));
  assert(
    confirmedGuestMail.html.includes("Your payment receipt PDF is attached"),
  );
  assert(
    confirmedGuestMail.text.includes(
      "Guest 2: Name: Second Guest · Age: 25 · Gender: Prefer not to say",
    ),
  );
  const infantGuestMail = mailerService.buildBookingConfirmationEmailContent({
    _id: sampleBooking._id,
    listing: listingMock,
    guestName: "Infant",
    guestNames: ["Infant"],
    guestDetails: [{ name: "Infant", age: 0, gender: "female" }],
    checkIn,
    checkOut,
    guests: 1,
    totalAmount: 1180,
    paymentStatus: "paid",
    status: "confirmed",
  });
  assert(
    infantGuestMail.text.includes(
      "Guest 1: Name: Infant · Age: 0 · Gender: Female",
    ),
  );
  assert(infantGuestMail.html.includes('Age</td><td align="right"'));

  const cancelledGuestMail = mailerService.buildBookingStatusUpdateEmailContent(
    {
      _id: sampleBooking._id,
      listing: listingMock,
      guestName: "Smoke Test",
      guestNames: ["Smoke Test", "Second Guest"],
      guestDetails: mailGuestDetails,
      guestEmail: "smoke@example.com",
      guestPhone: "9876543210",
      checkIn,
      checkOut,
      guests: 2,
      totalAmount: 1180,
      status: "cancelled",
      paymentStatus: "refunded",
      cancellationFee: 200,
      refundAmount: 980,
      refundId: "rfnd_1",
      razorpayPaymentId: "pay_1",
    },
    "cancelled",
  );
  assert(cancelledGuestMail.subject.includes("Booking Cancelled"));
  assert(cancelledGuestMail.html.includes("Less: Cancellation Charge"));
  assert(cancelledGuestMail.html.includes("Total Refunded"));
  assert(cancelledGuestMail.html.includes("View booking details"));
  assert(
    cancelledGuestMail.text.includes(
      "Guest 1: Name: Smoke Test · Age: 30 · Gender: Male",
    ),
  );
  assert(
    cancelledGuestMail.text.includes(
      "Guest 2: Name: Second Guest · Age: 25 · Gender: Prefer not to say",
    ),
  );
  assert(cancelledGuestMail.html.includes("Guest details"));
  assert(cancelledGuestMail.html.includes("Second Guest"));
  assert(
    cancelledGuestMail.html.includes(
      "Your Cancellation &amp; Refund PDF receipt is attached to this email.",
    ),
  );

  const originalGuestConfirmationEmail =
    mailerService.sendBookingConfirmationEmail;
  const originalHostBookingEmail = mailerService.sendHostNewBookingEmail;
  const sentBookingEmails = [];
  mailerService.sendBookingConfirmationEmail = async (bookingId) => {
    sentBookingEmails.push(["guest", bookingId]);
    return { sent: true };
  };
  mailerService.sendHostNewBookingEmail = async (bookingId) => {
    sentBookingEmails.push(["host", bookingId]);
    return { sent: true };
  };
  try {
    const retryEmails = await bookingController.notifyPaidBookingOutcome(
      { _id: sampleBooking._id },
      { confirmed: true, notify: false },
    );
    assert.strictEqual(retryEmails.length, 2);
    assert.deepStrictEqual(
      sentBookingEmails.map(([recipient]) => recipient),
      ["guest", "host"],
    );
    sentBookingEmails.length = 0;
    const skippedEmails = await bookingController.notifyPaidBookingOutcome(
      { _id: sampleBooking._id },
      { confirmed: false, notify: false },
    );
    assert.strictEqual(skippedEmails, null);
    assert.strictEqual(sentBookingEmails.length, 0);
  } finally {
    mailerService.sendBookingConfirmationEmail = originalGuestConfirmationEmail;
    mailerService.sendHostNewBookingEmail = originalHostBookingEmail;
  }

  const welcomeMail = mailerService.buildWelcomeEmailContent({
    username: "<traveler>",
  });
  assert(welcomeMail.subject.includes("Welcome to StayPoint"));
  assert(welcomeMail.text.includes("Welcome, <traveler>!"));
  assert(
    welcomeMail.text.includes("https://staypoint-1-5gs8.onrender.com/listings"),
  );
  assert(welcomeMail.html.includes("Welcome, &lt;traveler&gt;!"));
  assert(
    welcomeMail.html.includes(
      'href="https://staypoint-1-5gs8.onrender.com/listings"',
    ),
  );
  assert(welcomeMail.html.includes(">Explore stays</a>"));
  assert(!welcomeMail.html.includes("Welcome, <traveler>!"));
  const gmailConfigKeys = [
    "GMAIL_CLIENT_ID",
    "GMAIL_CLIENT_SECRET",
    "GMAIL_REFRESH_TOKEN",
    "EMAIL_FROM",
  ];
  const savedGmailConfig = Object.fromEntries(
    gmailConfigKeys.map((key) => [key, process.env[key]]),
  );
  const originalFetch = global.fetch;
  const gmailRequests = [];
  process.env.GMAIL_CLIENT_ID = "gmail-client-id";
  process.env.GMAIL_CLIENT_SECRET = "gmail-client-secret";
  process.env.GMAIL_REFRESH_TOKEN = "gmail-refresh-token";
  process.env.EMAIL_FROM = "StayPoint Bookings <sender@example.com>";
  global.fetch = async (url, options) => {
    gmailRequests.push({ url, options });
    if (url === "https://oauth2.googleapis.com/token") {
      const tokenRequest = new URLSearchParams(options.body);
      assert.strictEqual(tokenRequest.get("grant_type"), "refresh_token");
      assert.strictEqual(tokenRequest.get("client_id"), "gmail-client-id");
      assert.strictEqual(
        tokenRequest.get("refresh_token"),
        "gmail-refresh-token",
      );
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: "gmail-access-token",
          expires_in: 3600,
        }),
      };
    }
    assert.strictEqual(
      url,
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    );
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: `gmail-message-${gmailRequests.length}` }),
    };
  };
  try {
    const gmailDelivery = await mailerService.deliverMail({
      to: "traveler@example.com",
      subject: "StayPoint test",
      text: "Your booking is confirmed.",
      html: "<p>Your booking is confirmed.</p>",
      attachments: [
        {
          filename: "receipt.pdf",
          content: Buffer.from("test receipt"),
          contentType: "application/pdf",
        },
      ],
    });
    assert.strictEqual(gmailDelivery.sent, true);
    assert.strictEqual(gmailDelivery.messageId, "gmail-message-2");
    assert.strictEqual(
      gmailRequests[0].url,
      "https://oauth2.googleapis.com/token",
    );
    assert.strictEqual(
      gmailRequests[1].url,
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    );
    assert.strictEqual(
      gmailRequests[1].options.headers.Authorization,
      "Bearer gmail-access-token",
    );
    assert.strictEqual(
      gmailRequests[1].options.headers["Content-Type"],
      "application/json",
    );
    const gmailPayload = JSON.parse(gmailRequests[1].options.body);
    const rawMime = Buffer.from(gmailPayload.raw, "base64url").toString("utf8");
    assert(rawMime.includes("From: StayPoint Bookings <sender@example.com>"));
    assert(rawMime.includes("To: traveler@example.com"));
    assert(
      rawMime.includes('Content-Type: application/pdf; name="receipt.pdf"'),
    );
    assert.strictEqual(
      rawMime.includes(Buffer.from("test receipt").toString("base64")),
      true,
    );
    assert(decodeMimeTextPart(rawMime).includes("Your booking is confirmed."));

    const welcomeDelivery = await mailerService.sendWelcomeEmail({
      to: "traveler@example.com",
      username: "traveler",
    });
    assert.strictEqual(welcomeDelivery.sent, true);
    const sentWelcomeMail = Buffer.from(
      JSON.parse(gmailRequests.at(-1).options.body).raw,
      "base64url",
    ).toString("utf8");
    assert(
      decodeMimeTextPart(sentWelcomeMail).includes("Welcome to StayPoint"),
    );

    const recoveryDelivery = await mailerService.sendRecoveryOtpEmail({
      to: "traveler@example.com",
      username: "traveler",
      code: "482193",
    });
    assert.strictEqual(recoveryDelivery.sent, true);
    const sentRecoveryMail = Buffer.from(
      JSON.parse(gmailRequests.at(-1).options.body).raw,
      "base64url",
    ).toString("utf8");
    assert(decodeMimeTextPart(sentRecoveryMail).includes("482193"));
    const requestCountBeforeInvalidOtp = gmailRequests.length;
    const invalidRecoveryDelivery = await mailerService.sendRecoveryOtpEmail({
      to: "traveler@example.com",
      code: "not-an-otp",
    });
    assert.strictEqual(invalidRecoveryDelivery.sent, false);
    assert.strictEqual(gmailRequests.length, requestCountBeforeInvalidOtp);

    global.fetch = async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: { message: "Gmail API access denied." } }),
    });
    await assert.rejects(
      mailerService.deliverMail({
        to: "traveler@example.com",
        subject: "StayPoint test",
        text: "Test",
        html: "<p>Test</p>",
      }),
      /Gmail API send request failed \(403\): Gmail API access denied\./,
    );
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(savedGmailConfig)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const recoveryOtpMail = mailerService.buildRecoveryOtpEmailContent({
    username: "<traveler>",
    code: "482193",
  });
  assert(recoveryOtpMail.subject.includes("recovery code"));
  assert(recoveryOtpMail.text.includes("482193"));
  assert(recoveryOtpMail.text.includes("expires in 10 minutes"));
  assert(recoveryOtpMail.html.includes("&lt;traveler&gt;"));
  assert(!recoveryOtpMail.html.includes("<traveler>"));

  // 6. Core route registration checks
  const userRoutes = userRouter.stack
    .filter((l) => l.route)
    .map(
      (l) =>
        `${Object.keys(l.route.methods).join(",").toUpperCase()} ${l.route.path}`,
    );
  assert(userRoutes.includes("GET /privacy"));
  assert(userRoutes.includes("GET /terms"));
  assert(userRoutes.some((r) => r.includes("/bookings/:id/receipt")));
  assert(userRoutes.includes("POST /bookings/:id/extensions/check"));
  assert(userRoutes.includes("POST /bookings/:id/extensions/hold"));
  assert(userRoutes.includes("POST /bookings/:id/extensions/:holdId/verify"));
  assert(userRoutes.includes("POST /bookings/:id/extensions/:holdId/fail"));
  assert(userRoutes.includes("POST /forgot/request-otp"));
  assert(userRoutes.includes("POST /forgot/verify-otp"));
  assert(userRoutes.includes("POST /profile/become-host"));
  assert(!userRoutes.includes("POST /forgot/password"));
  assert(userRoutes.includes("POST /profile/settings/phone"));

  const hostUpgradeUser = {
    _id: new mongoose.Types.ObjectId(),
    role: "guest",
    username: "traveler",
    authenticate: async (password) => ({
      user: password === "correct-password" ? hostUpgradeUser : false,
    }),
    save: async () => {},
  };
  let hostUpgradeRedirect;
  const hostUpgradeFlashes = [];
  await userController.becomeHost(
    {
      body: { currentPassword: "wrong-password" },
      user: hostUpgradeUser,
      session: {},
      flash: (type, message) => hostUpgradeFlashes.push({ type, message }),
    },
    {
      redirect: (url) => {
        hostUpgradeRedirect = url;
      },
    },
    (err) => {
      throw err;
    },
  );
  assert.strictEqual(hostUpgradeUser.role, "guest");
  assert.strictEqual(hostUpgradeRedirect, "/profile");
  assert(
    hostUpgradeFlashes.some(({ message }) =>
      /password is incorrect/i.test(message),
    ),
  );

  let successfulHostUpgradeRedirect;
  const hostUpgradeSession = {};
  await userController.becomeHost(
    {
      body: { currentPassword: "correct-password" },
      user: hostUpgradeUser,
      session: hostUpgradeSession,
      flash: () => {},
      login: (_user, callback) => callback(null),
    },
    {
      redirect: (url) => {
        successfulHostUpgradeRedirect = url;
      },
    },
    (err) => {
      throw err;
    },
  );
  assert.strictEqual(hostUpgradeUser.role, "host");
  assert.strictEqual(hostUpgradeSession.accountMode, "host");
  assert.strictEqual(successfulHostUpgradeRedirect, "/profile");

  const originalPhoneFindOne = User.findOne;
  const settingsPhoneUser = {
    _id: new mongoose.Types.ObjectId(),
    phone: undefined,
    save: async () => {},
  };
  let settingsPhoneQuery;
  let settingsPhoneRedirect;
  try {
    User.findOne = (query) => {
      settingsPhoneQuery = query;
      return { select: async () => null };
    };
    await userController.updateSettingsPhone(
      {
        body: { phone: "+91 98765-43210" },
        user: settingsPhoneUser,
        flash: () => {},
        login: (_user, callback) => callback(null),
      },
      {
        redirect: (url) => {
          settingsPhoneRedirect = url;
        },
      },
      (err) => {
        throw err;
      },
    );
  } finally {
    User.findOne = originalPhoneFindOne;
  }
  assert.strictEqual(settingsPhoneUser.phone, "9876543210");
  assert.strictEqual(settingsPhoneQuery.phone, "9876543210");
  assert.strictEqual(settingsPhoneRedirect, "/profile#tab-settings");

  const invalidSignupPasswords = [
    "Ab1!xyz",
    "abcdefgh!",
    "Abcdefg1",
    "Ab1! xyz9",
  ];
  for (const password of invalidSignupPasswords) {
    let signupError;
    let signupRedirect;
    await userController.signUp(
      {
        body: {
          username: "traveler",
          email: "traveler@example.com",
          password,
        },
        flash: (type, message) => {
          if (type === "error") signupError = message;
        },
      },
      {
        redirect: (url) => {
          signupRedirect = url;
        },
      },
      (err) => {
        throw err;
      },
    );
    assert.strictEqual(signupRedirect, "/signup");
    assert.match(signupError, /at least 8 characters/);
  }

  const originalSignupFindOne = User.findOne;
  const originalRegister = User.register;
  const originalSendWelcomeEmail = mailerService.sendWelcomeEmail;
  let createdSignupUser;
  let signupSuccessRedirect;
  let signupWelcomePayload;
  try {
    User.findOne = async () => null;
    User.register = async (user) => {
      createdSignupUser = user;
      return user;
    };
    mailerService.sendWelcomeEmail = async (payload) => {
      signupWelcomePayload = payload;
      return new Promise(() => {});
    };
    let signupTimeout;
    const signupResult = await Promise.race([
      userController
        .signUp(
          {
            body: {
              username: "phone-optional",
              email: "phone-optional@example.com",
              password: "Secure1!Password",
              role: "guest",
            },
            flash: () => {},
            session: {},
            login: (_user, callback) => callback(null),
          },
          {
            redirect: (url) => {
              signupSuccessRedirect = url;
            },
          },
          (err) => {
            throw err;
          },
        )
        .then(() => "completed"),
      new Promise((resolve) => {
        signupTimeout = setTimeout(() => resolve("timeout"), 1000);
      }),
    ]);
    clearTimeout(signupTimeout);
    assert.strictEqual(signupResult, "completed");
  } finally {
    User.findOne = originalSignupFindOne;
    User.register = originalRegister;
    mailerService.sendWelcomeEmail = originalSendWelcomeEmail;
  }
  assert.strictEqual(signupSuccessRedirect, "/listings");
  assert.strictEqual(createdSignupUser.phone, undefined);
  assert.strictEqual(signupWelcomePayload.to, "phone-optional@example.com");
  assert.strictEqual(signupWelcomePayload.username, "phone-optional");

  const originalFindOne = User.findOne;
  let profileUpdateQuery;
  const profileUser = {
    _id: new mongoose.Types.ObjectId(),
    username: "old-name",
    email: "existing@example.com",
    bio: "",
    save: async () => {},
  };
  let profileRedirect;
  try {
    User.findOne = (query) => {
      profileUpdateQuery = query;
      return { select: async () => null };
    };
    await userController.updateProfile(
      {
        body: {
          username: "new-name",
          email: "another-account@example.com",
          bio: "Updated bio",
        },
        user: profileUser,
        flash: () => {},
        login: (_user, callback) => callback(null),
      },
      {
        redirect: (url) => {
          profileRedirect = url;
        },
      },
      (err) => {
        throw err;
      },
    );
  } finally {
    User.findOne = originalFindOne;
  }
  assert.strictEqual(profileRedirect, "/profile");
  assert.strictEqual(profileUser.username, "new-name");
  assert.strictEqual(profileUser.bio, "Updated bio");
  assert.strictEqual(profileUser.email, "existing@example.com");
  assert.strictEqual(profileUpdateQuery.email, undefined);

  const listingRoutes = listingRouter.stack
    .filter((l) => l.route)
    .map(
      (l) =>
        `${Object.keys(l.route.methods).join(",").toUpperCase()} ${l.route.path}`,
    );
  assert(listingRoutes.includes("POST /:id/bookings/payment/order"));
  assert(listingRoutes.includes("POST /:id/bookings/payment/verify"));

  // 7. EJS compilation checks
  const viewsToCheck = [
    "views/includes/navbar.ejs",
    "views/legal.ejs",
    "views/listings/_booking-cancellation-policy.ejs",
    "views/listings/_booking-review-dialog.ejs",
    "views/listings/index.ejs",
    "views/listings/show.ejs",
    "views/users/booking-details.ejs",
    "views/users/bookings.ejs",
    "views/users/host-bookings.ejs",
    "views/users/my-listings.ejs",
    "views/users/profile.ejs",
    "views/users/signup.ejs",
    "views/users/forgot.ejs",
  ];
  for (const rel of viewsToCheck) {
    ejs.compile(fs.readFileSync(path.join(__dirname, "..", rel), "utf8"));
  }
  const bookingFormTemplate = fs.readFileSync(
    path.join(__dirname, "..", "views/listings/show.ejs"),
    "utf8",
  );
  const bookingReviewTemplate = fs.readFileSync(
    path.join(__dirname, "..", "views/listings/_booking-review-dialog.ejs"),
    "utf8",
  );
  const bookingFieldOrder = [
    'for="checkIn"',
    'for="checkOut"',
    'for="guests"',
    'for="guestName"',
    'for="guestPhone"',
    'for="guestEmail"',
  ].map((field) => bookingFormTemplate.indexOf(field));
  assert(bookingFieldOrder.every((position) => position >= 0));
  assert.deepStrictEqual(
    bookingFieldOrder,
    [...bookingFieldOrder].sort((a, b) => a - b),
  );
  assert(bookingFormTemplate.includes('name="booking[guestName]"'));
  assert(bookingFormTemplate.includes('id="roomsBooked"'));
  assert(bookingFormTemplate.includes('id="adultsInput"'));
  assert(bookingFormTemplate.includes('id="childrenInput"'));
  assert(bookingFormTemplate.includes('id="infantsInput"'));
  assert(bookingFormTemplate.includes('id="closeGuestsMenuBtn"'));
  assert(bookingFormTemplate.includes("not including infants"));
  assert(bookingFormTemplate.includes('id="guestCapacityAlert"'));
  assert(bookingFormTemplate.includes('id="addAnotherRoomBtn"'));
  assert(bookingFormTemplate.includes('class="smart-guest-counter"'));
  assert(
    !bookingFormTemplate.includes('<details class="show-guest-accordion-card"'),
  );
  assert(bookingReviewTemplate.includes('id="reviewGuestDetails"'));
  assert(!bookingReviewTemplate.includes('id="reviewGuestNames"'));
  const cancellationPreviewHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/users/booking-details.ejs"),
    {
      layout: () => "",
      booking: {
        _id: "booking-preview-test",
        listing: {
          _id: "listing-preview-test",
          title: "Test stay",
          location: "Goa",
          country: "India",
          price: 1000,
          images: [{ url: "https://example.com/stay.jpg" }],
          owner: { username: "Host" },
        },
        checkIn: new Date("2026-12-16T00:00:00.000Z"),
        checkOut: new Date("2026-12-17T00:00:00.000Z"),
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        confirmedAt: new Date("2026-12-01T00:00:00.000Z"),
        status: "confirmed",
        paymentStatus: "paid",
        totalAmount: 1180,
        guests: 2,
        guestName: "Traveler",
        guestNames: ["Traveler", "Second Traveler"],
        guestDetails: [
          { name: "Traveler", age: 30, gender: "male" },
          {
            name: "Second Traveler",
            age: 25,
            gender: "prefer-not-to-say",
          },
        ],
        guestEmail: "traveler@example.com",
        guestPhone: "9876543210",
      },
      isListingHost: false,
      canCancelBooking: true,
      cancellationPreview: {
        totalPaid: 1180,
        cancellationFee: 100,
        refundAmount: 1080,
      },
      razorpayConfigured: false,
    },
  );
  assert(cancellationPreviewHtml.includes("Test stay"));
  assert(cancellationPreviewHtml.includes("Check-in"));
  assert(!cancellationPreviewHtml.includes("Pre-Check-in Government ID Verification"));
  assert(!cancellationPreviewHtml.includes("Submit ID Securely"));
  assert(!cancellationPreviewHtml.includes("/checkin/identity"));
  assert(cancellationPreviewHtml.includes("Check-out"));
  assert(cancellationPreviewHtml.includes("Traveler, Second Traveler"));
  assert(
    cancellationPreviewHtml.includes(
      "Traveler: 30, Male; Second Traveler: 25, Prefer not to say",
    ),
  );
  assert(cancellationPreviewHtml.includes("Cancellation charge deducted"));
  assert(cancellationPreviewHtml.includes("1,180"));
  assert(cancellationPreviewHtml.includes("100"));
  assert(cancellationPreviewHtml.includes("1,080"));
  assert(cancellationPreviewHtml.includes("Confirm cancellation"));

  const reviewDialogHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/listings/_booking-review-dialog.ejs"),
    { listing: { title: "Test stay", location: "Goa", country: "India" } },
  );
  assert(reviewDialogHtml.includes("7 or more calendar days"));
  assert(reviewDialogHtml.includes("50% of the stay subtotal"));
  assert(reviewDialogHtml.includes("No-show"));

  // 8. Search, checkout, email, booking details, and PDF receipt always show identical priceQuote total
  const parityListing = {
    _id: new mongoose.Types.ObjectId(),
    slug: "parity-villa",
    title: "Parity Villa",
    location: "Goa",
    country: "India",
    category: "Rooms",
    price: 4000,
    images: [{ url: "https://example.com/stay.jpg" }],
    reviews: [],
    owner: { _id: new mongoose.Types.ObjectId(), username: "Host" },
  };
  const parityStartAt = new Date("2027-06-10T10:00:00.000Z");
  const parityEndAt = new Date("2027-06-11T16:00:00.000Z");
  const parityQuote = priceQuote({
    listing: parityListing,
    startAt: parityStartAt,
    endAt: parityEndAt,
  });
  const searchHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/listings/index.ejs"),
    {
      layout: () => "",
      allListings: [parityListing],
      q: "Goa",
      category: "",
      country: "",
      countries: ["India"],
      sort: "featured",
      searchInterval: {
        hasInterval: true,
        startAt: parityStartAt,
        endAt: parityEndAt,
        startAtIso: parityStartAt.toISOString(),
        endAtIso: parityEndAt.toISOString(),
        checkIn: "2027-06-10",
        checkOut: "2027-06-11",
        startTime: "10:00",
        endTime: "16:00",
      },
      listingQuotes: { [String(parityListing._id)]: parityQuote },
      priceQuote,
    },
  );
  assert(!searchHtml.includes("listing-price tax-enabled"));
  assert(searchHtml.includes("5,250"));
  assert(searchHtml.includes("incl. GST"));
  assert(searchHtml.includes("1 day 6 hrs"));

  // Home page UI polish assertions: categories above heading, Beach present, labels removed, sort prefix, GST note, 4/3/2/2 cols, GST-only note
  assert(searchHtml.includes('data-category="Beach"'));
  assert(
    searchHtml.includes("Adults") &&
      searchHtml.includes("Children") &&
      searchHtml.includes("Infants"),
  );
  assert(!searchHtml.includes("DISCOVER YOUR NEXT GETAWAY"));
  assert(!searchHtml.includes("Handpicked for you"));
  assert(!searchHtml.includes(">+GST<"));
  assert(searchHtml.includes("Sort: Featured"));
  assert(searchHtml.includes("Prices exclude GST"));
  assert(
    searchHtml.includes("row-cols-2 row-cols-sm-2 row-cols-md-3 row-cols-lg-3 row-cols-xl-4"),
  );
  assert(
    searchHtml.indexOf('id="filters"') < searchHtml.indexOf('id="explore"'),
  );

  // Mobile-only home UI checks: Start your search, two-line search summary, sideways category chips, hidden Recently viewed, conditional offer banner
  assert(searchHtml.includes('id="mobileSearchTrigger"') && searchHtml.includes("2027-06-10"));
  assert(searchHtml.includes("Homes in") && searchHtml.includes("10\u201311 Jun 2027"));
  assert(searchHtml.includes('id="mobileFullSearchModal"'));
  assert(searchHtml.includes('id="mobileCategoryChips"'));
  assert(searchHtml.includes('id="mobileRecentlyViewedSection"') && searchHtml.includes("Recently viewed"));
  assert(!searchHtml.includes("m-offer-banner"));

  const offerHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/listings/index.ejs"),
    {
      layout: () => "",
      allListings: [parityListing],
      searchQuery: "",
      category: "",
      country: "",
      countries: ["India"],
      sort: "featured",
      searchInterval: { hasInterval: false },
      listingQuotes: { [String(parityListing._id)]: parityQuote },
      priceQuote,
      mobileOffer: { maxDiscountPercent: 15, discountedCount: 1, ctaUrl: "/listings?offer=discount" },
      mobileWeekendShowcase: {
        city: "Jaipur",
        checkIn: "2027-06-11",
        checkOut: "2027-06-13",
        seeAllUrl: "/listings?q=Jaipur",
        items: [{ listing: parityListing, quote2Nights: parityQuote }],
      },
    },
  );
  assert(offerHtml.includes("Start your search"));
  assert(offerHtml.includes("m-offer-banner") && offerHtml.includes("Browse stays"));
  assert(offerHtml.includes("Stays in Jaipur this weekend"));
  assert(offerHtml.includes("Suggested destinations") && offerHtml.includes("Nearby") && offerHtml.includes("Clear all"));
  assert(offerHtml.includes('id="mobileNextStepBtn"') && offerHtml.includes('id="mobileSearchSubmitBtn"'));
  assert(!offerHtml.includes(">Experiences<") && !offerHtml.includes(">Services<"));
  assert(!offerHtml.includes("Check-in time") && !offerHtml.includes("Check-out time"));

  const emptySearchHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/listings/index.ejs"),
    {
      layout: () => "",
      allListings: [parityListing],
      searchQuery: "",
      category: "",
      country: "",
      countries: ["India"],
      sort: "featured",
      hasSearched: true,
      searchInterval: { hasInterval: false },
      listingQuotes: { [String(parityListing._id)]: parityQuote },
      priceQuote,
    },
  );
  assert(emptySearchHtml.includes("Homes nearby"));
  assert(emptySearchHtml.includes("Any week") && emptySearchHtml.includes("Add guests"));

  const layoutHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/layouts/boilerplate.ejs"),
    {
      body: "<div>body</div>",
      currUser: null,
      activeAccountMode: "guest",
      canHostAccount: false,
      currentPath: "/listings",
      success: [],
      error: [],
    },
  );
  assert(layoutHtml.includes('class="m-bottom-nav"'));
  assert(layoutHtml.includes("Explore") && layoutHtml.includes("Wishlist") && layoutHtml.includes("Trips") && layoutHtml.includes("Profile"));
  assert(!layoutHtml.includes(">Messages<"));

  const bookingsLayoutHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/layouts/boilerplate.ejs"),
    {
      body: "<div>bookings</div>",
      currUser: null,
      activeAccountMode: "guest",
      canHostAccount: false,
      currentPath: "/bookings",
      success: [],
      error: [],
    },
  );
  assert(
    bookingsLayoutHtml.includes('id="mobileSearchTrigger"') &&
      bookingsLayoutHtml.includes("Start your search") &&
      bookingsLayoutHtml.includes('id="mobileFullSearchModal"'),
  );

  const profileLayoutHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/layouts/boilerplate.ejs"),
    {
      body: "<div>profile</div>",
      currUser: null,
      activeAccountMode: "guest",
      canHostAccount: false,
      currentPath: "/profile",
      success: [],
      error: [],
    },
  );
  assert(
    !profileLayoutHtml.includes('id="mobileSearchTrigger"') &&
      !profileLayoutHtml.includes('id="mobileFullSearchModal"'),
  );

  const navHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/includes/navbar.ejs"),
    {
      currUser: {
        _id: new mongoose.Types.ObjectId(),
        username: "guest",
        email: "guest@example.com",
      },
      activeAccountMode: "guest",
      canHostAccount: false,
      q: "",
    },
  );
  assert(
    navHtml.includes('data-trip-search="header"') &&
      navHtml.includes('id="navWhereInput"'),
  );
  assert(
    navHtml.includes("Adults") &&
      navHtml.includes("Children") &&
      navHtml.includes("Infants"),
  );
  assert(!navHtml.includes("Check-in time") && !navHtml.includes("Check-out time"));
  assert(navHtml.includes('href="/bookings"') && navHtml.includes("My trips"));
  assert(
    navHtml.includes("Become a host") &&
      navHtml.includes("/profile#settings-hosting"),
  );
  assert(
    navHtml.includes('href="/profile#tab-settings"') &&
      navHtml.includes("Settings"),
  );
  assert(!navHtml.includes("List your property"));
  assert(
    navHtml.indexOf(
      'class="dropdown-menu dropdown-menu-end profile-dropdown"',
    ) < navHtml.indexOf('id="themeToggle"'),
  );

  const hostNavHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/includes/navbar.ejs"),
    {
      currUser: {
        _id: new mongoose.Types.ObjectId(),
        username: "host",
        email: "host@example.com",
      },
      activeAccountMode: "host",
      canHostAccount: true,
      q: "",
    },
  );
  assert(
    hostNavHtml.includes('href="/host/bookings"') &&
      hostNavHtml.includes("Guest bookings"),
  );
  assert(
    hostNavHtml.includes('href="/listings/new"') &&
      hostNavHtml.includes("List your property"),
  );
  assert(!hostNavHtml.includes("My trips"));

  const zeroGstListing = {
    ...parityListing,
    _id: new mongoose.Types.ObjectId(),
    price: 0,
  };
  const zeroGstHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/listings/index.ejs"),
    {
      layout: () => "",
      allListings: [zeroGstListing],
      searchQuery: "",
      category: "",
      country: "",
      countries: ["India"],
      sort: "featured",
      searchInterval: { hasInterval: false },
      listingQuotes: {
        [String(zeroGstListing._id)]: {
          subtotal: 0,
          discountPercent: 0,
          discountLabel: "",
          gstRate: 0,
          gstPercent: 0,
          gstLabel: "GST exempt",
          gstSummaryLabel: "GST exempt",
          gstAmount: 0,
          totalAmount: 0,
          durationLabel: "1 night",
        },
      },
    },
  );
  assert(!zeroGstHtml.includes("incl. GST</small>"));

  const showHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/listings/show.ejs"),
    {
      layout: () => "",
      listing: parityListing,
      reviews: [],
      bookedRanges: [],
      availabilityRanges: [],
      totalRooms: 1,
      userBookedRanges: [],
      userListingBooking: null,
      canCancelUserListingBooking: false,
      currUser: { _id: new mongoose.Types.ObjectId(), username: "guest" },
      initialSearchInterval: {
        hasInterval: true,
        checkIn: "2027-06-10",
        checkOut: "2027-06-11",
        startTime: "10:00",
        endTime: "16:00",
      },
      priceQuote,
    },
  );
  assert(showHtml.includes("4,200"));
  assert(showHtml.includes("GST (5%)"));
  assert(showHtml.includes('id="startTime"'));
  assert(showHtml.includes('value="10:00"'));
  assert(showHtml.includes('value="16:00"'));

  const parityBooking = {
    _id: new mongoose.Types.ObjectId(),
    listing: parityListing,
    guestName: "Smoke Test",
    guestNames: ["Smoke Test"],
    guestDetails: [{ name: "Smoke Test", age: 29, gender: "male" }],
    guestEmail: "smoke@example.com",
    guestPhone: "9876543210",
    checkIn: new Date("2027-06-10T00:00:00.000Z"),
    checkOut: new Date("2027-06-11T00:00:00.000Z"),
    startAt: parityStartAt,
    endAt: parityEndAt,
    createdAt: new Date("2027-06-01T00:00:00.000Z"),
    confirmedAt: new Date("2027-06-01T00:00:00.000Z"),
    status: "confirmed",
    paymentStatus: "paid",
    subtotal: parityQuote.subtotal,
    gstRate: parityQuote.gstRate,
    gstAmount: parityQuote.gstAmount,
    totalAmount: parityQuote.totalAmount,
    guests: 1,
    razorpayPaymentId: "pay_parity_1",
  };
  const parityMail =
    mailerService.buildBookingConfirmationEmailContent(parityBooking);
  assert(parityMail.text.includes("5,250"));
  assert(parityMail.html.includes("5,250"));
  assert(parityMail.text.includes("GST (5%)"));
  assert(parityMail.text.includes("1 day 6 hrs"));

  const parityDetailsHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/users/booking-details.ejs"),
    {
      layout: () => "",
      booking: parityBooking,
      isListingHost: false,
      canCancelBooking: false,
      cancellationPreview: null,
      razorpayConfigured: false,
      priceQuote,
    },
  );
  assert(parityDetailsHtml.includes("5,250"));
  assert(parityDetailsHtml.includes("GST (5%)"));
  assert(parityDetailsHtml.includes("1 day 6 hrs"));

  const extendableDetailsHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/users/booking-details.ejs"),
    {
      layout: () => "",
      booking: parityBooking,
      isListingHost: false,
      canCancelBooking: true,
      canExtendBooking: true,
      activeExtensionHold: null,
      cancellationPreview: null,
      razorpayConfigured: true,
      priceQuote,
    },
  );
  assert(extendableDetailsHtml.includes('id="bookingExtensionBox"'));
  assert(extendableDetailsHtml.includes("Extend by +6 hours"));
  assert(extendableDetailsHtml.includes("Extend by +1 night"));
  assert(extendableDetailsHtml.includes("/js/bookingExtension.js"));

  const parityPdf = await generatePaymentReceiptPdf(parityBooking);
  assert(
    Buffer.isBuffer(parityPdf) &&
      parityPdf.subarray(0, 5).toString("utf8") === "%PDF-",
  );
  const rawPdf = parityPdf.toString("latin1");
  const streamChunks = [];
  for (const match of rawPdf.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try {
      const buf = Buffer.from(match[1], "latin1");
      streamChunks.push(zlib.inflateSync(buf).toString("latin1"));
    } catch {
      streamChunks.push(match[1]);
    }
  }
  const decodedPdf = `${rawPdf}\n${streamChunks.join("\n")}`;
  // Rejoin kerned PDF TJ runs (<...> or (...)) before decoding hex strings
  const unkerned = decodedPdf
    .replace(/>[\s\d.-]*</g, "")
    .replace(/\)[\s\d.-]*\(/g, "");
  const hexDecoded = unkerned.replace(/<([0-9a-fA-F]+)>/g, (_, hex) =>
    Buffer.from(hex, "hex").toString("latin1"),
  );
  const fullPdfSearchable = `${decodedPdf}\n${unkerned}\n${hexDecoded}`;
  assert(fullPdfSearchable.includes("5,250"));
  assert(fullPdfSearchable.includes("GST (5%)"));
  assert(fullPdfSearchable.includes("1 day 6 hrs"));
  const forgotTemplate = ejs.compile(
    fs.readFileSync(
      path.join(__dirname, "..", "views/users/forgot.ejs"),
      "utf8",
    ),
  );
  const requestRecoveryHtml = forgotTemplate({
    layout: () => "",
    recoveryStep: "request",
    recoveryFlow: null,
    maskedRecoveryEmail: "",
    resendCooldownSeconds: 0,
    verifiedAccount: null,
    openPasswordForm: false,
    recoverySuccess: null,
  });
  assert(requestRecoveryHtml.includes("Recover your access"));
  assert(
    requestRecoveryHtml.includes(
      "Enter your registered email. We&#39;ll send a code to help you get back in.",
    ) ||
      requestRecoveryHtml.includes(
        "Enter your registered email. We'll send a code to help you get back in.",
      ),
  );
  assert(!requestRecoveryHtml.includes("auth-mode-tabs"));
  assert(!requestRecoveryHtml.includes("Forgot username"));
  assert(
    !requestRecoveryHtml.includes(
      "Verify your registered email to recover your username or set a fresh password.",
    ),
  );

  const otpRecoveryHtml = forgotTemplate({
    layout: () => "",
    recoveryStep: "verify",
    recoveryFlow: { email: "traveler@example.com" },
    maskedRecoveryEmail: "t*******@example.com",
    resendCooldownSeconds: 45,
    verifiedAccount: null,
    openPasswordForm: false,
    recoverySuccess: null,
  });
  assert(otpRecoveryHtml.includes("/forgot/verify-otp"));
  assert(otpRecoveryHtml.includes("t*******@example.com"));
  assert(otpRecoveryHtml.includes("Verify code"));
  assert(otpRecoveryHtml.includes("Resend code in 45s"));

  const verifiedRecoveryHtml = forgotTemplate({
    layout: () => "",
    recoveryStep: "verified",
    recoveryFlow: null,
    maskedRecoveryEmail: "",
    resendCooldownSeconds: 0,
    verifiedAccount: { username: "staytraveler" },
    openPasswordForm: false,
    recoverySuccess: null,
  });
  assert(verifiedRecoveryHtml.includes("@staytraveler"));
  assert(verifiedRecoveryHtml.includes("Set new password"));
  assert(verifiedRecoveryHtml.includes("Back to log in"));
  assert(verifiedRecoveryHtml.includes('id="recoveryResetPasswordPanel" class="auth-reset-panel" hidden'));

  const completeRecoveryHtml = forgotTemplate({
    layout: () => "",
    recoveryStep: "complete",
    recoveryFlow: null,
    maskedRecoveryEmail: "",
    resendCooldownSeconds: 0,
    verifiedAccount: null,
    openPasswordForm: false,
    recoverySuccess: { username: "staytraveler" },
  });
  assert(completeRecoveryHtml.includes("Password updated"));
  assert(completeRecoveryHtml.includes("/login?username=staytraveler"));

  const signupTemplate = ejs.compile(
    fs.readFileSync(
      path.join(__dirname, "..", "views/users/signup.ejs"),
      "utf8",
    ),
  );
  const signupHtml = signupTemplate({ layout: () => "" });
  assert(!signupHtml.includes('name="phone"'));
  assert(signupHtml.includes('minlength="8"'));
  assert(signupHtml.includes("(?=.*[A-Za-z])(?=.*[0-9])"));
  assert(signupHtml.includes("special character."));
  assert(signupHtml.includes("<strong>GUEST</strong>"));
  assert(signupHtml.includes("<strong>HOST</strong>"));

  const profileViewPath = path.join(__dirname, "..", "views/users/profile.ejs");
  const profileTemplate = ejs.compile(
    fs.readFileSync(profileViewPath, "utf8"),
    { filename: profileViewPath },
  );
  const blockedProfileHtml = profileTemplate({
    layout: () => "",
    currUser: {
      _id: new mongoose.Types.ObjectId(),
      username: "hosttester",
      email: "host@example.com",
      role: "host",
      notificationPreferences: {},
      privacySettings: {},
    },
    canHost: true,
    activeAccountMode: "host",
    listingCount: 1,
    profileStats: {
      upcomingTripsCount: 1,
      pastTripsCount: 0,
      totalTrips: 1,
      totalListings: 1,
      totalHostBookings: 1,
      pendingHostRequestsCount: 0,
      confirmedHostBookingsCount: 1,
      totalReviews: 1,
    },
    upcomingTrips: [],
    allTrips: [],
    yourListings: [],
    hostBookingsList: [],
    myReviews: [],
    recentActivities: [],
    wishlistCatalog: [],
    deletionEligibility: {
      eligible: false,
      canPauseListings: false,
      blockers: ["Your properties have 1 upcoming or active guest booking."],
      counts: {
        guestUpcomingBookings: 0,
        guestActiveHolds: 0,
        hostUpcomingBookings: 1,
        hostActiveHolds: 0,
        ownedListingsCount: 1,
        activeListingsCount: 1,
        authoredReviewsCount: 1,
      },
    },
  });
  assert(blockedProfileHtml.includes('id="deleteAccountDialog"'));
  assert(blockedProfileHtml.includes("/profile/delete-account"));
  assert(blockedProfileHtml.includes("/profile/listings/pause"));
  assert(blockedProfileHtml.includes("remove all reviews you wrote"));
  assert(blockedProfileHtml.includes("Active stays or holds prevent deletion"));
  assert(blockedProfileHtml.includes('href="/bookings"'));
  assert(blockedProfileHtml.includes("My Trips"));
  assert(!blockedProfileHtml.includes("sp-deletion-ready-note"));
  assert(blockedProfileHtml.includes("sp-btn-danger-outline"));
  assert(blockedProfileHtml.includes("Delete permanently"));
  assert(blockedProfileHtml.includes("StayPoint account"));
  assert(!blockedProfileHtml.includes("Save Preferences"));
  assert(blockedProfileHtml.includes("Always on"));
  assert(blockedProfileHtml.includes("Show saved count"));

  // Settings sidebar section order & single Become a Host trigger check
  const sidebarOrder = [
    'href="#settings-account"',
    'href="#settings-security"',
    'href="#settings-notifications"',
    'href="#settings-privacy"',
    'href="#settings-display"',
    'href="#settings-hosting"',
    'href="#settings-delete"',
  ];
  let prevIdx = -1;
  for (const href of sidebarOrder) {
    const idx = blockedProfileHtml.indexOf(href);
    assert(idx > prevIdx, `Expected ${href} in sidebar in order`);
    prevIdx = idx;
  }
  const becomeHostHostMatches =
    blockedProfileHtml.match(/id="becomeHostBtn"/g) || [];
  assert.strictEqual(
    becomeHostHostMatches.length,
    0,
    "Host user should not see Become a Host button",
  );

  const guestProfileHtml = profileTemplate({
    layout: () => "",
    currUser: {
      _id: new mongoose.Types.ObjectId(),
      username: "guesttester",
      email: "guest@example.com",
      role: "guest",
      notificationPreferences: {},
      privacySettings: {},
    },
    canHost: false,
    activeAccountMode: "guest",
    listingCount: 0,
    profileStats: {
      upcomingTripsCount: 0,
      pastTripsCount: 0,
      totalTrips: 0,
      totalListings: 0,
      totalHostBookings: 0,
      pendingHostRequestsCount: 0,
      confirmedHostBookingsCount: 0,
      totalReviews: 0,
    },
    upcomingTrips: [],
    allTrips: [],
    yourListings: [],
    hostBookingsList: [],
    myReviews: [],
    recentActivities: [],
    wishlistCatalog: [],
    deletionEligibility: {
      eligible: true,
      canPauseListings: false,
      blockers: [],
      counts: {
        guestUpcomingBookings: 0,
        guestActiveHolds: 0,
        hostUpcomingBookings: 0,
        hostActiveHolds: 0,
        ownedListingsCount: 0,
        activeListingsCount: 0,
        authoredReviewsCount: 0,
      },
    },
  });
  const becomeHostMatches = guestProfileHtml.match(/id="becomeHostBtn"/g) || [];
  assert.strictEqual(
    becomeHostMatches.length,
    1,
    "Expected exactly one Become a Host trigger",
  );
  assert(
    guestProfileHtml.indexOf('id="becomeHostBtn"') >
      guestProfileHtml.indexOf('id="settings-hosting"'),
  );
  assert(guestProfileHtml.includes('id="becomeHostDialog"'));
  assert(
    blockedProfileHtml.indexOf("Show saved count") >
      blockedProfileHtml.indexOf('id="settings-display"'),
  );
  assert(
    blockedProfileHtml.indexOf("Show saved count") <
      blockedProfileHtml.indexOf('id="settings-hosting"'),
  );
  assert(guestProfileHtml.includes('id="editProfileFullName"'));
  assert(guestProfileHtml.includes('id="editProfileGender"'));
  assert(guestProfileHtml.includes('id="editProfileAge"'));
  assert(guestProfileHtml.includes('id="editProfilePhotoInput"'));
  assert(guestProfileHtml.includes('enctype="multipart/form-data"'));
  assert(
    /SP-[A-F0-9]{8}/.test(guestProfileHtml),
    "Expected readable SP-XXXXXXXX User ID",
  );
  assert(guestProfileHtml.includes('data-security-open="email"'));
  assert(guestProfileHtml.includes('data-security-open="password"'));
  assert(guestProfileHtml.includes('data-security-cancel="email"'));
  assert(guestProfileHtml.includes('data-security-cancel="password"'));
  assert(guestProfileHtml.includes('href="/forgot"'));
  assert(guestProfileHtml.includes('id="pwCheckLength"'));
  assert(guestProfileHtml.includes('id="pwCheckMatch"'));
  assert(guestProfileHtml.includes("sp-security-form-stack"));

  const pendingEmailProfileHtml = profileTemplate({
    layout: () => "",
    currUser: {
      _id: new mongoose.Types.ObjectId(),
      username: "pendinguser",
      email: "old@example.com",
      pendingEmail: "new@example.com",
      emailChangeOtpExpiresAt: new Date(Date.now() + 9 * 60 * 1000),
      emailChangeOtpSentAt: new Date(Date.now() - 10 * 1000),
      role: "guest",
      notificationPreferences: {},
      privacySettings: {},
    },
    canHost: false,
    activeAccountMode: "guest",
    listingCount: 0,
    profileStats: {
      upcomingTripsCount: 0,
      pastTripsCount: 0,
      totalTrips: 0,
      totalListings: 0,
      totalHostBookings: 0,
      pendingHostRequestsCount: 0,
      confirmedHostBookingsCount: 0,
      totalReviews: 0,
    },
    upcomingTrips: [],
    allTrips: [],
    yourListings: [],
    hostBookingsList: [],
    myReviews: [],
    recentActivities: [],
    wishlistCatalog: [],
    deletionEligibility: {
      eligible: true,
      canPauseListings: false,
      blockers: [],
      counts: {
        guestUpcomingBookings: 0,
        guestActiveHolds: 0,
        hostUpcomingBookings: 0,
        hostActiveHolds: 0,
        ownedListingsCount: 0,
        activeListingsCount: 0,
        authoredReviewsCount: 0,
      },
    },
  });
  assert(pendingEmailProfileHtml.includes('id="settingsEmailOtpInput"'));
  assert(pendingEmailProfileHtml.includes('id="emailOtpExpiryCountdown"'));
  assert(pendingEmailProfileHtml.includes('id="emailOtpResendBtn"'));
  assert(pendingEmailProfileHtml.includes("Change email"));
  assert(guestProfileHtml.includes("sp-host-benefits"));
  assert(guestProfileHtml.includes("What will be deleted"));
  assert(guestProfileHtml.includes("What will be kept"));
  assert(!guestProfileHtml.includes("sp-deletion-ready-note"));
  assert(guestProfileHtml.includes("Show my name on reviews"));
  assert(guestProfileHtml.includes("Share contact with host"));
  assert(guestProfileHtml.includes("StayPoint guest"));
  assert(guestProfileHtml.includes("Add phone number"));

  const listingsClientJs = fs.readFileSync(
    path.join(__dirname, "..", "public/js/listings.js"),
    "utf8",
  );
  assert(
    listingsClientJs.includes("accountDeleted") &&
      listingsClientJs.includes("staypoint-favorites"),
  );

  // 5-Step /listings/new wizard, edit.ejs, and removed fields verification
  const newListingHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/listings/new.ejs"),
    {
      layout: () => "",
      currUser: {
        _id: new mongoose.Types.ObjectId(),
        username: "host1",
        email: "host1@example.com",
      },
      mapToken: "pk.test",
    },
  );
  assert(newListingHtml.includes('id="wizardProgressBar"'));
  assert(
    newListingHtml.includes('id="wizardBackBtn"') &&
      newListingHtml.includes('id="wizardNextBtn"') &&
      newListingHtml.includes('id="wizardPublishBtn"'),
  );
  for (let stepNum = 1; stepNum <= 5; stepNum++) {
    assert(
      newListingHtml.includes(`data-wizard-step="${stepNum}"`),
      `Expected step ${stepNum}`,
    );
  }
  assert(newListingHtml.includes("Use my current location"));
  assert(newListingHtml.includes("Use different contact details"));
  assert(newListingHtml.includes('id="mobileStep5Preview"'));
  assert(newListingHtml.includes('id="wizardGstLiveBox"'));
  assert(newListingHtml.includes("/js/newListingWizard.js"));
  // Placeholders instead of prefilled values on /listings/new
  assert(
    !newListingHtml.includes('id="totalRooms"\n') ||
      !newListingHtml.includes(
        'name="listing[totalRooms]"\n                  class="form-control"\n                  required\n                  value=',
      ),
  );
  assert(!/id="hostEmail"[^>]*value=/.test(newListingHtml));

  const editListingHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/listings/edit.ejs"),
    {
      layout: () => "",
      currUser: {
        _id: new mongoose.Types.ObjectId(),
        username: "host1",
        email: "host1@example.com",
      },
      categories: ["Rooms", "Mountains"],
      priceQuote,
      mapToken: "pk.test",
      listing: {
        _id: new mongoose.Types.ObjectId(),
        slug: "test-villa",
        title: "Test Villa",
        description: "Desc",
        location: "Jaipur",
        country: "India",
        price: 2500,
        totalRooms: 2,
        maxGuests: 4,
        discounts: { longStay3Percent: 10, weeklyPercent: 15 },
        checkInGuide: {
          parkingInfo: "Slot A",
          arrivalInstructions: "Call",
          directions: "Main Rd",
        },
        geometry: { type: "Point", coordinates: [75.8, 26.9] },
        images: [{ url: "https://example.com/1.jpg", filename: "1" }],
      },
    },
  );
  const hostCalHtml = await ejs.renderFile(
    path.join(__dirname, "..", "views/users/host-calendar.ejs"),
    {
      layout: () => "",
      listing: {
        _id: new mongoose.Types.ObjectId(),
        title: "Test Villa",
        maxGuests: 4,
        maxGuestsPerRoom: 2,
        totalRooms: 2,
        discounts: { longStay3Percent: 10, weeklyPercent: 15 },
        extensionPricing: { hours6Percent: 30, hours12Percent: 60 },
        checkInGuide: {
          parkingInfo: "Slot A",
          arrivalInstructions: "Call",
          directions: "Main Rd",
        },
      },
      blocks: [],
      bookings: [],
      blockReasons: ["Offline Booking", "Maintenance", "Personal Use"],
      availability: {
        availabilityRanges: [],
        soldOutRanges: [],
        blockedRanges: [],
      },
    },
  );

  for (const removedField of [
    "monthlyPercent",
    "weekdayPercent",
    "extensionPricing][hourlyRate",
    "extensionPricing][minCharge",
    "extraChildChargePerNight",
    "extraInfantChargePerNight",
    "wifiName",
    "wifiPassword",
    "gateCode",
    "doorCode",
  ]) {
    assert(
      !newListingHtml.includes(removedField),
      `new.ejs must not include ${removedField}`,
    );
    assert(
      !editListingHtml.includes(removedField),
      `edit.ejs must not include ${removedField}`,
    );
    assert(
      !hostCalHtml.includes(removedField),
      `host-calendar.ejs must not include ${removedField}`,
    );
  }

  // Joi listingSchema validation accepts new 5-step payload cleanly
  const validWizardSchemaRes = listingSchema.validate({
    listing: {
      title: "Wizard Stay",
      description: "Clean mountain stay",
      category: "",
      totalRooms: "2",
      maxGuestsPerRoom: "3",
      country: "India",
      location: "Manali",
      price: "2500",
      gstRate: "",
      discounts: { longStay3Percent: "10", weeklyPercent: "15" },
      checkInGuide: {
        arrivalInstructions: "Reception",
        parkingInfo: "Gate P1",
        directions: "Mall Rd",
      },
      hostEmail: "",
      hostPhone: "",
    },
  });
  assert.strictEqual(validWizardSchemaRes.error, undefined);

  // Mobile layout CSS check
  const styleCss = fs.readFileSync(
    path.join(__dirname, "..", "public/css/listing-forms.css"),
    "utf8",
  );
  assert(
    styleCss.includes(".sp-wizard-desktop-preview") &&
      styleCss.includes(".sp-wizard-mobile-preview"),
  );

  // Edit page uses the same 5-step wizard layout
  assert(editListingHtml.includes('id="wizardProgressBar"'));
  for (let stepNum = 1; stepNum <= 5; stepNum++) {
    assert(
      editListingHtml.includes(`data-wizard-step="${stepNum}"`),
      `Expected edit step ${stepNum}`,
    );
  }
  assert(editListingHtml.includes("Save changes"));
  assert(editListingHtml.includes('id="mobileStep5Preview"'));
  assert(editListingHtml.includes("/js/newListingWizard.js"));

  // Tax-exempt / unregistered host override must not appear in new/edit forms
  assert(!newListingHtml.includes("Tax-exempt / Unregistered host"));
  assert(!editListingHtml.includes("Tax-exempt / Unregistered host"));
  assert(!newListingHtml.includes('id="gstRate"'));
  assert(!editListingHtml.includes('id="gstRate"'));

  // Booking card on show.ejs uses simplified layout with 3h/6h/12h presets, muted check-in/out summary line, requests, and Select dates CTA
  const showBookingCardHtml = fs.readFileSync(
    path.join(__dirname, "..", "views/listings/show.ejs"),
    "utf8",
  );
  assert(showBookingCardHtml.includes('"day_use_3"'));
  assert(showBookingCardHtml.includes('"day_use_6"'));
  assert(showBookingCardHtml.includes('"half_day_12"'));
  assert(!showBookingCardHtml.includes("one_half_days_36"));
  assert(showBookingCardHtml.includes('id="stayTimesLine"'));
  assert(showBookingCardHtml.includes('id="roomsBooked"'));
  assert(showBookingCardHtml.includes('id="arrivalTime"'));
  assert(showBookingCardHtml.includes('id="earlyCheckInRequested"'));
  assert(showBookingCardHtml.includes('id="lateCheckOutRequested"'));
  assert(showBookingCardHtml.includes('id="specialRequests"'));
  assert(showBookingCardHtml.includes("Discounts and Cancellation policy"));
  assert(showBookingCardHtml.includes("Select dates"));
  assert(
    showBookingCardHtml.includes('name="review[bookingId]"') &&
      !showBookingCardHtml.includes('name="bookingId"'),
    "Verified stay review form must submit review[bookingId] so Joi validateReview accepts it",
  );

  // Blocker 1: schema.js accepts bookingForSomeoneElse with optional guestEmail & normalized Indian phone,
  // while still requiring email for self-bookings and rejecting invalid review payloads.
  const someoneElseBlankEmail = bookingSchema.validate({
    booking: {
      bookingForSomeoneElse: true,
      guestName: "Rohan Sharma",
      guestEmail: "",
      guestPhone: "+91 91234 56789",
      checkIn: "2027-06-10",
      checkOut: "2027-06-12",
      guests: 1,
    },
  });
  assert.strictEqual(
    someoneElseBlankEmail.error,
    undefined,
    someoneElseBlankEmail.error?.message,
  );
  assert.strictEqual(someoneElseBlankEmail.value.booking.guestPhone, "9123456789");

  const someoneElseInvalidEmail = bookingSchema.validate({
    booking: {
      bookingForSomeoneElse: "true",
      guestName: "Rohan Sharma",
      guestEmail: "not-an-email",
      guestPhone: "9123456789",
      checkIn: "2027-06-10",
      checkOut: "2027-06-12",
      guests: 1,
    },
  });
  assert(someoneElseInvalidEmail.error, "Invalid non-empty third-party email must fail");

  const selfBlankEmail = bookingSchema.validate({
    booking: {
      bookingForSomeoneElse: false,
      guestName: "Self Booker",
      guestEmail: "",
      guestPhone: "9123456789",
      checkIn: "2027-06-10",
      checkOut: "2027-06-12",
      guests: 1,
    },
  });
  assert(selfBlankEmail.error, "Self booking with blank email must fail");

  const validReviewPayload = reviewSchema.validate({
    review: {
      rating: 5,
      comment: "Clean rooms and easy check-in.",
      bookingId: String(new mongoose.Types.ObjectId()),
    },
  });
  assert.strictEqual(validReviewPayload.error, undefined);

  // Blocker 2: destroyListing deletes by resolved listing._id even when req.params.id is a slug
  {
    const targetListingId = new mongoose.Types.ObjectId();
    const targetSlug = "test-villa-slug-a1b2c3d4";
    let deletedByArg = null;
    const origListingFindOne = Listing.findOne;
    const origListingDelete = Listing.findByIdAndDelete;
    const origBookingExists = Booking.exists;
    const origExtHoldExists = BookingExtensionHold.exists;
    const origUserUpdateMany = User.updateMany;
    try {
      Listing.findOne = async (q) =>
        q?.slug === targetSlug
          ? { _id: targetListingId, slug: targetSlug, images: [] }
          : null;
      Listing.findByIdAndDelete = async (idArg) => {
        deletedByArg = idArg;
        return { _id: targetListingId, slug: targetSlug, images: [] };
      };
      Booking.exists = async () => null;
      BookingExtensionHold.exists = async () => null;
      User.updateMany = async () => ({ modifiedCount: 0 });

      const flashMessages = [];
      let redirectedTo = "";
      await listingsController.destroyListing(
        {
          params: { id: targetSlug },
          body: {},
          get: () => "",
          flash: (type, msg) => flashMessages.push({ type, msg }),
        },
        {
          redirect: (url) => {
            redirectedTo = url;
          },
        },
      );

      assert.strictEqual(String(deletedByArg), String(targetListingId));
      assert.strictEqual(redirectedTo, "/listings");
      assert.strictEqual(flashMessages[0]?.type, "success");
    } finally {
      Listing.findOne = origListingFindOne;
      Listing.findByIdAndDelete = origListingDelete;
      Booking.exists = origBookingExists;
      BookingExtensionHold.exists = origExtHoldExists;
      User.updateMany = origUserUpdateMany;
    }
  }

  // Blocker 3: buildSanitizedGuestVerificationView exists and JSON guest actions succeed without encryptedIdNumber leak
  {
    const rawBooking = {
      _id: new mongoose.Types.ObjectId(),
      listing: { owner: new mongoose.Types.ObjectId() },
      guests: 2,
      guestName: "Primary Guest",
      guestNames: ["Primary Guest"],
      guestDetails: [{ name: "Primary Guest", isPrimary: true }],
      timingRequest: {
        earlyCheckInRequested: true,
        lateCheckOutRequested: false,
        status: "pending",
      },
      checkInVerification: {
        status: "verified",
        submittedAt: new Date("2027-06-01T10:00:00.000Z"),
        reviewedAt: new Date("2027-06-01T12:00:00.000Z"),
        rejectionReason: "",
        guestDocs: [
          {
            guestName: "Primary Guest",
            idType: "aadhaar",
            encryptedIdNumber: "SECRET_AES_CIPHER",
            maskedIdNumber: "XXXX-XXXX-1234",
            nationality: "Indian",
            city: "Jaipur",
          },
        ],
      },
      save: async () => {},
    };
    const sanitizedView =
      bookingController.buildSanitizedGuestVerificationView(rawBooking);
    assert.strictEqual(sanitizedView.status, "verified");
    assert.strictEqual(sanitizedView.submittedCount, 1);
    assert.strictEqual(sanitizedView.guestDocs[0].maskedIdNumber, "XXXX-XXXX-1234");
    assert.strictEqual(sanitizedView.guestDocs[0].encryptedIdNumber, undefined);

    const origBookingFindById = Booking.findById;
    try {
      Booking.findById = () => ({
        populate: async () => rawBooking,
      });
      let jsonStatus = 200;
      let jsonBody = null;
      await bookingController.decideBookingTimingRequest(
        {
          user: { _id: rawBooking.listing.owner },
          params: { id: String(rawBooking._id) },
          body: { decision: "approved", hostNote: "Welcome early" },
          headers: { accept: "application/json" },
          xhr: true,
          flash() {},
        },
        {
          status(code) {
            jsonStatus = code;
            return this;
          },
          json(payload) {
            jsonBody = payload;
            return this;
          },
          redirect() {},
        },
      );
      assert.strictEqual(jsonStatus, 200);
      assert.strictEqual(jsonBody?.ok, true);
      assert.strictEqual(jsonBody?.verification?.status, "verified");
      assert(!JSON.stringify(jsonBody).includes("SECRET_AES_CIPHER"));
    } finally {
      Booking.findById = origBookingFindById;
    }
  }

  // Blocker 4: computeHostAnalytics serializes bookingId & listingTitle matching host-bookings.ejs links
  {
    const nowAnchor = new Date("2027-06-10T06:00:00.000Z");
    const upListingId = new mongoose.Types.ObjectId();
    const upBookingId = new mongoose.Types.ObjectId();
    const analytics = computeHostAnalytics({
      listings: [{ _id: upListingId, title: "Sunset Haveli", totalRooms: 2 }],
      bookings: [
        {
          _id: upBookingId,
          listing: upListingId,
          guestName: "Ananya Roy",
          status: "confirmed",
          paymentStatus: "paid",
          startAt: new Date("2027-06-12T08:30:00.000Z"),
          endAt: new Date("2027-06-14T05:30:00.000Z"),
          subtotal: 4000,
          totalAmount: 4200,
          platformCommissionAmount: 400,
          hostNetEarnings: 3600,
          payoutStatus: "pending",
        },
      ],
      now: nowAnchor,
    });
    assert.strictEqual(analytics.upcomingCheckIns.length, 1);
    assert.strictEqual(analytics.upcomingCheckIns[0].bookingId, String(upBookingId));
    assert.strictEqual(analytics.upcomingCheckIns[0].listingTitle, "Sunset Haveli");
    assert.strictEqual(analytics.upcomingCheckOuts[0].bookingId, String(upBookingId));

    const hostBookingsHtml = await ejs.renderFile(
      path.join(__dirname, "..", "views/users/host-bookings.ejs"),
      {
        layout: () => "",
        bookings: [],
        listings: [{ _id: upListingId, title: "Sunset Haveli" }],
        selectedListing: null,
        statusFilter: "",
        hostListingsCount: 1,
        hostAnalytics: analytics,
      },
    );
    assert(hostBookingsHtml.includes(`/bookings/${upBookingId}`));
    assert(hostBookingsHtml.includes("Sunset Haveli"));
    assert(!hostBookingsHtml.includes("/bookings/undefined"));
  }

  // Blocker 5: HostBlock full_day saves blockScope="full_day" and overrides default 14:00/11:00 form times
  {
    const hostId = new mongoose.Types.ObjectId();
    const calListingId = new mongoose.Types.ObjectId();
    let capturedCreateDoc = null;

    const origFindOneAndUpdate = Listing.findOneAndUpdate;
    const origListingUpdateOne = Listing.updateOne;
    const origBookingUpdateMany = Booking.updateMany;
    const origExtUpdateMany = BookingExtensionHold.updateMany;
    const origBookingFind = Booking.find;
    const origExtFind = BookingExtensionHold.find;
    const origBlockFind = HostBlock.find;
    const origBlockCreate = HostBlock.create;
    try {
      Listing.findOneAndUpdate = async () => ({
        _id: calListingId,
        owner: hostId,
        totalRooms: 2,
        maxGuestsPerRoom: 2,
      });
      Listing.updateOne = async () => ({ acknowledged: true });
      Booking.updateMany = async () => ({ acknowledged: true });
      BookingExtensionHold.updateMany = async () => ({ acknowledged: true });
      Booking.find = () => ({
        select() {
          return this;
        },
        sort() {
          return this;
        },
        lean: async () => [],
      });
      BookingExtensionHold.find = () => ({
        select() {
          return this;
        },
        lean: async () => [],
      });
      HostBlock.find = () => ({
        select() {
          return this;
        },
        sort() {
          return this;
        },
        lean: async () => [],
      });
      HostBlock.create = async (doc) => {
        capturedCreateDoc = doc;
        return { _id: new mongoose.Types.ObjectId(), ...doc };
      };

      let blockStatus = 0;
      let blockPayload = null;
      await bookingController.createHostBlock(
        {
          user: { _id: hostId },
          params: { id: String(calListingId) },
          body: {
            blockScope: "full_day",
            reason: "Maintenance",
            checkIn: "2027-06-10",
            checkOut: "2027-06-10",
            startTime: "14:00",
            endTime: "11:00",
            roomsBlocked: "1",
          },
          query: {},
          headers: { accept: "application/json" },
          xhr: true,
          flash() {},
        },
        {
          status(code) {
            blockStatus = code;
            return this;
          },
          json(payload) {
            blockPayload = payload;
            return this;
          },
          redirect() {},
        },
      );

      assert.strictEqual(blockStatus, 201);
      assert.strictEqual(blockPayload?.ok, true);
      assert.strictEqual(capturedCreateDoc?.blockScope, "full_day");
      assert.strictEqual(
        capturedCreateDoc?.startAt?.toISOString(),
        "2027-06-09T18:30:00.000Z",
      );
      assert.strictEqual(
        capturedCreateDoc?.endAt?.toISOString(),
        "2027-06-10T18:29:00.000Z",
      );
      assert(hostCalHtml.includes('name="blockScope"'));
      assert(hostCalHtml.includes("function syncBlockFormMode()"));
    } finally {
      Listing.findOneAndUpdate = origFindOneAndUpdate;
      Listing.updateOne = origListingUpdateOne;
      Booking.updateMany = origBookingUpdateMany;
      BookingExtensionHold.updateMany = origExtUpdateMany;
      Booking.find = origBookingFind;
      BookingExtensionHold.find = origExtFind;
      HostBlock.find = origBlockFind;
      HostBlock.create = origBlockCreate;
    }
  }

  // Batch 2A-1: createBookingPaymentOrder recomputes amountInPaise after acquireRoomHold updates dates/rooms,
  // and verifyBookingPayment rejects invalid signatures even on replay.
  {
    const guestId = new mongoose.Types.ObjectId();
    const orderListingId = new mongoose.Types.ObjectId();
    const orderBookingId = new mongoose.Types.ObjectId();
    let capturedOrderAmount = null;
    const origRzpConfigured = razorpayService.isRazorpayConfigured;
    const origRzpCreds = razorpayService.getRazorpayCredentials;
    const origRzpCreateOrder = razorpayService.createRazorpayOrder;
    const origRzpVerifySig = razorpayService.verifyRazorpaySignature;
    const origBookingFindById = Booking.findById;
    const origBookingFindByIdAndUpdate = Booking.findByIdAndUpdate;
    const origBookingFindOne = Booking.findOne;
    const origBookingCountDocs = Booking.countDocuments;
    const origBookingUpdateMany = Booking.updateMany;
    const origBookingFind = Booking.find;
    const origExtUpdateMany = BookingExtensionHold.updateMany;
    const origExtFind = BookingExtensionHold.find;
    const origBlockFind = HostBlock.find;
    const origListingFindById = Listing.findById;
    const origListingFindOneAndUpdate = Listing.findOneAndUpdate;
    const origListingUpdateOne = Listing.updateOne;
    const origBookingFindOneAndUpdate = Booking.findOneAndUpdate;
    try {
      razorpayService.isRazorpayConfigured = () => true;
      razorpayService.getRazorpayCredentials = () => ({ keyId: "rzp_test_smoke" });
      razorpayService.createRazorpayOrder = async ({ amountInPaise }) => {
        capturedOrderAmount = amountInPaise;
        return { id: "order_updated_smoke", amount: amountInPaise, currency: "INR" };
      };
      razorpayService.verifyRazorpaySignature = ({ signature }) => signature === "valid_sig";

      const staleBooking = {
        _id: orderBookingId,
        listing: { _id: orderListingId, title: "Updated Suite" },
        guest: guestId,
        guestName: "Smoke Booker",
        guestEmail: "booker@example.com",
        guestPhone: "9876543210",
        status: "held",
        paymentStatus: "unpaid",
        checkIn: new Date("2027-07-10T00:00:00.000Z"),
        checkOut: new Date("2027-07-11T00:00:00.000Z"),
        startAt: new Date("2027-07-10T08:30:00.000Z"),
        endAt: new Date("2027-07-11T05:30:00.000Z"),
        roomsBooked: 1,
        guests: 1,
        totalAmount: 2100, // stale 1-room total
      };
      const listingDoc = {
        _id: orderListingId,
        title: "Updated Suite",
        price: 2000,
        totalRooms: 4,
        maxGuestsPerRoom: 2,
      };
      Booking.findById = () => ({
        populate() {
          return this;
        },
        then(resolve, reject) {
          return Promise.resolve(staleBooking).then(resolve, reject);
        },
      });
      Listing.findById = async () => listingDoc;
      Listing.findOneAndUpdate = async () => listingDoc;
      Listing.updateOne = async () => ({ acknowledged: true });
      Booking.updateMany = async () => ({ acknowledged: true });
      BookingExtensionHold.updateMany = async () => ({ acknowledged: true });
      Booking.find = () => ({
        select() {
          return this;
        },
        sort() {
          return this;
        },
        lean: async () => [],
      });
      BookingExtensionHold.find = () => ({
        select() {
          return this;
        },
        lean: async () => [],
      });
      HostBlock.find = () => ({
        select() {
          return this;
        },
        sort() {
          return this;
        },
        lean: async () => [],
      });
      Booking.findOne = () => ({
        select: async () => null,
      });
      Booking.countDocuments = async () => 0;
      Booking.findOneAndUpdate = async (_query, update) => ({
        ...staleBooking,
        ...(update?.$set || {}),
      });
      Booking.findByIdAndUpdate = async (_id, update) => ({
        ...staleBooking,
        ...(update?.$set || {}),
      });

      let orderStatus = 200;
      let orderBody = null;
      await bookingController.createBookingPaymentOrder(
        {
          user: { _id: guestId },
          params: { id: String(orderBookingId) },
          body: {
            booking: {
              roomsBooked: 2,
              adults: 2,
              guests: 2,
              checkIn: "2027-07-10",
              checkOut: "2027-07-12", // 2 nights * 2 rooms * 2000 = 8000 + 5% GST (400) = 8400
            },
          },
        },
        {
          status(code) {
            orderStatus = code;
            return this;
          },
          json(payload) {
            orderBody = payload;
            return this;
          },
        },
      );

      assert.strictEqual(orderStatus, 200);
      assert.strictEqual(orderBody?.ok, true);
      assert.strictEqual(capturedOrderAmount, 840000);
      assert.strictEqual(orderBody?.amount, 840000);

      // Invalid signature on an already-paid booking is rejected with 400
      staleBooking.paymentStatus = "paid";
      staleBooking.status = "confirmed";
      staleBooking.razorpayOrderId = "order_updated_smoke";
      staleBooking.razorpayPaymentId = "pay_smoke_paid";
      let verifyStatus = 200;
      let verifyBody = null;
      await bookingController.verifyBookingPayment(
        {
          user: { _id: guestId },
          params: { id: String(orderBookingId) },
          body: {
            razorpay_order_id: "order_updated_smoke",
            razorpay_payment_id: "pay_smoke_paid",
            razorpay_signature: "forged_sig",
          },
        },
        {
          status(code) {
            verifyStatus = code;
            return this;
          },
          json(payload) {
            verifyBody = payload;
            return this;
          },
        },
      );
      assert.strictEqual(verifyStatus, 400);
      assert.strictEqual(verifyBody?.ok, false);
    } finally {
      razorpayService.isRazorpayConfigured = origRzpConfigured;
      razorpayService.getRazorpayCredentials = origRzpCreds;
      razorpayService.createRazorpayOrder = origRzpCreateOrder;
      razorpayService.verifyRazorpaySignature = origRzpVerifySig;
      Booking.findById = origBookingFindById;
      Booking.findByIdAndUpdate = origBookingFindByIdAndUpdate;
      Booking.findOne = origBookingFindOne;
      Booking.countDocuments = origBookingCountDocs;
      Booking.updateMany = origBookingUpdateMany;
      Booking.find = origBookingFind;
      BookingExtensionHold.updateMany = origExtUpdateMany;
      BookingExtensionHold.find = origExtFind;
      HostBlock.find = origBlockFind;
      Listing.findById = origListingFindById;
      Listing.findOneAndUpdate = origListingFindOneAndUpdate;
      Listing.updateOne = origListingUpdateOne;
      Booking.findOneAndUpdate = origBookingFindOneAndUpdate;
    }
  }

  // Batch 2A-2: Multi-room extension quote, partial suggestion, and extension capacity check
  {
    const multiQuote = computeExtensionQuote({
      listing: { price: 2000, extensionPricing: { hours6Percent: 30 } },
      booking: {
        roomsBooked: 3,
        startAt: new Date("2027-07-10T08:30:00.000Z"),
      },
      oldEndAt: new Date("2027-07-11T05:30:00.000Z"),
      newEndAt: new Date("2027-07-11T11:30:00.000Z"), // 6h -> 30% * 2000 * 3 rooms = 1800
      extensionType: "hours_6",
    });
    assert.strictEqual(multiQuote.roomsBooked, 3);
    assert.strictEqual(multiQuote.baseSubtotal, 1800);
    assert.strictEqual(multiQuote.totalAmount, 1890);

    // Total 3 rooms; extending booking uses 2 rooms; existing 2-room booking starts at 15:00 -> partial cap before 15:00 - buffer
    const partial = buildPartialExtensionSuggestion({
      listing: { price: 2000, totalRooms: 3 },
      booking: {
        roomsBooked: 2,
        startAt: new Date("2027-07-10T08:30:00.000Z"),
      },
      intervals: [
        {
          startAt: new Date("2027-07-11T09:30:00.000Z"), // 15:00 IST
          endAt: new Date("2027-07-12T05:30:00.000Z"),
          roomsBooked: 2,
        },
      ],
      totalRooms: 3,
      oldEndAt: new Date("2027-07-11T05:30:00.000Z"), // 11:00 IST
      requestedEndAt: new Date("2027-07-12T05:30:00.000Z"),
      bufferMs: 60 * 60 * 1000,
    });
    assert(partial, "Expected continuous partial extension before 14:00 IST buffer boundary");
    assert.strictEqual(partial.endAt, "2027-07-11T08:30:00.000Z"); // 14:00 IST

    // 2-room extension hold exceeding total 3 rooms against an existing 2-room booking must refund on finalize
    const origExtFindById = BookingExtensionHold.findById;
    const origExtFindOneAndUpdate = BookingExtensionHold.findOneAndUpdate;
    const origExtFind = BookingExtensionHold.find;
    const origBookingFindById = Booking.findById;
    const origBookingFind = Booking.find;
    const origListingFindOneAndUpdate = Listing.findOneAndUpdate;
    const origListingUpdateOne = Listing.updateOne;
    const origBookingUpdateMany = Booking.updateMany;
    const origExtUpdateMany = BookingExtensionHold.updateMany;
    const origBlockFind = HostBlock.find;
    const origRzpRefund = razorpayService.refundRazorpayPayment;
    let extRefundCalls = [];
    try {
      const extListingId = new mongoose.Types.ObjectId();
      const extBookingId = new mongoose.Types.ObjectId();
      const extHoldId = new mongoose.Types.ObjectId();
      const holdObj = {
        _id: extHoldId,
        bookingId: extBookingId,
        listingId: extListingId,
        roomsBooked: 2,
        oldEndAt: new Date("2027-08-02T05:30:00.000Z"),
        newEndAt: new Date("2027-08-03T05:30:00.000Z"),
        oldCheckOut: new Date("2027-08-01T18:30:00.000Z"),
        newCheckOut: new Date("2027-08-02T18:30:00.000Z"),
        amount: 4200,
        subtotal: 4000,
        gstAmount: 200,
        status: "PAYMENT_PROCESSING",
        razorpayOrderId: "order_ext_multi",
      };
      BookingExtensionHold.findById = async () => holdObj;
      BookingExtensionHold.findOne = () => ({ select: async () => null });
      BookingExtensionHold.findOneAndUpdate = async (_q, update) => ({
        ...holdObj,
        ...(update?.$set || {}),
      });
      Booking.findById = async () => ({
        _id: extBookingId,
        listing: extListingId,
        roomsBooked: 2,
        status: "confirmed",
        paymentStatus: "paid",
        endAt: holdObj.oldEndAt,
        extensions: [],
      });
      Listing.findOneAndUpdate = async () => ({
        _id: extListingId,
        totalRooms: 3,
        maxGuestsPerRoom: 2,
      });
      Listing.updateOne = async () => ({ acknowledged: true });
      Booking.updateMany = async () => ({ acknowledged: true });
      BookingExtensionHold.updateMany = async () => ({ acknowledged: true });
      Booking.find = () => ({
        select() {
          return this;
        },
        lean: async () => [
          {
            startAt: new Date("2027-08-02T08:30:00.000Z"),
            endAt: new Date("2027-08-03T05:30:00.000Z"),
            roomsBooked: 2, // 2 + 2 > 3 totalRooms!
          },
        ],
      });
      BookingExtensionHold.find = () => ({
        select() {
          return this;
        },
        lean: async () => [],
      });
      HostBlock.find = () => ({
        select() {
          return this;
        },
        lean: async () => [],
      });
      razorpayService.refundRazorpayPayment = async (arg) => {
        extRefundCalls.push(arg);
        return { id: `rfnd_${arg.paymentId}` };
      };

      const finRes = await bookingController.finalizeExtensionHoldPayment({
        holdId: extHoldId,
        orderId: "order_ext_multi",
        paymentId: "pay_ext_multi_1",
      });
      assert.strictEqual(finRes.ok, false);
      assert.strictEqual(finRes.refunded, true);
      assert.strictEqual(extRefundCalls.length, 1);
      assert.strictEqual(extRefundCalls[0].paymentId, "pay_ext_multi_1");
    } finally {
      BookingExtensionHold.findById = origExtFindById;
      BookingExtensionHold.findOneAndUpdate = origExtFindOneAndUpdate;
      BookingExtensionHold.find = origExtFind;
      Booking.findById = origBookingFindById;
      Booking.find = origBookingFind;
      Listing.findOneAndUpdate = origListingFindOneAndUpdate;
      Listing.updateOne = origListingUpdateOne;
      Booking.updateMany = origBookingUpdateMany;
      BookingExtensionHold.updateMany = origExtUpdateMany;
      HostBlock.find = origBlockFind;
      razorpayService.refundRazorpayPayment = origRzpRefund;
    }
  }

  // Batch 2A-3 & 2A-4: Multi-payment refunds across initial + extensions, extension confirmation email, and extended receipt PDF
  {
    const refundCalls = [];
    const origRefund = razorpayService.refundRazorpayPayment;
    try {
      razorpayService.refundRazorpayPayment = async ({ paymentId, amountInPaise }) => {
        refundCalls.push({ paymentId, amountInPaise });
        return { id: `rfnd_${paymentId}` };
      };
      const extendedBooking = {
        _id: new mongoose.Types.ObjectId(),
        listing: { title: "Heritage Stay", location: "Jaipur", country: "India", price: 1000 },
        guest: { username: "guest", email: "guest@example.com" },
        guestName: "Smoke Guest",
        guestEmail: "guest@example.com",
        guestPhone: "9876543210",
        status: "confirmed",
        paymentStatus: "paid",
        razorpayPaymentId: "pay_initial_1",
        razorpayOrderId: "order_initial_1",
        subtotal: 2000,
        gstAmount: 230,
        totalAmount: 2230,
        guests: 2,
        roomsBooked: 1,
        startAt: new Date("2027-09-10T08:30:00.000Z"),
        endAt: new Date("2027-09-12T05:30:00.000Z"),
        extensions: [
          {
            holdId: new mongoose.Types.ObjectId(),
            oldEndAt: new Date("2027-09-11T05:30:00.000Z"),
            newEndAt: new Date("2027-09-11T17:30:00.000Z"),
            durationLabel: "12 hours",
            subtotal: 500,
            gstAmount: 25,
            amount: 525,
            razorpayPaymentId: "pay_ext_1",
          },
          {
            holdId: new mongoose.Types.ObjectId(),
            oldEndAt: new Date("2027-09-11T17:30:00.000Z"),
            newEndAt: new Date("2027-09-12T05:30:00.000Z"),
            durationLabel: "12 hours",
            subtotal: 500,
            gstAmount: 25,
            amount: 525,
            razorpayPaymentId: "pay_ext_2",
          },
        ],
      };

      const extPdf = await generatePaymentReceiptPdf(extendedBooking);
      assert(Buffer.isBuffer(extPdf) && extPdf.length > 1000);
      const extMail = mailerService.buildBookingExtensionEmailContent(
        extendedBooking,
        extendedBooking.extensions[1],
      );
      assert(extMail.subject.includes("Stay Extension Confirmed"));
      assert(extMail.text.includes("pay_ext_2"));
      assert(extMail.html.includes("2,230"));

      const multiRefundResult = await bookingController.processPaidBookingRefund(
        extendedBooking,
        "Guest cancelled",
        { cancellationFee: 100 },
      );
      assert.strictEqual(multiRefundResult.refundAmount, 2130);
      assert.deepStrictEqual(refundCalls, [
        { paymentId: "pay_initial_1", amountInPaise: 118000 },
        { paymentId: "pay_ext_1", amountInPaise: 52500 },
        { paymentId: "pay_ext_2", amountInPaise: 42500 },
      ]);
      assert.strictEqual(extendedBooking.refundIds.length, 3);
    } finally {
      razorpayService.refundRazorpayPayment = origRefund;
    }
  }

  // Batch 2B: map.js XSS fix, receipt host privacy + check-in pass redaction, host calendar sanitization, quote oracle privacy
  {
    const mapJsSrc = fs.readFileSync(
      path.join(__dirname, "..", "public/js/map.js"),
      "utf8",
    );
    assert(!mapJsSrc.includes(".setHTML("), "map.js must not use .setHTML()");
    assert(mapJsSrc.includes(".setDOMContent("), "map.js must use .setDOMContent()");

    const bookingForPdf = {
      _id: new mongoose.Types.ObjectId(),
      listing: {
        _id: new mongoose.Types.ObjectId(),
        title: "Privacy Villa",
        location: "Goa",
        country: "India",
        owner: new mongoose.Types.ObjectId(),
        price: 2000,
      },
      guest: {
        _id: new mongoose.Types.ObjectId(),
        username: "privguest",
        email: "secret.guest@example.com",
        privacySettings: { allowHostContact: false },
      },
      guestName: "Priv Guest",
      guestEmail: "secret.guest@example.com",
      guestPhone: "9876509999",
      status: "confirmed",
      paymentStatus: "paid",
      guests: 1,
      subtotal: 2000,
      gstAmount: 100,
      totalAmount: 2100,
      startAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      endAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      razorpayPaymentId: "pay_priv_1",
    };
    const creds = ensureBookingCheckInCredentials(bookingForPdf);
    bookingForPdf.checkInSecret = creds.checkInSecret;
    bookingForPdf.checkInPinHash = creds.checkInPinHash;

    let capturedPdfBytes = null;
    const origFindById = Booking.findById;
    try {
      Booking.findById = () => ({
        populate() {
          return this;
        },
        then(resolve, reject) {
          return Promise.resolve(bookingForPdf).then(resolve, reject);
        },
      });
      await bookingController.downloadBookingReceipt(
        {
          params: { id: String(bookingForPdf._id) },
          user: { _id: bookingForPdf.listing.owner },
          flash() {},
        },
        {
          setHeader() {},
          send(buf) {
            capturedPdfBytes = buf;
            return buf;
          },
          redirect() {},
        },
      );
      assert(Buffer.isBuffer(capturedPdfBytes));
      const uncompressedPdf = zlib
        .inflateSync(
          capturedPdfBytes.subarray(
            capturedPdfBytes.indexOf("stream\n") + 7,
            capturedPdfBytes.indexOf("\nendstream"),
          ),
        )
        .toString("latin1");
      assert(!uncompressedPdf.includes("secret.guest@example.com"));
      assert(!uncompressedPdf.includes("9876509999"));
      assert(!uncompressedPdf.includes("Check-in PIN:"));
    } finally {
      Booking.findById = origFindById;
    }

    // Host calendar JSON strips sensitive secrets & unshared contact
    const origListFindById = Listing.findById;
    const origCalBookingUpdateMany = Booking.updateMany;
    const origCalExtUpdateMany = BookingExtensionHold.updateMany;
    const origCalExtFind = BookingExtensionHold.find;
    const origCalBlockFind = HostBlock.find;
    const origCalBookingFind = Booking.find;
    try {
      Listing.findById = () => ({
        lean: async () => ({
          _id: bookingForPdf.listing._id,
          owner: bookingForPdf.listing.owner,
          totalRooms: 2,
          bookingLockToken: "secret_lock_token",
        }),
      });
      Booking.updateMany = async () => ({ acknowledged: true });
      BookingExtensionHold.updateMany = async () => ({ acknowledged: true });
      BookingExtensionHold.find = () => ({
        select() {
          return this;
        },
        lean: async () => [],
      });
      HostBlock.find = () => ({
        select() {
          return this;
        },
        sort() {
          return this;
        },
        lean: async () => [],
      });
      Booking.find = () => ({
        select() {
          return this;
        },
        populate() {
          return this;
        },
        sort() {
          return this;
        },
        lean: async () => [
          {
            _id: bookingForPdf._id,
            listing: bookingForPdf.listing._id,
            guest: bookingForPdf.guest,
            guestEmail: "secret.guest@example.com",
            guestPhone: "9876509999",
            status: "confirmed",
            checkInSecret: "TOP_SECRET_CHECKIN",
            checkInPinHash: "TOP_SECRET_HASH",
            razorpaySignature: "TOP_SECRET_SIG",
          },
        ],
      });
      let calJson = null;
      await bookingController.renderHostListingCalendar(
        {
          params: { id: String(bookingForPdf.listing._id) },
          query: { format: "json" },
          headers: { accept: "application/json" },
          user: { _id: bookingForPdf.listing.owner },
        },
        {
          status() {
            return this;
          },
          json(payload) {
            calJson = payload;
            return payload;
          },
        },
      );
      const serializedCal = JSON.stringify(calJson);
      assert(!serializedCal.includes("secret.guest@example.com"));
      assert(!serializedCal.includes("9876509999"));
      assert(!serializedCal.includes("TOP_SECRET_CHECKIN"));
      assert(!serializedCal.includes("TOP_SECRET_HASH"));
      assert(!serializedCal.includes("TOP_SECRET_SIG"));
      assert(!serializedCal.includes("secret_lock_token"));
    } finally {
      Listing.findById = origListFindById;
      Booking.updateMany = origCalBookingUpdateMany;
      BookingExtensionHold.updateMany = origCalExtUpdateMany;
      BookingExtensionHold.find = origCalExtFind;
      HostBlock.find = origCalBlockFind;
      Booking.find = origCalBookingFind;
    }

    // Unauthenticated quote request never exposes third-party-conflict oracle
    const origQuoteListFindById = Listing.findById;
    const origQuoteBookingUpdateMany = Booking.updateMany;
    const origQuoteExtUpdateMany = BookingExtensionHold.updateMany;
    const origQuoteBookingFind = Booking.find;
    const origQuoteExtFind = BookingExtensionHold.find;
    const origQuoteBlockFind = HostBlock.find;
    const origQuoteUserFind = User.find;
    let userFindCalledForAnonQuote = false;
    try {
      Listing.findById = () => ({
        lean: async () => ({
          _id: new mongoose.Types.ObjectId(),
          totalRooms: 2,
          maxGuestsPerRoom: 2,
          price: 2000,
        }),
      });
      Booking.updateMany = async () => ({ acknowledged: true });
      BookingExtensionHold.updateMany = async () => ({ acknowledged: true });
      Booking.find = () => ({
        select() {
          return this;
        },
        sort() {
          return this;
        },
        lean: async () => [],
      });
      BookingExtensionHold.find = () => ({
        select() {
          return this;
        },
        lean: async () => [],
      });
      HostBlock.find = () => ({
        select() {
          return this;
        },
        sort() {
          return this;
        },
        lean: async () => [],
      });
      User.find = () => {
        userFindCalledForAnonQuote = true;
        return { select: () => ({ lean: async () => [] }) };
      };
      let anonQuoteJson = null;
      await bookingController.getListingBookingQuote(
        {
          method: "POST",
          params: { id: String(new mongoose.Types.ObjectId()) },
          body: {
            checkIn: "2028-06-10",
            checkOut: "2028-06-12",
            bookingForSomeoneElse: "true",
            guestPhone: "9876543210",
            guestEmail: "target@example.com",
            guests: "1",
          },
          user: null,
        },
        {
          status() {
            return this;
          },
          json(payload) {
            anonQuoteJson = payload;
            return payload;
          },
        },
      );
      assert.strictEqual(anonQuoteJson?.available, true);
      assert.strictEqual(userFindCalledForAnonQuote, false);
    } finally {
      Listing.findById = origQuoteListFindById;
      Booking.updateMany = origQuoteBookingUpdateMany;
      BookingExtensionHold.updateMany = origQuoteExtUpdateMany;
      Booking.find = origQuoteBookingFind;
      BookingExtensionHold.find = origQuoteExtFind;
      HostBlock.find = origQuoteBlockFind;
      User.find = origQuoteUserFind;
    }

    // Check rate limiters on booking-quote and checkin PIN verification, and Multer fileSize/files limits
    const quoteRouteGet = listingRouter.stack.find(
      (layer) => layer.route?.path === "/:id/booking-quote" && layer.route.methods.get,
    );
    const quoteRoutePost = listingRouter.stack.find(
      (layer) => layer.route?.path === "/:id/booking-quote" && layer.route.methods.post,
    );
    const pinRoutePost = userRouter.stack.find(
      (layer) =>
        layer.route?.path === "/bookings/:id/checkin/verify-pin" && layer.route.methods.post,
    );
    assert(quoteRouteGet?.route.stack.length >= 2, "GET /:id/booking-quote must apply quoteLimiter");
    assert(quoteRoutePost?.route.stack.length >= 2, "POST /:id/booking-quote must apply quoteLimiter");
    assert(
      pinRoutePost?.route.stack.length >= 3,
      "POST /bookings/:id/checkin/verify-pin must apply pinVerifyLimiter + auth",
    );

    const listingCreateRoute = listingRouter.stack.find(
      (layer) => layer.route?.path === "/" && layer.route.methods.post,
    );
    const profileAvatarRoute = userRouter.stack.find(
      (layer) => layer.route?.path === "/profile/avatar" && layer.route.methods.post,
    );
    assert(
      listingCreateRoute?.route.stack.length >= 4,
      "POST /listings must apply auth, Multer upload limits, and Joi validation",
    );
    assert(
      profileAvatarRoute?.route.stack.length >= 3,
      "POST /profile/avatar must apply auth and Multer upload limits",
    );

    const listingRouteSrc = fs.readFileSync(
      path.join(__dirname, "..", "routes/listing.js"),
      "utf8",
    );
    const userRouteSrc = fs.readFileSync(
      path.join(__dirname, "..", "routes/user.js"),
      "utf8",
    );
    const appSrc = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
    assert(listingRouteSrc.includes("fileSize: 10 * 1024 * 1024"));
    assert(userRouteSrc.includes("fileSize: 5 * 1024 * 1024"));
    assert(appSrc.includes('err?.name === "MulterError"') && appSrc.includes("LIMIT_FILE_SIZE"));

    // Atomic check-in PIN wrong-attempt lockout on Mongoose model
    let storedAttempts = 0;
    let storedLockedUntil = null;
    const MockBookingModel = {
      async findOneAndUpdate(query, update) {
        if (storedLockedUntil && storedLockedUntil > new Date()) {
          if (query.$or) return null;
        }
        if (update.$inc?.checkInVerifyAttempts) {
          storedAttempts += update.$inc.checkInVerifyAttempts;
        }
        return { checkInVerifyAttempts: storedAttempts };
      },
      async findByIdAndUpdate(_id, update) {
        if (update.$set?.checkInVerifyLockedUntil) {
          storedLockedUntil = update.$set.checkInVerifyLockedUntil;
        }
        return {};
      },
    };
    const pinDoc = {
      ...bookingForPdf,
      checkInVerifyAttempts: 0,
      checkInVerifyLockedUntil: null,
      constructor: MockBookingModel,
    };
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const wrongPin = creds.pin === "0000" ? "9999" : "0000";
      const pinRes = await verifyBookingCheckInPinAttempt(pinDoc, wrongPin, {
        now: new Date(),
      });
      if (attempt < 5) {
        assert.strictEqual(pinRes.statusCode, 401);
        assert.strictEqual(pinRes.locked, false);
      } else {
        assert.strictEqual(pinRes.statusCode, 429);
        assert.strictEqual(pinRes.locked, true);
      }
    }

    // sanitizeBookingContactForViewer strips encryptedIdNumber & internal tokens & hidden leadGuestChange contact
    const sanitizedViewerBooking = sanitizeBookingContactForViewer(
      {
        _id: bookingForPdf._id,
        listing: bookingForPdf.listing,
        guest: bookingForPdf.guest,
        guestEmail: "secret.guest@example.com",
        guestPhone: "9876509999",
        status: "confirmed",
        checkInSecret: "HIDE_SECRET",
        checkInPinHash: "HIDE_HASH",
        razorpaySignature: "HIDE_SIG",
        razorpayOrderId: "HIDE_ORDER",
        checkInVerification: {
          status: "verified",
          guestDocs: [
            {
              guestName: "Priv Guest",
              idType: "aadhaar",
              encryptedIdNumber: "HIDE_ENCRYPTED_ID",
              maskedIdNumber: "XXXX-XXXX-9999",
            },
          ],
        },
        leadGuestChange: {
          status: "pending_approval",
          requestedName: "Next Guest",
          requestedEmail: "next@example.com",
          requestedPhone: "9111122222",
        },
      },
      bookingForPdf.listing.owner,
    );
    const sanitizedJson = JSON.stringify(sanitizedViewerBooking);
    assert(!sanitizedJson.includes("secret.guest@example.com"));
    assert(!sanitizedJson.includes("next@example.com"));
    assert(!sanitizedJson.includes("HIDE_SECRET"));
    assert(!sanitizedJson.includes("HIDE_HASH"));
    assert(!sanitizedJson.includes("HIDE_SIG"));
    assert(!sanitizedJson.includes("HIDE_ENCRYPTED_ID"));
    assert(sanitizedJson.includes("XXXX-XXXX-9999"));

    // index.ejs & wishlist.ejs escape single quotes inside data-gallery attributes
    const indexEjsSrc = fs.readFileSync(
      path.join(__dirname, "..", "views/listings/index.ejs"),
      "utf8",
    );
    const wishlistEjsSrc = fs.readFileSync(
      path.join(__dirname, "..", "views/listings/wishlist.ejs"),
      "utf8",
    );
    assert(indexEjsSrc.includes(`data-gallery='<%- JSON.stringify(galleryImages.map((img) => img.url)).replace(/'/g, "&#39;") %>'`));
    assert(wishlistEjsSrc.includes(`data-gallery='<%- JSON.stringify(galleryImages.map((img) => img.url)).replace(/'/g, "&#39;") %>'`));
  }

  // Batch 3: UI, Dark mode & Responsive Polish checks
  {
    const boilerplateHtml = await ejs.renderFile(
      path.join(__dirname, "..", "views/layouts/boilerplate.ejs"),
      {
        body: "<div>Listing Index Body</div>",
        currentPath: "/listings/",
        currUser: null,
        activeAccountMode: "guest",
        canHost: false,
        canHostAccount: false,
        success: [],
        error: [],
        mobileSuggestedDestinations: [],
      },
    );
    const headCloseIdx = boilerplateHtml.indexOf("</head>");
    const headHtml = boilerplateHtml.slice(0, headCloseIdx);
    assert(
      headHtml.includes('localStorage.getItem("staypoint-theme") === "dark"'),
      "Early dark-mode class initialization must live inside <head>",
    );
    assert(
      headHtml.indexOf("staypoint-theme") < headHtml.indexOf('rel="stylesheet"'),
      "Inline dark-mode initialization must execute before stylesheets",
    );
    assert(
      !boilerplateHtml.includes('class="m-global-top-wrap"') &&
        !boilerplateHtml.includes('id="mobileFullSearchModal"'),
      "/listings/ trailing-slash path must not render duplicate global mobile search header/modal",
    );

    const bdEjsSrc = fs.readFileSync(
      path.join(__dirname, "..", "views/users/booking-details.ejs"),
      "utf8",
    );
    const backdropMatches = bdEjsSrc.match(/id="spBdQuickBackdrop"/g) || [];
    assert.strictEqual(
      backdropMatches.length,
      1,
      "booking-details.ejs must render #spBdQuickBackdrop only once",
    );

    const bdCss = fs.readFileSync(
      path.join(__dirname, "..", "public/css/booking-details.css"),
      "utf8",
    );
    assert(
      bdCss.includes("html.dark-mode .sp-bd-btn-dark") &&
        bdCss.includes("color: #1c1819;"),
      "booking-details.css must fix .sp-bd-btn-dark text contrast in dark mode",
    );
    assert(bdCss.includes(".sp-bd-state-banner.is-info"));

    const bookingsCss = fs.readFileSync(
      path.join(__dirname, "..", "public/css/bookings.css"),
      "utf8",
    );
    assert(
      /html\.dark-mode \.booking-card-details-link\s*\{[^}]*background:\s*#241f20/s.test(
        bookingsCss.slice(bookingsCss.indexOf(".booking-history-card.is-cancelled")),
      ),
      "bookings.css must set dark background on desktop .booking-card-details-link",
    );

    const redesignCss = fs.readFileSync(
      path.join(__dirname, "..", "public/css/listing-redesign.css"),
      "utf8",
    );
    assert(
      redesignCss.includes("--sp-ink: #f5eff0;") &&
        redesignCss.includes("--sp-line-soft: #352d2f;"),
      "listing-redesign.css must override --sp-ink and --sp-line-soft in dark mode",
    );
    assert(redesignCss.includes(".sp-estimate-label-stack"));

    const styleCss = fs.readFileSync(
      path.join(__dirname, "..", "public/css/style.css"),
      "utf8",
    );
    assert(styleCss.includes(".hero-primary {"), "style.css must define .hero-primary");

    for (const cssFile of [
      "style.css",
      "navbar.css",
      "filter.css",
      "bookings.css",
      "wishlist.css",
      "auth.css",
      "legal.css",
      "profile.css",
    ]) {
      const cssSrc = fs.readFileSync(
        path.join(__dirname, "..", "public/css", cssFile),
        "utf8",
      );
      assert(
        !/max-width:\s*(768px|992px|576px|760px)/.test(cssSrc),
        `${cssFile} must use .98px upper bounds (no exact 768px/992px/576px/760px collisions)`,
      );
    }
  }

  // Batch 4: Unified Account Recovery flow & security tests
  {
    assert(userRoutes.includes("POST /forgot/reset-password"));
    assert(userRoutes.includes("POST /forgot/restart"));

    const originalEnvSecret = process.env.SECRET;
    process.env.SECRET = process.env.SECRET || "smoke-recovery-secret";
    const originalMethods = {
      findOne: User.findOne,
      findOneAndUpdate: User.findOneAndUpdate,
      sendRecoveryOtpEmail: mailerService.sendRecoveryOtpEmail,
    };

    try {
      let dbUser = null;
      let sentMailCount = 0;
      let lastSentCode = "";
      let lastPasswordSet = "";

      User.findOne = (query = {}) => {
        const matchEmail = (candidateEmail) => {
          if (!dbUser || dbUser.isDeleted) return false;
          if (query.email instanceof RegExp) {
            return query.email.test(dbUser.email);
          }
          if (typeof query.email === "string") {
            return dbUser.email === query.email;
          }
          if (query.resetPasswordTokenHash) {
            return (
              dbUser.resetPasswordTokenHash === query.resetPasswordTokenHash &&
              dbUser.resetPasswordExpiresAt &&
              dbUser.resetPasswordExpiresAt > new Date()
            );
          }
          return Boolean(candidateEmail);
        };
        const result = matchEmail(dbUser?.email) ? dbUser : null;
        return {
          select: async () => result,
          then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
        };
      };

      User.findOneAndUpdate = async (filter, update) => {
        if (!dbUser || dbUser.isDeleted) return null;
        if (filter._id && String(filter._id) !== String(dbUser._id)) return null;
        if (filter.recoveryOtpHash && filter.recoveryOtpHash !== dbUser.recoveryOtpHash) {
          return null;
        }
        if (filter.recoveryOtpExpiresAt?.$gt && !(dbUser.recoveryOtpExpiresAt > filter.recoveryOtpExpiresAt.$gt)) {
          return null;
        }
        if (filter.recoveryOtpAttempts?.$lt && !(dbUser.recoveryOtpAttempts < filter.recoveryOtpAttempts.$lt)) {
          return null;
        }
        if (filter.resetPasswordTokenHash && filter.resetPasswordTokenHash !== dbUser.resetPasswordTokenHash) {
          return null;
        }
        if (filter.resetPasswordExpiresAt?.$gt && !(dbUser.resetPasswordExpiresAt > filter.resetPasswordExpiresAt.$gt)) {
          return null;
        }
        if (update.$inc?.recoveryOtpAttempts) {
          dbUser.recoveryOtpAttempts += update.$inc.recoveryOtpAttempts;
        }
        if (update.$unset) {
          for (const key of Object.keys(update.$unset)) {
            dbUser[key] = undefined;
          }
        }
        if (update.$set) {
          Object.assign(dbUser, update.$set);
        }
        return dbUser;
      };

      mailerService.sendRecoveryOtpEmail = async ({ code }) => {
        sentMailCount += 1;
        lastSentCode = code;
        return { sent: true, messageId: "mock-id" };
      };

      const makeRes = () => ({
        redirectedTo: null,
        renderedView: null,
        renderedLocals: null,
        redirect(target) {
          this.redirectedTo = target;
          return this;
        },
        render(view, locals) {
          this.renderedView = view;
          this.renderedLocals = locals;
          return this;
        },
      });

      const runWithFlash = async (handler, req) => {
        const flashes = [];
        req.flash = (type, msg) => flashes.push({ type, msg });
        const res = makeRes();
        await handler(req, res);
        return { res, flashes };
      };

      // Non-enumeration: unregistered email returns identical neutral message and reveals no username
      const unregSession = {};
      const unregReqRes = await runWithFlash(userController.requestRecoveryOtp, {
        body: { email: "nobody@example.com" },
        session: unregSession,
      });
      assert.strictEqual(unregReqRes.res.redirectedTo, "/forgot");
      assert.strictEqual(
        unregReqRes.flashes[0].msg,
        "If an account exists for this email, we've sent a code.",
      );
      assert.strictEqual(sentMailCount, 0);

      // Cooldown enforced on server for unregistered session resend too
      const unregResendRes = await runWithFlash(userController.requestRecoveryOtp, {
        body: { action: "resend" },
        session: unregSession,
      });
      assert.strictEqual(unregResendRes.flashes[0].type, "error");
      assert(unregResendRes.flashes[0].msg.includes("Please wait"));

      // Registered user flow
      dbUser = {
        _id: new mongoose.Types.ObjectId(),
        username: "secret_traveler",
        email: "secret@example.com",
        isDeleted: false,
        recoveryOtpAttempts: 0,
        async save() {
          return this;
        },
        async setPassword(pw) {
          lastPasswordSet = pw;
        },
      };

      const regSession = {};
      const regReqRes = await runWithFlash(userController.requestRecoveryOtp, {
        body: { email: "secret@example.com" },
        session: regSession,
      });
      assert.strictEqual(
        regReqRes.flashes[0].msg,
        "If an account exists for this email, we've sent a code.",
      );
      assert.strictEqual(sentMailCount, 1);
      assert(/^\d{6}$/.test(lastSentCode));

      // Verify step must NOT expose username before OTP verification
      const verifyPageRes = await runWithFlash(userController.renderForgotForm, {
        session: regSession,
      });
      assert.strictEqual(verifyPageRes.res.renderedLocals.recoveryStep, "verify");
      assert.strictEqual(verifyPageRes.res.renderedLocals.verifiedAccount, null);
      assert(verifyPageRes.res.renderedLocals.resendCooldownSeconds > 0);

      // Wrong OTP decrements remaining attempts & denies verification
      const wrongCode = lastSentCode === "000000" ? "111111" : "000000";
      const wrongRes = await runWithFlash(userController.verifyRecoveryOtp, {
        body: { otp: wrongCode },
        session: regSession,
      });
      assert.strictEqual(dbUser.recoveryOtpAttempts, 1);
      assert(wrongRes.flashes[0].msg.includes("4 attempts remaining"));
      assert(!regSession.recoveryVerified);

      // Expired OTP rejected & invalidated
      dbUser.recoveryOtpExpiresAt = new Date(Date.now() - 1000);
      const expiredRes = await runWithFlash(userController.verifyRecoveryOtp, {
        body: { otp: lastSentCode },
        session: regSession,
      });
      assert(expiredRes.flashes[0].msg.includes("expired"));
      assert.strictEqual(dbUser.recoveryOtpHash, undefined);
      assert.strictEqual(regSession.recoveryFlow, undefined);

      // Request fresh code after cooldown expires & verify single-use
      dbUser.recoveryOtpSentAt = new Date(Date.now() - 65 * 1000);
      await runWithFlash(userController.requestRecoveryOtp, {
        body: { email: "secret@example.com" },
        session: regSession,
      });
      const validCode = lastSentCode;

      const verifyOk = await runWithFlash(userController.verifyRecoveryOtp, {
        body: { otp: validCode },
        session: regSession,
      });
      assert.strictEqual(verifyOk.res.redirectedTo, "/forgot");
      assert(regSession.recoveryVerified?.token);
      assert.strictEqual(dbUser.recoveryOtpHash, undefined);

      // Verified view exposes username with password form closed initially
      const verifiedView = await runWithFlash(userController.renderForgotForm, {
        session: regSession,
      });
      assert.strictEqual(verifiedView.res.renderedLocals.recoveryStep, "verified");
      assert.strictEqual(
        verifiedView.res.renderedLocals.verifiedAccount.username,
        "secret_traveler",
      );

      // Code works only once: re-verifying same OTP fails even with spoofed recoveryFlow
      const replaySession = {
        recoveryFlow: { email: "secret@example.com", cooldownUntil: Date.now() + 60000 },
      };
      const replayRes = await runWithFlash(userController.verifyRecoveryOtp, {
        body: { otp: validCode },
        session: replaySession,
      });
      assert(replayRes.flashes[0].msg.includes("invalid or expired"));

      // Reset password via unified route & verify single-use token
      const savedToken = regSession.recoveryVerified.token;
      const resetOk = await runWithFlash(userController.resetPasswordWithToken, {
        body: { password: "NewPassword@2027", confirmPassword: "NewPassword@2027" },
        params: {},
        session: regSession,
      });
      assert.strictEqual(lastPasswordSet, "NewPassword@2027");
      assert.strictEqual(resetOk.res.redirectedTo, "/forgot");
      assert.strictEqual(dbUser.resetPasswordTokenHash, undefined);
      assert.strictEqual(regSession.recoveryVerified, undefined);

      // Complete view renders success & login link
      const completeView = await runWithFlash(userController.renderForgotForm, {
        session: regSession,
      });
      assert.strictEqual(completeView.res.renderedLocals.recoveryStep, "complete");
      assert.strictEqual(
        completeView.res.renderedLocals.recoverySuccess.username,
        "secret_traveler",
      );

      // Reset token works only once
      const replayReset = await runWithFlash(userController.resetPasswordWithToken, {
        body: { password: "OtherPassword@2027", confirmPassword: "OtherPassword@2027" },
        params: { token: savedToken },
        session: {},
      });
      assert.strictEqual(replayReset.flashes[0].type, "error");
    } finally {
      User.findOne = originalMethods.findOne;
      User.findOneAndUpdate = originalMethods.findOneAndUpdate;
      mailerService.sendRecoveryOtpEmail = originalMethods.sendRecoveryOtpEmail;
      if (originalEnvSecret === undefined) delete process.env.SECRET;
      else process.env.SECRET = originalEnvSecret;
    }
  }

  console.log("ALL SMOKE TESTS PASSED");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
