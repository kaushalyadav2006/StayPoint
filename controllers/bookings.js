const mongoose = require("mongoose");
const Booking = require("../models/booking.js");
const Listing = require("../models/listing.js");
const razorpayService = require("../utils/razorpay.js");
const mailerService = require("../utils/mailer.js");
const { generatePaymentReceiptPdf } = require("../utils/receiptPdf.js");
const { formatBookingRef } = require("../utils/bookingPricing.js");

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

function getListingCapacity(listing) {
  return Math.max(1, Math.floor(Number(listing?.totalRooms) || 1));
}

function getPeakConcurrentBookings(overlappingBookings, rangeStart, rangeEnd) {
  const rangeStartMs = rangeStart.getTime();
  const rangeEndMs = rangeEnd.getTime();
  const events = [];

  for (const booking of overlappingBookings) {
    const start = parseUtcDateOnly(booking.checkIn);
    const end = parseUtcDateOnly(booking.checkOut);
    if (!start || !end) continue;
    const clampedStart = Math.max(start.getTime(), rangeStartMs);
    const clampedEnd = Math.min(end.getTime(), rangeEndMs);
    if (clampedEnd <= clampedStart) continue;
    events.push({ time: clampedStart, delta: 1 });
    events.push({ time: clampedEnd, delta: -1 });
  }

  // Process check-outs (-1) before check-ins (+1) on identical days for same-day turnover.
  events.sort((a, b) => a.time - b.time || a.delta - b.delta);

  let current = 0;
  let peak = 0;
  for (const event of events) {
    current += event.delta;
    if (current > peak) peak = current;
  }
  return peak;
}

function buildCapacitySegments(bookings, totalRooms) {
  const rooms = getListingCapacity({ totalRooms });
  const todayMs = getTodayUtc().getTime();
  const intervals = [];
  const boundarySet = new Set();

  for (const booking of bookings) {
    const rawStart = parseUtcDateOnly(booking.checkIn);
    const rawEnd = parseUtcDateOnly(booking.checkOut);
    if (!rawStart || !rawEnd || rawEnd <= rawStart) continue;
    const startMs = Math.max(rawStart.getTime(), todayMs);
    const endMs = rawEnd.getTime();
    if (endMs <= startMs) continue;
    intervals.push({
      startMs,
      endMs,
      confirmed: booking.status === "confirmed",
    });
    boundarySet.add(startMs);
    boundarySet.add(endMs);
  }

  if (!intervals.length) return [];

  const boundaries = [...boundarySet].sort((a, b) => a - b);
  const segments = [];

  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const segStart = boundaries[i];
    const segEnd = boundaries[i + 1];
    if (segEnd <= segStart) continue;

    let occupiedCount = 0;
    let confirmedCount = 0;
    for (const item of intervals) {
      if (item.startMs < segEnd && item.endMs > segStart) {
        occupiedCount += 1;
        if (item.confirmed) confirmedCount += 1;
      }
    }
    if (occupiedCount === 0) continue;

    const isSoldOut = occupiedCount >= rooms;
    const status = confirmedCount >= rooms || confirmedCount > 0 ? "confirmed" : "pending";
    const prev = segments[segments.length - 1];
    if (
      prev &&
      prev.endMs === segStart &&
      prev.occupiedCount === occupiedCount &&
      prev.isSoldOut === isSoldOut &&
      prev.status === status
    ) {
      prev.endMs = segEnd;
    } else {
      segments.push({
        startMs: segStart,
        endMs: segEnd,
        occupiedCount,
        isSoldOut,
        status,
      });
    }
  }

  return segments.map((seg) => {
    const startDate = new Date(seg.startMs);
    const endDate = new Date(seg.endMs);
    return {
      start: formatIsoUtcDate(startDate),
      end: formatIsoUtcDate(endDate),
      startLabel: formatDisplayUtcDate(startDate),
      endLabel: formatDisplayUtcDate(endDate),
      occupiedCount: seg.occupiedCount,
      totalRooms: rooms,
      remainingRooms: Math.max(0, rooms - seg.occupiedCount),
      isSoldOut: seg.isSoldOut,
      status: seg.status,
    };
  });
}

