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
const path = require("path");
const ejs = require("ejs");
const mongoose = require("mongoose");
const Listing = require("../models/listing.js");
const Booking = require("../models/booking.js");
const User = require("../models/user.js");
const mailerService = require("../utils/mailer.js");
const { priceQuote, computeGuestCancellationDetails } = require("../utils/bookingPricing.js");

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
    throw new Error(`Refusing to run: DB name "${dbName}" must contain "test".`);
  }
  return { testMongoUrl, dbName };
}

function futureIstDateIso(daysFromToday) {
  const IST_OFFSET_MS = 330 * 60 * 1000;
  const target = new Date(
    Date.now() + IST_OFFSET_MS + daysFromToday * 24 * 60 * 60 * 1000,
  );
  return target.toISOString().slice(0, 10);
}

function createMockReq({
  user,
  params = {},
  body = {},
  query = {},
  headers = { accept: "application/json" },
  path: reqPath = "",
  originalUrl = "",
} = {}) {
  return {
    user,
    params,
    body,
    query,
    headers,
    path: reqPath,
    originalUrl,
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

async function run() {
  const { testMongoUrl, dbName } = validateTestMongoUrl(process.env.TEST_MONGO_URL);
  console.log(`Starting Case 1/2 & Lock test suite on db="${dbName}"`);

  const deliveredMails = [];
  const origDeliverMail = mailerService.deliverMail;
  mailerService.deliverMail = async (mail) => {
    deliveredMails.push(mail);
    return { sent: true, messageId: `stub_${deliveredMails.length}` };
  };

  await mongoose.connect(testMongoUrl, { serverSelectionTimeoutMS: 5000 });

  const suffix = String(Date.now());
  const createdListingIds = [];
  const createdUserIds = [];

  try {
    const [hostUser, bookerUser, otherUser] = await User.create([
      {
        username: `c12_host_${suffix}`,
        email: `c12_host_${suffix}@example.com`,
        phone: "9900112201",
        role: "host",
      },
      {
        username: `c12_booker_${suffix}`,
        email: `c12_booker_${suffix}@example.com`,
        phone: "9900112202",
        role: "guest",
      },
      {
        username: `c12_other_${suffix}`,
        email: `c12_other_${suffix}@example.com`,
        phone: "9900112203",
        role: "guest",
      },
    ]);
    createdUserIds.push(hostUser._id, bookerUser._id, otherUser._id);

    const [multiRoomListing, singleRoomListing, extraListing1, extraListing2] =
      await Listing.create([
        {
          title: `Case Test Multi ${suffix}`,
          description: "Test property for Case 1 and Case 2",
          location: "Meerut",
          country: "India",
          price: 2000,
          totalRooms: 4,
          maxGuestsPerRoom: 2,
          geometry: { type: "Point", coordinates: [77.7064, 28.9845] },
          owner: hostUser._id,
        },
        {
          title: `Case Test Single ${suffix}`,
          description: "Single room concurrency property",
          location: "Jaipur",
          country: "India",
          price: 1800,
          totalRooms: 1,
          maxGuestsPerRoom: 2,
          geometry: { type: "Point", coordinates: [75.7873, 26.9124] },
          owner: hostUser._id,
        },
        {
          title: `Case Test Extra 1 ${suffix}`,
          description: "Extra stay 1",
          location: "Goa",
          country: "India",
          price: 2200,
          totalRooms: 3,
          maxGuestsPerRoom: 2,
          geometry: { type: "Point", coordinates: [73.8567, 15.2993] },
          owner: hostUser._id,
        },
        {
          title: `Case Test Extra 2 ${suffix}`,
          description: "Extra stay 2",
          location: "Manali",
          country: "India",
          price: 2500,
          totalRooms: 3,
          maxGuestsPerRoom: 2,
          geometry: { type: "Point", coordinates: [77.1892, 32.2432] },
          owner: hostUser._id,
        },
      ]);
    createdListingIds.push(
      multiRoomListing._id,
      singleRoomListing._id,
      extraListing1._id,
      extraListing2._id,
    );

    // =========================================================================
    // CASE 2: Existing booking reminder banner + non-overlapping stay allowed
    // =========================================================================
    const d10 = futureIstDateIso(10);
    const d12 = futureIstDateIso(12);
    const d20 = futureIstDateIso(20);
    const d22 = futureIstDateIso(22);
    const d30 = futureIstDateIso(30);
    const d32 = futureIstDateIso(32);
    const d40 = futureIstDateIso(40);
    const d42 = futureIstDateIso(42);
    const pastIn = futureIstDateIso(-5);
    const pastOut = futureIstDateIso(-3);

    // Create out-of-order + inactive stays on multiRoomListing
    await Booking.create([
      {
        listing: multiRoomListing._id,
        guest: bookerUser._id,
        guestName: "Booker Stay Late",
        guestEmail: bookerUser.email,
        guestPhone: bookerUser.phone,
        checkIn: d40,
        checkOut: d42,
        guests: 1,
        totalAmount: 4200,
        status: "confirmed",
        paymentStatus: "paid",
      },
      {
        listing: multiRoomListing._id,
        guest: bookerUser._id,
        guestName: "Booker Stay Early",
        guestEmail: bookerUser.email,
        guestPhone: bookerUser.phone,
        checkIn: d20,
        checkOut: d22,
        guests: 1,
        totalAmount: 4200,
        status: "confirmed",
        paymentStatus: "paid",
      },
      {
        listing: multiRoomListing._id,
        guest: bookerUser._id,
        guestName: "Booker Stay Mid",
        guestEmail: bookerUser.email,
        guestPhone: bookerUser.phone,
        checkIn: d30,
        checkOut: d32,
        guests: 1,
        totalAmount: 4200,
        status: "pending",
        paymentStatus: "paid",
      },
      {
        listing: multiRoomListing._id,
        guest: bookerUser._id,
        guestName: "Cancelled Stay",
        guestEmail: bookerUser.email,
        guestPhone: bookerUser.phone,
        checkIn: d30,
        checkOut: d32,
        guests: 1,
        totalAmount: 4200,
        status: "cancelled",
        paymentStatus: "refunded",
      },
      {
        listing: multiRoomListing._id,
        guest: bookerUser._id,
        guestName: "Past Stay",
        guestEmail: bookerUser.email,
        guestPhone: bookerUser.phone,
        checkIn: pastIn,
        checkOut: pastOut,
        guests: 1,
        totalAmount: 4200,
        status: "confirmed",
        paymentStatus: "paid",
      },
    ]);

    const sortedUpcoming = await bookingController.getUserActiveBookingsForListing(
      multiRoomListing._id,
      bookerUser._id,
    );
    assert.strictEqual(sortedUpcoming.length, 3, "Only 3 active upcoming stays should be returned");
    assert(
      new Date(sortedUpcoming[0].startAt) < new Date(sortedUpcoming[1].startAt) &&
        new Date(sortedUpcoming[1].startAt) < new Date(sortedUpcoming[2].startAt),
      "Upcoming stays must be sorted chronologically ascending",
    );

    // Non-overlapping quote (10 days out vs existing 20 days out) must be allowed
    const nonOverlapQuoteRes = createMockRes();
    await bookingController.getListingBookingQuote(
      createMockReq({
        user: bookerUser,
        params: { id: String(multiRoomListing._id) },
        query: { checkIn: d10, checkOut: d12, adults: "1" },
      }),
      nonOverlapQuoteRes,
    );
    assert.strictEqual(nonOverlapQuoteRes.statusCode, 200);
    assert.strictEqual(nonOverlapQuoteRes.body.available, true, "Non-overlapping earlier stay at same hotel must be allowed");

    // Verify listingsController.showListing passes sorted userListingBookings & show.ejs renders banner + hint + View all
    const showCtrlRes = createMockRes();
    await listingsController.showListing(
      createMockReq({
        user: bookerUser,
        params: { id: multiRoomListing.slug },
        headers: {},
      }),
      showCtrlRes,
    );
    assert.strictEqual(showCtrlRes.rendered?.view, "listings/show.ejs");
    assert.strictEqual(showCtrlRes.rendered.data.userListingBookings.length, 3);

    const showHtml = await ejs.renderFile(
      path.join(__dirname, "../views/listings/show.ejs"),
      {
        ...showCtrlRes.rendered.data,
        currUser: bookerUser,
        layout: () => "",
        priceQuote,
        computeGuestCancellationDetails,
        mapToken: "",
      },
    );
    assert(showHtml.includes("Your upcoming stays here (3)"));
    assert(showHtml.includes("View all"));
    assert(
      showHtml.includes(
        "Dates badalni hain? Cancel karne se pehle nayi dates ki availability aur refund policy check karein.",
      ),
    );

    // =========================================================================
    // CASE 1: Booking for someone else
    // =========================================================================
    // 1. Overlapping dates WITHOUT bookingForSomeoneElse must still block
    const overlapQuoteRes = createMockRes();
    await bookingController.getListingBookingQuote(
      createMockReq({
        user: bookerUser,
        params: { id: String(multiRoomListing._id) },
        query: { checkIn: d20, checkOut: d22, adults: "1" },
      }),
      overlapQuoteRes,
    );
    assert.strictEqual(overlapQuoteRes.body.available, false);
    assert.strictEqual(overlapQuoteRes.body.reason, "guest-overlap");

    // 2. Same overlapping dates WITH bookingForSomeoneElse & optional email blank & +91 phone must succeed
    const thirdPartyHoldRes = await bookingController.acquireRoomHold({
      listingId: multiRoomListing._id,
      userId: bookerUser._id,
      bookingPayload: {
        bookingForSomeoneElse: true,
        guestName: "Rohan Sharma",
        guestPhone: "+91 91234 56789",
        guestEmail: "",
        checkIn: d20,
        checkOut: d22,
        adults: "1",
        guests: "1",
      },
    });
    assert.strictEqual(thirdPartyHoldRes.ok, true, thirdPartyHoldRes.message);
    assert.strictEqual(thirdPartyHoldRes.booking.bookingForSomeoneElse, true);
    assert.strictEqual(thirdPartyHoldRes.booking.guestPhone, "9123456789");
    assert.strictEqual(thirdPartyHoldRes.booking.guestEmail, "");

    // Confirm third-party booking via finalizePaidBooking -> must NOT fail own guest-overlap!
    thirdPartyHoldRes.booking.paymentStatus = "paid";
    await thirdPartyHoldRes.booking.save();
    const finalizeThirdParty = await bookingController.finalizePaidBooking(thirdPartyHoldRes.booking);
    assert.strictEqual(finalizeThirdParty.confirmed, true, "Finalizing third-party booking must confirm cleanly");

    // Email content check for bookingForSomeoneElse (blank guestEmail stays valid + includes Booked for)
    const populatedThirdParty = await Booking.findById(thirdPartyHoldRes.booking._id)
      .populate("listing")
      .populate("guest", "username email phone")
      .lean();
    const guestMailContent = mailerService.buildBookingConfirmationEmailContent(
      populatedThirdParty,
    );
    assert(guestMailContent.text.includes("Booked for (Staying guest): Rohan Sharma"));
    assert(guestMailContent.html.includes("Rohan Sharma"));
    const hostMailContent = mailerService.buildHostNewBookingEmailContent(
      populatedThirdParty,
    );
    assert(hostMailContent.text.includes("Staying Guest: Rohan Sharma"));

    // 3. CRITICAL BUG CHECK: User who booked ONLY for a friend on d10-d12 must NOT be blocked when booking for themselves on d10-d12!
    const friendOnlyHold = await bookingController.acquireRoomHold({
      listingId: multiRoomListing._id,
      userId: otherUser._id,
      bookingPayload: {
        bookingForSomeoneElse: true,
        guestName: "Friend Guest",
        guestPhone: "9811122233",
        guestEmail: "friend.only@example.com",
        checkIn: d10,
        checkOut: d12,
        adults: "1",
        guests: "1",
      },
    });
    assert.strictEqual(friendOnlyHold.ok, true, friendOnlyHold.message);
    friendOnlyHold.booking.status = "confirmed";
    friendOnlyHold.booking.paymentStatus = "paid";
    await friendOnlyHold.booking.save();

    const rangesForOther = await bookingController.getUserUpcomingBookedRanges(otherUser._id);
    assert.strictEqual(
      rangesForOther.length,
      0,
      "Third-party bookings must be excluded from getUserUpcomingBookedRanges",
    );

    const otherSelfQuote = createMockRes();
    await bookingController.getListingBookingQuote(
      createMockReq({
        user: otherUser,
        params: { id: String(multiRoomListing._id) },
        query: { checkIn: d10, checkOut: d12, adults: "1" },
      }),
      otherSelfQuote,
    );
    assert.strictEqual(
      otherSelfQuote.body.available,
      true,
      "User with only a third-party booking on d10-d12 must still be allowed to book for themselves on d10-d12",
    );

    // 4. Phone/Email normalization & generic privacy error checks
    // 4a. Using booker's OWN phone (with +91 and spaces) as "someone else" -> rejected with generic message
    const selfPhoneBypass = await bookingController.acquireRoomHold({
      listingId: extraListing1._id,
      userId: bookerUser._id,
      bookingPayload: {
        bookingForSomeoneElse: true,
        guestName: "Fake Friend",
        guestPhone: "+91 99001-12202",
        guestEmail: "fresh.unique@example.com",
        checkIn: d20,
        checkOut: d22,
        adults: "1",
        guests: "1",
      },
    });
    assert.strictEqual(selfPhoneBypass.ok, false);
    assert.strictEqual(selfPhoneBypass.statusCode, 409);

    // 4b. Using booker's OWN email (uppercase) with different phone -> rejected with same generic message
    const selfEmailBypass = await bookingController.acquireRoomHold({
      listingId: extraListing1._id,
      userId: bookerUser._id,
      bookingPayload: {
        bookingForSomeoneElse: true,
        guestName: "Fake Friend Email",
        guestPhone: "9888877777",
        guestEmail: bookerUser.email.toUpperCase(),
        checkIn: d20,
        checkOut: d22,
        adults: "1",
        guests: "1",
      },
    });
    assert.strictEqual(selfEmailBypass.ok, false);
    assert.strictEqual(selfEmailBypass.statusCode, 409);
    assert.strictEqual(
      selfPhoneBypass.message,
      selfEmailBypass.message,
      "Booker-match phone and email errors must return the same generic message",
    );

    // 4c. Entering Rohan Sharma's already-booked normalized phone on same dates -> exact SAME generic message (no enumeration!)
    const duplicateThirdParty = await bookingController.acquireRoomHold({
      listingId: extraListing1._id,
      userId: bookerUser._id,
      bookingPayload: {
        bookingForSomeoneElse: true,
        guestName: "Rohan Probe",
        guestPhone: "09123456789",
        guestEmail: "",
        checkIn: d20,
        checkOut: d22,
        adults: "1",
        guests: "1",
      },
    });
    assert.strictEqual(duplicateThirdParty.ok, false);
    assert.strictEqual(duplicateThirdParty.statusCode, 409);
    assert.strictEqual(
      duplicateThirdParty.message,
      selfPhoneBypass.message,
      "Existing guest contact conflict must return the identical generic message (no phone enumeration)",
    );

    // 5. Abuse limit: cap at 3 overlapping active bookings per account
    // bookerUser currently has 2 active bookings overlapping d20-d22: own stay + Rohan Sharma.
    // Booking #3 on extraListing1 for another friend must succeed; Booking #4 on extraListing2 must hit limit!
    const thirdOverlapBooking = await bookingController.acquireRoomHold({
      listingId: extraListing1._id,
      userId: bookerUser._id,
      bookingPayload: {
        bookingForSomeoneElse: true,
        guestName: "Karan Verma",
        guestPhone: "9777766666",
        guestEmail: "karan@example.com",
        checkIn: d20,
        checkOut: d22,
        adults: "1",
        guests: "1",
      },
    });
    assert.strictEqual(thirdOverlapBooking.ok, true, thirdOverlapBooking.message);

    const fourthOverlapBooking = await bookingController.acquireRoomHold({
      listingId: extraListing2._id,
      userId: bookerUser._id,
      bookingPayload: {
        bookingForSomeoneElse: true,
        guestName: "Fourth Guest Over Cap",
        guestPhone: "9666655555",
        guestEmail: "",
        checkIn: d20,
        checkOut: d22,
        adults: "1",
        guests: "1",
      },
    });
    assert.strictEqual(fourthOverlapBooking.ok, false, "4th overlapping booking must hit account cap");
    assert.strictEqual(fourthOverlapBooking.statusCode, 409);
    assert(fourthOverlapBooking.message.toLowerCase().includes("maximum"));

    // 6. Simultaneous last-room race with third-party + normal guest on singleRoomListing
    const [race1, race2] = await Promise.all([
      bookingController.acquireRoomHold({
        listingId: singleRoomListing._id,
        userId: bookerUser._id,
        bookingPayload: {
          bookingForSomeoneElse: true,
          guestName: "Race Guest One",
          guestPhone: "9555544441",
          guestEmail: "",
          checkIn: d10,
          checkOut: d12,
          adults: "1",
          guests: "1",
        },
      }),
      bookingController.acquireRoomHold({
        listingId: singleRoomListing._id,
        userId: otherUser._id,
        bookingPayload: {
          bookingForSomeoneElse: false,
          guestName: "Race Guest Two",
          guestPhone: "9555544442",
          guestEmail: otherUser.email,
          checkIn: d10,
          checkOut: d12,
          adults: "1",
          guests: "1",
        },
      }),
    ]);
    const wins = [race1, race2].filter((r) => r.ok);
    const losses = [race1, race2].filter((r) => !r.ok);
    assert.strictEqual(wins.length, 1, "Exactly 1 concurrent booking for the last room may win");
    assert.strictEqual(losses.length, 1);
    assert.strictEqual(losses[0].statusCode, 409);

    // 7. Manual host confirm in updateBookingStatus must also enforce lock + roomsBooked capacity
    const d15 = futureIstDateIso(15);
    const d17 = futureIstDateIso(17);
    const [pendingConfirmA, pendingConfirmB] = await Booking.create([
      {
        listing: singleRoomListing._id,
        guest: bookerUser._id,
        guestName: "Confirm Lock A",
        guestEmail: bookerUser.email,
        guestPhone: bookerUser.phone,
        checkIn: d15,
        checkOut: d17,
        guests: 1,
        roomsBooked: 1,
        totalAmount: 3780,
        status: "pending",
        paymentStatus: "unpaid",
      },
      {
        listing: singleRoomListing._id,
        guest: otherUser._id,
        guestName: "Confirm Lock B",
        guestEmail: otherUser.email,
        guestPhone: otherUser.phone,
        checkIn: d15,
        checkOut: d17,
        guests: 1,
        roomsBooked: 1,
        totalAmount: 3780,
        status: "pending",
        paymentStatus: "unpaid",
      },
    ]);
    await Promise.all([
      bookingController.updateBookingStatus(
        createMockReq({
          user: hostUser,
          params: { id: String(pendingConfirmA._id) },
          path: `/bookings/${pendingConfirmA._id}/confirm`,
        }),
        createMockRes(),
      ),
      bookingController.updateBookingStatus(
        createMockReq({
          user: hostUser,
          params: { id: String(pendingConfirmB._id) },
          path: `/bookings/${pendingConfirmB._id}/confirm`,
        }),
        createMockRes(),
      ),
    ]);
    const confirmedDocs = await Booking.find({
      _id: { $in: [pendingConfirmA._id, pendingConfirmB._id] },
      status: "confirmed",
    }).lean();
    assert.strictEqual(
      confirmedDocs.length,
      1,
      "Concurrent manual confirm on the last room must confirm at most 1",
    );

    // 8. Verify modified EJS views render cleanly without syntax/runtime errors
    const bookingsHtml = await ejs.renderFile(
      path.join(__dirname, "../views/users/bookings.ejs"),
      {
        bookings: [
          {
            ...populatedThirdParty,
            listing: multiRoomListing.toObject(),
          },
        ],
        canGuestCancelBooking: bookingController.canGuestCancelBooking,
        priceQuote,
        computeGuestCancellationDetails,
        layout: () => "",
      },
    );
    assert(bookingsHtml.includes("Booked for Rohan Sharma"));

    const hostBookingsRes = createMockRes();
    await bookingController.renderHostBookings(
      createMockReq({ user: hostUser, headers: {} }),
      hostBookingsRes,
    );
    assert.strictEqual(hostBookingsRes.rendered?.view, "users/host-bookings.ejs");

    console.log("ALL CASE 1, CASE 2 & CONCURRENCY TESTS PASSED!");
  } finally {
    mailerService.deliverMail = origDeliverMail;
    await Booking.deleteMany({ listing: { $in: createdListingIds } });
    await Listing.deleteMany({ _id: { $in: createdListingIds } });
    await User.deleteMany({ _id: { $in: createdUserIds } });
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error("Case 1/2 tests failed:", err);
  process.exitCode = 1;
});
