const { priceQuote } = require("./bookingPricing.js");

const MS_PER_HOUR = 60 * 60 * 1000;
const UPCOMING_WINDOW_MS = 14 * 24 * MS_PER_HOUR;

function resolveBookingStartMs(booking) {
  const raw = booking?.startAt || booking?.checkIn;
  if (!raw) return NaN;
  return new Date(raw).getTime();
}

function resolveBookingEndMs(booking) {
  const raw = booking?.endAt || booking?.checkOut;
  if (!raw) return NaN;
  return new Date(raw).getTime();
}

function computeBookingCommissionSnapshot(booking) {
  const quote = priceQuote(booking);
  const commissionRate =
    booking?.platformCommissionRate !== undefined &&
    booking?.platformCommissionRate !== null
      ? Math.max(0, Math.min(1, Number(booking.platformCommissionRate)))
      : 0.1;

  const grossAmount = Number(booking?.totalAmount ?? quote.totalAmount ?? 0);
  const subtotal =
    booking?.subtotal !== undefined && booking?.subtotal !== null
      ? Number(booking.subtotal)
      : quote.subtotal;
  const commissionAmount =
    booking?.platformCommissionAmount !== undefined &&
    booking?.platformCommissionAmount !== null &&
    Number(booking.platformCommissionAmount) > 0
      ? Math.round(Number(booking.platformCommissionAmount))
      : Math.round(subtotal * commissionRate);
  const netEarnings =
    booking?.hostNetEarnings !== undefined &&
    booking?.hostNetEarnings !== null &&
    Number(booking.hostNetEarnings) > 0
      ? Math.round(Number(booking.hostNetEarnings))
      : Math.max(0, grossAmount - commissionAmount);

  return {
    grossAmount,
    subtotal,
    commissionRate,
    commissionAmount,
    netEarnings,
  };
}

function serializeUpcomingBookingItem(
  booking,
  startMs,
  endMs,
  listingTitleById,
) {
  const listingId = String(booking?.listing?._id || booking?.listing || "");
  const listingTitle =
    booking?.listing?.title ||
    (listingId ? listingTitleById.get(listingId) : "") ||
    "StayPoint Listing";
  return {
    bookingId: String(booking?._id || ""),
    _id: booking?._id,
    guestName: booking?.guestName || booking?.guest?.username || "Guest",
    listingTitle,
    startAt: !Number.isNaN(startMs)
      ? new Date(startMs)
      : booking?.startAt || booking?.checkIn || null,
    endAt: !Number.isNaN(endMs)
      ? new Date(endMs)
      : booking?.endAt || booking?.checkOut || null,
    roomsBooked: Math.max(1, Math.floor(Number(booking?.roomsBooked) || 1)),
    status: booking?.status || "confirmed",
  };
}

