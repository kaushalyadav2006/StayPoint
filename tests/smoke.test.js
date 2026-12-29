const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const ejs = require("ejs");
const mongoose = require("mongoose");
const { bookingSchema, listingSchema } = require("../schema.js");

if (!process.env.MAP_TOKEN) {
  process.env.MAP_TOKEN = "pk.eyJ1Ijoic21va2UiLCJhIjoic21va2UifQ.c21va2U";
}

const Booking = require("../models/booking.js");
const Listing = require("../models/listing.js");
const User = require("../models/user.js");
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
  const otpRecoveryHtml = forgotTemplate({
    layout: () => "",
    mode: "password",
    recoveredAccount: null,
    recoveryFlow: { mode: "password", email: "traveler@example.com" },
    maskedRecoveryEmail: "t*******@example.com",
  });
  assert(otpRecoveryHtml.includes("/forgot/verify-otp"));
  assert(otpRecoveryHtml.includes("t*******@example.com"));
  assert(otpRecoveryHtml.includes("Verify &amp; reset password"));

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

  console.log("ALL SMOKE TESTS PASSED");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
