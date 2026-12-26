const crypto = require("crypto");
const mongoose = require("mongoose");
const User = require("../models/user.js");
const Listing = require("../models/listing.js");
const Booking = require("../models/booking.js");
const Review = require("../models/review.js");
const HostBlock = require("../models/hostBlock.js");
const BookingExtensionHold = require("../models/bookingExtensionHold.js");
const { cloudinary } = require("../cloudConfig.js");
const { runWithOptionalTransaction } = require("./bookingExtensions.js");

const ACTIVE_BOOKING_STATUSES = ["pending", "requested", "confirmed"];

function buildIntervalEndAfterFilter(now) {
  return {
    $or: [
      { endAt: { $gt: now } },
      { endAt: { $exists: false }, checkOut: { $gt: now } },
    ],
  };
}

function collectListingFilenames(listing) {
  const filenames = new Set();
  if (Array.isArray(listing?.images)) {
    for (const img of listing.images) {
      const fn = String(img?.filename || "").trim();
      if (fn && fn !== "listingimage") filenames.add(fn);
    }
  }
  const primaryFn = String(listing?.image?.filename || "").trim();
  if (primaryFn && primaryFn !== "listingimage") {
    filenames.add(primaryFn);
  }
  return [...filenames];
}

function withSession(query, session) {
  return session ? query.session(session) : query;
}

/**
 * Inspect whether a user (guest, host, or dual Host & Guest) can safely delete their account
 * or pause active listings without breaking upcoming paid/confirmed stays or active holds.
 */
async function getAccountDeletionEligibility(userId, { now = new Date(), session = null } = {}) {
  if (!userId || !mongoose.isValidObjectId(userId)) {
    return {
      eligible: false,
      canPauseListings: false,
      blockers: ["Invalid account reference."],
      counts: {
        guestUpcomingBookings: 0,
        guestActiveHolds: 0,
        hostUpcomingBookings: 0,
        hostActiveHolds: 0,
        ownedListingsCount: 0,
        activeListingsCount: 0,
        authoredReviewsCount: 0,
      },
    };
  }

  const ownedListings = await withSession(
    Listing.find({ owner: userId }).select("_id isArchived"),
    session,
  ).lean();
  const ownedListingIds = ownedListings.map((l) => l._id);
  const activeListingsCount = ownedListings.filter((l) => !l.isArchived).length;

  const [
    guestUpcomingBookings,
    guestActiveBookingHolds,
    guestActiveExtHolds,
    hostUpcomingBookings,
    hostActiveBookingHolds,
    hostActiveExtHolds,
    authoredReviewsCount,
  ] = await Promise.all([
    withSession(
      Booking.countDocuments({
        guest: userId,
        $and: [
          {
            $or: [
              { status: { $in: ACTIVE_BOOKING_STATUSES } },
              {
                paymentStatus: "paid",
                status: { $nin: ["cancelled", "declined", "expired"] },
              },
            ],
          },
          buildIntervalEndAfterFilter(now),
        ],
      }),
      session,
    ),
    withSession(
      Booking.countDocuments({
        guest: userId,
        status: "held",
        holdExpiresAt: { $gt: now },
      }),
      session,
    ),
    withSession(
      BookingExtensionHold.countDocuments({
        guestId: userId,
        status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
        expiresAt: { $gt: now },
      }),
      session,
    ),
    ownedListingIds.length
      ? withSession(
          Booking.countDocuments({
            listing: { $in: ownedListingIds },
            $and: [
              {
                $or: [
                  { status: { $in: ACTIVE_BOOKING_STATUSES } },
                  {
                    paymentStatus: "paid",
                    status: { $nin: ["cancelled", "declined", "expired"] },
                  },
                ],
              },
              buildIntervalEndAfterFilter(now),
            ],
          }),
          session,
        )
      : Promise.resolve(0),
    ownedListingIds.length
      ? withSession(
          Booking.countDocuments({
            listing: { $in: ownedListingIds },
            status: "held",
            holdExpiresAt: { $gt: now },
          }),
          session,
        )
      : Promise.resolve(0),
    ownedListingIds.length
      ? withSession(
          BookingExtensionHold.countDocuments({
            listingId: { $in: ownedListingIds },
            status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
            expiresAt: { $gt: now },
          }),
          session,
        )
      : Promise.resolve(0),
    withSession(Review.countDocuments({ author: userId }), session),
  ]);

  const guestActiveHolds = guestActiveBookingHolds + guestActiveExtHolds;
  const hostActiveHolds = hostActiveBookingHolds + hostActiveExtHolds;

  const blockers = [];
  if (guestUpcomingBookings > 0) {
    blockers.push(
      `You have ${guestUpcomingBookings} upcoming or active ${guestUpcomingBookings === 1 ? "stay" : "stays"} as a guest. Cancel or complete them first.`,
    );
  }
  if (guestActiveHolds > 0) {
    blockers.push(
      "You have an active payment hold in progress. Finish or let the hold expire before deleting.",
    );
  }
  if (hostUpcomingBookings > 0) {
    blockers.push(
      `Your properties have ${hostUpcomingBookings} upcoming or active guest ${hostUpcomingBookings === 1 ? "booking" : "bookings"}. Hosts cannot delete their account while paid or active stays remain.`,
    );
  }
  if (hostActiveHolds > 0) {
    blockers.push(
      "A guest currently has an active checkout hold on one of your listings. Try again in a few minutes.",
    );
  }

  return {
    eligible: blockers.length === 0,
    canPauseListings:
      activeListingsCount > 0 && hostUpcomingBookings === 0 && hostActiveHolds === 0,
    blockers,
    counts: {
      guestUpcomingBookings,
      guestActiveHolds,
      hostUpcomingBookings,
      hostActiveHolds,
      ownedListingsCount: ownedListings.length,
      activeListingsCount,
      authoredReviewsCount,
    },
  };
}

