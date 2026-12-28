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
const startTimeInput = document.getElementById("startTime");
const endTimeInput = document.getElementById("endTime");
const guestCountInput = document.getElementById("guests");
const adultsInput = document.getElementById("adultsInput");
const childrenInput = document.getElementById("childrenInput");
const infantsInput = document.getElementById("infantsInput");
const adultsCountDisplay = document.getElementById("adultsCountDisplay");
const childrenCountDisplay = document.getElementById("childrenCountDisplay");
const infantsCountDisplay = document.getElementById("infantsCountDisplay");
const guestNameInput = document.getElementById("guestName");
const guestDemographicsFields = document.getElementById(
  "guestDemographicsFields",
);
const guestNameValueCache = new Map();
const guestAgeValueCache = new Map();
const guestGenderValueCache = new Map();
const guestEmailInput = document.getElementById("guestEmail");
const guestPhoneInput = document.getElementById("guestPhone");
const bookingForSomeoneElseCheckbox = document.getElementById("bookingForSomeoneElse");
const guestNameLabel = document.getElementById("guestNameLabel");
const guestPhoneLabel = document.getElementById("guestPhoneLabel");
const guestEmailLabel = document.getElementById("guestEmailLabel");
const guestEmailReqStar = document.getElementById("guestEmailReqStar");
const someoneElseCheckInNote = document.getElementById("someoneElseCheckInNote");
const calendarDisclosure = document.getElementById("calendarDisclosure");
const closeCalendarBtn = document.getElementById("closeCalendarBtn");
const roomsLeftNotice = document.getElementById("roomsLeftNotice");
const cancellationChargesBox = document.getElementById("cancellationChargesBox");
const cancellationSlabsList = document.getElementById("cancellationSlabsList");
const viewFullPolicyBtn = document.getElementById("viewFullPolicyBtn");
const priceBookingInfoAccordion = document.getElementById("priceBookingInfoAccordion");
const fullCancellationPolicyBlock = document.getElementById("fullCancellationPolicyBlock");
const holdNoteLine = document.getElementById("holdNoteLine");
const defaultCheckOutMin = checkOutInput?.min;

function isBookingForSomeoneElse() {
  return Boolean(bookingForSomeoneElseCheckbox?.checked);
}

function normalizePhoneClient(rawValue) {
  let cleaned = String(rawValue || "")
    .trim()
    .replace(/[\s\-().]/g, "");
  if (!cleaned) return "";
  if (cleaned.startsWith("+")) cleaned = cleaned.slice(1);
  if (/^91\d{10}$/.test(cleaned)) cleaned = cleaned.slice(2);
  else if (/^0\d{10}$/.test(cleaned)) cleaned = cleaned.slice(1);
  return cleaned;
}

function openBookingCalendar() {
  if (guestsDropdown) guestsDropdown.open = false;
  if (calendarDisclosure) {
    calendarDisclosure.open = true;
    const targetDay =
      calendarDisclosure.querySelector(".svcal-day:not([disabled])") ||
      closeCalendarBtn;
    targetDay?.focus();
    return true;
  }
  return false;
}

const estimateBox = document.getElementById("bookingEstimate");
const estimateNights = document.getElementById("bookingEstimateNights");
const estimateGuestFeeRow = document.getElementById("bookingEstimateGuestFeeRow");
const estimateGuestFee = document.getElementById("bookingEstimateGuestFee");
const estimateDiscountRow = document.getElementById("bookingEstimateDiscountRow");
const estimateDiscountLabel = document.getElementById("bookingEstimateDiscountLabel");
const estimateDiscount = document.getElementById("bookingEstimateDiscount");
const estimateSubtotal = document.getElementById("bookingEstimateSubtotal");
const estimateGstLabel = document.getElementById("bookingEstimateGstLabel");
const estimateGst = document.getElementById("bookingEstimateGst");
const estimateTotal = document.getElementById("bookingEstimateTotal");
const guestCapacityAlert = document.getElementById("guestCapacityAlert");
const guestCapacityAlertMsg = document.getElementById("guestCapacityAlertMsg");
const addAnotherRoomBtn = document.getElementById("addAnotherRoomBtn");
const guestLimitNote = document.getElementById("guestLimitNote");
const guestsDropdown = document.getElementById("guestsDropdown");
const closeGuestsMenuBtn = document.getElementById("closeGuestsMenuBtn");
const maxGuestsPerRoom = Math.max(
  1,
  Math.min(20, Number(bookingForm?.dataset.maxGuestsPerRoom || 2)),
);
const totalPropertyRooms = Math.max(
  1,
  Number(bookingForm?.dataset.totalRooms || 1),
);
const maxGuestsLimit = totalPropertyRooms * maxGuestsPerRoom;
const conflictAlert = document.getElementById("bookingConflictAlert");
const liveAvailabilityPill = document.getElementById("liveAvailabilityPill");
const stayLengthSelect = document.getElementById("stayLengthSelect");
const stayTimesLine = document.getElementById("stayTimesLine");
const customTimeFields = document.getElementById("customTimeFields");
const startTimeFieldWrap = document.getElementById("startTimeFieldWrap");
const endTimeFieldWrap = document.getElementById("endTimeFieldWrap");
const checkInTimeText = document.getElementById("checkInTimeText");
const checkOutTimeText = document.getElementById("checkOutTimeText");
const visualCalendarContainer = document.getElementById("showVisualCalendar");
const roomsBookedSelect = document.getElementById("roomsBooked");
const arrivalTimeInput = document.getElementById("arrivalTime");
const earlyCheckInCheckbox = document.getElementById("earlyCheckInRequested");
const lateCheckOutCheckbox = document.getElementById("lateCheckOutRequested");
const specialRequestsInput = document.getElementById("specialRequests");
const checkInDisplay = document.getElementById("checkInDisplay");
const checkOutDisplay = document.getElementById("checkOutDisplay");
const guestSummaryText = document.getElementById("guestSummaryText");
const primaryGuestSection = document.getElementById("primaryGuestSection");
const summaryEmptyPrompt = document.getElementById("summaryEmptyPrompt");
const summarySelectionMeta = document.getElementById("summarySelectionMeta");
const mobileBarPrice = document.getElementById("mobileBarPrice");
const mobileBarSub = document.getElementById("mobileBarSub");
const checkInFeedback = document.getElementById("checkInDateFeedback");
const checkOutFeedback = document.getElementById("checkOutDateFeedback");
const submitButton =
  bookingForm?.querySelector('button[type="submit"]') ||
  document.querySelector('button[type="submit"][form="bookingForm"]');

function parseBookedRangesAttr(attrValue) {
  if (!attrValue) return [];
  try {
    const parsed = JSON.parse(attrValue);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const IST_OFFSET_MS = 330 * 60 * 1000;
const IST_TIMEZONE = "Asia/Kolkata";

function parseIsoIstMs(value) {
  if (typeof value !== "string") return NaN;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return NaN;
  }
  return probe.getTime() - IST_OFFSET_MS;
}

function parseTimeClock(value, fallbackHour, fallbackMinute = 0) {
  if (typeof value === "string") {
    const match = /^(\d{2}):(\d{2})$/.exec(value.trim());
    if (match) {
      const hour = Number(match[1]);
      const minute = Number(match[2]);
      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        return { hour, minute };
      }
    }
  }
  return { hour: fallbackHour, minute: fallbackMinute };
}

function buildIstTimestampMs(dateStr, timeStr, fallbackHour) {
  const dayMs = parseIsoIstMs(dateStr);
  if (Number.isNaN(dayMs)) return NaN;
  const ist = new Date(dayMs + IST_OFFSET_MS);
  const { hour, minute } = parseTimeClock(timeStr, fallbackHour, 0);
  return (
    Date.UTC(
      ist.getUTCFullYear(),
      ist.getUTCMonth(),
      ist.getUTCDate(),
      hour,
      minute,
      0,
      0,
    ) - IST_OFFSET_MS
  );
}

