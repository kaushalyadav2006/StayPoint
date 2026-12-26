const mongoose = require("mongoose");
const Listing = require("../models/listing.js");
const Review = require("../models/review.js");
const Booking = require("../models/booking.js");
const ExpressError = require("../utils/ExpressError.js");
const { sanitizeReviewsForPublic } = require("../utils/privacy.js");

module.exports.listReviews = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ ok: false, message: "Invalid listing link." });
  }
  const listing = await Listing.findById(id)
    .populate({
      path: "reviews",
      populate: {
        path: "author",
        select: "username profilePicture privacySettings isDeleted",
      },
    })
    .lean();
  if (!listing) {
    return res.status(404).json({ ok: false, message: "Listing Not Found" });
  }
  const sanitized = sanitizeReviewsForPublic(listing.reviews || [], req.user?._id);
  return res.json({ ok: true, reviews: sanitized });
};

module.exports.createReview = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid listing link.");
    return res.redirect("/listings");
  }

  const listing = await Listing.findById(id);
  if (!listing) {
    throw new ExpressError(404, "Listing Not Found");
  }

  const now = new Date();
  const requestedBookingId = String(
    req.body?.bookingId || req.body?.review?.bookingId || "",
  ).trim();
  const eligibleQuery = {
    listing: listing._id,
    guest: req.user._id,
    status: "confirmed",
    paymentStatus: "paid",
    $or: [{ reviewId: { $exists: false } }, { reviewId: null }],
    $and: [
      {
        $or: [
          { endAt: { $lte: now } },
          { endAt: { $exists: false }, checkOut: { $lte: now } },
        ],
      },
    ],
  };
  if (requestedBookingId && mongoose.isValidObjectId(requestedBookingId)) {
    eligibleQuery._id = requestedBookingId;
  }

  const eligibleBooking = await Booking.findOne(eligibleQuery).sort({
    endAt: -1,
    checkOut: -1,
  });
  if (!eligibleBooking) {
    req.flash(
      "error",
      "Only guests who have completed a confirmed stay here can leave a verified review (one review per booking).",
    );
    return res.redirect(`/listings/${listing.slug || listing._id}#reviews`);
  }

  const reviewInput = {
    rating: req.body?.review?.rating,
    comment: req.body?.review?.comment,
  };
  const newReview = new Review(reviewInput);
  newReview.name =
    req.user?.privacySettings?.showProfileInReviews === false
      ? "StayPoint guest"
      : req.user.username;
  newReview.author = req.user._id;
  newReview.listing = listing._id;
  newReview.booking = eligibleBooking._id;
  newReview.verifiedStay = true;

  try {
    await newReview.save();
  } catch (err) {
    if (err?.code === 11000) {
      req.flash("error", "You have already reviewed this completed stay.");
      return res.redirect(`/listings/${listing.slug || listing._id}#reviews`);
    }
    throw err;
  }

  const claimedBooking = await Booking.findOneAndUpdate(
    {
      _id: eligibleBooking._id,
      $or: [{ reviewId: { $exists: false } }, { reviewId: null }],
    },
    { $set: { reviewId: newReview._id } },
    { returnDocument: "after" },
  );
  if (!claimedBooking) {
    await Review.findByIdAndDelete(newReview._id).catch(() => {});
    req.flash("error", "A verified review already exists for that booking.");
    return res.redirect(`/listings/${listing.slug || listing._id}#reviews`);
  }

  await Listing.findByIdAndUpdate(id, {
    $addToSet: { reviews: newReview._id },
  });

  req.flash("success", "Verified stay review published!");
  res.redirect(`/listings/${listing.slug || listing._id}#reviews`);
};

module.exports.destroyReview = async (req, res) => {
  const { id, reviewId } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid listing link.");
    return res.redirect("/listings");
  }
  if (!mongoose.isValidObjectId(reviewId)) {
    req.flash("error", "Invalid review link.");
    return res.redirect(`/listings/${id}`);
  }

  const listing = await Listing.findById(id);
  if (!listing) {
    throw new ExpressError(404, "Listing Not Found");
  }

  await Listing.findByIdAndUpdate(id, { $pull: { reviews: reviewId } });
  await Review.findByIdAndDelete(reviewId);
  await Booking.updateMany({ reviewId }, { $unset: { reviewId: 1 } });
  req.flash("success", "Review deleted!");
  res.redirect(`/listings/${listing.slug || id}#reviews`);
};
