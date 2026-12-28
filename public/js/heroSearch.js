(() => {
  const STORAGE_KEY = "staypoint-hero-trip";
  const forms = Array.from(document.querySelectorAll("[data-trip-search]"));
  if (!forms.length) return;

  const heroSection = document.querySelector(".listings-hero");
  const heroForm = document.querySelector(
    '.hero-search-bar[data-trip-search="hero"]',
  );
  const siteNavbar = document.querySelector(".site-navbar");
  const stickyPill = document.getElementById("stickyNavSearchPill");
  const stickyBackdrop = document.getElementById("stickySearchBackdrop");
  const navPillWhere = document.getElementById("navPillWhere");
  const navPillWhen = document.getElementById("navPillWhen");
  const navPillWho = document.getElementById("navPillWho");

  function formatShortDate(value) {
    if (!value) return "";
    const parts = value.split("-").map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return "";
    const dt = new Date(parts[0], parts[1] - 1, parts[2]);
    return dt.toLocaleDateString("en-IN", { month: "short", day: "numeric" });
  }

  function readTripPrefs() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function saveTripPrefs(state) {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }

  function formatGuestsSummary(state) {
    const counted = (state.adults || 0) + (state.children || 0);
    const infants = state.infants || 0;
    if (counted <= 0 && infants <= 0) return "";
    const guestLabel =
      counted > 0 ? `${counted} ${counted === 1 ? "guest" : "guests"}` : "";
    const infantLabel =
      infants > 0 ? `${infants} ${infants === 1 ? "infant" : "infants"}` : "";
    return [guestLabel, infantLabel].filter(Boolean).join(", ");
  }

  const urlParams = new URLSearchParams(window.location.search);
  const clampCount = (val, max = 50) => {
    const num = Number(val);
    return Number.isInteger(num) && num >= 0 ? Math.min(max, num) : 0;
  };
  const urlState = {
    q: urlParams.get("q") || "",
    checkIn: urlParams.get("checkIn") || "",
    checkOut: urlParams.get("checkOut") || "",
    startTime: urlParams.get("startTime") || "",
    endTime: urlParams.get("endTime") || "",
    guests: clampCount(urlParams.get("guests") || 0),
    adults: clampCount(urlParams.get("adults") || 0),
    children: clampCount(urlParams.get("children") || 0),
    infants: clampCount(urlParams.get("infants") || 0, 10),
  };

  let controllers = [];

  const syncCompactPill = (state) => {
    if (navPillWhere) {
      navPillWhere.textContent = (state.q || "").trim() || "Anywhere";
    }
    if (navPillWhen) {
      if (state.checkIn && state.checkOut) {
        navPillWhen.textContent = `${formatShortDate(state.checkIn)} – ${formatShortDate(state.checkOut)}`;
      } else if (state.checkIn) {
        navPillWhen.textContent = `From ${formatShortDate(state.checkIn)}`;
      } else {
        navPillWhen.textContent = "Any dates";
      }
    }
    if (navPillWho) {
      navPillWho.textContent = formatGuestsSummary(state) || "Add guests";
    }
  };

  function broadcastState(sourceForm, state) {
    saveTripPrefs({
      checkIn: state.checkIn || "",
      checkOut: state.checkOut || "",
      startTime: state.startTime || "14:00",
      endTime: state.endTime || "11:00",
      adults: state.adults || 0,
      children: state.children || 0,
      infants: state.infants || 0,
      guests: (state.adults || 0) + (state.children || 0),
    });
    syncCompactPill(state);
    controllers.forEach((ctrl) => {
      if (ctrl.form !== sourceForm) {
        ctrl.applyState(state);
      }
    });
  }

  let lastInteractionKeyboard = false;
  document.addEventListener("keydown", (event) => {
    if (event.key === "Tab") lastInteractionKeyboard = true;
  });
  document.addEventListener("pointerdown", () => {
    lastInteractionKeyboard = false;
  });

  function initTripSearchForm(form) {
    const whereInput = form.querySelector('[data-role="where"]');
    const whenToggle = form.querySelector('[data-role="when-trigger"]');
    const whenPanel = form.querySelector('[data-role="when-panel"]');
    const whenSummary = form.querySelector('[data-role="when-summary"]');
    const checkInInput = form.querySelector('[data-role="check-in"]');
    const checkOutInput = form.querySelector('[data-role="check-out"]');
    const startTimeInput = form.querySelector('[data-role="start-time"]');
    const endTimeInput = form.querySelector('[data-role="end-time"]');
    const clearDatesBtn = form.querySelector('[data-role="clear-dates"]');

    const whoToggle = form.querySelector('[data-role="who-trigger"]');
    const whoPanel = form.querySelector('[data-role="who-panel"]');
    const whoSummary = form.querySelector('[data-role="who-summary"]');
    const guestsInput = form.querySelector('[data-role="guests-input"]');
    const adultsInput = form.querySelector('[data-role="adults-input"]');
    const childrenInput = form.querySelector('[data-role="children-input"]');
    const infantsInput = form.querySelector('[data-role="infants-input"]');

    const adultsMinusBtn = form.querySelector('[data-role="adults-minus"]');
    const adultsPlusBtn = form.querySelector('[data-role="adults-plus"]');
    const adultsCountEl = form.querySelector('[data-role="adults-count"]');
    const childrenMinusBtn = form.querySelector('[data-role="children-minus"]');
    const childrenPlusBtn = form.querySelector('[data-role="children-plus"]');
    const childrenCountEl = form.querySelector('[data-role="children-count"]');
    const infantsMinusBtn = form.querySelector('[data-role="infants-minus"]');
    const infantsPlusBtn = form.querySelector('[data-role="infants-plus"]');
    const infantsCountEl = form.querySelector('[data-role="infants-count"]');
    const clearGuestsBtn = form.querySelector('[data-role="clear-guests"]');

    const defaultCheckOutMin = checkOutInput?.min || "";
    const initialServerGuests = clampCount(
      guestsInput?.dataset.initialGuests || 0,
    );
    let adults = 0;
    let children = 0;
    let infants = 0;

    const isHeaderTripForm = form.dataset.tripSearch === "header";
    const ANIMATION_MS = 350;
    let headerAnimTimer = null;
    let lastCollapsedWidth = 0;

    const syncHeaderCompactFormat = () => {
      if (!isHeaderTripForm) return;
      const expanded = form.classList.contains("is-expanded");
      if (whereInput) {
        whereInput.placeholder = expanded ? "Search destinations" : "Anywhere";
        if (expanded) {
          whereInput.style.width = "";
        } else {
          const val = whereInput.value.trim();
          whereInput.style.width = val
            ? `${Math.min(130, Math.max(72, val.length * 8 + 10))}px`
            : "72px";
        }
      }
      if (whenSummary && !whenSummary.classList.contains("has-value")) {
        whenSummary.textContent = expanded ? "Add dates" : "Any dates";
      }
    };

    const expandHeaderTripForm = () => {
      if (!isHeaderTripForm) return;
      if (headerAnimTimer) {
        clearTimeout(headerAnimTimer);
        headerAnimTimer = null;
      }
      const alreadyExpanded =
        form.classList.contains("is-expanded") &&
        !form.classList.contains("is-collapsing");
      if (alreadyExpanded) return;

      const currentRectWidth = Math.round(form.getBoundingClientRect().width);
      if (!form.classList.contains("is-expanded") && currentRectWidth > 0) {
        lastCollapsedWidth = currentRectWidth;
      }
      const startWidth =
        currentRectWidth > 0 ? currentRectWidth : lastCollapsedWidth || 340;
      const targetWidth = Math.min(
        850,
        Math.max(320, (window.innerWidth || 1280) - 48),
      );

      form.style.width = `${startWidth}px`;
      void form.offsetWidth;

      form.classList.remove("is-collapsing");
      form.classList.add("is-expanded");
      siteNavbar?.classList.add("is-header-trip-expanded");
      if (stickyBackdrop) {
        stickyBackdrop.classList.remove("is-closing");
        stickyBackdrop.hidden = false;
      }
      syncHeaderCompactFormat();
      form.style.width = `${targetWidth}px`;

      headerAnimTimer = setTimeout(() => {
        headerAnimTimer = null;
        if (
          form.classList.contains("is-expanded") &&
          !form.classList.contains("is-collapsing")
        ) {
          form.style.width = "";
        }
      }, ANIMATION_MS);
    };

    const finishCollapseHeaderTripForm = () => {
      form.classList.remove("is-expanded", "is-collapsing");
      siteNavbar?.classList.remove("is-header-trip-expanded");
      form.style.width = "";
      if (stickyBackdrop && !heroForm?.classList.contains("is-header-open")) {
        stickyBackdrop.classList.remove("is-closing");
        stickyBackdrop.hidden = true;
      }
      syncHeaderCompactFormat();
    };

    const collapseHeaderTripForm = ({ immediate = false } = {}) => {
      if (!isHeaderTripForm) return;
      if (!form.classList.contains("is-expanded")) return;
      if (immediate) {
        if (headerAnimTimer) {
          clearTimeout(headerAnimTimer);
          headerAnimTimer = null;
        }
        finishCollapseHeaderTripForm();
        return;
      }
      if (form.classList.contains("is-collapsing")) return;
      if (headerAnimTimer) {
        clearTimeout(headerAnimTimer);
        headerAnimTimer = null;
      }

      const expandedWidth = Math.round(form.getBoundingClientRect().width);
      const startWidth =
        expandedWidth > 0
          ? expandedWidth
          : Math.min(850, (window.innerWidth || 1280) - 48);
      const targetPillWidth = lastCollapsedWidth > 0 ? lastCollapsedWidth : 340;

      form.style.width = `${startWidth}px`;
      void form.offsetWidth;

      form.classList.add("is-collapsing");
      siteNavbar?.classList.remove("is-header-trip-expanded");
      if (stickyBackdrop && !heroForm?.classList.contains("is-header-open")) {
        stickyBackdrop.classList.add("is-closing");
      }
      form.style.width = `${targetPillWidth}px`;

      headerAnimTimer = setTimeout(() => {
        headerAnimTimer = null;
        finishCollapseHeaderTripForm();
      }, ANIMATION_MS);
    };

    function getState() {
      return {
        q: whereInput?.value || "",
        checkIn: checkInInput?.value || "",
        checkOut: checkOutInput?.value || "",
        startTime: startTimeInput?.value || "14:00",
        endTime: endTimeInput?.value || "11:00",
        adults,
        children,
        infants,
        guests: adults + children,
      };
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
      controllers.forEach((ctrl) => {
        if (ctrl.form !== form) ctrl.closePanels();
      });
      closePanels(nextOpen ? panel : null);
      panel.hidden = !nextOpen;
      toggle.setAttribute("aria-expanded", String(nextOpen));
    }

    function syncDatesSummary(shouldBroadcast = true) {
      if (!whenSummary || !checkInInput || !checkOutInput) return;
      const start = checkInInput.value;
      const end = checkOutInput.value;
      const hasTimeInputs = Boolean(startTimeInput || endTimeInput);
      const st = startTimeInput?.value || "14:00";
      const et = endTimeInput?.value || "11:00";
      const hasCustomClock =
        hasTimeInputs &&
        (st !== "14:00" || et !== "11:00" || (start && start === end));
      if (start && end) {
        whenSummary.textContent = hasCustomClock
          ? `${formatShortDate(start)} ${st} – ${formatShortDate(end)} ${et}`
          : `${formatShortDate(start)} – ${formatShortDate(end)}`;
        whenSummary.classList.add("has-value");
      } else if (start) {
        whenSummary.textContent = `From ${formatShortDate(start)}`;
        whenSummary.classList.add("has-value");
      } else {
        whenSummary.textContent =
          isHeaderTripForm && !form.classList.contains("is-expanded")
            ? "Any dates"
            : "Add dates";
        whenSummary.classList.remove("has-value");
      }
      syncHeaderCompactFormat();
      if (shouldBroadcast) broadcastState(form, getState());
    }

    function syncGuestsSummary(shouldBroadcast = true) {
      const countedGuests = adults + children;
      if (adultsCountEl) adultsCountEl.textContent = String(adults);
      if (childrenCountEl) childrenCountEl.textContent = String(children);
      if (infantsCountEl) infantsCountEl.textContent = String(infants);

      if (adultsMinusBtn) {
        const minAdults = children > 0 || infants > 0 ? 1 : 0;
        adultsMinusBtn.disabled = adults <= minAdults;
      }
      if (adultsPlusBtn) adultsPlusBtn.disabled = countedGuests >= 50;
      if (childrenMinusBtn) childrenMinusBtn.disabled = children <= 0;
      if (childrenPlusBtn) childrenPlusBtn.disabled = countedGuests >= 50;
      if (infantsMinusBtn) infantsMinusBtn.disabled = infants <= 0;
      if (infantsPlusBtn) infantsPlusBtn.disabled = infants >= 10;

      if (guestsInput)
        guestsInput.value = countedGuests > 0 ? String(countedGuests) : "";
      if (adultsInput) adultsInput.value = adults > 0 ? String(adults) : "";
      if (childrenInput)
        childrenInput.value = children > 0 ? String(children) : "";
      if (infantsInput) infantsInput.value = infants > 0 ? String(infants) : "";

      if (whoSummary) {
        const summary = formatGuestsSummary({ adults, children, infants });
        if (summary) {
          whoSummary.textContent = summary;
          whoSummary.classList.add("has-value");
        } else {
          whoSummary.textContent = "Add guests";
          whoSummary.classList.remove("has-value");
        }
      }
      if (shouldBroadcast) broadcastState(form, getState());
    }

    function restoreInitialPrefs() {
      const hasUrlDates = Boolean(urlState.checkIn || urlState.checkOut);
      const hasUrlGuests = Boolean(
        urlState.guests > 0 ||
        urlState.adults > 0 ||
        urlState.children > 0 ||
        urlState.infants > 0 ||
        initialServerGuests > 0,
      );
      if (!hasUrlDates && !hasUrlGuests) {
        try {
          sessionStorage.removeItem(STORAGE_KEY);
        } catch {
          // Ignore storage errors
        }
      }

      const saved = hasUrlGuests ? readTripPrefs() : {};
      if (whereInput && !whereInput.value && urlState.q) {
        whereInput.value = urlState.q;
      }
      if (checkInInput && !checkInInput.value && urlState.checkIn) {
        checkInInput.value = urlState.checkIn;
        if (checkOutInput) checkOutInput.min = urlState.checkIn;
      }
      if (checkOutInput && !checkOutInput.value && urlState.checkOut) {
        checkOutInput.value = urlState.checkOut;
      }
      if (startTimeInput && urlState.startTime)
        startTimeInput.value = urlState.startTime;
      if (endTimeInput && urlState.endTime)
        endTimeInput.value = urlState.endTime;

      if (
        urlState.adults > 0 ||
        urlState.children > 0 ||
        urlState.infants > 0
      ) {
        adults = urlState.adults;
        children = urlState.children;
        infants = urlState.infants;
        if ((children > 0 || infants > 0) && adults < 1) adults = 1;
      } else if (initialServerGuests > 0) {
        const savedAdults = clampCount(saved.adults);
        const savedChildren = clampCount(saved.children);
        const savedInfants = clampCount(saved.infants, 10);
        if (savedAdults + savedChildren === initialServerGuests) {
          adults = savedAdults;
          children = savedChildren;
          infants = savedInfants;
        } else {
          adults = initialServerGuests;
        }
      } else if (urlState.guests > 0) {
        adults = urlState.guests;
      } else {
        adults = 0;
        children = 0;
        infants = 0;
      }
    }

    function applyState(state) {
      if (whereInput && whereInput.value !== (state.q || "")) {
        whereInput.value = state.q || "";
      }
      if (checkInInput && checkInInput.value !== (state.checkIn || "")) {
        checkInInput.value = state.checkIn || "";
        if (checkOutInput) {
          checkOutInput.min = checkInInput.value || defaultCheckOutMin;
        }
      }
      if (checkOutInput && checkOutInput.value !== (state.checkOut || "")) {
        checkOutInput.value = state.checkOut || "";
      }
      if (
        startTimeInput &&
        startTimeInput.value !== (state.startTime || "14:00")
      ) {
        startTimeInput.value = state.startTime || "14:00";
      }
      if (endTimeInput && endTimeInput.value !== (state.endTime || "11:00")) {
        endTimeInput.value = state.endTime || "11:00";
      }
      adults = clampCount(state.adults);
      children = clampCount(state.children);
      infants = clampCount(state.infants, 10);
      syncDatesSummary(false);
      syncGuestsSummary(false);
      syncHeaderCompactFormat();
    }

    const whereSegment = form.querySelector(".hero-search-where");
    whereSegment?.addEventListener("click", (event) => {
      event.stopPropagation();
      expandHeaderTripForm();
      closePanels();
      whereInput?.focus();
    });

    whereInput?.addEventListener("focus", () => {
      if (lastInteractionKeyboard) {
        expandHeaderTripForm();
      }
      closePanels();
    });

    whereInput?.addEventListener("input", () => {
      syncHeaderCompactFormat();
      broadcastState(form, getState());
    });

    whenToggle?.addEventListener("click", (event) => {
      event.stopPropagation();
      expandHeaderTripForm();
      togglePanel(whenToggle, whenPanel);
    });

    whoToggle?.addEventListener("click", (event) => {
      event.stopPropagation();
      expandHeaderTripForm();
      togglePanel(whoToggle, whoPanel);
    });

    checkInInput?.addEventListener("change", () => {
      if (!checkOutInput) return;
      checkOutInput.min = checkInInput.value || defaultCheckOutMin;
      if (checkOutInput.value && checkOutInput.value < checkInInput.value) {
        checkOutInput.value = "";
      }
      syncDatesSummary(true);
    });

    checkOutInput?.addEventListener("change", () => syncDatesSummary(true));
    startTimeInput?.addEventListener("change", () => syncDatesSummary(true));
    endTimeInput?.addEventListener("change", () => syncDatesSummary(true));

    clearDatesBtn?.addEventListener("click", () => {
      if (checkInInput) checkInInput.value = "";
      if (checkOutInput) {
        checkOutInput.value = "";
        checkOutInput.min = defaultCheckOutMin;
      }
      if (startTimeInput) startTimeInput.value = "14:00";
      if (endTimeInput) endTimeInput.value = "11:00";
      syncDatesSummary(true);
    });

    adultsMinusBtn?.addEventListener("click", () => {
      const minAdults = children > 0 || infants > 0 ? 1 : 0;
      adults = Math.max(minAdults, adults - 1);
      syncGuestsSummary(true);
    });

    adultsPlusBtn?.addEventListener("click", () => {
      if (adults + children < 50) adults += 1;
      syncGuestsSummary(true);
    });

    childrenMinusBtn?.addEventListener("click", () => {
      children = Math.max(0, children - 1);
      syncGuestsSummary(true);
    });

    childrenPlusBtn?.addEventListener("click", () => {
      if (adults < 1 && adults + children < 50) adults = 1;
      if (adults + children < 50) children += 1;
      syncGuestsSummary(true);
    });

    infantsMinusBtn?.addEventListener("click", () => {
      infants = Math.max(0, infants - 1);
      syncGuestsSummary(true);
    });

    infantsPlusBtn?.addEventListener("click", () => {
      if (adults < 1) adults = 1;
      if (infants < 10) infants += 1;
      syncGuestsSummary(true);
    });

    clearGuestsBtn?.addEventListener("click", () => {
      adults = 0;
      children = 0;
      infants = 0;
      syncGuestsSummary(true);
    });

    form.addEventListener("submit", () => {
      if (whereInput) whereInput.value = whereInput.value.trim();
      const hasDates = Boolean(checkInInput?.value && checkOutInput?.value);
      if (!hasDates) {
        if (checkInInput && !checkInInput.value) checkInInput.disabled = true;
        if (checkOutInput && !checkOutInput.value)
          checkOutInput.disabled = true;
        if (startTimeInput) startTimeInput.disabled = true;
        if (endTimeInput) endTimeInput.disabled = true;
      }
      const countedGuests = adults + children;
      if (guestsInput) {
        guestsInput.value = countedGuests > 0 ? String(countedGuests) : "";
        if (countedGuests <= 0) guestsInput.disabled = true;
      }
      if (adultsInput) {
        adultsInput.value = adults > 0 ? String(adults) : "";
        if (adults <= 0) adultsInput.disabled = true;
      }
      if (childrenInput) {
        childrenInput.value = children > 0 ? String(children) : "";
        if (children <= 0) childrenInput.disabled = true;
      }
      if (infantsInput) {
        infantsInput.value = infants > 0 ? String(infants) : "";
        if (infants <= 0) infantsInput.disabled = true;
      }
      closePanels();
      collapseHeaderTripForm({ immediate: true });
      broadcastState(form, getState());
    });

    window.addEventListener("pageshow", () => {
      [
        checkInInput,
        checkOutInput,
        startTimeInput,
        endTimeInput,
        guestsInput,
        adultsInput,
        childrenInput,
        infantsInput,
      ].forEach((el) => {
        if (el) el.disabled = false;
      });
    });

    document.addEventListener("click", (event) => {
      if (!form.contains(event.target)) {
        closePanels();
        collapseHeaderTripForm();
      }
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        closePanels();
        collapseHeaderTripForm();
      }
    });

    form.addEventListener("staypoint:clear-all", () => {
      if (whereInput) whereInput.value = "";
      if (checkInInput) checkInInput.value = "";
      if (checkOutInput) {
        checkOutInput.value = "";
        checkOutInput.min = defaultCheckOutMin;
      }
      if (startTimeInput) startTimeInput.value = "14:00";
      if (endTimeInput) endTimeInput.value = "11:00";
      adults = 0;
      children = 0;
      infants = 0;
      syncDatesSummary(false);
      syncGuestsSummary(false);
      syncHeaderCompactFormat();
      broadcastState(form, getState());
    });

    restoreInitialPrefs();
    syncDatesSummary(false);
    syncGuestsSummary(false);
    syncHeaderCompactFormat();

    return { form, closePanels, collapseHeaderTripForm, applyState, getState };
  }

  controllers = forms.map(initTripSearchForm);
  if (controllers[0]) {
    syncCompactPill(controllers[0].getState());
  }

  let heroModalCloseTimer = null;
  const setHeaderSearchOpen = (open, { immediate = false } = {}) => {
    if (!heroForm) return;
    const isOpen = Boolean(open);
    if (heroModalCloseTimer) {
      clearTimeout(heroModalCloseTimer);
      heroModalCloseTimer = null;
    }
    if (isOpen) {
      if (heroSection) {
        heroSection.style.minHeight = `${heroSection.offsetHeight}px`;
      }
      heroForm.classList.remove("is-header-closing");
      siteNavbar?.classList.add("is-search-expanded");
      heroForm.classList.add("is-header-open");
      if (stickyBackdrop) {
        stickyBackdrop.classList.remove("is-closing");
        stickyBackdrop.hidden = false;
      }
      stickyPill?.setAttribute("aria-expanded", "true");
      heroForm.querySelector('[data-role="where"]')?.focus();
      return;
    }

    controllers.forEach((ctrl) => ctrl.closePanels());
    stickyPill?.setAttribute("aria-expanded", "false");
    if (immediate || !heroForm.classList.contains("is-header-open")) {
      if (heroSection) heroSection.style.minHeight = "";
      siteNavbar?.classList.remove("is-search-expanded");
      heroForm.classList.remove("is-header-open", "is-header-closing");
      if (stickyBackdrop) {
        stickyBackdrop.classList.remove("is-closing");
        stickyBackdrop.hidden = true;
      }
      return;
    }
    heroForm.classList.add("is-header-closing");
    if (stickyBackdrop) stickyBackdrop.classList.add("is-closing");
    heroModalCloseTimer = setTimeout(() => {
      heroModalCloseTimer = null;
      if (heroSection) heroSection.style.minHeight = "";
      siteNavbar?.classList.remove("is-search-expanded");
      heroForm.classList.remove("is-header-open", "is-header-closing");
      if (stickyBackdrop) {
        stickyBackdrop.classList.remove("is-closing");
        stickyBackdrop.hidden = true;
      }
    }, 350);
  };

  if (stickyPill) {
    stickyPill.hidden = false;
    stickyPill.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!heroForm) {
        window.location.href = "/listings";
        return;
      }
      setHeaderSearchOpen(!heroForm.classList.contains("is-header-open"));
    });
  }

  stickyBackdrop?.addEventListener("click", () => {
    setHeaderSearchOpen(false);
    controllers.forEach((ctrl) => {
      ctrl.closePanels();
      ctrl.collapseHeaderTripForm?.();
    });
  });

  document.addEventListener("click", (event) => {
    if (
      heroForm?.classList.contains("is-header-open") &&
      !heroForm.contains(event.target) &&
      !stickyPill?.contains(event.target)
    ) {
      setHeaderSearchOpen(false);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      heroForm?.classList.contains("is-header-open")
    ) {
      setHeaderSearchOpen(false);
      stickyPill?.focus();
    }
  });

  heroForm?.addEventListener("submit", () => {
    setHeaderSearchOpen(false, { immediate: true });
  });

  if (heroSection && siteNavbar && typeof IntersectionObserver === "function") {
    const navObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        const scrolledPastHero = !entry.isIntersecting;
        siteNavbar.classList.toggle("show-nav-search", scrolledPastHero);
        if (!scrolledPastHero) {
          controllers.forEach((ctrl) => ctrl.collapseHeaderTripForm?.());
          if (heroForm?.classList.contains("is-header-open")) {
            setHeaderSearchOpen(false);
          }
        }
      },
      { rootMargin: "-72px 0px 0px 0px", threshold: 0 },
    );
    navObserver.observe(heroSection);
  }
})();