function canGuestCancelBooking(booking) {
  if (!booking) return false;
  const status = booking.status || "pending";
  if (status === "pending" || status === "requested") return true;
  if (status === "confirmed") {
    const checkInDate = parseUtcDateOnly(booking.checkIn);
    return Boolean(checkInDate && getTodayUtc() < checkInDate);
  }
  return false;
}

async function getListingAvailability(listingId, totalRooms = 1) {
  const rooms = getListingCapacity({ totalRooms });
  if (!mongoose.isValidObjectId(listingId)) {
    return { totalRooms: rooms, availabilityRanges: [], soldOutRanges: [] };
  }
  const bookings = await Booking.find({
    listing: listingId,
    status: { $nin: INACTIVE_BOOKING_STATUSES },
    checkOut: { $gt: getTodayUtc() },
  })
    .select("checkIn checkOut status")
    .sort({ checkIn: 1 })
    .lean();
  const availabilityRanges = buildCapacitySegments(bookings, rooms);
  return {
    totalRooms: rooms,
    availabilityRanges,
    soldOutRanges: availabilityRanges.filter((range) => range.isSoldOut),
  };
}

async function getUpcomingBookedRanges(listingId, totalRooms = 1) {
  const { soldOutRanges } = await getListingAvailability(listingId, totalRooms);
  return soldOutRanges;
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

async function getUserActiveBookingForListing(listingId, userId) {
  if (
    !userId ||
    !mongoose.isValidObjectId(listingId) ||
    !mongoose.isValidObjectId(userId)
  ) {
    return null;
  }
  return Booking.findOne({
    listing: listingId,
    guest: userId,
    status: { $nin: INACTIVE_BOOKING_STATUSES },
    checkOut: { $gt: getTodayUtc() },
  })
    .sort({ checkIn: 1, createdAt: -1 })
    .lean();
}

module.exports.INACTIVE_BOOKING_STATUSES = INACTIVE_BOOKING_STATUSES;
module.exports.parseUtcDateOnly = parseUtcDateOnly;
module.exports.getTodayUtc = getTodayUtc;
module.exports.getListingCapacity = getListingCapacity;
module.exports.getPeakConcurrentBookings = getPeakConcurrentBookings;
module.exports.getListingAvailability = getListingAvailability;
module.exports.getUpcomingBookedRanges = getUpcomingBookedRanges;
module.exports.getUserUpcomingBookedRanges = getUserUpcomingBookedRanges;
module.exports.getUserActiveBookingForListing = getUserActiveBookingForListing;
module.exports.canGuestCancelBooking = canGuestCancelBooking;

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

  const [availability, userBookedRanges] = await Promise.all([
    getListingAvailability(listing._id, listing.totalRooms),
    req.user ? getUserUpcomingBookedRanges(req.user._id) : Promise.resolve([]),
  ]);

  res.render("listings/booking.ejs", {
    listing,
    bookedRanges: availability.soldOutRanges,
    availabilityRanges: availability.availabilityRanges,
    totalRooms: availability.totalRooms,
    userBookedRanges,
    todayUtc: formatIsoUtcDate(getTodayUtc()),
  });
};

module.exports.renderHostBookings = async (req, res) => {
  const listings = await Listing.find({ owner: req.user._id })
    .select("_id title")
    .lean();
  const filterListingId = String(req.query?.listing || "").trim();
  const selectedListing =
    filterListingId && mongoose.isValidObjectId(filterListingId)
      ? listings.find((l) => String(l._id) === filterListingId) || null
      : null;

  const targetIds = selectedListing
    ? [selectedListing._id]
    : listings.map((listing) => listing._id);

  const bookings = targetIds.length
    ? await Booking.find({ listing: { $in: targetIds } })
        .populate("listing")
        .populate("guest")
        .sort({ createdAt: -1 })
    : [];

  res.render("users/host-bookings.ejs", {
    bookings,
    selectedListing,
    hostListingsCount: listings.length,
  });
};

