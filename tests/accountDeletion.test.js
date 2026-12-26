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
const User = require("../models/user.js");
const Listing = require("../models/listing.js");
const Booking = require("../models/booking.js");
const Review = require("../models/review.js");
const HostBlock = require("../models/hostBlock.js");
const BookingExtensionHold = require("../models/bookingExtensionHold.js");
const {
  getAccountDeletionEligibility,
  pauseHostListings,
  deleteAccountWithCleanup,
} = require("../utils/accountDeletion.js");
const mailerService = require("../utils/mailer.js");

if (!process.env.MAP_TOKEN) {
  process.env.MAP_TOKEN = "pk.eyJ1Ijoic21va2UiLCJhIjoic21va2UifQ.c21va2U";
}

function extractDatabaseName(mongoUri) {
  const withoutQuery = String(mongoUri || "").split("?")[0].trim();
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^/]+)$/i.exec(withoutQuery);
  return match ? decodeURIComponent(match[1]).trim() : "";
}

function validateTestMongoUrl(rawUrl) {
  const testMongoUrl = String(rawUrl || "").trim();
  if (!testMongoUrl) {
    throw new Error("Refusing to run: TEST_MONGO_URL is missing in .env");
  }
  const dbName = extractDatabaseName(testMongoUrl);
  if (!dbName || !dbName.toLowerCase().includes("test")) {
    throw new Error(`Refusing to run: DB name "${dbName}" must contain "test".`);
  }
  return { testMongoUrl, dbName };
}

