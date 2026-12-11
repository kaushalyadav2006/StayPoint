const mongoose = require("mongoose");
const Booking = require("../models/booking.js");
const Listing = require("../models/listing.js");
const User = require("../models/user.js");
const razorpayService = require("../utils/razorpay.js");
const mailerService = require("../utils/mailer.js");
const { generatePaymentReceiptPdf } = require("../utils/receiptPdf.js");
const {
  computeGuestCancellationDetails,
  formatBookingRef,
} = require("../utils/bookingPricing.js");

const INACTIVE_BOOKING_STATUSES = [
  "awaiting_payment",
  "cancelled",
  "declined",
  "rejected",
];
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_10_DIGIT_REGEX = /^\d{10}$/;
const GUEST_GENDERS = new Set([
  "male",
  "female",
  "prefer-not-to-say",
]);

function normalizeBookingGuestNames({ guestName, guestNames } = {}, guestCount) {
  const submittedNames =
    guestNames === undefined || guestNames === null
      ? [guestName]
      : Array.isArray(guestNames)
        ? guestNames
        : [guestNames];

  if (
    submittedNames.length !== guestCount ||
    submittedNames.some((name) => typeof name !== "string")
  ) {
    return null;
  }

  const names = submittedNames.map((name) => name.trim());
  return names.every((name) => name.length >= 2 && name.length <= 80)
    ? names
    : null;
}

function normalizeBookingGuestDetails(
  { guestName, guestNames, guestAges, guestGenders } = {},
  guestCount,
) {
  const names = normalizeBookingGuestNames({ guestName, guestNames }, guestCount);
  const ages = Array.isArray(guestAges)
    ? guestAges
    : guestAges === undefined || guestAges === null
      ? []
      : [guestAges];
  const genders = Array.isArray(guestGenders)
    ? guestGenders
    : guestGenders === undefined || guestGenders === null
      ? []
      : [guestGenders];

  if (
    !names ||
    ages.length !== guestCount ||
    genders.length !== guestCount
  ) {
    return null;
  }

  const details = [];
  for (let index = 0; index < guestCount; index += 1) {
    const rawAge = ages[index];
    const age =
      typeof rawAge === "number"
        ? rawAge
        : typeof rawAge === "string" && rawAge.trim()
          ? Number(rawAge)
          : NaN;
    const gender =
      typeof genders[index] === "string"
        ? genders[index].trim().toLowerCase()
        : "";
    if (
      !Number.isInteger(age) ||
      age < 0 ||
      age > 120 ||
      !GUEST_GENDERS.has(gender)
    ) {
      return null;
    }
    details.push({ name: names[index], age, gender });
  }

  return details;
}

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

