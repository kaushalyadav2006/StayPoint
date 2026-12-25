const mongoose = require("mongoose");
const BookingExtensionHold = require("../models/bookingExtensionHold.js");
const {
  priceQuote,
  resolveIndianHotelGstRate,
  computeApplicableDiscount,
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

  const normalizedType = [
    "hours_6",
    "hours_12",
    "night_1",
    "partial",
    "custom",
  ].includes(type)
    ? type
    : "custom";

  let newEndAt;
  if (normalizedType === "hours_6") {
    newEndAt = new Date(oldEndAt.getTime() + 6 * 60 * 60 * 1000);
  } else if (normalizedType === "hours_12") {
    newEndAt = new Date(oldEndAt.getTime() + 12 * 60 * 60 * 1000);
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

function formatExtensionDurationLabel(exactHours) {
  if (exactHours < 24) {
    const rounded = Math.round(exactHours * 10) / 10;
    return `${rounded} ${rounded === 1 ? "hour" : "hours"}`;
  }
  const exactDays = exactHours / 24;
  if (Math.abs(exactDays - Math.round(exactDays)) < 0.02) {
    const n = Math.round(exactDays);
    return `${n} ${n === 1 ? "night" : "nights"}`;
  }
  const roundedHours = Math.round(exactHours);
  if (roundedHours % 12 === 0 && roundedHours < 72) {
    const halfDays = roundedHours / 24;
    return `${halfDays} days (${roundedHours}h)`;
  }
  return `${roundedHours} hours`;
}

function computeExtensionQuote({ listing, booking, oldEndAt, newEndAt, extensionType }) {
  const durationMs = Math.max(
    60 * 60 * 1000,
    new Date(newEndAt).getTime() - new Date(oldEndAt).getTime(),
  );
  const exactHours = durationMs / (60 * 60 * 1000);
  const nightlyRate = Math.max(
    1,
    Math.round(Number(listing?.price || booking?.nightlyRate || 0)),
  );
  const extCfg = listing?.extensionPricing || {};
  const hourlyRate =
    extCfg.hourlyRate !== undefined &&
    extCfg.hourlyRate !== null &&
    Number(extCfg.hourlyRate) > 0
      ? Math.round(Number(extCfg.hourlyRate))
      : 0;
  const minCharge =
    Number(extCfg.minCharge) > 0 ? Math.round(Number(extCfg.minCharge)) : 0;
  const hours6Pct =
    Number(extCfg.hours6Percent) >= 1 && Number(extCfg.hours6Percent) <= 100
      ? Number(extCfg.hours6Percent)
      : 30;
  const hours12Pct =
    Number(extCfg.hours12Percent) >= 1 && Number(extCfg.hours12Percent) <= 100
      ? Number(extCfg.hours12Percent)
      : 60;

  let baseSubtotal = nightlyRate;
  let pricingMode = "nightly";
  let pricingRuleLabel = "";
  let pricingFormulaDetail = "";
  let capApplied = false;
  const fmtHrs = Math.round(exactHours * 10) / 10;

  if (extensionType === "night_1" || Math.abs(exactHours - 24) < 0.05) {
    baseSubtotal = Math.max(1, Math.max(nightlyRate, minCharge));
    pricingMode = "nightly";
    pricingRuleLabel = `100% of nightly rate (₹ ${nightlyRate.toLocaleString("en-IN")})`;
    pricingFormulaDetail = `100% × ₹${nightlyRate.toLocaleString("en-IN")}/night = ₹${nightlyRate.toLocaleString("en-IN")}`;
  } else if (extensionType === "hours_6" || exactHours <= 6) {
    const floorAmt = Math.round((nightlyRate * hours6Pct) / 100);
    const hourlyAmt = hourlyRate > 0 ? Math.round(exactHours * hourlyRate) : 0;
    const preCap = Math.max(hourlyAmt, floorAmt, minCharge);
    baseSubtotal = Math.min(nightlyRate, Math.max(1, preCap));
    capApplied = preCap > nightlyRate;
    pricingMode = hourlyAmt > floorAmt ? "hourly" : "hybrid";
    if (capApplied) {
      pricingRuleLabel = `Capped at applicable nightly rate (₹ ${nightlyRate.toLocaleString("en-IN")})`;
    } else if (hourlyRate > 0 && hourlyAmt >= floorAmt) {
      pricingRuleLabel = `Hourly rate (${fmtHrs}h × ₹ ${hourlyRate.toLocaleString("en-IN")}/hr)`;
    } else {
      pricingRuleLabel = `${hours6Pct}% of nightly rate floor`;
    }
    const floorPart = `${hours6Pct}% × ₹${nightlyRate.toLocaleString("en-IN")}/night = ₹${floorAmt.toLocaleString("en-IN")}`;
    pricingFormulaDetail =
      hourlyRate > 0
        ? `Greater of (${fmtHrs}h × ₹${hourlyRate.toLocaleString("en-IN")}/hr = ₹${hourlyAmt.toLocaleString("en-IN")}) or (${floorPart}), capped at ₹${nightlyRate.toLocaleString("en-IN")} → ₹${baseSubtotal.toLocaleString("en-IN")}`
        : `${floorPart}${capApplied ? ` (capped at ₹${nightlyRate.toLocaleString("en-IN")})` : ""}`;
  } else if (extensionType === "hours_12" || exactHours <= 12) {
    const fallbackAmt = Math.round((nightlyRate * hours12Pct) / 100);
    const hourlyAmt = hourlyRate > 0 ? Math.round(exactHours * hourlyRate) : 0;
    const chosen = hourlyRate > 0 ? hourlyAmt : fallbackAmt;
    baseSubtotal = Math.max(1, Math.max(chosen, minCharge));
    pricingMode = hourlyRate > 0 ? "hourly" : "hybrid";
    pricingRuleLabel =
      hourlyRate > 0
        ? `Hourly rate (${fmtHrs}h × ₹ ${hourlyRate.toLocaleString("en-IN")}/hr)`
        : `${hours12Pct}% nightly fallback`;
    pricingFormulaDetail =
      hourlyRate > 0
        ? `${fmtHrs}h × ₹${hourlyRate.toLocaleString("en-IN")}/hr = ₹${hourlyAmt.toLocaleString("en-IN")}`
        : `${hours12Pct}% × ₹${nightlyRate.toLocaleString("en-IN")}/night fallback = ₹${fallbackAmt.toLocaleString("en-IN")}`;
  } else if (exactHours < 24) {
    const fallbackAmt = Math.round((nightlyRate * exactHours) / 24);
    const hourlyAmt = hourlyRate > 0 ? Math.round(exactHours * hourlyRate) : 0;
    const preCap = Math.max(hourlyRate > 0 ? hourlyAmt : fallbackAmt, minCharge);
    baseSubtotal = Math.min(nightlyRate, Math.max(1, preCap));
    capApplied = preCap > nightlyRate;
    pricingMode = "hybrid";
    pricingRuleLabel = capApplied
      ? "Capped at nightly rate"
      : "Pro-rata extension pricing";
    pricingFormulaDetail =
      hourlyRate > 0
        ? `${fmtHrs}h × ₹${hourlyRate.toLocaleString("en-IN")}/hr = ₹${hourlyAmt.toLocaleString("en-IN")}${capApplied ? ` (capped at ₹${nightlyRate.toLocaleString("en-IN")})` : ""}`
        : `${fmtHrs}h / 24h × ₹${nightlyRate.toLocaleString("en-IN")}/night = ₹${baseSubtotal.toLocaleString("en-IN")}`;
  } else {
    const fullUnits = exactHours / 24;
    baseSubtotal = Math.max(
      1,
      Math.max(Math.round(nightlyRate * fullUnits), minCharge),
    );
    pricingMode = "nightly";
    pricingRuleLabel = `Nightly rate (₹ ${nightlyRate.toLocaleString("en-IN")}/night)`;
    pricingFormulaDetail = `${Math.round(fullUnits * 100) / 100} nights × ₹${nightlyRate.toLocaleString("en-IN")}/night = ₹${baseSubtotal.toLocaleString("en-IN")}`;
  }

  if (minCharge > 0 && baseSubtotal === minCharge) {
    pricingRuleLabel = `Minimum extension charge (₹ ${minCharge.toLocaleString("en-IN")})`;
    pricingFormulaDetail = `Host minimum extension charge applied: ₹${minCharge.toLocaleString("en-IN")}`;
  }

  // Compute non-stackable single best discount across cumulative stay or extension window.
  const origStart =
    booking?.startAt || booking?.checkIn
      ? new Date(booking.startAt || booking.checkIn)
      : oldEndAt;
  const cumulativeUnits = Math.max(
    exactHours / 24,
    (new Date(newEndAt).getTime() - origStart.getTime()) / (24 * 60 * 60 * 1000),
  );
  const bestDiscount = computeApplicableDiscount({
    discounts: listing?.discounts,
    billableUnits: cumulativeUnits,
    startAt: oldEndAt,
    endAt: newEndAt,
  });

  const discountPercent = bestDiscount.percent > 0 ? bestDiscount.percent : 0;
  const discountLabel = bestDiscount.label || "";
  const discountAmount =
    discountPercent > 0
      ? Math.min(
          Math.max(0, baseSubtotal - 1),
          Math.round((baseSubtotal * discountPercent) / 100),
        )
      : 0;
  const subtotal = Math.max(1, baseSubtotal - discountAmount);

  const effectiveNightlyForGst =
    discountPercent > 0
      ? Math.round(nightlyRate * (1 - discountPercent / 100))
      : nightlyRate;
  const explicitZeroGst = booking?.gstRate === 0 || listing?.gstRate === 0;
  const gstRate = explicitZeroGst
    ? 0
    : resolveIndianHotelGstRate({
        listing,
        nightlyRate: effectiveNightlyForGst,
      });
  const gstPercent = Number((gstRate * 100).toFixed(2));
  const gstLabel = gstRate > 0 ? `GST (${gstPercent}%)` : "GST (0% Exempt)";
  const gstSummaryLabel = gstRate > 0 ? `${gstPercent}% GST` : "GST exempt (0%)";
  const gstAmount = Math.round(subtotal * gstRate);
  const totalAmount = subtotal + gstAmount;

  return {
    startAt: new Date(oldEndAt),
    endAt: new Date(newEndAt),
    nightlyRate,
    hourlyRateApplied: hourlyRate,
    minChargeApplied: minCharge,
    pricingMode,
    pricingRuleLabel,
    pricingFormulaDetail,
    capApplied,
    extensionHours: Math.round(exactHours * 10) / 10,
    durationLabel: formatExtensionDurationLabel(exactHours),
    baseSubtotal,
    discountPercent,
    discountLabel,
    discountAmount,
    subtotal,
    gstRate,
    gstPercent,
    gstLabel,
    gstSummaryLabel,
    gstAmount,
    totalAmount,
  };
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
    pricingMode: quote.pricingMode,
    pricingRuleLabel: quote.pricingRuleLabel,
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
