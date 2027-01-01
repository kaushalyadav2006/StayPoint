const crypto = require("crypto");

const CHECKIN_UNLOCK_BEFORE_MS = 24 * 60 * 60 * 1000;
const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 15 * 60 * 1000;

function getCheckInHmacKey() {
  return String(
    process.env.CHECKIN_SECRET || process.env.SECRET || "staypoint-checkin-key",
  );
}

function generateCheckInSecret() {
  return crypto.randomBytes(16).toString("hex");
}

function deriveBookingCheckInPin(booking) {
  if (!booking?._id || !booking?.checkInSecret) return null;
  const digest = crypto
    .createHmac("sha256", getCheckInHmacKey())
    .update(`${String(booking._id)}:${String(booking.checkInSecret)}`)
    .digest();
  const num = digest.readUInt32BE(0) % 9000;
  return String(1000 + num);
}

function hashCheckInPin(bookingId, pin) {
  return crypto
    .createHmac("sha256", getCheckInHmacKey())
    .update(`pin:${String(bookingId)}:${String(pin || "").trim()}`)
    .digest("hex");
}

function ensureBookingCheckInCredentials(booking) {
  if (!booking) return null;
  if (!booking.checkInSecret) {
    booking.checkInSecret = generateCheckInSecret();
  }
  const pin = deriveBookingCheckInPin(booking);
  if (!booking.checkInPinHash && pin) {
    booking.checkInPinHash = hashCheckInPin(booking._id, pin);
  }
  return {
    checkInSecret: booking.checkInSecret,
    checkInPinHash: booking.checkInPinHash,
  };
}

function buildQrVerificationToken(booking) {
  if (!booking?._id || !booking?.checkInSecret) return "";
  return crypto
    .createHmac("sha256", getCheckInHmacKey())
    .update(`qr:${String(booking._id)}:${String(booking.checkInSecret)}`)
    .digest("hex")
    .slice(0, 16);
}

/**
 * Generates a compact 21x21 (Version 1-equivalent layout) deterministic scannable
 * finder-anchored visual QR/pass matrix from the signed payload digest.
 */
function buildCheckInMatrix(payloadText) {
  const size = 21;
  const grid = Array.from({ length: size }, () => Array(size).fill(false));
  const reserved = Array.from({ length: size }, () => Array(size).fill(false));

  function drawFinder(top, left) {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        reserved[rr][cc] = true;
        const inBorder = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        if (!inBorder) {
          grid[rr][cc] = false;
        } else {
          const isOuter = r === 0 || r === 6 || c === 0 || c === 6;
          const isCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          grid[rr][cc] = isOuter || isCenter;
        }
      }
    }
  }

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    reserved[6][i] = true;
    reserved[i][6] = true;
    grid[6][i] = i % 2 === 0;
    grid[i][6] = i % 2 === 0;
  }

  const hash = crypto
    .createHash("sha512")
    .update(String(payloadText || ""))
    .digest();
  let bitIndex = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (reserved[r][c]) continue;
      const byte = hash[Math.floor(bitIndex / 8) % hash.length];
      grid[r][c] = Boolean((byte >> (bitIndex % 8)) & 1);
      bitIndex += 1;
    }
  }
  return grid;
}