function parseRangeBoundaryMs(range, isEnd) {
  const isoStr = isEnd ? range?.endAt : range?.startAt;
  if (isoStr) {
    const parsed = Date.parse(isoStr);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return parseIsoIstMs(isEnd ? range?.end : range?.start);
}

function getTodayIstMs() {
  const istNow = new Date(Date.now() + IST_OFFSET_MS);
  return (
    Date.UTC(
      istNow.getUTCFullYear(),
      istNow.getUTCMonth(),
      istNow.getUTCDate(),
    ) - IST_OFFSET_MS
  );
}

const listingBookedRanges = parseBookedRangesAttr(
  bookingForm?.dataset.bookedRanges,
);
const userBookedRanges = parseBookedRangesAttr(
  bookingForm?.dataset.userBookedRanges,
);

function findOverlappingRange(ranges, startMs, endMs) {
  return ranges.find((range) => {
    const rangeStart = parseRangeBoundaryMs(range, false);
    const rangeEnd = parseRangeBoundaryMs(range, true);
    if (Number.isNaN(rangeStart) || Number.isNaN(rangeEnd)) return false;
    return rangeStart < endMs && rangeEnd > startMs;
  });
}

function findRangeContainingDate(ranges, startAtMs) {
  return ranges.find((range) => {
    const rangeStart = parseRangeBoundaryMs(range, false);
    const rangeEnd = parseRangeBoundaryMs(range, true);
    if (Number.isNaN(rangeStart) || Number.isNaN(rangeEnd)) return false;
    return startAtMs >= rangeStart && startAtMs < rangeEnd;
  });
}

function setLiveAvailabilityStatus(state, text) {
  if (!liveAvailabilityPill) return;
  liveAvailabilityPill.className = `live-availability-pill is-${state}`;
  liveAvailabilityPill.textContent = text;
}

function setConflictState(message, { showSomeoneElseAction = false } = {}) {
  if (conflictAlert) {
    conflictAlert.textContent = "";
    if (message) {
      const icon = document.createElement("i");
      icon.className = "fa-solid fa-triangle-exclamation";
      icon.setAttribute("aria-hidden", "true");
      const cleanMsg = showSomeoneElseAction
        ? String(message).replace(/\s*Book for someone else\s*→\s*$/i, "").trim()
        : message;
      const text = document.createElement("span");
      text.textContent = cleanMsg;
      conflictAlert.append(icon, text);
      if (showSomeoneElseAction && bookingForSomeoneElseCheckbox && !isBookingForSomeoneElse()) {
        const actionBtn = document.createElement("button");
        actionBtn.type = "button";
        actionBtn.className = "sp-conflict-someone-else-btn";
        actionBtn.textContent = "Book for someone else →";
        actionBtn.addEventListener("click", () => {
          bookingForSomeoneElseCheckbox.checked = true;
          syncBookingForSomeoneElseUi();
          updateBookingEstimate();
          setTimeout(() => guestNameInput?.focus(), 0);
        });
        conflictAlert.append(actionBtn);
      }
      conflictAlert.hidden = false;
      setLiveAvailabilityStatus("unavailable", "Unavailable");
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
    return "You already have a booking on these dates.";
  }
  if (Number(range.totalRooms || 1) > 1) {
    return `Sold out: all ${range.totalRooms} rooms for this stay are unavailable from ${rangeText}. Please select different dates.`;
  }
  const statusText =
    range.status === "blocked"
      ? "host block"
      : range.status === "held"
        ? "active payment hold"
        : range.status === "confirmed"
          ? "confirmed booking"
          : "pending request";
  return `Unavailable dates: this stay already has a ${statusText} from ${rangeText}. Please select different dates.`;
}

function validateEmailField() {
  if (!guestEmailInput) return true;
  const emailValue = guestEmailInput.value.trim();
  if (!emailValue) {
    if (isBookingForSomeoneElse()) {
      guestEmailInput.setCustomValidity("");
      return true;
    }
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

function sanitizeAndValidatePhone({ normalizeValue = false } = {}) {
  if (!guestPhoneInput) return true;
  const normalized = normalizePhoneClient(guestPhoneInput.value);
  if (normalizeValue && normalized && PHONE_10_DIGIT_REGEX.test(normalized)) {
    guestPhoneInput.value = normalized;
  }
  if (!normalized) {
    guestPhoneInput.setCustomValidity("Enter phone number");
    return false;
  }
  if (!PHONE_10_DIGIT_REGEX.test(normalized)) {
    guestPhoneInput.setCustomValidity("Enter 10-digit mobile number");
    return false;
  }
  guestPhoneInput.setCustomValidity("");
  return true;
}

function syncBookingForSomeoneElseUi({ preserveValues = false } = {}) {
  const active = isBookingForSomeoneElse();
  if (guestNameLabel) {
    guestNameLabel.innerHTML = active
      ? 'Staying guest full name <span class="required-star" aria-hidden="true">*</span>'
      : 'Full Name <span class="required-star" aria-hidden="true">*</span>';
  }
  if (guestPhoneLabel) {
    guestPhoneLabel.innerHTML = active
      ? 'Staying guest mobile <span class="required-star" aria-hidden="true">*</span>'
      : 'Mobile <span class="required-star" aria-hidden="true">*</span>';
  }
  if (guestEmailLabel) {
    const emailLabelPrefix = active ? "Guest email (optional) " : "Email ";
    const textNode = guestEmailLabel.firstChild;
    if (textNode && textNode.nodeType === Node.TEXT_NODE) {
      textNode.textContent = emailLabelPrefix;
    }
  }
  if (guestEmailReqStar) {
    guestEmailReqStar.hidden = active;
  }
  if (guestEmailInput) {
    guestEmailInput.required = !active;
    guestEmailInput.placeholder = active
      ? "Optional (confirmation copy)"
      : "you@example.com";
  }
  if (guestNameInput) {
    guestNameInput.placeholder = active
      ? "Guest checking in"
      : "Primary guest name";
  }
  if (someoneElseCheckInNote) {
    someoneElseCheckInNote.hidden = !active;
  }
  if (!preserveValues) {
    [guestNameInput, guestPhoneInput, guestEmailInput].forEach((input) => {
      if (!input) return;
      const selfVal = String(input.dataset.selfValue || "").trim();
      const currVal = input.value.trim();
      if (active && selfVal && currVal.toLowerCase() === selfVal.toLowerCase()) {
        input.value = "";
      } else if (!active && !currVal && selfVal) {
        input.value = selfVal;
      }
    });
  }
  validateEmailField();
  sanitizeAndValidatePhone();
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
  if (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > maxGuestsLimit) return;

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
    nameField.append(nameLabel, nameInput);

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

    ageField.append(ageLabel, ageInput);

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

    genderField.append(genderLabel, genderSelect);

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
  const capCheck = evaluateGuestCapacityClient();
  if (guestNameInput && !guestDemographicsFields) {
    const primary = guestNameInput.value.trim();
    const valid = primary.length >= 2 && primary.length <= 80;
    guestNameInput.setCustomValidity(valid ? "" : "Enter full name (2–80 characters)");
    if (guestCountInput) {
      guestCountInput.setCustomValidity(capCheck.ok ? "" : capCheck.message);
    }
    return valid && capCheck.ok;
  }

  if (!guestCountInput) return true;
  const guestCount = Number(guestCountInput.value);
  guestCountInput.setCustomValidity(capCheck.ok ? "" : capCheck.message);
  if (!capCheck.ok) return false;

  const inputs = getGuestNameInputs();
  if (inputs.length !== guestCount) return false;

  let valid = true;
  for (const input of inputs) {
    const name = input.value.trim();
    const nameValid = name.length >= 2 && name.length <= 80;
    input.setCustomValidity(nameValid ? "" : "Enter name");
    if (!nameValid) valid = false;
  }
  return valid;
}

function validateGuestDemographics() {
  if (!guestDemographicsFields) return true;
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
    input.setCustomValidity(ageValid ? "" : "Enter age");
    if (!ageValid) valid = false;
  });
  genderInputs.forEach((input) => {
    const genderValid = GUEST_GENDER_OPTIONS.some(
      ([value]) => input.value === value,
    );
    input.setCustomValidity(genderValid ? "" : "Select gender");
    if (!genderValid) valid = false;
  });
  return valid;
}

const DURATION_PRESET_HOURS = {
  day_use_3: { hours: 3, defaultStart: "11:00" },
  day_use_6: { hours: 6, defaultStart: "11:00" },
  half_day_12: { hours: 12, defaultStart: "09:00" },
};

function getActiveStayMode() {
  return stayLengthSelect?.value || "standard_night";
}

function addIstDaysIso(isoStr, days) {
  const ms = parseIsoIstMs(isoStr);
  if (Number.isNaN(ms)) return "";
  return new Date(ms + days * 24 * 60 * 60 * 1000 + IST_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
}

function computeAutoEndFromDuration(checkInIso, startHhMm, durationHours) {
  const startAtMs = buildIstTimestampMs(checkInIso, startHhMm, 11);
  if (Number.isNaN(startAtMs)) return null;
  const endAtMs = startAtMs + durationHours * 60 * 60 * 1000;
  const shifted = new Date(endAtMs + IST_OFFSET_MS);
  return {
    checkOut: shifted.toISOString().slice(0, 10),
    endTime: shifted.toISOString().slice(11, 16),
    endAtMs,
  };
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

  const stayMode = getActiveStayMode();
  const hasCheckIn = Boolean(checkInInput.value);
  const hasCheckOut = Boolean(checkOutInput.value);
  if (!hasCheckIn && !hasCheckOut) {
    return false;
  }

  const todayMs = getTodayIstMs();
  const nowMs = Date.now();
  const startDayMs = hasCheckIn ? parseIsoIstMs(checkInInput.value) : NaN;
  const endDayMs = hasCheckOut ? parseIsoIstMs(checkOutInput.value) : NaN;
  const startAtMs = hasCheckIn
    ? buildIstTimestampMs(checkInInput.value, startTimeInput?.value, 14)
    : NaN;
  const endAtMs = hasCheckOut
    ? buildIstTimestampMs(checkOutInput.value, endTimeInput?.value, 11)
    : NaN;

  if (hasCheckIn) {
    if (Number.isNaN(startDayMs) || startDayMs < todayMs) {
      const pastMsg = "Choose today or a future check-in date.";
      checkInInput.setCustomValidity(pastMsg);
      checkInInput.classList.add("is-date-conflict");
      if (checkInFeedback) checkInFeedback.textContent = pastMsg;
      setConflictState(pastMsg);
      return false;
    }

    if (Number.isNaN(startAtMs) || startAtMs <= nowMs) {
      const pastTimeMsg = "Choose a future check-in time in IST.";
      checkInInput.setCustomValidity(pastTimeMsg);
      checkInInput.classList.add("is-date-conflict");
      if (checkInFeedback) checkInFeedback.textContent = pastTimeMsg;
      setConflictState(pastTimeMsg);
      return false;
    }

    const startListingConflict = findRangeContainingDate(
      listingBookedRanges,
      startAtMs,
    );
    const startUserConflict =
      !startListingConflict && !isBookingForSomeoneElse()
        ? findRangeContainingDate(userBookedRanges, startAtMs)
        : null;
    if (startListingConflict || startUserConflict) {
      const notice = formatRangeNotice(
        startListingConflict || startUserConflict,
        startListingConflict ? "listing" : "user",
      );
      checkInInput.setCustomValidity(notice);
      checkInInput.classList.add("is-date-conflict");
      if (checkInFeedback) checkInFeedback.textContent = notice;
      setConflictState(notice, {
        showSomeoneElseAction: Boolean(!startListingConflict && startUserConflict),
      });
      return false;
    }
  }

  if (!hasCheckIn || !hasCheckOut) {
    return false;
  }

  if (Number.isNaN(endDayMs) || Number.isNaN(endAtMs)) {
    const invalidMsg = "Please choose valid dates.";
    checkOutInput.setCustomValidity(invalidMsg);
    setConflictState(invalidMsg);
    return false;
  }
  if (stayMode === "standard_night" && endDayMs <= startDayMs) {
    const nextDayMsg = "Check-out must be at least the next day for Standard night.";
    checkOutInput.setCustomValidity(nextDayMsg);
    checkOutInput.classList.add("is-date-conflict");
    setConflictState(nextDayMsg);
    return false;
  }
  if (endAtMs <= startAtMs) {
    const endBeforeMsg = "Check-out time must be after check-in time.";
    checkOutInput.setCustomValidity(endBeforeMsg);
    checkOutInput.classList.add("is-date-conflict");
    if (checkOutFeedback) checkOutFeedback.textContent = endBeforeMsg;
    setConflictState(endBeforeMsg);
    return false;
  }

  const rangeListingConflict = findOverlappingRange(
    listingBookedRanges,
    startAtMs,
    endAtMs,
  );
  const rangeUserConflict =
    !rangeListingConflict && !isBookingForSomeoneElse()
      ? findOverlappingRange(userBookedRanges, startAtMs, endAtMs)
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
    setConflictState(notice, {
      showSomeoneElseAction: Boolean(!rangeListingConflict && rangeUserConflict),
    });
    return false;
  }

  return true;
}

function getSelectedRoomsBooked() {
  const val = Number(roomsBookedSelect?.value || 1);
  return Number.isInteger(val) && val >= 1 ? val : 1;
}

function formatClock12h(hhmm) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!match) return hhmm || "—";
  const h24 = Number(match[1]);
  const mins = Number(match[2]);
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 || 12;
  return mins === 0 ? `${h12} ${period}` : `${h12}:${String(mins).padStart(2, "0")} ${period}`;
}