/**
 * Permanently delete all reviews authored by a user (whether written as a guest or host),
 * and clean up listing.reviews and booking.reviewId references.
 */
async function deleteAllUserReviews(userId, { session = null } = {}) {
  const authoredReviews = await withSession(
    Review.find({ author: userId }).select("_id"),
    session,
  ).lean();
  const reviewIds = authoredReviews.map((r) => r._id);
  if (reviewIds.length === 0) return 0;

  await Listing.updateMany(
    { reviews: { $in: reviewIds } },
    { $pull: { reviews: { $in: reviewIds } } },
    session ? { session } : {},
  );
  await Booking.updateMany(
    { reviewId: { $in: reviewIds } },
    { $unset: { reviewId: 1 } },
    session ? { session } : {},
  );
  await Review.deleteMany(
    { _id: { $in: reviewIds } },
    session ? { session } : {},
  );

  return reviewIds.length;
}

/**
 * Pause/archive all active host listings without deleting the account or historical bookings.
 */
async function pauseHostListings(userId, { now = new Date() } = {}) {
  return runWithOptionalTransaction(async (session) => {
    const eligibility = await getAccountDeletionEligibility(userId, { now, session });
    if (eligibility.counts.activeListingsCount === 0) {
      return {
        ok: false,
        statusCode: 400,
        message: "You do not have any active listings to pause.",
      };
    }
    if (eligibility.counts.hostUpcomingBookings > 0 || eligibility.counts.hostActiveHolds > 0) {
      return {
        ok: false,
        statusCode: 409,
        message:
          "Cannot pause all listings while upcoming guest bookings or active payment holds exist.",
      };
    }

    const opts = session ? { session } : {};
    const updateRes = await Listing.updateMany(
      { owner: userId, isArchived: { $ne: true } },
      { $set: { isArchived: true, archivedAt: now } },
      opts,
    );
    await HostBlock.updateMany(
      { hostId: userId, status: "ACTIVE" },
      { $set: { status: "RELEASED", releasedAt: now } },
      opts,
    );

    const activeIds = (
      await withSession(Listing.find({ owner: userId }).select("_id"), session).lean()
    ).map((l) => l._id);
    if (activeIds.length) {
      await User.updateMany(
        { wishlist: { $in: activeIds } },
        { $pullAll: { wishlist: activeIds } },
        opts,
      );
    }

    return {
      ok: true,
      pausedCount: updateRes?.modifiedCount || 0,
    };
  });
}

const USER_PII_UNSET = {
  phone: 1,
  hash: 1,
  salt: 1,
  profilePicture: 1,
  resetPasswordTokenHash: 1,
  resetPasswordExpiresAt: 1,
  recoveryOtpHash: 1,
  recoveryOtpExpiresAt: 1,
  recoveryOtpSentAt: 1,
  pendingEmail: 1,
  emailChangeOtpHash: 1,
  emailChangeOtpExpiresAt: 1,
  emailChangeOtpSentAt: 1,
  emailChangeResendWindowStart: 1,
};

