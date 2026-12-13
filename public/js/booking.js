const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_10_DIGIT_REGEX = /^\d{10}$/;
const GUEST_GENDER_OPTIONS = [
  ["male", "Male"],
  ["female", "Female"],
  ["prefer-not-to-say", "Prefer not to say"],
];

const bookingForm = document.querySelector(".booking-form");
const checkInInput = document.getElementById("checkIn");
const checkOutInput = document.getElementById("checkOut");
const guestCountInput = document.getElementById("guests");
const guestDemographicsFields = document.getElementById(
  "guestDemographicsFields",
);
const guestNameValueCache = new Map();
const guestAgeValueCache = new Map();
const guestGenderValueCache = new Map();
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

function getGuestNameInputs() {
  return Array.from(
    guestDemographicsFields?.querySelectorAll(
      'input[name="booking[guestNames][]"]',
    ) || [],
  );
}

function getGuestDemographicInputs(name) {
  return Array.from(
    guestDemographicsFields?.querySelectorAll(`input[name="${name}"]`) || [],
  );
}

function getGuestGenderInputs() {
  return Array.from(
    guestDemographicsFields?.querySelectorAll(
      'select[name="booking[guestGenders][]"]',
    ) || [],
  );
}

function updateGuestCompletionStates() {
  const cards =
    guestDemographicsFields?.querySelectorAll(".show-guest-accordion-card") ||
    [];
  cards.forEach((card) => {
    const nameInput = card.querySelector('input[name="booking[guestNames][]"]');
    const ageInput = card.querySelector('input[name="booking[guestAges][]"]');
    const genderInput = card.querySelector(
      'select[name="booking[guestGenders][]"]',
    );
    const age = Number(ageInput?.value);
    const nameLength = nameInput?.value.trim().length || 0;
    const complete =
      nameLength >= 2 &&
      nameLength <= 80 &&
      Boolean(
        ageInput?.value.trim() !== "" &&
          Number.isInteger(age) &&
          age >= 0 &&
          age <= 120,
      ) &&
      GUEST_GENDER_OPTIONS.some(([value]) => genderInput?.value === value);
    const status = card.querySelector(".show-guest-completion");
    if (status) {
      status.textContent = complete ? "Complete" : "Details needed";
      status.classList.toggle("is-complete", complete);
    }
  });
}

