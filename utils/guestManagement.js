const crypto = require("crypto");

const ID_TYPES = ["aadhaar", "passport", "driving_license", "voter_id"];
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

const ID_TYPE_LABELS = {
  aadhaar: "Aadhaar Card",
  passport: "Passport",
  driving_license: "Driving Licence",
  voter_id: "Voter ID",
};

function getEncryptionKey() {
  const secret =
    process.env.GUEST_ID_ENCRYPTION_KEY ||
    process.env.SECRET ||
    "staypoint-dev-guest-id-key-change-in-production";
  return crypto.createHash("sha256").update(`staypoint-guest-id:${secret}`).digest();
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

function normalizeGovernmentIdNumber(idType, rawValue) {
  const normalizedType = String(idType || "").trim().toLowerCase();
  if (!ID_TYPES.includes(normalizedType)) {
    return { ok: false, message: "Select a valid government ID type." };
  }
  const compact = String(rawValue || "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "");
  if (normalizedType === "aadhaar") {
    if (!/^\d{12}$/.test(compact) && !/^\d{4}$/.test(compact)) {
      return {
        ok: false,
        message: "Enter a valid 12-digit Aadhaar number (or last 4 digits if permitted).",
      };
    }
  } else if (normalizedType === "passport") {
    if (!/^[A-Z0-9]{6,12}$/.test(compact)) {
      return { ok: false, message: "Enter a valid passport number (6–12 characters)." };
    }
  } else if (normalizedType === "driving_license") {
    if (!/^[A-Z0-9]{8,20}$/.test(compact)) {
      return { ok: false, message: "Enter a valid driving licence number." };
    }
  } else if (normalizedType === "voter_id") {
    if (!/^[A-Z0-9]{8,14}$/.test(compact)) {
      return { ok: false, message: "Enter a valid Voter ID (EPIC) number." };
    }
  }
  return { ok: true, idType: normalizedType, compact };
}

function maskIdNumber(idType, compactValue) {
  const clean = String(compactValue || "").trim();
  const tail = clean.slice(-4);
  if (idType === "aadhaar") {
    return `XXXX-XXXX-${tail.padStart(4, "X")}`;
  }
  if (clean.length <= 4) return tail;
  return `${"X".repeat(Math.min(8, Math.max(2, clean.length - 4)))}${tail}`;
}

function encryptSensitiveId(plainText) {
  const clean = String(plainText || "").trim();
  if (!clean) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(clean, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptSensitiveId(payload) {
  if (!payload || typeof payload !== "string") return "";
  const parts = payload.split(":");
  if (parts.length !== 3) return "";
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      getEncryptionKey(),
      Buffer.from(ivHex, "hex"),
    );
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, "hex")),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    return "";
  }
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

  const verificationStatus = booking?.checkInVerification?.status || "not_submitted";
  const isRosterComplete = namedCount >= totalExpected;
  const isIdVerified = verificationStatus === "verified";
  const isIdSubmitted =
    verificationStatus === "pending_review" || verificationStatus === "verified";

  return {
    totalExpected,
    namedCount,
    missingCount,
    isRosterComplete,
    verificationStatus,
    isIdSubmitted,
    isIdVerified,
    statusLabel:
      isRosterComplete && isIdVerified
        ? "Verified & complete"
        : isRosterComplete
          ? "Guest list complete"
          : `${namedCount}/${totalExpected} guests added`,
  };
}

function buildSanitizedGuestVerificationView(booking) {
  const verification = booking?.checkInVerification || {};
  const docs = Array.isArray(verification.guestDocs) ? verification.guestDocs : [];
  return {
    status: verification.status || "not_submitted",
    submittedAt: verification.submittedAt || null,
    reviewedAt: verification.reviewedAt || null,
    rejectionReason: verification.rejectionReason || "",
    guestDocs: docs.map((doc) => ({
      guestName: doc.guestName,
      idType: doc.idType,
      idTypeLabel: ID_TYPE_LABELS[doc.idType] || doc.idType,
      maskedIdNumber: doc.maskedIdNumber,
      nationality: doc.nationality || "Indian",
      city: doc.city || "",
      submittedAt: doc.submittedAt || null,
    })),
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
  ID_TYPES,
  ID_TYPE_LABELS,
  GUEST_CATEGORIES,
  OPTIONAL_GENDERS,
  DEFAULT_MAX_GUESTS_PER_ROOM,
  getListingTotalRooms,
  getListingMaxGuestsPerRoom,
  getListingMaxTotalGuests,
  validateListingGuestCounts,
  normalizeSmartGuestCounts,
  computeChildInfantCharges,
  normalizeGovernmentIdNumber,
  maskIdNumber,
  encryptSensitiveId,
  decryptSensitiveId,
  computeGuestCompletionStatus,
  buildSanitizedGuestVerificationView,
  appendBookingGuestAudit,
};