function escapeRegexLiteral(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collectBookingDocFilenames(booking) {
  const filenames = [];
  const docs = booking?.checkInVerification?.guestDocs;
  if (Array.isArray(docs)) {
    for (const doc of docs) {
      const fn = String(doc?.filename || doc?.file?.filename || "").trim();
      if (fn) filenames.push(fn);
    }
  }
  return filenames;
}

function buildAnonymizedGuestEmail(userId) {
  return `deleted+${String(userId).slice(-8)}@deleted.staypoint.invalid`;
}

function buildAnonymizedBookingPayload(booking, userId) {
  const safeGuestCount = Math.max(
    1,
    Array.isArray(booking?.guestNames) && booking.guestNames.length
      ? booking.guestNames.length
      : Number(booking?.guests) || 1,
  );
  const anonymizedNames = Array.from({ length: safeGuestCount }, () => "Deleted Guest");
  const anonymizedDetails = Array.isArray(booking?.guestDetails)
    ? booking.guestDetails.map((detail, index) => ({
        name: "Deleted Guest",
        category: detail?.category || "adult",
        age: null,
        gender: "",
        isPrimary: typeof detail?.isPrimary === "boolean" ? detail.isPrimary : index === 0,
        nationality: "",
      }))
    : [];

  return {
    $set: {
      guestName: "Deleted Guest",
      guestNames: anonymizedNames,
      guestDetails: anonymizedDetails,
      guestEmail: buildAnonymizedGuestEmail(userId),
      guestPhone: "0000000000",
      "checkInVerification.status": "not_submitted",
      "checkInVerification.rejectionReason": "",
      "checkInVerification.guestDocs": [],
      "leadGuestChange.status": "none",
      "leadGuestChange.verifiedByGuest": false,
      guestAuditLog: [],
    },
    $unset: {
      "checkInVerification.submittedAt": 1,
      "checkInVerification.reviewedAt": 1,
      "checkInVerification.reviewedBy": 1,
      "leadGuestChange.requestedName": 1,
      "leadGuestChange.requestedEmail": 1,
      "leadGuestChange.requestedPhone": 1,
      "leadGuestChange.reason": 1,
      "leadGuestChange.requestedAt": 1,
      "leadGuestChange.reviewedAt": 1,
      "leadGuestChange.reviewedBy": 1,
      "leadGuestChange.reviewNotes": 1,
    },
  };
}

async function scrubUserBookingsPii(userId, { session = null } = {}) {
  const opts = session ? { session } : {};
  const userBookings = await withSession(
    Booking.find({ guest: userId }).select(
      "_id guests guestName guestNames guestDetails guestEmail guestPhone checkInVerification leadGuestChange guestAuditLog",
    ),
    session,
  ).lean();

  const assetsToDestroy = [];
  let updatedCount = 0;

  for (const booking of userBookings) {
    assetsToDestroy.push(...collectBookingDocFilenames(booking));
    await Booking.updateOne(
      { _id: booking._id, guest: userId },
      buildAnonymizedBookingPayload(booking, userId),
      opts,
    );
    updatedCount += 1;
  }

  return { updatedCount, assetsToDestroy };
}

async function scrubArchivedListingAndBlocks(listingId, { now = new Date(), session = null, setArchived = true } = {}) {
  const opts = session ? { session } : {};
  const listingSet = {
    hostEmail: "",
    hostPhone: "",
    "checkInGuide.arrivalInstructions": "",
    "checkInGuide.directions": "",
    "checkInGuide.wifiName": "",
    "checkInGuide.wifiPassword": "",
    "checkInGuide.parkingInfo": "",
    "checkInGuide.gateCode": "",
    "checkInGuide.doorCode": "",
  };
  if (setArchived) {
    listingSet.isArchived = true;
    listingSet.archivedAt = now;
  }
  await Listing.updateOne({ _id: listingId }, { $set: listingSet }, opts);
  await HostBlock.updateMany(
    { listingId },
    { $set: { notes: "" } },
    opts,
  );
}

async function purgeUserSessions({ sessionIds = [], usernames = [] } = {}) {
  const db = mongoose.connection?.db;
  if (!db) return 0;

  let sessionsCol;
  try {
    sessionsCol = db.collection("sessions");
  } catch {
    return 0;
  }

  const orClauses = [];
  const cleanIds = [...new Set((sessionIds || []).map((id) => String(id || "").trim()).filter(Boolean))];
  if (cleanIds.length > 0) {
    orClauses.push({ _id: { $in: cleanIds } });
  }
  for (const uname of usernames || []) {
    const cleanName = String(uname || "").trim();
    if (!cleanName) continue;
    orClauses.push({
      session: new RegExp(`"user"\\s*:\\s*"${escapeRegexLiteral(cleanName)}"`),
    });
  }

  if (orClauses.length === 0) return 0;
  const delRes = await sessionsCol.deleteMany(
    orClauses.length === 1 ? orClauses[0] : { $or: orClauses },
  );
  return delRes?.deletedCount || 0;
}

/**
 * Guard-checked account deletion (anonymization + review deletion + listing cleanup).
 * Preserves anonymized GST invoices and financial amounts while wiping PII and authored reviews.
 */
async function deleteAccountWithCleanup({ userId, sessionIds = [], now = new Date() } = {}) {
  if (!userId || !mongoose.isValidObjectId(userId)) {
    return { ok: false, statusCode: 400, message: "Invalid account." };
  }

  let postCommitAssets = [];
  let sessionPurgeTarget = { sessionIds: [], usernames: [] };
  let txResult;

  try {
    txResult = await runWithOptionalTransaction(async (session) => {
      const opts = session ? { session } : {};
      const userDoc = await withSession(User.findById(userId), session);
      if (!userDoc || userDoc.isDeleted) {
        return {
          ok: false,
          statusCode: 404,
          message: "Account not found or already deleted.",
        };
      }

      const eligibility = await getAccountDeletionEligibility(userId, {
        now,
        session,
      });
      if (!eligibility.eligible) {
        return {
          ok: false,
          statusCode: 409,
          message: eligibility.blockers[0],
          blockers: eligibility.blockers,
        };
      }

      const originalEmail = userDoc.email;
      const originalUsername = userDoc.username;
      const originalRole = userDoc.role;
      const assetsToDestroy = [];
      if (userDoc.profilePicture?.filename) {
        assetsToDestroy.push(userDoc.profilePicture.filename);
      }

      // Clean up incomplete awaiting_payment drafts and expired temporary holds for this guest
      await Booking.deleteMany(
        { guest: userId, status: "awaiting_payment" },
        opts,
      );
      await Booking.updateMany(
        { guest: userId, status: "held", holdExpiresAt: { $lte: now } },
        { $set: { status: "expired" } },
        opts,
      );

      // Anonymize personal data & clear checkInVerification.guestDocs on remaining bookings while retaining GST invoices
      const bookingScrub = await scrubUserBookingsPii(userId, { session });
      assetsToDestroy.push(...bookingScrub.assetsToDestroy);

      // Requirement: Delete all reviews authored by this guest or host user
      const deletedReviewsCount = await deleteAllUserReviews(userId, { session });

      // Handle owned listings: delete unused ones, archive listings with historical stays
      const ownedListings = await withSession(
        Listing.find({ owner: userId }),
        session,
      ).lean();

      let deletedListingsCount = 0;
      let archivedListingsCount = 0;
      const ownedIds = ownedListings.map((l) => l._id);

      for (const listing of ownedListings) {
        const hasHistoricalBookings = Boolean(
          await withSession(
            Booking.exists({
              listing: listing._id,
              status: { $ne: "awaiting_payment" },
            }),
            session,
          ),
        );

        await Booking.deleteMany(
          { listing: listing._id, status: "awaiting_payment" },
          opts,
        );
        await HostBlock.updateMany(
          { listingId: listing._id, status: "ACTIVE" },
          { $set: { status: "RELEASED", releasedAt: now } },
          opts,
        );

        if (!hasHistoricalBookings) {
          await HostBlock.deleteMany({ listingId: listing._id }, opts);
          if (Array.isArray(listing.reviews) && listing.reviews.length > 0) {
            await Review.deleteMany(
              { $or: [{ _id: { $in: listing.reviews } }, { listing: listing._id }] },
              opts,
            );
          } else {
            await Review.deleteMany({ listing: listing._id }, opts);
          }
          await Listing.deleteOne({ _id: listing._id }, opts);
          assetsToDestroy.push(...collectListingFilenames(listing));
          deletedListingsCount += 1;
        } else {
          await scrubArchivedListingAndBlocks(listing._id, {
            now,
            session,
            setArchived: true,
          });
          archivedListingsCount += 1;
        }
      }

      if (ownedIds.length > 0) {
        await User.updateMany(
          { wishlist: { $in: ownedIds } },
          { $pullAll: { wishlist: ownedIds } },
          opts,
        );
      }

      const combinedSessionIds = [
        ...(Array.isArray(userDoc.activeSessionIds) ? userDoc.activeSessionIds : []),
        ...(Array.isArray(sessionIds) ? sessionIds : []),
      ];

      const anonymizedUsername = `deleted_${String(userId).slice(-8)}_${crypto.randomBytes(2).toString("hex")}`;
      const anonymizedEmail = `deleted+${String(userId)}@deleted.staypoint.invalid`;

      await User.updateOne(
        { _id: userId },
        {
          $set: {
            username: anonymizedUsername,
            email: anonymizedEmail,
            fullName: "",
            gender: "",
            age: null,
            role: "guest",
            bio: "",
            wishlist: [],
            activeSessionIds: [],
            isDeleted: true,
            deletedAt: now,
            recoveryOtpAttempts: 0,
            emailChangeOtpAttempts: 0,
            emailChangeResendCount: 0,
            notificationPreferences: {
              bookingUpdates: false,
              hostRequests: false,
              promotions: false,
            },
            privacySettings: {
              showProfileInReviews: false,
              showWishlistSummary: false,
              allowHostContact: false,
            },
          },
          $unset: USER_PII_UNSET,
        },
        opts,
      );

      postCommitAssets = assetsToDestroy;
      sessionPurgeTarget = {
        sessionIds: combinedSessionIds,
        usernames: [originalUsername],
      };

      return {
        ok: true,
        originalEmail,
        originalUsername,
        originalRole,
        deletedReviewsCount,
        deletedListingsCount,
        archivedListingsCount,
        anonymizedBookingsCount: bookingScrub.updatedCount,
      };
    });
  } catch (err) {
    throw err;
  }

  if (!txResult?.ok) {
    return txResult;
  }

  const [deletedSessionsCount] = await Promise.all([
    purgeUserSessions(sessionPurgeTarget).catch((err) => {
      console.error("Failed to purge deleted user sessions:", err);
      return 0;
    }),
    postCommitAssets.length > 0
      ? Promise.allSettled(
          postCommitAssets.map((filename) => cloudinary.uploader.destroy(filename)),
        )
      : Promise.resolve(),
  ]);

  return {
    ...txResult,
    deletedSessionsCount,
  };
}

/**
 * One-time cleanup for legacy accounts already flagged isDeleted: true.
 * Supports dryRun=true (default) for safe auditing without database writes.
 */
async function cleanupLegacyDeletedAccounts({ dryRun = true, now = new Date() } = {}) {
  const deletedUsers = await User.find({ isDeleted: true }).lean();
  const report = {
    dryRun: Boolean(dryRun),
    scannedAccounts: deletedUsers.length,
    accountsNeedingCleanup: 0,
    usersUpdated: 0,
    bookingsAnonymized: 0,
    reviewsDeleted: 0,
    hostBlocksScrubbed: 0,
    listingsScrubbed: 0,
    sessionsDeleted: 0,
    cloudinaryAssetsDestroyed: 0,
    details: [],
  };

  for (const user of deletedUsers) {
    const userId = user._id;
    const expectedGuestEmail = buildAnonymizedGuestEmail(userId);
    const hasUserPii = Boolean(
      user.fullName ||
        user.gender ||
        (user.age !== null && user.age !== undefined) ||
        user.phone ||
        user.bio ||
        user.profilePicture?.url ||
        user.profilePicture?.filename ||
        user.hash ||
        user.salt ||
        user.pendingEmail ||
        user.emailChangeOtpHash ||
        user.emailChangeOtpExpiresAt ||
        user.emailChangeOtpSentAt ||
        user.emailChangeOtpAttempts ||
        user.emailChangeResendCount ||
        user.emailChangeResendWindowStart ||
        user.resetPasswordTokenHash ||
        user.recoveryOtpHash ||
        (Array.isArray(user.activeSessionIds) && user.activeSessionIds.length > 0),
    );

    const bookingsToClean = await Booking.find({
      guest: userId,
      $or: [
        { guestName: { $ne: "Deleted Guest" } },
        { guestEmail: { $ne: expectedGuestEmail } },
        { guestPhone: { $ne: "0000000000" } },
        { "checkInVerification.guestDocs.0": { $exists: true } },
        { "guestAuditLog.0": { $exists: true } },
        { "leadGuestChange.requestedName": { $exists: true, $ne: "" } },
        { "leadGuestChange.requestedEmail": { $exists: true, $ne: "" } },
        { "leadGuestChange.requestedPhone": { $exists: true, $ne: "" } },
        { "guestDetails.age": { $ne: null } },
        { "guestDetails.gender": { $ne: "" } },
      ],
    })
      .select("_id")
      .lean();

    const leftoverReviewsCount = await Review.countDocuments({ author: userId });

    const ownedListings = await Listing.find({ owner: userId })
      .select("_id hostEmail hostPhone checkInGuide")
      .lean();
    const ownedListingIds = ownedListings.map((l) => l._id);

    const unScrubbedListings = ownedListings.filter(
      (l) =>
        Boolean(l.hostEmail) ||
        Boolean(l.hostPhone) ||
        Boolean(l.checkInGuide?.arrivalInstructions) ||
        Boolean(l.checkInGuide?.directions) ||
        Boolean(l.checkInGuide?.wifiName) ||
        Boolean(l.checkInGuide?.wifiPassword) ||
        Boolean(l.checkInGuide?.parkingInfo) ||
        Boolean(l.checkInGuide?.gateCode) ||
        Boolean(l.checkInGuide?.doorCode),
    );
    const unScrubbedBlocksCount = ownedListingIds.length
      ? await HostBlock.countDocuments({
          listingId: { $in: ownedListingIds },
          notes: { $exists: true, $ne: "" },
        })
      : 0;

    const sessionIds = Array.isArray(user.activeSessionIds) ? user.activeSessionIds : [];

    const needsCleanup =
      hasUserPii ||
      bookingsToClean.length > 0 ||
      leftoverReviewsCount > 0 ||
      unScrubbedListings.length > 0 ||
      unScrubbedBlocksCount > 0 ||
      sessionIds.length > 0;

    if (!needsCleanup) continue;
    report.accountsNeedingCleanup += 1;
    report.details.push({
      userId: String(userId),
      hasUserPii,
      bookingsToClean: bookingsToClean.length,
      leftoverReviewsCount,
      unScrubbedListings: unScrubbedListings.length,
      unScrubbedBlocksCount,
      trackedSessionsCount: sessionIds.length,
    });

    if (dryRun) continue;

    const assetsToDestroy = [];
    if (user.profilePicture?.filename) {
      assetsToDestroy.push(user.profilePicture.filename);
    }

    const bookingRes = await scrubUserBookingsPii(userId);
    report.bookingsAnonymized += bookingRes.updatedCount;
    assetsToDestroy.push(...bookingRes.assetsToDestroy);

    const delReviews = await deleteAllUserReviews(userId);
    report.reviewsDeleted += delReviews;

    for (const listing of ownedListings) {
      await scrubArchivedListingAndBlocks(listing._id, { now, setArchived: false });
    }
    report.listingsScrubbed += unScrubbedListings.length;
    report.hostBlocksScrubbed += unScrubbedBlocksCount;

    const purgedSessions = await purgeUserSessions({
      sessionIds,
      usernames: [user.username],
    });
    report.sessionsDeleted += purgedSessions;

    await User.updateOne(
      { _id: userId, isDeleted: true },
      {
        $set: {
          fullName: "",
          gender: "",
          age: null,
          bio: "",
          wishlist: [],
          activeSessionIds: [],
          recoveryOtpAttempts: 0,
          emailChangeOtpAttempts: 0,
          emailChangeResendCount: 0,
        },
        $unset: USER_PII_UNSET,
      },
    );
    report.usersUpdated += 1;

    if (assetsToDestroy.length > 0) {
      const results = await Promise.allSettled(
        assetsToDestroy.map((filename) => cloudinary.uploader.destroy(filename)),
      );
      report.cloudinaryAssetsDestroyed += results.filter((r) => r.status === "fulfilled").length;
    }
  }

  return report;
}

module.exports = {
  getAccountDeletionEligibility,
  deleteAllUserReviews,
  pauseHostListings,
  deleteAccountWithCleanup,
  cleanupLegacyDeletedAccounts,
  purgeUserSessions,
  buildAnonymizedGuestEmail,
};
