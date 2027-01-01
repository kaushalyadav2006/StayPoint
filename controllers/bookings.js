const crypto = require("crypto");
const mongoose = require("mongoose");
const Booking = require("../models/booking.js");
const BookingExtensionHold = require("../models/bookingExtensionHold.js");
const HostBlock = require("../models/hostBlock.js");
const { HOST_BLOCK_REASONS } = HostBlock;
const Listing = require("../models/listing.js");
const User = require("../models/user.js");
const razorpayService = require("../utils/razorpay.js");
const mailerService = require("../utils/mailer.js");
const { generatePaymentReceiptPdf } = require("../utils/receiptPdf.js");
const {
  priceQuote,
  computeGuestCancellationDetails,
  formatBookingRef,
} = require("../utils/bookingPricing.js");
const {
  ensureBookingCheckInCredentials,
  resolveBookingCheckInAccess,
  verifyBookingCheckInPinAttempt,
} = require("../utils/checkInAccess.js");
const {
  computeBookingCommissionSnapshot,
  computeHostAnalytics,
} = require("../utils/hostEarnings.js");
const {
  GUEST_CATEGORIES,
  getListingMaxGuestsPerRoom,
  getListingMaxTotalGuests,
  validateListingGuestCounts,
  normalizeSmartGuestCounts,
  computeGuestCompletionStatus,
  appendBookingGuestAudit,
} = require("../utils/guestManagement.js");
const { sanitizeBookingContactForViewer } = require("../utils/privacy.js");
const {
  EXTENSION_HOLD_DURATION_MS,
  logExtensionEvent,
  getListingTurnoverBufferMs,
  resolveExtensionTarget,
  computeExtensionQuote,
  buildPartialExtensionSuggestion,
  buildNearbyStaysFallback,
  expireStaleExtensionHolds,
  runWithOptionalTransaction,
} = require("../utils/bookingExtensions.js");

const INACTIVE_BOOKING_STATUSES = [
  "awaiting_payment",
  "cancelled",
  "declined",
  "rejected",
];
const DEFAULT_CHECKIN_HOUR_IST = 14;
const DEFAULT_CHECKOUT_HOUR_IST = 11;
const IST_TIMEZONE = "Asia/Kolkata";
const IST_OFFSET_MS = 330 * 60 * 1000;
const HOLD_DURATION_MS = 15 * 60 * 1000;
const MAX_OVERLAPPING_ACCOUNT_BOOKINGS = 3;
const THIRD_PARTY_GENERIC_CONFLICT_MSG =
  "Unable to complete a booking for someone else with these guest contact details and dates. Check the guest details or choose different dates.";
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_10_DIGIT_REGEX = /^\d{10}$/;
const GUEST_GENDERS = new Set([
  "male",
  "female",
  "prefer-not-to-say",
]);

function normalizePhoneForBooking(rawValue) {
  let cleaned = String(rawValue || "")
    .trim()
    .replace(/[\s\-().]/g, "");
  if (!cleaned) return "";
  if (cleaned.startsWith("+")) {
    cleaned = cleaned.slice(1);
  }
  if (/^91\d{10}$/.test(cleaned)) {
    cleaned = cleaned.slice(2);
  } else if (/^0\d{10}$/.test(cleaned)) {
    cleaned = cleaned.slice(1);
  }
  return cleaned;
}

function buildPhoneQueryVariants(normalizedPhone) {
  const digits = normalizePhoneForBooking(normalizedPhone);
  if (!PHONE_10_DIGIT_REGEX.test(digits)) return [];
  return Array.from(
    new Set([digits, `91${digits}`, `+91${digits}`, `0${digits}`]),
  );
}

function normalizeEmailForBooking(rawValue) {
  return String(rawValue || "").trim().toLowerCase();
}

function parseBookingForSomeoneElseFlag(rawValue) {
  return (
    rawValue === true ||
    rawValue === "true" ||
    rawValue === "on" ||
    rawValue === "1" ||
    rawValue === 1
  );
}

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
  if (!names) {
    return null;
  }

  const hasAges = guestAges !== undefined && guestAges !== null;
  const hasGenders = guestGenders !== undefined && guestGenders !== null;
  const ages = Array.isArray(guestAges)
    ? guestAges
    : hasAges
      ? [guestAges]
      : [];
  const genders = Array.isArray(guestGenders)
    ? guestGenders
    : hasGenders
      ? [guestGenders]
      : [];

  if (
    (hasAges && ages.length !== guestCount) ||
    (hasGenders && genders.length !== guestCount)
  ) {
    return null;
  }

  const details = [];
  for (let index = 0; index < guestCount; index += 1) {
    let age = null;
    if (hasAges && ages[index] !== "" && ages[index] !== null && ages[index] !== undefined) {
      const rawAge = ages[index];
      const parsedAge =
        typeof rawAge === "number"
          ? rawAge
          : typeof rawAge === "string" && rawAge.trim()
            ? Number(rawAge)
            : NaN;
      if (!Number.isInteger(parsedAge) || parsedAge < 0 || parsedAge > 120) {
        return null;
      }
      age = parsedAge;
    }

    let gender = "";
    if (hasGenders && genders[index] !== "" && genders[index] !== null && genders[index] !== undefined) {
      const parsedGender =
        typeof genders[index] === "string"
          ? genders[index].trim().toLowerCase()
          : "";
      if (parsedGender && !GUEST_GENDERS.has(parsedGender)) {
        return null;
      }
      gender = parsedGender;
    }

    details.push({
      name: names[index],
      category: "adult",
      age,
      gender,
      isPrimary: index === 0,
    });
  }

  return details;
}

function toIstShiftedDate(date) {
  return new Date(date.getTime() + IST_OFFSET_MS);
}

function parseIstDateOnly(value) {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const ist = toIstShiftedDate(value);
    return new Date(
      Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) -
        IST_OFFSET_MS,
    );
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
    return new Date(date.getTime() - IST_OFFSET_MS);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const ist = toIstShiftedDate(parsed);
  return new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) -
      IST_OFFSET_MS,
  );
}

function parseIstTimestamp(value) {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    return parseIstDateOnly(trimmed);
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseIstTimeParts(timeStr, fallbackHour, fallbackMinute = 0) {
  if (typeof timeStr === "string") {
    const match = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
    if (match) {
      const hour = Number(match[1]);
      const minute = Number(match[2]);
      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        return { hour, minute };
      }
    }
  }
  return { hour: fallbackHour, minute: fallbackMinute };
}

function buildTimestampAtIstClock(istDay, timeStr, fallbackHour) {
  if (!(istDay instanceof Date) || Number.isNaN(istDay.getTime())) return null;
  const ist = toIstShiftedDate(istDay);
  const { hour, minute } = parseIstTimeParts(timeStr, fallbackHour, 0);
  return new Date(
    Date.UTC(
      ist.getUTCFullYear(),
      ist.getUTCMonth(),
      ist.getUTCDate(),
      hour,
      minute,
      0,
      0,
    ) - IST_OFFSET_MS,
  );
}

function resolveStayInterval({
  checkIn,
  checkOut,
  startAt,
  endAt,
  startTime,
  endTime,
} = {}) {
  const parsedStartAt = parseIstTimestamp(startAt);
  const parsedEndAt = parseIstTimestamp(endAt);
  const checkInDate =
    parseIstDateOnly(checkIn) || (parsedStartAt ? parseIstDateOnly(parsedStartAt) : null);
  const checkOutDate =
    parseIstDateOnly(checkOut) || (parsedEndAt ? parseIstDateOnly(parsedEndAt) : null);

  const resolvedStartAt =
    parsedStartAt ||
    buildTimestampAtIstClock(checkInDate, startTime, DEFAULT_CHECKIN_HOUR_IST);
  const resolvedEndAt =
    parsedEndAt ||
    buildTimestampAtIstClock(checkOutDate, endTime, DEFAULT_CHECKOUT_HOUR_IST);

  return {
    checkInDate,
    checkOutDate,
    startAt: resolvedStartAt,
    endAt: resolvedEndAt,
  };
}

function resolveBookingStartAt(booking) {
  if (!booking) return null;
  return parseIstTimestamp(booking.startAt) || parseIstTimestamp(booking.checkIn);
}

function resolveBookingEndAt(booking) {
  if (!booking) return null;
  return parseIstTimestamp(booking.endAt) || parseIstTimestamp(booking.checkOut);
}

function buildActiveInventoryFilter(
  now = new Date(),
  { includePending = true } = {},
) {
  const activeStatuses = includePending
    ? ["confirmed", "pending", "requested"]
    : ["confirmed", "requested"];
  return {
    $or: [
      { status: { $in: activeStatuses } },
      { status: "held", holdExpiresAt: { $gt: now } },
    ],
  };
}

function buildIntervalOverlapFilter(startAt, endAt) {
  return {
    $or: [
      { startAt: { $lt: endAt }, endAt: { $gt: startAt } },
      {
        startAt: { $exists: false },
        checkIn: { $lt: endAt },
        checkOut: { $gt: startAt },
      },
    ],
  };
}

function buildIntervalEndAfterFilter(cutoff) {
  return {
    $or: [
      { endAt: { $gt: cutoff } },
      { endAt: { $exists: false }, checkOut: { $gt: cutoff } },
    ],
  };
}

async function expireStaleListingHolds(listingId, now = new Date()) {
  if (!listingId || !mongoose.isValidObjectId(listingId)) return;
  await Booking.updateMany(
    {
      listing: listingId,
      status: "held",
      paymentStatus: "unpaid",
      holdExpiresAt: { $lte: now },
    },
    { $set: { status: "cancelled" } },
  );
}

function getTodayIst() {
  const ist = toIstShiftedDate(new Date());
  return new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) -
      IST_OFFSET_MS,
  );
}

function formatIsoIstDate(date) {
  const ist = toIstShiftedDate(date);
  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const day = String(ist.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatDisplayIstDate(date) {
  return date.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: IST_TIMEZONE,
  });
}

function serializeBookedRanges(bookings) {
  return bookings
    .map((booking) => {
      const start = parseIstDateOnly(booking.checkIn || booking.startAt);
      const end = parseIstDateOnly(booking.checkOut || booking.endAt);
      const startAt = resolveBookingStartAt(booking);
      const endAt = resolveBookingEndAt(booking);
      if (!start || !end || !startAt || !endAt || endAt <= startAt) return null;
      return {
        start: formatIsoIstDate(start),
        end: formatIsoIstDate(end),
        startAt: startAt.toISOString(),
        endAt: endAt.toISOString(),
        startLabel: formatDisplayIstDate(start),
        endLabel: formatDisplayIstDate(end),
        status:
          booking.status === "confirmed"
            ? "confirmed"
            : booking.status === "held"
              ? "held"
              : "pending",
      };
    })
    .filter(Boolean);
}

function getListingCapacity(listing) {
  return Math.max(1, Math.floor(Number(listing?.totalRooms) || 1));
}

function getPeakConcurrentBookings(overlappingBookings, rangeStart, rangeEnd) {
  const startBoundary = parseIstTimestamp(rangeStart);
  const endBoundary = parseIstTimestamp(rangeEnd);
  if (!startBoundary || !endBoundary || endBoundary <= startBoundary) return 0;

  const rangeStartMs = startBoundary.getTime();
  const rangeEndMs = endBoundary.getTime();
  const events = [];

  for (const booking of overlappingBookings) {
    const start = resolveBookingStartAt(booking);
    const end = resolveBookingEndAt(booking);
    if (!start || !end) continue;
    const clampedStart = Math.max(start.getTime(), rangeStartMs);
    const clampedEnd = Math.min(end.getTime(), rangeEndMs);
    if (clampedEnd <= clampedStart) continue;
    const roomsUsed = Math.max(1, Math.floor(Number(booking?.roomsBooked) || 1));
    events.push({ time: clampedStart, delta: roomsUsed });
    events.push({ time: clampedEnd, delta: -roomsUsed });
  }

  // Process check-outs (-1) before check-ins (+1) on identical timestamps for same-day turnover.
  events.sort((a, b) => a.time - b.time || a.delta - b.delta);

  let current = 0;
  let peak = 0;
  for (const event of events) {
    current += event.delta;
    if (current > peak) peak = current;
  }
  return peak;
}

function getRemainingRoomCapacity(overlappingBookings, totalRooms, startDate, endDate) {
  const capacity = getListingCapacity({ totalRooms });
  const peak = getPeakConcurrentBookings(overlappingBookings, startDate, endDate);
  return Math.max(0, capacity - peak);
}

function hasAvailableRoomCapacity(
  overlappingBookings,
  totalRooms,
  startDate,
  endDate,
  roomsRequested = 1,
) {
  const needed = Math.max(1, Math.floor(Number(roomsRequested) || 1));
  return (
    getRemainingRoomCapacity(overlappingBookings, totalRooms, startDate, endDate) >=
    needed
  );
}

