(() => {
  const WISHLIST_STORAGE_KEY = "staypoint-favorites";
  const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  function readWishlistIds() {
    try {
      const raw = window.localStorage?.getItem(WISHLIST_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }

  function writeWishlistIds(ids) {
    try {
      window.localStorage?.setItem(WISHLIST_STORAGE_KEY, JSON.stringify(ids));
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }

  function syncWishlistSection() {
    const savedSet = new Set(readWishlistIds());
    const wishlistRows = document.querySelectorAll("[data-wishlist-listing-id]");
    let visibleCount = 0;

    if (wishlistRows.length > 0) {
      wishlistRows.forEach((row) => {
        const id = row.getAttribute("data-wishlist-listing-id");
        const isSaved = Boolean(id && savedSet.has(id));
        row.hidden = !isSaved;
        if (isSaved) visibleCount += 1;
      });
    } else {
      visibleCount = savedSet.size;
    }

    const statCountEl = document.getElementById("profileStatSavedCount");
    const panelCountEl = document.getElementById("profilePanelWishlistCount");
    const gridEl = document.getElementById("profileWishlistGrid");
    const emptyEl = document.getElementById("profileWishlistEmpty");

    if (statCountEl) statCountEl.textContent = String(visibleCount);
    if (panelCountEl) panelCountEl.textContent = String(visibleCount);
    if (gridEl) gridEl.hidden = visibleCount === 0;
    if (emptyEl) emptyEl.hidden = visibleCount > 0;
  }

  function initWishlistRemoval() {
    const buttons = document.querySelectorAll("[data-wishlist-remove-id]");
    if (!buttons.length) return;

    buttons.forEach((btn) => {
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const id = btn.getAttribute("data-wishlist-remove-id");
        if (!id) return;

        const nextIds = readWishlistIds().filter((itemId) => itemId !== id);
        writeWishlistIds(nextIds);
        syncWishlistSection();

        if (typeof CustomEvent === "function") {
          window.dispatchEvent(
            new CustomEvent("staypoint:wishlist-change", {
              detail: { id, saved: false },
            }),
          );
        }
      });
    });
  }

  function initCopyEmail() {
    const copyBtn = document.getElementById("copyEmailBtn");
    const feedbackEl = document.getElementById("profileActionFeedback");
    if (!copyBtn) return;

    let resetTimer = null;
    let feedbackTimer = null;

    const announce = (message) => {
      if (!feedbackEl) return;
      feedbackEl.textContent = message;
      feedbackEl.classList.add("is-visible");
      if (feedbackTimer) clearTimeout(feedbackTimer);
      feedbackTimer = setTimeout(() => {
        feedbackEl.classList.remove("is-visible");
      }, 2400);
    };

    const setCopiedState = () => {
      const label = copyBtn.querySelector("span");
      if (label) {
        if (!copyBtn.dataset.defaultLabel) {
          copyBtn.dataset.defaultLabel = label.textContent || "Copy";
        }
        label.textContent = "Copied!";
      }
      copyBtn.classList.add("is-copied");
      announce("Email copied.");

      if (resetTimer) clearTimeout(resetTimer);
      resetTimer = setTimeout(() => {
        const target = copyBtn.querySelector("span");
        if (target) {
          target.textContent = copyBtn.dataset.defaultLabel || "Copy";
        }
        copyBtn.classList.remove("is-copied");
      }, 2000);
    };

    const fallbackCopy = (text) => {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      let copied = false;
      try {
        copied = typeof document.execCommand === "function" && document.execCommand("copy");
      } catch {
        copied = false;
      }
      ta.remove();
      return copied;
    };

    copyBtn.addEventListener("click", async () => {
      const email = (copyBtn.getAttribute("data-copy-email") || "").trim();
      if (!email) return;

      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          await navigator.clipboard.writeText(email);
          setCopiedState();
          return;
        }
      } catch {
        // Fall back to execCommand below.
      }

      if (fallbackCopy(email)) {
        setCopiedState();
      } else {
        announce("Unable to copy automatically.");
      }
    });
  }

  function initProfileTabs() {
    const tabButtons = Array.from(document.querySelectorAll("[data-profile-tab]"));
    if (!tabButtons.length) return;

    const getTabName = (btn) => btn.getAttribute("data-profile-tab") || "";
    const getPanelForTab = (tabName) =>
      document.querySelector(`[data-profile-panel="${tabName}"]`);

    const activateTab = (
      tabName,
      { focusTab = false, scrollToNav = false, updateHash = false } = {},
    ) => {
      const targetBtn = tabButtons.find((btn) => getTabName(btn) === tabName);
      if (!targetBtn) return false;

      tabButtons.forEach((btn) => {
        const name = getTabName(btn);
        const isSelected = btn === targetBtn;
        btn.setAttribute("aria-selected", String(isSelected));
        btn.setAttribute("tabindex", isSelected ? "0" : "-1");
        if (typeof btn.toggleAttribute === "function") {
          btn.toggleAttribute("focusgroupstart", isSelected);
        }

        const panel = getPanelForTab(name);
        if (panel) {
          panel.hidden = !isSelected;
        }
      });

      if (typeof targetBtn.scrollIntoView === "function") {
        targetBtn.scrollIntoView({
          block: "nearest",
          inline: "nearest",
          container: "nearest",
        });
      }

      if (focusTab && typeof targetBtn.focus === "function") {
        targetBtn.focus();
      }

      if (scrollToNav) {
        const navEl = targetBtn.closest(".sp-nav") || targetBtn;
        if (typeof navEl.scrollIntoView === "function") {
          navEl.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }

      if (updateHash && window.history && typeof window.history.replaceState === "function") {
        try {
          window.history.replaceState(null, "", `#tab-${tabName}`);
        } catch {
          // Ignore origin history restrictions.
        }
      }

      return true;
    };

    tabButtons.forEach((btn, index) => {
      btn.addEventListener("click", () => {
        activateTab(getTabName(btn), { updateHash: true });
      });

      btn.addEventListener("keydown", (event) => {
        let nextIndex = null;
        if (event.key === "ArrowRight") {
          nextIndex = (index + 1) % tabButtons.length;
        } else if (event.key === "ArrowLeft") {
          nextIndex = (index - 1 + tabButtons.length) % tabButtons.length;
        } else if (event.key === "Home") {
          nextIndex = 0;
        } else if (event.key === "End") {
          nextIndex = tabButtons.length - 1;
        }

        if (nextIndex === null) return;
        event.preventDefault();
        const nextBtn = tabButtons[nextIndex];
        activateTab(getTabName(nextBtn), { focusTab: true, updateHash: true });
      });
    });

    document.querySelectorAll("[data-switch-profile-tab]").forEach((trigger) => {
      trigger.addEventListener("click", (event) => {
        const targetTab = trigger.getAttribute("data-switch-profile-tab");
        if (!targetTab) return;
        if (trigger.tagName === "A") event.preventDefault();
        activateTab(targetTab, {
          focusTab: true,
          scrollToNav: true,
          updateHash: true,
        });
      });
    });

    const syncTabFromUrl = () => {
      const rawHash = (window.location?.hash || "").replace(/^#/, "");
      const searchTab = new URLSearchParams(window.location?.search || "").get("tab");
      const hashTarget = rawHash ? document.getElementById(rawHash) : null;
      const hashOwnerPanel = hashTarget?.closest?.("[data-profile-panel]");
      const hashPanelTab = hashOwnerPanel?.getAttribute("data-profile-panel") || "";
      const normalizedHashTab = rawHash.startsWith("tab-") ? rawHash.slice(4) : hashPanelTab;
      const targetTab = normalizedHashTab || searchTab;
      if (targetTab) {
        activateTab(targetTab);
      }
      if (hashTarget && hashOwnerPanel) {
        const matchingNav = document.querySelector(`[data-settings-nav="${rawHash}"]`);
        if (matchingNav) {
          document.querySelectorAll("[data-settings-nav]").forEach((l) => l.classList.remove("is-active"));
          matchingNav.classList.add("is-active");
        }
        requestAnimationFrame(() => {
          hashTarget.scrollIntoView?.({ behavior: "smooth", block: "start" });
        });
      }
    };

    syncTabFromUrl();
    window.addEventListener("hashchange", syncTabFromUrl);
  }

  function initTripsFilter() {
    const filterButtons = Array.from(document.querySelectorAll("[data-trip-filter]"));
    const tripRows = Array.from(document.querySelectorAll("[data-trip-category]"));
    const filterEmptyEl = document.getElementById("profileTripsFilterEmpty");
    const resetBtn = document.querySelector("[data-reset-trip-filter]");

    if (!filterButtons.length || !tripRows.length) return;

    const applyFilter = (category) => {
      filterButtons.forEach((btn) => {
        const active = btn.getAttribute("data-trip-filter") === category;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", String(active));
      });

      let visible = 0;
      tripRows.forEach((row) => {
        const rowCat = row.getAttribute("data-trip-category");
        const match = category === "all" || rowCat === category;
        row.hidden = !match;
        if (match) visible += 1;
      });

      if (filterEmptyEl) {
        filterEmptyEl.hidden = visible > 0;
      }
    };

    filterButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        applyFilter(btn.getAttribute("data-trip-filter") || "all");
      });
    });

    resetBtn?.addEventListener("click", () => applyFilter("all"));
  }

  function setFieldValidity(input, errorMessage) {
    if (!input) return true;
    if (typeof input.setCustomValidity === "function") {
      input.setCustomValidity(errorMessage || "");
    }
    const isInvalid = Boolean(errorMessage);
    input.setAttribute("aria-invalid", isInvalid ? "true" : "false");
    input.classList.toggle("is-invalid", isInvalid);
    input.classList.toggle("is-valid", !isInvalid && Boolean(input.value.trim()));

    const fieldContainer =
      input.closest(".sp-dialog-field, .sp-form-field") || input.parentElement;
    const feedback = fieldContainer?.querySelector(".invalid-feedback");
    if (feedback && errorMessage) {
      feedback.textContent = errorMessage;
    }
    return !isInvalid;
  }

  function enableLightDismissFallback(dialog) {
    const supportsNativeClosedBy =
      typeof HTMLDialogElement !== "undefined" &&
      "closedBy" in HTMLDialogElement.prototype;
    if (supportsNativeClosedBy || typeof dialog.getBoundingClientRect !== "function") {
      return;
    }
    let pressedOutside = false;
    const isOutside = (e) => {
      const r = dialog.getBoundingClientRect();
      if (!r || (r.width === 0 && r.height === 0)) return false;
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };
    dialog.addEventListener("pointerdown", (e) => {
      pressedOutside = isOutside(e);
    });
    dialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && isOutside(e)) {
        if (typeof dialog.close === "function" && dialog.open) {
          dialog.close();
        } else {
          dialog.removeAttribute("open");
        }
      }
      pressedOutside = false;
    });
  }

  function initEditProfileDialog() {
    const dialog = document.getElementById("editProfileDialog");
    if (!dialog) return;

    const form = dialog.querySelector(".sp-edit-profile-form");
    const returnToInput = document.getElementById("editProfileReturnTo");
    const removePhotoFlagInput = document.getElementById("editProfileRemovePhotoFlag");
    const photoPreview = document.getElementById("editProfilePhotoPreview");
    const photoInput = document.getElementById("editProfilePhotoInput");
    const choosePhotoBtn = document.getElementById("editProfileChoosePhotoBtn");
    const removePhotoBtn = document.getElementById("editProfileRemovePhotoBtn");
    const fullNameInput = document.getElementById("editProfileFullName");
    const usernameInput = document.getElementById("editProfileUsername");
    const genderInput = document.getElementById("editProfileGender");
    const ageInput = document.getElementById("editProfileAge");
    const bioInput = document.getElementById("editProfileBio");
    const bioCountEl = document.getElementById("editProfileBioCount");
    const openBtn = document.getElementById("openEditProfileBtn");
    const closeBtn = document.getElementById("closeEditProfileDialogBtn");
    const cancelBtn = document.getElementById("cancelEditProfileBtn");

    let fallbackInvoker = null;
    let tempObjectUrl = null;

    const revokeTempUrl = () => {
      if (tempObjectUrl && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(tempObjectUrl);
        tempObjectUrl = null;
      }
    };

    const renderPhotoPreview = (srcUrl) => {
      if (!photoPreview) return;
      photoPreview.textContent = "";
      if (srcUrl) {
        const img = document.createElement("img");
        img.src = srcUrl;
        img.alt = "Selected profile picture";
        photoPreview.appendChild(img);
        if (removePhotoBtn) removePhotoBtn.hidden = false;
        const label = choosePhotoBtn?.querySelector("span");
        if (label) label.textContent = "Change photo";
      } else {
        const span = document.createElement("span");
        span.textContent = photoPreview.getAttribute("data-initial") || "S";
        photoPreview.appendChild(span);
        if (removePhotoBtn) removePhotoBtn.hidden = true;
        const label = choosePhotoBtn?.querySelector("span");
        if (label) label.textContent = "Upload photo";
      }
    };

    const updateBioCounter = () => {
      if (bioInput && bioCountEl) {
        bioCountEl.textContent = `${bioInput.value.length} / 240`;
      }
    };

    const validateFullName = () => {
      if (!fullNameInput) return true;
      const val = fullNameInput.value.trim();
      if (val && (val.length < 2 || val.length > 80)) {
        return setFieldValidity(
          fullNameInput,
          "Full name must be between 2 and 80 characters.",
        );
      }
      return setFieldValidity(fullNameInput, "");
    };

    const validateUsername = () => {
      if (!usernameInput) return true;
      const val = usernameInput.value.trim();
      if (!val) return setFieldValidity(usernameInput, "Please enter a username.");
      if (val.length < 2 || val.length > 40) {
        return setFieldValidity(
          usernameInput,
          "Username must be between 2 and 40 characters.",
        );
      }
      return setFieldValidity(usernameInput, "");
    };

    const validateGender = () => {
      if (!genderInput) return true;
      const allowed = new Set(["", "male", "female", "prefer-not-to-say"]);
      if (!allowed.has(String(genderInput.value || "").trim())) {
        return setFieldValidity(genderInput, "Please select a valid gender option.");
      }
      return setFieldValidity(genderInput, "");
    };

    const validateAge = () => {
      if (!ageInput) return true;
      const raw = ageInput.value.trim();
      if (!raw) return setFieldValidity(ageInput, "");
      if (!/^\d+$/.test(raw)) {
        return setFieldValidity(ageInput, "Please enter a valid age between 1 and 120.");
      }
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 120) {
        return setFieldValidity(ageInput, "Please enter a valid age between 1 and 120.");
      }
      return setFieldValidity(ageInput, "");
    };

    const validateBio = () => {
      if (!bioInput) return true;
      if (bioInput.value.length > 240) {
        return setFieldValidity(bioInput, "Bio must be 240 characters or fewer.");
      }
      return setFieldValidity(bioInput, "");
    };

    const resetValidation = () => {
      form?.classList.remove("was-validated");
      [fullNameInput, usernameInput, genderInput, ageInput, bioInput].forEach((input) => {
        if (!input) return;
        if (typeof input.setCustomValidity === "function") {
          input.setCustomValidity("");
        }
        input.removeAttribute("aria-invalid");
        input.classList.remove("is-invalid", "is-valid");
      });
    };

    const openDialog = (triggerEl) => {
      fallbackInvoker = triggerEl || document.activeElement;
      resetValidation();
      updateBioCounter();
      revokeTempUrl();
      if (photoInput) photoInput.value = "";
      if (removePhotoFlagInput) removePhotoFlagInput.value = "0";
      if (photoPreview) {
        renderPhotoPreview(photoPreview.getAttribute("data-original-url") || "");
      }
      if (returnToInput) {
        returnToInput.value =
          triggerEl?.getAttribute("data-edit-return") || "/profile";
      }

      if (typeof dialog.showModal === "function") {
        if (!dialog.open) dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
      (fullNameInput || usernameInput)?.focus?.();
    };

    choosePhotoBtn?.addEventListener("click", () => {
      photoInput?.click?.();
    });

    photoInput?.addEventListener("change", () => {
      const file = photoInput.files?.[0];
      if (!file) return;
      revokeTempUrl();
      if (removePhotoFlagInput) removePhotoFlagInput.value = "0";
      if (typeof URL.createObjectURL === "function") {
        tempObjectUrl = URL.createObjectURL(file);
        renderPhotoPreview(tempObjectUrl);
      }
    });

    removePhotoBtn?.addEventListener("click", () => {
      revokeTempUrl();
      if (photoInput) photoInput.value = "";
      if (removePhotoFlagInput) removePhotoFlagInput.value = "1";
      renderPhotoPreview("");
    });

    const closeDialog = () => {
      const passwordInput = document.getElementById("becomeHostCurrentPassword");
      if (passwordInput) passwordInput.value = "";
      if (typeof dialog.close === "function") {
        if (dialog.open) dialog.close();
      } else {
        dialog.removeAttribute("open");
        fallbackInvoker?.focus?.();
      }
    };

    document.querySelectorAll("[data-open-edit-profile]").forEach((btn) => {
      btn.addEventListener("click", () => openDialog(btn));
    });
    openBtn?.addEventListener("click", () => openDialog(openBtn));
    closeBtn?.addEventListener("click", closeDialog);
    cancelBtn?.addEventListener("click", closeDialog);

    dialog.addEventListener("close", () => {
      const passwordInput = document.getElementById("becomeHostCurrentPassword");
      if (passwordInput) passwordInput.value = "";
      if (typeof dialog.returnValue === "string") {
        dialog.returnValue = "";
      }
      fallbackInvoker?.focus?.();
    });

    enableLightDismissFallback(dialog);

    fullNameInput?.addEventListener("blur", validateFullName);
    fullNameInput?.addEventListener("input", () => {
      if (fullNameInput.classList.contains("is-invalid") || form?.classList.contains("was-validated")) {
        validateFullName();
      }
    });

    usernameInput?.addEventListener("blur", validateUsername);
    usernameInput?.addEventListener("input", () => {
      if (usernameInput.classList.contains("is-invalid") || form?.classList.contains("was-validated")) {
        validateUsername();
      }
    });

    genderInput?.addEventListener("change", validateGender);
    ageInput?.addEventListener("blur", validateAge);
    ageInput?.addEventListener("input", () => {
      if (ageInput.classList.contains("is-invalid") || form?.classList.contains("was-validated")) {
        validateAge();
      }
    });

    bioInput?.addEventListener("input", () => {
      updateBioCounter();
      if (bioInput.classList.contains("is-invalid") || form?.classList.contains("was-validated")) {
        validateBio();
      }
    });
    bioInput?.addEventListener("blur", validateBio);

    form?.addEventListener("submit", (event) => {
      const okFullName = validateFullName();
      const okUsername = validateUsername();
      const okGender = validateGender();
      const okAge = validateAge();
      const okBio = validateBio();
      const valid =
        okFullName &&
        okUsername &&
        okGender &&
        okAge &&
        okBio &&
        (typeof form.checkValidity === "function" ? form.checkValidity() : true);

      if (!valid) {
        event.preventDefault();
        event.stopPropagation();
        form.classList.add("was-validated");
        const firstInvalid =
          (!okFullName && fullNameInput) ||
          (!okUsername && usernameInput) ||
          (!okGender && genderInput) ||
          (!okAge && ageInput) ||
          (!okBio && bioInput) ||
          form.querySelector(":invalid");
        firstInvalid?.focus?.();
        return;
      }

      if (fullNameInput) fullNameInput.value = fullNameInput.value.trim();
      if (usernameInput) usernameInput.value = usernameInput.value.trim();
      if (ageInput) ageInput.value = ageInput.value.trim();
      if (bioInput) bioInput.value = bioInput.value.trim();
    });
  }

  function initBecomeHostDialog() {
    const dialog = document.getElementById("becomeHostDialog");
    if (!dialog) return;

    const closeBtn = document.getElementById("closeBecomeHostDialogBtn");
    const cancelBtn = document.getElementById("cancelBecomeHostBtn");
    let fallbackInvoker = null;

    const openDialog = (trigger) => {
      fallbackInvoker = trigger || document.activeElement;
      if (typeof dialog.showModal === "function") {
        if (!dialog.open) dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
    };

    const closeDialog = () => {
      if (typeof dialog.close === "function") {
        if (dialog.open) dialog.close();
      } else {
        dialog.removeAttribute("open");
        fallbackInvoker?.focus?.();
      }
    };

    document.querySelectorAll("[data-open-become-host]").forEach((btn) => {
      btn.addEventListener("click", () => openDialog(btn));
    });

    closeBtn?.addEventListener("click", closeDialog);
    cancelBtn?.addEventListener("click", closeDialog);

    dialog.addEventListener("close", () => {
      if (typeof dialog.returnValue === "string") {
        dialog.returnValue = "";
      }
      fallbackInvoker?.focus?.();
    });

    enableLightDismissFallback(dialog);
  }

  function initDeleteAccountDialog() {
    const dialog = document.getElementById("deleteAccountDialog");
    const openButtons = document.querySelectorAll("[data-open-delete-account]");
    const closeBtn = document.getElementById("closeDeleteAccountDialogBtn");
    const cancelBtn = document.getElementById("cancelDeleteAccountBtn");
    const form = dialog?.querySelector(".delete-account-form");
    const passwordInput = document.getElementById("deleteAccountPassword");
    if (!dialog || !openButtons.length || !form || !passwordInput) return;

    let fallbackInvoker = null;

    const closeDialog = () => {
      form.classList.remove("was-validated");
      passwordInput.value = "";
      setFieldValidity(passwordInput, "");
      if (dialog.open) dialog.close();
    };

    openButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
        fallbackInvoker = btn;
        dialog.showModal();
        passwordInput.focus?.();
      });
    });

    closeBtn?.addEventListener("click", closeDialog);
    cancelBtn?.addEventListener("click", closeDialog);
    enableLightDismissFallback(dialog);

    dialog.addEventListener("close", () => {
      fallbackInvoker?.focus?.();
    });

    const validateForm = () => {
      const pwOk = Boolean(passwordInput.value);
      setFieldValidity(passwordInput, pwOk ? "" : "Please enter your current password.");
      return pwOk;
    };

    passwordInput.addEventListener("input", () => {
      if (form.classList.contains("was-validated")) validateForm();
    });

    form.addEventListener("submit", (event) => {
      if (!validateForm()) {
        event.preventDefault();
        event.stopPropagation();
        form.classList.add("was-validated");
        passwordInput.focus?.();
      }
    });
  }

  function initSettingsForms() {
    // 1. Phone form (10-digit validation)
    const phoneForm = document.getElementById("settingsPhoneForm");
    const phoneInput = document.getElementById("settingsPhoneInput");
    if (phoneForm && phoneInput) {
      const validatePhone = () => {
        const raw = phoneInput.value.replace(/\D/g, "").slice(0, 10);
        if (phoneInput.value !== raw) phoneInput.value = raw;
        if (!raw) return setFieldValidity(phoneInput, "");
        if (!/^\d{10}$/.test(raw)) {
          return setFieldValidity(phoneInput, "Please enter a valid 10-digit mobile number.");
        }
        return setFieldValidity(phoneInput, "");
      };
      phoneInput.addEventListener("input", validatePhone);
      phoneForm.addEventListener("submit", (event) => {
        if (!validatePhone()) {
          event.preventDefault();
          event.stopPropagation();
          phoneForm.classList.add("was-validated");
          phoneInput.focus?.();
        }
      });
    }

    // 2. Security section: single open form at a time, live checks, timers, disabled buttons until valid
    const securitySection = document.getElementById("settings-security");
    const emailPanel = document.getElementById("securityEmailPanel");
    const passwordPanel = document.getElementById("securityPasswordPanel");
    const openSecurityButtons = Array.from(document.querySelectorAll("[data-security-open]"));
    const cancelSecurityButtons = Array.from(document.querySelectorAll("[data-security-cancel]"));
    const currentEmailLower = String(
      securitySection?.getAttribute("data-current-email") || "",
    )
      .trim()
      .toLowerCase();

    const setActiveSecurityPanel = (panelName) => {
      const target = panelName === "email" || panelName === "password" ? panelName : null;
      [
        { name: "email", panel: emailPanel },
        { name: "password", panel: passwordPanel },
      ].forEach(({ name, panel }) => {
        if (!panel) return;
        const isOpen = name === target;
        panel.hidden = !isOpen;
        const openBtn = document.querySelector(`[data-security-open="${name}"]`);
        if (openBtn) {
          openBtn.hidden = isOpen;
          openBtn.setAttribute("aria-expanded", String(isOpen));
        }
      });
    };

    openSecurityButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.getAttribute("data-security-open");
        setActiveSecurityPanel(target);
        const targetPanel = target === "email" ? emailPanel : passwordPanel;
        const firstInput = targetPanel?.querySelector("input:not([type='hidden'])");
        firstInput?.focus?.();
      });
    });

    cancelSecurityButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.getAttribute("data-security-cancel");
        const targetPanel = target === "email" ? emailPanel : passwordPanel;
        const form = targetPanel?.querySelector("form");
        if (form) {
          form.classList.remove("was-validated");
          if (target === "password") {
            form.reset();
            [currentPw, newPw, confirmPw].forEach((input) => {
              if (!input) return;
              input.setCustomValidity("");
              input.classList.remove("is-invalid", "is-valid");
            });
            updatePasswordChecks();
          } else if (emailForm && target === "email") {
            emailForm.reset();
            [settingsEmailInput, settingsEmailPw].forEach((input) => {
              if (!input) return;
              input.setCustomValidity("");
              input.classList.remove("is-invalid", "is-valid");
            });
            syncEmailRequestButton();
          }
        }
        setActiveSecurityPanel(null);
      });
    });

    const securityQuery = new URLSearchParams(window.location?.search || "").get("security");
    const hasPendingEmail =
      securitySection?.getAttribute("data-pending-email-active") === "true";
    if (hasPendingEmail || securityQuery === "email") {
      setActiveSecurityPanel("email");
    } else if (securityQuery === "password") {
      setActiveSecurityPanel("password");
    }

    // 2a. Email request form (single-column, disabled until valid email != current & password present)
    const emailForm = document.getElementById("settingsEmailForm");
    const settingsEmailInput = document.getElementById("settingsEmailInput");
    const settingsEmailPw = document.getElementById("settingsEmailPasswordInput");
    const settingsEmailSubmitBtn = document.getElementById("settingsEmailSubmitBtn");

    function isEmailRequestValid() {
      if (!settingsEmailInput || !settingsEmailPw) return false;
      const emailVal = settingsEmailInput.value.trim().toLowerCase();
      return (
        EMAIL_PATTERN.test(emailVal) &&
        emailVal !== currentEmailLower &&
        settingsEmailPw.value.length > 0
      );
    }

    function syncEmailRequestButton() {
      if (settingsEmailSubmitBtn) {
        settingsEmailSubmitBtn.disabled = !isEmailRequestValid();
      }
    }

    if (emailForm && settingsEmailInput && settingsEmailPw) {
      const validateEmail = () => {
        const val = settingsEmailInput.value.trim().toLowerCase();
        if (!val) return setFieldValidity(settingsEmailInput, "Please enter a new email address.");
        if (!EMAIL_PATTERN.test(val)) {
          return setFieldValidity(settingsEmailInput, "Please enter a valid email address.");
        }
        if (val === currentEmailLower) {
          return setFieldValidity(
            settingsEmailInput,
            "New email must differ from your current email.",
          );
        }
        return setFieldValidity(settingsEmailInput, "");
      };
      const validateEmailPw = () => {
        if (!settingsEmailPw.value) {
          return setFieldValidity(settingsEmailPw, "Please enter your current password.");
        }
        return setFieldValidity(settingsEmailPw, "");
      };

      settingsEmailInput.addEventListener("input", () => {
        syncEmailRequestButton();
        if (settingsEmailInput.classList.contains("is-invalid") || emailForm.classList.contains("was-validated")) {
          validateEmail();
        }
      });
      settingsEmailInput.addEventListener("blur", () => {
        validateEmail();
        syncEmailRequestButton();
      });
      settingsEmailPw.addEventListener("input", () => {
        syncEmailRequestButton();
        if (settingsEmailPw.classList.contains("is-invalid") || emailForm.classList.contains("was-validated")) {
          validateEmailPw();
        }
      });
      settingsEmailPw.addEventListener("blur", () => {
        validateEmailPw();
        syncEmailRequestButton();
      });
      syncEmailRequestButton();

      emailForm.addEventListener("submit", (event) => {
        const okEmail = validateEmail();
        const okPw = validateEmailPw();
        if (!okEmail || !okPw) {
          event.preventDefault();
          event.stopPropagation();
          emailForm.classList.add("was-validated");
          (!okEmail ? settingsEmailInput : settingsEmailPw).focus?.();
          return;
        }
        settingsEmailInput.value = settingsEmailInput.value.trim();
      });
    }

    // 2b. Email OTP verify form + expiry countdown + resend cooldown timer
    const emailOtpForm = document.getElementById("settingsEmailOtpForm");
    const emailOtpInput = document.getElementById("settingsEmailOtpInput");
    const emailOtpSubmitBtn = document.getElementById("settingsEmailOtpSubmitBtn");
    const emailExpiryEl = document.getElementById("emailOtpExpiryCountdown");
    const emailResendBtn = document.getElementById("emailOtpResendBtn");
    const emailResendTimerEl = document.getElementById("emailOtpResendTimer");

    let isOtpExpired = false;
    const syncOtpSubmitState = () => {
      if (!emailOtpSubmitBtn || !emailOtpInput) return;
      const digits = emailOtpInput.value.replace(/\D/g, "").slice(0, 6);
      if (emailOtpInput.value !== digits) emailOtpInput.value = digits;
      emailOtpSubmitBtn.disabled = isOtpExpired || !/^\d{6}$/.test(digits);
    };

    if (emailOtpForm && emailOtpInput) {
      emailOtpInput.addEventListener("input", syncOtpSubmitState);
      syncOtpSubmitState();
      emailOtpForm.addEventListener("submit", (event) => {
        const digits = emailOtpInput.value.trim();
        if (isOtpExpired || !/^\d{6}$/.test(digits)) {
          event.preventDefault();
          event.stopPropagation();
          setFieldValidity(
            emailOtpInput,
            isOtpExpired
              ? "Your verification code has expired. Request a new code."
              : "Enter the 6-digit verification code.",
          );
          emailOtpInput.focus?.();
        }
      });
    }

    const expiresAtMs = Number(emailExpiryEl?.getAttribute("data-expires-at") || 0);
    const expiryClockLabel = emailExpiryEl?.getAttribute("data-expiry-clock") || "";
    const resendAvailableAtMs = Number(emailResendBtn?.getAttribute("data-resend-available-at") || 0);

    if (emailExpiryEl || emailResendBtn) {
      const updateOtpTimers = () => {
        const nowMs = Date.now();

        if (emailExpiryEl && expiresAtMs > 0) {
          const remainingSec = Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000));
          if (remainingSec === 0) {
            isOtpExpired = true;
            emailExpiryEl.textContent = "Code expired. Resend or change email.";
            emailExpiryEl.classList.add("is-expired");
          } else {
            isOtpExpired = false;
            const mins = String(Math.floor(remainingSec / 60)).padStart(2, "0");
            const secs = String(remainingSec % 60).padStart(2, "0");
            emailExpiryEl.textContent = expiryClockLabel
              ? `Expires in ${mins}:${secs} (at ${expiryClockLabel})`
              : `Expires in ${mins}:${secs}`;
            emailExpiryEl.classList.remove("is-expired");
          }
          syncOtpSubmitState();
        }

        if (emailResendBtn && emailResendTimerEl) {
          const waitSec = resendAvailableAtMs
            ? Math.max(0, Math.ceil((resendAvailableAtMs - nowMs) / 1000))
            : 0;
          if (waitSec > 0) {
            emailResendBtn.disabled = true;
            emailResendTimerEl.textContent = `Available in ${waitSec}s`;
          } else {
            emailResendBtn.disabled = false;
            emailResendTimerEl.textContent = "";
          }
        }
      };

      updateOtpTimers();
      setInterval(updateOtpTimers, 1000);
    }

    // 3. Password change form (live checks for 8+ length and match; disabled until valid)
    const passwordForm = document.querySelector(".sp-password-form");
    const currentPw = document.getElementById("currentPasswordInput");
    const newPw = document.getElementById("newPasswordInput");
    const confirmPw = document.getElementById("confirmPasswordInput");
    const mismatchEl = document.getElementById("passwordMismatchFeedback");
    const passwordSubmitBtn = document.getElementById("settingsPasswordSubmitBtn");
    const pwCheckLength = document.getElementById("pwCheckLength");
    const pwCheckMatch = document.getElementById("pwCheckMatch");

    function updatePasswordChecks() {
      if (!newPw || !confirmPw) return false;
      const lenOk = newPw.value.length >= 8;
      const hasConfirm = confirmPw.value.length > 0;
      const matchOk = lenOk && hasConfirm && newPw.value === confirmPw.value;

      if (pwCheckLength) pwCheckLength.classList.toggle("is-met", lenOk);
      if (pwCheckMatch) pwCheckMatch.classList.toggle("is-met", matchOk);

      const curOk = Boolean(currentPw?.value);
      if (passwordSubmitBtn) {
        passwordSubmitBtn.disabled = !(curOk && lenOk && matchOk);
      }
      return curOk && lenOk && matchOk;
    }

    if (passwordForm && currentPw && newPw && confirmPw) {
      const validateCurrentPw = () => {
        if (!currentPw.value) {
          return setFieldValidity(currentPw, "Please enter your current password.");
        }
        return setFieldValidity(currentPw, "");
      };

      const validateNewPw = () => {
        if (!newPw.value || newPw.value.length < 8) {
          return setFieldValidity(newPw, "Minimum 8 characters required.");
        }
        return setFieldValidity(newPw, "");
      };

      const validateConfirmPw = (forceShowMismatch = false) => {
        const hasConfirm = confirmPw.value.length > 0;
        const mismatch = (hasConfirm || forceShowMismatch) && confirmPw.value !== newPw.value;
        if (mismatch) {
          if (mismatchEl) mismatchEl.hidden = false;
          return setFieldValidity(confirmPw, "New passwords do not match.");
        }
        if (mismatchEl) mismatchEl.hidden = true;
        if (!hasConfirm) {
          confirmPw.classList.remove("is-invalid", "is-valid");
          confirmPw.setCustomValidity("Please confirm your new password.");
          return false;
        }
        return setFieldValidity(confirmPw, "");
      };

      currentPw.addEventListener("input", () => {
        updatePasswordChecks();
        if (currentPw.classList.contains("is-invalid")) validateCurrentPw();
      });
      currentPw.addEventListener("blur", () => {
        validateCurrentPw();
        updatePasswordChecks();
      });
      newPw.addEventListener("input", () => {
        updatePasswordChecks();
        if (newPw.classList.contains("is-invalid")) validateNewPw();
        if (confirmPw.value.length > 0) validateConfirmPw(false);
      });
      newPw.addEventListener("blur", () => {
        validateNewPw();
        updatePasswordChecks();
      });
      confirmPw.addEventListener("input", () => {
        validateConfirmPw(false);
        updatePasswordChecks();
      });
      confirmPw.addEventListener("blur", () => {
        if (confirmPw.value.length > 0) validateConfirmPw(true);
        updatePasswordChecks();
      });
      updatePasswordChecks();

      passwordForm.addEventListener("submit", (event) => {
        const ok1 = validateCurrentPw();
        const ok2 = validateNewPw();
        const ok3 = validateConfirmPw(true);
        if (!ok1 || !ok2 || !ok3) {
          event.preventDefault();
          event.stopPropagation();
          passwordForm.classList.add("was-validated");
          ((!ok1 && currentPw) || (!ok2 && newPw) || confirmPw).focus?.();
        }
      });
    }

    document.querySelectorAll("[data-focus-phone]").forEach((link) => {
      link.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (phoneInput) {
          phoneInput.scrollIntoView({ behavior: "smooth", block: "center" });
          phoneInput.focus?.();
        }
      });
    });

    // 4. Auto-saving preference toggles + Display controls
    const prefSwitches = Array.from(document.querySelectorAll(".sp-auto-pref-switch"));
    const statusTimers = new WeakMap();
    const showGroupStatus = (groupName, message, isError = false) => {
      const statusEl = document.querySelector(`[data-pref-status="${groupName}"]`);
      if (!statusEl) return;
      statusEl.textContent = message;
      statusEl.className = `sp-pref-status ${isError ? "is-error" : "is-saved"}`;
      const prevTimer = statusTimers.get(statusEl);
      if (prevTimer) clearTimeout(prevTimer);
      statusTimers.set(
        statusEl,
        setTimeout(() => {
          statusEl.textContent = "";
          statusEl.className = "sp-pref-status";
        }, 3000),
      );
    };

    const syncSavedStatVisibility = (checked) => {
      const statCell = document.getElementById("profileSavedStatCell");
      if (statCell) {
        statCell.hidden = !checked;
      }
    };

    prefSwitches.forEach((toggle) => {
      toggle.addEventListener("change", async () => {
        const groupName = toggle.getAttribute("data-pref-group") || "notifications";
        const prevChecked = !toggle.checked;
        const payload = {};
        prefSwitches.forEach((sw) => {
          if (sw.name) payload[sw.name] = sw.checked;
        });

        toggle.disabled = true;
        showGroupStatus(groupName, "Saving...");
        try {
          const res = await fetch("/profile/settings/preferences", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify(payload),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.ok) {
            throw new Error(data.message || "Unable to save preference.");
          }
          if (toggle.name === "showWishlistSummary") {
            syncSavedStatVisibility(toggle.checked);
          }
          showGroupStatus(groupName, "Saved");
        } catch (err) {
          toggle.checked = prevChecked;
          if (toggle.name === "showWishlistSummary") {
            syncSavedStatVisibility(prevChecked);
          }
          showGroupStatus(groupName, err?.message || "Save failed. Reverted.", true);
        } finally {
          toggle.disabled = false;
        }
      });
    });

    // Display: Dark mode toggle synced with global header toggle
    const settingsDarkSwitch = document.getElementById("settingsDisplayDarkMode");
    const globalThemeToggle = document.getElementById("themeToggle");
    if (settingsDarkSwitch) {
      const syncDarkSwitch = () => {
        settingsDarkSwitch.checked = document.documentElement.classList.contains("dark-mode");
      };
      syncDarkSwitch();
      settingsDarkSwitch.addEventListener("change", () => {
        if (globalThemeToggle) {
          const currentlyDark = document.documentElement.classList.contains("dark-mode");
          if (currentlyDark !== settingsDarkSwitch.checked) {
            globalThemeToggle.click();
          }
        } else {
          document.documentElement.classList.toggle("dark-mode", settingsDarkSwitch.checked);
          document.documentElement.dataset.bsTheme = settingsDarkSwitch.checked ? "dark" : "light";
          localStorage.setItem("staypoint-theme", settingsDarkSwitch.checked ? "dark" : "light");
        }
        showGroupStatus("display", "Saved");
      });
      globalThemeToggle?.addEventListener("click", () => {
        setTimeout(syncDarkSwitch, 0);
      });
    }

    // 5. Left sidebar navigation active state
    const navLinks = Array.from(document.querySelectorAll("[data-settings-nav]"));
    navLinks.forEach((link) => {
      link.addEventListener("click", () => {
        navLinks.forEach((l) => l.classList.remove("is-active"));
        link.classList.add("is-active");
      });
    });

    document.querySelectorAll("[data-toggle-password]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetId = btn.getAttribute("data-toggle-password");
        const input = targetId ? document.getElementById(targetId) : null;
        if (!input) return;

        const isHidden = input.getAttribute("type") === "password";
        input.setAttribute("type", isHidden ? "text" : "password");
        btn.setAttribute("aria-pressed", String(isHidden));
        btn.setAttribute("aria-label", isHidden ? "Hide password" : "Show password");

        const icon = btn.querySelector("i");
        if (icon) {
          icon.classList.toggle("fa-eye", !isHidden);
          icon.classList.toggle("fa-eye-slash", isHidden);
        }
      });
    });
  }

  function initSubmitLoadingStates() {
    document.querySelectorAll(".sp-submit-loading-form").forEach((form) => {
      form.addEventListener("submit", (event) => {
        if (event.defaultPrevented) return;
        const submitBtn = form.querySelector('button[type="submit"]');
        if (!submitBtn || submitBtn.disabled) return;
        submitBtn.disabled = true;
        submitBtn.dataset.originalText = submitBtn.textContent || "";
        submitBtn.textContent = "Saving...";
      });
    });
  }

  function initProfilePage() {
    syncWishlistSection();
    initWishlistRemoval();
    window.addEventListener("staypoint:wishlist-change", syncWishlistSection);
    window.addEventListener("storage", (event) => {
      if (!event.key || event.key === WISHLIST_STORAGE_KEY) {
        syncWishlistSection();
      }
    });

    initProfileTabs();
    initTripsFilter();
    initEditProfileDialog();
    initBecomeHostDialog();
    initDeleteAccountDialog();
    initSettingsForms();
    initSubmitLoadingStates();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initProfilePage);
  } else {
    initProfilePage();
  }
})();
