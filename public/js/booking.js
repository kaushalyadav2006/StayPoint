const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_10_DIGIT_REGEX = /^\d{10}$/;

const bookingForm = document.querySelector(".booking-form");
const checkInInput = document.getElementById("checkIn");
const checkOutInput = document.getElementById("checkOut");
const guestEmailInput = document.getElementById("guestEmail");
const guestPhoneInput = document.getElementById("guestPhone");
const defaultCheckOutMin = checkOutInput?.min;

const estimateBox = document.getElementById("bookingEstimate");
const estimateNights = document.getElementById("bookingEstimateNights");
const estimateSubtotal = document.getElementById("bookingEstimateSubtotal");
const estimateGst = document.getElementById("bookingEstimateGst");
const estimateTotal = document.getElementById("bookingEstimateTotal");
const conflictAlert = document.getElementById("bookingConflictAlert");
const checkInFeedback = document.getElementById("checkInDateFeedback");
const checkOutFeedback = document.getElementById("checkOutDateFeedback");
const submitButton = bookingForm?.querySelector('button[type="submit"]');

function parseBookedRangesAttr(attrValue) {
  if (!attrValue) return [];
  try {
    const parsed = JSON.parse(attrValue);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseIsoUtcMs(value) {
  if (typeof value !== "string") return NaN;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return NaN;
  }
  return date.getTime();
}

function getTodayUtcMs() {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

const listingBookedRanges = parseBookedRangesAttr(
  bookingForm?.dataset.bookedRanges,
);
const userBookedRanges = parseBookedRangesAttr(
  bookingForm?.dataset.userBookedRanges,
);

function findOverlappingRange(ranges, startMs, endMs) {
  return ranges.find((range) => {
    const rangeStart = parseIsoUtcMs(range.start);
    const rangeEnd = parseIsoUtcMs(range.end);
    if (Number.isNaN(rangeStart) || Number.isNaN(rangeEnd)) return false;
    return rangeStart < endMs && rangeEnd > startMs;
  });
}

function findRangeContainingDate(ranges, dateMs) {
  return ranges.find((range) => {
    const rangeStart = parseIsoUtcMs(range.start);
    const rangeEnd = parseIsoUtcMs(range.end);
    if (Number.isNaN(rangeStart) || Number.isNaN(rangeEnd)) return false;
    return dateMs >= rangeStart && dateMs < rangeEnd;
  });
}

function setConflictState(message) {
  if (conflictAlert) {
    conflictAlert.textContent = "";
    if (message) {
      const icon = document.createElement("i");
      icon.className = "fa-solid fa-triangle-exclamation";
      icon.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.textContent = message;
      conflictAlert.append(icon, text);
      conflictAlert.hidden = false;
    } else {
      conflictAlert.hidden = true;
    }
  }
  if (submitButton) {
    submitButton.disabled = Boolean(message);
  }
}

function formatRangeNotice(range, source) {
  const rangeText = `${range.startLabel || range.start} to ${range.endLabel || range.end}`;
  if (source === "user") {
    return `You already have an active booking during ${rangeText}. Please pick non-overlapping dates.`;
  }
  if (Number(range.totalRooms || 1) > 1) {
    return `Sold out: all ${range.totalRooms} rooms for this stay are booked from ${rangeText}. Please select different dates.`;
  }
  const statusText =
    range.status === "confirmed" ? "confirmed booking" : "pending request";
  return `Unavailable dates: this stay already has a ${statusText} from ${rangeText}. Please select different dates.`;
}

function validateEmailField() {
  if (!guestEmailInput) return true;
  const emailValue = guestEmailInput.value.trim();
  if (!emailValue) {
    guestEmailInput.setCustomValidity("Please enter your email address.");
    return false;
  }
  if (!EMAIL_REGEX.test(emailValue)) {
    guestEmailInput.setCustomValidity(
      "Please enter a valid email address (e.g. name@example.com).",
    );
    return false;
  }
  guestEmailInput.setCustomValidity("");
  return true;
}

function sanitizeAndValidatePhone() {
  if (!guestPhoneInput) return true;
  const digitsOnly = guestPhoneInput.value.replace(/\D/g, "").slice(0, 10);
  if (guestPhoneInput.value !== digitsOnly) {
    guestPhoneInput.value = digitsOnly;
  }
  if (!digitsOnly) {
    guestPhoneInput.setCustomValidity("Please enter a 10-digit phone number.");
    return false;
  }
  if (!PHONE_10_DIGIT_REGEX.test(digitsOnly)) {
    guestPhoneInput.setCustomValidity("Phone number must be exactly 10 digits.");
    return false;
  }
  guestPhoneInput.setCustomValidity("");
  return true;
}

function validateBookingDates() {
  if (!checkInInput || !checkOutInput) return true;

  checkInInput.setCustomValidity("");
  checkOutInput.setCustomValidity("");
  checkInInput.classList.remove("is-date-conflict");
  checkOutInput.classList.remove("is-date-conflict");
  if (checkInFeedback) {
    checkInFeedback.textContent = "Choose a valid check-in date.";
  }
  if (checkOutFeedback) {
    checkOutFeedback.textContent = "Check-out must be after check-in.";
  }
  setConflictState("");

  const hasCheckIn = Boolean(checkInInput.value);
  const hasCheckOut = Boolean(checkOutInput.value);
  if (!hasCheckIn && !hasCheckOut) {
    return false;
  }

  const todayMs = getTodayUtcMs();
  const startMs = hasCheckIn ? parseIsoUtcMs(checkInInput.value) : NaN;
  const endMs = hasCheckOut ? parseIsoUtcMs(checkOutInput.value) : NaN;

  if (hasCheckIn) {
    if (Number.isNaN(startMs) || startMs < todayMs) {
      const pastMsg = "Choose today or a future check-in date.";
      checkInInput.setCustomValidity(pastMsg);
      checkInInput.classList.add("is-date-conflict");
      if (checkInFeedback) checkInFeedback.textContent = pastMsg;
      return false;
    }

    const startListingConflict = findRangeContainingDate(
      listingBookedRanges,
      startMs,
    );
    const startUserConflict = !startListingConflict
      ? findRangeContainingDate(userBookedRanges, startMs)
      : null;
    if (startListingConflict || startUserConflict) {
      const notice = formatRangeNotice(
        startListingConflict || startUserConflict,
        startListingConflict ? "listing" : "user",
      );
      checkInInput.setCustomValidity(notice);
      checkInInput.classList.add("is-date-conflict");
      if (checkInFeedback) checkInFeedback.textContent = notice;
      setConflictState(notice);
      return false;
    }
  }

  if (!hasCheckIn || !hasCheckOut) {
    return false;
  }

  if (Number.isNaN(endMs)) {
    checkOutInput.setCustomValidity("Please choose valid dates.");
    return false;
  }
  if (endMs <= startMs) {
    checkOutInput.setCustomValidity("Check-out must be after check-in.");
    checkOutInput.classList.add("is-date-conflict");
    return false;
  }

  const rangeListingConflict = findOverlappingRange(
    listingBookedRanges,
    startMs,
    endMs,
  );
  const rangeUserConflict = !rangeListingConflict
    ? findOverlappingRange(userBookedRanges, startMs, endMs)
    : null;

  if (rangeListingConflict || rangeUserConflict) {
    const notice = formatRangeNotice(
      rangeListingConflict || rangeUserConflict,
      rangeListingConflict ? "listing" : "user",
    );
    checkOutInput.setCustomValidity(notice);
    checkInInput.classList.add("is-date-conflict");
    checkOutInput.classList.add("is-date-conflict");
    if (checkOutFeedback) checkOutFeedback.textContent = notice;
    setConflictState(notice);
    return false;
  }

  return true;
}

function updateBookingEstimate() {
  if (!checkInInput || !checkOutInput) return;
  const areDatesValid = validateBookingDates();
  if (!estimateBox) return;

  const startMs = parseIsoUtcMs(checkInInput.value);
  const endMs = parseIsoUtcMs(checkOutInput.value);
  const nightlyPrice = Number(estimateBox.dataset.nightlyPrice || 0);

  if (
    !areDatesValid ||
    Number.isNaN(startMs) ||
    Number.isNaN(endMs) ||
    !Number.isFinite(nightlyPrice) ||
    nightlyPrice <= 0
  ) {
    estimateBox.hidden = true;
    return;
  }

  const nights = Math.round((endMs - startMs) / (1000 * 60 * 60 * 24));
  const subtotal = Math.round(nights * nightlyPrice);
  const gst = Math.round(subtotal * 0.18);
  const total = subtotal + gst;

  if (estimateNights) {
    estimateNights.textContent = `${nights} ${nights === 1 ? "night" : "nights"} × ₹${nightlyPrice.toLocaleString("en-IN")}`;
  }
  if (estimateSubtotal)
    estimateSubtotal.textContent = `₹ ${subtotal.toLocaleString("en-IN")}`;
  if (estimateGst) estimateGst.textContent = `₹ ${gst.toLocaleString("en-IN")}`;
  if (estimateTotal)
    estimateTotal.textContent = `₹ ${total.toLocaleString("en-IN")}`;
  estimateBox.hidden = false;
}

if (guestEmailInput) {
  guestEmailInput.addEventListener("input", validateEmailField);
  guestEmailInput.addEventListener("blur", () => {
    guestEmailInput.value = guestEmailInput.value.trim();
    validateEmailField();
  });
  validateEmailField();
}

if (guestPhoneInput) {
  guestPhoneInput.addEventListener("input", sanitizeAndValidatePhone);
  guestPhoneInput.addEventListener("blur", sanitizeAndValidatePhone);
  sanitizeAndValidatePhone();
}

if (checkInInput && checkOutInput) {
  const handleCheckInUpdate = () => {
    checkOutInput.min = checkInInput.value || defaultCheckOutMin;
    if (checkOutInput.value && checkOutInput.value <= checkInInput.value) {
      checkOutInput.value = "";
    }
    updateBookingEstimate();
  };

  checkInInput.addEventListener("change", handleCheckInUpdate);
  checkInInput.addEventListener("input", handleCheckInUpdate);
  checkOutInput.addEventListener("change", updateBookingEstimate);
  checkOutInput.addEventListener("input", updateBookingEstimate);
  updateBookingEstimate();
}

if (bookingForm) {
  // Capture phase ensures custom validity runs before script.js checks form.checkValidity().
  bookingForm.addEventListener(
    "submit",
    (event) => {
      const emailValid = validateEmailField();
      const phoneValid = sanitizeAndValidatePhone();
      const datesValid = validateBookingDates();
      if (!emailValid || !phoneValid || !datesValid) {
        event.preventDefault();
        event.stopPropagation();
        bookingForm.classList.add("was-validated");
      }
    },
    true,
  );
}

const shareButton = document.querySelector(".show-share-btn");
if (shareButton) {
  shareButton.addEventListener("click", async () => {
    const shareData = {
      title: shareButton.dataset.title || document.title,
      url: window.location.href,
    };
    try {
      if (navigator.share) {
        await navigator.share(shareData);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(window.location.href);
      }
    } catch {
      // User dismissed share sheet or clipboard permission denied
    }
  });
}
