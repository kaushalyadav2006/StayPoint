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
  cleanupLegacyDeletedAccounts,
  buildAnonymizedGuestEmail,
} = require("../utils/accountDeletion.js");
const { cloudinary } = require("../cloudConfig.js");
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

    // 1. Setup users: guest (with fullName/gender/age/OTPs/photo/sessions), host, third-party host, third-party guest
    const guest = new User({
      username: `delguest_${suffix}`,
      email: `delguest_${suffix}@example.com`,
      phone: `91${String(Math.floor(10000000 + Math.random() * 89999999))}`,
      fullName: "Deletion Audit Guest",
      gender: "female",
      age: 28,
      bio: "Bio to clear",
      profilePicture: {
        url: "https://example.com/guest.jpg",
        filename: `guest_avatar_${suffix}`,
      },
      pendingEmail: `pending_${suffix}@example.com`,
      emailChangeOtpHash: "otp_hash_x",
      emailChangeOtpExpiresAt: new Date(now.getTime() + 600000),
      emailChangeOtpAttempts: 2,
      emailChangeOtpSentAt: now,
      emailChangeResendCount: 3,
      emailChangeResendWindowStart: now,
      recoveryOtpHash: "rec_hash_x",
      recoveryOtpExpiresAt: new Date(now.getTime() + 600000),
      resetPasswordTokenHash: "reset_hash_x",
      activeSessionIds: [`sess_dev1_${suffix}`, `sess_dev2_${suffix}`],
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
      notes: "Unused block note",
      status: "ACTIVE",
    });
    createdBlocks.push(block._id);

    const archivedHostBlock = await HostBlock.create({
      listingId: hostHistoryListing._id,
      hostId: host._id,
      startAt: pastStart,
      endAt: pastEnd,
      reason: "Personal Use",
      notes: "Private host family note with phone 9876543210",
      status: "RELEASED",
    });
    createdBlocks.push(archivedHostBlock._id);

    // Past completed guest booking (with ID docs, guest details, leadGuestChange, auditLog, GST invoice fields) + verified review by guest
    const guestPastBooking = await Booking.create({
      listing: thirdPartyListing._id,
      guest: guest._id,
      guestName: "Deletion Audit Guest",
      guestNames: ["Deletion Audit Guest", "Companion Guest"],
      guestDetails: [
        { name: "Deletion Audit Guest", category: "adult", age: 28, gender: "female", isPrimary: true, nationality: "Indian" },
        { name: "Companion Guest", category: "adult", age: 29, gender: "male", isPrimary: false, nationality: "Indian" },
      ],
      guestEmail: guest.email,
      guestPhone: "9876543210",
      checkIn: pastStart,
      checkOut: pastEnd,
      startAt: pastStart,
      endAt: pastEnd,
      guests: 2,
      guestCounts: { adults: 2, children: 0, infants: 0 },
      status: "confirmed",
      paymentStatus: "paid",
      subtotal: 4000,
      gstRate: 0.05,
      gstAmount: 200,
      totalAmount: 4200,
      platformCommissionRate: 0.1,
      platformCommissionAmount: 400,
      hostNetEarnings: 3600,
      razorpayOrderId: `order_gst_${suffix}`,
      razorpayPaymentId: `pay_gst_${suffix}`,
      checkInVerification: {
        status: "verified",
        submittedAt: pastStart,
        reviewedAt: pastStart,
        reviewedBy: otherHost._id,
        guestDocs: [
          {
            guestName: "Deletion Audit Guest",
            idType: "aadhaar",
            encryptedIdNumber: "enc_aadhaar_secret",
            maskedIdNumber: "XXXX-XXXX-4321",
            nationality: "Indian",
            city: "Jaipur",
          },
        ],
      },
      leadGuestChange: {
        requestedName: "Alt Lead",
        requestedEmail: "altlead@example.com",
        requestedPhone: "9111111111",
        reason: "Personal schedule",
        verifiedByGuest: true,
        status: "rejected",
        requestedAt: pastStart,
      },
      guestAuditLog: [
        {
          action: "id_submitted",
          actorId: guest._id,
          actorRole: "guest",
          summary: "Submitted Aadhaar for Deletion Audit Guest",
        },
      ],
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
    const origCloudinaryDestroy = cloudinary.uploader.destroy;
    const destroyedCloudinaryIds = [];
    cloudinary.uploader.destroy = async (filename) => {
      destroyedCloudinaryIds.push(filename);
      return { result: "ok" };
    };

    const sessionsCol = mongoose.connection.db.collection("sessions");
    await sessionsCol.insertMany([
      {
        _id: `sess_dev1_${suffix}`,
        expires: new Date(now.getTime() + 86400000),
        session: "encrypted-payload-dev1",
      },
      {
        _id: `sess_dev2_${suffix}`,
        expires: new Date(now.getTime() + 86400000),
        session: "encrypted-payload-dev2",
      },
      {
        _id: `sess_other_user_${suffix}`,
        expires: new Date(now.getTime() + 86400000),
        session: JSON.stringify({ passport: { user: otherGuest.username } }),
      },
    ]);

    const guestDeletionRes = await deleteAccountWithCleanup({
      userId: guest._id,
      sessionIds: [`sess_req_extra_${suffix}`],
    });
    cloudinary.uploader.destroy = origCloudinaryDestroy;

    assert.strictEqual(guestDeletionRes.ok, true);
    assert.strictEqual(guestDeletionRes.deletedReviewsCount, 1);
    assert.strictEqual(guestDeletionRes.originalEmail, originalGuestEmail);
    assert(destroyedCloudinaryIds.includes(`guest_avatar_${suffix}`));

    // All user sessions deleted across every device; other user's session untouched
    assert.strictEqual(
      await sessionsCol.countDocuments({ _id: { $in: [`sess_dev1_${suffix}`, `sess_dev2_${suffix}`] } }),
      0,
    );
    assert.strictEqual(
      await sessionsCol.countDocuments({ _id: `sess_other_user_${suffix}` }),
      1,
    );

    // Review authored by guest must be deleted and removed from listing + booking
    const reviewAfterGuestDel = await Review.findById(guestReview._id);
    assert.strictEqual(reviewAfterGuestDel, null);
    const listingAfterGuestDel = await Listing.findById(thirdPartyListing._id).lean();
    assert(!listingAfterGuestDel.reviews.some((id) => String(id) === String(guestReview._id)));

    // Booking PII & checkInVerification.guestDocs anonymized while preserving GST invoice & amounts
    const pastBookingAfterGuestDel = await Booking.findById(guestPastBooking._id).lean();
    assert.strictEqual(pastBookingAfterGuestDel.reviewId, undefined);
    assert.strictEqual(pastBookingAfterGuestDel.guestName, "Deleted Guest");
    assert.deepStrictEqual(pastBookingAfterGuestDel.guestNames, ["Deleted Guest", "Deleted Guest"]);
    assert.strictEqual(pastBookingAfterGuestDel.guestEmail, buildAnonymizedGuestEmail(guest._id));
    assert.strictEqual(pastBookingAfterGuestDel.guestPhone, "0000000000");
    assert.strictEqual(pastBookingAfterGuestDel.guestDetails[0].name, "Deleted Guest");
    assert.strictEqual(pastBookingAfterGuestDel.guestDetails[0].age, null);
    assert.strictEqual(pastBookingAfterGuestDel.guestDetails[0].gender, "");
    assert.strictEqual(pastBookingAfterGuestDel.checkInVerification.guestDocs.length, 0);
    assert.strictEqual(pastBookingAfterGuestDel.leadGuestChange.status, "none");
    assert.strictEqual(pastBookingAfterGuestDel.leadGuestChange.requestedEmail, undefined);
    assert.strictEqual(pastBookingAfterGuestDel.guestAuditLog.length, 0);
    // Retained GST invoice fields:
    assert.strictEqual(pastBookingAfterGuestDel.subtotal, 4000);
    assert.strictEqual(pastBookingAfterGuestDel.gstRate, 0.05);
    assert.strictEqual(pastBookingAfterGuestDel.gstAmount, 200);
    assert.strictEqual(pastBookingAfterGuestDel.totalAmount, 4200);
    assert.strictEqual(pastBookingAfterGuestDel.platformCommissionAmount, 400);
    assert.strictEqual(pastBookingAfterGuestDel.hostNetEarnings, 3600);
    assert.strictEqual(pastBookingAfterGuestDel.razorpayOrderId, `order_gst_${suffix}`);
    assert.strictEqual(pastBookingAfterGuestDel.razorpayPaymentId, `pay_gst_${suffix}`);

    // Anonymized user clears fullName, gender, age, pendingEmail, emailChange*, OTPs, phone, photo, hash/salt
    const updatedGuest = await User.findById(guest._id).lean();
    assert.strictEqual(updatedGuest.isDeleted, true);
    assert.notStrictEqual(updatedGuest.email, originalGuestEmail);
    assert.strictEqual(updatedGuest.fullName, "");
    assert.strictEqual(updatedGuest.gender, "");
    assert.strictEqual(updatedGuest.age, null);
    assert.strictEqual(updatedGuest.phone, undefined);
    assert.strictEqual(updatedGuest.profilePicture, undefined);
    assert.strictEqual(updatedGuest.hash, undefined);
    assert.strictEqual(updatedGuest.salt, undefined);
    assert.strictEqual(updatedGuest.pendingEmail, undefined);
    assert.strictEqual(updatedGuest.emailChangeOtpHash, undefined);
    assert.strictEqual(updatedGuest.emailChangeOtpExpiresAt, undefined);
    assert.strictEqual(updatedGuest.emailChangeOtpSentAt, undefined);
    assert.strictEqual(updatedGuest.emailChangeOtpAttempts, 0);
    assert.strictEqual(updatedGuest.emailChangeResendCount, 0);
    assert.strictEqual(updatedGuest.emailChangeResendWindowStart, undefined);
    assert.strictEqual(updatedGuest.activeSessionIds.length, 0);
    const authResult = await User.authenticate()(originalGuestEmail, "Pass@1234");
    assert(!authResult.user);

    // Other guest's profile/session/data untouched
    const otherGuestFresh = await User.findById(otherGuest._id).lean();
    assert.strictEqual(otherGuestFresh.isDeleted, false);
    assert.strictEqual(otherGuestFresh.email, otherGuest.email);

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
    // HostBlock notes on archived listing are scrubbed, while otherGuest's completed booking PII stays intact
    const scrubbedArchivedBlock = await HostBlock.findById(archivedHostBlock._id).lean();
    assert.strictEqual(scrubbedArchivedBlock.notes, "");
    const thirdPartyBookingOnArchivedListing = await Booking.findById(
      hostHistoryCompletedBooking._id,
    ).lean();
    assert.strictEqual(thirdPartyBookingOnArchivedListing.guestEmail, otherGuest.email);

    // 3. One-time legacy cleanup script tests (dry-run vs apply)
    const legacyDirtyUser = await User.create({
      username: `deleted_legacy_${suffix}`,
      email: `deleted+leg_${suffix}@deleted.staypoint.invalid`,
      isDeleted: true,
      deletedAt: pastStart,
      fullName: "Legacy PII Name",
      gender: "male",
      age: 33,
      pendingEmail: `leg_pending_${suffix}@example.com`,
      emailChangeOtpHash: "legacy_hash",
      emailChangeResendCount: 2,
      activeSessionIds: [`sess_legacy_${suffix}`],
    });
    createdUsers.push(legacyDirtyUser._id);
    await sessionsCol.insertOne({
      _id: `sess_legacy_${suffix}`,
      expires: new Date(now.getTime() + 86400000),
      session: "legacy-encrypted-session",
    });

    const dryRunReport = await cleanupLegacyDeletedAccounts({ dryRun: true });
    assert(dryRunReport.dryRun === true);
    assert(
      dryRunReport.details.some((d) => String(d.userId) === String(legacyDirtyUser._id)),
    );
    // Dry-run makes zero mutations
    assert.strictEqual((await User.findById(legacyDirtyUser._id).lean()).fullName, "Legacy PII Name");
    assert.strictEqual(await sessionsCol.countDocuments({ _id: `sess_legacy_${suffix}` }), 1);

    const applyReport = await cleanupLegacyDeletedAccounts({ dryRun: false });
    assert.strictEqual(applyReport.dryRun, false);
    assert(applyReport.usersUpdated >= 1);
    const cleanedLegacyUser = await User.findById(legacyDirtyUser._id).lean();
    assert.strictEqual(cleanedLegacyUser.fullName, "");
    assert.strictEqual(cleanedLegacyUser.gender, "");
    assert.strictEqual(cleanedLegacyUser.age, null);
    assert.strictEqual(cleanedLegacyUser.pendingEmail, undefined);
    assert.strictEqual(cleanedLegacyUser.emailChangeOtpHash, undefined);
    assert.strictEqual(await sessionsCol.countDocuments({ _id: `sess_legacy_${suffix}` }), 0);

    await sessionsCol
      .deleteMany({ _id: { $in: [`sess_other_user_${suffix}`] } })
      .catch(() => {});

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