function renderGuestFields() {
  if (!guestDemographicsFields || !guestCountInput) return;
  const guestCount = Number(guestCountInput.value);
  if (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > 50) return;

  const existingCards = Array.from(
    guestDemographicsFields.querySelectorAll(".show-guest-accordion-card"),
  );
  const existingNames = getGuestNameInputs().map((input) => input.value);
  const existingAgeInputs = getGuestDemographicInputs(
    "booking[guestAges][]",
  );
  const existingGenderInputs = getGuestGenderInputs();
  const existingAges = existingAgeInputs.map((input) => input.value);
  const existingGenders = existingGenderInputs.map((input) => input.value);
  existingNames.forEach((name, index) => guestNameValueCache.set(index, name));
  existingAges.forEach((age, index) => guestAgeValueCache.set(index, age));
  existingGenders.forEach((gender, index) =>
    guestGenderValueCache.set(index, gender),
  );

  const cards = [];
  const isSingleGuest = guestCount === 1;
  for (let index = 0; index < guestCount; index += 1) {
    const guestNumber = index + 1;
    const card = document.createElement(isSingleGuest ? "article" : "details");
    card.className = `show-guest-accordion-card${isSingleGuest ? " is-single-guest" : ""}`;
    if (!isSingleGuest) {
      const previousCard = existingCards[index];
      card.open = previousCard
        ? previousCard.tagName !== "DETAILS" || previousCard.open
        : index === 0;
    }

    const headingRow = document.createElement(isSingleGuest ? "div" : "summary");
    headingRow.className = isSingleGuest
      ? "show-guest-single-heading"
      : "show-guest-accordion-summary";
    const heading = document.createElement("span");
    heading.className = "show-guest-accordion-title";
    const headingIcon = document.createElement("i");
    headingIcon.className = "fa-solid fa-user";
    headingIcon.setAttribute("aria-hidden", "true");
    heading.append(headingIcon, document.createTextNode(` Guest ${guestNumber}`));
    const completion = document.createElement("span");
    completion.className = "show-guest-completion";
    completion.textContent = "Details needed";
    headingRow.append(heading, completion);
    if (!isSingleGuest) {
      const chevron = document.createElement("i");
      chevron.className =
        "fa-solid fa-chevron-down show-guest-accordion-chevron";
      chevron.setAttribute("aria-hidden", "true");
      headingRow.append(chevron);
    }

    const content = document.createElement("div");
    content.className = "show-guest-accordion-content";
    const contentInner = document.createElement("div");
    contentInner.className = "show-guest-accordion-content-inner";

    const nameField = document.createElement("div");
    nameField.className = "show-compact-field";
    const nameId = guestNumber === 1 ? "guestName" : `guestName${guestNumber}`;
    const nameLabel = document.createElement("label");
    nameLabel.htmlFor = nameId;
    if (guestNumber === 1) nameLabel.id = "guestNameLabel";
    nameLabel.append(document.createTextNode("Full name "));
    const nameRequiredMark = document.createElement("span");
    nameRequiredMark.className = "required-star";
    nameRequiredMark.setAttribute("aria-hidden", "true");
    nameRequiredMark.textContent = "*";
    nameLabel.append(nameRequiredMark);

    const nameInput = document.createElement("input");
    nameInput.id = nameId;
    nameInput.name = "booking[guestNames][]";
    nameInput.type = "text";
    nameInput.required = true;
    nameInput.minLength = 2;
    nameInput.maxLength = 80;
    nameInput.autocomplete = guestNumber === 1 ? "name" : "off";
    nameInput.placeholder =
      guestNumber === 1 ? "Your full name" : `Guest ${guestNumber} full name`;
    nameInput.value =
      existingNames[index] ?? guestNameValueCache.get(index) ?? "";
    guestNameValueCache.set(index, nameInput.value);
    const nameFeedback = document.createElement("div");
    nameFeedback.className = "invalid-feedback";
    nameFeedback.textContent = "Enter a name between 2 and 80 characters.";
    nameField.append(nameLabel, nameInput, nameFeedback);

    const ageField = document.createElement("div");
    ageField.className = "show-compact-field";
    const ageId = `guestAge${guestNumber}`;
    const ageLabel = document.createElement("label");
    ageLabel.htmlFor = ageId;
    ageLabel.append(document.createTextNode("Age "));
    const ageRequiredMark = document.createElement("span");
    ageRequiredMark.className = "required-star";
    ageRequiredMark.setAttribute("aria-hidden", "true");
    ageRequiredMark.textContent = "*";
    ageLabel.append(ageRequiredMark);

    const ageInput = document.createElement("input");
    ageInput.id = ageId;
    ageInput.name = "booking[guestAges][]";
    ageInput.type = "number";
    ageInput.inputMode = "numeric";
    ageInput.min = "0";
    ageInput.max = "120";
    ageInput.step = "1";
    ageInput.required = true;
    ageInput.placeholder = "Age";
    ageInput.value =
      existingAges[index] ?? guestAgeValueCache.get(index) ?? "";
    guestAgeValueCache.set(index, ageInput.value);

    const ageFeedback = document.createElement("div");
    ageFeedback.className = "invalid-feedback";
    ageFeedback.textContent = "Enter an age from 0 to 120.";
    ageField.append(ageLabel, ageInput, ageFeedback);

    const genderField = document.createElement("div");
    genderField.className = "show-compact-field";
    const genderId = `guestGender${guestNumber}`;
    const genderLabel = document.createElement("label");
    genderLabel.htmlFor = genderId;
    genderLabel.append(document.createTextNode("Gender "));
    const genderRequiredMark = document.createElement("span");
    genderRequiredMark.className = "required-star";
    genderRequiredMark.setAttribute("aria-hidden", "true");
    genderRequiredMark.textContent = "*";
    genderLabel.append(genderRequiredMark);

    const genderSelect = document.createElement("select");
    genderSelect.id = genderId;
    genderSelect.name = "booking[guestGenders][]";
    genderSelect.required = true;
    const placeholderOption = document.createElement("option");
    placeholderOption.value = "";
    placeholderOption.textContent = "Select gender";
    placeholderOption.disabled = true;
    placeholderOption.selected = true;
    genderSelect.append(placeholderOption);
    for (const [value, label] of GUEST_GENDER_OPTIONS) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      genderSelect.append(option);
    }
    genderSelect.value =
      existingGenders[index] ?? guestGenderValueCache.get(index) ?? "";
    guestGenderValueCache.set(index, genderSelect.value);

    const genderFeedback = document.createElement("div");
    genderFeedback.className = "invalid-feedback";
    genderFeedback.textContent = "Select a gender option.";
    genderField.append(genderLabel, genderSelect, genderFeedback);

    const demographicFields = document.createElement("div");
    demographicFields.className = "show-guest-demographic-fields";
    demographicFields.append(ageField, genderField);
    contentInner.append(nameField, demographicFields);
    content.append(contentInner);
    card.append(headingRow, content);

    nameInput.addEventListener("input", () => {
      updateGuestCompletionStates();
      if (bookingForm?.classList.contains("was-validated")) {
        validateGuestNames();
      }
    });
    nameInput.addEventListener("blur", () => {
      nameInput.value = nameInput.value.trim();
      validateGuestNames();
      updateGuestCompletionStates();
    });
    ageInput.addEventListener("input", () => {
      updateGuestCompletionStates();
      if (bookingForm?.classList.contains("was-validated")) {
        validateGuestDemographics();
      }
    });
    genderSelect.addEventListener("change", () => {
      updateGuestCompletionStates();
      if (bookingForm?.classList.contains("was-validated")) {
        validateGuestDemographics();
      }
    });
    cards.push(card);
  }

  guestDemographicsFields.replaceChildren(...cards);
  updateGuestCompletionStates();
}

