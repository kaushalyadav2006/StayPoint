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
const User = require("../models/user.js");
const { bookingSchema } = require("../schema.js");
const { priceQuote } = require("../utils/bookingPricing.js");
const {
  decryptSensitiveId,
  maskIdNumber,
} = require("../utils/guestManagement.js");
const mailerService = require("../utils/mailer.js");

if (!process.env.MAP_TOKEN) {
  process.env.MAP_TOKEN = "pk.eyJ1Ijoic21va2UiLCJhIjoic21va2UifQ.c21va2U";
}

const bookingController = require("../controllers/bookings.js");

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

function createMockReq({
  user,
  params = {},
  body = {},
  query = {},
  headers = { accept: "application/json" },
  xhr = true,
} = {}) {
  return {
    user,
    params,
    body,
    query,
    headers,
    xhr,
    flash() {},
    get() {
      return "";
    },
  };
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

function futureUtcDate(daysFromToday, hour = 14) {
  const now = new Date();
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + daysFromToday,
      hour,
      0,
      0,
      0,
    ),
  );
}

async function run() {
  const { testMongoUrl, dbName } = validateTestMongoUrl(process.env.TEST_MONGO_URL);
  console.log(`Starting Smart Guest Management test suite on db="${dbName}"`);

  mailerService.sendBookingConfirmationEmail = async () => ({ sent: false });
  mailerService.sendHostNewBookingEmail = async () => ({ sent: false });
  mailerService.sendBookingStatusUpdateEmail = async () => ({ sent: false });

  await mongoose.connect(testMongoUrl, { serverSelectionTimeoutMS: 5000 });

  const suffix = String(Date.now());
  const createdListingIds = [];
  const createdUserIds = [];

  try {
    const [hostUser, primaryGuest, otherUser] = await User.create([
      {
        username: `gm_host_${suffix}`,
        email: `gm_host_${suffix}@example.com`,
        role: "host",
      },
      {
        username: `gm_guest_${suffix}`,
        email: `gm_guest_${suffix}@example.com`,
        phone: "9876501234",
        role: "guest",
      },
      {
        username: `gm_other_${suffix}`,
        email: `gm_other_${suffix}@example.com`,
        phone: "9876505678",
        role: "guest",
      },
    ]);
    createdUserIds.push(hostUser._id, primaryGuest._id, otherUser._id);

    const listingWithChildFee = await Listing.create({
      title: `Family Villa ${suffix}`,
      description: "Listing with child/infant pricing",
      location: "Udaipur",
      country: "India",
      price: 3000,
      totalRooms: 2,
      maxGuestsPerRoom: 4,
      maxGuests: 8,
      guestPricing: {
        extraChildChargePerNight: 500,
        extraInfantChargePerNight: 0,
        idRequiredForCheckIn: true,
      },
      owner: hostUser._id,
      geometry: { type: "Point", coordinates: [73.7125, 24.5854] },
      category: "Amazing Pools",
    });
    createdListingIds.push(listingWithChildFee._id);

    // 1. Minimal booking schema accepts primary-only payload (no mandatory age/gender)
    const minimalCheck = bookingSchema.validate({
      booking: {
        guestName: "Kaushal Yadav",
        guestEmail: primaryGuest.email,
        guestPhone: "9876501234",
        checkIn: futureUtcDate(10).toISOString().slice(0, 10),
        checkOut: futureUtcDate(12).toISOString().slice(0, 10),
        adults: 2,
        children: 1,
        infants: 1,
        guests: 4,
      },
    });
    assert.strictEqual(minimalCheck.error, undefined);

    // 2. Smart Guest Counter + child fee + maxGuests cap enforcement
    const checkInDt = futureUtcDate(10);
    const checkOutDt = futureUtcDate(12);
    const overMaxResult = await bookingController.acquireRoomHold({
      listingId: String(listingWithChildFee._id),
      userId: primaryGuest._id,
      bookingPayload: {
        guestName: "Kaushal Yadav",
        guestEmail: primaryGuest.email,
        guestPhone: "9876501234",
        checkIn: checkInDt.toISOString().slice(0, 10),
        checkOut: checkOutDt.toISOString().slice(0, 10),
        adults: 3,
        children: 2, // 5 > maxGuests(4)
        infants: 0,
        guests: 5,
      },
    });
    assert.strictEqual(overMaxResult.ok, false);
    assert.strictEqual(overMaxResult.statusCode, 400);

    // Valid minimal booking with 2 Adults + 1 Child + 1 Infant (total=4 <= maxGuests=4)
    // Extra child/infant fees removed -> 2 nights * 3000 = 6000 subtotal + 5% GST (300) = 6300
    const holdRes = await bookingController.acquireRoomHold({
      listingId: String(listingWithChildFee._id),
      userId: primaryGuest._id,
      bookingPayload: {
        guestName: "Kaushal Yadav",
        guestEmail: primaryGuest.email,
        guestPhone: "9876501234",
        checkIn: checkInDt.toISOString().slice(0, 10),
        checkOut: checkOutDt.toISOString().slice(0, 10),
        adults: 2,
        children: 1,
        infants: 1,
        guests: 4,
      },
    });
    assert.strictEqual(holdRes.ok, true);
    assert.strictEqual(holdRes.booking.guests, 4);
    assert.strictEqual(holdRes.booking.guestCounts.adults, 2);
    assert.strictEqual(holdRes.booking.guestCounts.children, 1);
    assert.strictEqual(holdRes.booking.guestCounts.infants, 1);
    assert.strictEqual(holdRes.booking.childChargeAmount, 0);
    assert.strictEqual(holdRes.booking.infantChargeAmount, 0);
    assert.strictEqual(holdRes.booking.subtotal, 6000);
    assert.strictEqual(holdRes.booking.totalAmount, 6300);
    assert.strictEqual(
      priceQuote(holdRes.booking).totalAmount,
      6300,
    );

    // Confirm booking via finalizePaidBooking
    const paidHold = await Booking.findByIdAndUpdate(
      holdRes.booking._id,
      {
        $set: {
          paymentStatus: "paid",
          razorpayOrderId: `order_gm_${suffix}`,
          razorpayPaymentId: `pay_gm_${suffix}`,
          paidAt: new Date(),
        },
      },
      { returnDocument: "after" },
    );
    const fin = await bookingController.finalizePaidBooking(paidHold);
    assert.strictEqual(fin.confirmed, true);

    // 3. Additional Guest Management (Add, Edit, Remove, Max limit, Completion status, Auth guard)
    const intruderAddRes = createMockRes();
    await bookingController.upsertBookingGuest(
      createMockReq({
        user: otherUser,
        params: { id: String(paidHold._id) },
        body: { name: "Intruder Guest", category: "adult" },
      }),
      intruderAddRes,
    );
    assert.strictEqual(intruderAddRes.statusCode, 403);

    const addG2Res = createMockRes();
    await bookingController.upsertBookingGuest(
      createMockReq({
        user: primaryGuest,
        params: { id: String(paidHold._id) },
        body: { name: "Priya Yadav", category: "adult" }, // optional age & gender omitted
      }),
      addG2Res,
    );
    assert.strictEqual(addG2Res.statusCode, 200);
    assert.strictEqual(addG2Res.body.guestCompletion.namedCount, 2);
    assert.strictEqual(addG2Res.body.guestCompletion.missingCount, 2);

    const addG3Res = createMockRes();
    await bookingController.upsertBookingGuest(
      createMockReq({
        user: primaryGuest,
        params: { id: String(paidHold._id) },
        body: { name: "Aarav Yadav", category: "child", age: "7" },
      }),
      addG3Res,
    );
    assert.strictEqual(addG3Res.statusCode, 200);

    const addG4Res = createMockRes();
    await bookingController.upsertBookingGuest(
      createMockReq({
        user: primaryGuest,
        params: { id: String(paidHold._id) },
        body: { name: "Baby Diya", category: "infant", age: "1" },
      }),
      addG4Res,
    );
    assert.strictEqual(addG4Res.statusCode, 200);
    assert.strictEqual(addG4Res.body.guestCompletion.isRosterComplete, true);

    // Exceeding reserved 4 slots must fail
    const addG5Res = createMockRes();
    await bookingController.upsertBookingGuest(
      createMockReq({
        user: primaryGuest,
        params: { id: String(paidHold._id) },
        body: { name: "Extra Person", category: "adult" },
      }),
      addG5Res,
    );
    assert.strictEqual(addG5Res.statusCode, 400);

    // Edit slot 1 & remove slot 3
    const editG2Res = createMockRes();
    await bookingController.upsertBookingGuest(
      createMockReq({
        user: primaryGuest,
        params: { id: String(paidHold._id) },
        body: { guestIndex: "1", name: "Priya S Yadav", category: "adult" },
      }),
      editG2Res,
    );
    assert.strictEqual(editG2Res.statusCode, 200);
    assert.strictEqual(editG2Res.body.guestDetails[1].name, "Priya S Yadav");

    const delG4Res = createMockRes();
    await bookingController.removeBookingGuest(
      createMockReq({
        user: primaryGuest,
        params: { id: String(paidHold._id), guestIndex: "3" },
      }),
      delG4Res,
    );
    assert.strictEqual(delG4Res.statusCode, 200);
    assert.strictEqual(delG4Res.body.guestDetails.length, 3);

    // 4. Secure Check-in Identity Verification (Encrypted storage, masked output, Host review, Intruder blocked)
    const rawAadhaar = "456789012345";
    const idSubmitRes = createMockRes();
    await bookingController.submitBookingCheckInIdentity(
      createMockReq({
        user: primaryGuest,
        params: { id: String(paidHold._id) },
        body: {
          guestName: "Kaushal Yadav",
          idType: "aadhaar",
          idNumber: rawAadhaar,
          nationality: "Indian",
          city: "Lucknow",
        },
      }),
      idSubmitRes,
    );
    assert.strictEqual(idSubmitRes.statusCode, 200);
    assert.strictEqual(idSubmitRes.body.verification.status, "pending_review");
    assert.strictEqual(
      idSubmitRes.body.verification.guestDocs[0].maskedIdNumber,
      maskIdNumber("aadhaar", rawAadhaar),
    );
    assert(
      !JSON.stringify(idSubmitRes.body).includes(rawAadhaar),
      "Raw Aadhaar must NEVER be exposed in JSON response",
    );

    const dbAfterId = await Booking.findById(paidHold._id).lean();
    assert.notStrictEqual(
      dbAfterId.checkInVerification.guestDocs[0].encryptedIdNumber,
      rawAadhaar,
      "Raw Aadhaar must NEVER be stored in plaintext",
    );
    assert.strictEqual(
      decryptSensitiveId(dbAfterId.checkInVerification.guestDocs[0].encryptedIdNumber),
      rawAadhaar,
    );

    // Non-host cannot review ID
    const intruderVerifyRes = createMockRes();
    await bookingController.reviewBookingCheckInIdentity(
      createMockReq({
        user: otherUser,
        params: { id: String(paidHold._id) },
        body: { decision: "verified" },
      }),
      intruderVerifyRes,
    );
    assert.strictEqual(intruderVerifyRes.statusCode, 403);

    // Host verifies ID
    const hostVerifyRes = createMockRes();
    await bookingController.reviewBookingCheckInIdentity(
      createMockReq({
        user: hostUser,
        params: { id: String(paidHold._id) },
        body: { decision: "verified" },
      }),
      hostVerifyRes,
    );
    assert.strictEqual(hostVerifyRes.statusCode, 200);
    assert.strictEqual(hostVerifyRes.body.verification.status, "verified");

    // 5. Lead Guest Change Request + Host Approval + Audit Trail
    const reqLeadRes = createMockRes();
    await bookingController.requestLeadGuestChange(
      createMockReq({
        user: primaryGuest,
        params: { id: String(paidHold._id) },
        body: {
          requestedName: "Priya S Yadav",
          requestedEmail: "priya.lead@example.com",
          requestedPhone: "9123456789",
          reason: "Arriving 3 hours earlier than main group",
          confirmTransfer: "true",
        },
      }),
      reqLeadRes,
    );
    assert.strictEqual(reqLeadRes.statusCode, 200);
    assert.strictEqual(reqLeadRes.body.leadGuestChange.status, "pending_approval");

    // Non-host cannot approve lead guest transfer
    const unauthApproveRes = createMockRes();
    await bookingController.decideLeadGuestChange(
      createMockReq({
        user: otherUser,
        params: { id: String(paidHold._id) },
        body: { decision: "approved" },
      }),
      unauthApproveRes,
    );
    assert.strictEqual(unauthApproveRes.statusCode, 403);

    // Authorized host approves transfer; booking primary info updates & dates/amount stay safe
    const approveRes = createMockRes();
    await bookingController.decideLeadGuestChange(
      createMockReq({
        user: hostUser,
        params: { id: String(paidHold._id) },
        body: { decision: "approved", reviewNotes: "Verified request" },
      }),
      approveRes,
    );
    assert.strictEqual(approveRes.statusCode, 200);
    assert.strictEqual(approveRes.body.leadGuestChange.status, "approved");

    const finalBooking = await Booking.findById(paidHold._id).lean();
    assert.strictEqual(finalBooking.guestName, "Priya S Yadav");
    assert.strictEqual(finalBooking.guestEmail, "priya.lead@example.com");
    assert.strictEqual(finalBooking.guestPhone, "9123456789");
    assert.strictEqual(finalBooking.totalAmount, 6300, "Lead transfer must not alter booking total");
    assert(
      finalBooking.guestAuditLog.some((e) => e.action === "guest_added") &&
        finalBooking.guestAuditLog.some((e) => e.action === "id_verified") &&
        finalBooking.guestAuditLog.some((e) => e.action === "lead_guest_approved"),
      "Audit trail must capture all guest, ID, and lead transfer events",
    );

    // 6. Host Dashboard never exposes encrypted raw ID strings
    const hostDashReq = createMockReq({ user: hostUser, headers: {} });
    const hostDashRes = createMockRes();
    await bookingController.renderHostBookings(hostDashReq, hostDashRes);
    assert.strictEqual(hostDashRes.rendered.view, "users/host-bookings.ejs");
    const serializedBookings = JSON.stringify(hostDashRes.rendered.data.bookings);
    assert(!serializedBookings.includes(rawAadhaar));
    assert(!serializedBookings.includes("encryptedIdNumber"));

    console.log("ALL SMART GUEST MANAGEMENT TESTS PASSED!");
  } finally {
    await Booking.deleteMany({ listing: { $in: createdListingIds } });
    await Listing.deleteMany({ _id: { $in: createdListingIds } });
    await User.deleteMany({ _id: { $in: createdUserIds } });
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error("Smart Guest Management tests failed:", err);
  process.exitCode = 1;
});
