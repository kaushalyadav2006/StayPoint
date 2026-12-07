const Listing = require("./models/listing");
const Review = require("./models/review.js");
const mongoose = require("mongoose");
const rateLimit = require("express-rate-limit");
const { listingSchema, reviewSchema, bookingSchema } = require("./schema.js");
const ExpressError = require("./utils/ExpressError.js");

module.exports.authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    const message =
      "Too many authentication attempts from this IP. Please wait 15 minutes and try again.";
    if (typeof req.flash === "function") {
      req.flash("error", message);
      const backTarget = req.originalUrl?.startsWith("/signup")
        ? "/signup"
        : req.originalUrl?.startsWith("/forgot")
          ? "/forgot"
          : "/login";
      return res.status(429).redirect(backTarget);
    }
    return res.status(429).json({ ok: false, message });
  },
});

module.exports.paymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    return res.status(429).json({
      ok: false,
      message: "Too many payment attempts. Please wait a moment and try again.",
    });
  },
});

module.exports.isloggedIn = (req, res, next) => {
  if (!req.isAuthenticated()) {
    //redirectUrl save
    req.session.redirectUrl = req.originalUrl;
    req.flash("error", "you must be logged in to create listings!");
    return res.redirect("/login");
  }
  next();
};

// Allow "host" and legacy "both" accounts saved before the 2-role simplification.
const isHostUser = (user) => user?.role === "host" || user?.role === "both";
module.exports.isHostUser = isHostUser;

module.exports.isHost = (req, res, next) => {
  if (!req.isAuthenticated()) {
    req.session.redirectUrl = req.originalUrl;
    req.flash("error", "Please log in to manage properties.");
    return res.redirect("/login");
  }
  if (!isHostUser(req.user)) {
    req.flash("error", "A host account is required to manage properties.");
    return res.redirect("/listings");
  }
  next();
};

module.exports.isGuest = (req, res, next) => {
  if (!req.isAuthenticated()) {
    if (req.originalUrl.includes("/payment/")) {
      return res.status(401).json({
        ok: false,
        message: "Please log in to complete your booking payment.",
      });
    }
    req.session.redirectUrl = req.originalUrl;
    req.flash("error", "Please log in to book a stay.");
    return res.redirect("/login");
  }
  next();
};

module.exports.saveRedirectUrl = (req, res, next) => {
  if (req.session.redirectUrl) {
    res.locals.redirectUrl = req.session.redirectUrl;
  }
  next();
};

module.exports.isOwner = async (req, res, next) => {
  let { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid listing link.");
    return res.redirect("/listings");
  }

  let listing = await Listing.findById(id);
  const currUser = res.locals.currUser || req.user;

  if (!listing) {
    req.flash("error", "Listing you requested does not exist!");
    return res.redirect("/listings");
  }

  if (!currUser || !listing.owner || !listing.owner.equals(currUser._id)) {
    req.flash("error", "You are not the owner of this listing!");
    return res.redirect(`/listings/${id}`);
  }

  next();
};

module.exports.validateListing = (req, res, next) => {
  let { error } = listingSchema.validate(req.body);

  if (error) {
    let errorMsg = error.details.map((el) => el.message);
    throw new ExpressError(400, errorMsg);
  } else {
    next();
  }
};

module.exports.validateReview = (req, res, next) => {
  let { error } = reviewSchema.validate(req.body);

  if (error) {
    let errorMsg = error.details.map((el) => el.message);
    throw new ExpressError(400, errorMsg);
  } else {
    next();
  }
};

module.exports.validateBooking = (req, res, next) => {
  const { error } = bookingSchema.validate(req.body, { abortEarly: false });

  if (error) {
    const errorMsg = error.details.map((el) => el.message).join(" ");
    if (
      req.originalUrl.includes("/payment/") ||
      req.is("application/json")
    ) {
      return res.status(400).json({ ok: false, message: errorMsg });
    }
    const listingId = req.params?.id;
    if (listingId && mongoose.isValidObjectId(listingId)) {
      req.flash("error", errorMsg);
      const referrer = req.get("Referrer") || "";
      const fromBookPage = referrer.includes(`/listings/${listingId}/book`);
      return res.redirect(fromBookPage ? `/listings/${listingId}/book` : `/listings/${listingId}#booking`);
    }
    throw new ExpressError(400, errorMsg);
  }
  next();
};

module.exports.isReviewAuthor = async (req, res, next) => {
  const { id, reviewId } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid listing link.");
    return res.redirect("/listings");
  }

  if (!mongoose.isValidObjectId(reviewId)) {
    req.flash("error", "Invalid review link.");
    return res.redirect(`/listings/${id}`);
  }

  const review = await Review.findById(reviewId);
  if (!review) {
    req.flash("error", "Review you requested does not exist!");
    return res.redirect(`/listings/${id}`);
  }

  const currUser = res.locals.currUser || req.user;
  if (!currUser || !review.author || !review.author.equals(currUser._id)) {
    req.flash("error", "You are not the author of this review!");
    return res.redirect(`/listings/${id}`);
  }

  next();
};