function resolveHostBookingRedirect(req, booking) {
  const candidate = String(req.body?.redirectTo || "").trim();
  if (candidate === "/profile" || candidate === "/profile#tab-guest-bookings") {
    return candidate;
  }
  if (candidate === "/profile/listings") return "/profile/listings";
  if (candidate.startsWith("/profile/listings#") && !/\s/.test(candidate)) {
    return candidate;
  }
  if (candidate === "/host/bookings") return "/host/bookings";
  if (
    booking?.listing?._id &&
    candidate === `/host/bookings?listing=${booking.listing._id}`
  ) {
    return candidate;
  }
  const referrer = typeof req.get === "function" ? req.get("Referrer") || "" : "";
  if (referrer.includes("/profile/listings")) return "/profile/listings";
  return "/host/bookings";
}

async function processPaidBookingRefund(booking, reasonLabel) {
  if (!booking || booking.paymentStatus !== "paid") {
    return { refunded: false };
  }
  if (!booking.razorpayPaymentId) {
    throw new Error("Missing Razorpay payment ID for paid booking refund.");
  }

  const refund = await razorpayService.refundRazorpayPayment({
    paymentId: booking.razorpayPaymentId,
    amountInPaise: Math.round(Number(booking.totalAmount) * 100),
    notes: {
      bookingId: String(booking._id),
      reason: reasonLabel,
    },
  });

  booking.paymentStatus = "refunded";
  booking.refundId = refund?.id || `rfnd_${booking.razorpayPaymentId}`;
  booking.refundedAt = new Date();
  return { refunded: true, refundId: booking.refundId };
}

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

  const redirectTarget = resolveHostBookingRedirect(req, booking);

  if (!booking.listing.owner.equals(req.user._id)) {
    req.flash("error", "You can only manage bookings for your own listings.");
    return res.redirect(redirectTarget);
  }

  if (booking.status === "cancelled") {
    req.flash("error", "This booking was already cancelled by the guest.");
    return res.redirect(redirectTarget);
  }

  if (status === "confirmed") {
    const totalRooms = getListingCapacity(booking.listing);
    const overlappingConfirmed = await Booking.find({
      _id: { $ne: booking._id },
      listing: booking.listing._id,
      status: "confirmed",
      checkIn: { $lt: booking.checkOut },
      checkOut: { $gt: booking.checkIn },
    })
      .select("checkIn checkOut")
      .lean();

    const peakConfirmed = getPeakConcurrentBookings(
      overlappingConfirmed,
      parseUtcDateOnly(booking.checkIn),
      parseUtcDateOnly(booking.checkOut),
    );

    if (peakConfirmed >= totalRooms) {
      req.flash(
        "error",
        "Cannot confirm: all rooms are already confirmed for these dates.",
      );
      return res.redirect(redirectTarget);
    }
  }

  booking.status = status;
  if (status === "confirmed") {
    booking.confirmedAt = new Date();
  }
  let refundResult = { refunded: false };
  if (status === "declined" && booking.paymentStatus === "paid") {
    try {
      refundResult = await processPaidBookingRefund(
        booking,
        "Host declined booking",
      );
    } catch (err) {
      req.flash(
        "error",
        err?.error?.description ||
          err?.message ||
          "Could not process Razorpay refund for this paid booking.",
      );
      return res.redirect(redirectTarget);
    }
  }
  await booking.save();
  req.flash(
    "success",
    refundResult.refunded
      ? "Booking declined and payment refund initiated."
      : `Booking ${status === "confirmed" ? "confirmed" : "declined"}.`,
  );
  res.redirect(redirectTarget);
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

  const overlappingGuestBooking = await Booking.findOne({
    guest: req.user._id,
    status: { $nin: INACTIVE_BOOKING_STATUSES },
    checkIn: { $lt: endDate },
    checkOut: { $gt: startDate },
  }).select("_id checkIn checkOut status");

  if (overlappingGuestBooking) {
    req.flash(
      "error",
      "You already have an active booking during these dates.",
    );
    return res.redirect(`/listings/${id}/book`);
  }

  const totalRooms = getListingCapacity(listing);
  const overlappingListingBookings = await Booking.find({
    listing: listing._id,
    status: { $nin: INACTIVE_BOOKING_STATUSES },
    checkIn: { $lt: endDate },
    checkOut: { $gt: startDate },
  })
    .select("checkIn checkOut status")
    .lean();

  const overlappingBookingsCount = getPeakConcurrentBookings(
    overlappingListingBookings,
    startDate,
    endDate,
  );

  if (overlappingBookingsCount >= totalRooms) {
    req.flash(
      "error",
      "Sorry, all rooms for this property are fully booked for the selected dates.",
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
    canCancelBooking: isBookingGuest && canGuestCancelBooking(booking),
    razorpayConfigured: razorpayService.isRazorpayConfigured(),
  });
};