function syncTimeSummaryText() {
  if (checkInTimeText) {
    checkInTimeText.textContent = formatClock12h(startTimeInput?.value || "14:00");
  }
  if (checkOutTimeText) {
    checkOutTimeText.textContent = formatClock12h(endTimeInput?.value || "11:00");
  }
}

let serverQuoteAbort = null;
let serverQuoteDebounce = null;
let serverQuoteSeq = 0;
let lastServerQuotePayload = null;
let currentMaxAvailableRooms = totalPropertyRooms;

function evaluateGuestCapacityClient() {
  const rooms = getSelectedRoomsBooked();
  const adults = Math.max(1, Number(adultsInput?.value || 1));
  const children = Math.max(0, Number(childrenInput?.value || 0));
  const infants = Math.max(0, Number(infantsInput?.value || 0));
  const countedGuests = adults + children;
  const total = countedGuests + infants;
  const maxForRooms = rooms * maxGuestsPerRoom;
  if (adults < rooms) {
    return {
      ok: false,
      code: "min-adult-per-room",
      canAddRoom: false,
      rooms,
      adults,
      children,
      infants,
      countedGuests,
      total,
      maxForRooms,
      message: `At least 1 adult is required per room (${rooms} ${rooms === 1 ? "adult" : "adults"} needed for ${rooms} ${rooms === 1 ? "room" : "rooms"}).`,
    };
  }
  if (countedGuests > maxForRooms) {
    const canAddRoom = Boolean(roomsBookedSelect) && rooms < currentMaxAvailableRooms;
    return {
      ok: false,
      code: "over-room-limit",
      canAddRoom,
      rooms,
      adults,
      children,
      infants,
      countedGuests,
      total,
      maxForRooms,
      message: canAddRoom
        ? `${countedGuests} guests exceed ${rooms} ${rooms === 1 ? "room" : "rooms"} (max ${maxForRooms}, not including infants). Add another room or reduce guests.`
        : `This place has a maximum of ${maxForRooms} ${maxForRooms === 1 ? "guest" : "guests"} for ${rooms} ${rooms === 1 ? "room" : "rooms"}, not including infants.`,
    };
  }
  return {
    ok: true,
    code: null,
    canAddRoom: false,
    rooms,
    adults,
    children,
    infants,
    countedGuests,
    total,
    maxForRooms,
    message: "",
  };
}

function renderGuestCapacityHelp() {
  const check = evaluateGuestCapacityClient();
  if (guestLimitNote) {
    guestLimitNote.textContent = `This place has a maximum of ${check.maxForRooms} ${check.maxForRooms === 1 ? "guest" : "guests"} for ${check.rooms} ${check.rooms === 1 ? "room" : "rooms"}, not including infants.`;
  }
  if (guestCapacityAlert && guestCapacityAlertMsg) {
    if (!check.ok) {
      guestCapacityAlertMsg.textContent = check.message;
      guestCapacityAlert.hidden = false;
      if (addAnotherRoomBtn) {
        addAnotherRoomBtn.hidden = !check.canAddRoom;
      }
    } else {
      guestCapacityAlert.hidden = true;
      if (addAnotherRoomBtn) addAnotherRoomBtn.hidden = true;
    }
  }
  if (guestCountInput) {
    guestCountInput.max = String(check.maxForRooms + 20);
  }
  return check;
}

function buildCurrentQuoteKey() {
  return [
    checkInInput?.value || "",
    checkOutInput?.value || "",
    startTimeInput?.value || "14:00",
    endTimeInput?.value || "11:00",
    getSelectedRoomsBooked(),
    adultsInput?.value || "1",
    childrenInput?.value || "0",
    infantsInput?.value || "0",
    isBookingForSomeoneElse() ? "1" : "0",
  ].join("|");
}

function syncRoomsSelectorCapacity(maxAvailable, totalRooms, hasDates) {
  const capped = hasDates
    ? Math.max(0, Math.min(totalRooms, Number(maxAvailable) || 0))
    : totalRooms;
  currentMaxAvailableRooms = Math.max(1, capped);
  if (!roomsBookedSelect) return;
  const previous = getSelectedRoomsBooked();

  roomsBookedSelect.innerHTML = "";
  if (capped <= 0) {
    const opt = document.createElement("option");
    opt.value = "0";
    opt.textContent = "0 rooms available";
    roomsBookedSelect.appendChild(opt);
    roomsBookedSelect.disabled = true;
  } else {
    roomsBookedSelect.disabled = false;
    for (let r = 1; r <= capped; r += 1) {
      const opt = document.createElement("option");
      opt.value = String(r);
      opt.textContent = `${r} ${r === 1 ? "room" : "rooms"}`;
      roomsBookedSelect.appendChild(opt);
    }
    const nextVal = Math.min(previous, capped);
    roomsBookedSelect.value = String(Math.max(1, nextVal));
  }
}