function buildCapacitySegments(bookings, totalRooms) {
  const rooms = getListingCapacity({ totalRooms });
  const nowMs = Date.now();
  const intervals = [];
  const boundarySet = new Set();

  for (const booking of bookings) {
    const rawStart = resolveBookingStartAt(booking);
    const rawEnd = resolveBookingEndAt(booking);
    if (!rawStart || !rawEnd || rawEnd <= rawStart) continue;
    const startMs = Math.max(rawStart.getTime(), nowMs);
    const endMs = rawEnd.getTime();
    if (endMs <= startMs) continue;
    intervals.push({
      startMs,
      endMs,
      roomsBooked: Math.max(1, Math.floor(Number(booking.roomsBooked) || 1)),
      confirmed: booking.status === "confirmed",
      held: booking.status === "held",
      blocked: booking.status === "blocked",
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
    let heldCount = 0;
    let blockedCount = 0;
    for (const item of intervals) {
      if (item.startMs < segEnd && item.endMs > segStart) {
        const count = Math.max(1, Math.floor(Number(item.roomsBooked) || 1));
        occupiedCount += count;
        if (item.confirmed) confirmedCount += count;
        if (item.held) heldCount += count;
        if (item.blocked) blockedCount += count;
      }
    }
    if (occupiedCount === 0) continue;

    const isSoldOut = occupiedCount >= rooms;
    const status =
      blockedCount >= rooms || (blockedCount > 0 && confirmedCount === 0 && heldCount === 0)
        ? "blocked"
        : confirmedCount >= rooms || confirmedCount > 0
          ? "confirmed"
          : heldCount > 0
            ? "held"
            : "pending";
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
      start: formatIsoIstDate(startDate),
      end: formatIsoIstDate(endDate),
      startAt: startDate.toISOString(),
      endAt: endDate.toISOString(),
      startLabel: formatDisplayIstDate(startDate),
      endLabel: formatDisplayIstDate(endDate),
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
  if (
    status === "held" ||
    status === "awaiting_payment" ||
    status === "pending" ||
    status === "requested"
  ) {
    return true;
  }
  if (status === "confirmed") {
    const checkInDate = parseIstDateOnly(booking.checkIn);
    return Boolean(checkInDate && getTodayIst() <= checkInDate);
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

function expandHostBlockIntervals(blocks = []) {
  const expanded = [];
  for (const block of blocks) {
    if (!block?.startAt || !block?.endAt) continue;
    const count = Math.max(
      1,
      Math.min(50, Math.floor(Number(block.roomsBlocked) || 1)),
    );
    for (let i = 0; i < count; i += 1) {
      expanded.push({
        startAt: block.startAt,
        endAt: block.endAt,
        status: "blocked",
        reason: block.reason || "Blocked",
      });
    }
  }
  return expanded;
}

async function getListingActiveInventory({
  listingId,
  startAt = null,
  endAt = null,
  now = new Date(),
  includePending = true,
  excludeBookingId = null,
  excludeExtensionHoldId = null,
  statusFilter = null,
  afterNowOnly = false,
} = {}) {
  const activeFilter =
    statusFilter || buildActiveInventoryFilter(now, { includePending });
  const bookingTimeClause =
    startAt && endAt
      ? buildIntervalOverlapFilter(startAt, endAt)
      : afterNowOnly
        ? buildIntervalEndAfterFilter(now)
        : {};
  const bookingQuery = {
    listing: listingId,
    $and: [activeFilter, bookingTimeClause],
  };
  if (excludeBookingId) {
    bookingQuery._id = { $ne: excludeBookingId };
  }

  const holdQuery = {
    listingId,
    status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
    expiresAt: { $gt: now },
  };
  if (startAt && endAt) {
    holdQuery.oldEndAt = { $lt: endAt };
    holdQuery.newEndAt = { $gt: startAt };
  } else if (afterNowOnly) {
    holdQuery.newEndAt = { $gt: now };
  }
  if (excludeExtensionHoldId) {
    holdQuery._id = { $ne: excludeExtensionHoldId };
  }

  const blockQuery = {
    listingId,
    status: "ACTIVE",
  };
  if (startAt && endAt) {
    blockQuery.startAt = { $lt: endAt };
    blockQuery.endAt = { $gt: startAt };
  } else if (afterNowOnly) {
    blockQuery.endAt = { $gt: now };
  }

  const [bookings, extensionHolds, hostBlocks] = await Promise.all([
    Booking.find(bookingQuery)
      .select("checkIn checkOut startAt endAt status roomsBooked")
      .sort({ startAt: 1, checkIn: 1 })
      .lean(),
    BookingExtensionHold.find(holdQuery)
      .select("oldEndAt newEndAt roomsBooked")
      .lean(),
    HostBlock.find(blockQuery)
      .select("startAt endAt roomsBlocked reason blockScope")
      .sort({ startAt: 1 })
      .lean(),
  ]);

  const intervals = [
    ...bookings,
    ...extensionHolds.map((h) => ({
      startAt: h.oldEndAt,
      endAt: h.newEndAt,
      roomsBooked: Math.max(1, Math.floor(Number(h.roomsBooked) || 1)),
      status: "held",
    })),
    ...expandHostBlockIntervals(hostBlocks),
  ];

  return { bookings, extensionHolds, hostBlocks, intervals };
}

async function checkBookingAvailability({
  listing,
  guestId,
  checkIn,
  checkOut,
  startAt,
  endAt,
  startTime,
  endTime,
  roomsRequested = 1,
  bookingForSomeoneElse = false,
  guestPhone = "",
  guestEmail = "",
  excludeBookingId,
  excludeExtensionHoldId,
  statusFilter,
  now = new Date(),
}) {
  const interval = resolveStayInterval({
    checkIn,
    checkOut,
    startAt,
    endAt,
    startTime,
    endTime,
  });
  if (
    !listing ||
    !interval.startAt ||
    !interval.endAt ||
    interval.endAt <= interval.startAt
  ) {
    return { available: false, reason: "invalid-booking" };
  }

  await expireStaleExtensionHolds(listing._id, now);

  const isThirdParty = Boolean(bookingForSomeoneElse);
  const activeFilter = statusFilter || buildActiveInventoryFilter(now);
  const baseOverlapQuery = {
    $and: [
      activeFilter,
      buildIntervalOverlapFilter(interval.startAt, interval.endAt),
    ],
  };
  if (excludeBookingId) {
    baseOverlapQuery._id = { $ne: excludeBookingId };
  }

  const activeHoldFilter = {
    status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
    expiresAt: { $gt: now },
    oldEndAt: { $lt: interval.endAt },
    newEndAt: { $gt: interval.startAt },
  };
  if (excludeExtensionHoldId) {
    activeHoldFilter._id = { $ne: excludeExtensionHoldId };
  }

  const [
    selfBookingConflict,
    guestHoldMatches,
    accountOverlapCount,
    bookerUser,
    inventory,
  ] = await Promise.all([
    guestId && !isThirdParty
      ? Booking.findOne({
          ...baseOverlapQuery,
          guest: guestId,
          bookingForSomeoneElse: { $ne: true },
        }).select("_id")
      : null,
    guestId && !isThirdParty
      ? BookingExtensionHold.find({
          ...activeHoldFilter,
          guestId,
        })
          .select("_id bookingId")
          .lean()
      : [],
    guestId
      ? Booking.countDocuments({
          ...baseOverlapQuery,
          guest: guestId,
        })
      : 0,
    guestId && isThirdParty
      ? User.findById(guestId).select("email phone").lean()
      : null,
    getListingActiveInventory({
      listingId: listing._id,
      startAt: interval.startAt,
      endAt: interval.endAt,
      now,
      excludeBookingId,
      excludeExtensionHoldId,
      statusFilter: activeFilter,
    }),
  ]);

  let hasSelfExtensionHoldConflict = false;
  if (!isThirdParty && Array.isArray(guestHoldMatches) && guestHoldMatches.length) {
    const extBookingIds = guestHoldMatches
      .map((h) => h.bookingId)
      .filter(Boolean);
    if (extBookingIds.length) {
      hasSelfExtensionHoldConflict = Boolean(
        await Booking.exists({
          _id: { $in: extBookingIds },
          bookingForSomeoneElse: { $ne: true },
        }),
      );
    }
  }

  const totalRooms = getListingCapacity(listing);
  const remainingRooms = getRemainingRoomCapacity(
    inventory.intervals,
    totalRooms,
    interval.startAt,
    interval.endAt,
  );

  if (guestId && accountOverlapCount >= MAX_OVERLAPPING_ACCOUNT_BOOKINGS) {
    return {
      available: false,
      reason: "account-overlap-limit",
      totalRooms,
      remainingRooms,
    };
  }

  if (!isThirdParty && (selfBookingConflict || hasSelfExtensionHoldConflict)) {
    return {
      available: false,
      reason: "guest-overlap",
      totalRooms,
      remainingRooms,
    };
  }

  if (isThirdParty) {
    const normalizedPhone = normalizePhoneForBooking(guestPhone);
    const normalizedEmail = normalizeEmailForBooking(guestEmail);
    const bookerPhone = normalizePhoneForBooking(bookerUser?.phone);
    const bookerEmail = normalizeEmailForBooking(bookerUser?.email);

    const matchesBookerPhone = Boolean(
      normalizedPhone && bookerPhone && normalizedPhone === bookerPhone,
    );
    const matchesBookerEmail = Boolean(
      normalizedEmail && bookerEmail && normalizedEmail === bookerEmail,
    );
    if (matchesBookerPhone || matchesBookerEmail) {
      return {
        available: false,
        reason: "third-party-conflict",
        totalRooms,
        remainingRooms,
      };
    }

    const contactClauses = [];
    const phoneVariants = buildPhoneQueryVariants(normalizedPhone);
    if (phoneVariants.length) {
      contactClauses.push({ guestPhone: { $in: phoneVariants } });
    }
    if (normalizedEmail) {
      contactClauses.push({ guestEmail: normalizedEmail });
    }

    if (contactClauses.length) {
      const contactOverlap = await Booking.findOne({
        ...baseOverlapQuery,
        $or: contactClauses,
      }).select("_id");
      if (contactOverlap) {
        return {
          available: false,
          reason: "third-party-conflict",
          totalRooms,
          remainingRooms,
        };
      }
    }
  }

  const neededRooms = Math.max(1, Math.floor(Number(roomsRequested) || 1));
  const available = remainingRooms >= neededRooms;
  return {
    available,
    totalRooms,
    remainingRooms,
    reason: available ? null : "no-capacity",
  };
}

async function getListingAvailability(listingId, totalRooms = 1) {
  const rooms = getListingCapacity({ totalRooms });
  if (!mongoose.isValidObjectId(listingId)) {
    return {
      totalRooms: rooms,
      availabilityRanges: [],
      soldOutRanges: [],
      blockedRanges: [],
    };
  }
  const now = new Date();
  await Promise.all([
    expireStaleListingHolds(listingId, now),
    expireStaleExtensionHolds(listingId, now),
  ]);
  const { intervals, hostBlocks } = await getListingActiveInventory({
    listingId,
    now,
    afterNowOnly: true,
  });
  const availabilityRanges = buildCapacitySegments(intervals, rooms);
  const blockedRanges = hostBlocks.map((b) => ({
    _id: String(b._id),
    startAt: b.startAt.toISOString(),
    endAt: b.endAt.toISOString(),
    start: formatIsoIstDate(b.startAt),
    end: formatIsoIstDate(b.endAt),
    roomsBlocked: b.roomsBlocked || 1,
    reason: b.reason || "Offline Booking",
    scope: b.blockScope || "date_range",
    blockScope: b.blockScope || "date_range",
    status: "blocked",
  }));
  return {
    totalRooms: rooms,
    availabilityRanges,
    soldOutRanges: availabilityRanges.filter((range) => range.isSoldOut),
    blockedRanges,
  };
}

async function getUpcomingBookedRanges(listingId, totalRooms = 1) {
  const { soldOutRanges } = await getListingAvailability(listingId, totalRooms);
  return soldOutRanges;
}

async function getUserUpcomingBookedRanges(userId) {
  if (!userId || !mongoose.isValidObjectId(userId)) return [];
  const now = new Date();
  const bookings = await Booking.find({
    guest: userId,
    bookingForSomeoneElse: { $ne: true },
    $and: [buildActiveInventoryFilter(now), buildIntervalEndAfterFilter(now)],
  })
    .select("checkIn checkOut startAt endAt status")
    .sort({ startAt: 1, checkIn: 1 })
    .lean();
  return serializeBookedRanges(bookings);
}

async function getUserActiveBookingsForListing(listingId, userId) {
  if (
    !userId ||
    !mongoose.isValidObjectId(listingId) ||
    !mongoose.isValidObjectId(userId)
  ) {
    return [];
  }
  const now = new Date();
  return Booking.find({
    listing: listingId,
    guest: userId,
    $and: [
      { status: { $nin: [...INACTIVE_BOOKING_STATUSES, "held"] } },
      buildIntervalEndAfterFilter(now),
    ],
  })
    .sort({ startAt: 1, checkIn: 1, createdAt: 1 })
    .lean();
}

async function getUserActiveBookingForListing(listingId, userId) {
  const bookings = await getUserActiveBookingsForListing(listingId, userId);
  return bookings[0] || null;
}

module.exports.INACTIVE_BOOKING_STATUSES = INACTIVE_BOOKING_STATUSES;
module.exports.HOLD_DURATION_MS = HOLD_DURATION_MS;
module.exports.normalizeBookingGuestNames = normalizeBookingGuestNames;
module.exports.normalizeBookingGuestDetails = normalizeBookingGuestDetails;
module.exports.parseIstDateOnly = parseIstDateOnly;
module.exports.parseIstTimestamp = parseIstTimestamp;
module.exports.parseUtcDateOnly = parseIstDateOnly;
module.exports.parseUtcTimestamp = parseIstTimestamp;
module.exports.resolveStayInterval = resolveStayInterval;
module.exports.buildActiveInventoryFilter = buildActiveInventoryFilter;
module.exports.getTodayIst = getTodayIst;
module.exports.getTodayUtc = getTodayIst;
module.exports.getListingCapacity = getListingCapacity;
module.exports.getPeakConcurrentBookings = getPeakConcurrentBookings;
module.exports.hasAvailableRoomCapacity = hasAvailableRoomCapacity;
module.exports.getListingAvailability = getListingAvailability;
module.exports.getUpcomingBookedRanges = getUpcomingBookedRanges;
module.exports.getUserUpcomingBookedRanges = getUserUpcomingBookedRanges;
module.exports.getUserActiveBookingsForListing = getUserActiveBookingsForListing;
module.exports.getUserActiveBookingForListing = getUserActiveBookingForListing;
module.exports.canGuestCancelBooking = canGuestCancelBooking;
module.exports.canHostDeclineBooking = canHostDeclineBooking;
module.exports.processPaidBookingRefund = processPaidBookingRefund;
module.exports.notifyPaidBookingOutcome = notifyPaidBookingOutcome;
module.exports.acquireRoomHold = acquireRoomHold;
module.exports.releaseRoomHold = releaseRoomHold;
module.exports.confirmBookingHold = finalizePaidBooking;
module.exports.finalizePaidBooking = finalizePaidBooking;

module.exports.renderHostBookings = async (req, res) => {
  const listings = await Listing.find({ owner: req.user._id })
    .select("_id title totalRooms maxGuests discounts checkInGuide")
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
        : { $nin: ["awaiting_payment", "held"] },
  };

  const allListingIds = listings.map((l) => l._id);
  const [bookings, analyticsBookings] = await Promise.all([
    targetIds.length
      ? Booking.find(bookingQuery)
          .populate("listing")
          .populate("guest", "username email phone privacySettings isDeleted")
          .sort({ createdAt: -1 })
      : Promise.resolve([]),
    allListingIds.length
      ? Booking.find({
          listing: { $in: allListingIds },
          status: { $nin: ["awaiting_payment", "held"] },
        })
          .populate("listing", "title totalRooms price")
          .populate("guest", "username email")
          .lean()
      : Promise.resolve([]),
  ]);

  const scopedListings = selectedListing ? [selectedListing] : listings;
  const scopedAnalyticsBookings = selectedListing
    ? analyticsBookings.filter(
        (b) => String(b.listing?._id || b.listing) === String(selectedListing._id),
      )
    : analyticsBookings;
  const hostAnalytics = computeHostAnalytics({
    listings: scopedListings,
    bookings: scopedAnalyticsBookings,
  });

  const sanitizedHostBookings = bookings.map((b) => {
    const obj = sanitizeBookingContactForViewer(b, req.user._id);
    obj.guestCompletion = computeGuestCompletionStatus(obj);
    return obj;
  });

  res.render("users/host-bookings.ejs", {
    bookings: sanitizedHostBookings,
    listings,
    selectedListing,
    statusFilter,
    hostListingsCount: listings.length,
    hostAnalytics,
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

  const extensions = Array.isArray(booking.extensions) ? booking.extensions : [];
  const existingRefundIds = Array.isArray(booking.refundIds)
    ? [...booking.refundIds]
    : booking.refundId
      ? [booking.refundId]
      : [];

  // Allocate refunds per Razorpay transaction so extended stays never exceed initial payment capture.
  const rawExtensionBuckets = [];
  let extensionTotalPaidRupees = 0;
  for (const ext of extensions) {
    const extPaymentId = String(ext?.razorpayPaymentId || "").trim();
    const extPaidRupees = Math.max(0, Math.round(Number(ext?.amount) || 0));
    if (extPaidRupees > 0) {
      extensionTotalPaidRupees += extPaidRupees;
    }
    if (extPaymentId && extPaidRupees > 0) {
      rawExtensionBuckets.push({
        paymentId: extPaymentId,
        capInPaise: extPaidRupees * 100,
        extension: ext,
      });
    }
  }

  const initialPaidRupees = Math.max(0, totalPaid - extensionTotalPaidRupees);
  const bucketMap = new Map();
  if (booking.razorpayPaymentId) {
    bucketMap.set(booking.razorpayPaymentId, {
      paymentId: booking.razorpayPaymentId,
      capInPaise: initialPaidRupees * 100,
      extensions: [],
      alreadyRefunded: Boolean(
        booking.refundId &&
          booking.refundId !== "" &&
          existingRefundIds.some((id) => !extensions.some((ext) => ext.refundId === id)),
      ),
    });
  }
  for (const item of rawExtensionBuckets) {
    const prev = bucketMap.get(item.paymentId);
    if (prev) {
      prev.capInPaise += item.capInPaise;
      prev.extensions.push(item.extension);
      if (item.extension?.refundId) {
        prev.alreadyRefunded = true;
      }
    } else {
      bucketMap.set(item.paymentId, {
        paymentId: item.paymentId,
        capInPaise: item.capInPaise,
        extensions: [item.extension],
        alreadyRefunded: Boolean(item.extension?.refundId),
      });
    }
  }

  let remainingPaise = amountInPaise;
  const refundIds = [...existingRefundIds];

  if (remainingPaise >= 100) {
    for (const bucket of bucketMap.values()) {
      if (remainingPaise < 100) break;
      if (bucket.alreadyRefunded) {
        remainingPaise = Math.max(0, remainingPaise - bucket.capInPaise);
        continue;
      }
      const chunkPaise = Math.min(bucket.capInPaise, remainingPaise);
      if (chunkPaise < 100) continue;

      try {
        const refund = await razorpayService.refundRazorpayPayment({
          paymentId: bucket.paymentId,
          amountInPaise: chunkPaise,
          notes: {
            bookingId: String(booking._id),
            reason: reasonLabel,
            cancellationFee: String(appliedFee),
            refundAmount: String(refundAmount),
          },
        });
        const rfndId = refund?.id || `rfnd_${bucket.paymentId}`;
        if (!refundIds.includes(rfndId)) {
          refundIds.push(rfndId);
        }
        for (const ext of bucket.extensions) {
          ext.refundId = rfndId;
        }
        remainingPaise -= chunkPaise;
      } catch (err) {
        booking.refundIds = refundIds;
        if (refundIds.length && !booking.refundId) {
          booking.refundId = refundIds[0];
        }
        if (typeof booking.save === "function" && refundIds.length > existingRefundIds.length) {
          await booking.save().catch(() => {});
        }
        console.error("Razorpay refund failed:", {
          bookingId: String(booking._id),
          paymentId: bucket.paymentId,
          amountInPaise: chunkPaise,
          cancellationFee: appliedFee,
          statusCode: err?.statusCode,
          error: err?.error || err?.message || err,
        });
        throw err;
      }
    }
  }

  booking.paymentStatus = "refunded";
  booking.cancellationFee = appliedFee;
  booking.refundAmount = refundAmount;
  booking.refundIds = refundIds;
  booking.refundId =
    amountInPaise >= 100
      ? refundIds[0] || `rfnd_${booking.razorpayPaymentId}`
      : undefined;
  booking.refundedAt = new Date();
  return {
    refunded: amountInPaise >= 100,
    refundId: booking.refundId || null,
    refundIds: booking.refundIds,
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

const LISTING_LOCK_TTL_MS = 10 * 1000;
const LISTING_LOCK_RETRY_MS = 15;
const LISTING_LOCK_TIMEOUT_MS = 15 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireListingBookingLock(listingId) {
  if (!listingId || !mongoose.isValidObjectId(listingId)) {
    return { listing: null, lockToken: null };
  }

  const lockToken = crypto.randomUUID();
  const deadline = Date.now() + LISTING_LOCK_TIMEOUT_MS;
  let verifiedExists = false;

  while (Date.now() < deadline) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + LISTING_LOCK_TTL_MS);
    const lockedListing = await Listing.findOneAndUpdate(
      {
        _id: listingId,
        $or: [
          { bookingLockExpiresAt: { $exists: false } },
          { bookingLockExpiresAt: null },
          { bookingLockExpiresAt: { $lte: now } },
        ],
      },
      {
        $set: {
          bookingLockToken: lockToken,
          bookingLockExpiresAt: expiresAt,
        },
      },
      { returnDocument: "after" },
    );

    if (lockedListing) {
      return { listing: lockedListing, lockToken };
    }

    if (!verifiedExists) {
      const exists = await Listing.exists({ _id: listingId });
      if (!exists) {
        return { listing: null, lockToken: null };
      }
      verifiedExists = true;
    }

    await sleep(LISTING_LOCK_RETRY_MS + Math.floor(Math.random() * 15));
  }

  throw new Error("Timed out waiting for listing booking lock.");
}

async function releaseListingBookingLock(listingId, lockToken) {
  if (!listingId || !lockToken) return;
  await Listing.updateOne(
    { _id: listingId, bookingLockToken: lockToken },
    { $unset: { bookingLockToken: 1, bookingLockExpiresAt: 1 } },
  ).catch((err) => {
    console.error("Failed to release listing booking lock:", err);
  });
}

function formatBookingAvailabilityMessage(availability, { quoteContext = false } = {}) {
  if (!availability) return "Selected dates are unavailable.";
  if (availability.reason === "account-overlap-limit") {
    return `You have reached the maximum of ${MAX_OVERLAPPING_ACCOUNT_BOOKINGS} active bookings allowed for overlapping dates.`;
  }
  if (availability.reason === "third-party-conflict") {
    return THIRD_PARTY_GENERIC_CONFLICT_MSG;
  }
  if (availability.reason === "guest-overlap") {
    return "You already have a booking on these dates. Book for someone else →";
  }
  if (availability.remainingRooms > 0) {
    return `Only ${availability.remainingRooms} ${availability.remainingRooms === 1 ? "room is" : "rooms are"} available for the selected dates.`;
  }
  return quoteContext
    ? "Sold out for the selected dates and times."
    : "Sorry, all rooms for this property are currently held or booked for the selected interval.";
}

async function acquireRoomHold({
  listingId,
  userId,
  bookingPayload,
  existingBookingId = null,
  holdDurationMs = HOLD_DURATION_MS,
} = {}) {
  const validation = await validateBookingCreationInput({
    listingId,
    userId,
    bookingPayload,
    skipAvailabilityCheck: true,
  });
  if (!validation.ok) {
    return validation;
  }

  const { listing, data } = validation;
  const { lockToken } = await acquireListingBookingLock(listing._id);
  try {
    const now = new Date();
    await expireStaleListingHolds(listing._id, now);

    const availability = await checkBookingAvailability({
      listing,
      guestId: userId,
      checkIn: data.checkIn,
      checkOut: data.checkOut,
      startAt: data.startAt,
      endAt: data.endAt,
      roomsRequested: data.roomsBooked,
      bookingForSomeoneElse: Boolean(data.bookingForSomeoneElse),
      guestPhone: data.guestPhone,
      guestEmail: data.guestEmail,
      excludeBookingId: existingBookingId,
      statusFilter: buildActiveInventoryFilter(now),
      now,
    });

    if (!availability.available) {
      return {
        ok: false,
        statusCode: 409,
        message: formatBookingAvailabilityMessage(availability, { quoteContext: true }),
        redirectUrl: `/listings/${listingId}#booking`,
        listing,
        data,
      };
    }

    const holdExpiresAt = new Date(now.getTime() + holdDurationMs);
    let heldBooking;
    if (existingBookingId) {
      heldBooking = await Booking.findOneAndUpdate(
        {
          _id: existingBookingId,
          guest: userId,
          paymentStatus: "unpaid",
          status: { $in: ["awaiting_payment", "held"] },
        },
        {
          $set: {
            guestName: data.guestName,
            guestNames: data.guestNames,
            guestDetails: data.guestDetails,
            guestEmail: data.guestEmail,
            guestPhone: data.guestPhone,
            bookingForSomeoneElse: Boolean(data.bookingForSomeoneElse),
            checkIn: data.checkIn,
            checkOut: data.checkOut,
            startAt: data.startAt,
            endAt: data.endAt,
            guests: data.guests,
            roomsBooked: data.roomsBooked,
            arrivalTime: data.arrivalTime,
            specialRequests: data.specialRequests,
            timingRequest: data.timingRequest,
            guestCounts: data.guestCounts,
            childChargeAmount: data.childChargeAmount,
            infantChargeAmount: data.infantChargeAmount,
            subtotal: data.subtotal,
            baseSubtotal: data.baseSubtotal,
            discountPercent: data.discountPercent,
            discountLabel: data.discountLabel,
            discountAmount: data.discountAmount,
            gstRate: data.gstRate,
            gstAmount: data.gstAmount,
            totalAmount: data.totalAmount,
            platformCommissionRate: data.platformCommissionRate,
            platformCommissionAmount: data.platformCommissionAmount,
            hostNetEarnings: data.hostNetEarnings,
            status: "held",
            heldAt: now,
            holdExpiresAt,
          },
        },
        { returnDocument: "after" },
      );
      if (!heldBooking) {
        return {
          ok: false,
          statusCode: 409,
          message: "Booking is no longer eligible for a room hold.",
          redirectUrl: `/bookings/${existingBookingId}`,
          listing,
          data,
        };
      }
    } else {
      heldBooking = await Booking.create({
        listing: listing._id,
        guest: userId,
        guestName: data.guestName,
        guestNames: data.guestNames,
        guestDetails: data.guestDetails,
        guestEmail: data.guestEmail,
        guestPhone: data.guestPhone,
        bookingForSomeoneElse: Boolean(data.bookingForSomeoneElse),
        checkIn: data.checkIn,
        checkOut: data.checkOut,
        startAt: data.startAt,
        endAt: data.endAt,
        guests: data.guests,
        roomsBooked: data.roomsBooked,
        arrivalTime: data.arrivalTime,
        specialRequests: data.specialRequests,
        timingRequest: data.timingRequest,
        guestCounts: data.guestCounts,
        childChargeAmount: data.childChargeAmount,
        infantChargeAmount: data.infantChargeAmount,
        subtotal: data.subtotal,
        baseSubtotal: data.baseSubtotal,
        discountPercent: data.discountPercent,
        discountLabel: data.discountLabel,
        discountAmount: data.discountAmount,
        gstRate: data.gstRate,
        gstAmount: data.gstAmount,
        totalAmount: data.totalAmount,
        platformCommissionRate: data.platformCommissionRate,
        platformCommissionAmount: data.platformCommissionAmount,
        hostNetEarnings: data.hostNetEarnings,
        status: "held",
        paymentStatus: "unpaid",
        heldAt: now,
        holdExpiresAt,
      });
    }

    return {
      ok: true,
      booking: heldBooking,
      listing,
      data,
    };
  } finally {
    await releaseListingBookingLock(listing._id, lockToken);
  }
}

async function releaseRoomHold(bookingId) {
  if (!bookingId || !mongoose.isValidObjectId(bookingId)) return null;
  return Booking.findOneAndUpdate(
    {
      _id: bookingId,
      status: "held",
      paymentStatus: "unpaid",
    },
    {
      $set: { status: "cancelled" },
      $unset: { holdExpiresAt: 1 },
    },
    { returnDocument: "after" },
  );
}

async function finalizePaidBooking(booking) {
  const initialBooking = await Booking.findById(booking._id);
  if (!initialBooking) {
    throw new Error("Booking not found while finalizing payment.");
  }
  if (initialBooking.status === "confirmed") {
    return { confirmed: true, refunded: false, notify: false };
  }
  if (
    initialBooking.status === "cancelled" &&
    initialBooking.paymentStatus === "refunded"
  ) {
    return { confirmed: false, refunded: true, notify: false };
  }
  if (
    initialBooking.paymentStatus !== "paid" ||
    !["held", "pending", "awaiting_payment", "cancelled"].includes(initialBooking.status)
  ) {
    throw new Error("Booking is not ready for payment finalization.");
  }

  const listingId = initialBooking.listing?._id || initialBooking.listing;
  const { listing, lockToken } = await acquireListingBookingLock(listingId);

  let refundClaim = null;
  let refundReason = "No rooms available after payment";
  try {
    const currentBooking = await Booking.findById(initialBooking._id);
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
      currentBooking.paymentStatus !== "paid" ||
      !["held", "pending", "awaiting_payment", "cancelled"].includes(currentBooking.status)
    ) {
      throw new Error("Booking is not ready for payment finalization.");
    }

    const now = new Date();
    await expireStaleListingHolds(listingId, now);

    const canConfirmHeldOrPending = currentBooking.status !== "cancelled";
    const availability = canConfirmHeldOrPending
      ? await checkBookingAvailability({
          listing,
          guestId: currentBooking.guest?._id || currentBooking.guest,
          checkIn: currentBooking.checkIn,
          checkOut: currentBooking.checkOut,
          startAt: currentBooking.startAt,
          endAt: currentBooking.endAt,
          roomsRequested: Math.max(1, Number(currentBooking.roomsBooked) || 1),
          bookingForSomeoneElse: Boolean(currentBooking.bookingForSomeoneElse),
          guestPhone: currentBooking.guestPhone || "",
          guestEmail: currentBooking.guestEmail || "",
          excludeBookingId: currentBooking._id,
          statusFilter: buildActiveInventoryFilter(now, { includePending: false }),
          now,
        })
      : { available: false, reason: "hold-expired" };

    if (availability.available) {
      const confirmedAt = currentBooking.confirmedAt || new Date();
      const creds = ensureBookingCheckInCredentials(currentBooking);
      const confirmedBooking = await Booking.findOneAndUpdate(
        {
          _id: currentBooking._id,
          status: { $in: ["held", "pending", "awaiting_payment"] },
          paymentStatus: "paid",
          refundPendingAt: { $exists: false },
        },
        {
          $set: {
            status: "confirmed",
            confirmedAt,
            checkInSecret: creds.checkInSecret,
            checkInPinHash: creds.checkInPinHash,
          },
          $unset: { refundPendingAt: 1, holdExpiresAt: 1 },
        },
        { returnDocument: "after" },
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

    if (currentBooking.status === "cancelled") {
      refundReason = "Room hold expired before payment verification";
    }

    // Claim refund once while holding the lock, then release the lock before Razorpay I/O.
    refundClaim = await claimPaidBookingRefund(currentBooking._id, [
      "held",
      "pending",
      "awaiting_payment",
      "cancelled",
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
  } finally {
    await releaseListingBookingLock(listingId, lockToken);
  }

  try {
    await processPaidBookingRefund(refundClaim, refundReason);
    refundClaim.status = "cancelled";
    refundClaim.set("refundPendingAt", undefined);
    refundClaim.set("holdExpiresAt", undefined);
    await refundClaim.save();
    return { confirmed: false, refunded: true, notify: true };
  } catch (err) {
    await Booking.findByIdAndUpdate(refundClaim._id, {
      $unset: { refundPendingAt: 1 },
    }).catch(() => {});
    throw err;
  }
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

  if (booking.status === "awaiting_payment" || booking.status === "held") {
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
    const listingId = booking.listing._id;
    const { lockToken } = await acquireListingBookingLock(listingId);
    try {
      const freshBooking = await Booking.findById(booking._id).populate("listing");
      if (!freshBooking || !freshBooking.listing) {
        req.flash("error", "Booking not found.");
        return res.redirect(redirectTarget);
      }
      if (freshBooking.status === "cancelled") {
        req.flash("error", "This booking was already cancelled by the guest.");
        return res.redirect(redirectTarget);
      }
      if (freshBooking.paymentStatus === "paid") {
        req.flash("error", "Paid bookings are confirmed automatically when rooms are available.");
        return res.redirect(redirectTarget);
      }

      const totalRooms = getListingCapacity(freshBooking.listing);
      const requestedRooms = Math.max(1, Math.floor(Number(freshBooking.roomsBooked) || 1));
      const now = new Date();
      const targetStart = resolveBookingStartAt(freshBooking);
      const targetEnd = resolveBookingEndAt(freshBooking);
      await expireStaleListingHolds(listingId, now);
      await expireStaleExtensionHolds(listingId, now);
      const inventory = await getListingActiveInventory({
        listingId,
        startAt: targetStart,
        endAt: targetEnd,
        now,
        includePending: false,
        excludeBookingId: freshBooking._id,
      });

      const peakConfirmed = getPeakConcurrentBookings(
        inventory.intervals,
        targetStart,
        targetEnd,
      );

      if (peakConfirmed + requestedRooms > totalRooms) {
        req.flash(
          "error",
          "Cannot confirm: all rooms are already confirmed, held, or blocked for these dates.",
        );
        return res.redirect(redirectTarget);
      }

      freshBooking.status = "confirmed";
      freshBooking.confirmedAt = new Date();
      const creds = ensureBookingCheckInCredentials(freshBooking);
      freshBooking.checkInSecret = creds.checkInSecret;
      freshBooking.checkInPinHash = creds.checkInPinHash;
      await freshBooking.save();
    } finally {
      await releaseListingBookingLock(listingId, lockToken);
    }
  } else {
    booking.status = status;
    await booking.save();
  }
  await mailerService.sendBookingStatusUpdateEmail(booking._id, {
    eventType: status,
  });
  req.flash("success", `Booking ${status === "confirmed" ? "confirmed" : "declined"}.`);
  res.redirect(redirectTarget);
};

async function validateBookingCreationInput({
  listingId,
  userId,
  bookingPayload,
  skipAvailabilityCheck = false,
}) {
  const {
    guestName,
    guestNames,
    guestAges,
    guestGenders,
    guestEmail,
    guestPhone,
    bookingForSomeoneElse: rawBookingForSomeoneElse,
    checkIn,
    checkOut,
    startAt,
    endAt,
    startTime,
    endTime,
    guests,
    adults,
    children,
    infants,
    roomsBooked: rawRoomsBooked,
    arrivalTime: rawArrivalTime,
    specialRequests: rawSpecialRequests,
    earlyCheckInRequested: rawEarlyCheckInRequested,
    lateCheckOutRequested: rawLateCheckOutRequested,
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
  if (listing.isArchived) {
    return {
      ok: false,
      statusCode: 409,
      message: "This stay is currently paused or archived and not accepting bookings.",
      redirectUrl: `/listings/${listing.slug || listingId}`,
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

  const interval = resolveStayInterval({
    checkIn,
    checkOut,
    startAt,
    endAt,
    startTime,
    endTime,
  });
  const startDate = interval.checkInDate;
  const endDate = interval.checkOutDate;
  const todayIst = getTodayIst();
  const now = new Date();
  if (
    !startDate ||
    !endDate ||
    !interval.startAt ||
    !interval.endAt
  ) {
    return {
      ok: false,
      statusCode: 400,
      message: "Choose valid check-in and check-out dates and times.",
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }
  if (startDate < todayIst || interval.startAt <= now) {
    return {
      ok: false,
      statusCode: 400,
      message: "Choose a future check-in date and time in IST.",
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }
  if (interval.endAt <= interval.startAt) {
    return {
      ok: false,
      statusCode: 400,
      message: "Check-out date and time must be after check-in.",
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

  const totalListingRooms = getListingCapacity(listing);
  const requestedRooms =
    rawRoomsBooked === undefined || rawRoomsBooked === null || rawRoomsBooked === ""
      ? 1
      : Number(rawRoomsBooked);
  if (
    !Number.isInteger(requestedRooms) ||
    requestedRooms < 1 ||
    requestedRooms > totalListingRooms
  ) {
    return {
      ok: false,
      statusCode: 400,
      message: `Select between 1 and ${totalListingRooms} ${totalListingRooms === 1 ? "room" : "rooms"}.`,
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }

  const smartCounts = normalizeSmartGuestCounts({
    guests,
    adults,
    children,
    infants,
  });
  const guestLimitCheck = validateListingGuestCounts({
    listing,
    roomsBooked: requestedRooms,
    counts: smartCounts,
  });
  if (!guestLimitCheck.ok) {
    return {
      ok: false,
      statusCode: 400,
      message: guestLimitCheck.message,
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }
  const guestCount = guestLimitCheck.totalGuests;

  let normalizedGuestNames = normalizeBookingGuestNames(
    { guestName, guestNames },
    guestCount,
  );
  let normalizedGuestDetails = null;
  if (normalizedGuestNames) {
    normalizedGuestDetails = normalizeBookingGuestDetails(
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
        message: "Enter valid optional guest details (age 0–120).",
        redirectUrl: `/listings/${listingId}#booking`,
      };
    }
  } else {
    // Minimal booking flow: only Primary Guest Name + Phone + Email required at booking time.
    const primaryCandidate = String(
      (Array.isArray(guestNames) ? guestNames[0] : guestNames) || guestName || "",
    ).trim();
    if (primaryCandidate.length < 2 || primaryCandidate.length > 80) {
      return {
        ok: false,
        statusCode: 400,
        message: "Enter the primary guest full name (2–80 characters).",
        redirectUrl: `/listings/${listingId}#booking`,
      };
    }
    normalizedGuestNames = [primaryCandidate];
    normalizedGuestDetails = [
      {
        name: primaryCandidate,
        category: "adult",
        age: null,
        gender: "",
        isPrimary: true,
      },
    ];
  }

  const bookingForSomeoneElse = parseBookingForSomeoneElseFlag(
    rawBookingForSomeoneElse,
  );
  const normalizedGuestEmail = normalizeEmailForBooking(guestEmail);
  if (!bookingForSomeoneElse && !normalizedGuestEmail) {
    return {
      ok: false,
      statusCode: 400,
      message: "Enter a valid email address.",
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }
  if (normalizedGuestEmail && !EMAIL_REGEX.test(normalizedGuestEmail)) {
    return {
      ok: false,
      statusCode: 400,
      message: "Enter a valid email address.",
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }

  const normalizedGuestPhone = normalizePhoneForBooking(guestPhone);
  if (!PHONE_10_DIGIT_REGEX.test(normalizedGuestPhone)) {
    return {
      ok: false,
      statusCode: 400,
      message: "Enter a valid 10-digit phone number.",
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }

  const arrivalTime = String(rawArrivalTime || "").trim();
  if (arrivalTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(arrivalTime)) {
    return {
      ok: false,
      statusCode: 400,
      message: "Enter a valid arrival time (HH:MM).",
      redirectUrl: `/listings/${listingId}#booking`,
    };
  }

  const specialRequests = String(rawSpecialRequests || "")
    .trim()
    .slice(0, 500);
  const parseRequestBool = (v) =>
    v === true || v === "true" || v === "on" || v === "1";
  const earlyCheckInRequested = parseRequestBool(rawEarlyCheckInRequested);
  const lateCheckOutRequested = parseRequestBool(rawLateCheckOutRequested);
  const timingRequest = {
    earlyCheckInRequested,
    lateCheckOutRequested,
    status:
      earlyCheckInRequested || lateCheckOutRequested ? "pending" : "none",
  };

  const quote = priceQuote({
    listing,
    nightlyRate: nightlyPrice,
    startAt: interval.startAt,
    endAt: interval.endAt,
    roomsBooked: requestedRooms,
    children: smartCounts.children,
    infants: smartCounts.infants,
  });
  const totalAmount = quote.totalAmount;
  const commission = computeBookingCommissionSnapshot({
    subtotal: quote.subtotal,
    totalAmount,
  });
  const data = {
    guestName: normalizedGuestDetails[0].name,
    guestNames: normalizedGuestNames,
    guestDetails: normalizedGuestDetails,
    guestEmail: normalizedGuestEmail,
    guestPhone: normalizedGuestPhone,
    bookingForSomeoneElse,
    checkIn: startDate,
    checkOut: endDate,
    startAt: interval.startAt,
    endAt: interval.endAt,
    guests: guestCount,
    roomsBooked: requestedRooms,
    arrivalTime,
    specialRequests,
    timingRequest,
    guestCounts: {
      adults: smartCounts.adults,
      children: smartCounts.children,
      infants: smartCounts.infants,
    },
    childChargeAmount: quote.childChargeAmount || 0,
    infantChargeAmount: quote.infantChargeAmount || 0,
    subtotal: quote.subtotal,
    baseSubtotal: quote.baseSubtotal,
    discountPercent: quote.discountPercent,
    discountLabel: quote.discountLabel,
    discountAmount: quote.discountAmount,
    gstRate: quote.gstRate,
    gstAmount: quote.gstAmount,
    totalAmount,
    platformCommissionRate: commission.commissionRate,
    platformCommissionAmount: commission.commissionAmount,
    hostNetEarnings: commission.netEarnings,
  };
  if (!skipAvailabilityCheck) {
    const availability = await checkBookingAvailability({
      listing,
      guestId: userId,
      checkIn: startDate,
      checkOut: endDate,
      startAt: interval.startAt,
      endAt: interval.endAt,
      roomsRequested: requestedRooms,
      bookingForSomeoneElse,
      guestPhone: normalizedGuestPhone,
      guestEmail: normalizedGuestEmail,
    });

    if (!availability.available) {
      return {
        ok: false,
        statusCode: 409,
        message: formatBookingAvailabilityMessage(availability),
        redirectUrl: `/listings/${listingId}#booking`,
        listing,
        data,
      };
    }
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
  if (!razorpayService.isRazorpayConfigured()) {
    return res.status(503).json({
      ok: false,
      message:
        "Razorpay test API keys are not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
    });
  }

  const holdResult = await acquireRoomHold({
    listingId: id,
    userId: req.user._id,
    bookingPayload: req.body?.booking,
  });

  if (!holdResult.ok) {
    return res
      .status(holdResult.statusCode)
      .json({ ok: false, message: holdResult.message });
  }

  const { booking: heldBooking, listing, data } = holdResult;
  const amountInPaise = Math.round(Number(data.totalAmount) * 100);
  if (!Number.isFinite(amountInPaise) || amountInPaise < 100) {
    await releaseRoomHold(heldBooking._id);
    return res.status(400).json({
      ok: false,
      message:
        "Invalid booking amount (minimum payable amount is INR 1 / 100 paise).",
    });
  }

  let order;
  try {
    order = await razorpayService.createRazorpayOrder({
      amountInPaise,
      receipt: `sp_${formatBookingRef(heldBooking._id)}`,
      notes: {
        bookingId: String(heldBooking._id),
        listingId: String(listing._id),
        guestId: String(req.user._id),
        checkIn: formatIsoIstDate(data.checkIn),
        checkOut: formatIsoIstDate(data.checkOut),
        startAt: data.startAt.toISOString(),
        endAt: data.endAt.toISOString(),
        guests: String(data.guests),
        roomsBooked: String(data.roomsBooked),
        bookingForSomeoneElse: data.bookingForSomeoneElse ? "1" : "0",
        guestName: String(data.guestName || "").slice(0, 80),
        guestPhone: String(data.guestPhone || ""),
        guestEmail: String(data.guestEmail || "").slice(0, 120),
        totalAmount: String(data.totalAmount),
      },
    });
  } catch (err) {
    await releaseRoomHold(heldBooking._id);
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

  heldBooking.razorpayOrderId = order.id;
  heldBooking.holdExpiresAt = new Date(Date.now() + HOLD_DURATION_MS);
  await heldBooking.save();

  const pendingMap = prunePendingCheckouts(req.session);
  pendingMap[order.id] = {
    bookingId: String(heldBooking._id),
    listingId: String(listing._id),
    guestId: String(req.user._id),
    guestName: data.guestName,
    guestNames: data.guestNames,
    guestAges: data.guestDetails.map(({ age }) => age),
    guestGenders: data.guestDetails.map(({ gender }) => gender),
    guestEmail: data.guestEmail,
    guestPhone: data.guestPhone,
    bookingForSomeoneElse: Boolean(data.bookingForSomeoneElse),
    checkIn: formatIsoIstDate(data.checkIn),
    checkOut: formatIsoIstDate(data.checkOut),
    startAt: data.startAt.toISOString(),
    endAt: data.endAt.toISOString(),
    roomsBooked: data.roomsBooked,
    adults: data.guestCounts?.adults ?? data.guests,
    children: data.guestCounts?.children ?? 0,
    infants: data.guestCounts?.infants ?? 0,
    arrivalTime: data.arrivalTime || "",
    specialRequests: data.specialRequests || "",
    earlyCheckInRequested: Boolean(data.timingRequest?.earlyCheckInRequested),
    lateCheckOutRequested: Boolean(data.timingRequest?.lateCheckOutRequested),
    guests: data.guests,
    totalAmount: data.totalAmount,
    createdAt: Date.now(),
  };

  const { keyId } = razorpayService.getRazorpayCredentials();

  return res.json({
    ok: true,
    keyId,
    orderId: order.id,
    bookingId: String(heldBooking._id),
    holdExpiresAt: heldBooking.holdExpiresAt.toISOString(),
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
      ["held", "pending", "awaiting_payment"].includes(existingPaidBooking.status)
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

  // Atomically claim the payment on the held booking (no separate refund path).
  let bookingToFinalize = await Booking.findOneAndUpdate(
    {
      razorpayOrderId: orderId,
      listing: id,
      guest: req.user._id,
      paymentStatus: "unpaid",
      status: { $in: ["held", "awaiting_payment", "pending", "cancelled"] },
    },
    {
      $set: {
        paymentStatus: "paid",
        razorpayPaymentId: paymentId,
        razorpaySignature: signature,
        paidAt: new Date(),
      },
      $unset: { lastPaymentFailure: 1 },
    },
    { returnDocument: "after" },
  );

  if (!bookingToFinalize) {
    bookingToFinalize = await Booking.findOne({
      razorpayOrderId: orderId,
      listing: id,
      guest: req.user._id,
    });
  }

  if (!bookingToFinalize && draft && draft.listingId === String(id) && draft.guestId === String(req.user._id)) {
    const fallbackValidation = await validateBookingCreationInput({
      listingId: id,
      userId: req.user._id,
      bookingPayload: draft,
      skipAvailabilityCheck: true,
    });
    if (fallbackValidation.ok) {
      const { listing, data } = fallbackValidation;
      bookingToFinalize = await Booking.create({
        listing: listing._id,
        guest: req.user._id,
        guestName: data.guestName,
        guestNames: data.guestNames,
        guestDetails: data.guestDetails,
        guestEmail: data.guestEmail,
        guestPhone: data.guestPhone,
        bookingForSomeoneElse: Boolean(data.bookingForSomeoneElse),
        checkIn: data.checkIn,
        checkOut: data.checkOut,
        startAt: data.startAt,
        endAt: data.endAt,
        guests: data.guests,
        roomsBooked: data.roomsBooked,
        arrivalTime: data.arrivalTime,
        specialRequests: data.specialRequests,
        timingRequest: data.timingRequest,
        guestCounts: data.guestCounts,
        childChargeAmount: data.childChargeAmount,
        infantChargeAmount: data.infantChargeAmount,
        subtotal: data.subtotal,
        baseSubtotal: data.baseSubtotal,
        discountPercent: data.discountPercent,
        discountLabel: data.discountLabel,
        discountAmount: data.discountAmount,
        gstRate: data.gstRate,
        gstAmount: data.gstAmount,
        totalAmount: data.totalAmount,
        platformCommissionRate: data.platformCommissionRate,
        platformCommissionAmount: data.platformCommissionAmount,
        hostNetEarnings: data.hostNetEarnings,
        status: "pending",
        paymentStatus: "paid",
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signature,
        paidAt: new Date(),
      });
    }
  }

  if (!bookingToFinalize) {
    return res.status(400).json({
      ok: false,
      message: "Checkout session expired or does not match this listing.",
    });
  }

  delete pendingMap[orderId];

  let outcome;
  try {
    outcome = await finalizePaidBooking(bookingToFinalize);
  } catch (err) {
    console.error("Unable to finalize pre-booking payment:", {
      bookingId: String(bookingToFinalize._id),
      paymentId,
      error: err?.error || err?.message || err,
    });
    return res.status(502).json({
      ok: false,
      paymentStatus: "paid",
      message: `Payment succeeded but booking confirmation or refund could not be completed. Contact support with Payment ID ${paymentId}.`,
    });
  }
  const emailResults = await notifyPaidBookingOutcome(bookingToFinalize, outcome);
  const listingDoc = await Listing.findById(bookingToFinalize.listing).select("title").lean();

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
    bookingId: String(bookingToFinalize._id),
    receiptUrl: `/bookings/${bookingToFinalize._id}/receipt`,
    redirectUrl: `/bookings/${bookingToFinalize._id}`,
    emailSent: Array.isArray(emailResults)
      ? Boolean(emailResults[0]?.sent)
      : Boolean(emailResults?.sent),
    message: outcome.confirmed
      ? `Payment received and booking confirmed for ${listingDoc?.title || "your stay"}.`
      : outcome.processing
        ? "Your payment is confirmed and the availability check is still processing."
        : "Your room hold expired or rooms were unavailable, so your payment was refunded.",
  });
};

module.exports.recordPreBookingPaymentFailure = async (req, res) => {
  const { orderId, reason, code, paymentId } = req.body || {};
  if (orderId && req.session?.pendingBookingCheckouts?.[orderId]) {
    req.session.pendingBookingCheckouts[orderId].lastFailureAt = Date.now();
  }
  if (orderId) {
    const cleanOrderId = String(orderId).trim();
    const heldBooking = await Booking.findOne({
      razorpayOrderId: cleanOrderId,
      guest: req.user._id,
      status: "held",
      paymentStatus: "unpaid",
    });
    if (heldBooking) {
      heldBooking.lastPaymentFailure = {
        reason: String(reason || "Payment was cancelled or failed.").slice(0, 240),
        code: String(code || "PAYMENT_FAILED").slice(0, 80),
        orderId: cleanOrderId,
        paymentId: String(paymentId || "").slice(0, 80),
        failedAt: new Date(),
      };
      if (code === "CHECKOUT_DISMISSED") {
        heldBooking.status = "cancelled";
        heldBooking.holdExpiresAt = undefined;
      }
      await heldBooking.save();
    }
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
    bookingForSomeoneElse: Boolean(data.bookingForSomeoneElse),
    checkIn: data.checkIn,
    checkOut: data.checkOut,
    startAt: data.startAt,
    endAt: data.endAt,
    guests: data.guests,
    roomsBooked: data.roomsBooked,
    arrivalTime: data.arrivalTime,
    specialRequests: data.specialRequests,
    timingRequest: data.timingRequest,
    guestCounts: data.guestCounts,
    childChargeAmount: data.childChargeAmount,
    infantChargeAmount: data.infantChargeAmount,
    subtotal: data.subtotal,
    baseSubtotal: data.baseSubtotal,
    discountPercent: data.discountPercent,
    discountLabel: data.discountLabel,
    discountAmount: data.discountAmount,
    gstRate: data.gstRate,
    gstAmount: data.gstAmount,
    totalAmount: data.totalAmount,
    platformCommissionRate: data.platformCommissionRate,
    platformCommissionAmount: data.platformCommissionAmount,
    hostNetEarnings: data.hostNetEarnings,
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
    .populate("guest", "username email phone privacySettings isDeleted");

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
  const listingIdForHold = booking.listing?._id || booking.listing;
  const now = new Date();
  if (listingIdForHold) {
    await expireStaleExtensionHolds(listingIdForHold, now);
  }
  const extensionTarget6h = resolveExtensionTarget({
    booking,
    type: "hours_6",
    now,
  });
  const canExtendBooking = Boolean(
    isBookingGuest &&
      booking.listing &&
      extensionTarget6h.ok,
  );
  const activeExtensionHold =
    canExtendBooking
      ? await BookingExtensionHold.findOne({
          bookingId: booking._id,
          guestId: req.user._id,
          status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
          expiresAt: { $gt: now },
        })
          .sort({ createdAt: -1 })
          .lean()
      : null;

  const bookingForView =
    isListingHost && !isBookingGuest
      ? sanitizeBookingContactForViewer(booking, req.user._id)
      : booking;

  res.render("users/booking-details.ejs", {
    booking: bookingForView,
    isListingHost,
    canCancelBooking,
    canExtendBooking,
    activeExtensionHold,
    checkInAccess: isBookingGuest
      ? resolveBookingCheckInAccess(booking, { now })
      : null,
    guestCompletion: computeGuestCompletionStatus(booking),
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

  if (!razorpayService.isRazorpayConfigured()) {
    return res.status(503).json({
      ok: false,
      message:
        "Razorpay test API keys are not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
    });
  }

  const wasAwaitingPayment = booking.status === "awaiting_payment";
  let effectiveBooking = booking;
  let effectiveListing = await Listing.findById(booking.listing?._id || booking.listing);
  if (booking.status === "awaiting_payment" || booking.status === "held") {
    const incomingChanges =
      req.body?.booking && typeof req.body.booking === "object"
        ? req.body.booking
        : {};
    const holdResult = await acquireRoomHold({
      listingId: booking.listing?._id || booking.listing,
      userId: req.user._id,
      bookingPayload: {
        guestName: incomingChanges.guestName ?? booking.guestName,
        guestNames:
          incomingChanges.guestNames ??
          (booking.guestNames?.length ? booking.guestNames : [booking.guestName]),
        guestAges:
          incomingChanges.guestAges ??
          (booking.guestDetails || []).map((g) => g.age),
        guestGenders:
          incomingChanges.guestGenders ??
          (booking.guestDetails || []).map((g) => g.gender),
        guestEmail: incomingChanges.guestEmail ?? booking.guestEmail,
        guestPhone: incomingChanges.guestPhone ?? booking.guestPhone,
        bookingForSomeoneElse:
          incomingChanges.bookingForSomeoneElse ?? booking.bookingForSomeoneElse,
        checkIn: incomingChanges.checkIn ?? booking.checkIn,
        checkOut: incomingChanges.checkOut ?? booking.checkOut,
        startTime: incomingChanges.startTime,
        endTime: incomingChanges.endTime,
        startAt: incomingChanges.startAt ?? (incomingChanges.checkIn ? undefined : booking.startAt),
        endAt: incomingChanges.endAt ?? (incomingChanges.checkOut ? undefined : booking.endAt),
        roomsBooked: incomingChanges.roomsBooked ?? (booking.roomsBooked || 1),
        adults:
          incomingChanges.adults ??
          booking.guestCounts?.adults ??
          booking.guests,
        children:
          incomingChanges.children ??
          booking.guestCounts?.children ??
          0,
        infants:
          incomingChanges.infants ??
          booking.guestCounts?.infants ??
          0,
        guests: incomingChanges.guests ?? booking.guests,
        arrivalTime: incomingChanges.arrivalTime ?? booking.arrivalTime,
        specialRequests: incomingChanges.specialRequests ?? booking.specialRequests,
        earlyCheckInRequested:
          incomingChanges.earlyCheckInRequested ??
          booking.timingRequest?.earlyCheckInRequested,
        lateCheckOutRequested:
          incomingChanges.lateCheckOutRequested ??
          booking.timingRequest?.lateCheckOutRequested,
      },
      existingBookingId: booking._id,
    });
    if (!holdResult.ok) {
      return res
        .status(holdResult.statusCode)
        .json({ ok: false, message: holdResult.message });
    }
    effectiveBooking = holdResult.booking;
    effectiveListing = holdResult.listing || effectiveListing;
  } else if (!effectiveListing) {
    return res.status(404).json({ ok: false, message: "Listing not found." });
  }

  const amountInPaise = Math.round(Number(effectiveBooking.totalAmount) * 100);
  if (!Number.isFinite(amountInPaise) || amountInPaise < 100) {
    if (booking.status === "awaiting_payment" || booking.status === "held") {
      await releaseRoomHold(effectiveBooking._id);
    }
    return res.status(400).json({
      ok: false,
      message: "Invalid booking amount (minimum payable amount is INR 1 / 100 paise).",
    });
  }

  let order;
  try {
    order = await razorpayService.createRazorpayOrder({
      amountInPaise,
      receipt: `sp_${formatBookingRef(effectiveBooking._id)}`,
      notes: {
        bookingId: String(effectiveBooking._id),
        listingId: String(effectiveListing?._id || effectiveBooking.listing?._id || effectiveBooking.listing || ""),
        totalAmount: String(effectiveBooking.totalAmount),
      },
    });
  } catch (err) {
    if (wasAwaitingPayment) {
      await Booking.findOneAndUpdate(
        { _id: effectiveBooking._id, status: "held", paymentStatus: "unpaid" },
        { $set: { status: "awaiting_payment" }, $unset: { holdExpiresAt: 1 } },
      ).catch(() => {});
    } else {
      await releaseRoomHold(effectiveBooking._id);
    }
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

  await Booking.findByIdAndUpdate(effectiveBooking._id, {
    $set: {
      razorpayOrderId: order.id,
      holdExpiresAt: new Date(Date.now() + HOLD_DURATION_MS),
    },
  });

  const { keyId } = razorpayService.getRazorpayCredentials();

  return res.json({
    ok: true,
    keyId,
    orderId: order.id,
    amount: order.amount,
    currency: order.currency || "INR",
    bookingId: String(effectiveBooking._id),
    listingTitle: effectiveListing?.title || booking.listing?.title || "StayPoint Stay",
    prefill: {
      name: effectiveBooking.guestName || booking.guest?.username || "",
      email: booking.guest?.email || effectiveBooking.guestEmail || "",
      contact: effectiveBooking.guestPhone || booking.guest?.phone || "",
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

  const isSignatureValid = razorpayService.verifyRazorpaySignature({
    orderId: String(orderId).trim(),
    paymentId: String(paymentId).trim(),
    signature: String(signature).trim(),
  });

  if (!isSignatureValid) {
    if (booking.paymentStatus === "unpaid") {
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
    }
    return res.status(400).json({
      ok: false,
      message: "Payment verification failed: invalid Razorpay signature.",
    });
  }

  if (booking.paymentStatus === "paid") {
    if (booking.razorpayPaymentId === String(paymentId).trim()) {
      if (["held", "pending", "awaiting_payment"].includes(booking.status)) {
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

  // Atomically mark unpaid -> paid while preserving hold/status for finalizePaidBooking.
  const updatedBooking = await Booking.findOneAndUpdate(
    {
      _id: booking._id,
      paymentStatus: "unpaid",
      status: { $in: ["held", "awaiting_payment", "pending"] },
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
    { returnDocument: "after" },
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

    let extensionHold =
      notes.purpose === "booking_extension" &&
      notes.extensionHoldId &&
      mongoose.isValidObjectId(notes.extensionHoldId)
        ? await BookingExtensionHold.findById(notes.extensionHoldId)
        : null;
    if (!extensionHold && orderId) {
      extensionHold = await BookingExtensionHold.findOne({
        razorpayOrderId: orderId,
      });
    }
    if (extensionHold) {
      const extResult = await finalizeExtensionHoldPayment({
        holdId: extensionHold._id,
        orderId,
        paymentId,
        verifiedAmountPaise: paymentEntity.amount || orderEntity.amount || null,
        source: "webhook",
      });
      if (!extResult.ok) {
        if (extResult.statusCode && extResult.statusCode >= 500) {
          return res.status(extResult.statusCode).json({
            ok: false,
            message: extResult.message,
          });
        }
        return res.json({
          ok: true,
          reconciled: false,
          type: "booking_extension",
          reason: extResult.message,
          event: eventName,
        });
      }
      return res.json({
        ok: true,
        reconciled: true,
        alreadyPaid: Boolean(extResult.alreadyPaid),
        refunded: Boolean(extResult.refunded),
        type: "booking_extension",
        holdId: String(extensionHold._id),
        bookingId: String(extensionHold.bookingId),
        event: eventName,
      });
    }

    let booking = orderId
      ? await Booking.findOne({ razorpayOrderId: orderId })
      : null;
    if (!booking && notes.bookingId && mongoose.isValidObjectId(notes.bookingId)) {
      booking = await Booking.findById(notes.bookingId);
    }

    if (booking) {
      let paidBooking = null;
      if (
        booking.paymentStatus === "unpaid" &&
        ["held", "awaiting_payment", "pending", "cancelled"].includes(booking.status)
      ) {
        paidBooking = await Booking.findOneAndUpdate(
          {
            _id: booking._id,
            paymentStatus: "unpaid",
            status: { $in: ["held", "awaiting_payment", "pending", "cancelled"] },
          },
          {
            $set: {
              paymentStatus: "paid",
              razorpayOrderId: orderId || booking.razorpayOrderId,
              razorpayPaymentId: paymentId,
              paidAt: new Date(),
            },
            $unset: { lastPaymentFailure: 1 },
          },
          { returnDocument: "after" },
        );
      } else if (
        booking.paymentStatus === "paid" &&
        ["held", "pending", "awaiting_payment", "confirmed", "cancelled"].includes(booking.status)
      ) {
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
      const webhookIsThirdParty = parseBookingForSomeoneElseFlag(
        notes.bookingForSomeoneElse,
      );
      const [guestUser, check] = await Promise.all([
        User.findById(notes.guestId).select("username email phone").lean(),
        validateBookingCreationInput({
          listingId: notes.listingId,
          userId: new mongoose.Types.ObjectId(notes.guestId),
          skipAvailabilityCheck: true,
          bookingPayload: {
            bookingForSomeoneElse: webhookIsThirdParty,
            guestName: webhookIsThirdParty
              ? notes.guestName || guestUserFallbackName(paymentEntity)
              : guestUserFallbackName(paymentEntity),
            guestEmail: webhookIsThirdParty
              ? notes.guestEmail || ""
              : paymentEntity.email || "",
            guestPhone: webhookIsThirdParty
              ? notes.guestPhone || normalizeWebhookPhone(paymentEntity.contact)
              : normalizeWebhookPhone(paymentEntity.contact),
            checkIn: notes.checkIn,
            checkOut: notes.checkOut,
            startAt: notes.startAt,
            endAt: notes.endAt,
            roomsBooked: notes.roomsBooked || "1",
            guests: notes.guests || "1",
          },
        }),
      ]);

      if (guestUser && check.listing && check.data) {
        const created = await Booking.create({
          listing: check.listing._id,
          guest: guestUser._id,
          guestName: webhookIsThirdParty
            ? check.data.guestName
            : guestUser.username || check.data.guestName || "Guest",
          guestNames: check.data.guestNames,
          guestDetails: check.data.guestDetails,
          guestEmail: webhookIsThirdParty
            ? check.data.guestEmail
            : (guestUser.email || check.data.guestEmail || "").toLowerCase(),
          guestPhone: webhookIsThirdParty
            ? check.data.guestPhone
            : guestUser.phone || check.data.guestPhone || "0000000000",
          bookingForSomeoneElse: webhookIsThirdParty,
          checkIn: check.data.checkIn,
          checkOut: check.data.checkOut,
          startAt: check.data.startAt,
          endAt: check.data.endAt,
          guests: check.data.guests,
          roomsBooked: check.data.roomsBooked,
          subtotal: check.data.subtotal,
          baseSubtotal: check.data.baseSubtotal,
          discountPercent: check.data.discountPercent,
          discountLabel: check.data.discountLabel,
          discountAmount: check.data.discountAmount,
          gstRate: check.data.gstRate,
          gstAmount: check.data.gstAmount,
          totalAmount: check.data.totalAmount,
          platformCommissionRate: check.data.platformCommissionRate,
          platformCommissionAmount: check.data.platformCommissionAmount,
          hostNetEarnings: check.data.hostNetEarnings,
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

  if (eventName === "payment.failed") {
    const paymentEntity = payload.payment?.entity || {};
    const orderEntity = payload.order?.entity || {};
    const orderId = String(paymentEntity.order_id || orderEntity.id || "").trim();
    const notes = {
      ...(orderEntity.notes || {}),
      ...(paymentEntity.notes || {}),
    };
    if (orderId) {
      const extHold = await BookingExtensionHold.findOneAndUpdate(
        {
          razorpayOrderId: orderId,
          status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
          $or: [
            { razorpayPaymentId: { $exists: false } },
            { razorpayPaymentId: null },
            { razorpayPaymentId: "" },
          ],
        },
        {
          $set: {
            status: "CANCELLED",
            cancelledAt: new Date(),
            failureReason: String(
              paymentEntity.error_description || "Webhook payment failed",
            ).slice(0, 200),
          },
        },
        { returnDocument: "after" },
      );
      if (extHold) {
        logExtensionEvent("hold_cancelled_webhook_failed", {
          holdId: String(extHold._id),
          bookingId: String(extHold.bookingId),
          orderId,
        });
        return res.json({
          ok: true,
          cancelledHold: true,
          type: "booking_extension",
          holdId: String(extHold._id),
          event: eventName,
        });
      }
    }
    return res.json({ ok: true, received: true, event: eventName, notes });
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
    .populate("guest", "username email phone privacySettings isDeleted");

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

  const receiptBooking = isBookingGuest
    ? booking
    : sanitizeBookingContactForViewer(booking, req.user._id, hostId);
  const pdfBuffer = await generatePaymentReceiptPdf(receiptBooking, {
    includeCheckInPass: isBookingGuest,
  });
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

  if (booking.status === "awaiting_payment" || booking.status === "held") {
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
      await Booking.findByIdAndUpdate(refundClaim._id, {
        $unset: { refundPendingAt: 1 },
      }).catch(() => {});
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

function applyBufferToExtensionIntervals(intervals, oldEndAt, bufferMs) {
  const oldEndMs = oldEndAt.getTime();
  return intervals.map((item) => {
    const startAt = resolveBookingStartAt(item) || new Date(item.startAt);
    const endAt = resolveBookingEndAt(item) || new Date(item.endAt);
    const roomsBooked = Math.max(1, Math.floor(Number(item?.roomsBooked) || 1));
    if (!startAt || !endAt) return item;
    if (bufferMs > 0 && startAt.getTime() >= oldEndMs) {
      return {
        startAt: new Date(Math.max(oldEndMs, startAt.getTime() - bufferMs)),
        endAt,
        roomsBooked,
      };
    }
    return { startAt, endAt, roomsBooked };
  });
}

async function evaluateExtensionUnderLock({
  booking,
  listing,
  type = "hours_6",
  endAt = null,
  excludeExtensionHoldId = null,
  now = new Date(),
}) {
  const target = resolveExtensionTarget({ booking, type, endAt, now });
  if (!target.ok) {
    return target;
  }

  const { oldEndAt, newEndAt } = target;
  await Promise.all([
    expireStaleListingHolds(listing._id, now),
    expireStaleExtensionHolds(listing._id, now),
  ]);

  const activeHoldFilter = {
    listingId: listing._id,
    status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
    expiresAt: { $gt: now },
    oldEndAt: { $lt: newEndAt },
    newEndAt: { $gt: oldEndAt },
  };
  if (excludeExtensionHoldId) {
    activeHoldFilter._id = { $ne: excludeExtensionHoldId };
  }

  const [otherBookings, otherHolds, otherBlocks] = await Promise.all([
    Booking.find({
      _id: { $ne: booking._id },
      listing: listing._id,
      $and: [
        buildActiveInventoryFilter(now),
        buildIntervalOverlapFilter(oldEndAt, newEndAt),
      ],
    })
      .select("checkIn checkOut startAt endAt roomsBooked")
      .lean(),
    BookingExtensionHold.find(activeHoldFilter)
      .select("oldEndAt newEndAt roomsBooked")
      .lean(),
    HostBlock.find({
      listingId: listing._id,
      status: "ACTIVE",
      startAt: { $lt: newEndAt },
      endAt: { $gt: oldEndAt },
    })
      .select("startAt endAt roomsBlocked")
      .lean(),
  ]);

  const rawIntervals = [
    ...otherBookings.map((b) => ({
      startAt: resolveBookingStartAt(b),
      endAt: resolveBookingEndAt(b),
      roomsBooked: Math.max(1, Math.floor(Number(b.roomsBooked) || 1)),
    })),
    ...otherHolds.map((h) => ({
      startAt: h.oldEndAt,
      endAt: h.newEndAt,
      roomsBooked: Math.max(1, Math.floor(Number(h.roomsBooked) || 1)),
    })),
    ...expandHostBlockIntervals(otherBlocks),
  ].filter((item) => item.startAt && item.endAt && item.endAt > item.startAt);

  const bufferMs = getListingTurnoverBufferMs(listing);
  const bufferedIntervals = applyBufferToExtensionIntervals(
    rawIntervals,
    oldEndAt,
    bufferMs,
  );
  const rooms = getListingCapacity(listing);
  const roomsNeeded = Math.max(1, Math.floor(Number(booking?.roomsBooked) || 1));
  const available = hasAvailableRoomCapacity(
    bufferedIntervals,
    rooms,
    oldEndAt,
    newEndAt,
    roomsNeeded,
  );

  if (!available) {
    const partialSuggestion = buildPartialExtensionSuggestion({
      listing,
      booking,
      intervals: rawIntervals,
      totalRooms: rooms,
      oldEndAt,
      requestedEndAt: newEndAt,
      bufferMs,
    });
    if (partialSuggestion) {
      const partialEndAt = new Date(partialSuggestion.endAt);
      const overlappingPartial = bufferedIntervals.filter(
        (i) => i.startAt < partialEndAt && i.endAt > oldEndAt,
      ).length;
      const partialRoomChange = rooms > 1 && overlappingPartial > 0;
      partialSuggestion.roomChangeRequired = partialRoomChange;
      partialSuggestion.roomChangeNotice = partialRoomChange
        ? "Room change may apply for the extended duration."
        : null;
    }

    const nearbyStays = buildNearbyStaysFallback({
      listing,
      oldEndAt,
      newEndAt,
    });

    return {
      ok: false,
      statusCode: 409,
      available: false,
      code: "EXTENSION_UNAVAILABLE",
      message: "No rooms are available for the full requested extension.",
      oldEndAt,
      newEndAt,
      partialSuggestion,
      nearbyStays,
    };
  }

  const quote = computeExtensionQuote({
    listing,
    booking,
    oldEndAt,
    newEndAt,
    extensionType: target.extensionType,
  });
  const overlappingOthers = bufferedIntervals.filter(
    (i) => i.startAt < newEndAt && i.endAt > oldEndAt,
  ).length;
  const roomChangeRequired = rooms > 1 && overlappingOthers > 0;

  return {
    ok: true,
    available: true,
    target,
    quote,
    roomChangeRequired,
    roomChangeNotice: roomChangeRequired
      ? "Room change may apply for the extended duration."
      : null,
  };
}

module.exports.checkBookingExtension = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ ok: false, message: "Invalid booking ID." });
  }

  const booking = await Booking.findById(id);
  if (!booking) {
    return res.status(404).json({ ok: false, message: "Booking not found." });
  }
  const guestId = booking.guest?._id || booking.guest;
  if (!guestId || !guestId.equals(req.user._id)) {
    return res.status(403).json({
      ok: false,
      message: "You can only extend your own booking.",
    });
  }

  const listingId = booking.listing?._id || booking.listing;
  const { type = "hours_6", endAt = null } = req.body || {};

  const { listing, lockToken } = await acquireListingBookingLock(listingId);
  if (!listing) {
    return res.status(404).json({ ok: false, message: "Listing not found." });
  }

  let evaluation;
  try {
    evaluation = await evaluateExtensionUnderLock({
      booking,
      listing,
      type,
      endAt,
    });
  } finally {
    await releaseListingBookingLock(listing._id, lockToken);
  }

  if (!evaluation.ok) {
    logExtensionEvent("availability_unavailable", {
      bookingId: String(booking._id),
      listingId: String(listing._id),
      type,
      hasPartialSuggestion: Boolean(evaluation.partialSuggestion),
    });
    return res.status(evaluation.statusCode || 409).json({
      ok: false,
      available: false,
      code: evaluation.code || "EXTENSION_UNAVAILABLE",
      message: evaluation.message,
      oldEndAt: evaluation.oldEndAt ? evaluation.oldEndAt.toISOString() : null,
      newEndAt: evaluation.newEndAt ? evaluation.newEndAt.toISOString() : null,
      partialSuggestion: evaluation.partialSuggestion || null,
      nearbyStays: evaluation.nearbyStays || null,
    });
  }

  const { target, quote, roomChangeRequired, roomChangeNotice } = evaluation;
  logExtensionEvent("availability_ok", {
    bookingId: String(booking._id),
    listingId: String(listing._id),
    type: target.extensionType,
    amount: quote.totalAmount,
    roomChangeRequired,
  });

  return res.json({
    ok: true,
    available: true,
    bookingId: String(booking._id),
    listingId: String(listing._id),
    extensionType: target.extensionType,
    oldEndAt: target.oldEndAt.toISOString(),
    newEndAt: target.newEndAt.toISOString(),
    durationLabel: quote.durationLabel,
    nightlyRate: quote.nightlyRate,
    pricingMode: quote.pricingMode,
    pricingRuleLabel: quote.pricingRuleLabel,
    pricingFormulaDetail: quote.pricingFormulaDetail,
    hourlyRateApplied: quote.hourlyRateApplied,
    minChargeApplied: quote.minChargeApplied,
    capApplied: quote.capApplied,
    baseSubtotal: quote.baseSubtotal,
    discountPercent: quote.discountPercent,
    discountLabel: quote.discountLabel,
    discountAmount: quote.discountAmount,
    subtotal: quote.subtotal,
    gstRate: quote.gstRate,
    gstPercent: quote.gstPercent,
    gstLabel: quote.gstLabel,
    gstAmount: quote.gstAmount,
    totalAmount: quote.totalAmount,
    roomChangeRequired,
    roomChangeNotice,
  });
};

module.exports.createBookingExtensionHold = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ ok: false, message: "Invalid booking ID." });
  }
  if (!razorpayService.isRazorpayConfigured()) {
    return res.status(503).json({
      ok: false,
      message:
        "Razorpay API keys are not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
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
      message: "You can only extend your own booking.",
    });
  }

  const listingId = booking.listing?._id || booking.listing;
  const { type = "hours_6", endAt = null } = req.body || {};

  let hold = null;
  let evaluation = null;
  let listingDoc = null;

  const { listing, lockToken } = await acquireListingBookingLock(listingId);
  if (!listing) {
    return res.status(404).json({ ok: false, message: "Listing not found." });
  }
  listingDoc = listing;

  try {
    const now = new Date();
    evaluation = await evaluateExtensionUnderLock({
      booking,
      listing,
      type,
      endAt,
      now,
    });

    if (!evaluation.ok) {
      logExtensionEvent("hold_rejected_unavailable", {
        bookingId: String(booking._id),
        listingId: String(listing._id),
        type,
      });
      return res.status(evaluation.statusCode || 409).json({
        ok: false,
        available: false,
        code: evaluation.code || "EXTENSION_UNAVAILABLE",
        message: evaluation.message,
        oldEndAt: evaluation.oldEndAt ? evaluation.oldEndAt.toISOString() : null,
        newEndAt: evaluation.newEndAt ? evaluation.newEndAt.toISOString() : null,
        partialSuggestion: evaluation.partialSuggestion || null,
        nearbyStays: evaluation.nearbyStays || null,
      });
    }

    const { target, quote, roomChangeRequired } = evaluation;
    const expiresAt = new Date(now.getTime() + EXTENSION_HOLD_DURATION_MS);

    hold = await BookingExtensionHold.create({
      bookingId: booking._id,
      listingId: listing._id,
      guestId: req.user._id,
      roomsBooked: Math.max(1, Math.floor(Number(booking.roomsBooked) || 1)),
      oldEndAt: target.oldEndAt,
      newEndAt: target.newEndAt,
      oldCheckOut: target.oldCheckOut,
      newCheckOut: target.newCheckOut,
      extensionType: target.extensionType,
      durationLabel: quote.durationLabel,
      pricingMode: quote.pricingMode,
      pricingRuleLabel: quote.pricingRuleLabel,
      hourlyRateApplied: quote.hourlyRateApplied,
      minChargeApplied: quote.minChargeApplied,
      baseSubtotal: quote.baseSubtotal,
      discountPercent: quote.discountPercent,
      discountLabel: quote.discountLabel,
      discountAmount: quote.discountAmount,
      subtotal: quote.subtotal,
      gstRate: quote.gstRate,
      gstAmount: quote.gstAmount,
      amount: quote.totalAmount,
      roomReassignmentRequired: roomChangeRequired,
      status: "PENDING",
      expiresAt,
    });

    logExtensionEvent("hold_created", {
      holdId: String(hold._id),
      bookingId: String(booking._id),
      listingId: String(listing._id),
      amount: hold.amount,
      expiresAt: expiresAt.toISOString(),
    });
  } finally {
    await releaseListingBookingLock(listing._id, lockToken);
  }

  const amountInPaise = Math.round(Number(hold.amount) * 100);
  if (!Number.isFinite(amountInPaise) || amountInPaise < 100) {
    await BookingExtensionHold.findByIdAndUpdate(hold._id, {
      $set: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        failureReason: "Invalid extension amount below INR 1",
      },
    });
    return res.status(400).json({
      ok: false,
      message: "Invalid extension amount (minimum payable amount is INR 1).",
    });
  }

  let order;
  try {
    order = await razorpayService.createRazorpayOrder({
      amountInPaise,
      receipt: `ext_${formatBookingRef(hold._id)}`,
      notes: {
        purpose: "booking_extension",
        extensionHoldId: String(hold._id),
        bookingId: String(booking._id),
        listingId: String(listingDoc._id),
        guestId: String(req.user._id),
        oldEndAt: hold.oldEndAt.toISOString(),
        newEndAt: hold.newEndAt.toISOString(),
        amount: String(hold.amount),
      },
    });
  } catch (err) {
    await BookingExtensionHold.findByIdAndUpdate(hold._id, {
      $set: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        failureReason: String(
          err?.error?.description || err?.message || "Razorpay order creation failed",
        ).slice(0, 200),
      },
    }).catch(() => {});
    logExtensionEvent("hold_released_order_failed", {
      holdId: String(hold._id),
      bookingId: String(booking._id),
      error: err?.error?.description || err?.message || "order-failed",
    });
    const statusCode = Number(err?.statusCode);
    return res.status(statusCode === 401 ? 401 : 502).json({
      ok: false,
      message:
        err?.error?.description ||
        err?.message ||
        "Unable to create Razorpay order for extension.",
    });
  }

  const updatedHold = await BookingExtensionHold.findOneAndUpdate(
    { _id: hold._id, status: "PENDING" },
    { $set: { razorpayOrderId: order.id, status: "PAYMENT_PROCESSING" } },
    { returnDocument: "after" },
  );

  const { quote, roomChangeRequired, roomChangeNotice } = evaluation;
  return res.json({
    ok: true,
    holdId: String(hold._id),
    bookingId: String(booking._id),
    orderId: order.id,
    amount: hold.amount,
    amountInPaise: order.amount,
    currency: order.currency || "INR",
    keyId: razorpayService.getRazorpayKeyId(),
    expiresAt: (updatedHold?.expiresAt || hold.expiresAt).toISOString(),
    durationLabel: quote.durationLabel,
    nightlyRate: quote.nightlyRate,
    hourlyRateApplied: quote.hourlyRateApplied,
    minChargeApplied: quote.minChargeApplied,
    pricingMode: quote.pricingMode,
    pricingRuleLabel: quote.pricingRuleLabel,
    pricingFormulaDetail: quote.pricingFormulaDetail,
    baseSubtotal: quote.baseSubtotal,
    discountPercent: quote.discountPercent,
    discountLabel: quote.discountLabel,
    discountAmount: quote.discountAmount,
    subtotal: quote.subtotal,
    gstAmount: quote.gstAmount,
    gstLabel: quote.gstLabel,
    totalAmount: quote.totalAmount,
    roomChangeRequired,
    roomChangeNotice,
    prefill: {
      name: booking.guestName || req.user.username || "",
      email: booking.guestEmail || req.user.email || "",
      contact: booking.guestPhone || "",
    },
    listing: {
      title: listingDoc.title || "StayPoint Stay",
      location: [listingDoc.location, listingDoc.country].filter(Boolean).join(", "),
    },
  });
};

async function finalizeExtensionHoldPayment({
  holdId = null,
  orderId = null,
  paymentId,
  signature = null,
  verifiedAmountPaise = null,
  source = "verify",
}) {
  if (!paymentId) {
    return { ok: false, statusCode: 400, message: "Missing Razorpay payment ID." };
  }

  let hold =
    holdId && mongoose.isValidObjectId(holdId)
      ? await BookingExtensionHold.findById(holdId)
      : null;
  if (!hold && orderId) {
    hold = await BookingExtensionHold.findOne({ razorpayOrderId: orderId });
  }
  if (!hold) {
    return { ok: false, statusCode: 404, message: "Extension hold not found." };
  }

  if (orderId && hold.razorpayOrderId && orderId !== hold.razorpayOrderId) {
    return {
      ok: false,
      statusCode: 400,
      message: "Razorpay order does not match this extension hold.",
    };
  }

  const expectedAmountPaise = Math.round(Number(hold.amount) * 100);
  if (
    verifiedAmountPaise !== null &&
    verifiedAmountPaise !== undefined &&
    Math.round(Number(verifiedAmountPaise)) !== expectedAmountPaise
  ) {
    return {
      ok: false,
      statusCode: 400,
      message: "Paid amount does not match the extension hold total.",
    };
  }

  if (hold.status === "PAID") {
    if (hold.razorpayPaymentId === paymentId) {
      const existingBooking = await Booking.findById(hold.bookingId);
      return {
        ok: true,
        alreadyPaid: true,
        extended: true,
        hold,
        booking: existingBooking,
      };
    }
    return {
      ok: false,
      statusCode: 409,
      message: "Extension hold was already paid with another payment ID.",
    };
  }

  const duplicatePaymentHold = await BookingExtensionHold.findOne({
    razorpayPaymentId: paymentId,
    _id: { $ne: hold._id },
  }).select("_id");
  if (duplicatePaymentHold) {
    return {
      ok: false,
      statusCode: 409,
      message: "This Razorpay payment ID was already applied to another extension.",
    };
  }

  // Atomically attach razorpayPaymentId before lock so expiry worker cannot discard captured payment.
  const claimedHold = await BookingExtensionHold.findOneAndUpdate(
    {
      _id: hold._id,
      status: { $in: ["PENDING", "PAYMENT_PROCESSING", "EXPIRED"] },
      $or: [
        { razorpayPaymentId: { $exists: false } },
        { razorpayPaymentId: null },
        { razorpayPaymentId: "" },
        { razorpayPaymentId: paymentId },
      ],
    },
    {
      $set: {
        razorpayPaymentId: paymentId,
        ...(signature ? { razorpaySignature: signature } : {}),
        ...(hold.status === "PENDING" ? { status: "PAYMENT_PROCESSING" } : {}),
      },
    },
    { returnDocument: "after" },
  );

  if (!claimedHold) {
    const latestHold = await BookingExtensionHold.findById(hold._id);
    if (latestHold?.status === "PAID" && latestHold.razorpayPaymentId === paymentId) {
      return {
        ok: true,
        alreadyPaid: true,
        extended: true,
        hold: latestHold,
        booking: await Booking.findById(latestHold.bookingId),
      };
    }
    return {
      ok: false,
      statusCode: 409,
      message: "Extension hold is no longer eligible for finalization.",
    };
  }

  let refundNeeded = false;
  let refundReason = "";
  let finalizedResult = null;

  const { listing, lockToken } = await acquireListingBookingLock(claimedHold.listingId);
  if (!listing) {
    return { ok: false, statusCode: 404, message: "Listing not found." };
  }

  try {
    const now = new Date();
    const currentHold = await BookingExtensionHold.findById(claimedHold._id);
    const booking = await Booking.findById(claimedHold.bookingId);
    if (!currentHold || !booking) {
      return { ok: false, statusCode: 404, message: "Booking or hold not found." };
    }

    if (
      currentHold.status === "PAID" ||
      booking.extensions?.some(
        (ext) =>
          String(ext.holdId) === String(currentHold._id) ||
          ext.razorpayPaymentId === paymentId,
      )
    ) {
      return {
        ok: true,
        alreadyPaid: true,
        extended: true,
        hold: currentHold,
        booking,
      };
    }

    if (currentHold.status === "CANCELLED") {
      refundNeeded = true;
      refundReason = "Extension hold was cancelled before payment finalization";
    } else if (booking.status !== "confirmed" || booking.paymentStatus !== "paid") {
      refundNeeded = true;
      refundReason = "Original booking is no longer active for extension";
    } else if (
      booking.endAt &&
      currentHold.oldEndAt &&
      Math.abs(new Date(booking.endAt).getTime() - new Date(currentHold.oldEndAt).getTime()) > 1000
    ) {
      refundNeeded = true;
      refundReason = "Booking check-out time changed before extension payment finalized";
    } else {
      await Promise.all([
        expireStaleListingHolds(listing._id, now),
        expireStaleExtensionHolds(listing._id, now),
      ]);

      // Re-check capacity across [oldEndAt, newEndAt) excluding current booking and this hold.
      const [otherBookings, otherHolds, otherBlocks] = await Promise.all([
        Booking.find({
          _id: { $ne: booking._id },
          listing: listing._id,
          $and: [
            buildActiveInventoryFilter(now, { includePending: false }),
            buildIntervalOverlapFilter(currentHold.oldEndAt, currentHold.newEndAt),
          ],
        })
          .select("checkIn checkOut startAt endAt roomsBooked")
          .lean(),
        BookingExtensionHold.find({
          _id: { $ne: currentHold._id },
          listingId: listing._id,
          status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
          expiresAt: { $gt: now },
          oldEndAt: { $lt: currentHold.newEndAt },
          newEndAt: { $gt: currentHold.oldEndAt },
        })
          .select("oldEndAt newEndAt roomsBooked")
          .lean(),
        HostBlock.find({
          listingId: listing._id,
          status: "ACTIVE",
          startAt: { $lt: currentHold.newEndAt },
          endAt: { $gt: currentHold.oldEndAt },
        })
          .select("startAt endAt roomsBlocked")
          .lean(),
      ]);

      const rawIntervals = [
        ...otherBookings.map((b) => ({
          startAt: resolveBookingStartAt(b),
          endAt: resolveBookingEndAt(b),
          roomsBooked: Math.max(1, Math.floor(Number(b.roomsBooked) || 1)),
        })),
        ...otherHolds.map((h) => ({
          startAt: h.oldEndAt,
          endAt: h.newEndAt,
          roomsBooked: Math.max(1, Math.floor(Number(h.roomsBooked) || 1)),
        })),
        ...expandHostBlockIntervals(otherBlocks),
      ].filter((item) => item.startAt && item.endAt && item.endAt > item.startAt);

      const bufferMs = getListingTurnoverBufferMs(listing);
      const bufferedIntervals = applyBufferToExtensionIntervals(
        rawIntervals,
        currentHold.oldEndAt,
        bufferMs,
      );

      const roomsNeeded = Math.max(
        1,
        Math.floor(Number(currentHold.roomsBooked || booking.roomsBooked) || 1),
      );
      const hasCapacity = hasAvailableRoomCapacity(
        bufferedIntervals,
        listing.totalRooms,
        currentHold.oldEndAt,
        currentHold.newEndAt,
        roomsNeeded,
      );

      if (!hasCapacity) {
        refundNeeded = true;
        refundReason = "Extension hold expired and capacity was booked by another guest";
      } else {
        const paidAt = new Date();
        const existingBaseSubtotal =
          booking.baseSubtotal !== undefined && booking.baseSubtotal !== null
            ? Number(booking.baseSubtotal)
            : Number(booking.subtotal ?? priceQuote(booking).baseSubtotal);
        const existingSubtotal =
          booking.subtotal !== undefined && booking.subtotal !== null
            ? Number(booking.subtotal)
            : priceQuote(booking).subtotal;
        const existingGstAmount =
          booking.gstAmount !== undefined && booking.gstAmount !== null
            ? Number(booking.gstAmount)
            : priceQuote(booking).gstAmount;
        const nextTotalAmount = Number(booking.totalAmount || 0) + Number(currentHold.amount);
        const nextBaseSubtotal =
          existingBaseSubtotal + Number(currentHold.baseSubtotal || currentHold.subtotal || 0);
        const nextSubtotal = existingSubtotal + Number(currentHold.subtotal);
        const nextGstAmount = existingGstAmount + Number(currentHold.gstAmount);
        const nextCommission = computeBookingCommissionSnapshot({
          subtotal: nextSubtotal,
          totalAmount: nextTotalAmount,
          commissionRate: booking.platformCommissionRate,
        });

        const extensionRecord = {
          holdId: currentHold._id,
          oldEndAt: currentHold.oldEndAt,
          newEndAt: currentHold.newEndAt,
          oldCheckOut: currentHold.oldCheckOut,
          newCheckOut: currentHold.newCheckOut,
          extensionType: currentHold.extensionType,
          durationLabel: currentHold.durationLabel,
          pricingMode: currentHold.pricingMode || "hybrid",
          pricingRuleLabel: currentHold.pricingRuleLabel || "",
          hourlyRateApplied: currentHold.hourlyRateApplied || 0,
          minChargeApplied: currentHold.minChargeApplied || 0,
          baseSubtotal: currentHold.baseSubtotal || currentHold.subtotal,
          discountPercent: currentHold.discountPercent || 0,
          discountLabel: currentHold.discountLabel || "",
          discountAmount: currentHold.discountAmount || 0,
          subtotal: currentHold.subtotal,
          gstRate: currentHold.gstRate,
          gstAmount: currentHold.gstAmount,
          amount: currentHold.amount,
          roomReassignmentRequired: Boolean(currentHold.roomReassignmentRequired),
          razorpayOrderId: currentHold.razorpayOrderId,
          razorpayPaymentId: paymentId,
          paidAt,
        };

        const txResult = await runWithOptionalTransaction(async (session) => {
          const opts = session ? { session, returnDocument: "after" } : { returnDocument: "after" };
          const markedPaidHold = await BookingExtensionHold.findOneAndUpdate(
            {
              _id: currentHold._id,
              status: { $in: ["PENDING", "PAYMENT_PROCESSING", "EXPIRED"] },
            },
            {
              $set: {
                status: "PAID",
                paidAt,
                razorpayPaymentId: paymentId,
                ...(signature ? { razorpaySignature: signature } : {}),
              },
            },
            opts,
          );
          if (!markedPaidHold) {
            return null;
          }

          const updatedBooking = await Booking.findOneAndUpdate(
            {
              _id: booking._id,
              "extensions.holdId": { $ne: currentHold._id },
              $or: [
                { endAt: currentHold.oldEndAt },
                { endAt: { $exists: false } },
              ],
            },
            {
              $set: {
                endAt: currentHold.newEndAt,
                checkOut: currentHold.newCheckOut,
                totalAmount: nextTotalAmount,
                baseSubtotal: nextBaseSubtotal,
                subtotal: nextSubtotal,
                gstAmount: nextGstAmount,
                platformCommissionRate: nextCommission.commissionRate,
                platformCommissionAmount: nextCommission.commissionAmount,
                hostNetEarnings: nextCommission.netEarnings,
                roomChangeNotice: Boolean(
                  booking.roomChangeNotice || currentHold.roomReassignmentRequired,
                ),
              },
              $inc: { extensionCount: 1 },
              $push: { extensions: extensionRecord },
            },
            opts,
          );
          return { markedPaidHold, updatedBooking };
        });

        if (txResult?.markedPaidHold && txResult?.updatedBooking) {
          logExtensionEvent("extension_confirmed", {
            holdId: String(currentHold._id),
            bookingId: String(booking._id),
            listingId: String(listing._id),
            source,
            amount: currentHold.amount,
            newEndAt: currentHold.newEndAt.toISOString(),
          });
          finalizedResult = {
            ok: true,
            alreadyPaid: false,
            extended: true,
            hold: txResult.markedPaidHold,
            booking: txResult.updatedBooking,
          };
        }
      }
    }
  } finally {
    await releaseListingBookingLock(listing._id, lockToken);
  }

  if (finalizedResult) {
    return finalizedResult;
  }

  if (refundNeeded) {
    let refundRes = null;
    try {
      refundRes = await razorpayService.refundRazorpayPayment({
        paymentId,
        amountInPaise: expectedAmountPaise,
        notes: {
          purpose: "booking_extension_refund",
          extensionHoldId: String(claimedHold._id),
          bookingId: String(claimedHold.bookingId),
          reason: refundReason,
        },
      });
    } catch (refundErr) {
      console.error("Extension automatic refund failed:", {
        holdId: String(claimedHold._id),
        paymentId,
        error: refundErr?.error || refundErr?.message || refundErr,
      });
      return {
        ok: false,
        statusCode: 502,
        message: "Extension capacity was lost and automatic refund failed; retry required.",
      };
    }

    await BookingExtensionHold.findByIdAndUpdate(claimedHold._id, {
      $set: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        refundId: refundRes?.id || `rfnd_${paymentId}`,
        failureReason: refundReason,
      },
    });
    logExtensionEvent("extension_refunded_capacity_lost", {
      holdId: String(claimedHold._id),
      bookingId: String(claimedHold.bookingId),
      paymentId,
      refundId: refundRes?.id || null,
    });
    return {
      ok: false,
      refunded: true,
      statusCode: 409,
      message: `${refundReason}. Your extension payment has been refunded and your original booking remains active.`,
    };
  }

  const fallbackHold = await BookingExtensionHold.findById(claimedHold._id);
  if (fallbackHold?.status === "PAID") {
    return {
      ok: true,
      alreadyPaid: true,
      extended: true,
      hold: fallbackHold,
      booking: await Booking.findById(fallbackHold.bookingId),
    };
  }
  return {
    ok: false,
    statusCode: 409,
    message: "Unable to finalize extension hold.",
  };
}

module.exports.verifyBookingExtensionPayment = async (req, res) => {
  const { id, holdId } = req.params;
  if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(holdId)) {
    return res.status(400).json({ ok: false, message: "Invalid extension link." });
  }

  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } =
    req.body || {};
  const orderId = String(razorpay_order_id || "").trim();
  const paymentId = String(razorpay_payment_id || "").trim();
  const signature = String(razorpay_signature || "").trim();

  if (!orderId || !paymentId || !signature) {
    return res.status(400).json({
      ok: false,
      message: "Incomplete Razorpay payment confirmation data.",
    });
  }

  const hold = await BookingExtensionHold.findById(holdId);
  if (!hold || String(hold.bookingId) !== String(id)) {
    return res.status(404).json({ ok: false, message: "Extension hold not found." });
  }
  if (!hold.guestId || !hold.guestId.equals(req.user._id)) {
    return res.status(403).json({
      ok: false,
      message: "You do not have permission to verify this extension payment.",
    });
  }

  if (hold.status === "PAID" && hold.razorpayPaymentId === paymentId) {
    const existingBooking = await Booking.findById(id).lean();
    return res.json({
      ok: true,
      alreadyPaid: true,
      bookingId: String(id),
      holdId: String(hold._id),
      newEndAt: existingBooking?.endAt || hold.newEndAt,
      totalAmount: existingBooking?.totalAmount,
      roomChangeRequired: Boolean(hold.roomReassignmentRequired),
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

  const result = await finalizeExtensionHoldPayment({
    holdId: hold._id,
    orderId,
    paymentId,
    signature,
    source: "verify",
  });

  if (!result.ok) {
    return res.status(result.statusCode || 400).json({
      ok: false,
      refunded: Boolean(result.refunded),
      message: result.message,
    });
  }

  if (!result.alreadyPaid) {
    mailerService
      .sendBookingExtensionEmail(result.booking._id, result.hold)
      .catch((err) => {
        console.error("Extension confirmation email failed:", err?.message || err);
      });
  }

  return res.json({
    ok: true,
    alreadyPaid: Boolean(result.alreadyPaid),
    bookingId: String(result.booking._id),
    holdId: String(result.hold._id),
    newEndAt: result.booking.endAt.toISOString(),
    totalAmount: result.booking.totalAmount,
    roomChangeRequired: Boolean(result.hold.roomReassignmentRequired),
    roomChangeNotice: result.hold.roomReassignmentRequired
      ? "Room change may apply for the extended duration."
      : null,
  });
};

module.exports.failOrCancelBookingExtensionHold = async (req, res) => {
  const { id, holdId } = req.params;
  if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(holdId)) {
    return res.status(400).json({ ok: false, message: "Invalid extension link." });
  }

  const hold = await BookingExtensionHold.findById(holdId);
  if (!hold || String(hold.bookingId) !== String(id)) {
    return res.status(404).json({ ok: false, message: "Extension hold not found." });
  }
  if (!hold.guestId || !hold.guestId.equals(req.user._id)) {
    return res.status(403).json({ ok: false, message: "Permission denied." });
  }

  if (hold.status === "PAID") {
    return res.status(409).json({
      ok: false,
      message: "Paid extension hold cannot be cancelled via failure telemetry.",
    });
  }

  const { reason = "Payment abandoned or failed" } = req.body || {};
  const cancelledHold = await BookingExtensionHold.findOneAndUpdate(
    {
      _id: hold._id,
      status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
      $or: [
        { razorpayPaymentId: { $exists: false } },
        { razorpayPaymentId: null },
        { razorpayPaymentId: "" },
      ],
    },
    {
      $set: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        failureReason: String(reason).slice(0, 200),
      },
    },
    { returnDocument: "after" },
  );

  if (cancelledHold) {
    logExtensionEvent("hold_released_client_abort", {
      holdId: String(cancelledHold._id),
      bookingId: String(id),
      reason: cancelledHold.failureReason,
    });
  }

  return res.json({
    ok: true,
    released: Boolean(cancelledHold),
    status: cancelledHold ? cancelledHold.status : hold.status,
  });
};

module.exports.getListingIdsUnavailableForInterval = async function (
  listingIds,
  startAt,
  endAt,
  now = new Date(),
) {
  if (!Array.isArray(listingIds) || !listingIds.length || !startAt || !endAt) {
    return new Set();
  }
  await expireStaleExtensionHolds(null, now);
  const [bookings, holds, blocks, listings] = await Promise.all([
    Booking.find({
      listing: { $in: listingIds },
      $and: [
        buildActiveInventoryFilter(now),
        buildIntervalOverlapFilter(startAt, endAt),
      ],
    })
      .select("listing checkIn checkOut startAt endAt roomsBooked")
      .lean(),
    BookingExtensionHold.find({
      listingId: { $in: listingIds },
      status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
      expiresAt: { $gt: now },
      oldEndAt: { $lt: endAt },
      newEndAt: { $gt: startAt },
    })
      .select("listingId oldEndAt newEndAt roomsBooked")
      .lean(),
    HostBlock.find({
      listingId: { $in: listingIds },
      status: "ACTIVE",
      startAt: { $lt: endAt },
      endAt: { $gt: startAt },
    })
      .select("listingId startAt endAt roomsBlocked")
      .lean(),
    Listing.find({ _id: { $in: listingIds } })
      .select("_id totalRooms")
      .lean(),
  ]);

  const intervalsByListing = new Map();
  for (const b of bookings) {
    const key = String(b.listing);
    if (!intervalsByListing.has(key)) intervalsByListing.set(key, []);
    intervalsByListing.get(key).push(b);
  }
  for (const h of holds) {
    const key = String(h.listingId);
    if (!intervalsByListing.has(key)) intervalsByListing.set(key, []);
    intervalsByListing.get(key).push({
      startAt: h.oldEndAt,
      endAt: h.newEndAt,
      roomsBooked: Math.max(1, Math.floor(Number(h.roomsBooked) || 1)),
    });
  }
  for (const blk of blocks) {
    const key = String(blk.listingId);
    if (!intervalsByListing.has(key)) intervalsByListing.set(key, []);
    intervalsByListing.get(key).push(...expandHostBlockIntervals([blk]));
  }

  const unavailableIds = new Set();
  for (const l of listings) {
    const key = String(l._id);
    const listIntervals = intervalsByListing.get(key) || [];
    if (!hasAvailableRoomCapacity(listIntervals, l.totalRooms, startAt, endAt)) {
      unavailableIds.add(key);
    }
  }
  return unavailableIds;
};

module.exports.verifyBookingCheckInPin = async (req, res) => {
  const { id } = req.params;
  const wantsJson =
    String(req.headers.accept || "").includes("application/json") || req.xhr;
  if (!mongoose.isValidObjectId(id)) {
    if (wantsJson) {
      return res.status(400).json({ ok: false, message: "Invalid booking link." });
    }
    req.flash("error", "Invalid booking link.");
    return res.redirect("/host/bookings");
  }

  const booking = await Booking.findById(id).populate("listing");
  if (!booking || !booking.listing) {
    if (wantsJson) {
      return res.status(404).json({ ok: false, message: "Booking not found." });
    }
    req.flash("error", "Booking not found.");
    return res.redirect("/host/bookings");
  }

  const hostId = booking.listing.owner?._id || booking.listing.owner;
  if (!hostId || !hostId.equals(req.user._id)) {
    if (wantsJson) {
      return res.status(403).json({ ok: false, message: "Only the host can verify guest check-in PIN." });
    }
    req.flash("error", "Only the host can verify guest check-in PIN.");
    return res.redirect("/bookings");
  }

  const submittedPin = String(req.body?.pin || "").trim();
  const result = await verifyBookingCheckInPinAttempt(booking, submittedPin, {
    now: new Date(),
  });

  if (wantsJson) {
    return res.status(result.statusCode || (result.ok ? 200 : 400)).json(result);
  }

  req.flash(result.ok ? "success" : "error", result.message);
  return res.redirect(`/bookings/${booking._id}`);
};

module.exports.renderHostListingCalendar = async (req, res) => {
  const { id } = req.params;
  const wantsJson =
    req.query?.format === "json" ||
    String(req.headers.accept || "").includes("application/json");
  if (!mongoose.isValidObjectId(id)) {
    if (wantsJson) return res.status(400).json({ ok: false, message: "Invalid listing link." });
    req.flash("error", "Invalid listing link.");
    return res.redirect("/profile/listings");
  }

  const listing = await Listing.findById(id).lean();
  if (!listing) {
    if (wantsJson) return res.status(404).json({ ok: false, message: "Listing not found." });
    req.flash("error", "Listing not found.");
    return res.redirect("/profile/listings");
  }

  const ownerId = listing.owner?._id || listing.owner;
  if (!ownerId || !ownerId.equals(req.user._id)) {
    if (wantsJson) return res.status(403).json({ ok: false, message: "Permission denied." });
    req.flash("error", "You can only manage your own listing calendar.");
    return res.redirect("/profile/listings");
  }

  const now = new Date();
  await Promise.all([
    expireStaleListingHolds(listing._id, now),
    expireStaleExtensionHolds(listing._id, now),
  ]);

  const [availability, blocks, rawBookings] = await Promise.all([
    getListingAvailability(listing._id, listing.totalRooms),
    HostBlock.find({ listingId: listing._id, status: "ACTIVE" })
      .sort({ startAt: 1 })
      .lean(),
    Booking.find({
      listing: listing._id,
      status: { $in: ["confirmed", "pending", "requested", "held"] },
    })
      .populate("guest", "username privacySettings isDeleted")
      .sort({ startAt: 1, checkIn: 1 })
      .lean(),
  ]);

  const bookings = rawBookings.map((raw) => {
    const safe = sanitizeBookingContactForViewer(raw, req.user._id, ownerId);
    if (!safe) return null;
    delete safe.checkInSecret;
    delete safe.checkInPinHash;
    delete safe.razorpaySignature;
    delete safe.razorpayOrderId;
    if (safe.checkInVerification?.guestDocs) {
      safe.checkInVerification = {
        ...safe.checkInVerification,
        guestDocs: safe.checkInVerification.guestDocs.map(
          ({ encryptedIdNumber, ...rest }) => rest,
        ),
      };
    }
    return safe;
  }).filter(Boolean);

  const safeListing = { ...listing };
  delete safeListing.bookingLockToken;
  delete safeListing.bookingLockExpiresAt;

  if (wantsJson) {
    return res.json({
      ok: true,
      listing: safeListing,
      availability,
      blocks,
      bookings,
    });
  }

  return res.render("users/host-calendar.ejs", {
    listing: safeListing,
    availability,
    blocks,
    bookings,
    blockReasons: HOST_BLOCK_REASONS,
  });
};

module.exports.createHostBlock = async (req, res) => {
  const { id } = req.params;
  const wantsJson =
    req.query?.format === "json" ||
    String(req.headers.accept || "").includes("application/json") ||
    req.xhr;
  const respondError = (statusCode, message) => {
    if (wantsJson) return res.status(statusCode).json({ ok: false, message });
    req.flash("error", message);
    return res.redirect(`/host/listings/${id}/calendar`);
  };

  if (!mongoose.isValidObjectId(id)) {
    return respondError(400, "Invalid listing link.");
  }

  const {
    checkIn,
    checkOut,
    startAt,
    endAt,
    startTime,
    endTime,
    reason,
    scope,
    blockScope,
    roomsBlocked,
    notes,
  } = req.body || {};

  const normalizedReason = HOST_BLOCK_REASONS.includes(reason)
    ? reason
    : "Offline Booking";
  const rawScope = String(blockScope || scope || "").trim();
  const mappedScope = rawScope === "custom" ? "hourly" : rawScope;
  const normalizedScope = ["full_day", "date_range", "hourly"].includes(
    mappedScope,
  )
    ? mappedScope
    : startTime || endTime
      ? "hourly"
      : "date_range";

  const hasExplicitTimestamps = Boolean(startAt && endAt);
  const resolvedStartTime =
    normalizedScope === "full_day" && !hasExplicitTimestamps
      ? "00:00"
      : startTime;
  const resolvedEndTime =
    normalizedScope === "full_day" && !hasExplicitTimestamps
      ? "23:59"
      : endTime;

  const interval = resolveStayInterval({
    checkIn,
    checkOut: checkOut || checkIn,
    startAt,
    endAt,
    startTime: resolvedStartTime,
    endTime: resolvedEndTime,
  });

  if (
    !interval.startAt ||
    !interval.endAt ||
    interval.endAt <= interval.startAt
  ) {
    return respondError(
      400,
      "Choose a valid start and end date/time with end after start.",
    );
  }

  const { listing, lockToken } = await acquireListingBookingLock(id);
  try {
    if (!listing) {
      return respondError(404, "Listing not found.");
    }
    const ownerId = listing.owner?._id || listing.owner;
    if (!ownerId || !ownerId.equals(req.user._id)) {
      return respondError(403, "Only the listing host can block calendar dates.");
    }

    const totalRooms = getListingCapacity(listing);
    const requestedRooms = Math.max(1, Math.floor(Number(roomsBlocked) || 1));
    if (requestedRooms > totalRooms) {
      return respondError(
        400,
        `Cannot block ${requestedRooms} rooms; property has ${totalRooms} room${totalRooms === 1 ? "" : "s"}.`,
      );
    }

    const now = new Date();
    await Promise.all([
      expireStaleListingHolds(listing._id, now),
      expireStaleExtensionHolds(listing._id, now),
    ]);

    const inventory = await getListingActiveInventory({
      listingId: listing._id,
      startAt: interval.startAt,
      endAt: interval.endAt,
      now,
    });

    const peakOccupied = getPeakConcurrentBookings(
      inventory.intervals,
      interval.startAt,
      interval.endAt,
    );

    if (peakOccupied + requestedRooms > totalRooms) {
      const freeRooms = Math.max(0, totalRooms - peakOccupied);
      return respondError(
        409,
        freeRooms > 0
          ? `Only ${freeRooms} room${freeRooms === 1 ? "" : "s"} available to block during that window due to existing bookings or active holds.`
          : "Cannot block this interval because confirmed bookings, active payment holds, or existing blocks already occupy all rooms.",
      );
    }

    const createdBlock = await HostBlock.create({
      listingId: listing._id,
      hostId: req.user._id,
      startAt: interval.startAt,
      endAt: interval.endAt,
      blockScope: normalizedScope,
      reason: normalizedReason,
      roomsBlocked: requestedRooms,
      notes: String(notes || "").trim().slice(0, 300),
      status: "ACTIVE",
    });

    if (wantsJson) {
      return res.status(201).json({
        ok: true,
        block: createdBlock,
      });
    }

    req.flash(
      "success",
      `Blocked ${requestedRooms} room${requestedRooms === 1 ? "" : "s"} (${normalizedReason}).`,
    );
    return res.redirect(`/host/listings/${listing._id}/calendar`);
  } finally {
    await releaseListingBookingLock(id, lockToken);
  }
};

module.exports.releaseHostBlock = async (req, res) => {
  const { id, blockId } = req.params;
  const wantsJson =
    req.query?.format === "json" ||
    String(req.headers.accept || "").includes("application/json") ||
    req.xhr;
  const respondError = (statusCode, message) => {
    if (wantsJson) return res.status(statusCode).json({ ok: false, message });
    req.flash("error", message);
    return res.redirect(`/host/listings/${id}/calendar`);
  };

  if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(blockId)) {
    return respondError(400, "Invalid calendar block link.");
  }

  const listing = await Listing.findById(id).select("owner");
  if (!listing) {
    return respondError(404, "Listing not found.");
  }
  const ownerId = listing.owner?._id || listing.owner;
  if (!ownerId || !ownerId.equals(req.user._id)) {
    return respondError(403, "Permission denied.");
  }

  const released = await HostBlock.findOneAndUpdate(
    { _id: blockId, listingId: listing._id, status: "ACTIVE" },
    { $set: { status: "RELEASED", releasedAt: new Date() } },
    { returnDocument: "after" },
  );

  if (!released) {
    return respondError(404, "Active calendar block not found.");
  }

  if (wantsJson) {
    return res.json({ ok: true, block: released });
  }
  req.flash("success", "Calendar block released.");
  return res.redirect(`/host/listings/${listing._id}/calendar`);
};

module.exports.updateListingCheckInGuide = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid listing link.");
    return res.redirect("/profile/listings");
  }
  const listing = await Listing.findById(id);
  if (!listing) {
    req.flash("error", "Listing not found.");
    return res.redirect("/profile/listings");
  }
  const ownerId = listing.owner?._id || listing.owner;
  if (!ownerId || !ownerId.equals(req.user._id)) {
    req.flash("error", "Permission denied.");
    return res.redirect("/profile/listings");
  }

  const rawGuide = req.body?.checkInGuide || req.body || {};
  listing.checkInGuide.arrivalInstructions = String(rawGuide.arrivalInstructions || "").trim().slice(0, 1000);
  listing.checkInGuide.directions = String(rawGuide.directions || "").trim().slice(0, 1000);
  listing.checkInGuide.parkingInfo = String(rawGuide.parkingInfo || "").trim().slice(0, 400);
  await listing.save();

  if (String(req.headers.accept || "").includes("application/json")) {
    return res.json({ ok: true, checkInGuide: listing.checkInGuide });
  }
  req.flash("success", "Check-in guide saved.");
  return res.redirect(`/host/listings/${listing._id}/calendar`);
};

module.exports.updateListingCapacityAndDiscounts = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    req.flash("error", "Invalid listing link.");
    return res.redirect("/profile/listings");
  }
  const listing = await Listing.findById(id);
  if (!listing) {
    req.flash("error", "Listing not found.");
    return res.redirect("/profile/listings");
  }
  const ownerId = listing.owner?._id || listing.owner;
  if (!ownerId || !ownerId.equals(req.user._id)) {
    req.flash("error", "Permission denied.");
    return res.redirect("/profile/listings");
  }

  const clampPct = (val) => {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(80, Math.round(n));
  };
  const clampExtPct = (val, fallback) => {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 1) return fallback;
    return Math.min(100, Math.round(n));
  };
  const maxGuestsPerRoom =
    req.body?.maxGuestsPerRoom !== undefined &&
    req.body?.maxGuestsPerRoom !== null &&
    String(req.body.maxGuestsPerRoom).trim() !== ""
      ? Math.max(1, Math.min(20, Math.floor(Number(req.body.maxGuestsPerRoom) || 2)))
      : getListingMaxGuestsPerRoom(listing);
  const maxGuests = getListingCapacity(listing) * maxGuestsPerRoom;
  const rawDiscounts = req.body?.discounts || {};
  const rawExtPricing = req.body?.extensionPricing || {};
  const rawGuestPricing = req.body?.guestPricing || {};
  listing.maxGuestsPerRoom = maxGuestsPerRoom;
  listing.maxGuests = maxGuests;
  listing.discounts = {
    longStay3Percent: clampPct(rawDiscounts.longStay3Percent),
    weeklyPercent: clampPct(rawDiscounts.weeklyPercent),
  };
  if (req.body?.extensionPricing !== undefined) {
    listing.extensionPricing = {
      hours6Percent: clampExtPct(rawExtPricing.hours6Percent, 30),
      hours12Percent: clampExtPct(rawExtPricing.hours12Percent, 60),
    };
  }
  if (req.body?.guestPricing !== undefined) {
    listing.guestPricing = {
      idRequiredForCheckIn:
        rawGuestPricing.idRequiredForCheckIn === "false" ||
        rawGuestPricing.idRequiredForCheckIn === false ||
        rawGuestPricing.idRequiredForCheckIn === "off"
          ? false
          : true,
    };
  }
  await listing.save();

  if (String(req.headers.accept || "").includes("application/json")) {
    return res.json({
      ok: true,
      maxGuestsPerRoom: listing.maxGuestsPerRoom,
      maxGuests: listing.maxGuests,
      discounts: listing.discounts,
      extensionPricing: listing.extensionPricing,
      guestPricing: listing.guestPricing,
    });
  }
  req.flash("success", "Capacity and discount rules updated.");
  return res.redirect(`/host/listings/${listing._id}/calendar`);
};

function buildSanitizedGuestVerificationView(booking) {
  const verification = booking?.checkInVerification || {};
  const docs = Array.isArray(verification.guestDocs) ? verification.guestDocs : [];
  return {
    status: String(verification.status || "not_submitted"),
    submittedAt: verification.submittedAt || null,
    reviewedAt: verification.reviewedAt || null,
    rejectionReason: String(verification.rejectionReason || ""),
    submittedCount: docs.length,
    guestDocs: docs.map((doc) => ({
      guestName: String(doc?.guestName || ""),
      idType: String(doc?.idType || ""),
      maskedIdNumber: String(doc?.maskedIdNumber || ""),
      nationality: String(doc?.nationality || "Indian"),
      city: String(doc?.city || ""),
      submittedAt: doc?.submittedAt || null,
    })),
  };
}

function respondGuestActionError(req, res, bookingId, statusCode, message) {
  const wantsJson =
    String(req.headers?.accept || "").includes("application/json") ||
    req.xhr ||
    Boolean(req.is?.("application/json"));
  if (wantsJson) {
    return res.status(statusCode).json({ ok: false, message });
  }
  req.flash("error", message);
  return res.redirect(bookingId ? `/bookings/${bookingId}` : "/bookings");
}

function respondGuestActionSuccess(req, res, booking, payload, flashMessage) {
  const wantsJson =
    String(req.headers?.accept || "").includes("application/json") ||
    req.xhr ||
    Boolean(req.is?.("application/json"));
  if (wantsJson) {
    return res.json({
      ok: true,
      message: flashMessage,
      guestCompletion: computeGuestCompletionStatus(booking),
      verification: buildSanitizedGuestVerificationView(booking),
      ...payload,
    });
  }
  req.flash("success", flashMessage);
  return res.redirect(`/bookings/${booking._id}`);
}

module.exports.upsertBookingGuest = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return respondGuestActionError(req, res, null, 400, "Invalid booking link.");
  }

  const booking = await Booking.findById(id).populate(
    "listing",
    "owner maxGuests maxGuestsPerRoom totalRooms",
  );
  if (!booking) {
    return respondGuestActionError(req, res, null, 404, "Booking not found.");
  }

  const guestId = booking.guest?._id || booking.guest;
  if (!guestId || !guestId.equals(req.user._id)) {
    return respondGuestActionError(
      req,
      res,
      id,
      403,
      "Only the primary booking guest can manage accompanying guests.",
    );
  }

  if (booking.status !== "confirmed" || booking.paymentStatus !== "paid") {
    return respondGuestActionError(
      req,
      res,
      id,
      409,
      "Accompanying guests can be managed after booking confirmation.",
    );
  }

  const rawName = String(req.body?.name || "").trim();
  if (rawName.length < 2 || rawName.length > 80) {
    return respondGuestActionError(
      req,
      res,
      id,
      400,
      "Guest name must be between 2 and 80 characters.",
    );
  }

  const rawCategory = String(req.body?.category || "adult").trim().toLowerCase();
  const category = GUEST_CATEGORIES.includes(rawCategory) ? rawCategory : "adult";
  const rawAge = req.body?.age;
  let age = null;
  if (rawAge !== undefined && rawAge !== null && String(rawAge).trim() !== "") {
    const nAge = Number(rawAge);
    if (!Number.isInteger(nAge) || nAge < 0 || nAge > 120) {
      return respondGuestActionError(req, res, id, 400, "Age must be between 0 and 120.");
    }
    age = nAge;
  }
  const rawGender = String(req.body?.gender || "").trim().toLowerCase();
  const gender = GUEST_GENDERS.has(rawGender) ? rawGender : "";
  const nationality = String(req.body?.nationality || "Indian").trim().slice(0, 60) || "Indian";

  if (!Array.isArray(booking.guestDetails) || !booking.guestDetails.length) {
    booking.guestDetails = [
      {
        name: booking.guestName,
        category: "adult",
        isPrimary: true,
        age: null,
        gender: "",
        nationality: "Indian",
      },
    ];
  }

  const rawIndex = req.body?.guestIndex;
  const parsedIndex =
    rawIndex !== undefined && rawIndex !== null && String(rawIndex).trim() !== ""
      ? Number(rawIndex)
      : -1;

  if (Number.isInteger(parsedIndex) && parsedIndex >= 0 && parsedIndex < booking.guestDetails.length) {
    if (parsedIndex === 0) {
      return respondGuestActionError(
        req,
        res,
        id,
        400,
        "Use Request Lead Guest Change to update the primary guest.",
      );
    }
    if (category !== "adult") {
      const roomsReserved = Math.max(1, Number(booking.roomsBooked) || 1);
      const otherAdultSlots = booking.guestDetails.filter(
        (g, idx) => idx !== parsedIndex && (g.category || "adult") === "adult",
      ).length;
      if (otherAdultSlots < roomsReserved) {
        return respondGuestActionError(
          req,
          res,
          id,
          400,
          `At least 1 adult is required per room (${roomsReserved} ${roomsReserved === 1 ? "adult" : "adults"} needed).`,
        );
      }
    }
    booking.guestDetails[parsedIndex] = {
      name: rawName,
      category,
      age,
      gender,
      isPrimary: false,
      nationality,
    };
    appendBookingGuestAudit(booking, {
      action: "guest_updated",
      actorId: req.user._id,
      actorRole: "guest",
      summary: `Updated accompanying guest slot #${parsedIndex + 1}: ${rawName}`,
    });
  } else {
    if (booking.guestDetails.length >= booking.guests) {
      return respondGuestActionError(
        req,
        res,
        id,
        400,
        `All ${booking.guests} reserved guest slots are already filled.`,
      );
    }
    booking.guestDetails.push({
      name: rawName,
      category,
      age,
      gender,
      isPrimary: false,
      nationality,
    });
    appendBookingGuestAudit(booking, {
      action: "guest_added",
      actorId: req.user._id,
      actorRole: "guest",
      summary: `Added ${category} guest: ${rawName}`,
    });
  }

  booking.guestNames = booking.guestDetails.map((g) => g.name);
  await booking.save();

  return respondGuestActionSuccess(
    req,
    res,
    booking,
    { guestDetails: booking.guestDetails },
    "Guest details saved.",
  );
};

module.exports.removeBookingGuest = async (req, res) => {
  const { id, guestIndex } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return respondGuestActionError(req, res, null, 400, "Invalid booking link.");
  }

  const booking = await Booking.findById(id);
  if (!booking) {
    return respondGuestActionError(req, res, null, 404, "Booking not found.");
  }

  const guestId = booking.guest?._id || booking.guest;
  if (!guestId || !guestId.equals(req.user._id)) {
    return respondGuestActionError(
      req,
      res,
      id,
      403,
      "Only the primary booking guest can remove accompanying guests.",
    );
  }

  if (booking.status !== "confirmed" || booking.paymentStatus !== "paid") {
    return respondGuestActionError(
      req,
      res,
      id,
      409,
      "Accompanying guests can only be modified on confirmed bookings.",
    );
  }

  const idx = Number(guestIndex);
  if (!Number.isInteger(idx) || idx < 1 || idx >= (booking.guestDetails?.length || 0)) {
    return respondGuestActionError(
      req,
      res,
      id,
      400,
      "Cannot remove the primary guest or invalid guest index.",
    );
  }

  const [removed] = booking.guestDetails.splice(idx, 1);
  booking.guestNames = booking.guestDetails.map((g) => g.name);
  appendBookingGuestAudit(booking, {
    action: "guest_removed",
    actorId: req.user._id,
    actorRole: "guest",
    summary: `Removed accompanying guest: ${removed?.name || `#${idx + 1}`}`,
  });
  await booking.save();

  return respondGuestActionSuccess(
    req,
    res,
    booking,
    { guestDetails: booking.guestDetails },
    "Accompanying guest removed.",
  );
};

module.exports.requestLeadGuestChange = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return respondGuestActionError(req, res, null, 400, "Invalid booking link.");
  }

  const booking = await Booking.findById(id);
  if (!booking) {
    return respondGuestActionError(req, res, null, 404, "Booking not found.");
  }

  const guestId = booking.guest?._id || booking.guest;
  if (!guestId || !guestId.equals(req.user._id)) {
    return respondGuestActionError(
      req,
      res,
      id,
      403,
      "Only the account holder of this booking can request a lead guest change.",
    );
  }

  if (["cancelled", "declined"].includes(booking.status)) {
    return respondGuestActionError(
      req,
      res,
      id,
      409,
      "Closed bookings cannot change the lead guest.",
    );
  }

  const requestedName = String(req.body?.requestedName || "").trim();
  const requestedEmail = String(req.body?.requestedEmail || "").trim().toLowerCase();
  const requestedPhone = String(req.body?.requestedPhone || "").trim();
  const reason = String(req.body?.reason || "").trim().slice(0, 300);
  const confirmedByGuest = Boolean(
    req.body?.confirmTransfer === true ||
      req.body?.confirmTransfer === "true" ||
      req.body?.confirmTransfer === "on" ||
      req.body?.confirmTransfer === "1",
  );

  if (requestedName.length < 2 || requestedName.length > 80) {
    return respondGuestActionError(req, res, id, 400, "Enter new lead guest full name (2–80 chars).");
  }
  if (!EMAIL_REGEX.test(requestedEmail)) {
    return respondGuestActionError(req, res, id, 400, "Enter a valid new lead guest email.");
  }
  if (!PHONE_10_DIGIT_REGEX.test(requestedPhone)) {
    return respondGuestActionError(req, res, id, 400, "Enter a valid 10-digit new lead guest mobile number.");
  }
  if (!confirmedByGuest) {
    return respondGuestActionError(
      req,
      res,
      id,
      400,
      "Please confirm authorization to transfer lead guest responsibilities.",
    );
  }

  booking.leadGuestChange = {
    requestedName,
    requestedEmail,
    requestedPhone,
    reason,
    verifiedByGuest: true,
    status: "pending_approval",
    requestedAt: new Date(),
  };

  appendBookingGuestAudit(booking, {
    action: "lead_guest_requested",
    actorId: req.user._id,
    actorRole: "guest",
    summary: `Requested lead guest change from ${booking.guestName} to ${requestedName} (${requestedPhone})`,
  });
  await booking.save();

  return respondGuestActionSuccess(
    req,
    res,
    booking,
    { leadGuestChange: booking.leadGuestChange },
    "Lead guest change request sent to host for approval.",
  );
};

module.exports.decideLeadGuestChange = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return respondGuestActionError(req, res, null, 400, "Invalid booking link.");
  }

  const booking = await Booking.findById(id).populate("listing", "owner");
  if (!booking || !booking.listing) {
    return respondGuestActionError(req, res, null, 404, "Booking not found.");
  }

  const hostId = booking.listing.owner?._id || booking.listing.owner;
  if (!hostId || !hostId.equals(req.user._id)) {
    return respondGuestActionError(
      req,
      res,
      id,
      403,
      "Only the listing host can approve or reject a lead guest change.",
    );
  }

  if (booking.leadGuestChange?.status !== "pending_approval") {
    return respondGuestActionError(req, res, id, 409, "No pending lead guest change request.");
  }

  const decision = String(req.body?.decision || "").trim().toLowerCase();
  if (!["approved", "rejected"].includes(decision)) {
    return respondGuestActionError(req, res, id, 400, "Decision must be approved or rejected.");
  }

  const reviewNotes = String(req.body?.reviewNotes || "").trim().slice(0, 300);
  const prevLead = `${booking.guestName} (${booking.guestPhone})`;

  booking.leadGuestChange.status = decision;
  booking.leadGuestChange.reviewedAt = new Date();
  booking.leadGuestChange.reviewedBy = req.user._id;
  booking.leadGuestChange.reviewNotes = reviewNotes;

  if (decision === "approved") {
    const { requestedName, requestedEmail, requestedPhone } = booking.leadGuestChange;
    booking.guestName = requestedName;
    booking.guestEmail = requestedEmail;
    booking.guestPhone = requestedPhone;
    if (Array.isArray(booking.guestDetails) && booking.guestDetails.length > 0) {
      booking.guestDetails[0].name = requestedName;
      booking.guestDetails[0].isPrimary = true;
    } else {
      booking.guestDetails = [
        { name: requestedName, category: "adult", isPrimary: true, age: null, gender: "" },
      ];
    }
    booking.guestNames = booking.guestDetails.map((g) => g.name);
    appendBookingGuestAudit(booking, {
      action: "lead_guest_approved",
      actorId: req.user._id,
      actorRole: "host",
      summary: `Approved lead guest change: ${prevLead} -> ${requestedName} (${requestedPhone})`,
    });
  } else {
    appendBookingGuestAudit(booking, {
      action: "lead_guest_rejected",
      actorId: req.user._id,
      actorRole: "host",
      summary: `Rejected lead guest change request for ${booking.leadGuestChange.requestedName}${reviewNotes ? `: ${reviewNotes}` : ""}`,
    });
  }

  await booking.save();

  return respondGuestActionSuccess(
    req,
    res,
    booking,
    { leadGuestChange: booking.leadGuestChange },
    decision === "approved" ? "Lead guest updated safely." : "Lead guest change request declined.",
  );
};

module.exports.getListingBookingQuote = async (req, res) => {
  const { id } = req.params;
  let listing = null;
  if (mongoose.isValidObjectId(id)) {
    listing = await Listing.findById(id).lean();
  } else if (typeof id === "string" && /^[a-z0-9-]{1,100}$/i.test(id)) {
    listing = await Listing.findOne({ slug: id }).lean();
  }
  if (!listing) {
    return res.status(404).json({ ok: false, message: "Listing not found." });
  }
  if (listing.isArchived) {
    return res.status(409).json({
      ok: false,
      available: false,
      reason: "archived",
      message: "This stay is currently paused and not accepting bookings.",
    });
  }

  const rawSource = req.method === "POST" ? req.body || {} : req.query || {};
  const interval = resolveStayInterval({
    checkIn: rawSource.checkIn,
    checkOut: rawSource.checkOut,
    startAt: rawSource.startAt,
    endAt: rawSource.endAt,
    startTime: rawSource.startTime,
    endTime: rawSource.endTime,
  });
  const todayIst = getTodayIst();
  const now = new Date();
  if (
    !interval.checkInDate ||
    !interval.checkOutDate ||
    !interval.startAt ||
    !interval.endAt
  ) {
    return res.status(400).json({
      ok: false,
      available: false,
      reason: "invalid-dates",
      message: "Choose valid check-in and check-out dates and times.",
    });
  }
  if (interval.checkInDate < todayIst || interval.startAt <= now) {
    return res.status(400).json({
      ok: false,
      available: false,
      reason: "past-checkin-time",
      message: "Choose a future check-in date and time in IST.",
    });
  }
  if (interval.endAt <= interval.startAt) {
    return res.status(400).json({
      ok: false,
      available: false,
      reason: "invalid-dates",
      message: "Check-out date and time must be after check-in.",
    });
  }

  const totalRooms = getListingCapacity(listing);
  const requestedRooms = Math.max(
    1,
    Math.min(totalRooms, Math.floor(Number(rawSource.roomsBooked) || 1)),
  );
  const smartCounts = normalizeSmartGuestCounts({
    guests: rawSource.guests,
    adults: rawSource.adults,
    children: rawSource.children,
    infants: rawSource.infants,
  });
  const guestLimitCheck = validateListingGuestCounts({
    listing,
    roomsBooked: requestedRooms,
    counts: smartCounts,
  });
  const childrenCount = smartCounts ? smartCounts.children : 0;
  const infantsCount = smartCounts ? smartCounts.infants : 0;

  const isAuthenticatedUser = Boolean(req.user?._id);
  const bookingForSomeoneElse = parseBookingForSomeoneElseFlag(
    rawSource.bookingForSomeoneElse,
  );
  await expireStaleListingHolds(listing._id, now);
  const availability = await checkBookingAvailability({
    listing,
    guestId: req.user?._id || null,
    checkIn: interval.checkInDate,
    checkOut: interval.checkOutDate,
    startAt: interval.startAt,
    endAt: interval.endAt,
    roomsRequested: requestedRooms,
    bookingForSomeoneElse: isAuthenticatedUser ? bookingForSomeoneElse : false,
    guestPhone: isAuthenticatedUser ? rawSource.guestPhone || "" : "",
    guestEmail: isAuthenticatedUser ? rawSource.guestEmail || "" : "",
    now,
  });

  const quote = priceQuote({
    listing,
    nightlyRate: Number(listing.price || 0),
    startAt: interval.startAt,
    endAt: interval.endAt,
    roomsBooked: requestedRooms,
    children: childrenCount,
    infants: infantsCount,
  });

  let available = availability.available;
  let reason = availability.reason;
  let message = "";
  let canAddRoom = false;

  if (!guestLimitCheck.ok) {
    available = false;
    reason = guestLimitCheck.code;
    message = guestLimitCheck.message;
    canAddRoom = Boolean(
      guestLimitCheck.code === "over-room-limit" &&
        requestedRooms < availability.remainingRooms,
    );
    if (guestLimitCheck.code === "over-room-limit" && !canAddRoom) {
      message = `Maximum ${guestLimitCheck.maxGuestsForRooms} ${guestLimitCheck.maxGuestsForRooms === 1 ? "guest" : "guests"} allowed (${requestedRooms} ${requestedRooms === 1 ? "room" : "rooms"} × ${guestLimitCheck.perRoom} per room).`;
    }
  } else if (!availability.available) {
    message = formatBookingAvailabilityMessage(availability, { quoteContext: true });
  }

  return res.json({
    ok: true,
    available,
    reason,
    message,
    canAddRoom,
    maxGuestsPerRoom: guestLimitCheck.perRoom,
    maxGuestsForRooms: guestLimitCheck.maxGuestsForRooms,
    totalRooms,
    remainingRooms: availability.remainingRooms,
    requestedRooms,
    quote: {
      startAt: quote.startAt ? quote.startAt.toISOString() : interval.startAt.toISOString(),
      endAt: quote.endAt ? quote.endAt.toISOString() : interval.endAt.toISOString(),
      nights: quote.nights,
      roomsBooked: quote.roomsBooked,
      isCustomDuration: quote.isCustomDuration,
      durationLabel: quote.durationLabel,
      nightlyRate: quote.nightlyRate,
      baseSubtotal: quote.baseSubtotal,
      discountPercent: quote.discountPercent,
      discountLabel: quote.discountLabel,
      discountAmount: quote.discountAmount,
      childChargeAmount: quote.childChargeAmount,
      infantChargeAmount: quote.infantChargeAmount,
      subtotal: quote.subtotal,
      gstRate: quote.gstRate,
      gstPercent: quote.gstPercent,
      gstLabel: quote.gstLabel,
      gstSummaryLabel: quote.gstSummaryLabel,
      gstAmount: quote.gstAmount,
      totalAmount: quote.totalAmount,
    },
  });
};

module.exports.decideBookingTimingRequest = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return respondGuestActionError(req, res, null, 400, "Invalid booking link.");
  }

  const booking = await Booking.findById(id).populate("listing", "owner");
  if (!booking || !booking.listing) {
    return respondGuestActionError(req, res, null, 404, "Booking not found.");
  }

  const hostId = booking.listing.owner?._id || booking.listing.owner;
  if (!hostId || !hostId.equals(req.user._id)) {
    return respondGuestActionError(
      req,
      res,
      id,
      403,
      "Only the listing host can approve or decline arrival timing requests.",
    );
  }

  const tr = booking.timingRequest || {};
  if (!tr.earlyCheckInRequested && !tr.lateCheckOutRequested) {
    return respondGuestActionError(
      req,
      res,
      id,
      409,
      "This booking has no early check-in or late check-out request.",
    );
  }

  const decision = String(req.body?.decision || "").trim().toLowerCase();
  if (!["approved", "declined"].includes(decision)) {
    return respondGuestActionError(req, res, id, 400, "Decision must be approved or declined.");
  }

  const hostNote = String(req.body?.hostNote || "").trim().slice(0, 300);
  booking.timingRequest = {
    earlyCheckInRequested: Boolean(tr.earlyCheckInRequested),
    lateCheckOutRequested: Boolean(tr.lateCheckOutRequested),
    status: decision,
    reviewedAt: new Date(),
    reviewedBy: req.user._id,
    hostNote,
  };
  appendBookingGuestAudit(booking, {
    action: decision === "approved" ? "timing_request_approved" : "timing_request_declined",
    actorId: req.user._id,
    actorRole: "host",
    summary: `Host ${decision} early check-in / late check-out request${hostNote ? `: ${hostNote}` : ""}`,
  });
  await booking.save();

  const flashMsg =
    decision === "approved"
      ? "Early check-in / late check-out request approved."
      : "Early check-in / late check-out request declined.";
  const redirectBack = String(req.body?.redirectTo || "").trim();
  if (redirectBack.startsWith("/") && !redirectBack.startsWith("//")) {
    req.flash("success", flashMsg);
    return res.redirect(redirectBack);
  }
  return respondGuestActionSuccess(
    req,
    res,
    booking,
    { timingRequest: booking.timingRequest },
    flashMsg,
  );
};

module.exports.buildSanitizedGuestVerificationView =
  buildSanitizedGuestVerificationView;
module.exports.evaluateExtensionUnderLock = evaluateExtensionUnderLock;
module.exports.finalizeExtensionHoldPayment = finalizeExtensionHoldPayment;
