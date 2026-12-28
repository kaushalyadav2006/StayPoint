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
  console.log(`Starting simplified booking card & flow test suite on db="${dbName}"`);

  await mongoose.connect(testMongoUrl, { serverSelectionTimeoutMS: 5000 });

  const suffix = String(Date.now());
  const createdListingIds = [];
  const createdUserIds = [];

  try {
    const [hostUser, bookerUser, otherUser] = await User.create([
      {
        username: `sc_host_${suffix}`,
        email: `sc_host_${suffix}@example.com`,
        phone: "9900113301",
        role: "host",
      },
      {
        username: `sc_booker_${suffix}`,
        email: `sc_booker_${suffix}@example.com`,
        phone: "9900113302",
        role: "guest",
      },
      {
        username: `sc_other_${suffix}`,
        email: `sc_other_${suffix}@example.com`,
        phone: "9900113303",
        role: "guest",
      },
    ]);
    createdUserIds.push(hostUser._id, bookerUser._id, otherUser._id);

    const [multiRoomListing, singleRoomListing, extraListing1, extraListing2] =
      await Listing.create([
        {
          title: `Card Multi ${suffix}`,
          description: "Test property for simplified booking card",
          location: "Meerut",
          country: "India",
          price: 2000,
          totalRooms: 4,
          maxGuestsPerRoom: 2,
          discounts: { longStay3Percent: 10, weeklyPercent: 15 },
          geometry: { type: "Point", coordinates: [77.7064, 28.9845] },
          owner: hostUser._id,
        },
        {
          title: `Card Single ${suffix}`,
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
          title: `Card Extra 1 ${suffix}`,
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
          title: `Card Extra 2 ${suffix}`,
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

    const d10 = futureIstDateIso(10);
    const d12 = futureIstDateIso(12);
    const d20 = futureIstDateIso(20);
    const d22 = futureIstDateIso(22);
    const d30 = futureIstDateIso(30);
    const d32 = futureIstDateIso(32);
    const d40 = futureIstDateIso(40);
    const d42 = futureIstDateIso(42);

    // 1. New user (not logged in) card render check
    const anonShowRes = createMockRes();
    await listingsController.showListing(
      createMockReq({ params: { id: multiRoomListing.slug }, headers: {} }),
      anonShowRes,
    );
    const anonHtml = await ejs.renderFile(
      path.join(__dirname, "../views/listings/show.ejs"),
      {
        ...anonShowRes.rendered.data,
        currUser: null,
        layout: () => "",
        priceQuote,
        computeGuestCancellationDetails,
        mapToken: "",
      },
    );
    assert(anonHtml.includes("incl. GST"), "Card header must show incl. GST");
    assert(anonHtml.includes("Check-in 2 PM &middot; Check-out 11 AM"));
    assert(anonHtml.includes("Sign in to reserve"));
    assert(anonHtml.includes("Discounts and Cancellation policy"));
    assert(!anonHtml.includes("Nightly rate &amp; GST"));
    assert(!anonHtml.includes("Discounts and booking info"));
    assert(!anonHtml.includes("Your existing booking"));
    assert(!anonHtml.includes("Cancel booking"));

    // 2. User with multiple upcoming bookings -> single line + "+2 more" + View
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
    ]);

    const showCtrlRes = createMockRes();
    await listingsController.showListing(
      createMockReq({
        user: bookerUser,
        params: { id: multiRoomListing.slug },
        headers: {},
      }),
      showCtrlRes,
    );
    assert.strictEqual(showCtrlRes.rendered.data.userListingBookings.length, 3);
    const loggedInHtml = await ejs.renderFile(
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
    assert(loggedInHtml.includes("You&rsquo;re staying"), "Single-line upcoming notice expected");
    assert(loggedInHtml.includes("+2 more"), "+N more link expected when multiple stays");
    assert(loggedInHtml.includes('id="cancellationChargesBox"'), "Cancellation charges box must exist");
    assert(loggedInHtml.includes("No-show: no refund. GST is refunded on cancellation."));
    assert(loggedInHtml.includes('id="viewFullPolicyBtn"'));
    assert(loggedInHtml.includes('id="holdNoteLine"'));
    assert(loggedInHtml.includes("We hold your room for 15 minutes while you pay."));
    assert(!loggedInHtml.includes("Your existing booking"), "Accordion must not contain Your existing booking");
    assert(!loggedInHtml.includes("Cancel booking"), "Accordion must not contain Cancel booking");
    assert(!loggedInHtml.includes("Dates badalni hain?"), "No Hinglish hint on listing card");
    assert(!loggedInHtml.includes("View availability"), "View availability link should be removed from outside card");

    // 2b. Cancellation charges parity & slab hiding checks (Today, 3 days away, 10 days away + discounted long stay)
    const todayIso = futureIstDateIso(0);
    const todayOutIso = futureIstDateIso(1);
    const d3Iso = futureIstDateIso(3);
    const d5Iso = futureIstDateIso(5);
    const d18Iso = futureIstDateIso(18);

    const quoteTodayRes = createMockRes();
    await bookingController.getListingBookingQuote(
      createMockReq({
        user: otherUser,
        params: { id: String(multiRoomListing._id) },
        query: {
          checkIn: todayIso,
          checkOut: todayOutIso,
          startTime: "23:55",
          endTime: "11:00",
          adults: "1",
        },
      }),
      quoteTodayRes,
    );
    assert.strictEqual(quoteTodayRes.body.available, true);
    const cancelTodayServer = computeGuestCancellationDetails({
      ...quoteTodayRes.body.quote,
      checkIn: todayIso,
      checkOut: todayOutIso,
    });
    assert.strictEqual(cancelTodayServer.daysUntilCheckIn, 0);
    assert.strictEqual(cancelTodayServer.cancellationFee, Math.round(quoteTodayRes.body.quote.subtotal * 0.5));

    // 2c. Short stays & custom same-day validation rules on server
    // - 3 hrs same day (11:00 - 14:00) on future day
    const short3hRes = createMockRes();
    await bookingController.getListingBookingQuote(
      createMockReq({
        user: otherUser,
        params: { id: String(multiRoomListing._id) },
        query: { checkIn: d3Iso, checkOut: d3Iso, startTime: "11:00", endTime: "14:00", adults: "1" },
      }),
      short3hRes,
    );
    assert.strictEqual(short3hRes.statusCode, 200);
    assert.strictEqual(short3hRes.body.available, true);
    assert(short3hRes.body.quote.totalAmount > 0, "3h same-day stay must never be ₹0");

    // - 6 hrs from 10 PM (ends next day 04:00)
    const d4Iso = futureIstDateIso(4);
    const overnight6hRes = createMockRes();
    await bookingController.getListingBookingQuote(
      createMockReq({
        user: otherUser,
        params: { id: String(multiRoomListing._id) },
        query: { checkIn: d3Iso, checkOut: d4Iso, startTime: "22:00", endTime: "04:00", adults: "1" },
      }),
      overnight6hRes,
    );
    assert.strictEqual(overnight6hRes.statusCode, 200);
    assert.strictEqual(overnight6hRes.body.available, true);
    assert(overnight6hRes.body.quote.totalAmount > 0, "6h past-midnight stay must never be ₹0");

    // - Custom 5-11 PM same day
    const customSameDayRes = createMockRes();
    await bookingController.getListingBookingQuote(
      createMockReq({
        user: otherUser,
        params: { id: String(multiRoomListing._id) },
        query: { checkIn: d3Iso, checkOut: d3Iso, startTime: "17:00", endTime: "23:00", adults: "1" },
      }),
      customSameDayRes,
    );
    assert.strictEqual(customSameDayRes.statusCode, 200);
    assert.strictEqual(customSameDayRes.body.available, true);
    assert(customSameDayRes.body.quote.totalAmount > 0, "Custom 5-11 PM same-day must never be ₹0");

    // - Check-out before check-in on same day -> 400 error
    const endBeforeStartRes = createMockRes();
    await bookingController.getListingBookingQuote(
      createMockReq({
        user: otherUser,
        params: { id: String(multiRoomListing._id) },
        query: { checkIn: d3Iso, checkOut: d3Iso, startTime: "17:00", endTime: "11:00", adults: "1" },
      }),
      endBeforeStartRes,
    );
    assert.strictEqual(endBeforeStartRes.statusCode, 400);

    // - Past time today -> 400 error
    const pastTimeRes = createMockRes();
    await bookingController.getListingBookingQuote(
      createMockReq({
        user: otherUser,
        params: { id: String(multiRoomListing._id) },
        query: { checkIn: todayIso, checkOut: todayIso, startTime: "00:01", endTime: "03:01", adults: "1" },
      }),
      pastTimeRes,
    );
    assert.strictEqual(pastTimeRes.statusCode, 400);
    assert.strictEqual(pastTimeRes.body.reason, "past-checkin-time");

    const quote3Res = createMockRes();
    await bookingController.getListingBookingQuote(
      createMockReq({
        user: otherUser,
        params: { id: String(multiRoomListing._id) },
        query: { checkIn: d3Iso, checkOut: d5Iso, adults: "1" },
      }),
      quote3Res,
    );
    assert.strictEqual(quote3Res.body.available, true);
    const cancel3Server = computeGuestCancellationDetails({
      ...quote3Res.body.quote,
      checkIn: d3Iso,
      checkOut: d5Iso,
    });
    assert.strictEqual(cancel3Server.daysUntilCheckIn, 3);
    assert.strictEqual(
      cancel3Server.cancellationFee,
      Math.min(500, Math.round(quote3Res.body.quote.subtotal * 0.1)),
    );

    // Long stay with weekly discount (8 nights on d10..d18 -> 2000 * 8 = 16000 base, 15% discount = 2400 -> 13600 subtotal)
    const quoteLongRes = createMockRes();
    await bookingController.getListingBookingQuote(
      createMockReq({
        user: otherUser,
        params: { id: String(multiRoomListing._id) },
        query: { checkIn: d10, checkOut: d18Iso, adults: "1" },
      }),
      quoteLongRes,
    );
    assert.strictEqual(quoteLongRes.body.available, true);
    assert.strictEqual(quoteLongRes.body.quote.baseSubtotal, 16000);
    assert.strictEqual(quoteLongRes.body.quote.discountPercent, 15);
    assert.strictEqual(quoteLongRes.body.quote.discountAmount, 2400);
    assert.strictEqual(quoteLongRes.body.quote.subtotal, 13600);
    const cancelLong10Pct = computeGuestCancellationDetails(
      { ...quoteLongRes.body.quote, checkIn: d10, checkOut: d18Iso },
      new Date(Date.parse(`${futureIstDateIso(7)}T12:00:00+05:30`)),
    );
    assert.strictEqual(cancelLong10Pct.cancellationFee, 500, "10% of 13600 (1360) caps at 500");

    // 3. Few rooms left check (multiRoomListing has 4 rooms, 1 booked by bookerUser on d20-d22 -> 3 left for otherUser)
    const fewRoomsRes = createMockRes();
    await bookingController.getListingBookingQuote(
      createMockReq({
        user: otherUser,
        params: { id: String(multiRoomListing._id) },
        query: { checkIn: d20, checkOut: d22, adults: "1" },
      }),
      fewRoomsRes,
    );
    assert.strictEqual(fewRoomsRes.statusCode, 200);
    assert.strictEqual(fewRoomsRes.body.available, true);
    assert.strictEqual(fewRoomsRes.body.remainingRooms, 3, "Should expose remainingRooms=3 for <= 3 notice");

    // 4. Overlapping dates -> returns continue link copy; bookingForSomeoneElse unlocks it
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
    assert.strictEqual(
      overlapQuoteRes.body.message,
      "You already have a booking on these dates. Book for someone else →",
    );

    // 5. Booking for someone else with blank optional email & +91 mobile works cleanly
    const thirdPartyHold = await bookingController.acquireRoomHold({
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
    assert.strictEqual(thirdPartyHold.ok, true, thirdPartyHold.message);
    thirdPartyHold.booking.paymentStatus = "paid";
    await thirdPartyHold.booking.save();
    const fin = await bookingController.finalizePaidBooking(thirdPartyHold.booking);
    assert.strictEqual(fin.confirmed, true);

    // 6. Reverse overlap check: booking for friend must NOT block user's own dates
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
    assert.strictEqual(friendOnlyHold.ok, true);
    friendOnlyHold.booking.status = "confirmed";
    friendOnlyHold.booking.paymentStatus = "paid";
    await friendOnlyHold.booking.save();
    assert.strictEqual(
      (await bookingController.getUserUpcomingBookedRanges(otherUser._id)).length,
      0,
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
    assert.strictEqual(otherSelfQuote.body.available, true);

    // 7. Generic error & normalization + 3-booking overlap cap
    const selfPhoneBypass = await bookingController.acquireRoomHold({
      listingId: extraListing1._id,
      userId: bookerUser._id,
      bookingPayload: {
        bookingForSomeoneElse: true,
        guestName: "Self Bypass",
        guestPhone: "+91 99001-13302",
        guestEmail: "",
        checkIn: d20,
        checkOut: d22,
        adults: "1",
        guests: "1",
      },
    });
    assert.strictEqual(selfPhoneBypass.ok, false);
    assert.strictEqual(selfPhoneBypass.statusCode, 409);

    const thirdPartyProbe = await bookingController.acquireRoomHold({
      listingId: extraListing1._id,
      userId: bookerUser._id,
      bookingPayload: {
        bookingForSomeoneElse: true,
        guestName: "Probe Guest",
        guestPhone: "09123456789",
        guestEmail: "",
        checkIn: d20,
        checkOut: d22,
        adults: "1",
        guests: "1",
      },
    });
    assert.strictEqual(thirdPartyProbe.ok, false);
    assert.strictEqual(thirdPartyProbe.message, selfPhoneBypass.message);

    // 8. Booking details page includes English Change dates hint next to Cancel
    const detailsRes = createMockRes();
    await bookingController.renderBookingDetails(
      createMockReq({
        user: bookerUser,
        params: { id: String(thirdPartyHold.booking._id) },
        headers: {},
      }),
      detailsRes,
    );
    assert.strictEqual(detailsRes.rendered?.view, "users/booking-details.ejs");
    const detailsHtml = await ejs.renderFile(
      path.join(__dirname, "../views/users/booking-details.ejs"),
      {
        ...detailsRes.rendered.data,
        currUser: bookerUser,
        layout: () => "",
        priceQuote,
        computeGuestCancellationDetails,
      },
    );
    assert(
      detailsHtml.includes("Changing dates? Check new availability and the refund policy first."),
      "booking-details.ejs must show English change-dates hint next to Cancel",
    );
    assert(detailsHtml.includes("Booked for Rohan Sharma"));

    // 9. Concurrent last-room confirmation check
    const d15 = futureIstDateIso(15);
    const d17 = futureIstDateIso(17);
    const [pendingA, pendingB] = await Booking.create([
      {
        listing: singleRoomListing._id,
        guest: bookerUser._id,
        guestName: "Lock A",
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
        guestName: "Lock B",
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
        createMockReq({ user: hostUser, params: { id: String(pendingA._id) }, path: `/bookings/${pendingA._id}/confirm` }),
        createMockRes(),
      ),
      bookingController.updateBookingStatus(
        createMockReq({ user: hostUser, params: { id: String(pendingB._id) }, path: `/bookings/${pendingB._id}/confirm` }),
        createMockRes(),
      ),
    ]);
    const confirmedCount = await Booking.countDocuments({
      _id: { $in: [pendingA._id, pendingB._id] },
      status: "confirmed",
    });
    assert.strictEqual(confirmedCount, 1);

    // 10. Two overlapping same-day bookings on singleRoomListing (10:00-13:00 wins, 12:00-15:00 rejected, 14:00-17:00 allowed)
    const d6Iso = futureIstDateIso(6);
    const sameDaySlot1 = await bookingController.acquireRoomHold({
      listingId: singleRoomListing._id,
      userId: bookerUser._id,
      bookingPayload: {
        guestName: "Same Day First",
        guestEmail: bookerUser.email,
        guestPhone: bookerUser.phone,
        checkIn: d6Iso,
        checkOut: d6Iso,
        startTime: "10:00",
        endTime: "13:00",
        adults: "1",
        guests: "1",
      },
    });
    assert.strictEqual(sameDaySlot1.ok, true, sameDaySlot1.message);
    sameDaySlot1.booking.status = "confirmed";
    sameDaySlot1.booking.paymentStatus = "paid";
    await sameDaySlot1.booking.save();

    const sameDayOverlap = await bookingController.acquireRoomHold({
      listingId: singleRoomListing._id,
      userId: otherUser._id,
      bookingPayload: {
        guestName: "Same Day Overlap",
        guestEmail: otherUser.email,
        guestPhone: otherUser.phone,
        checkIn: d6Iso,
        checkOut: d6Iso,
        startTime: "12:00",
        endTime: "15:00",
        adults: "1",
        guests: "1",
      },
    });
    assert.strictEqual(sameDayOverlap.ok, false);
    assert.strictEqual(sameDayOverlap.statusCode, 409);

    const sameDayAfternoon = await bookingController.acquireRoomHold({
      listingId: singleRoomListing._id,
      userId: otherUser._id,
      bookingPayload: {
        guestName: "Same Day Afternoon",
        guestEmail: otherUser.email,
        guestPhone: otherUser.phone,
        checkIn: d6Iso,
        checkOut: d6Iso,
        startTime: "14:00",
        endTime: "17:00",
        adults: "1",
        guests: "1",
      },
    });
    assert.strictEqual(sameDayAfternoon.ok, true, sameDayAfternoon.message);

    console.log("ALL SIMPLIFIED CARD, CASE 1/2 & CONCURRENCY TESTS PASSED!");
  } finally {
    await Booking.deleteMany({ listing: { $in: createdListingIds } });
    await Listing.deleteMany({ _id: { $in: createdListingIds } });
    await User.deleteMany({ _id: { $in: createdUserIds } });
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error("Simplified booking card tests failed:", err);
  process.exitCode = 1;
});

