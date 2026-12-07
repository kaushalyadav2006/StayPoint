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
