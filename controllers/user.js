const User = require("../models/user");
const Listing = require("../models/listing");
const Booking = require("../models/booking.js");

module.exports.renderSignUpform = (req, res) => {
  res.render("users/signup");
};


module.exports.signUp =async (req, res, next) => {
    console.log("USER:", req.user);
    try {
      let { username, email, password, role } = req.body;
      const allowedRoles = ["guest", "host", "both"];
      const newUser = new User({
        email,
        username,
        role: allowedRoles.includes(role) ? role : "guest",
      });
      const registeredUser = await User.register(newUser, password);
      console.log(registeredUser);
      req.login(registeredUser, (err) => {
        if (err) {
          return next(err);
        }
        req.flash("success", `Welcome to StayPoint, ${registeredUser.username}!`);
        res.redirect("/listings");
      });
    } catch (err) {
      req.flash("error", err.message);
      res.redirect("/signup");
    }
  };

module.exports.renderLoginForm = (req, res) => {
  res.render("users/login");
};

module.exports.renderProfile = async (req, res) => {
  const listingCount = await Listing.countDocuments({ owner: req.user._id });
  res.render("users/profile", { listingCount });
};

module.exports.updateProfilePicture = async (req, res) => {
  if (!req.file) {
    req.flash("error", "Please choose an image to upload.");
    return res.redirect("/profile");
  }

  req.user.profilePicture = {
    url: req.file.path,
    filename: req.file.filename,
  };
  await req.user.save();
  req.flash("success", "Your profile picture was updated.");
  res.redirect("/profile");
};

module.exports.renderBookings = async (req, res) => {
  const bookings = await Booking.find({ guest: req.user._id })
    .populate("listing")
    .sort({ createdAt: -1 });
  res.render("users/bookings.ejs", { bookings });
};

module.exports.afterLoginMsg =async (req, res) => {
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
