const mongoose = require("mongoose");
const Booking = require("../models/booking.js");
const Listing = require("../models/listing.js");

module.exports.renderBookingPage = async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid listing link.");
    return res.redirect("/listings");
  }

  const listing = await Listing.findById(id).populate("owner");
  if (!listing) {
    req.flash("error", "Listing you requested does not exist or was removed.");
    return res.redirect("/listings");
  }

  if (listing.owner && listing.owner._id.equals(req.user._id)) {
    req.flash("error", "You cannot book your own listing.");
    return res.redirect(`/listings/${id}`);
  }

  res.render("listings/booking.ejs", { listing });
};

module.exports.renderHostBookings = async (req, res) => {
  const listings = await Listing.find({ owner: req.user._id }).select("_id");
  const listingIds = listings.map((listing) => listing._id);
  const bookings = await Booking.find({ listing: { $in: listingIds } })
    .populate("listing")
    .populate("guest")
    .sort({ createdAt: -1 });

  res.render("users/host-bookings.ejs", { bookings });
};

module.exports.updateBookingStatus = async (req, res) => {
  const { id } = req.params;
  const status = req.path.endsWith("/confirm") ? "confirmed" : "declined";

  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid booking link.");
    return res.redirect("/host/bookings");
  }

  const booking = await Booking.findById(id).populate("listing");
  if (!booking || !booking.listing) {
    req.flash("error", "Booking not found.");
    return res.redirect("/host/bookings");
  }

  if (!booking.listing.owner.equals(req.user._id)) {
    req.flash("error", "You can only manage bookings for your own listings.");
    return res.redirect("/host/bookings");
  }

  booking.status = status;
  await booking.save();
  req.flash("success", `Booking ${status === "confirmed" ? "confirmed" : "declined"}.`);
  res.redirect("/host/bookings");
};

module.exports.createBooking = async (req, res) => {
  const { id } = req.params;
  const { guestName, guestEmail, guestPhone, checkIn, checkOut, guests } =
    req.body.booking;

  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid listing link.");
    return res.redirect("/listings");
  }

  const listing = await Listing.findById(id);
  if (!listing) {
    req.flash("error", "Listing you requested does not exist or was removed.");
    return res.redirect("/listings");
  }

  if (listing.owner && listing.owner.equals(req.user._id)) {
    req.flash("error", "You cannot book your own listing.");
    return res.redirect(`/listings/${id}`);
  }

  const startDate = new Date(checkIn);
  const endDate = new Date(checkOut);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (
    Number.isNaN(startDate.getTime()) ||
    Number.isNaN(endDate.getTime()) ||
    startDate < today ||
    endDate <= startDate
  ) {
    req.flash("error", "Choose valid future dates with check-out after check-in.");
    return res.redirect(`/listings/${id}/book`);
  }

  const nights = Math.ceil((endDate - startDate) / (1000 * 60 * 60 * 24));
  const totalAmount = nights * Number(listing.price || 0) * 1.18;

  await Booking.create({
    listing: listing._id,
    guest: req.user._id,
    guestName,
    guestEmail,
    guestPhone,
    checkIn: startDate,
    checkOut: endDate,
    guests: Number(guests),
    totalAmount: Math.round(totalAmount),
  });

  req.flash(
    "success",
    `Booking request sent for ${listing.title}. We will contact you at ${guestEmail}.`,
  );
  res.redirect(`/listings/${id}/book`);
};
