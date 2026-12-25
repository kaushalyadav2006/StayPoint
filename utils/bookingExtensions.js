const mongoose = require("mongoose");
const BookingExtensionHold = require("../models/bookingExtensionHold.js");
const {
  priceQuote,
  DEFAULT_CHECKOUT_HOUR_UTC,
  formatUtcDisplayDateTime,
} = require("./bookingPricing.js");

const EXTENSION_HOLD_DURATION_MS = 15 * 60 * 1000;
const MIN_EXTENSION_MS = 60 * 60 * 1000; // 1 hour minimum
const MAX_EXTENSION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days max per extension
const EXTENSION_CLEANUP_INTERVAL_MS = 60 * 1000;

let cleanupTimer = null;

function logExtensionEvent(event, details = {}) {
  const payload = {
    scope: "booking-extension",
    event,
    at: new Date().toISOString(),
    ...details,
  };
  console.info(JSON.stringify(payload));
}

function toUtcMidnight(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

function resolveBookingEffectiveEndAt(booking) {
  if (!booking) return null;
  if (booking.endAt) {
    const parsed = new Date(booking.endAt);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  if (booking.checkOut) {
    const day = toUtcMidnight(new Date(booking.checkOut));
    if (!day) return null;
    return new Date(
      Date.UTC(
        day.getUTCFullYear(),
        day.getUTCMonth(),
        day.getUTCDate(),
        DEFAULT_CHECKOUT_HOUR_UTC,
        0,
        0,
        0,
      ),
    );
  }
  return null;
}

function getListingTurnoverBufferMs(listing) {
  const raw =
    listing?.turnoverBufferMinutes !== undefined &&
    listing?.turnoverBufferMinutes !== null
      ? Number(listing.turnoverBufferMinutes)
      : Number(process.env.EXTENSION_BUFFER_MINUTES || 0);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(12 * 60 * 60 * 1000, Math.round(raw * 60 * 1000));
}

function resolveExtensionTarget({ booking, type = "hours_6", endAt, now = new Date() }) {
  if (!booking) {
    return { ok: false, statusCode: 404, message: "Booking not found." };
  }
  if (booking.status !== "confirmed" || booking.paymentStatus !== "paid") {
    return {
      ok: false,
      statusCode: 400,
      message: "Only confirmed, paid bookings can be extended.",
    };
  }

  const oldEndAt = resolveBookingEffectiveEndAt(booking);
  if (!oldEndAt) {
    return {
      ok: false,
      statusCode: 400,
      message: "Existing booking check-out timestamp is invalid.",
    };
  }

  // Allow slight grace (2h) around current checkout while rejecting past stays.
  if (oldEndAt.getTime() < now.getTime() - 2 * 60 * 60 * 1000) {
    return {
      ok: false,
      statusCode: 400,
      message: "Completed stays from the past cannot be extended.",
    };
  }

  const normalizedType = ["hours_6", "night_1", "partial", "custom"].includes(type)
    ? type
    : "custom";

  let newEndAt;
  if (normalizedType === "hours_6") {
    newEndAt = new Date(oldEndAt.getTime() + 6 * 60 * 60 * 1000);
  } else if (normalizedType === "night_1") {
    newEndAt = new Date(oldEndAt.getTime() + 24 * 60 * 60 * 1000);
  } else {
    const parsed = endAt ? new Date(endAt) : null;
    if (!parsed || Number.isNaN(parsed.getTime())) {
      return {
        ok: false,
        statusCode: 400,
        message: "Provide a valid extension end timestamp.",
      };
    }
    newEndAt = parsed;
  }

  const extensionMs = newEndAt.getTime() - oldEndAt.getTime();
  if (extensionMs < MIN_EXTENSION_MS) {
    return {
      ok: false,
      statusCode: 400,
      message: "Minimum extension duration is 1 hour.",
    };
  }
  if (extensionMs > MAX_EXTENSION_MS) {
    return {
      ok: false,
      statusCode: 400,
      message: "Single extension cannot exceed 30 days.",
    };
  }
  if (newEndAt.getTime() <= now.getTime()) {
    return {
      ok: false,
      statusCode: 400,
      message: "Extension end time must be in the future.",
    };
  }

  return {
    ok: true,
    extensionType: normalizedType,
    oldEndAt,
    newEndAt,
    oldCheckOut: toUtcMidnight(oldEndAt),
    newCheckOut: toUtcMidnight(newEndAt),
  };
}

function computeExtensionQuote({ listing, booking, oldEndAt, newEndAt }) {
  const gstOverride =
    booking?.gstRate !== undefined && booking?.gstRate !== null
      ? booking.gstRate
      : listing?.gstRate;
  const quote = priceQuote({
    listing,
    nightlyRate: listing?.price,
    gstRate: gstOverride,
    startAt: oldEndAt,
    endAt: newEndAt,
  });
  return quote;
}

function formatUtcClock12h(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  const hours24 = date.getUTCHours();
  const mins = String(date.getUTCMinutes()).padStart(2, "0");
  const period = hours24 >= 12 ? "PM" : "AM";
  const hours12 = hours24 % 12 || 12;
  return `${hours12}:${mins} ${period} UTC`;
}

/**
 * Finds the maximum continuous end timestamp [oldEndAt, candidateEnd) where occupied
 * rooms remain strictly below totalRooms, factoring cleaning/turnover buffer before
 * any incoming interval that starts at or after oldEndAt.
 */
function computeMaxContinuousExtensionEnd({
  intervals = [],
  totalRooms = 1,
  oldEndAt,
  requestedEndAt,
  bufferMs = 0,
}) {
  const rooms = Math.max(1, Math.floor(Number(totalRooms) || 1));
  const startMs = oldEndAt.getTime();
  const limitMs = requestedEndAt.getTime();
  if (limitMs <= startMs) return null;

  const boundaries = new Set([startMs, limitMs]);
  const normalizedIntervals = [];

  for (const item of intervals) {
    if (!item?.startAt || !item?.endAt) continue;
    const rawStart = new Date(item.startAt).getTime();
    const rawEnd = new Date(item.endAt).getTime();
    if (Number.isNaN(rawStart) || Number.isNaN(rawEnd) || rawEnd <= rawStart) {
      continue;
    }
    // Apply cleaning/turnover buffer ahead of upcoming check-ins starting >= oldEndAt.
    const effectiveStart =
      bufferMs > 0 && rawStart >= startMs
        ? Math.max(startMs, rawStart - bufferMs)
        : rawStart;
    if (rawEnd <= startMs || effectiveStart >= limitMs) continue;

    const clampedStart = Math.max(effectiveStart, startMs);
    const clampedEnd = Math.min(rawEnd, limitMs);
    if (clampedEnd <= clampedStart) continue;

    normalizedIntervals.push({ startMs: clampedStart, endMs: clampedEnd });
    boundaries.add(clampedStart);
    boundaries.add(clampedEnd);
  }

  const sorted = [...boundaries].sort((a, b) => a - b);
  let maxEndMs = startMs;

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const segStart = sorted[i];
    const segEnd = sorted[i + 1];
    if (segEnd <= segStart) continue;

    let activeCount = 0;
    for (const item of normalizedIntervals) {
      if (item.startMs < segEnd && item.endMs > segStart) {
        activeCount += 1;
      }
    }
    if (activeCount >= rooms) {
      break;
    }
    maxEndMs = segEnd;
  }

  if (maxEndMs - startMs < MIN_EXTENSION_MS) {
    return null;
  }
  return new Date(maxEndMs);
}

function buildPartialExtensionSuggestion({
  listing,
  booking,
  intervals,
  totalRooms,
  oldEndAt,
  requestedEndAt,
  bufferMs,
}) {
  const partialEndAt = computeMaxContinuousExtensionEnd({
    intervals,
    totalRooms,
    oldEndAt,
    requestedEndAt,
    bufferMs,
  });
  if (!partialEndAt || partialEndAt.getTime() >= requestedEndAt.getTime()) {
    return null;
  }

  const quote = computeExtensionQuote({
    listing,
    booking,
    oldEndAt,
    newEndAt: partialEndAt,
  });
  if (!quote || quote.totalAmount < 1) return null;

  const endTimeLabel = formatUtcClock12h(partialEndAt);
  const fullSameDay =
    partialEndAt.getUTCFullYear() === oldEndAt.getUTCFullYear() &&
    partialEndAt.getUTCMonth() === oldEndAt.getUTCMonth() &&
    partialEndAt.getUTCDate() === oldEndAt.getUTCDate();
  const untilLabel = fullSameDay
    ? endTimeLabel
    : formatUtcDisplayDateTime(partialEndAt);

  return {
    available: true,
    extensionType: "partial",
    oldEndAt: oldEndAt.toISOString(),
    endAt: partialEndAt.toISOString(),
    durationLabel: quote.durationLabel,
    subtotal: quote.subtotal,
    gstRate: quote.gstRate,
    gstPercent: quote.gstPercent,
    gstLabel: quote.gstLabel,
    gstAmount: quote.gstAmount,
    totalAmount: quote.totalAmount,
    message: `Full duration unavailable, but you can extend your stay until ${untilLabel} (+${quote.durationLabel}).`,
  };
}

function buildNearbyStaysFallback({ listing, oldEndAt, newEndAt }) {
  const params = new URLSearchParams();
  if (listing?.location) {
    params.set("q", String(listing.location).trim());
  } else if (listing?.country) {
    params.set("country", String(listing.country).trim());
  }
  params.set("startAt", oldEndAt.toISOString());
  params.set("endAt", newEndAt.toISOString());

  return {
    available: true,
    startAt: oldEndAt.toISOString(),
    endAt: newEndAt.toISOString(),
    ctaLabel: `View available nearby stays from ${formatUtcDisplayDateTime(oldEndAt)}`,
    redirectUrl: `/listings?${params.toString()}`,
  };
}

async function expireStaleExtensionHolds(listingId = null, now = new Date()) {
  const filter = {
    status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
    expiresAt: { $lte: now },
    $or: [
      { razorpayPaymentId: { $exists: false } },
      { razorpayPaymentId: null },
      { razorpayPaymentId: "" },
    ],
  };
  if (listingId) {
    if (!mongoose.isValidObjectId(listingId)) return { modifiedCount: 0 };
    filter.listingId = listingId;
  }
  const result = await BookingExtensionHold.updateMany(filter, {
    $set: { status: "EXPIRED" },
  });
  if (result.modifiedCount > 0) {
    logExtensionEvent("holds_expired", {
      listingId: listingId ? String(listingId) : "all",
      count: result.modifiedCount,
    });
  }
  return result;
}

async function cleanupExpiredExtensionHolds(now = new Date()) {
  return expireStaleExtensionHolds(null, now);
}

function startExtensionHoldCleanupWorker({
  intervalMs = EXTENSION_CLEANUP_INTERVAL_MS,
} = {}) {
  if (cleanupTimer) return cleanupTimer;
  cleanupTimer = setInterval(() => {
    cleanupExpiredExtensionHolds(new Date()).catch((err) => {
      console.error("Extension hold cleanup worker failed:", err?.message || err);
    });
  }, intervalMs);
  if (typeof cleanupTimer.unref === "function") {
    cleanupTimer.unref();
  }
  return cleanupTimer;
}

function stopExtensionHoldCleanupWorker() {
  if (!cleanupTimer) return;
  clearInterval(cleanupTimer);
  cleanupTimer = null;
}

async function runWithOptionalTransaction(work) {
  let session = null;
  try {
    session = await mongoose.startSession();
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (err) {
    const message = String(err?.message || "");
    const isStandaloneUnsupported =
      err?.code === 20 ||
      err?.codeName === "IllegalOperation" ||
      /Transaction numbers are only allowed on a replica set/i.test(message) ||
      /Sessions are not supported/i.test(message);
    if (!isStandaloneUnsupported) {
      throw err;
    }
    return work(null);
  } finally {
    if (session) {
      await session.endSession().catch(() => {});
    }
  }
}

module.exports = {
  EXTENSION_HOLD_DURATION_MS,
  MIN_EXTENSION_MS,
  MAX_EXTENSION_MS,
  EXTENSION_CLEANUP_INTERVAL_MS,
  logExtensionEvent,
  resolveBookingEffectiveEndAt,
  getListingTurnoverBufferMs,
  resolveExtensionTarget,
  computeExtensionQuote,
  computeMaxContinuousExtensionEnd,
  buildPartialExtensionSuggestion,
  buildNearbyStaysFallback,
  expireStaleExtensionHolds,
  cleanupExpiredExtensionHolds,
  startExtensionHoldCleanupWorker,
  stopExtensionHoldCleanupWorker,
  runWithOptionalTransaction,
};