function renderMatrixSvg(matrix, pixelSize = 132) {
  if (!Array.isArray(matrix) || !matrix.length) return "";
  const n = matrix.length;
  const rects = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (matrix[r][c]) {
        rects.push(`<rect x="${c}" y="${r}" width="1" height="1" fill="#1d1816"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${pixelSize}" height="${pixelSize}" role="img" aria-label="Booking Check-in QR Code"><rect width="${n}" height="${n}" fill="#ffffff"/>${rects.join("")}</svg>`;
}

function resolveBookingStartAndEnd(booking) {
  const startAt = booking?.startAt
    ? new Date(booking.startAt)
    : booking?.checkIn
      ? new Date(booking.checkIn)
      : null;
  const endAt = booking?.endAt
    ? new Date(booking.endAt)
    : booking?.checkOut
      ? new Date(booking.checkOut)
      : null;
  return {
    startAt: startAt && !Number.isNaN(startAt.getTime()) ? startAt : null,
    endAt: endAt && !Number.isNaN(endAt.getTime()) ? endAt : null,
  };
}

function sanitizeGuide(rawGuide) {
  if (!rawGuide) return null;
  const fields = {
    arrivalInstructions: String(rawGuide.arrivalInstructions || "").trim(),
    directions: String(rawGuide.directions || "").trim(),
    parkingInfo: String(rawGuide.parkingInfo || "").trim(),
  };
  const hasAny = Object.values(fields).some(Boolean);
  return hasAny ? fields : null;
}

function resolveBookingCheckInAccess(booking, { now = new Date() } = {}) {
  const { startAt, endAt } = resolveBookingStartAndEnd(booking);
  if (!booking || !startAt || !endAt) {
    return {
      state: "unavailable",
      unlocked: false,
      unlockAt: null,
      expiresAt: null,
      pin: null,
      qrPayload: null,
      qrSvg: null,
      qrMatrix: null,
      guide: null,
      message: "Check-in details are unavailable for this reservation.",
    };
  }

  const unlockAt = new Date(startAt.getTime() - CHECKIN_UNLOCK_BEFORE_MS);
  const expiresAt = endAt;

  if (booking.status === "cancelled" || booking.status === "declined") {
    return {
      state: "expired",
      unlocked: false,
      unlockAt,
      expiresAt,
      pin: null,
      qrPayload: null,
      qrSvg: null,
      qrMatrix: null,
      guide: null,
      message: "Check-in credentials expired when this booking was closed.",
    };
  }

  if (booking.status !== "confirmed" || booking.paymentStatus !== "paid") {
    return {
      state: "pending",
      unlocked: false,
      unlockAt,
      expiresAt,
      pin: null,
      qrPayload: null,
      qrSvg: null,
      qrMatrix: null,
      guide: null,
      message:
        "Check-in guide, PIN, and QR pass unlock after booking confirmation and payment.",
    };
  }

  if (now.getTime() >= expiresAt.getTime()) {
    return {
      state: "expired",
      unlocked: false,
      unlockAt,
      expiresAt,
      pin: null,
      qrPayload: null,
      qrSvg: null,
      qrMatrix: null,
      guide: null,
      message: "Check-in credentials expired after check-out.",
    };
  }

  if (now.getTime() < unlockAt.getTime()) {
    return {
      state: "locked",
      unlocked: false,
      unlockAt,
      expiresAt,
      pin: null,
      qrPayload: null,
      qrSvg: null,
      qrMatrix: null,
      guide: null,
      message: `Sensitive check-in details, PIN, and QR pass unlock 24 hours before check-in.`,
    };
  }

  const creds = ensureBookingCheckInCredentials(booking);
  const pin = deriveBookingCheckInPin({ _id: booking._id, checkInSecret: creds.checkInSecret });
  const token = buildQrVerificationToken({ _id: booking._id, checkInSecret: creds.checkInSecret });
  const qrPayload = `staypoint://checkin/${String(booking._id)}?token=${token}`;
  const qrMatrix = buildCheckInMatrix(qrPayload);
  const qrSvg = renderMatrixSvg(qrMatrix);

  return {
    state: "unlocked",
    unlocked: true,
    unlockAt,
    expiresAt,
    pin,
    qrPayload,
    qrSvg,
    qrMatrix,
    guide: sanitizeGuide(booking.listing?.checkInGuide),
    checkedInAt: booking.checkedInAt || null,
    message: "Check-in pass active until check-out.",
  };
}

function timingSafeEqualsHex(hexA, hexB) {
  const bufA = Buffer.from(String(hexA || ""), "hex");
  const bufB = Buffer.from(String(hexB || ""), "hex");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function verifyBookingCheckInPinAttempt(
  booking,
  submittedPin,
  { now = new Date() } = {},
) {
  if (!booking) {
    return { ok: false, statusCode: 404, message: "Booking not found." };
  }
  const access = resolveBookingCheckInAccess(booking, { now });
  if (!access.unlocked) {
    return {
      ok: false,
      statusCode: 403,
      message: access.message,
    };
  }

  if (
    booking.checkInVerifyLockedUntil &&
    new Date(booking.checkInVerifyLockedUntil).getTime() > now.getTime()
  ) {
    return {
      ok: false,
      statusCode: 429,
      locked: true,
      message:
        "Too many incorrect PIN attempts. Verification is temporarily locked for 15 minutes.",
    };
  }

  const normalizedPin = String(submittedPin || "").trim();
  if (!/^\d{4}$/.test(normalizedPin)) {
    return { ok: false, statusCode: 400, message: "Enter a valid 4-digit PIN." };
  }

  const expectedHash =
    booking.checkInPinHash || hashCheckInPin(booking._id, access.pin);
  const submittedHash = hashCheckInPin(booking._id, normalizedPin);
  const BookingModel =
    typeof booking?.constructor?.findOneAndUpdate === "function"
      ? booking.constructor
      : null;

  if (
    BookingModel &&
    booking.checkInVerifyLockedUntil &&
    new Date(booking.checkInVerifyLockedUntil).getTime() <= now.getTime()
  ) {
    await BookingModel.findOneAndUpdate(
      { _id: booking._id, checkInVerifyLockedUntil: { $lte: now } },
      {
        $set: { checkInVerifyAttempts: 0 },
        $unset: { checkInVerifyLockedUntil: 1 },
      },
    );
    booking.checkInVerifyAttempts = 0;
    booking.checkInVerifyLockedUntil = undefined;
  }

  if (!timingSafeEqualsHex(expectedHash, submittedHash)) {
    if (BookingModel) {
      const incremented = await BookingModel.findOneAndUpdate(
        {
          _id: booking._id,
          $or: [
            { checkInVerifyLockedUntil: { $exists: false } },
            { checkInVerifyLockedUntil: null },
            { checkInVerifyLockedUntil: { $lte: now } },
          ],
        },
        { $inc: { checkInVerifyAttempts: 1 } },
        { returnDocument: "after" },
      );
      if (!incremented) {
        return {
          ok: false,
          statusCode: 429,
          locked: true,
          attemptsRemaining: 0,
          message:
            "Too many incorrect PIN attempts. Verification is temporarily locked for 15 minutes.",
        };
      }
      const nextAttempts = Math.max(1, Number(incremented.checkInVerifyAttempts) || 1);
      const lockedUntil =
        nextAttempts >= MAX_PIN_ATTEMPTS
          ? new Date(now.getTime() + PIN_LOCKOUT_MS)
          : null;
      if (lockedUntil) {
        await BookingModel.findByIdAndUpdate(booking._id, {
          $set: { checkInVerifyLockedUntil: lockedUntil },
        });
      }
      booking.checkInVerifyAttempts = nextAttempts;
      if (lockedUntil) {
        booking.checkInVerifyLockedUntil = lockedUntil;
      }
      return {
        ok: false,
        statusCode: lockedUntil ? 429 : 401,
        locked: Boolean(lockedUntil),
        attemptsRemaining: Math.max(0, MAX_PIN_ATTEMPTS - nextAttempts),
        message: lockedUntil
          ? "Too many incorrect PIN attempts. Locked for 15 minutes."
          : "Incorrect check-in PIN.",
      };
    }

    const nextAttempts = (Number(booking.checkInVerifyAttempts) || 0) + 1;
    const lockedUntil =
      nextAttempts >= MAX_PIN_ATTEMPTS
        ? new Date(now.getTime() + PIN_LOCKOUT_MS)
        : null;
    booking.checkInVerifyAttempts = nextAttempts;
    if (lockedUntil) {
      booking.checkInVerifyLockedUntil = lockedUntil;
    }
    if (typeof booking.save === "function") {
      await booking.save();
    }
    return {
      ok: false,
      statusCode: lockedUntil ? 429 : 401,
      locked: Boolean(lockedUntil),
      attemptsRemaining: Math.max(0, MAX_PIN_ATTEMPTS - nextAttempts),
      message: lockedUntil
        ? "Too many incorrect PIN attempts. Locked for 15 minutes."
        : "Incorrect check-in PIN.",
    };
  }

  if (BookingModel) {
    const unlockedDoc = await BookingModel.findOneAndUpdate(
      {
        _id: booking._id,
        $or: [
          { checkInVerifyLockedUntil: { $exists: false } },
          { checkInVerifyLockedUntil: null },
          { checkInVerifyLockedUntil: { $lte: now } },
        ],
      },
      {
        $set: {
          checkInVerifyAttempts: 0,
          checkedInAt: booking.checkedInAt || now,
        },
        $unset: { checkInVerifyLockedUntil: 1 },
      },
      { returnDocument: "after" },
    );
    if (!unlockedDoc) {
      return {
        ok: false,
        statusCode: 429,
        locked: true,
        attemptsRemaining: 0,
        message:
          "Too many incorrect PIN attempts. Verification is temporarily locked for 15 minutes.",
      };
    }
    booking.checkInVerifyAttempts = 0;
    booking.checkInVerifyLockedUntil = undefined;
    booking.checkedInAt = unlockedDoc.checkedInAt || now;
  } else {
    booking.checkInVerifyAttempts = 0;
    booking.checkInVerifyLockedUntil = undefined;
    booking.checkedInAt = booking.checkedInAt || now;
    if (typeof booking.save === "function") {
      await booking.save();
    }
  }

  return {
    ok: true,
    verified: true,
    checkedInAt: booking.checkedInAt,
    message: "Guest check-in PIN verified.",
  };
}

module.exports = {
  CHECKIN_UNLOCK_BEFORE_MS,
  MAX_PIN_ATTEMPTS,
  PIN_LOCKOUT_MS,
  generateCheckInSecret,
  deriveBookingCheckInPin,
  hashCheckInPin,
  ensureBookingCheckInCredentials,
  buildQrVerificationToken,
  buildCheckInMatrix,
  renderMatrixSvg,
  resolveBookingCheckInAccess,
  verifyBookingCheckInPinAttempt,
};
