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
      const normalizedHashTab = rawHash.startsWith("tab-") ? rawHash.slice(4) : "";
      const targetTab = normalizedHashTab || searchTab;
      if (targetTab) {
        activateTab(targetTab);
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
    const usernameInput = document.getElementById("editProfileUsername");
    const bioInput = document.getElementById("editProfileBio");
    const bioCountEl = document.getElementById("editProfileBioCount");
    const openBtn = document.getElementById("openEditProfileBtn");
    const closeBtn = document.getElementById("closeEditProfileDialogBtn");
    const cancelBtn = document.getElementById("cancelEditProfileBtn");

    let fallbackInvoker = null;

    const updateBioCounter = () => {
      if (bioInput && bioCountEl) {
        bioCountEl.textContent = `${bioInput.value.length} / 240`;
      }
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

    const validateBio = () => {
      if (!bioInput) return true;
      if (bioInput.value.length > 240) {
        return setFieldValidity(bioInput, "Bio must be 240 characters or fewer.");
      }
      return setFieldValidity(bioInput, "");
    };

    const resetValidation = () => {
      form?.classList.remove("was-validated");
      [usernameInput, bioInput].forEach((input) => {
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

      if (typeof dialog.showModal === "function") {
        if (!dialog.open) dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
      usernameInput?.focus?.();
    };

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

    usernameInput?.addEventListener("blur", validateUsername);
    usernameInput?.addEventListener("input", () => {
      if (usernameInput.classList.contains("is-invalid") || form?.classList.contains("was-validated")) {
        validateUsername();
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
      const okUsername = validateUsername();
      const okBio = validateBio();
      const valid =
        okUsername &&
        okBio &&
        (typeof form.checkValidity === "function" ? form.checkValidity() : true);

      if (!valid) {
        event.preventDefault();
        event.stopPropagation();
        form.classList.add("was-validated");
        const firstInvalid =
          (!okUsername && usernameInput) ||
          (!okBio && bioInput) ||
          form.querySelector(":invalid");
        firstInvalid?.focus?.();
        return;
      }

      if (usernameInput) usernameInput.value = usernameInput.value.trim();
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
    const confirmInput = document.getElementById("deleteAccountConfirmText");
    if (!dialog || !openButtons.length || !form || !passwordInput || !confirmInput) return;

    let fallbackInvoker = null;

    const closeDialog = () => {
      form.classList.remove("was-validated");
      passwordInput.value = "";
      confirmInput.value = "";
      setFieldValidity(passwordInput, "");
      setFieldValidity(confirmInput, "");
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
      const textOk = confirmInput.value.trim().toUpperCase() === "DELETE";
      setFieldValidity(confirmInput, textOk ? "" : "Type DELETE to confirm.");
      return pwOk && textOk;
    };

    passwordInput.addEventListener("input", () => {
      if (form.classList.contains("was-validated")) validateForm();
    });
    confirmInput.addEventListener("input", () => {
      if (form.classList.contains("was-validated")) validateForm();
    });

    form.addEventListener("submit", (event) => {
      if (!validateForm()) {
        event.preventDefault();
        event.stopPropagation();
        form.classList.add("was-validated");
        (!passwordInput.value ? passwordInput : confirmInput).focus?.();
      }
    });
  }

  function initSettingsForms() {
    const settingsEmailInput = document.getElementById("settingsEmailInput");
    const emailForm = settingsEmailInput?.closest("form");

    if (settingsEmailInput && emailForm) {
      const validateSettingsEmail = () => {
        const val = settingsEmailInput.value.trim();
        if (!val) return setFieldValidity(settingsEmailInput, "Please enter an email address.");
        if (!EMAIL_PATTERN.test(val)) {
          return setFieldValidity(settingsEmailInput, "Please enter a valid email address.");
        }
        return setFieldValidity(settingsEmailInput, "");
      };

      settingsEmailInput.addEventListener("blur", validateSettingsEmail);
      settingsEmailInput.addEventListener("input", () => {
        if (settingsEmailInput.classList.contains("is-invalid") || emailForm.classList.contains("was-validated")) {
          validateSettingsEmail();
        }
      });

      emailForm.addEventListener("submit", (event) => {
        if (!validateSettingsEmail()) {
          event.preventDefault();
          event.stopPropagation();
          emailForm.classList.add("was-validated");
          settingsEmailInput.focus?.();
          return;
        }
        settingsEmailInput.value = settingsEmailInput.value.trim();
      });
    }

    const passwordForm = document.querySelector(".sp-password-form");
    const currentPw = document.getElementById("currentPasswordInput");
    const newPw = document.getElementById("newPasswordInput");
    const confirmPw = document.getElementById("confirmPasswordInput");

    if (passwordForm && currentPw && newPw && confirmPw) {
      const validateCurrentPw = () => {
        if (!currentPw.value) {
          return setFieldValidity(currentPw, "Please enter your current password.");
        }
        return setFieldValidity(currentPw, "");
      };

      const validateNewPw = () => {
        if (!newPw.value || newPw.value.length < 6) {
          return setFieldValidity(newPw, "New password must be at least 6 characters.");
        }
        return setFieldValidity(newPw, "");
      };

      const validateConfirmPw = () => {
        if (!confirmPw.value || confirmPw.value !== newPw.value) {
          return setFieldValidity(confirmPw, "Passwords must match.");
        }
        return setFieldValidity(confirmPw, "");
      };

      currentPw.addEventListener("blur", validateCurrentPw);
      newPw.addEventListener("blur", validateNewPw);
      confirmPw.addEventListener("blur", validateConfirmPw);
      confirmPw.addEventListener("input", () => {
        if (confirmPw.classList.contains("is-invalid") || passwordForm.classList.contains("was-validated")) {
          validateConfirmPw();
        }
      });

      passwordForm.addEventListener("submit", (event) => {
        const ok1 = validateCurrentPw();
        const ok2 = validateNewPw();
        const ok3 = validateConfirmPw();
        if (!ok1 || !ok2 || !ok3) {
          event.preventDefault();
          event.stopPropagation();
          passwordForm.classList.add("was-validated");
          ((!ok1 && currentPw) || (!ok2 && newPw) || confirmPw).focus?.();
        }
      });
    }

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
