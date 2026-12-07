const mongoose = require("mongoose");
const Booking = require("../models/booking.js");
const Listing = require("../models/listing.js");

function parseUtcDateOnly(value) {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
    return date;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
}

function getTodayUtc() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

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

  const ownerId = listing.owner?._id || listing.owner;
  if (ownerId && ownerId.equals(req.user._id)) {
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
  req.flash(
    "success",
    `Booking ${status === "confirmed" ? "confirmed" : "declined"}.`,
  );
  res.redirect("/host/bookings");
};

module.exports.createBooking = async (req, res) => {
  const { id } = req.params;
  const { guestName, guestEmail, guestPhone, checkIn, checkOut, guests } =
    req.body.booking || {};

  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid listing link.");
    return res.redirect("/listings");
  }

  const listing = await Listing.findById(id);
  if (!listing) {
    req.flash("error", "Listing you requested does not exist or was removed.");
    return res.redirect("/listings");
  }

  const ownerId = listing.owner?._id || listing.owner;
  if (ownerId && ownerId.equals(req.user._id)) {
    req.flash("error", "You cannot book your own listing.");
    return res.redirect(`/listings/${id}`);
  }

  const startDate = parseUtcDateOnly(checkIn);
  const endDate = parseUtcDateOnly(checkOut);
  const todayUtc = getTodayUtc();
  if (
    !startDate ||
    !endDate ||
    startDate < todayUtc ||
    endDate <= startDate
  ) {
    req.flash(
      "error",
      "Choose valid future dates with check-out after check-in.",
    );
    return res.redirect(`/listings/${id}/book`);
  }

  const nightlyPrice = Number(listing.price);
  if (!Number.isFinite(nightlyPrice) || nightlyPrice <= 0) {
    req.flash(
      "error",
      "This listing does not have a valid nightly rate for booking.",
    );
    return res.redirect(`/listings/${id}/book`);
  }

  const nights = Math.round((endDate - startDate) / (1000 * 60 * 60 * 24));
  const subtotal = Math.round(nights * nightlyPrice);
  const totalAmount = subtotal + Math.round(subtotal * 0.18);

  const cleanEmail = String(guestEmail || "").trim().toLowerCase();
  const cleanPhone = String(guestPhone || "").trim();

  await Booking.create({
    listing: listing._id,
    guest: req.user._id,
    guestName: String(guestName || "").trim(),
    guestEmail: cleanEmail,
    guestPhone: cleanPhone,
    checkIn: startDate,
    checkOut: endDate,
    guests: Number(guests),
    totalAmount,
  });

  req.flash(
    "success",
    `Booking request sent for ${listing.title}. We will contact you at ${cleanEmail}.`,
  );
  res.redirect(`/listings/${id}/book`);
};
