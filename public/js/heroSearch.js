(() => {
  const heroForm = document.querySelector(".hero-search-bar");
  if (!heroForm) return;

  const STORAGE_KEY = "staypoint-hero-trip";
  const whereInput = document.getElementById("heroWhereInput");
  const whenToggle = document.getElementById("heroWhenTrigger");
  const whenPanel = document.getElementById("heroWhenPanel");
  const whenSummary = document.getElementById("heroWhenSummary");
  const checkInInput = document.getElementById("heroCheckIn");
  const checkOutInput = document.getElementById("heroCheckOut");
  const startTimeInput = document.getElementById("heroStartTime");
  const endTimeInput = document.getElementById("heroEndTime");
  const clearDatesBtn = document.getElementById("heroClearDates");

  const whoToggle = document.getElementById("heroWhoTrigger");
  const whoPanel = document.getElementById("heroWhoPanel");
  const whoSummary = document.getElementById("heroWhoSummary");
  const guestMinusBtn = document.getElementById("heroGuestMinus");
  const guestPlusBtn = document.getElementById("heroGuestPlus");
  const guestCountEl = document.getElementById("heroGuestCount");
  const guestsInput = document.getElementById("heroGuestsInput");
  const clearGuestsBtn = document.getElementById("heroClearGuests");

  const defaultCheckOutMin = checkOutInput?.min || "";
  const initialServerGuests = Number(guestsInput?.dataset.initialGuests || 0);
  let guestCount =
    Number.isInteger(initialServerGuests) && initialServerGuests > 0
      ? Math.min(50, initialServerGuests)
      : 0;

  function saveTripPrefs() {
    try {
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          checkIn: checkInInput?.value || "",
          checkOut: checkOutInput?.value || "",
          startTime: startTimeInput?.value || "14:00",
          endTime: endTimeInput?.value || "11:00",
          guests: guestCount,
        }),
      );
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }

  function restoreTripPrefs() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      const minDate = checkInInput?.min || "";
      const hasServerDates = Boolean(checkInInput?.value || checkOutInput?.value);
      if (!hasServerDates) {
        if (saved.checkIn && (!minDate || saved.checkIn >= minDate) && checkInInput) {
          checkInInput.value = saved.checkIn;
          if (checkOutInput) {
            checkOutInput.min = saved.checkIn;
          }
        }
        if (
          saved.checkOut &&
          checkInInput?.value &&
          saved.checkOut >= checkInInput.value &&
          checkOutInput
        ) {
          checkOutInput.value = saved.checkOut;
        }
        if (saved.startTime && startTimeInput) {
          startTimeInput.value = saved.startTime;
        }
        if (saved.endTime && endTimeInput) {
          endTimeInput.value = saved.endTime;
        }
      }
      if (
        !(Number.isInteger(initialServerGuests) && initialServerGuests > 0) &&
        Number.isInteger(saved.guests) &&
        saved.guests >= 0 &&
        saved.guests <= 50
      ) {
        guestCount = saved.guests;
      }
    } catch {
      // Ignore malformed storage values
    }
  }

  function formatShortDate(value) {
    if (!value) return "";
    const parts = value.split("-").map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return "";
    const dt = new Date(parts[0], parts[1] - 1, parts[2]);
    return dt.toLocaleDateString("en-IN", { month: "short", day: "numeric" });
  }

  function closePanels(except = null) {
    [
      [whenToggle, whenPanel],
      [whoToggle, whoPanel],
    ].forEach(([toggle, panel]) => {
      if (!toggle || !panel || panel === except) return;
      panel.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
    });
  }

  function togglePanel(toggle, panel) {
    if (!toggle || !panel) return;
    const nextOpen = panel.hidden;
    closePanels(nextOpen ? panel : null);
    panel.hidden = !nextOpen;
    toggle.setAttribute("aria-expanded", String(nextOpen));
  }

  function syncDatesSummary() {
    if (!whenSummary || !checkInInput || !checkOutInput) return;
    const start = checkInInput.value;
    const end = checkOutInput.value;
    const st = startTimeInput?.value || "14:00";
    const et = endTimeInput?.value || "11:00";
    const hasCustomClock = st !== "14:00" || et !== "11:00" || (start && start === end);
    if (start && end) {
      whenSummary.textContent = hasCustomClock
        ? `${formatShortDate(start)} ${st} – ${formatShortDate(end)} ${et}`
        : `${formatShortDate(start)} – ${formatShortDate(end)}`;
      whenSummary.classList.add("has-value");
    } else if (start) {
      whenSummary.textContent = `From ${formatShortDate(start)}`;
      whenSummary.classList.add("has-value");
    } else {
      whenSummary.textContent = "Add dates";
      whenSummary.classList.remove("has-value");
    }
    saveTripPrefs();
  }

  function syncGuestsSummary() {
    if (!whoSummary || !guestCountEl || !guestMinusBtn || !guestPlusBtn) return;
    guestCountEl.textContent = String(guestCount);
    guestMinusBtn.disabled = guestCount <= 0;
    guestPlusBtn.disabled = guestCount >= 50;
    if (guestsInput) {
      guestsInput.value = guestCount > 0 ? String(guestCount) : "";
    }
    if (guestCount > 0) {
      whoSummary.textContent = `${guestCount} ${guestCount === 1 ? "guest" : "guests"}`;
      whoSummary.classList.add("has-value");
    } else {
      whoSummary.textContent = "Add guests";
      whoSummary.classList.remove("has-value");
    }
    saveTripPrefs();
  }

  whenToggle?.addEventListener("click", (event) => {
    event.stopPropagation();
    togglePanel(whenToggle, whenPanel);
  });

  whoToggle?.addEventListener("click", (event) => {
    event.stopPropagation();
    togglePanel(whoToggle, whoPanel);
  });

  checkInInput?.addEventListener("change", () => {
    if (!checkOutInput) return;
    checkOutInput.min = checkInInput.value || defaultCheckOutMin;
    if (checkOutInput.value && checkOutInput.value < checkInInput.value) {
      checkOutInput.value = "";
    }
    syncDatesSummary();
  });

  checkOutInput?.addEventListener("change", syncDatesSummary);
  startTimeInput?.addEventListener("change", syncDatesSummary);
  endTimeInput?.addEventListener("change", syncDatesSummary);

  clearDatesBtn?.addEventListener("click", () => {
    if (checkInInput) checkInInput.value = "";
    if (checkOutInput) {
      checkOutInput.value = "";
      checkOutInput.min = defaultCheckOutMin;
    }
    if (startTimeInput) startTimeInput.value = "14:00";
    if (endTimeInput) endTimeInput.value = "11:00";
    syncDatesSummary();
  });

  guestMinusBtn?.addEventListener("click", () => {
    guestCount = Math.max(0, guestCount - 1);
    syncGuestsSummary();
  });

  guestPlusBtn?.addEventListener("click", () => {
    guestCount = Math.min(50, guestCount + 1);
    syncGuestsSummary();
  });

  clearGuestsBtn?.addEventListener("click", () => {
    guestCount = 0;
    syncGuestsSummary();
  });

  heroForm.addEventListener("submit", () => {
    if (whereInput) whereInput.value = whereInput.value.trim();
    const hasDates = Boolean(checkInInput?.value && checkOutInput?.value);
    if (!hasDates) {
      if (checkInInput && !checkInInput.value) checkInInput.disabled = true;
      if (checkOutInput && !checkOutInput.value) checkOutInput.disabled = true;
      if (startTimeInput) startTimeInput.disabled = true;
      if (endTimeInput) endTimeInput.disabled = true;
    }
    if (guestsInput) {
      guestsInput.value = guestCount > 0 ? String(guestCount) : "";
      if (guestCount <= 0) guestsInput.disabled = true;
    }
    closePanels();
    saveTripPrefs();
  });

  window.addEventListener("pageshow", () => {
    [checkInInput, checkOutInput, startTimeInput, endTimeInput, guestsInput].forEach((el) => {
      if (el) el.disabled = false;
    });
  });

  document.addEventListener("click", (event) => {
    if (!heroForm.contains(event.target)) {
      closePanels();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closePanels();
    }
  });

  restoreTripPrefs();
  syncDatesSummary();
  syncGuestsSummary();

  const heroSection = document.querySelector(".listings-hero");
  const siteNavbar = document.querySelector(".site-navbar");
  if (heroSection && siteNavbar && typeof IntersectionObserver === "function") {
    const navObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        siteNavbar.classList.toggle("show-nav-search", !entry.isIntersecting);
      },
      { rootMargin: "-76px 0px 0px 0px", threshold: 0 },
    );
    navObserver.observe(heroSection);
  }
})();
