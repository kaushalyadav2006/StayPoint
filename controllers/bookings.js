const mongoose = require("mongoose");
const Booking = require("../models/booking.js");
const Listing = require("../models/listing.js");

const INACTIVE_BOOKING_STATUSES = ["cancelled", "declined", "rejected"];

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

function formatIsoUtcDate(date) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatDisplayUtcDate(date) {
  return date.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function serializeBookedRanges(bookings) {
  return bookings
    .map((booking) => {
      const start = parseUtcDateOnly(booking.checkIn);
      const end = parseUtcDateOnly(booking.checkOut);
      if (!start || !end || end <= start) return null;
      return {
        start: formatIsoUtcDate(start),
        end: formatIsoUtcDate(end),
        startLabel: formatDisplayUtcDate(start),
        endLabel: formatDisplayUtcDate(end),
        status: booking.status === "confirmed" ? "confirmed" : "pending",
      };
    })
    .filter(Boolean);
}

async function getUpcomingBookedRanges(listingId) {
  if (!mongoose.isValidObjectId(listingId)) return [];
  const bookings = await Booking.find({
    listing: listingId,
    status: { $nin: INACTIVE_BOOKING_STATUSES },
    checkOut: { $gt: getTodayUtc() },
  })
    .select("checkIn checkOut status")
    .sort({ checkIn: 1 })
    .lean();
  return serializeBookedRanges(bookings);
}

async function getUserUpcomingBookedRanges(userId) {
  if (!userId || !mongoose.isValidObjectId(userId)) return [];
  const bookings = await Booking.find({
    guest: userId,
    status: { $nin: INACTIVE_BOOKING_STATUSES },
    checkOut: { $gt: getTodayUtc() },
  })
    .select("checkIn checkOut status")
    .sort({ checkIn: 1 })
    .lean();
  return serializeBookedRanges(bookings);
}

module.exports.INACTIVE_BOOKING_STATUSES = INACTIVE_BOOKING_STATUSES;
module.exports.parseUtcDateOnly = parseUtcDateOnly;
module.exports.getTodayUtc = getTodayUtc;
module.exports.getUpcomingBookedRanges = getUpcomingBookedRanges;
module.exports.getUserUpcomingBookedRanges = getUserUpcomingBookedRanges;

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

  const [bookedRanges, userBookedRanges] = await Promise.all([
    getUpcomingBookedRanges(listing._id),
    req.user ? getUserUpcomingBookedRanges(req.user._id) : Promise.resolve([]),
  ]);

  res.render("listings/booking.ejs", {
    listing,
    bookedRanges,
    userBookedRanges,
    todayUtc: formatIsoUtcDate(getTodayUtc()),
  });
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

  if (status === "confirmed") {
    const overlappingConfirmed = await Booking.findOne({
      _id: { $ne: booking._id },
      listing: booking.listing._id,
      status: "confirmed",
      checkIn: { $lt: booking.checkOut },
      checkOut: { $gt: booking.checkIn },
    }).select("_id");

    if (overlappingConfirmed) {
      req.flash(
        "error",
        "Cannot confirm: another confirmed booking already overlaps these dates.",
      );
      return res.redirect("/host/bookings");
    }
  }

  booking.status = status;
  if (status === "confirmed") {
    booking.confirmedAt = new Date();
  }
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

  const guestCount = Number(guests);
  if (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > 50) {
    req.flash("error", "Select between 1 and 50 guests.");
    return res.redirect(`/listings/${id}/book`);
  }

  const overlappingListingBooking = await Booking.findOne({
    listing: listing._id,
    status: { $nin: INACTIVE_BOOKING_STATUSES },
    checkIn: { $lt: endDate },
    checkOut: { $gt: startDate },
  }).select("_id checkIn checkOut status");

  if (overlappingListingBooking) {
    req.flash(
      "error",
      "This property is already booked or has a pending request for the selected dates.",
    );
    return res.redirect(`/listings/${id}/book`);
  }

  const overlappingGuestBooking = await Booking.findOne({
    guest: req.user._id,
    status: { $nin: INACTIVE_BOOKING_STATUSES },
    checkIn: { $lt: endDate },
    checkOut: { $gt: startDate },
  }).select("_id checkIn checkOut status");

  if (overlappingGuestBooking) {
    req.flash(
      "error",
      "You already have an active or pending booking during these dates.",
    );
    return res.redirect(`/listings/${id}/book`);
  }

  const nights = Math.round((endDate - startDate) / (1000 * 60 * 60 * 24));
  const subtotal = Math.round(nights * nightlyPrice);
  const totalAmount = subtotal + Math.round(subtotal * 0.18);

  const cleanEmail = String(guestEmail || "").trim().toLowerCase();
  const cleanPhone = String(guestPhone || "").trim();

  const createdBooking = await Booking.create({
    listing: listing._id,
    guest: req.user._id,
    guestName: String(guestName || "").trim(),
    guestEmail: cleanEmail,
    guestPhone: cleanPhone,
    checkIn: startDate,
    checkOut: endDate,
    guests: guestCount,
    totalAmount,
  });

  req.flash(
    "success",
    `Booking request sent for ${listing.title}. We will contact you at ${cleanEmail}.`,
  );
  res.redirect(`/bookings/${createdBooking._id}`);
};

module.exports.renderBookingDetails = async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid booking link.");
    return res.redirect("/bookings");
  }

  const booking = await Booking.findById(id)
    .populate({
      path: "listing",
      populate: { path: "owner", select: "username" },
    })
    .populate("guest", "username email");

  if (!booking) {
    req.flash("error", "Booking not found.");
    return res.redirect("/bookings");
  }

  const guestId = booking.guest?._id || booking.guest;
  const hostId = booking.listing?.owner?._id || booking.listing?.owner;
  const isBookingGuest = Boolean(guestId && guestId.equals(req.user._id));
  const isListingHost = Boolean(hostId && hostId.equals(req.user._id));

  if (!isBookingGuest && !isListingHost) {
    req.flash("error", "You do not have permission to view that booking.");
    return res.redirect("/bookings");
  }

  res.render("users/booking-details.ejs", {
    booking,
    isListingHost,
  });
};