module.exports.createBookingPaymentOrder = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ ok: false, message: "Invalid booking link." });
  }

  const booking = await Booking.findById(id)
    .populate("listing", "title location country price")
    .populate("guest", "username email phone");

  if (!booking) {
    return res.status(404).json({ ok: false, message: "Booking not found." });
  }

  const guestId = booking.guest?._id || booking.guest;
  if (!guestId || !guestId.equals(req.user._id)) {
    return res.status(403).json({
      ok: false,
      message: "You can only pay for your own bookings.",
    });
  }

  if (booking.status === "cancelled" || booking.status === "declined") {
    return res.status(400).json({
      ok: false,
      message: "Cancelled or declined bookings cannot be paid.",
    });
  }

  if (booking.paymentStatus === "paid") {
    return res.status(409).json({
      ok: false,
      alreadyPaid: true,
      message: "This booking has already been paid.",
    });
  }

  if (booking.paymentStatus === "refunded") {
    return res.status(409).json({
      ok: false,
      message: "Refunded bookings cannot be paid again.",
    });
  }

  const amountInPaise = Math.round(Number(booking.totalAmount) * 100);
  if (!Number.isFinite(amountInPaise) || amountInPaise < 100) {
    return res.status(400).json({
      ok: false,
      message: "Invalid booking amount (minimum payable amount is INR 1 / 100 paise).",
    });
  }

  if (!razorpayService.isRazorpayConfigured()) {
    return res.status(503).json({
      ok: false,
      message:
        "Razorpay test API keys are not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
    });
  }

  let order;
  try {
    order = await razorpayService.createRazorpayOrder({
      amountInPaise,
      receipt: `sp_${formatBookingRef(booking._id)}`,
      notes: {
        bookingId: String(booking._id),
        listingId: String(booking.listing?._id || ""),
      },
    });
  } catch (err) {
    const statusCode = Number(err?.statusCode);
    const description =
      err?.error?.description ||
      err?.message ||
      "Unable to create Razorpay order.";
    if (statusCode === 401) {
      return res.status(401).json({
        ok: false,
        message: `Razorpay authentication failed: ${description}`,
      });
    }
    return res.status(500).json({
      ok: false,
      message: `Razorpay order creation failed: ${description}`,
    });
  }

  booking.razorpayOrderId = order.id;
  await booking.save();

  const { keyId } = razorpayService.getRazorpayCredentials();

  return res.json({
    ok: true,
    keyId,
    orderId: order.id,
    amount: order.amount,
    currency: order.currency || "INR",
    bookingId: String(booking._id),
    listingTitle: booking.listing?.title || "StayPoint Stay",
    prefill: {
      name: booking.guestName || booking.guest?.username || "",
      email: booking.guest?.email || booking.guestEmail || "",
      contact: booking.guestPhone || booking.guest?.phone || "",
    },
  });
};