function hasAvailableRoomCapacity(overlappingBookings, totalRooms, startDate, endDate) {
  return (
    getPeakConcurrentBookings(overlappingBookings, startDate, endDate) <
    getListingCapacity({ totalRooms })
  );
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

async function checkBookingAvailability({
  listing,
  guestId,
  checkIn,
  checkOut,
  excludeBookingId,
}) {
  const startDate = parseUtcDateOnly(checkIn);
  const endDate = parseUtcDateOnly(checkOut);
  if (!listing || !startDate || !endDate || endDate <= startDate) {
    return { available: false, reason: "invalid-booking" };
  }

  const overlapQuery = {
    status: { $nin: INACTIVE_BOOKING_STATUSES },
    checkIn: { $lt: endDate },
    checkOut: { $gt: startDate },
  };
  if (excludeBookingId) overlapQuery._id = { $ne: excludeBookingId };

  const [guestConflict, overlappingBookings] = await Promise.all([
    Booking.findOne({ ...overlapQuery, guest: guestId }).select("_id"),
    Booking.find({
      ...overlapQuery,
      listing: listing._id,
    })
      .select("checkIn checkOut")
      .lean(),
  ]);
  if (guestConflict) {
    return { available: false, reason: "guest-overlap" };
  }

  const available = hasAvailableRoomCapacity(
    overlappingBookings,
    listing.totalRooms,
    startDate,
    endDate,
  );
  return {
    available,
    reason: available ? null : "no-capacity",
  };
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
module.exports.normalizeBookingGuestNames = normalizeBookingGuestNames;
module.exports.normalizeBookingGuestDetails = normalizeBookingGuestDetails;
module.exports.parseUtcDateOnly = parseUtcDateOnly;
module.exports.getTodayUtc = getTodayUtc;
module.exports.getListingCapacity = getListingCapacity;
module.exports.getPeakConcurrentBookings = getPeakConcurrentBookings;
module.exports.hasAvailableRoomCapacity = hasAvailableRoomCapacity;
module.exports.getListingAvailability = getListingAvailability;
module.exports.getUpcomingBookedRanges = getUpcomingBookedRanges;
module.exports.getUserUpcomingBookedRanges = getUserUpcomingBookedRanges;
module.exports.getUserActiveBookingForListing = getUserActiveBookingForListing;
module.exports.canGuestCancelBooking = canGuestCancelBooking;
module.exports.canHostDeclineBooking = canHostDeclineBooking;
module.exports.processPaidBookingRefund = processPaidBookingRefund;
module.exports.notifyPaidBookingOutcome = notifyPaidBookingOutcome;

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

  const requestedStatus = String(req.query?.status || "");
  const statusFilter =
    requestedStatus === "pending" || requestedStatus === "confirmed"
      ? requestedStatus
      : null;
  const bookingQuery = {
    listing: { $in: targetIds },
    status: statusFilter === "pending"
      ? { $in: ["pending", "requested"] }
      : statusFilter === "confirmed"
        ? "confirmed"
        : { $ne: "awaiting_payment" },
  };

  const bookings = targetIds.length
    ? await Booking.find(bookingQuery)
        .populate("listing")
        .populate("guest")
        .sort({ createdAt: -1 })
    : [];

  res.render("users/host-bookings.ejs", {
    bookings,
    selectedListing,
    statusFilter,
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
  if (/^\/host\/bookings\?status=(pending|confirmed)$/.test(candidate)) {
    return candidate;
  }
  if (booking?.listing?._id) {
    const listingTarget = `/host/bookings?listing=${booking.listing._id}`;
    if (
      candidate === listingTarget ||
      candidate === `${listingTarget}&status=pending` ||
      candidate === `${listingTarget}&status=confirmed`
    ) {
      return candidate;
    }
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

async function claimPaidBookingRefund(bookingId, allowedStatuses) {
  const staleLockTime = new Date(Date.now() - 10 * 60 * 1000);
  return Booking.findOneAndUpdate(
    {
      _id: bookingId,
      status: { $in: allowedStatuses },
      paymentStatus: "paid",
      $or: [
        { refundPendingAt: { $exists: false } },
        { refundPendingAt: { $lt: staleLockTime } },
      ],
    },
    { $set: { refundPendingAt: new Date() } },
    { new: true },
  );
}

async function finalizePaidBooking(booking) {
  const currentBooking = await Booking.findById(booking._id);
  if (!currentBooking) {
    throw new Error("Booking not found while finalizing payment.");
  }
  if (currentBooking.status === "confirmed") {
    return { confirmed: true, refunded: false, notify: false };
  }
  if (
    currentBooking.status === "cancelled" &&
    currentBooking.paymentStatus === "refunded"
  ) {
    return { confirmed: false, refunded: true, notify: false };
  }
  if (
    currentBooking.status !== "pending" ||
    currentBooking.paymentStatus !== "paid"
  ) {
    throw new Error("Booking is not ready for payment finalization.");
  }

  const listingId = currentBooking.listing?._id || currentBooking.listing;
  const listing = await Listing.findById(listingId);
  const availability = await checkBookingAvailability({
    listing,
    guestId: currentBooking.guest?._id || currentBooking.guest,
    checkIn: currentBooking.checkIn,
    checkOut: currentBooking.checkOut,
    excludeBookingId: currentBooking._id,
  });

  if (availability.available) {
    const confirmedAt = currentBooking.confirmedAt || new Date();
    const confirmedBooking = await Booking.findOneAndUpdate(
      {
        _id: currentBooking._id,
        status: "pending",
        paymentStatus: "paid",
        refundPendingAt: { $exists: false },
      },
      {
        $set: { status: "confirmed", confirmedAt },
        $unset: { refundPendingAt: 1 },
      },
      { new: true },
    );
    if (confirmedBooking) {
      return { confirmed: true, refunded: false, notify: true };
    }
    const latestBooking = await Booking.findById(currentBooking._id);
    if (latestBooking?.status === "confirmed") {
      return { confirmed: true, refunded: false, notify: false };
    }
    if (
      latestBooking?.status === "cancelled" &&
      latestBooking.paymentStatus === "refunded"
    ) {
      return { confirmed: false, refunded: true, notify: false };
    }
    return { confirmed: false, refunded: false, processing: true, notify: false };
  }

  const refundClaim = await claimPaidBookingRefund(currentBooking._id, [
    "pending",
  ]);
  if (!refundClaim) {
    const latestBooking = await Booking.findById(currentBooking._id);
    if (
      latestBooking?.status === "cancelled" &&
      latestBooking.paymentStatus === "refunded"
    ) {
      return { confirmed: false, refunded: true, notify: false };
    }
    if (latestBooking?.status === "confirmed") {
      return { confirmed: true, refunded: false, notify: false };
    }
    return { confirmed: false, refunded: false, processing: true, notify: false };
  }

  await processPaidBookingRefund(
    refundClaim,
    "No rooms available after payment",
  );
  refundClaim.status = "cancelled";
  refundClaim.set("refundPendingAt", undefined);
  await refundClaim.save();
  return { confirmed: false, refunded: true, notify: true };
}

async function notifyPaidBookingOutcome(booking, outcome) {
  if (outcome.processing) return null;
  if (outcome.confirmed) {
    return Promise.all([
      mailerService.sendBookingConfirmationEmail(booking._id),
      mailerService.sendHostNewBookingEmail(booking._id),
    ]);
  }
  if (!outcome.notify) return null;
  return mailerService.sendBookingStatusUpdateEmail(booking._id, {
    eventType: "cancelled",
  });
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

  if (status === "confirmed" && booking.paymentStatus === "paid") {
    req.flash("error", "Paid bookings are confirmed automatically when rooms are available.");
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
      status: { $nin: INACTIVE_BOOKING_STATUSES },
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
  const {
    guestName,
    guestNames,
    guestAges,
    guestGenders,
    guestEmail,
    guestPhone,
    checkIn,
    checkOut,
    guests,
  } = bookingPayload || {};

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
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }

  const nightlyPrice = Number(listing.price);
  if (!Number.isFinite(nightlyPrice) || nightlyPrice <= 0) {
    return {
      ok: false,
      statusCode: 400,
      message: "This listing does not have a valid nightly rate for booking.",
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }

  const guestCount = Number(guests);
  if (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > 50) {
    return {
      ok: false,
      statusCode: 400,
      message: "Select between 1 and 50 guests.",
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }

  const normalizedGuestNames = normalizeBookingGuestNames(
    { guestName, guestNames },
    guestCount,
  );
  if (!normalizedGuestNames) {
    return {
      ok: false,
      statusCode: 400,
      message: "Enter the full name of every guest.",
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }

  const normalizedGuestDetails = normalizeBookingGuestDetails(
    {
      guestNames: normalizedGuestNames,
      guestAges,
      guestGenders,
    },
    guestCount,
  );
  if (!normalizedGuestDetails) {
    return {
      ok: false,
      statusCode: 400,
      message: "Enter an age from 0 to 120 and select a gender for every guest.",
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }

  const normalizedGuestEmail = String(guestEmail || "").trim().toLowerCase();
  if (!EMAIL_REGEX.test(normalizedGuestEmail)) {
    return {
      ok: false,
      statusCode: 400,
      message: "Enter a valid email address.",
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }

  const normalizedGuestPhone = String(guestPhone || "").trim();
  if (!PHONE_10_DIGIT_REGEX.test(normalizedGuestPhone)) {
    return {
      ok: false,
      statusCode: 400,
      message: "Enter a valid 10-digit phone number.",
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }

  const nights = Math.round((endDate - startDate) / (1000 * 60 * 60 * 24));
  const subtotal = Math.round(nights * nightlyPrice);
  const totalAmount = subtotal + Math.round(subtotal * 0.18);
  const data = {
    guestName: normalizedGuestDetails[0].name,
    guestNames: normalizedGuestDetails.map(({ name }) => name),
    guestDetails: normalizedGuestDetails,
    guestEmail: normalizedGuestEmail,
    guestPhone: normalizedGuestPhone,
    checkIn: startDate,
    checkOut: endDate,
    guests: guestCount,
    totalAmount,
  };
  const availability = await checkBookingAvailability({
    listing,
    guestId: userId,
    checkIn: startDate,
    checkOut: endDate,
  });

  if (!availability.available) {
    return {
      ok: false,
      statusCode: 409,
      message:
        availability.reason === "guest-overlap"
          ? "You already have an active booking during these dates."
          : "Sorry, all rooms for this property are fully booked for the selected dates.",
      redirectUrl: `/listings/${listingId}#booking`,
      listing,
      data,
    };
  }

  return {
    ok: true,
    listing,
    data,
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

  await Booking.create({
    listing: listing._id,
    guest: req.user._id,
    guestName: data.guestName,
    guestNames: data.guestNames,
    guestDetails: data.guestDetails,
    guestEmail: data.guestEmail,
    guestPhone: data.guestPhone,
    checkIn: data.checkIn,
    checkOut: data.checkOut,
    guests: data.guests,
    totalAmount: data.totalAmount,
    status: "awaiting_payment",
    paymentStatus: "unpaid",
    razorpayOrderId: order.id,
  });

  const pendingMap = prunePendingCheckouts(req.session);
  pendingMap[order.id] = {
    listingId: String(listing._id),
    guestId: String(req.user._id),
    guestName: data.guestName,
    guestNames: data.guestNames,
    guestAges: data.guestDetails.map(({ age }) => age),
    guestGenders: data.guestDetails.map(({ gender }) => gender),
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
  }).select("_id guest status paymentStatus");

  if (existingPaidBooking) {
    const existingGuestId = existingPaidBooking.guest?._id || existingPaidBooking.guest;
    if (!existingGuestId || !existingGuestId.equals(req.user._id)) {
      return res.status(409).json({
        ok: false,
        message: "This Razorpay payment has already been applied to another booking.",
      });
    }
    if (
      existingPaidBooking.paymentStatus === "paid" &&
      existingPaidBooking.status === "pending"
    ) {
      const booking = await Booking.findById(existingPaidBooking._id);
      let outcome;
      try {
        outcome = await finalizePaidBooking(booking);
      } catch (err) {
        console.error("Unable to finalize pre-booking payment:", {
          bookingId: String(booking._id),
          paymentId,
          error: err?.error || err?.message || err,
        });
        return res.status(502).json({
          ok: false,
          paymentStatus: "paid",
          message: `Payment succeeded but booking confirmation or refund could not be completed. Contact support with Payment ID ${paymentId}.`,
        });
      }
      await notifyPaidBookingOutcome(booking, outcome);
      return res.json({
        ok: true,
        status: outcome.processing
          ? "pending"
          : outcome.confirmed
            ? "confirmed"
            : "cancelled",
        paymentStatus: outcome.processing
          ? "paid"
          : outcome.confirmed
            ? "paid"
            : "refunded",
        paymentId,
        bookingId: String(booking._id),
        receiptUrl: `/bookings/${booking._id}/receipt`,
        redirectUrl: `/bookings/${booking._id}`,
      });
    }
    if (
      existingPaidBooking.paymentStatus === "paid" &&
      existingPaidBooking.status === "confirmed"
    ) {
      await notifyPaidBookingOutcome(existingPaidBooking, {
        confirmed: true,
        notify: false,
      });
    }
    return res.json({
      ok: true,
      alreadyPaid: true,
      status: existingPaidBooking.status,
      paymentStatus: existingPaidBooking.paymentStatus,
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

  // Re-check room capacity and guest overlap immediately before creating the paid booking.
  const revalidation = await validateBookingCreationInput({
    listingId: id,
    userId: req.user._id,
    bookingPayload: draft,
  });

  if (!revalidation.listing || !revalidation.data) {
    let refund;
    try {
      refund = await razorpayService.refundRazorpayPayment({
        paymentId,
        amountInPaise: Math.round(Number(draft.totalAmount) * 100),
        notes: {
          listingId: String(id),
          reason: "Dates became unavailable before payment confirmation",
        },
      });
    } catch (refundErr) {
      console.error("Concurrent conflict refund failed:", refundErr);
      return res.status(409).json({
        ok: false,
        message: `${revalidation.message} Please contact support with Payment ID ${paymentId} for a refund.`,
      });
    }

    await Booking.findOneAndUpdate(
      {
        razorpayOrderId: orderId,
        guest: req.user._id,
        status: "awaiting_payment",
        paymentStatus: "unpaid",
      },
      {
        $set: {
          status: "cancelled",
          paymentStatus: "refunded",
          razorpayPaymentId: paymentId,
          razorpaySignature: signature,
          paidAt: new Date(),
          refundedAt: new Date(),
          refundAmount: draft.totalAmount,
          refundId: refund?.id,
        },
      },
    );
    delete pendingMap[orderId];
    return res.status(409).json({
      ok: false,
      message: `${revalidation.message} Your Razorpay payment has been automatically refunded.`,
    });
  }

  const { listing, data } = revalidation;
  const paidBookingFields = {
    guestName: data.guestName,
    guestNames: data.guestNames,
    guestDetails: data.guestDetails,
    guestEmail: data.guestEmail,
    guestPhone: data.guestPhone,
    checkIn: data.checkIn,
    checkOut: data.checkOut,
    guests: data.guests,
    totalAmount: data.totalAmount,
    status: "pending",
    paymentStatus: "paid",
    razorpayPaymentId: paymentId,
    razorpaySignature: signature,
    paidAt: new Date(),
  };
  let createdBooking = await Booking.findOneAndUpdate(
    {
      razorpayOrderId: orderId,
      guest: req.user._id,
      status: "awaiting_payment",
      paymentStatus: "unpaid",
    },
    { $set: paidBookingFields },
    { new: true },
  );
  if (!createdBooking) {
    createdBooking = await Booking.findOne({
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
    });
  }
  if (!createdBooking) {
    createdBooking = await Booking.create({
      listing: listing._id,
      guest: req.user._id,
      ...paidBookingFields,
      razorpayOrderId: orderId,
    });
  }

  delete pendingMap[orderId];

  let outcome;
  try {
    outcome = await finalizePaidBooking(createdBooking);
  } catch (err) {
    console.error("Unable to finalize pre-booking payment:", {
      bookingId: String(createdBooking._id),
      paymentId,
      error: err?.error || err?.message || err,
    });
    return res.status(502).json({
      ok: false,
      paymentStatus: "paid",
      message: `Payment succeeded but booking confirmation or refund could not be completed. Contact support with Payment ID ${paymentId}.`,
    });
  }
  const emailResults = await notifyPaidBookingOutcome(createdBooking, outcome);

  return res.json({
    ok: true,
    status: outcome.processing
      ? "pending"
      : outcome.confirmed
        ? "confirmed"
        : "cancelled",
    paymentStatus: outcome.processing
      ? "paid"
      : outcome.confirmed
        ? "paid"
        : "refunded",
    paymentId,
    bookingId: String(createdBooking._id),
    receiptUrl: `/bookings/${createdBooking._id}/receipt`,
    redirectUrl: `/bookings/${createdBooking._id}`,
    emailSent: Array.isArray(emailResults)
      ? Boolean(emailResults[0]?.sent)
      : Boolean(emailResults?.sent),
    message: outcome.confirmed
      ? `Payment received and booking confirmed for ${listing.title}.`
      : outcome.processing
        ? "Your payment is confirmed and the availability check is still processing."
        : "No rooms were available, so your payment was refunded.",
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
    guestNames: data.guestNames,
    guestDetails: data.guestDetails,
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

  const canCancelBooking = isBookingGuest && canGuestCancelBooking(booking);
  res.render("users/booking-details.ejs", {
    booking,
    isListingHost,
    canCancelBooking,
    cancellationPreview:
      canCancelBooking && booking.paymentStatus === "paid"
        ? computeGuestCancellationDetails(booking)
        : null,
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
      if (booking.status === "pending") {
        const outcome = await finalizePaidBooking(booking);
        await notifyPaidBookingOutcome(booking, outcome);
        return res.json({
          ok: true,
          status: outcome.processing
            ? "pending"
            : outcome.confirmed
              ? "confirmed"
              : "cancelled",
          paymentStatus: outcome.processing
            ? "paid"
            : outcome.confirmed
              ? "paid"
              : "refunded",
          paymentId: booking.razorpayPaymentId,
          receiptUrl: `/bookings/${booking._id}/receipt`,
        });
      }
      if (booking.status === "confirmed") {
        await notifyPaidBookingOutcome(booking, {
          confirmed: true,
          notify: false,
        });
      }
      return res.json({
        ok: true,
        alreadyPaid: true,
        status: booking.status,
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
        status: "pending",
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

  let outcome;
  try {
    outcome = await finalizePaidBooking(updatedBooking);
  } catch (err) {
    console.error("Unable to finalize paid booking:", {
      bookingId: String(updatedBooking._id),
      paymentId: updatedBooking.razorpayPaymentId,
      error: err?.error || err?.message || err,
    });
    return res.status(502).json({
      ok: false,
      paymentStatus: "paid",
      message: `Payment succeeded but booking confirmation or refund could not be completed. Contact support with Payment ID ${updatedBooking.razorpayPaymentId}.`,
    });
  }
  const emailResults = await notifyPaidBookingOutcome(updatedBooking, outcome);

  return res.json({
    ok: true,
    status: outcome.processing
      ? "pending"
      : outcome.confirmed
        ? "confirmed"
        : "cancelled",
    paymentStatus: outcome.processing
      ? "paid"
      : outcome.confirmed
        ? "paid"
        : "refunded",
    paymentId: updatedBooking.razorpayPaymentId,
    receiptUrl: `/bookings/${updatedBooking._id}/receipt`,
    emailSent: Array.isArray(emailResults)
      ? Boolean(emailResults[0]?.sent)
      : Boolean(emailResults?.sent),
    message: outcome.confirmed
      ? "Payment received and booking automatically confirmed."
      : outcome.processing
        ? "Your payment is confirmed and the availability check is still processing."
        : "No rooms were available, so your payment was refunded.",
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
      let paidBooking = null;
      if (booking.paymentStatus === "unpaid" && !["cancelled", "declined"].includes(booking.status)) {
        paidBooking = await Booking.findOneAndUpdate(
          {
            _id: booking._id,
            paymentStatus: "unpaid",
            status: { $nin: ["cancelled", "declined"] },
          },
          {
            $set: {
              status: "pending",
              paymentStatus: "paid",
              razorpayOrderId: orderId || booking.razorpayOrderId,
              razorpayPaymentId: paymentId,
              paidAt: new Date(),
            },
            $unset: { lastPaymentFailure: 1 },
          },
          { new: true },
        );
      } else if (booking.paymentStatus === "paid" && booking.status === "pending") {
        paidBooking = booking;
      } else if (booking.paymentStatus === "paid" && booking.status === "confirmed") {
        paidBooking = booking;
      }

      if (paidBooking) {
        let outcome;
        try {
          outcome = await finalizePaidBooking(paidBooking);
        } catch (err) {
          console.error("Webhook booking finalization failed:", {
            bookingId: String(paidBooking._id),
            paymentId,
            error: err?.error || err?.message || err,
          });
          return res.status(502).json({
            ok: false,
            message: "Captured payment could not be finalized; webhook retry required.",
          });
        }
        await notifyPaidBookingOutcome(paidBooking, outcome);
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
      const existingPayment = await Booking.findOne({
        razorpayPaymentId: paymentId,
      }).select("_id status paymentStatus");
      if (existingPayment) {
        if (
          existingPayment.paymentStatus === "paid" &&
          existingPayment.status === "confirmed"
        ) {
          await notifyPaidBookingOutcome(existingPayment, {
            confirmed: true,
            notify: false,
          });
        }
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

      if (guestUser && check.listing && check.data) {
        const created = await Booking.create({
          listing: check.listing._id,
          guest: guestUser._id,
          guestName: guestUser.username || check.data.guestName || "Guest",
          guestNames: check.data.guestNames,
          guestDetails: check.data.guestDetails,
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
        let outcome;
        try {
          outcome = await finalizePaidBooking(created);
        } catch (err) {
          console.error("Webhook pre-booking finalization failed:", {
            bookingId: String(created._id),
            paymentId,
            error: err?.error || err?.message || err,
          });
          return res.status(502).json({
            ok: false,
            message: "Captured payment could not be finalized; webhook retry required.",
          });
        }
        await notifyPaidBookingOutcome(created, outcome);
        return res.json({
          ok: true,
          reconciled: true,
          status: outcome.processing
            ? "pending"
            : outcome.confirmed
              ? "confirmed"
              : "cancelled",
          paymentStatus: outcome.processing
            ? "paid"
            : outcome.confirmed
              ? "paid"
              : "refunded",
          bookingId: String(created._id),
          event: eventName,
        });
      }
    }

    const amountInPaise = Math.round(Number(paymentEntity.amount) || 0);
    if (amountInPaise >= 100) {
      try {
        await razorpayService.refundRazorpayPayment({
          paymentId,
          amountInPaise,
          notes: {
            reason: "Unable to validate booking after payment",
            bookingId: String(notes.bookingId || ""),
            listingId: String(notes.listingId || ""),
          },
        });
      } catch (refundErr) {
        console.error("Webhook payment refund failed:", {
          paymentId,
          amountInPaise,
          error: refundErr?.error || refundErr?.message || refundErr,
        });
        return res.status(502).json({
          ok: false,
          message: "Captured payment could not be refunded; webhook retry required.",
        });
      }
      return res.json({ ok: true, refunded: true, event: eventName });
    }

    return res.status(502).json({
      ok: false,
      message: "Captured payment amount is unavailable; webhook retry required.",
    });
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
  const listingId = booking.listing?._id || booking.listing;
  if (candidate === "/profile" || candidate === "/profile#tab-trips") {
    return candidate;
  }
  if (candidate === "/bookings") return "/bookings";
  if (candidate === `/bookings/${booking._id}`) return `/bookings/${booking._id}`;
  if (listingId && candidate === `/listings/${listingId}`) {
    return `/listings/${listingId}`;
  }
  const referrer = typeof req.get === "function" ? req.get("Referrer") || "" : "";
  if (listingId && referrer.includes(`/listings/${listingId}`)) {
    return `/listings/${listingId}`;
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

  let booking = await Booking.findById(id).populate("listing", "price");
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
    const cancellationDetails = computeGuestCancellationDetails(booking);
    const refundClaim = await claimPaidBookingRefund(booking._id, [
      booking.status,
    ]);
    if (!refundClaim) {
      req.flash("error", "A refund is already being processed for this booking. Please try again shortly.");
      return res.redirect(redirectTarget);
    }
    try {
      refundResult = await processPaidBookingRefund(
        refundClaim,
        "Guest cancelled booking",
        { cancellationFee: cancellationDetails.cancellationFee },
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
    booking = refundClaim;
    booking.status = "cancelled";
    booking.set("refundPendingAt", undefined);
    await booking.save();
  } else {
    booking.status = "cancelled";
    await booking.save();
  }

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
