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
  if (!checkInInput.value || !checkOutInput.value) {
    checkOutInput.setCustomValidity("");
    return Boolean(checkInInput.value && checkOutInput.value);
  }
  const start = new Date(checkInInput.value);
  const end = new Date(checkOutInput.value);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    checkOutInput.setCustomValidity("Please choose valid dates.");
    return false;
  }
  if (end <= start) {
    checkOutInput.setCustomValidity("Check-out must be after check-in.");
    return false;
  }
  checkOutInput.setCustomValidity("");
  return true;
}

function updateBookingEstimate() {
  if (!checkInInput || !checkOutInput) return;
  const areDatesValid = validateBookingDates();
  if (!estimateBox) return;

  const start = new Date(checkInInput.value);
  const end = new Date(checkOutInput.value);
  const nightlyPrice = Number(estimateBox.dataset.nightlyPrice || 0);

  if (!areDatesValid || !Number.isFinite(nightlyPrice) || nightlyPrice <= 0) {
    estimateBox.hidden = true;
    return;
  }

  const nights = Math.round((end - start) / (1000 * 60 * 60 * 24));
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
  checkInInput.addEventListener("change", () => {
    checkOutInput.min = checkInInput.value || defaultCheckOutMin;
    if (checkOutInput.value && checkOutInput.value <= checkInInput.value) {
      checkOutInput.value = "";
    }
    updateBookingEstimate();
  });

  checkOutInput.addEventListener("change", updateBookingEstimate);
  updateBookingEstimate();
}

if (bookingForm) {
  // Capture phase ensures custom validity runs before script.js checks form.checkValidity().
  bookingForm.addEventListener(
    "submit",
    () => {
      validateEmailField();
      sanitizeAndValidatePhone();
      validateBookingDates();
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