function computeCheckoutQuote() {
  if (!checkInInput || !checkOutInput || !estimateBox) return null;
  const nightlyPrice = Number(estimateBox.dataset.nightlyPrice || 0);
  if (!Number.isFinite(nightlyPrice) || nightlyPrice <= 0) return null;

  const currentKey = buildCurrentQuoteKey();
  if (
    lastServerQuotePayload &&
    lastServerQuotePayload.key === currentKey &&
    lastServerQuotePayload.quote
  ) {
    const sq = lastServerQuotePayload.quote;
    return {
      ...sq,
      startAt: sq.startAt ? new Date(sq.startAt) : null,
      endAt: sq.endAt ? new Date(sq.endAt) : null,
    };
  }

  let listingDiscounts = null;
  if (estimateBox.dataset.discounts) {
    try {
      listingDiscounts = JSON.parse(estimateBox.dataset.discounts);
    } catch {
      listingDiscounts = null;
    }
  }
  let listingGuestPricing = null;
  if (estimateBox.dataset.guestPricing) {
    try {
      listingGuestPricing = JSON.parse(estimateBox.dataset.guestPricing);
    } catch {
      listingGuestPricing = null;
    }
  }

  const childrenCount = Math.max(0, Number(childrenInput?.value || 0));
  const infantsCount = Math.max(0, Number(infantsInput?.value || 0));
  const roomsCount = getSelectedRoomsBooked();

  const startAtMs = buildIstTimestampMs(
    checkInInput.value,
    startTimeInput?.value,
    14,
  );
  const endAtMs = buildIstTimestampMs(
    checkOutInput.value,
    endTimeInput?.value,
    11,
  );
  if (Number.isNaN(startAtMs) || Number.isNaN(endAtMs) || endAtMs <= startAtMs) {
    return null;
  }

  if (window.StayPointPricing && typeof window.StayPointPricing.priceQuote === "function") {
    return window.StayPointPricing.priceQuote({
      listing: {
        ...(listingDiscounts ? { discounts: listingDiscounts } : {}),
        ...(listingGuestPricing ? { guestPricing: listingGuestPricing } : {}),
      },
      discounts: listingDiscounts || undefined,
      guestPricing: listingGuestPricing || undefined,
      roomsBooked: roomsCount,
      children: childrenCount,
      infants: infantsCount,
      nightlyRate: nightlyPrice,
      startAt: new Date(startAtMs),
      endAt: new Date(endAtMs),
    });
  }

  const durationMs = endAtMs - startAtMs;
  const nights = Math.max(1, Math.round(durationMs / (1000 * 60 * 60 * 24)));
  const subtotal = Math.round(nights * nightlyPrice * roomsCount);
  const gstRate = nightlyPrice <= 7500 ? 0.05 : 0.18;
  const gstPercent = Number((gstRate * 100).toFixed(2));
  const gstAmount = Math.round(subtotal * gstRate);
  return {
    startAt: new Date(startAtMs),
    endAt: new Date(endAtMs),
    nights,
    roomsBooked: roomsCount,
    isCustomDuration: false,
    durationLabel: `${nights} ${nights === 1 ? "night" : "nights"}`,
    nightlyRate: nightlyPrice,
    gstRate,
    gstPercent,
    gstLabel: `GST (${gstPercent}%)`,
    subtotal,
    gstAmount,
    totalAmount: subtotal + gstAmount,
  };
}

function syncDateHalfDisplay(inputEl, displayEl) {
  if (!inputEl || !displayEl) return;
  const iso = inputEl.value;
  const ms = parseIsoIstMs(iso);
  if (!Number.isNaN(ms)) {
    displayEl.textContent = new Date(ms).toLocaleDateString("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: IST_TIMEZONE,
    });
    displayEl.classList.remove("is-placeholder");
  } else {
    displayEl.textContent = "Add date";
    displayEl.classList.add("is-placeholder");
  }
}

function openDatePickerFor(inputEl) {
  if (!inputEl) return;
  inputEl.focus();
  if (typeof inputEl.showPicker === "function") {
    try {
      inputEl.showPicker();
    } catch {
      // Focus already makes dd/mm/yyyy and calendar icon directly visible
    }
  }
}

function renderCancellationChargesSchedule(quote) {
  if (!cancellationChargesBox || !cancellationSlabsList) return;
  const checkInDayMs = parseIsoIstMs(checkInInput?.value || "");
  const todayDayMs = getTodayIstMs();
  if (!quote || Number.isNaN(checkInDayMs) || checkInDayMs < todayDayMs) {
    cancellationSlabsList.replaceChildren();
    cancellationChargesBox.hidden = true;
    cancellationChargesBox.open = false;
    return;
  }

  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const daysUntilCheckIn = Math.round((checkInDayMs - todayDayMs) / MS_PER_DAY);
  const subtotal = Math.max(0, Math.round(Number(quote.subtotal || 0)));

  // Use the exact same calculation and rounding as server computeGuestCancellationDetails()
  const computeFeeAtDayOffset = (targetDayOffset) => {
    const mockNowMs = checkInDayMs - targetDayOffset * MS_PER_DAY;
    if (window.StayPointPricing?.computeGuestCancellationDetails) {
      return window.StayPointPricing.computeGuestCancellationDetails(
        {
          checkIn: new Date(checkInDayMs),
          checkOut: new Date(checkInDayMs + MS_PER_DAY),
          subtotal: quote.subtotal,
          gstAmount: quote.gstAmount,
          totalAmount: quote.totalAmount,
        },
        new Date(mockNowMs),
      ).cancellationFee;
    }
    if (targetDayOffset >= 7) return 0;
    if (targetDayOffset >= 2) return Math.min(500, Math.round(subtotal * 0.1));
    return Math.round(subtotal * 0.5);
  };

  const formatIstShort = (ms) =>
    new Date(ms).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      timeZone: IST_TIMEZONE,
    });

  const rows = [];

  // Slab 1: 7+ days before check-in (hidden once window ends)
  const freeEndMs = checkInDayMs - 7 * MS_PER_DAY;
  if (todayDayMs <= freeEndMs) {
    rows.push({
      dateLabel: `Until ${formatIstShort(freeEndMs)} (7+ days before)`,
      feeLabel: "Free",
      isFree: true,
    });
  }

  // Slab 2: 2-6 days before check-in (hidden once window ends)
  const modStartMs = checkInDayMs - 6 * MS_PER_DAY;
  const modEndMs = checkInDayMs - 2 * MS_PER_DAY;
  if (todayDayMs <= modEndMs) {
    const visStart = Math.max(todayDayMs, modStartMs);
    const fee10 = computeFeeAtDayOffset(2);
    const startText =
      visStart === todayDayMs ? "Today" : formatIstShort(visStart);
    const rangeText =
      visStart === modEndMs
        ? visStart === todayDayMs
          ? `Today (${formatIstShort(modEndMs)})`
          : formatIstShort(modEndMs)
        : `${startText}–${formatIstShort(modEndMs)}`;
    rows.push({
      dateLabel: `${rangeText} (2–6 days before)`,
      feeLabel: `₹ ${fee10.toLocaleString("en-IN")}`,
      isFree: false,
    });
  }

  // Slab 3: 0-1 days before check-in (visible on check-in day and day before)
  const lateStartMs = checkInDayMs - 1 * MS_PER_DAY;
  const lateEndMs = checkInDayMs;
  if (todayDayMs <= lateEndMs) {
    const visStart = Math.max(todayDayMs, lateStartMs);
    const fee50 = computeFeeAtDayOffset(daysUntilCheckIn === 0 ? 0 : 1);
    const rangeText =
      daysUntilCheckIn === 0
        ? `Today (${formatIstShort(lateEndMs)})`
        : visStart === lateEndMs
          ? formatIstShort(lateEndMs)
          : `${visStart === todayDayMs ? "Today" : formatIstShort(visStart)}–${formatIstShort(lateEndMs)}`;
    rows.push({
      dateLabel: `${rangeText} (0–1 days before)`,
      feeLabel: `₹ ${fee50.toLocaleString("en-IN")}`,
      isFree: false,
    });
  }

  const listItems = rows.map((row) => {
    const li = document.createElement("li");
    li.className = "sp-cancellation-row";
    const span = document.createElement("span");
    span.textContent = row.dateLabel;
    const strong = document.createElement("strong");
    if (row.isFree) strong.className = "is-free";
    strong.textContent = row.feeLabel;
    li.append(span, strong);
    return li;
  });
  cancellationSlabsList.replaceChildren(...listItems);
  cancellationChargesBox.hidden = listItems.length === 0;
}