async function run() {
  const { testMongoUrl } = validateTestMongoUrl(process.env.TEST_MONGO_URL);
  await mongoose.connect(testMongoUrl);

  const createdUsers = [];
  const createdListings = [];
  const createdBookings = [];
  const createdReviews = [];
  const createdBlocks = [];
  const createdExtHolds = [];

  try {
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const now = new Date();
    const pastStart = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
    const pastEnd = new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000);
    const futureStart = new Date(now.getTime() + 10 * 24 * 60 * 60 * 1000);
    const futureEnd = new Date(now.getTime() + 12 * 24 * 60 * 60 * 1000);

    // 1. Setup users: guest, host, third-party host, third-party guest
    const guest = new User({
      username: `delguest_${suffix}`,
      email: `delguest_${suffix}@example.com`,
      phone: `91${String(Math.floor(10000000 + Math.random() * 89999999))}`,
      role: "guest",
    });
    await User.register(guest, "Pass@1234");
    createdUsers.push(guest._id);

    const host = new User({
      username: `delhost_${suffix}`,
      email: `delhost_${suffix}@example.com`,
      phone: `92${String(Math.floor(10000000 + Math.random() * 89999999))}`,
      role: "host",
    });
    await User.register(host, "Pass@1234");
    createdUsers.push(host._id);

    const otherHost = new User({
      username: `otherhost_${suffix}`,
      email: `otherhost_${suffix}@example.com`,
      role: "host",
    });
    await User.register(otherHost, "Pass@1234");
    createdUsers.push(otherHost._id);

    const otherGuest = new User({
      username: `otherguest_${suffix}`,
      email: `otherguest_${suffix}@example.com`,
      role: "guest",
    });
    await User.register(otherGuest, "Pass@1234");
    createdUsers.push(otherGuest._id);

    // Listings
    const thirdPartyListing = await Listing.create({
      title: `Third Party Stay ${suffix}`,
      description: "Stay reviewed by guest and host",
      price: 2000,
      location: "Jaipur",
      country: "India",
      owner: otherHost._id,
      geometry: { type: "Point", coordinates: [75.7873, 26.9124] },
    });
    createdListings.push(thirdPartyListing._id);

    const hostUnusedListing = await Listing.create({
      title: `Host Unused Listing ${suffix}`,
      description: "Unused host stay",
      price: 2500,
      location: "Goa",
      country: "India",
      owner: host._id,
      geometry: { type: "Point", coordinates: [73.8567, 15.2993] },
    });
    createdListings.push(hostUnusedListing._id);

    const hostHistoryListing = await Listing.create({
      title: `Host Historical Listing ${suffix}`,
      description: "Host listing with past completed stay",
      price: 3000,
      location: "Manali",
      country: "India",
      hostEmail: host.email,
      hostPhone: "9876543210",
      checkInGuide: {
        arrivalInstructions: "Call on arrival",
        wifiName: "HostNet",
        wifiPassword: "SecretWifiPassword",
        gateCode: "9988",
        doorCode: "1122",
      },
      owner: host._id,
      geometry: { type: "Point", coordinates: [77.1892, 32.2432] },
    });
    createdListings.push(hostHistoryListing._id);

    const block = await HostBlock.create({
      listingId: hostUnusedListing._id,
      hostId: host._id,
      startAt: futureStart,
      endAt: futureEnd,
      reason: "Maintenance",
      status: "ACTIVE",
    });
    createdBlocks.push(block._id);

    // Past completed guest booking + verified review by guest
    const guestPastBooking = await Booking.create({
      listing: thirdPartyListing._id,
      guest: guest._id,
      guestName: guest.username,
      guestEmail: guest.email,
      guestPhone: "9876543210",
      checkIn: pastStart,
      checkOut: pastEnd,
      startAt: pastStart,
      endAt: pastEnd,
      guests: 1,
      status: "confirmed",
      paymentStatus: "paid",
      totalAmount: 4200,
      subtotal: 4000,
      gstAmount: 200,
      gstRate: 0.05,
    });
    createdBookings.push(guestPastBooking._id);

    const guestReview = await Review.create({
      name: guest.username,
      comment: "Great stay from guest!",
      rating: 5,
      author: guest._id,
      listing: thirdPartyListing._id,
      booking: guestPastBooking._id,
      verifiedStay: true,
    });
    createdReviews.push(guestReview._id);
    await Booking.findByIdAndUpdate(guestPastBooking._id, {
      $set: { reviewId: guestReview._id },
    });
    await Listing.findByIdAndUpdate(thirdPartyListing._id, {
      $addToSet: { reviews: guestReview._id },
    });

    // Upcoming confirmed booking blocks guest deletion
    const guestUpcomingBooking = await Booking.create({
      listing: thirdPartyListing._id,
      guest: guest._id,
      guestName: guest.username,
      guestEmail: guest.email,
      guestPhone: "9876543210",
      checkIn: futureStart,
      checkOut: futureEnd,
      startAt: futureStart,
      endAt: futureEnd,
      guests: 1,
      status: "confirmed",
      paymentStatus: "paid",
      totalAmount: 4200,
    });
    createdBookings.push(guestUpcomingBooking._id);

    const blockedGuestEligibility = await getAccountDeletionEligibility(guest._id);
    assert.strictEqual(blockedGuestEligibility.eligible, false);
    assert.strictEqual(blockedGuestEligibility.counts.guestUpcomingBookings, 1);
    const blockedGuestAttempt = await deleteAccountWithCleanup({ userId: guest._id });
    assert.strictEqual(blockedGuestAttempt.ok, false);
    assert.strictEqual(blockedGuestAttempt.statusCode, 409);

    // Cancel upcoming booking, but add an active extension hold on past/future -> still blocked
    await Booking.findByIdAndUpdate(guestUpcomingBooking._id, {
      $set: { status: "cancelled" },
    });
    const activeExtHold = await BookingExtensionHold.create({
      bookingId: guestPastBooking._id,
      listingId: thirdPartyListing._id,
      guestId: guest._id,
      oldEndAt: futureStart,
      newEndAt: futureEnd,
      oldCheckOut: futureStart,
      newCheckOut: futureEnd,
      subtotal: 1143,
      gstRate: 0.05,
      gstAmount: 57,
      amount: 1200,
      status: "PENDING",
      expiresAt: new Date(now.getTime() + 15 * 60 * 1000),
    });
    createdExtHolds.push(activeExtHold._id);
    const holdBlockedGuest = await deleteAccountWithCleanup({ userId: guest._id });
    assert.strictEqual(holdBlockedGuest.ok, false);
    assert.strictEqual(holdBlockedGuest.statusCode, 409);

    // Expire hold -> guest becomes eligible and deletion deletes guest review + anonymizes user
    await BookingExtensionHold.findByIdAndUpdate(activeExtHold._id, {
      $set: { status: "EXPIRED" },
    });
    const originalGuestEmail = guest.email;
    const guestDeletionRes = await deleteAccountWithCleanup({ userId: guest._id });
    assert.strictEqual(guestDeletionRes.ok, true);
    assert.strictEqual(guestDeletionRes.deletedReviewsCount, 1);
    assert.strictEqual(guestDeletionRes.originalEmail, originalGuestEmail);

    // Review authored by guest must be deleted and removed from listing + booking
    const reviewAfterGuestDel = await Review.findById(guestReview._id);
    assert.strictEqual(reviewAfterGuestDel, null);
    const listingAfterGuestDel = await Listing.findById(thirdPartyListing._id).lean();
    assert(!listingAfterGuestDel.reviews.some((id) => String(id) === String(guestReview._id)));
    const pastBookingAfterGuestDel = await Booking.findById(guestPastBooking._id).lean();
    assert.strictEqual(pastBookingAfterGuestDel.reviewId, undefined);
    assert.strictEqual(pastBookingAfterGuestDel.totalAmount, 4200);

    // Anonymized user cannot authenticate and frees original email/phone
    const updatedGuest = await User.findById(guest._id).lean();
    assert.strictEqual(updatedGuest.isDeleted, true);
    assert.notStrictEqual(updatedGuest.email, originalGuestEmail);
    assert.strictEqual(updatedGuest.phone, undefined);
    const authResult = await User.authenticate()(originalGuestEmail, "Pass@1234");
    assert(!authResult.user);

    // Email confirmation builder works
    const deletedMail = mailerService.buildAccountDeletedEmailContent({
      username: guestDeletionRes.originalUsername,
      deletedReviewsCount: guestDeletionRes.deletedReviewsCount,
    });
    assert(deletedMail.text.includes("permanently deleted"));
    assert(deletedMail.text.includes("Authored reviews permanently deleted: 1"));

    // 2. Host tests: past booking + review authored by host + active guest booking blocks deletion/pause
    const hostAuthoredBooking = await Booking.create({
      listing: thirdPartyListing._id,
      guest: host._id,
      guestName: host.username,
      guestEmail: host.email,
      guestPhone: "9876543210",
      checkIn: pastStart,
      checkOut: pastEnd,
      startAt: pastStart,
      endAt: pastEnd,
      guests: 1,
      status: "confirmed",
      paymentStatus: "paid",
      totalAmount: 2100,
    });
    createdBookings.push(hostAuthoredBooking._id);

    const hostAuthoredReview = await Review.create({
      name: host.username,
      comment: "Great place from host traveler!",
      rating: 4,
      author: host._id,
      listing: thirdPartyListing._id,
      booking: hostAuthoredBooking._id,
      verifiedStay: true,
    });
    createdReviews.push(hostAuthoredReview._id);
    await Listing.findByIdAndUpdate(thirdPartyListing._id, {
      $addToSet: { reviews: hostAuthoredReview._id },
    });

    const hostHistoryCompletedBooking = await Booking.create({
      listing: hostHistoryListing._id,
      guest: otherGuest._id,
      guestName: otherGuest.username,
      guestEmail: otherGuest.email,
      guestPhone: "9876543211",
      checkIn: pastStart,
      checkOut: pastEnd,
      startAt: pastStart,
      endAt: pastEnd,
      guests: 2,
      status: "confirmed",
      paymentStatus: "paid",
      totalAmount: 6300,
    });
    createdBookings.push(hostHistoryCompletedBooking._id);

    const hostFutureBooking = await Booking.create({
      listing: hostHistoryListing._id,
      guest: otherGuest._id,
      guestName: otherGuest.username,
      guestEmail: otherGuest.email,
      guestPhone: "9876543211",
      checkIn: futureStart,
      checkOut: futureEnd,
      startAt: futureStart,
      endAt: futureEnd,
      guests: 2,
      status: "confirmed",
      paymentStatus: "paid",
      totalAmount: 6300,
    });
    createdBookings.push(hostFutureBooking._id);

    const pauseBlocked = await pauseHostListings(host._id);
    assert.strictEqual(pauseBlocked.ok, false);
    assert.strictEqual(pauseBlocked.statusCode, 409);

    const hostBlockedAttempt = await deleteAccountWithCleanup({ userId: host._id });
    assert.strictEqual(hostBlockedAttempt.ok, false);
    assert.strictEqual(hostBlockedAttempt.statusCode, 409);

    // Cancel future booking -> pause works and then host deletion works
    await Booking.findByIdAndUpdate(hostFutureBooking._id, {
      $set: { status: "cancelled" },
    });

    const pauseResult = await pauseHostListings(host._id);
    assert.strictEqual(pauseResult.ok, true);
    assert.strictEqual(pauseResult.pausedCount, 2);

    const hostDeletionRes = await deleteAccountWithCleanup({ userId: host._id });
    assert.strictEqual(hostDeletionRes.ok, true);
    assert.strictEqual(hostDeletionRes.deletedReviewsCount, 1);
    assert.strictEqual(hostDeletionRes.deletedListingsCount, 1);
    assert.strictEqual(hostDeletionRes.archivedListingsCount, 1);

    // Host's authored review is deleted too
    assert.strictEqual(await Review.findById(hostAuthoredReview._id), null);
    // Unused listing is deleted, historical listing is archived with codes wiped
    assert.strictEqual(await Listing.findById(hostUnusedListing._id), null);
    const archivedListing = await Listing.findById(hostHistoryListing._id).lean();
    assert(archivedListing);
    assert.strictEqual(archivedListing.isArchived, true);
    assert.strictEqual(archivedListing.checkInGuide.doorCode, "");
    assert.strictEqual(archivedListing.checkInGuide.wifiPassword, "");
    assert.strictEqual(archivedListing.hostEmail, "");

    console.log("ALL ACCOUNT DELETION TESTS PASSED");
  } finally {
    await BookingExtensionHold.deleteMany({ _id: { $in: createdExtHolds } }).catch(() => {});
    await HostBlock.deleteMany({ _id: { $in: createdBlocks } }).catch(() => {});
    await Review.deleteMany({ _id: { $in: createdReviews } }).catch(() => {});
    await Booking.deleteMany({ _id: { $in: createdBookings } }).catch(() => {});
    await Listing.deleteMany({ _id: { $in: createdListings } }).catch(() => {});
    await User.deleteMany({ _id: { $in: createdUsers } }).catch(() => {});
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