function validateGuestNames() {
  if (!guestCountInput) return true;
  const guestCount = Number(guestCountInput.value);
  guestCountInput.setCustomValidity("");
  if (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > 50) {
    guestCountInput.setCustomValidity("Select between 1 and 50 guests.");
    return false;
  }

  const inputs = getGuestNameInputs();
  if (inputs.length !== guestCount) return false;

  let valid = true;
  for (const input of inputs) {
    const name = input.value.trim();
    const nameValid = name.length >= 2 && name.length <= 80;
    input.setCustomValidity(
      nameValid ? "" : "Enter a name between 2 and 80 characters.",
    );
    if (!nameValid) valid = false;
  }
  return valid;
}

function validateGuestDemographics() {
  if (!guestCountInput) return true;
  const guestCount = Number(guestCountInput.value);
  if (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > 50) {
    return false;
  }

  const ageInputs = getGuestDemographicInputs("booking[guestAges][]");
  const genderInputs = getGuestGenderInputs();
  if (ageInputs.length !== guestCount || genderInputs.length !== guestCount) {
    return false;
  }

  let valid = true;
  ageInputs.forEach((input) => {
    const age = Number(input.value);
    const ageValid =
      input.value.trim() !== "" &&
      Number.isInteger(age) &&
      age >= 0 &&
      age <= 120;
    input.setCustomValidity(
      ageValid ? "" : "Enter an age from 0 to 120.",
    );
    if (!ageValid) valid = false;
  });
  genderInputs.forEach((input) => {
    const genderValid = GUEST_GENDER_OPTIONS.some(
      ([value]) => input.value === value,
    );
    input.setCustomValidity(
      genderValid ? "" : "Select a gender option.",
    );
    if (!genderValid) valid = false;
  });
  return valid;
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

function renderBookingReviewGuestDetails(guestCount) {
  const guestList = document.getElementById("reviewGuestDetails");
  if (!guestList) return;

  const guestNames = getGuestNameInputs();
  const guestAges = getGuestDemographicInputs("booking[guestAges][]");
  const guestGenders = getGuestGenderInputs();
  const cards = Array.from({ length: guestCount }, (_, index) => {
    const card = document.createElement("article");
    card.className = "booking-review-guest-card";
    const heading = document.createElement("strong");
    heading.textContent = `Guest ${index + 1}`;
    const details = document.createElement("dl");
    details.className = "booking-review-guest-fields";

    const gender =
      guestGenders[index]?.selectedOptions[0]?.textContent?.trim() || "—";
    const rows = [
      ["Name", guestNames[index]?.value.trim() || "—"],
      ["Age", guestAges[index]?.value || "—"],
      ["Gender", gender],
    ];
    for (const [label, value] of rows) {
      const row = document.createElement("div");
      const term = document.createElement("dt");
      term.textContent = label;
      const description = document.createElement("dd");
      description.textContent = value;
      row.append(term, description);
      details.append(row);
    }

    card.append(heading, details);
    return card;
  });
  guestList.replaceChildren(...cards);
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
  const guestCount = Number(guestCountInput?.value || 1);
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

  renderBookingReviewGuestDetails(guestCount);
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

renderGuestFields();
guestCountInput?.addEventListener("input", renderGuestFields);
guestCountInput?.addEventListener("change", renderGuestFields);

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
      const guestNamesValid = validateGuestNames();
      const guestDemographicsValid = validateGuestDemographics();
      const datesValid = validateBookingDates();
      if (
        !emailValid ||
        !phoneValid ||
        !guestNamesValid ||
        !guestDemographicsValid ||
        !datesValid
      ) {
        event.preventDefault();
        event.stopPropagation();
        bookingForm.classList.add("was-validated");
        const firstInvalidField = bookingForm.querySelector(
          "input:invalid, select:invalid",
        );
        if (firstInvalidField) {
          firstInvalidField.dataset.validationTouched = "true";
          firstInvalidField.focus();
        }
      }
    },
    true,
  );

  bookingForm.addEventListener("focusout", (event) => {
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLSelectElement
    ) {
      event.target.dataset.validationTouched = "true";
    }
  });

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
      guestNames: getGuestNameInputs().map((input) => input.value.trim()),
      guestName: getGuestNameInputs()[0]?.value?.trim() || "",
      guestAges: getGuestDemographicInputs("booking[guestAges][]").map(
        (input) => input.value,
      ),
      guestGenders: getGuestGenderInputs().map((input) => input.value),
      guestEmail: guestEmailInput?.value?.trim() || "",
      guestPhone: guestPhoneInput?.value?.trim() || "",
      checkIn: checkInInput?.value || "",
      checkOut: checkOutInput?.value || "",
      guests: guestCountInput?.value || "1",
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