function applyQuoteUi(quote, areDatesValid, serverResult = null) {
  const hasBothDates = Boolean(checkInInput?.value && checkOutInput?.value);
  const guestCapCheck = renderGuestCapacityHelp();

  if (!hasBothDates) {
    if (primaryGuestSection) primaryGuestSection.hidden = true;
    if (estimateBox) estimateBox.hidden = true;
    if (cancellationChargesBox) {
      cancellationChargesBox.hidden = true;
      cancellationChargesBox.open = false;
    }
    if (holdNoteLine) holdNoteLine.hidden = true;
    if (roomsLeftNotice) roomsLeftNotice.hidden = true;
    if (summaryEmptyPrompt) summaryEmptyPrompt.hidden = false;
    syncRoomsSelectorCapacity(totalPropertyRooms, totalPropertyRooms, false);
    renderGuestCapacityHelp();
    if (submitButton) {
      submitButton.disabled = !guestCapCheck.ok;
      submitButton.textContent = guestCapCheck.ok ? "Select dates" : "Adjust rooms or guests";
    }
    return;
  }

  if (serverResult && serverResult.pending) {
    if (roomsLeftNotice) roomsLeftNotice.hidden = true;
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.textContent = "Checking availability...";
    }
    return;
  }

  const serverUnavailable = Boolean(
    serverResult && serverResult.ok && serverResult.available === false,
  );
  const isGuestRuleServerError =
    serverUnavailable &&
    (serverResult.reason === "over-room-limit" || serverResult.reason === "min-adult-per-room");
  if (serverUnavailable && !isGuestRuleServerError && serverResult.message) {
    setConflictState(serverResult.message, {
      showSomeoneElseAction: serverResult.reason === "guest-overlap",
    });
  } else if (areDatesValid && !serverUnavailable) {
    setConflictState("");
  }

  const canReserve = Boolean(
    areDatesValid && quote && !serverUnavailable && guestCapCheck.ok,
  );
  if (primaryGuestSection) {
    primaryGuestSection.hidden = !canReserve;
  }
  if (holdNoteLine) {
    holdNoteLine.hidden = !canReserve;
  }

  if (roomsLeftNotice) {
    const remaining = Number(serverResult?.remainingRooms);
    if (canReserve && Number.isFinite(remaining) && remaining >= 1 && remaining <= 3) {
      roomsLeftNotice.textContent =
        remaining === 1 ? "Only 1 room left" : `Only ${remaining} rooms left`;
      roomsLeftNotice.hidden = false;
    } else {
      roomsLeftNotice.hidden = true;
    }
  }

  if (canReserve) {
    setLiveAvailabilityStatus("available", "Available");
  } else if (!conflictAlert || conflictAlert.hidden) {
    setLiveAvailabilityStatus("idle", guestCapCheck.ok ? "Unavailable" : "Adjust capacity");
  }

  if (submitButton) {
    submitButton.disabled = !canReserve;
    submitButton.textContent = canReserve
      ? "Reserve"
      : !guestCapCheck.ok
        ? "Adjust rooms or guests"
        : "Unavailable";
  }

  if (!estimateBox) return;
  if (!quote || !canReserve) {
    estimateBox.hidden = true;
    if (cancellationChargesBox) {
      cancellationChargesBox.hidden = true;
      cancellationChargesBox.open = false;
    }
    if (summaryEmptyPrompt) summaryEmptyPrompt.hidden = false;
    return;
  }

  if (summaryEmptyPrompt) summaryEmptyPrompt.hidden = true;
  const roomsUsed = Math.max(1, Number(quote.roomsBooked || getSelectedRoomsBooked()));
  if (summarySelectionMeta) {
    const a = Number(adultsInput?.value || 1);
    const c = Number(childrenInput?.value || 0);
    const i = Number(infantsInput?.value || 0);
    const p = [`${a} adult${a === 1 ? "" : "s"}`];
    if (c > 0) p.push(`${c} child${c === 1 ? "" : "ren"}`);
    if (i > 0) p.push(`${i} infant${i === 1 ? "" : "s"}`);
    summarySelectionMeta.textContent = `${roomsUsed} ${roomsUsed === 1 ? "room" : "rooms"} · ${quote.durationLabel} · ${p.join(", ")}`;
  }

  if (mobileBarPrice) {
    mobileBarPrice.textContent = `₹ ${quote.totalAmount.toLocaleString("en-IN")}`;
  }
  if (mobileBarSub) {
    mobileBarSub.textContent = `${roomsUsed} ${roomsUsed === 1 ? "room" : "rooms"} · ${quote.durationLabel} · incl. ${quote.gstLabel || "GST"}`;
  }

  const baseRoomSubtotal = Number(
    quote.baseSubtotal !== undefined && quote.baseSubtotal !== null
      ? quote.baseSubtotal
      : Number(quote.subtotal || 0) + Number(quote.discountAmount || 0),
  );
  if (estimateNights) {
    const rateFormatted = `₹${quote.nightlyRate.toLocaleString("en-IN")}`;
    const roomSuffix = roomsUsed > 1 ? ` × ${roomsUsed} rooms` : "";
    if (quote.isCustomDuration) {
      const units = Number(quote.billableUnits || 0);
      if (units > 0 && units < 1) {
        const pct = Math.round(units * 100);
        estimateNights.textContent = `${quote.durationLabel}${roomSuffix} (${pct}% of ${rateFormatted}/night)`;
      } else if (units === 1) {
        estimateNights.textContent = `${quote.durationLabel}${roomSuffix} (1 day × ${rateFormatted}/night)`;
      } else if (units > 1) {
        estimateNights.textContent = `${quote.durationLabel}${roomSuffix} (${units}× ${rateFormatted}/night)`;
      } else {
        estimateNights.textContent = `${quote.durationLabel}${roomSuffix} · ${rateFormatted}/night`;
      }
    } else {
      estimateNights.textContent = `${rateFormatted} × ${quote.durationLabel}${roomSuffix}`;
    }
  }
  const extraGuestSurcharge =
    Number(quote.childChargeAmount || 0) + Number(quote.infantChargeAmount || 0);
  if (estimateGuestFeeRow) {
    if (extraGuestSurcharge > 0) {
      if (estimateGuestFee) {
        estimateGuestFee.textContent = `₹ ${extraGuestSurcharge.toLocaleString("en-IN")}`;
      }
      estimateGuestFeeRow.hidden = false;
    } else {
      estimateGuestFeeRow.hidden = true;
    }
  }
  if (estimateDiscountRow) {
    if (quote.discountAmount > 0) {
      if (estimateDiscountLabel) {
        estimateDiscountLabel.textContent = quote.discountLabel || `Discount (${quote.discountPercent}%)`;
      }
      if (estimateDiscount) {
        estimateDiscount.textContent = `- ₹ ${quote.discountAmount.toLocaleString("en-IN")}`;
      }
      estimateDiscountRow.hidden = false;
    } else {
      estimateDiscountRow.hidden = true;
    }
  }
  if (estimateSubtotal)
    estimateSubtotal.textContent = `₹ ${baseRoomSubtotal.toLocaleString("en-IN")}`;
  if (estimateGstLabel)
    estimateGstLabel.textContent = quote.gstLabel || "GST";
  if (estimateGst) estimateGst.textContent = `₹ ${quote.gstAmount.toLocaleString("en-IN")}`;
  if (estimateTotal)
    estimateTotal.textContent = `₹ ${quote.totalAmount.toLocaleString("en-IN")}`;
  estimateBox.hidden = false;
  renderCancellationChargesSchedule(quote);
}

