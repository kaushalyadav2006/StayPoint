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

/**
 * Guard-checked account deletion (anonymization + review deletion + listing cleanup).
 * Preserves anonymized financial receipts while wiping PII and authored reviews.
 */
async function deleteAccountWithCleanup({ userId, now = new Date() } = {}) {
  if (!userId || !mongoose.isValidObjectId(userId)) {
    return { ok: false, statusCode: 400, message: "Invalid account." };
  }

  let postCommitAssets = [];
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
      // Scrub optional identity docs on completed/historical guest stays while retaining GST receipts
      await Booking.updateMany(
        { guest: userId, "guestIdDocs.0": { $exists: true } },
        { $set: { guestIdDocs: [] } },
        opts,
      );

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
          await Listing.updateOne(
            { _id: listing._id },
            {
              $set: {
                isArchived: true,
                archivedAt: now,
                hostEmail: "",
                hostPhone: "",
                "checkInGuide.arrivalInstructions": "",
                "checkInGuide.directions": "",
                "checkInGuide.wifiName": "",
                "checkInGuide.wifiPassword": "",
                "checkInGuide.parkingInfo": "",
                "checkInGuide.gateCode": "",
                "checkInGuide.doorCode": "",
              },
            },
            opts,
          );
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

      const anonymizedUsername = `deleted_${String(userId).slice(-8)}_${crypto.randomBytes(2).toString("hex")}`;
      const anonymizedEmail = `deleted+${String(userId)}@deleted.staypoint.invalid`;

      await User.updateOne(
        { _id: userId },
        {
          $set: {
            username: anonymizedUsername,
            email: anonymizedEmail,
            role: "guest",
            bio: "",
            wishlist: [],
            isDeleted: true,
            deletedAt: now,
            recoveryOtpAttempts: 0,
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
          $unset: {
            phone: 1,
            hash: 1,
            salt: 1,
            profilePicture: 1,
            resetPasswordTokenHash: 1,
            resetPasswordExpiresAt: 1,
            recoveryOtpHash: 1,
            recoveryOtpExpiresAt: 1,
            recoveryOtpSentAt: 1,
          },
        },
        opts,
      );

      postCommitAssets = assetsToDestroy;

      return {
        ok: true,
        originalEmail,
        originalUsername,
        originalRole,
        deletedReviewsCount,
        deletedListingsCount,
        archivedListingsCount,
      };
    });
  } catch (err) {
    throw err;
  }

  if (!txResult?.ok) {
    return txResult;
  }

  if (postCommitAssets.length > 0) {
    await Promise.allSettled(
      postCommitAssets.map((filename) => cloudinary.uploader.destroy(filename)),
    );
  }

  return txResult;
}

module.exports = {
  getAccountDeletionEligibility,
  deleteAllUserReviews,
  pauseHostListings,
  deleteAccountWithCleanup,
};
