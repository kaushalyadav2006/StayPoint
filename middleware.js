const Listing = require("./models/listing");
const Review = require("./models/review.js");
const mongoose = require("mongoose");
const rateLimit = require("express-rate-limit");
const { listingSchema, reviewSchema, bookingSchema } = require("./schema.js");
const ExpressError = require("./utils/ExpressError.js");
const { isHostUser } = require("./utils/accountMode.js");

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

module.exports.recoveryRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    const message =
      "Too many verification code requests. Please wait 15 minutes and try again.";
    if (typeof req.flash === "function") {
      req.flash("error", message);
      return res.status(429).redirect("/forgot");
    }
    return res.status(429).json({ ok: false, message });
  },
});

module.exports.recoveryVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    const message =
      "Too many verification attempts. Please wait 15 minutes and try again.";
    if (typeof req.flash === "function") {
      req.flash("error", message);
      return res.status(429).redirect("/forgot");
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

module.exports.quoteLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    return res.status(429).json({
      ok: false,
      available: false,
      message: "Too many quote requests. Please slow down and try again shortly.",
    });
  },
});

module.exports.pinVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    const message =
      "Too many check-in PIN verification attempts. Please try again in 15 minutes.";
    const wantsJson =
      req.xhr ||
      (typeof req.get === "function" &&
        String(req.get("Accept") || "").includes("application/json")) ||
      req.is?.("application/json");
    if (wantsJson) {
      return res.status(429).json({ ok: false, locked: true, message });
    }
    if (typeof req.flash === "function") req.flash("error", message);
    return res.status(429).redirect(req.get("Referrer") || "/host/bookings");
  },
});

module.exports.isloggedIn = (req, res, next) => {
  if (!req.isAuthenticated() || req.user?.isDeleted) {
    //redirectUrl save
    if (req.session) req.session.redirectUrl = req.originalUrl;
    req.flash("error", "you must be logged in to create listings!");
    return res.redirect("/login");
  }
  next();
};

module.exports.isHostUser = isHostUser;

module.exports.isHost = (req, res, next) => {
  const wantsJson =
    req.xhr ||
    (typeof req.get === "function" &&
      String(req.get("Accept") || "").includes("application/json")) ||
    req.is?.("application/json");
  if (!req.isAuthenticated() || req.user?.isDeleted) {
    if (wantsJson) {
      return res.status(401).json({
        ok: false,
        message: "Please log in to manage properties.",
      });
    }
    if (req.session) req.session.redirectUrl = req.originalUrl;
    req.flash("error", "Please log in to manage properties.");
    return res.redirect("/login");
  }
  if (!isHostUser(req.user)) {
    if (wantsJson) {
      return res.status(403).json({
        ok: false,
        message: "A host account is required to access host resources.",
      });
    }
    req.flash("error", "A host account is required to manage properties.");
    return res.redirect("/listings");
  }
  next();
};

module.exports.isGuest = (req, res, next) => {
  const wantsJson =
    req.xhr ||
    (typeof req.get === "function" &&
      String(req.get("Accept") || "").includes("application/json")) ||
    req.is?.("application/json") ||
    req.originalUrl.includes("/payment/") ||
    req.originalUrl.includes("/extensions/");
  if (!req.isAuthenticated() || req.user?.isDeleted) {
    if (wantsJson) {
      return res.status(401).json({
        ok: false,
        message: "Please log in to complete your booking payment.",
      });
    }
    if (req.session) req.session.redirectUrl = req.originalUrl;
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

  if (typeof id !== "string" || !/^[a-z0-9-]{1,100}$/i.test(id)) {
    req.flash("error", "Invalid listing link.");
    return res.redirect("/listings");
  }

  let listing = await Listing.findOne({ slug: id });
  if (!listing && mongoose.isValidObjectId(id)) {
    listing = await Listing.findById(id);
  }
  const currUser = res.locals.currUser || req.user;

  if (!listing) {
    req.flash("error", "Listing you requested does not exist!");
    return res.redirect("/listings");
  }

  if (!currUser || !listing.owner || !listing.owner.equals(currUser._id)) {
    req.flash("error", "You are not the owner of this listing!");
    return res.redirect(`/listings/${listing.slug || id}`);
  }

  next();
};

module.exports.validateListing = (req, res, next) => {
  let { error } = listingSchema.validate(req.body);

  if (error) {
    let errorMsg = error.details.map((el) => el.message).join(", ");
    throw new ExpressError(400, errorMsg);
  } else {
    next();
  }
};

module.exports.validateReview = (req, res, next) => {
  let { error } = reviewSchema.validate(req.body);

  if (error) {
    let errorMsg = error.details.map((el) => el.message).join(", ");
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
      return res.redirect(`/listings/${listingId}#booking`);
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
