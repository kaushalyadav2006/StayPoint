const mongoose = require("mongoose");
const User = require("../models/user");
const Listing = require("../models/listing");
const Booking = require("../models/booking.js");
const { cloudinary } = require("../cloudConfig.js");
const { EMAIL_REGEX } = require("../schema.js");
const { canGuestCancelBooking } = require("./bookings.js");

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

module.exports.renderSignUpform = (req, res) => {
  res.render("users/signup");
};

module.exports.signUp = async (req, res, next) => {
  try {
    const { username, email, password, role } = req.body;
    const cleanUsername = String(username || "").trim();
    const cleanEmail = String(email || "").trim().toLowerCase();

    if (!cleanUsername) {
      req.flash("error", "Please choose a username.");
      return res.redirect("/signup");
    }

    if (!EMAIL_REGEX.test(cleanEmail)) {
      req.flash(
        "error",
        "Please enter a valid email address (e.g. name@example.com).",
      );
      return res.redirect("/signup");
    }

    const existingEmailUser = await User.findOne({
      email: new RegExp(`^${escapeRegex(cleanEmail)}$`, "i"),
    });
    if (existingEmailUser) {
      req.flash("error", "Email already registered. Please log in.");
      return res.redirect("/signup");
    }

    const allowedRoles = ["guest", "host"];
    const newUser = new User({
      email: cleanEmail,
      username: cleanUsername,
      role: allowedRoles.includes(role) ? role : "guest",
    });
    const registeredUser = await User.register(newUser, password);
    req.login(registeredUser, (err) => {
      if (err) {
        return next(err);
      }
      req.flash("success", `Welcome to StayPoint, ${registeredUser.username}!`);
      res.redirect("/listings");
    });
  } catch (err) {
    const isDuplicateKey = err?.code === 11000;
    const isDuplicateEmail =
      isDuplicateKey &&
      (err?.keyPattern?.email || /\bemail\b/i.test(err?.message || ""));
    if (isDuplicateEmail) {
      req.flash("error", "Email already registered. Please log in.");
    } else if (isDuplicateKey) {
      req.flash("error", "A user with that username is already registered.");
    } else {
      req.flash("error", err.message);
    }
    res.redirect("/signup");
  }
};

module.exports.normalizeLoginInput = (req, res, next) => {
  if (req.body) {
    const rawIdentifier = req.body.username ?? req.body.email;
    if (typeof rawIdentifier === "string") {
      req.body.username = rawIdentifier.trim();
    }
  }
  next();
};

module.exports.renderLoginForm = (req, res) => {
  res.render("users/login");
};

module.exports.renderProfile = async (req, res) => {
  const listingCount = await Listing.countDocuments({ owner: req.user._id });
  res.render("users/profile", { listingCount });
};

async function destroyCloudinaryAsset(filename) {
  if (!filename) return;
  try {
    await cloudinary.uploader.destroy(filename);
  } catch (err) {
    console.error("Failed to delete profile picture from Cloudinary:", err);
  }
}

module.exports.updateProfilePicture = async (req, res) => {
  if (!req.file) {
    req.flash("error", "Please choose an image to upload.");
    return res.redirect("/profile");
  }

  const previousFilename = req.user.profilePicture?.filename;
  req.user.profilePicture = {
    url: req.file.path,
    filename: req.file.filename,
  };
  await req.user.save();

  if (previousFilename !== req.file.filename) {
    await destroyCloudinaryAsset(previousFilename);
  }

  req.flash("success", "Your profile picture was updated.");
  res.redirect("/profile");
};

module.exports.removeProfilePicture = async (req, res) => {
  if (!req.user.profilePicture?.url && !req.user.profilePicture?.filename) {
    req.flash("error", "You do not have a profile picture to remove.");
    return res.redirect("/profile");
  }

  const previousFilename = req.user.profilePicture?.filename;
  req.user.profilePicture = undefined;
  await req.user.save();

  await destroyCloudinaryAsset(previousFilename);

  req.flash("success", "Your profile picture was removed.");
  res.redirect("/profile");
};

module.exports.renderMyListings = async (req, res) => {
  const listings = await Listing.find({ owner: req.user._id })
    .sort({ _id: -1 })
    .lean();

  const listingIds = listings.map((listing) => listing._id);
  const bookings = listingIds.length
    ? await Booking.find({ listing: { $in: listingIds } })
        .populate("guest", "username email")
        .sort({ createdAt: -1 })
        .lean()
    : [];

  const bookingsByListing = new Map();
  for (const booking of bookings) {
    const key = String(booking.listing);
    if (!bookingsByListing.has(key)) bookingsByListing.set(key, []);
    bookingsByListing.get(key).push(booking);
  }

  let totalPending = 0;
  let totalConfirmed = 0;

  const hostListings = listings.map((listing) => {
    const itemBookings = bookingsByListing.get(String(listing._id)) || [];
    const pendingBookings = itemBookings.filter(
      (b) => (b.status || "pending") === "pending" || b.status === "requested",
    );
    const confirmedBookings = itemBookings.filter(
      (b) => b.status === "confirmed",
    );
    totalPending += pendingBookings.length;
    totalConfirmed += confirmedBookings.length;

    const orderedBookings = [
      ...pendingBookings,
      ...itemBookings.filter(
        (b) => (b.status || "pending") !== "pending" && b.status !== "requested",
      ),
    ];

    return {
      ...listing,
      totalRooms: Math.max(1, Math.floor(Number(listing.totalRooms) || 1)),
      pendingCount: pendingBookings.length,
      confirmedCount: confirmedBookings.length,
      totalBookingsCount: itemBookings.length,
      bookings: orderedBookings,
    };
  });

  res.render("users/my-listings.ejs", {
    hostListings,
    hostStats: {
      totalListings: hostListings.length,
      totalPending,
      totalConfirmed,
    },
  });
};

module.exports.updateListingQuickPrice = async (req, res) => {
  const { id } = req.params;
  const nextPrice = Number(req.body?.price);

  if (!Number.isFinite(nextPrice) || nextPrice < 1) {
    req.flash("error", "Please enter a valid nightly price of at least ₹1.");
    return res.redirect("/profile/listings");
  }

  await Listing.findByIdAndUpdate(id, { price: Math.round(nextPrice) });
  req.flash("success", "Nightly price updated.");
  res.redirect("/profile/listings");
};

module.exports.renderBookings = async (req, res) => {
  const bookings = await Booking.find({ guest: req.user._id })
    .populate("listing")
    .sort({ createdAt: -1 });
  res.render("users/bookings.ejs", { bookings, canGuestCancelBooking });
};

module.exports.afterLoginMsg = async (req, res) => {
  req.flash("success", `Welcome back, ${req.user.username}!`);
  let redirectUrl = res.locals.redirectUrl || "/listings";
  res.redirect(redirectUrl);
};

module.exports.logout = (req, res, next) => {
  req.logout((err) => {
    if (err) {
      return next(err);
    }
    req.flash("success", "You have been logged out successfully!");
    res.redirect("/listings");
  });
};
