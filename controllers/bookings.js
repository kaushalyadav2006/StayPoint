const mongoose = require("mongoose");
const Booking = require("../models/booking.js");
const Listing = require("../models/listing.js");
const User = require("../models/user.js");
const razorpayService = require("../utils/razorpay.js");
const mailerService = require("../utils/mailer.js");
const { generatePaymentReceiptPdf } = require("../utils/receiptPdf.js");
const {
  GUEST_CANCELLATION_FEE_INR,
  formatBookingRef,
} = require("../utils/bookingPricing.js");

const INACTIVE_BOOKING_STATUSES = [
  "awaiting_payment",
  "cancelled",
  "declined",
  "rejected",
];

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
  if (status === "awaiting_payment" || status === "pending" || status === "requested") {
    return true;
  }
  if (status === "confirmed") {
    const checkInDate = parseUtcDateOnly(booking.checkIn);
    return Boolean(checkInDate && getTodayUtc() <= checkInDate);
  }
  return false;
}

function canHostDeclineBooking(booking) {
  if (!booking) return false;
  const status = booking.status || "pending";
  return (
    (status === "pending" || status === "requested") &&
    booking.paymentStatus === "unpaid"
  );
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
module.exports.canHostDeclineBooking = canHostDeclineBooking;
module.exports.processPaidBookingRefund = processPaidBookingRefund;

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
    ? await Booking.find({
        listing: { $in: targetIds },
        status: { $ne: "awaiting_payment" },
      })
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

async function processPaidBookingRefund(
  booking,
  reasonLabel,
  { cancellationFee = 0 } = {},
) {
  if (!booking || booking.paymentStatus !== "paid") {
    return { refunded: false };
  }
  if (!booking.razorpayPaymentId) {
    throw new Error("Missing Razorpay payment ID for paid booking refund.");
  }

  const totalPaid = Math.max(0, Math.round(Number(booking.totalAmount) || 0));
  const appliedFee = Math.min(
    totalPaid,
    Math.max(0, Math.round(Number(cancellationFee) || 0)),
  );
  const refundAmount = Math.max(0, totalPaid - appliedFee);
  const amountInPaise = Math.round(refundAmount * 100);

  let refund = null;
  if (amountInPaise >= 100) {
    try {
      refund = await razorpayService.refundRazorpayPayment({
        paymentId: booking.razorpayPaymentId,
        amountInPaise,
        notes: {
          bookingId: String(booking._id),
          reason: reasonLabel,
          cancellationFee: String(appliedFee),
          refundAmount: String(refundAmount),
        },
      });
    } catch (err) {
      console.error("Razorpay refund failed:", {
        bookingId: String(booking._id),
        paymentId: booking.razorpayPaymentId,
        amountInPaise,
        cancellationFee: appliedFee,
        statusCode: err?.statusCode,
        error: err?.error || err?.message || err,
      });
      throw err;
    }
  }

  booking.paymentStatus = "refunded";
  booking.cancellationFee = appliedFee;
  booking.refundAmount = refundAmount;
  booking.refundId =
    amountInPaise >= 100
      ? refund?.id || `rfnd_${booking.razorpayPaymentId}`
      : undefined;
  booking.refundedAt = new Date();
  return {
    refunded: amountInPaise >= 100,
    refundId: booking.refundId || null,
    cancellationFee: appliedFee,
    refundAmount,
  };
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

  if (booking.status === "awaiting_payment") {
    req.flash(
      "error",
      "Payment has not been completed for this booking yet.",
    );
    return res.redirect(redirectTarget);
  }

  if (booking.status === "cancelled") {
    req.flash("error", "This booking was already cancelled by the guest.");
    return res.redirect(redirectTarget);
  }

  if (status === "declined" && !canHostDeclineBooking(booking)) {
    req.flash(
      "error",
      booking.paymentStatus === "paid"
        ? "Hosts cannot decline a booking after payment has been confirmed. The guest must cancel the booking."
        : "Only unpaid pending bookings can be declined.",
    );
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
  await booking.save();
  await mailerService.sendBookingStatusUpdateEmail(booking._id, {
    eventType: status,
  });
  req.flash("success", `Booking ${status === "confirmed" ? "confirmed" : "declined"}.`);
  res.redirect(redirectTarget);
};

async function validateBookingCreationInput({ listingId, userId, bookingPayload }) {
  const { guestName, guestEmail, guestPhone, checkIn, checkOut, guests } =
    bookingPayload || {};

  if (!mongoose.isValidObjectId(listingId)) {
    return {
      ok: false,
      statusCode: 400,
      message: "Invalid listing link.",
      redirectUrl: "/listings",
    };
  }

  const listing = await Listing.findById(listingId);
  if (!listing) {
    return {
      ok: false,
      statusCode: 404,
      message: "Listing you requested does not exist or was removed.",
      redirectUrl: "/listings",
    };
  }

  const ownerId = listing.owner?._id || listing.owner;
  if (ownerId && ownerId.equals(userId)) {
    return {
      ok: false,
      statusCode: 403,
      message: "You cannot book your own listing.",
      redirectUrl: `/listings/${listingId}`,
    };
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
    return {
      ok: false,
      statusCode: 400,
      message: "Choose valid future dates with check-out after check-in.",
      redirectUrl: `/listings/${listingId}/book`,
    };
  }

  const nightlyPrice = Number(listing.price);
  if (!Number.isFinite(nightlyPrice) || nightlyPrice <= 0) {
    return {
      ok: false,
      statusCode: 400,
      message: "This listing does not have a valid nightly rate for booking.",
      redirectUrl: `/listings/${listingId}/book`,
    };
  }

  const guestCount = Number(guests);
  if (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > 50) {
    return {
      ok: false,
      statusCode: 400,
      message: "Select between 1 and 50 guests.",
      redirectUrl: `/listings/${listingId}/book`,
    };
  }

  const overlappingGuestBooking = await Booking.findOne({
    guest: userId,
    status: { $nin: INACTIVE_BOOKING_STATUSES },
    checkIn: { $lt: endDate },
    checkOut: { $gt: startDate },
  }).select("_id checkIn checkOut status");

  if (overlappingGuestBooking) {
    return {
      ok: false,
      statusCode: 409,
      message: "You already have an active booking during these dates.",
      redirectUrl: `/listings/${listingId}/book`,
    };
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
    return {
      ok: false,
      statusCode: 409,
      message:
        "Sorry, all rooms for this property are fully booked for the selected dates.",
      redirectUrl: `/listings/${listingId}/book`,
    };
  }

  const nights = Math.round((endDate - startDate) / (1000 * 60 * 60 * 24));
  const subtotal = Math.round(nights * nightlyPrice);
  const totalAmount = subtotal + Math.round(subtotal * 0.18);

  return {
    ok: true,
    listing,
    data: {
      guestName: String(guestName || "").trim(),
      guestEmail: String(guestEmail || "").trim().toLowerCase(),
      guestPhone: String(guestPhone || "").trim(),
      checkIn: startDate,
      checkOut: endDate,
      guests: guestCount,
      totalAmount,
    },
  };
}

function prunePendingCheckouts(session) {
  if (!session || typeof session !== "object") return {};
  const map =
    session.pendingBookingCheckouts &&
    typeof session.pendingBookingCheckouts === "object"
      ? session.pendingBookingCheckouts
      : {};
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [key, item] of Object.entries(map)) {
    if (!item || Number(item.createdAt || 0) < cutoff) {
      delete map[key];
    }
  }
  session.pendingBookingCheckouts = map;
  return map;
}

module.exports.createPreBookingPaymentOrder = async (req, res) => {
  const { id } = req.params;
  const validation = await validateBookingCreationInput({
    listingId: id,
    userId: req.user._id,
    bookingPayload: req.body?.booking,
  });

  if (!validation.ok) {
    return res
      .status(validation.statusCode)
      .json({ ok: false, message: validation.message });
  }

  const { listing, data } = validation;
  const amountInPaise = Math.round(Number(data.totalAmount) * 100);
  if (!Number.isFinite(amountInPaise) || amountInPaise < 100) {
    return res.status(400).json({
      ok: false,
      message:
        "Invalid booking amount (minimum payable amount is INR 1 / 100 paise).",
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
      receipt: `sp_${formatBookingRef(listing._id)}_${String(Date.now()).slice(-6)}`,
      notes: {
        listingId: String(listing._id),
        guestId: String(req.user._id),
        checkIn: formatIsoUtcDate(data.checkIn),
        checkOut: formatIsoUtcDate(data.checkOut),
        guests: String(data.guests),
        totalAmount: String(data.totalAmount),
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

  const pendingMap = prunePendingCheckouts(req.session);
  pendingMap[order.id] = {
    listingId: String(listing._id),
    guestId: String(req.user._id),
    guestName: data.guestName,
    guestEmail: data.guestEmail,
    guestPhone: data.guestPhone,
    checkIn: formatIsoUtcDate(data.checkIn),
    checkOut: formatIsoUtcDate(data.checkOut),
    guests: data.guests,
    totalAmount: data.totalAmount,
    createdAt: Date.now(),
  };

  const { keyId } = razorpayService.getRazorpayCredentials();

  return res.json({
    ok: true,
    keyId,
    orderId: order.id,
    amount: order.amount,
    currency: order.currency || "INR",
    listingTitle: listing.title || "StayPoint Stay",
    prefill: {
      name: data.guestName || req.user?.username || "",
      email: req.user?.email || data.guestEmail || "",
      contact: data.guestPhone || req.user?.phone || "",
    },
  });
};

module.exports.verifyPreBookingPayment = async (req, res) => {
  const { id } = req.params;
  const {
    razorpay_order_id: rawOrderId,
    razorpay_payment_id: rawPaymentId,
    razorpay_signature: rawSignature,
  } = req.body || {};

  const orderId = String(rawOrderId || "").trim();
  const paymentId = String(rawPaymentId || "").trim();
  const signature = String(rawSignature || "").trim();

  if (!orderId || !paymentId || !signature) {
    return res.status(400).json({
      ok: false,
      message: "Missing Razorpay payment verification parameters.",
    });
  }

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ ok: false, message: "Invalid listing link." });
  }

  const existingPaidBooking = await Booking.findOne({
    razorpayOrderId: orderId,
    razorpayPaymentId: paymentId,
  }).select("_id guest");

  if (existingPaidBooking) {
    const existingGuestId = existingPaidBooking.guest?._id || existingPaidBooking.guest;
    if (!existingGuestId || !existingGuestId.equals(req.user._id)) {
      return res.status(409).json({
        ok: false,
        message: "This Razorpay payment has already been applied to another booking.",
      });
    }
    return res.json({
      ok: true,
      alreadyPaid: true,
      paymentStatus: "paid",
      paymentId,
      bookingId: String(existingPaidBooking._id),
      receiptUrl: `/bookings/${existingPaidBooking._id}/receipt`,
      redirectUrl: `/bookings/${existingPaidBooking._id}`,
    });
  }

  const existingPaymentUsage = await Booking.findOne({
    razorpayPaymentId: paymentId,
  }).select("_id");

  if (existingPaymentUsage) {
    return res.status(409).json({
      ok: false,
      message: "This Razorpay payment ID has already been applied to another booking.",
    });
  }

  const pendingMap = prunePendingCheckouts(req.session);
  const draft = pendingMap[orderId];
  if (
    !draft ||
    draft.listingId !== String(id) ||
    draft.guestId !== String(req.user._id)
  ) {
    return res.status(400).json({
      ok: false,
      message: "Checkout session expired or does not match this listing.",
    });
  }

  const isSignatureValid = razorpayService.verifyRazorpaySignature({
    orderId,
    paymentId,
    signature,
  });

  if (!isSignatureValid) {
    return res.status(400).json({
      ok: false,
      message: "Payment verification failed: invalid Razorpay signature.",
    });
  }

  // Re-check room capacity and guest overlap atomically right before creating the request.
  const revalidation = await validateBookingCreationInput({
    listingId: id,
    userId: req.user._id,
    bookingPayload: draft,
  });

  if (!revalidation.ok) {
    try {
      await razorpayService.refundRazorpayPayment({
        paymentId,
        amountInPaise: Math.round(Number(draft.totalAmount) * 100),
        notes: {
          listingId: String(id),
          reason: "Dates became unavailable before payment confirmation",
        },
      });
      delete pendingMap[orderId];
      return res.status(409).json({
        ok: false,
        message: `${revalidation.message} Your Razorpay payment has been automatically refunded.`,
      });
    } catch (refundErr) {
      console.error("Concurrent conflict refund failed:", refundErr);
      return res.status(409).json({
        ok: false,
        message: `${revalidation.message} Please contact support with Payment ID ${paymentId} for a refund.`,
      });
    }
  }

  const { listing, data } = revalidation;
  const createdBooking = await Booking.create({
    listing: listing._id,
    guest: req.user._id,
    guestName: data.guestName,
    guestEmail: data.guestEmail,
    guestPhone: data.guestPhone,
    checkIn: data.checkIn,
    checkOut: data.checkOut,
    guests: data.guests,
    totalAmount: data.totalAmount,
    status: "pending",
    paymentStatus: "paid",
    razorpayOrderId: orderId,
    razorpayPaymentId: paymentId,
    razorpaySignature: signature,
    paidAt: new Date(),
  });

  delete pendingMap[orderId];

  const [emailResult] = await Promise.all([
    mailerService.sendBookingConfirmationEmail(createdBooking._id),
    mailerService.sendHostNewBookingEmail(createdBooking._id),
  ]);

  req.flash(
    "success",
    `Payment confirmed and booking request sent for ${listing.title}!`,
  );

  return res.json({
    ok: true,
    paymentStatus: "paid",
    paymentId,
    bookingId: String(createdBooking._id),
    receiptUrl: `/bookings/${createdBooking._id}/receipt`,
    redirectUrl: `/bookings/${createdBooking._id}`,
    emailSent: Boolean(emailResult?.sent),
  });
};

module.exports.recordPreBookingPaymentFailure = async (req, res) => {
  const { orderId } = req.body || {};
  // Keep draft intact if user dismissed/failed so they can retry, or acknowledge telemetry cleanly.
  if (orderId && req.session?.pendingBookingCheckouts?.[orderId]) {
    req.session.pendingBookingCheckouts[orderId].lastFailureAt = Date.now();
  }
  return res.json({ ok: true });
};

module.exports.createBooking = async (req, res) => {
  const { id } = req.params;
  const validation = await validateBookingCreationInput({
    listingId: id,
    userId: req.user._id,
    bookingPayload: req.body?.booking,
  });

  if (!validation.ok) {
    req.flash("error", validation.message);
    return res.redirect(validation.redirectUrl);
  }

  const { listing, data } = validation;
  const createdBooking = await Booking.create({
    listing: listing._id,
    guest: req.user._id,
    guestName: data.guestName,
    guestEmail: data.guestEmail,
    guestPhone: data.guestPhone,
    checkIn: data.checkIn,
    checkOut: data.checkOut,
    guests: data.guests,
    totalAmount: data.totalAmount,
    status: "awaiting_payment",
    paymentStatus: "unpaid",
  });

  req.flash(
    "success",
    `Complete payment to send your booking request for ${listing.title} to the host.`,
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
  // If the booking was awaiting payment, promote it to "pending" so it reaches the host now.
  const nextStatus =
    booking.status === "awaiting_payment" ? "pending" : booking.status;
  const updatedBooking = await Booking.findOneAndUpdate(
    {
      _id: booking._id,
      paymentStatus: "unpaid",
      status: { $nin: ["cancelled", "declined"] },
    },
    {
      $set: {
        status: nextStatus,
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

  const [emailResult] = await Promise.all([
    mailerService.sendBookingConfirmationEmail(updatedBooking._id),
    mailerService.sendHostNewBookingEmail(updatedBooking._id),
  ]);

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

module.exports.handleRazorpayWebhook = async (req, res) => {
  const webhookSecret = razorpayService.getRazorpayWebhookSecret();
  if (!webhookSecret) {
    return res.status(503).json({
      ok: false,
      message: "RAZORPAY_WEBHOOK_SECRET is not configured.",
    });
  }

  const signature =
    typeof req.get === "function"
      ? String(req.get("x-razorpay-signature") || "").trim()
      : String(req.headers?.["x-razorpay-signature"] || "").trim();

  const rawBody = Buffer.isBuffer(req.body)
    ? req.body
    : req.rawBody !== undefined
      ? req.rawBody
      : typeof req.body === "string"
        ? req.body
        : JSON.stringify(req.body || {});

  if (
    !signature ||
    !razorpayService.verifyRazorpayWebhookSignature(
      rawBody,
      signature,
      webhookSecret,
    )
  ) {
    return res.status(400).json({
      ok: false,
      message: "Invalid Razorpay webhook signature.",
    });
  }

  let eventPayload;
  try {
    eventPayload = Buffer.isBuffer(req.body)
      ? JSON.parse(req.body.toString("utf8"))
      : typeof req.body === "string"
        ? JSON.parse(req.body)
        : req.body;
  } catch {
    return res.status(400).json({ ok: false, message: "Invalid webhook JSON." });
  }

  const eventName = String(eventPayload?.event || "").trim();
  const payload = eventPayload?.payload || {};

  if (eventName === "payment.captured" || eventName === "order.paid") {
    const paymentEntity = payload.payment?.entity || {};
    const orderEntity = payload.order?.entity || {};
    const orderId = String(paymentEntity.order_id || orderEntity.id || "").trim();
    const paymentId = String(paymentEntity.id || "").trim();
    const notes = {
      ...(orderEntity.notes || {}),
      ...(paymentEntity.notes || {}),
    };

    if (!paymentId) {
      return res.json({ ok: true, ignored: true, reason: "missing-payment-id" });
    }

    let booking = orderId
      ? await Booking.findOne({ razorpayOrderId: orderId })
      : null;
    if (!booking && notes.bookingId && mongoose.isValidObjectId(notes.bookingId)) {
      booking = await Booking.findById(notes.bookingId);
    }

    if (booking) {
      if (booking.paymentStatus === "unpaid" && !["cancelled", "declined"].includes(booking.status)) {
        const nextStatus =
          booking.status === "awaiting_payment" ? "pending" : booking.status;
        const reconciled = await Booking.findOneAndUpdate(
          {
            _id: booking._id,
            paymentStatus: "unpaid",
            status: { $nin: ["cancelled", "declined"] },
          },
          {
            $set: {
              status: nextStatus,
              paymentStatus: "paid",
              razorpayOrderId: orderId || booking.razorpayOrderId,
              razorpayPaymentId: paymentId,
              paidAt: new Date(),
            },
            $unset: { lastPaymentFailure: 1 },
          },
          { new: true },
        );
        if (reconciled) {
          await Promise.allSettled([
            mailerService.sendBookingConfirmationEmail(reconciled._id),
            mailerService.sendHostNewBookingEmail(reconciled._id),
          ]);
        }
      }
      return res.json({ ok: true, reconciled: true, event: eventName });
    }

    // Reconcile pay-first pre-booking checkout if user closed tab before /payment/verify.
    if (
      notes.listingId &&
      notes.guestId &&
      notes.checkIn &&
      notes.checkOut &&
      mongoose.isValidObjectId(notes.listingId) &&
      mongoose.isValidObjectId(notes.guestId)
    ) {
      const existingPayment = await Booking.findOne({ razorpayPaymentId: paymentId }).select("_id");
      if (existingPayment) {
        return res.json({ ok: true, alreadyReconciled: true, event: eventName });
      }
      const [guestUser, check] = await Promise.all([
        User.findById(notes.guestId).select("username email phone").lean(),
        validateBookingCreationInput({
          listingId: notes.listingId,
          userId: new mongoose.Types.ObjectId(notes.guestId),
          bookingPayload: {
            guestName: guestUserFallbackName(paymentEntity),
            guestEmail: paymentEntity.email || "",
            guestPhone: normalizeWebhookPhone(paymentEntity.contact),
            checkIn: notes.checkIn,
            checkOut: notes.checkOut,
            guests: notes.guests || "1",
          },
        }),
      ]);

      if (guestUser && check.ok) {
        const created = await Booking.create({
          listing: check.listing._id,
          guest: guestUser._id,
          guestName: guestUser.username || check.data.guestName || "Guest",
          guestEmail: (guestUser.email || check.data.guestEmail || "").toLowerCase(),
          guestPhone: guestUser.phone || check.data.guestPhone || "0000000000",
          checkIn: check.data.checkIn,
          checkOut: check.data.checkOut,
          guests: check.data.guests,
          totalAmount: check.data.totalAmount,
          status: "pending",
          paymentStatus: "paid",
          razorpayOrderId: orderId || undefined,
          razorpayPaymentId: paymentId,
          paidAt: new Date(),
        });
        await Promise.allSettled([
          mailerService.sendBookingConfirmationEmail(created._id),
          mailerService.sendHostNewBookingEmail(created._id),
        ]);
        return res.json({ ok: true, reconciled: true, bookingId: String(created._id), event: eventName });
      }
    }

    return res.json({ ok: true, received: true, event: eventName });
  }

  if (eventName === "refund.processed" || eventName === "refund.created") {
    const refundEntity = payload.refund?.entity || {};
    const paymentId = String(refundEntity.payment_id || "").trim();
    const refundId = String(refundEntity.id || "").trim();
    const refundAmountInr = Math.max(
      0,
      Math.round(Number(refundEntity.amount || 0) / 100),
    );

    if (!paymentId) {
      return res.json({ ok: true, ignored: true, reason: "missing-payment-id" });
    }

    const booking = await Booking.findOne({ razorpayPaymentId: paymentId });
    if (booking && booking.paymentStatus !== "refunded") {
      booking.paymentStatus = "refunded";
      if (refundId) booking.refundId = refundId;
      if (refundAmountInr > 0) {
        booking.refundAmount = refundAmountInr;
        booking.cancellationFee = Math.max(
          0,
          Math.round(Number(booking.totalAmount || 0) - refundAmountInr),
        );
      }
      booking.refundedAt = booking.refundedAt || new Date();
      if (["awaiting_payment", "pending", "requested"].includes(booking.status)) {
        booking.status = "cancelled";
      }
      await booking.save();
    }
    return res.json({ ok: true, reconciled: true, event: eventName });
  }

  return res.json({ ok: true, received: true, event: eventName });
};

function normalizeWebhookPhone(contact) {
  const digits = String(contact || "").replace(/\D/g, "");
  if (digits.length >= 10) return digits.slice(-10);
  return "0000000000";
}

function guestUserFallbackName(paymentEntity) {
  const email = String(paymentEntity?.email || "").trim();
  if (email.includes("@")) return email.split("@")[0];
  return "Guest";
}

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
  const filePrefix =
    booking.paymentStatus === "refunded"
      ? "StayPoint-Cancellation-Refund"
      : "StayPoint-Receipt";

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${filePrefix}-${bookingRef}.pdf"`,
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

  if (booking.status === "awaiting_payment") {
    req.flash(
      "error",
      "Payment has not been completed for this booking yet.",
    );
    return res.redirect(redirectTarget);
  }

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
      "Confirmed bookings can only be cancelled on or before the check-in date.",
    );
    return res.redirect(redirectTarget);
  }

  let refundResult = { refunded: false };
  if (booking.paymentStatus === "paid") {
    try {
      refundResult = await processPaidBookingRefund(
        booking,
        "Guest cancelled booking",
        { cancellationFee: GUEST_CANCELLATION_FEE_INR },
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
  await mailerService.sendBookingStatusUpdateEmail(booking._id, {
    eventType: "cancelled",
  });

  let successMessage = "Your booking has been cancelled.";
  if (booking.paymentStatus === "refunded") {
    if (refundResult.refundAmount > 0) {
      successMessage =
        refundResult.cancellationFee > 0
          ? `Your booking has been cancelled. After deducting the ₹${refundResult.cancellationFee.toLocaleString("en-IN")} cancellation charge, a refund of ₹${refundResult.refundAmount.toLocaleString("en-IN")} has been initiated.`
          : `Your booking has been cancelled and a refund of ₹${refundResult.refundAmount.toLocaleString("en-IN")} has been initiated.`;
    } else {
      successMessage = `Your booking has been cancelled. No refundable amount remained after the ₹${refundResult.cancellationFee.toLocaleString("en-IN")} cancellation charge.`;
    }
  }

  req.flash("success", successMessage);
  res.redirect(redirectTarget);
};