function updateBookingEstimate() {
  if (!checkInInput || !checkOutInput) return;
  syncTimeSummaryText();
  syncDateHalfDisplay(checkInInput, checkInDisplay);
  syncDateHalfDisplay(checkOutInput, checkOutDisplay);
  const areDatesValid = validateBookingDates();
  window.StayPointCalendar?.refresh?.();

  clearTimeout(serverQuoteDebounce);
  if (serverQuoteAbort) {
    serverQuoteAbort.abort();
    serverQuoteAbort = null;
  }

  const hasBothDates = Boolean(checkInInput.value && checkOutInput.value);
  if (!hasBothDates) {
    lastServerQuotePayload = null;
    applyQuoteUi(null, false, null);
    return;
  }

  if (!areDatesValid) {
    lastServerQuotePayload = null;
    applyQuoteUi(null, false, null);
    return;
  }

  const listingId = bookingForm?.dataset.listingId;
  if (!listingId) {
    applyQuoteUi(computeCheckoutQuote(), true, null);
    return;
  }

  const seq = ++serverQuoteSeq;
  const reqKey = buildCurrentQuoteKey();
  applyQuoteUi(computeCheckoutQuote(), true, { pending: true });

  serverQuoteDebounce = setTimeout(async () => {
    if (seq !== serverQuoteSeq) return;
    serverQuoteAbort = new AbortController();
    try {
      const params = new URLSearchParams({
        checkIn: checkInInput.value,
        checkOut: checkOutInput.value,
        startTime: startTimeInput?.value || "14:00",
        endTime: endTimeInput?.value || "11:00",
        roomsBooked: String(getSelectedRoomsBooked()),
        adults: String(adultsInput?.value || "1"),
        children: String(childrenInput?.value || "0"),
        infants: String(infantsInput?.value || "0"),
        bookingForSomeoneElse: isBookingForSomeoneElse() ? "1" : "0",
      });
      const res = await fetch(`/listings/${listingId}/booking-quote?${params.toString()}`, {
        headers: { Accept: "application/json" },
        signal: serverQuoteAbort.signal,
      });
      if (seq !== serverQuoteSeq) return;
      if (!res.ok) {
        const errPayload = await res.json().catch(() => ({}));
        applyQuoteUi(null, false, {
          ok: true,
          available: false,
          message: errPayload.message || "Selected dates are unavailable.",
        });
        return;
      }
      const data = await res.json();
      if (seq !== serverQuoteSeq) return;

      syncRoomsSelectorCapacity(data.remainingRooms, data.totalRooms || totalPropertyRooms, true);
      const nextKey = buildCurrentQuoteKey();
      if (nextKey !== reqKey) {
        // Clamping selected rooms changed the key; trigger a clean quote for the clamped room count.
        updateBookingEstimate();
        return;
      }

      lastServerQuotePayload = { key: reqKey, quote: data.quote, available: data.available };
      const parsedQuote = data.quote
        ? {
            ...data.quote,
            startAt: data.quote.startAt ? new Date(data.quote.startAt) : null,
            endAt: data.quote.endAt ? new Date(data.quote.endAt) : null,
          }
        : computeCheckoutQuote();
      applyQuoteUi(parsedQuote, true, data);
    } catch (err) {
      if (err?.name === "AbortError" || seq !== serverQuoteSeq) return;
      applyQuoteUi(computeCheckoutQuote(), true, null);
    }
  }, 140);
}

function formatBookingReviewDate(value) {
  const dateMs = parseIsoIstMs(value);
  if (Number.isNaN(dateMs)) return "—";
  return new Date(dateMs).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: IST_TIMEZONE,
  });
}

function setBookingReviewValue(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

function renderBookingReviewGuestDetails(guestCount) {
  const guestList = document.getElementById("reviewGuestDetails");
  if (!guestList) return;

  if (!guestDemographicsFields && guestNameInput) {
    const item = document.createElement("div");
    item.className = "booking-review-guest-row";
    const left = document.createElement("span");
    left.className = "booking-review-guest-name";
    left.textContent = guestNameInput.value.trim() || "—";
    const adultsCnt = Number(adultsInput?.value || 1);
    const childrenCnt = Number(childrenInput?.value || 0);
    const infantsCnt = Number(infantsInput?.value || 0);
    const right = document.createElement("span");
    right.className = "booking-review-guest-meta";
    const parts = [`${adultsCnt} adult${adultsCnt === 1 ? "" : "s"}`];
    if (childrenCnt > 0) parts.push(`${childrenCnt} child${childrenCnt === 1 ? "" : "ren"}`);
    if (infantsCnt > 0) parts.push(`${infantsCnt} infant${infantsCnt === 1 ? "" : "s"}`);
    right.textContent = `Lead guest · ${parts.join(", ")}`;
    item.append(left, right);
    guestList.replaceChildren(item);
    return;
  }

  const guestNames = getGuestNameInputs();
  const guestAges = getGuestDemographicInputs("booking[guestAges][]");
  const guestGenders = getGuestGenderInputs();
  const rows = Array.from({ length: guestCount }, (_, index) => {
    const item = document.createElement("div");
    item.className = "booking-review-guest-row";

    const name = guestNames[index]?.value.trim() || "—";
    const ageVal = guestAges[index]?.value;
    const gender =
      guestGenders[index]?.selectedOptions[0]?.textContent?.trim() || "—";

    const left = document.createElement("span");
    left.className = "booking-review-guest-name";
    left.textContent = guestCount > 1 ? `${index + 1}. ${name}` : name;

    const right = document.createElement("span");
    right.className = "booking-review-guest-meta";
    right.textContent = `${ageVal !== "" && ageVal !== undefined ? `${ageVal} yrs` : "—"}, ${gender}`;

    item.append(left, right);
    return item;
  });
  guestList.replaceChildren(...rows);
}

function populateBookingReview() {
  const checkInValue = checkInInput?.value || "";
  const checkOutValue = checkOutInput?.value || "";
  const checkInMs = parseIsoIstMs(checkInValue);
  const quote = computeCheckoutQuote();

  if (Number.isNaN(checkInMs) || !quote) {
    return false;
  }

  const { subtotal, gstAmount: gst, gstLabel, totalAmount: total, durationLabel, isCustomDuration, startAt, endAt } = quote;
  const formatInr = (amount) => `₹ ${amount.toLocaleString("en-IN")}`;
  const guestCount = Number(guestCountInput?.value || 1);
  const daysUntilCheckIn = Math.round(
    (checkInMs - getTodayIstMs()) / (24 * 60 * 60 * 1000),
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
  const reviewGuestGroupLabel = document.getElementById("reviewGuestGroupLabel");
  if (reviewGuestGroupLabel) {
    reviewGuestGroupLabel.textContent = isBookingForSomeoneElse()
      ? "Staying guest & contact"
      : "Primary guest & contact";
  }
  const reviewSomeoneElseBadgeRow = document.getElementById("reviewSomeoneElseBadgeRow");
  if (reviewSomeoneElseBadgeRow) {
    reviewSomeoneElseBadgeRow.hidden = !isBookingForSomeoneElse();
  }
  setBookingReviewValue(
    "reviewGuestEmail",
    guestEmailInput?.value.trim() || (isBookingForSomeoneElse() ? "Not provided (optional)" : "—"),
  );
  setBookingReviewValue(
    "reviewGuestPhone",
    normalizePhoneClient(guestPhoneInput?.value) || guestPhoneInput?.value.trim() || "—",
  );
  setBookingReviewValue(
    "reviewRoomsCount",
    `${Math.max(1, Number(quote.roomsBooked || getSelectedRoomsBooked()))} ${Math.max(1, Number(quote.roomsBooked || getSelectedRoomsBooked())) === 1 ? "room" : "rooms"}`,
  );
  setBookingReviewValue(
    "reviewGuestCount",
    `${guestCount} ${guestCount === 1 ? "guest" : "guests"}`,
  );
  const reviewRequestsGroup = document.getElementById("reviewRequestsGroup");
  const reviewArrivalTimeRow = document.getElementById("reviewArrivalTimeRow");
  const reviewTimingReqRow = document.getElementById("reviewTimingReqRow");
  const reviewSpecialReqRow = document.getElementById("reviewSpecialReqRow");
  if (reviewRequestsGroup) {
    const arrVal = arrivalTimeInput?.value?.trim() || "";
    const earlyReq = Boolean(earlyCheckInCheckbox?.checked);
    const lateReq = Boolean(lateCheckOutCheckbox?.checked);
    const specVal = specialRequestsInput?.value?.trim() || "";
    const timingLabels = [
      earlyReq ? "Early check-in" : "",
      lateReq ? "Late check-out" : "",
    ].filter(Boolean);
    if (reviewArrivalTimeRow) {
      reviewArrivalTimeRow.hidden = !arrVal;
      if (arrVal) setBookingReviewValue("reviewArrivalTime", `${formatClock12h(arrVal)} IST`);
    }
    if (reviewTimingReqRow) {
      reviewTimingReqRow.hidden = !timingLabels.length;
      if (timingLabels.length) {
        setBookingReviewValue(
          "reviewTimingRequest",
          `${timingLabels.join(" & ")} (Pending host approval)`,
        );
      }
    }
    if (reviewSpecialReqRow) {
      reviewSpecialReqRow.hidden = !specVal;
      if (specVal) setBookingReviewValue("reviewSpecialRequests", specVal);
    }
    reviewRequestsGroup.hidden = !arrVal && !timingLabels.length && !specVal;
  }
  const checkInLabel =
    isCustomDuration && window.StayPointPricing?.formatIstDisplayDateTime
      ? window.StayPointPricing.formatIstDisplayDateTime(startAt)
      : formatBookingReviewDate(checkInValue);
  const checkOutLabel =
    isCustomDuration && window.StayPointPricing?.formatIstDisplayDateTime
      ? window.StayPointPricing.formatIstDisplayDateTime(endAt)
      : formatBookingReviewDate(checkOutValue);
  setBookingReviewValue("reviewCheckIn", checkInLabel);
  setBookingReviewValue("reviewCheckOut", checkOutLabel);
  setBookingReviewValue("reviewNights", durationLabel);
  const reviewGuestFeeRow = document.getElementById("reviewGuestFeeRow");
  if (reviewGuestFeeRow) {
    const extraGuestFee =
      Number(quote.childChargeAmount || 0) + Number(quote.infantChargeAmount || 0);
    if (extraGuestFee > 0) {
      setBookingReviewValue("reviewGuestFee", formatInr(extraGuestFee));
      reviewGuestFeeRow.hidden = false;
    } else {
      reviewGuestFeeRow.hidden = true;
    }
  }
  const reviewDiscRow = document.getElementById("reviewDiscountRow");
  if (reviewDiscRow) {
    if (quote.discountAmount > 0) {
      setBookingReviewValue("reviewDiscountLabel", quote.discountLabel || `Discount (${quote.discountPercent}%)`);
      setBookingReviewValue("reviewDiscount", `- ${formatInr(quote.discountAmount)}`);
      reviewDiscRow.hidden = false;
    } else {
      reviewDiscRow.hidden = true;
    }
  }
  setBookingReviewValue("reviewSubtotal", formatInr(subtotal));
  setBookingReviewValue("reviewGstLabel", gstLabel || "GST");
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
  guestPhoneInput.addEventListener("input", () => sanitizeAndValidatePhone());
  guestPhoneInput.addEventListener("blur", () => sanitizeAndValidatePhone({ normalizeValue: true }));
  sanitizeAndValidatePhone({ normalizeValue: true });
}

if (bookingForSomeoneElseCheckbox) {
  syncBookingForSomeoneElseUi({ preserveValues: true });
  bookingForSomeoneElseCheckbox.addEventListener("change", () => {
    syncBookingForSomeoneElseUi();
    updateBookingEstimate();
  });
}

renderGuestFields();
guestCountInput?.addEventListener("input", renderGuestFields);
guestCountInput?.addEventListener("change", renderGuestFields);

function syncSmartGuestCounters() {
  if (!adultsInput || !childrenInput || !guestCountInput) return;
  const a = Math.max(1, Number(adultsInput.value || 1));
  const c = Math.max(0, Number(childrenInput.value || 0));
  const i = Math.max(0, Number(infantsInput?.value || 0));
  const total = a + c + i;
  guestCountInput.value = String(total);
  if (adultsCountDisplay) adultsCountDisplay.textContent = String(a);
  if (childrenCountDisplay) childrenCountDisplay.textContent = String(c);
  if (infantsCountDisplay) infantsCountDisplay.textContent = String(i);
  if (guestSummaryText) {
    const parts = [`${a} adult${a === 1 ? "" : "s"}`];
    if (c > 0) parts.push(`${c} child${c === 1 ? "" : "ren"}`);
    if (i > 0) parts.push(`${i} infant${i === 1 ? "" : "s"}`);
    guestSummaryText.textContent = parts.join(", ");
  }

  const capCheck = renderGuestCapacityHelp();
  const maxForCurrentRooms = capCheck.maxForRooms;
  const counted = a + c;
  const overLimit = counted > maxForCurrentRooms;

  document.querySelectorAll("[data-guest-step]").forEach((btn) => {
    const role = btn.dataset.guestStep;
    const delta = Number(btn.dataset.delta || 0);
    if (delta > 0) {
      if (role === "infants") {
        btn.disabled = i >= 10;
      } else {
        // Allow stepping 1 past the room limit so the user gets "Add another room" help without silently altering rooms or price.
        btn.disabled = overLimit;
      }
    } else if (role === "adults") {
      btn.disabled = a <= 1;
    } else if (role === "children") {
      btn.disabled = c <= 0;
    } else if (role === "infants") {
      btn.disabled = i <= 0;
    }
  });
  updateBookingEstimate();
}

document.querySelectorAll("[data-guest-step]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (!adultsInput || !childrenInput) return;
    const role = btn.dataset.guestStep;
    const delta = Number(btn.dataset.delta || 0);
    let a = Math.max(1, Number(adultsInput.value || 1));
    let c = Math.max(0, Number(childrenInput.value || 0));
    let i = Math.max(0, Number(infantsInput?.value || 0));
    const maxForRooms = getSelectedRoomsBooked() * maxGuestsPerRoom;
    if (delta > 0 && role !== "infants" && a + c > maxForRooms) return;
    if (delta > 0 && role === "infants" && i >= 10) return;
    if (role === "adults") a = Math.max(1, a + delta);
    if (role === "children") c = Math.max(0, c + delta);
    if (role === "infants") i = Math.max(0, Math.min(10, i + delta));
    adultsInput.value = String(a);
    childrenInput.value = String(c);
    if (infantsInput) infantsInput.value = String(i);
    syncSmartGuestCounters();
  });
});

