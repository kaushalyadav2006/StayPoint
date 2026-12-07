(() => {
  document.querySelectorAll(".password-toggle").forEach((toggle) => {
    const input = toggle.closest(".auth-input-wrap")?.querySelector("input");
    if (!input) return;
    toggle.addEventListener("click", () => {
      const visible = input.type === "text";
      input.type = visible ? "password" : "text";
      toggle.setAttribute("aria-label", visible ? "Show password" : "Hide password");
      const icon = toggle.querySelector("i");
      if (icon) {
        icon.className = visible ? "fa-regular fa-eye" : "fa-regular fa-eye-slash";
      }
    });
  });

  const normalizePhoneDigits = (raw) => {
    const digits = String(raw || "").replace(/\D/g, "");
    if (digits.length === 10) return digits;
    if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
    if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
    return "";
  };

  document.querySelectorAll('.auth-form input[type="tel"]').forEach((phoneInput) => {
    const syncPhoneValidity = () => {
      const clean = normalizePhoneDigits(phoneInput.value);
      if (!clean) {
        phoneInput.setCustomValidity("Please enter a valid 10-digit mobile number.");
      } else {
        phoneInput.setCustomValidity("");
      }
    };
    phoneInput.addEventListener("input", syncPhoneValidity);
    phoneInput.addEventListener("blur", () => {
      const clean = normalizePhoneDigits(phoneInput.value);
      if (clean) phoneInput.value = clean;
      syncPhoneValidity();
    });
    phoneInput.closest("form")?.addEventListener("submit", () => {
      const clean = normalizePhoneDigits(phoneInput.value);
      if (clean) phoneInput.value = clean;
      syncPhoneValidity();
    }, true);
  });

  document.querySelectorAll('.auth-form input[name="email"]').forEach((emailInput) => {
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    const syncEmailValidity = () => {
      const val = emailInput.value.trim();
      if (!val || !emailPattern.test(val)) {
        emailInput.setCustomValidity("Please enter a valid email address (e.g. name@example.com).");
      } else {
        emailInput.setCustomValidity("");
      }
    };
    emailInput.addEventListener("input", syncEmailValidity);
    emailInput.addEventListener("blur", () => {
      emailInput.value = emailInput.value.trim();
      syncEmailValidity();
    });
    emailInput.closest("form")?.addEventListener("submit", syncEmailValidity, true);
  });

  const confirmResetInput = document.getElementById("confirmResetPassword");
  const newResetInput = document.getElementById("newResetPassword");
  if (confirmResetInput && newResetInput) {
    const syncPasswordMatch = () => {
      if (!confirmResetInput.value || confirmResetInput.value !== newResetInput.value) {
        confirmResetInput.setCustomValidity("Passwords do not match.");
      } else {
        confirmResetInput.setCustomValidity("");
      }
    };
    newResetInput.addEventListener("input", syncPasswordMatch);
    confirmResetInput.addEventListener("input", syncPasswordMatch);
    confirmResetInput.closest("form")?.addEventListener("submit", syncPasswordMatch, true);
  }

  const recoveryTabs = [...document.querySelectorAll("[data-recovery-tab]")];
  const recoveryPanels = [...document.querySelectorAll("[data-recovery-panel]")];
  if (recoveryTabs.length && recoveryPanels.length) {
    const activateRecoveryTab = (targetMode) => {
      recoveryTabs.forEach((tab) => {
        const isActive = tab.dataset.recoveryTab === targetMode;
        tab.classList.toggle("is-active", isActive);
        tab.setAttribute("aria-selected", String(isActive));
      });
      recoveryPanels.forEach((panel) => {
        panel.hidden = panel.dataset.recoveryPanel !== targetMode;
      });
    };
    recoveryTabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        activateRecoveryTab(tab.dataset.recoveryTab);
      });
    });
  }
})();