module.exports.verifyBookingPayment = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ ok: false, message: "Invalid booking link." });
  }

  const {
    razorpay_order_id: orderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: signature,
  } = req.body || {};

  if (!orderId || !paymentId || !signature) {
    return res.status(400).json({
      ok: false,
      message: "Missing Razorpay payment verification parameters.",
    });
  }

  const booking = await Booking.findById(id);
  if (!booking) {
    return res.status(404).json({ ok: false, message: "Booking not found." });
  }

  const guestId = booking.guest?._id || booking.guest;
  if (!guestId || !guestId.equals(req.user._id)) {
    return res.status(403).json({
      ok: false,
      message: "You can only verify payment for your own booking.",
    });
  }

  if (booking.status === "cancelled" || booking.status === "declined") {
    return res.status(400).json({
      ok: false,
      message: "Payment cannot be applied to a cancelled or declined booking.",
    });
  }

  if (booking.paymentStatus === "paid") {
    if (booking.razorpayPaymentId === String(paymentId).trim()) {
      return res.json({
        ok: true,
        alreadyPaid: true,
        paymentStatus: "paid",
        paymentId: booking.razorpayPaymentId,
        receiptUrl: `/bookings/${booking._id}/receipt`,
      });
    }
    return res.status(409).json({
      ok: false,
      message: "Duplicate payment rejected: booking is already paid.",
    });
  }

  if (booking.paymentStatus === "refunded") {
    return res.status(409).json({
      ok: false,
      message: "Refunded bookings cannot be paid again.",
    });
  }

  if (!booking.razorpayOrderId || booking.razorpayOrderId !== String(orderId).trim()) {
    return res.status(400).json({
      ok: false,
      message: "Razorpay order does not match this booking.",
    });
  }

  const existingPaymentUsage = await Booking.findOne({
    _id: { $ne: booking._id },
    razorpayPaymentId: String(paymentId).trim(),
  }).select("_id");

  if (existingPaymentUsage) {
    return res.status(409).json({
      ok: false,
      message: "This Razorpay payment ID has already been applied to another booking.",
    });
  }

  const isSignatureValid = razorpayService.verifyRazorpaySignature({
    orderId: String(orderId).trim(),
    paymentId: String(paymentId).trim(),
    signature: String(signature).trim(),
  });

  if (!isSignatureValid) {
    await Booking.findByIdAndUpdate(booking._id, {
      $set: {
        lastPaymentFailure: {
          reason: "Invalid Razorpay payment signature.",
          code: "SIGNATURE_MISMATCH",
          orderId: String(orderId).trim(),
          paymentId: String(paymentId).trim(),
          failedAt: new Date(),
        },
      },
    });
    return res.status(400).json({
      ok: false,
      message: "Payment verification failed: invalid Razorpay signature.",
    });
  }

  // Atomically mark unpaid -> paid so concurrent verify requests cannot double-pay.
  const updatedBooking = await Booking.findOneAndUpdate(
    {
      _id: booking._id,
      paymentStatus: "unpaid",
      status: { $nin: ["cancelled", "declined"] },
    },
    {
      $set: {
        paymentStatus: "paid",
        razorpayOrderId: String(orderId).trim(),
        razorpayPaymentId: String(paymentId).trim(),
        razorpaySignature: String(signature).trim(),
        paidAt: new Date(),
      },
      $unset: { lastPaymentFailure: 1 },
    },
    { new: true },
  );

  if (!updatedBooking) {
    return res.status(409).json({
      ok: false,
      message: "Booking payment could not be completed (already paid or cancelled).",
    });
  }

  const emailResult = await mailerService.sendBookingConfirmationEmail(
    updatedBooking._id,
  );

  return res.json({
    ok: true,
    paymentStatus: "paid",
    paymentId: updatedBooking.razorpayPaymentId,
    receiptUrl: `/bookings/${updatedBooking._id}/receipt`,
    emailSent: Boolean(emailResult?.sent),
  });
};