function computeHostAnalytics({
  listings = [],
  bookings = [],
  now = new Date(),
} = {}) {
  const IST_OFFSET_MS = 330 * 60 * 1000;
  const nowMs = now.getTime();
  const nowIst = new Date(nowMs + IST_OFFSET_MS);
  const monthStart = new Date(
    Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), 1, 0, 0, 0, 0) -
      IST_OFFSET_MS,
  );
  const monthEnd = new Date(
    Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth() + 1, 1, 0, 0, 0, 0) -
      IST_OFFSET_MS,
  );
  const monthStartMs = monthStart.getTime();
  const monthEndMs = monthEnd.getTime();
  const monthDurationMs = Math.max(MS_PER_HOUR, monthEndMs - monthStartMs);

  let totalRoomsAcrossListings = 0;
  const listingTitleById = new Map();
  for (const l of listings) {
    totalRoomsAcrossListings += Math.max(1, Math.floor(Number(l?.totalRooms) || 1));
    if (l?._id) {
      listingTitleById.set(String(l._id), String(l.title || "").trim());
    }
  }
  const totalCapacityRoomMs = totalRoomsAcrossListings * monthDurationMs;

  let monthlyRevenue = 0;
  let grossRevenue = 0;
  let totalCommission = 0;
  let netEarnings = 0;
  let pendingPayouts = 0;
  let settledPayouts = 0;
  let confirmedBookingsCount = 0;
  let totalBookingsCount = 0;
  let bookedRoomMsThisMonth = 0;

  const upcomingCheckIns = [];
  const upcomingCheckOuts = [];

  for (const booking of bookings) {
    const status = booking.status || "pending";
    const paymentStatus = booking.paymentStatus || "unpaid";
    if (["awaiting_payment", "held"].includes(status)) continue;

    if (status !== "cancelled" && status !== "declined") {
      totalBookingsCount += 1;
    }

    if (status === "confirmed" && paymentStatus === "paid") {
      confirmedBookingsCount += 1;
      const snap = computeBookingCommissionSnapshot(booking);
      grossRevenue += snap.grossAmount;
      totalCommission += snap.commissionAmount;
      netEarnings += snap.netEarnings;

      if (booking.payoutStatus === "paid_out") {
        settledPayouts += snap.netEarnings;
      } else if (booking.payoutStatus !== "reversed") {
        pendingPayouts += snap.netEarnings;
      }

      const startMs = resolveBookingStartMs(booking);
      const endMs = resolveBookingEndMs(booking);

      if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs) {
        const clampedStart = Math.max(startMs, monthStartMs);
        const clampedEnd = Math.min(endMs, monthEndMs);
        if (clampedEnd > clampedStart) {
          bookedRoomMsThisMonth += clampedEnd - clampedStart;
          monthlyRevenue += snap.netEarnings;
        }
      } else {
        const paidAtMs = booking.paidAt
          ? new Date(booking.paidAt).getTime()
          : new Date(booking.createdAt || now).getTime();
        if (paidAtMs >= monthStartMs && paidAtMs < monthEndMs) {
          monthlyRevenue += snap.netEarnings;
        }
      }

      if (!Number.isNaN(startMs) && startMs >= nowMs && startMs <= nowMs + UPCOMING_WINDOW_MS) {
        upcomingCheckIns.push(
          serializeUpcomingBookingItem(booking, startMs, endMs, listingTitleById),
        );
      }
      if (!Number.isNaN(endMs) && endMs >= nowMs && endMs <= nowMs + UPCOMING_WINDOW_MS) {
        upcomingCheckOuts.push(
          serializeUpcomingBookingItem(booking, startMs, endMs, listingTitleById),
        );
      }
    }
  }

  upcomingCheckIns.sort((a, b) => resolveBookingStartMs(a) - resolveBookingStartMs(b));
  upcomingCheckOuts.sort((a, b) => resolveBookingEndMs(a) - resolveBookingEndMs(b));

  const occupancyPercent =
    totalCapacityRoomMs > 0
      ? Math.min(
          100,
          Number(((bookedRoomMsThisMonth / totalCapacityRoomMs) * 100).toFixed(1)),
        )
      : 0;

  return {
    monthLabel: monthStart.toLocaleDateString("en-IN", {
      month: "long",
      year: "numeric",
      timeZone: "Asia/Kolkata",
    }),
    monthlyRevenue: Math.round(monthlyRevenue),
    grossRevenue: Math.round(grossRevenue),
    commissionTotal: Math.round(totalCommission),
    netEarnings: Math.round(netEarnings),
    pendingPayouts: Math.round(pendingPayouts),
    settledPayouts: Math.round(settledPayouts),
    totalBookings: totalBookingsCount,
    confirmedBookings: confirmedBookingsCount,
    occupancyPercent,
    bookedRoomHoursThisMonth: Number((bookedRoomMsThisMonth / MS_PER_HOUR).toFixed(1)),
    totalCapacityRoomHoursThisMonth: Number((totalCapacityRoomMs / MS_PER_HOUR).toFixed(1)),
    upcomingCheckIns: upcomingCheckIns.slice(0, 8),
    upcomingCheckOuts: upcomingCheckOuts.slice(0, 8),
  };
}

module.exports = {
  computeBookingCommissionSnapshot,
  computeHostAnalytics,
};
