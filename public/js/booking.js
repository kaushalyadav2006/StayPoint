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

function formatBookingReviewDate(value) {
  const dateMs = parseIsoUtcMs(value);
  if (Number.isNaN(dateMs)) return "—";
  return new Date(dateMs).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function setBookingReviewValue(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

function populateBookingReview() {
  const checkInValue = checkInInput?.value || "";
  const checkOutValue = checkOutInput?.value || "";
  const checkInMs = parseIsoUtcMs(checkInValue);
  const checkOutMs = parseIsoUtcMs(checkOutValue);
  const nightlyPrice = Number(estimateBox?.dataset.nightlyPrice || 0);
  const nights = Math.round((checkOutMs - checkInMs) / (1000 * 60 * 60 * 24));

  if (
    Number.isNaN(checkInMs) ||
    Number.isNaN(checkOutMs) ||
    nights < 1 ||
    !Number.isFinite(nightlyPrice) ||
    nightlyPrice <= 0
  ) {
    return false;
  }

  const subtotal = Math.round(nights * nightlyPrice);
  const gst = Math.round(subtotal * 0.18);
  const total = subtotal + gst;
  const formatInr = (amount) => `₹ ${amount.toLocaleString("en-IN")}`;
  const guestCount = Number(document.getElementById("guests")?.value || 1);
  const daysUntilCheckIn = Math.round(
    (checkInMs - getTodayUtcMs()) / (24 * 60 * 60 * 1000),
  );
  const cancellationFee =
    daysUntilCheckIn >= 7
      ? 0
      : daysUntilCheckIn >= 2
        ? Math.min(500, Math.round(subtotal * 0.1))
        : Math.round(subtotal * 0.5);
  const cancellationMessage =
    daysUntilCheckIn >= 7
      ? `If you cancel today, the fee is ₹0 and the estimated refund is ${formatInr(total)}.`
      : `If you cancel today, the estimated cancellation fee is ${formatInr(cancellationFee)} and the estimated refund is ${formatInr(total - cancellationFee)}.`;

  setBookingReviewValue(
    "reviewGuestName",
    document.getElementById("guestName")?.value.trim() || "—",
  );
  setBookingReviewValue(
    "reviewGuestEmail",
    guestEmailInput?.value.trim() || "—",
  );
  setBookingReviewValue(
    "reviewGuestPhone",
    guestPhoneInput?.value.trim() || "—",
  );
  setBookingReviewValue(
    "reviewGuestCount",
    `${guestCount} ${guestCount === 1 ? "guest" : "guests"}`,
  );
  setBookingReviewValue("reviewCheckIn", formatBookingReviewDate(checkInValue));
  setBookingReviewValue("reviewCheckOut", formatBookingReviewDate(checkOutValue));
  setBookingReviewValue(
    "reviewNights",
    `${nights} ${nights === 1 ? "night" : "nights"}`,
  );
  setBookingReviewValue("reviewSubtotal", formatInr(subtotal));
  setBookingReviewValue("reviewGst", formatInr(gst));
  setBookingReviewValue("reviewTotal", formatInr(total));
  setBookingReviewValue("reviewCancellationEstimate", cancellationMessage);
  return true;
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

const bookingPaymentAlert = document.getElementById("bookingPaymentAlert");
const bookingReviewDialog = document.getElementById("bookingReviewDialog");
const editBookingDetailsButton = document.getElementById("editBookingDetails");
const confirmBookingPaymentButton = document.getElementById(
  "confirmBookingPayment",
);
const defaultSubmitBtnHtml = submitButton?.innerHTML || "";
let isCheckoutProcessing = false;
let hasReviewedBooking = false;

function showBookingPaymentAlert(message, type = "error") {
  if (!bookingPaymentAlert) return;
  bookingPaymentAlert.textContent = message;
  bookingPaymentAlert.className = `booking-payment-alert is-${type}`;
  bookingPaymentAlert.hidden = false;
}

function resetBookingSubmitBtn() {
  isCheckoutProcessing = false;
  hasReviewedBooking = false;
  if (!submitButton) return;
  submitButton.disabled = false;
  submitButton.innerHTML = defaultSubmitBtnHtml;
}

editBookingDetailsButton?.addEventListener("click", () => {
  bookingReviewDialog?.close();
});

document.getElementById("closeBookingReview")?.addEventListener("click", () => {
  bookingReviewDialog?.close();
});

confirmBookingPaymentButton?.addEventListener("click", () => {
  if (!bookingForm || !bookingReviewDialog) return;
  hasReviewedBooking = true;
  bookingReviewDialog.close();
  bookingForm.requestSubmit();
});

async function reportPreBookingFailure(listingId, payload) {
  try {
    await fetch(`/listings/${listingId}/bookings/payment/failed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    // Non-blocking telemetry
  }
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

  bookingForm.addEventListener("submit", async (event) => {
    if (!bookingForm.checkValidity()) return;

    const listingId = bookingForm.dataset.listingId;
    if (!listingId) return;

    event.preventDefault();
    if (isCheckoutProcessing) return;
    if (bookingReviewDialog && !hasReviewedBooking) {
      if (!populateBookingReview()) {
        showBookingPaymentAlert(
          "Please check your booking dates and nightly rate before continuing.",
        );
        return;
      }
      if (bookingPaymentAlert) bookingPaymentAlert.hidden = true;
      bookingReviewDialog.showModal();
      return;
    }

    isCheckoutProcessing = true;

    if (bookingPaymentAlert) bookingPaymentAlert.hidden = true;
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.textContent = "Preparing payment...";
    }

    const bookingPayload = {
      guestName: document.getElementById("guestName")?.value?.trim() || "",
      guestEmail: guestEmailInput?.value?.trim() || "",
      guestPhone: guestPhoneInput?.value?.trim() || "",
      checkIn: checkInInput?.value || "",
      checkOut: checkOutInput?.value || "",
      guests: document.getElementById("guests")?.value || "1",
    };

    try {
      const orderRes = await fetch(`/listings/${listingId}/bookings/payment/order`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ booking: bookingPayload }),
      });

      const orderData = await orderRes.json();
      if (orderRes.status === 401) {
        window.location.assign("/login");
        return;
      }
      if (!orderRes.ok || !orderData.ok) {
        showBookingPaymentAlert(
          orderData.message || "Could not start payment checkout.",
        );
        resetBookingSubmitBtn();
        return;
      }

      if (typeof window.Razorpay !== "function") {
        showBookingPaymentAlert(
          "Razorpay Checkout failed to load. Check your network connection and try again.",
        );
        resetBookingSubmitBtn();
        return;
      }

      const rzp = new window.Razorpay({
        key: orderData.keyId,
        amount: orderData.amount,
        currency: orderData.currency || "INR",
        name: "StayPoint",
        description: orderData.listingTitle || "Stay booking payment",
        order_id: orderData.orderId,
        prefill: orderData.prefill || {},
        theme: { color: "#FF385C" },
        modal: {
          ondismiss: async () => {
            await reportPreBookingFailure(listingId, {
              reason: "Payment cancelled before completion.",
              code: "CHECKOUT_DISMISSED",
              orderId: orderData.orderId,
            });
            showBookingPaymentAlert(
              "Payment was cancelled. Your booking was not completed.",
            );
            resetBookingSubmitBtn();
          },
        },
        handler: async (response) => {
          if (submitButton) {
            submitButton.textContent = "Confirming payment & booking...";
          }
          try {
            const verifyRes = await fetch(
              `/listings/${listingId}/bookings/payment/verify`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Accept: "application/json",
                },
                body: JSON.stringify({
                  razorpay_order_id: response.razorpay_order_id,
                  razorpay_payment_id: response.razorpay_payment_id,
                  razorpay_signature: response.razorpay_signature,
                }),
              },
            );
            const verifyData = await verifyRes.json();
            if (!verifyRes.ok || !verifyData.ok) {
              showBookingPaymentAlert(
                verifyData.message ||
                  "Payment verification failed. Your booking was not completed.",
              );
              resetBookingSubmitBtn();
              return;
            }

            window.location.assign(
              verifyData.redirectUrl || `/bookings/${verifyData.bookingId}`,
            );
          } catch {
            showBookingPaymentAlert(
              "Unable to verify payment right now. Check My bookings before retrying.",
            );
            resetBookingSubmitBtn();
          }
        },
      });

      rzp.on("payment.failed", async (failResponse) => {
        const err = failResponse?.error || {};
        await reportPreBookingFailure(listingId, {
          reason: err.description || "Payment failed.",
          code: err.code || "PAYMENT_FAILED",
          orderId: err.metadata?.order_id || orderData.orderId,
          paymentId: err.metadata?.payment_id || "",
        });
        showBookingPaymentAlert(
          `${err.description || "Payment failed."} Your booking was not completed.`,
        );
        resetBookingSubmitBtn();
      });

      rzp.open();
    } catch {
      showBookingPaymentAlert(
        "Unable to reach payment service. Please try again.",
      );
      resetBookingSubmitBtn();
    }
  });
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