module.exports.recordFailedPayment = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ ok: false, message: "Invalid booking link." });
  }

  const booking = await Booking.findById(id);
  if (!booking) {
    return res.status(404).json({ ok: false, message: "Booking not found." });
  }

  const guestId = booking.guest?._id || booking.guest;
  if (!guestId || !guestId.equals(req.user._id)) {
    return res.status(403).json({ ok: false, message: "Permission denied." });
  }

  if (booking.paymentStatus === "unpaid") {
    const { reason, code, orderId, paymentId } = req.body || {};
    booking.lastPaymentFailure = {
      reason: String(reason || "Payment was cancelled or failed.").slice(0, 240),
      code: String(code || "PAYMENT_FAILED").slice(0, 80),
      orderId: String(orderId || booking.razorpayOrderId || "").slice(0, 80),
      paymentId: String(paymentId || "").slice(0, 80),
      failedAt: new Date(),
    };
    await booking.save();
  }

  return res.json({
    ok: true,
    paymentStatus: booking.paymentStatus,
  });
};

module.exports.downloadBookingReceipt = async (req, res) => {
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
    req.flash("error", "You do not have permission to download that receipt.");
    return res.redirect("/bookings");
  }

  if (booking.paymentStatus === "unpaid") {
    req.flash(
      "error",
      "Payment receipt is available only after payment is completed.",
    );
    return res.redirect(`/bookings/${booking._id}`);
  }

  const pdfBuffer = await generatePaymentReceiptPdf(booking);
  const bookingRef = formatBookingRef(booking._id);

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="StayPoint-Receipt-${bookingRef}.pdf"`,
  );
  res.setHeader("Content-Length", pdfBuffer.length);
  return res.send(pdfBuffer);
};

function resolveCancelRedirectTarget(req, booking) {
  const candidate = String(req.body?.redirectTo || "").trim();
  if (candidate === "/profile" || candidate === "/profile#tab-trips") {
    return candidate;
  }
  if (candidate === "/bookings") return "/bookings";
  if (candidate === `/bookings/${booking._id}`) return `/bookings/${booking._id}`;
  if (booking.listing && candidate === `/listings/${booking.listing}`) {
    return `/listings/${booking.listing}`;
  }
  const referrer = typeof req.get === "function" ? req.get("Referrer") || "" : "";
  if (booking.listing && referrer.includes(`/listings/${booking.listing}`)) {
    return `/listings/${booking.listing}`;
  }
  if (referrer.includes(`/bookings/${booking._id}`)) {
    return `/bookings/${booking._id}`;
  }
  return "/bookings";
}

module.exports.cancelBooking = async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid booking link.");
    return res.redirect("/bookings");
  }

  const booking = await Booking.findById(id);
  if (!booking) {
    req.flash("error", "Booking not found.");
    return res.redirect("/bookings");
  }

  const guestId = booking.guest?._id || booking.guest;
  if (!guestId || !guestId.equals(req.user._id)) {
    req.flash("error", "You can only cancel your own bookings.");
    return res.redirect("/bookings");
  }

  const redirectTarget = resolveCancelRedirectTarget(req, booking);

  if (booking.status === "cancelled") {
    req.flash("error", "This booking has already been cancelled.");
    return res.redirect(redirectTarget);
  }

  if (booking.status === "declined") {
    req.flash("error", "Declined bookings cannot be cancelled.");
    return res.redirect(redirectTarget);
  }

  if (!canGuestCancelBooking(booking)) {
    req.flash(
      "error",
      "Confirmed bookings can only be cancelled before the check-in date.",
    );
    return res.redirect(redirectTarget);
  }

  let refundResult = { refunded: false };
  if (booking.paymentStatus === "paid") {
    try {
      refundResult = await processPaidBookingRefund(
        booking,
        "Guest cancelled booking",
      );
    } catch (err) {
      req.flash(
        "error",
        err?.error?.description ||
          err?.message ||
          "Unable to initiate refund for this paid booking right now.",
      );
      return res.redirect(redirectTarget);
    }
  }

  booking.status = "cancelled";
  await booking.save();

  req.flash(
    "success",
    refundResult.refunded
      ? "Your booking has been cancelled and your Razorpay refund has been initiated."
      : "Your booking has been cancelled.",
  );
  res.redirect(redirectTarget);
};
