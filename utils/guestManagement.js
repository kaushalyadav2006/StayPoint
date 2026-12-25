const crypto = require("crypto");

const ID_TYPES = ["aadhaar", "passport", "driving_license", "voter_id"];
const GUEST_CATEGORIES = ["adult", "child", "infant"];
const OPTIONAL_GENDERS = ["male", "female", "prefer-not-to-say", ""];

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
    infantCount < 0
  ) {
    return null;
  }

  const totalGuests = adultCount + childCount + infantCount;
  if (totalGuests < 1 || totalGuests > 50) {
    return null;
  }

  return {
    adults: adultCount,
    children: childCount,
    infants: infantCount,
    totalGuests,
  };
}

function computeChildInfantCharges({
  listing,
  children = 0,
  infants = 0,
  billableUnits = 1,
} = {}) {
  const pricing = listing?.guestPricing || {};
  const perChildNight = Math.max(
    0,
    Math.round(Number(pricing.extraChildChargePerNight) || 0),
  );
  const perInfantNight = Math.max(
    0,
    Math.round(Number(pricing.extraInfantChargePerNight) || 0),
  );
  const cCount = Math.max(0, Math.floor(Number(children) || 0));
  const iCount = Math.max(0, Math.floor(Number(infants) || 0));
  const units = Math.max(0, Number(billableUnits) || 0);

  const childChargeAmount =
    perChildNight > 0 && cCount > 0 ? Math.round(perChildNight * cCount * units) : 0;
  const infantChargeAmount =
    perInfantNight > 0 && iCount > 0 ? Math.round(perInfantNight * iCount * units) : 0;

  return {
    childChargeAmount,
    infantChargeAmount,
    totalGuestSurcharge: childChargeAmount + infantChargeAmount,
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