closeGuestsMenuBtn?.addEventListener("click", () => {
  if (guestsDropdown) guestsDropdown.open = false;
});

closeCalendarBtn?.addEventListener("click", () => {
  if (visualCalendarContainer) delete visualCalendarContainer.dataset.selectingEnd;
  if (calendarDisclosure) calendarDisclosure.open = false;
});

viewFullPolicyBtn?.addEventListener("click", () => {
  if (priceBookingInfoAccordion) {
    priceBookingInfoAccordion.open = true;
    const target = fullCancellationPolicyBlock || priceBookingInfoAccordion;
    target.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (visualCalendarContainer) delete visualCalendarContainer.dataset.selectingEnd;
  if (calendarDisclosure?.open) calendarDisclosure.open = false;
  if (guestsDropdown?.open) guestsDropdown.open = false;
});

addAnotherRoomBtn?.addEventListener("click", () => {
  if (!roomsBookedSelect) return;
  const current = getSelectedRoomsBooked();
  const next = current + 1;
  const hasOption = Array.from(roomsBookedSelect.options).some(
    (opt) => Number(opt.value) === next,
  );
  if (!hasOption) return;
  roomsBookedSelect.value = String(next);
  syncSmartGuestCounters();
});

roomsBookedSelect?.addEventListener("change", () => {
  syncSmartGuestCounters();
});

syncSmartGuestCounters();

if (checkInInput && checkOutInput) {
  const syncCheckOutMinForMode = (stayMode) => {
    if (stayMode === "standard_night") {
      checkOutInput.min =
        addIstDaysIso(checkInInput.value, 1) || defaultCheckOutMin;
    } else {
      checkOutInput.min = checkInInput.value || defaultCheckOutMin;
    }
  };

  const applyDurationToInputs = (stayMode) => {
    const durCfg = DURATION_PRESET_HOURS[stayMode];
    if (!durCfg || !checkInInput.value) return;
    const computed = computeAutoEndFromDuration(
      checkInInput.value,
      startTimeInput?.value || durCfg.defaultStart,
      durCfg.hours,
    );
    if (computed) {
      checkOutInput.min = checkInInput.value || defaultCheckOutMin;
      checkOutInput.value = computed.checkOut;
      if (endTimeInput) endTimeInput.value = computed.endTime;
    }
  };

  const handleCheckInUpdate = () => {
    const stayMode = getActiveStayMode();
    syncCheckOutMinForMode(stayMode);
    if (DURATION_PRESET_HOURS[stayMode]) {
      if (checkInInput.value) {
        applyDurationToInputs(stayMode);
      } else {
        checkOutInput.value = "";
      }
    } else if (stayMode === "custom") {
      if (checkInInput.value && (!checkOutInput.value || checkOutInput.value < checkInInput.value)) {
        checkOutInput.value = checkInInput.value;
      }
    } else if (
      checkOutInput.value &&
      checkInInput.value &&
      checkOutInput.value <= checkInInput.value
    ) {
      checkOutInput.value = "";
    }
    updateBookingEstimate();
  };

  const handleStartTimeChange = () => {
    const stayMode = getActiveStayMode();
    if (DURATION_PRESET_HOURS[stayMode] && checkInInput.value) {
      applyDurationToInputs(stayMode);
    }
    updateBookingEstimate();
  };

  checkInInput.addEventListener("change", handleCheckInUpdate);
  checkInInput.addEventListener("input", handleCheckInUpdate);
  checkOutInput.addEventListener("change", updateBookingEstimate);
  checkOutInput.addEventListener("input", updateBookingEstimate);
  startTimeInput?.addEventListener("change", handleStartTimeChange);
  startTimeInput?.addEventListener("input", handleStartTimeChange);
  endTimeInput?.addEventListener("change", updateBookingEstimate);
  endTimeInput?.addEventListener("input", updateBookingEstimate);

  document.querySelectorAll("[data-date-trigger]").forEach((half) => {
    half.addEventListener("click", (event) => {
      if (calendarDisclosure) {
        event.preventDefault();
        openBookingCalendar();
        return;
      }
      const targetId = half.dataset.dateTrigger;
      const inputEl = targetId ? document.getElementById(targetId) : null;
      if (!inputEl) return;
      const wasFocused = document.activeElement === inputEl;
      if (event.target !== inputEl) {
        openDatePickerFor(inputEl);
      } else if (!wasFocused && typeof inputEl.showPicker === "function") {
        try {
          inputEl.showPicker();
        } catch {}
      }
    });
  });

  document.getElementById("showVisualCalendar")?.addEventListener("click", (event) => {
    const clickedDay = event.target?.closest?.(".svcal-day:not([disabled])");
    if (!clickedDay) return;
    setTimeout(() => {
      const stayMode = getActiveStayMode();
      const stillSelectingEnd =
        stayMode === "custom" && visualCalendarContainer?.dataset.selectingEnd === "true";
      if (
        calendarDisclosure?.open &&
        !stillSelectingEnd &&
        checkInInput.value &&
        checkOutInput.value &&
        checkOutInput.value >= checkInInput.value
      ) {
        calendarDisclosure.open = false;
      }
    }, 0);
  });

  const presetButtons = document.querySelectorAll("[data-stay-preset]");
  const PRESET_DEFS = {
    day_use_3: { days: 0, startTime: "11:00", endTime: "14:00" },
    day_use_6: { days: 0, startTime: "11:00", endTime: "17:00" },
    half_day_12: { days: 0, startTime: "09:00", endTime: "21:00" },
    standard_night: { days: 1, startTime: "14:00", endTime: "11:00" },
  };
  const syncCustomTimeVisibility = (value) => {
    const isCustom = value === "custom";
    const isDurationPreset = Boolean(DURATION_PRESET_HOURS[value]);
    if (customTimeFields) {
      customTimeFields.hidden = !(isCustom || isDurationPreset);
    }
    if (startTimeFieldWrap) {
      startTimeFieldWrap.hidden = !(isCustom || isDurationPreset);
    }
    if (endTimeFieldWrap) {
      endTimeFieldWrap.hidden = !isCustom;
    }
    if (stayTimesLine) {
      stayTimesLine.hidden = isCustom;
    }
    if (visualCalendarContainer) {
      visualCalendarContainer.dataset.stayMode = value || "standard_night";
      delete visualCalendarContainer.dataset.selectingEnd;
    }
    syncCheckOutMinForMode(value);
    syncTimeSummaryText();
    if (isCustom && startTimeInput && document.activeElement === stayLengthSelect) {
      startTimeInput.focus();
    }
  };
  const applyStayPreset = (presetKey) => {
    syncCustomTimeVisibility(presetKey);
    if (presetKey === "custom") {
      if (stayLengthSelect) stayLengthSelect.value = "custom";
      if (checkInInput.value && (!checkOutInput.value || checkOutInput.value <= checkInInput.value || checkOutInput.value === addIstDaysIso(checkInInput.value, 1))) {
        checkOutInput.value = checkInInput.value;
      }
      updateBookingEstimate();
      return;
    }
    const cfg = PRESET_DEFS[presetKey];
    if (!cfg) return;
    if (startTimeInput) startTimeInput.value = cfg.startTime;
    if (endTimeInput) endTimeInput.value = cfg.endTime;
    if (stayLengthSelect) stayLengthSelect.value = presetKey;
    if (DURATION_PRESET_HOURS[presetKey]) {
      if (checkInInput.value) applyDurationToInputs(presetKey);
    } else if (checkInInput.value) {
      checkOutInput.min = addIstDaysIso(checkInInput.value, 1) || defaultCheckOutMin;
      checkOutInput.value = addIstDaysIso(checkInInput.value, cfg.days);
    }
    presetButtons.forEach((b) => {
      const active = b.dataset.stayPreset === presetKey;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    updateBookingEstimate();
  };

  if (stayLengthSelect) {
    const startVal = startTimeInput?.value || "14:00";
    const endVal = endTimeInput?.value || "11:00";
    if (checkInInput.value && (startVal !== "14:00" || endVal !== "11:00")) {
      const matched = Object.entries(PRESET_DEFS).find(
        ([, cfg]) => cfg.startTime === startVal && cfg.endTime === endVal,
      );
      stayLengthSelect.value = matched ? matched[0] : "custom";
    }
    syncCustomTimeVisibility(stayLengthSelect.value);
    stayLengthSelect.addEventListener("change", () => {
      applyStayPreset(stayLengthSelect.value);
    });
  }

  presetButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      applyStayPreset(btn.dataset.stayPreset);
    });
  });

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
  submitButton.textContent =
    checkInInput?.value && checkOutInput?.value
      ? "Reserve"
      : "Select dates";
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
      if (!checkInInput?.value || !checkOutInput?.value) {
        event.preventDefault();
        event.stopPropagation();
        if (!openBookingCalendar()) {
          openDatePickerFor(!checkInInput?.value ? checkInInput : checkOutInput);
        }
        return;
      }
      const emailValid = validateEmailField();
      const phoneValid = sanitizeAndValidatePhone({ normalizeValue: true });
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
        const invalidFields = bookingForm.querySelectorAll(
          "input:invalid, select:invalid",
        );
        invalidFields.forEach((field) => {
          field.dataset.validationTouched = "true";
        });
        const firstInvalidField = invalidFields[0];
        if (firstInvalidField) {
          firstInvalidField.focus();
        }
        if (!datesValid) {
          showBookingPaymentAlert(
            checkOutInput?.validationMessage ||
              checkInInput?.validationMessage ||
              "Choose valid check-in and check-out dates.",
          );
        } else if (!guestNamesValid) {
          showBookingPaymentAlert(
            guestNameInput?.validationMessage ||
              guestCountInput?.validationMessage ||
              "Enter the primary guest full name (2–80 characters).",
          );
        } else if (!phoneValid) {
          showBookingPaymentAlert("Enter a valid 10-digit mobile number.");
        } else if (!emailValid) {
          showBookingPaymentAlert("Enter a valid email address.");
        } else if (firstInvalidField?.validationMessage) {
          showBookingPaymentAlert(firstInvalidField.validationMessage);
        }
        return;
      }
      if (bookingPaymentAlert) bookingPaymentAlert.hidden = true;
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
    if (!bookingForm.checkValidity()) {
      event.preventDefault();
      const firstInvalid = bookingForm.querySelector("input:invalid, select:invalid");
      if (firstInvalid) {
        firstInvalid.focus();
        showBookingPaymentAlert(
          firstInvalid.validationMessage || "Please check your booking details before continuing.",
        );
      }
      return;
    }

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

    const quote = computeCheckoutQuote();
    const bookingPayload = guestDemographicsFields
      ? {
          guestNames: getGuestNameInputs().map((input) => input.value.trim()),
          guestName: getGuestNameInputs()[0]?.value?.trim() || "",
          guestAges: getGuestDemographicInputs("booking[guestAges][]").map(
            (input) => input.value,
          ),
          guestGenders: getGuestGenderInputs().map((input) => input.value),
          guestEmail: guestEmailInput?.value?.trim().toLowerCase() || "",
          guestPhone: normalizePhoneClient(guestPhoneInput?.value) || "",
          bookingForSomeoneElse: isBookingForSomeoneElse(),
          checkIn: checkInInput?.value || "",
          checkOut: checkOutInput?.value || "",
          startTime: startTimeInput?.value || "14:00",
          endTime: endTimeInput?.value || "11:00",
          startAt: quote?.startAt ? quote.startAt.toISOString() : "",
          endAt: quote?.endAt ? quote.endAt.toISOString() : "",
          roomsBooked: String(getSelectedRoomsBooked()),
          arrivalTime: arrivalTimeInput?.value?.trim() || "",
          earlyCheckInRequested: Boolean(earlyCheckInCheckbox?.checked),
          lateCheckOutRequested: Boolean(lateCheckOutCheckbox?.checked),
          specialRequests: specialRequestsInput?.value?.trim() || "",
          guests: guestCountInput?.value || "1",
        }
      : {
          guestName: guestNameInput?.value?.trim() || "",
          guestEmail: guestEmailInput?.value?.trim().toLowerCase() || "",
          guestPhone: normalizePhoneClient(guestPhoneInput?.value) || "",
          bookingForSomeoneElse: isBookingForSomeoneElse(),
          checkIn: checkInInput?.value || "",
          checkOut: checkOutInput?.value || "",
          startTime: startTimeInput?.value || "14:00",
          endTime: endTimeInput?.value || "11:00",
          startAt: quote?.startAt ? quote.startAt.toISOString() : "",
          endAt: quote?.endAt ? quote.endAt.toISOString() : "",
          roomsBooked: String(getSelectedRoomsBooked()),
          arrivalTime: arrivalTimeInput?.value?.trim() || "",
          earlyCheckInRequested: Boolean(earlyCheckInCheckbox?.checked),
          lateCheckOutRequested: Boolean(lateCheckOutCheckbox?.checked),
          specialRequests: specialRequestsInput?.value?.trim() || "",
          adults: adultsInput?.value || "1",
          children: childrenInput?.value || "0",
          infants: infantsInput?.value || "0",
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
