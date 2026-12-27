const GUEST_CATEGORIES = ["adult", "child", "infant"];
const OPTIONAL_GENDERS = ["male", "female", "prefer-not-to-say", ""];
const DEFAULT_MAX_GUESTS_PER_ROOM = 2;

function getListingTotalRooms(listing) {
  return Math.max(1, Math.min(500, Math.floor(Number(listing?.totalRooms) || 1)));
}

function getListingMaxGuestsPerRoom(listing) {
  const raw = Number(listing?.maxGuestsPerRoom);
  if (Number.isFinite(raw) && raw >= 1) {
    return Math.min(20, Math.floor(raw));
  }
  return DEFAULT_MAX_GUESTS_PER_ROOM;
}

function getListingMaxTotalGuests(listing) {
  return getListingTotalRooms(listing) * getListingMaxGuestsPerRoom(listing);
}

function validateListingGuestCounts({
  listing,
  roomsBooked = 1,
  counts,
} = {}) {
  const totalRooms = getListingTotalRooms(listing);
  const perRoom = getListingMaxGuestsPerRoom(listing);
  const rooms = Math.max(1, Math.floor(Number(roomsBooked) || 1));
  if (!counts) {
    return {
      ok: false,
      code: "invalid-counts",
      message: `Select at least 1 adult (at least 1 adult per room) and up to ${rooms * perRoom} guests.`,
      maxGuestsForRooms: rooms * perRoom,
      perRoom,
      totalRooms,
    };
  }
  const countedGuests =
    Number(counts.adults || 0) + Number(counts.children || 0);
  const totalGuests = countedGuests + Number(counts.infants || 0);
  const maxGuestsForRooms = rooms * perRoom;

  if (counts.adults < rooms) {
    return {
      ok: false,
      code: "min-adult-per-room",
      message: `At least 1 adult is required per room (${rooms} ${rooms === 1 ? "adult" : "adults"} needed for ${rooms} ${rooms === 1 ? "room" : "rooms"}).`,
      maxGuestsForRooms,
      countedGuests,
      perRoom,
      totalRooms,
    };
  }
  if (countedGuests > maxGuestsForRooms) {
    const canAddRoom = rooms < totalRooms;
    return {
      ok: false,
      code: "over-room-limit",
      canAddRoom,
      message: canAddRoom
        ? `${countedGuests} guests exceed ${rooms} ${rooms === 1 ? "room" : "rooms"} (max ${perRoom} per room, not including infants). Add another room or reduce guests.`
        : `Maximum ${maxGuestsForRooms} ${maxGuestsForRooms === 1 ? "guest" : "guests"} allowed (${rooms} ${rooms === 1 ? "room" : "rooms"} × ${perRoom} per room, not including infants).`,
      maxGuestsForRooms,
      countedGuests,
      perRoom,
      totalRooms,
    };
  }
  return {
    ok: true,
    countedGuests,
    totalGuests,
    maxGuestsForRooms,
    perRoom,
    totalRooms,
  };
}

function normalizeSmartGuestCounts({ guests, adults, children, infants } = {}) {
  const hasBreakdown =
    adults !== undefined && adults !== null && String(adults).trim() !== "";
  let adultCount;
  let childCount;
  let infantCount;

  if (hasBreakdown) {
    adultCount = Number(adults);
    childCount =
      children !== undefined && children !== null && String(children).trim() !== ""
        ? Number(children)
        : 0;
    infantCount =
      infants !== undefined && infants !== null && String(infants).trim() !== ""
        ? Number(infants)
        : 0;
  } else {
    const legacyTotal = Number(guests);
    adultCount = Number.isInteger(legacyTotal) ? legacyTotal : NaN;
    childCount = 0;
    infantCount = 0;
  }

  if (
    !Number.isInteger(adultCount) ||
    adultCount < 1 ||
    !Number.isInteger(childCount) ||
    childCount < 0 ||
    !Number.isInteger(infantCount) ||
    infantCount < 0 ||
    infantCount > 20
  ) {
    return null;
  }

  const totalGuests = adultCount + childCount + infantCount;
  if (totalGuests < 1 || totalGuests > 10000) {
    return null;
  }

  return {
    adults: adultCount,
    children: childCount,
    infants: infantCount,
    totalGuests,
  };
}

function computeChildInfantCharges() {
  return {
    childChargeAmount: 0,
    infantChargeAmount: 0,
    totalGuestSurcharge: 0,
  };
}

function computeGuestCompletionStatus(booking) {
  const totalExpected = Math.max(1, Number(booking?.guests) || 1);
  const details = Array.isArray(booking?.guestDetails) ? booking.guestDetails : [];
  const names = Array.isArray(booking?.guestNames) ? booking.guestNames : [];

  const validNamedEntries =
    details.length > 0
      ? details.filter((g) => String(g?.name || "").trim().length >= 2)
      : names.filter((n) => String(n || "").trim().length >= 2);
  const namedCount = Math.min(totalExpected, Math.max(1, validNamedEntries.length));
  const missingCount = Math.max(0, totalExpected - namedCount);
  const isRosterComplete = namedCount >= totalExpected;

  return {
    totalExpected,
    namedCount,
    missingCount,
    isRosterComplete,
    statusLabel: isRosterComplete
      ? "Guest list complete"
      : `${namedCount}/${totalExpected} guests added`,
  };
}

function appendBookingGuestAudit(booking, { action, actorId, actorRole, summary }) {
  if (!booking) return;
  if (!Array.isArray(booking.guestAuditLog)) {
    booking.guestAuditLog = [];
  }
  booking.guestAuditLog.push({
    action: String(action || "updated").slice(0, 60),
    actorId: actorId || undefined,
    actorRole: actorRole || "guest",
    summary: String(summary || "").slice(0, 300),
    at: new Date(),
  });
}

module.exports = {
  GUEST_CATEGORIES,
  OPTIONAL_GENDERS,
  DEFAULT_MAX_GUESTS_PER_ROOM,
  getListingTotalRooms,
  getListingMaxGuestsPerRoom,
  getListingMaxTotalGuests,
  validateListingGuestCounts,
  normalizeSmartGuestCounts,
  computeChildInfantCharges,
  computeGuestCompletionStatus,
  appendBookingGuestAudit,
};
