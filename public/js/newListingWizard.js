(() => {
  const form = document.getElementById("newListingWizardForm");
  if (!form) return;

  const STEP_LABELS = ["Basics", "Location", "Photos", "Price", "Publish"];
  const TOTAL_STEPS = STEP_LABELS.length;
  const steps = Array.from(form.querySelectorAll(".sp-wizard-step[data-wizard-step]"));
  const pills = Array.from(document.querySelectorAll("[data-wizard-pill]"));
  const counterEl = document.getElementById("wizardStepCounter");
  const nameEl = document.getElementById("wizardStepName");
  const progressFill = document.getElementById("wizardProgressFill");
  const progressTrack = document.getElementById("wizardProgressTrack");
  const backBtn = document.getElementById("wizardBackBtn");
  const nextBtn = document.getElementById("wizardNextBtn");
  const publishBtn = document.getElementById("wizardPublishBtn");
  const photoGalleryError = document.getElementById("photoGalleryError");
  const contactDisclosure = document.getElementById("wizardContactDisclosure");

  let currentStep = 1;

  function validateStep(stepNumber) {
    const stepEl = form.querySelector(`.sp-wizard-step[data-wizard-step="${stepNumber}"]`);
    if (!stepEl) return true;

    let stepValid = true;
    let firstInvalid = null;

    if (stepNumber === 3) {
      const count =
        typeof window.staypointWizardPhotoCount === "function"
          ? window.staypointWizardPhotoCount()
          : (document.getElementById("listing-images")?.files?.length || 0);
      if (count < 1 || count > 8) {
        if (photoGalleryError) photoGalleryError.hidden = false;
        stepValid = false;
        firstInvalid = document.getElementById("listing-images");
      } else if (photoGalleryError) {
        photoGalleryError.hidden = true;
      }
      if (!stepValid) {
        firstInvalid?.focus?.();
      }
      return stepValid;
    }

    const fields = Array.from(
      stepEl.querySelectorAll("input, select, textarea"),
    ).filter((el) => el.type !== "hidden" && !el.disabled);

    for (const field of fields) {
      if (typeof field.checkValidity === "function" && !field.checkValidity()) {
        stepValid = false;
        if (!firstInvalid) firstInvalid = field;
      }
    }

    if (!stepValid) {
      stepEl.classList.add("was-validated");
      if (stepNumber === 5 && firstInvalid && contactDisclosure?.contains(firstInvalid)) {
        contactDisclosure.open = true;
      }
      firstInvalid?.focus?.();
    } else {
      stepEl.classList.remove("was-validated");
    }

    return stepValid;
  }

  function showStep(stepNumber, { scroll = false } = {}) {
    const clamped = Math.max(1, Math.min(TOTAL_STEPS, stepNumber));
    currentStep = clamped;

    steps.forEach((stepEl) => {
      const num = Number(stepEl.getAttribute("data-wizard-step"));
      stepEl.hidden = num !== clamped;
    });

    pills.forEach((pill) => {
      const num = Number(pill.getAttribute("data-wizard-pill"));
      pill.classList.toggle("is-active", num === clamped);
      pill.classList.toggle("is-complete", num < clamped);
    });

    if (counterEl) counterEl.textContent = `Step ${clamped} of ${TOTAL_STEPS}`;
    if (nameEl) nameEl.textContent = STEP_LABELS[clamped - 1] || "";
    if (progressFill) progressFill.style.width = `${(clamped / TOTAL_STEPS) * 100}%`;
    if (progressTrack) progressTrack.setAttribute("aria-valuenow", String(clamped));

    if (backBtn) backBtn.hidden = clamped === 1;
    if (nextBtn) nextBtn.hidden = clamped === TOTAL_STEPS;
    if (publishBtn) publishBtn.hidden = clamped !== TOTAL_STEPS;

    if (typeof CustomEvent === "function") {
      window.dispatchEvent(
        new CustomEvent("staypoint:wizard-step-change", {
          detail: { step: clamped },
        }),
      );
    }

    if (scroll) {
      const card = form.closest(".sp-wizard-card");
      card?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
  }

  nextBtn?.addEventListener("click", () => {
    if (!validateStep(currentStep)) return;
    showStep(currentStep + 1, { scroll: true });
  });

  backBtn?.addEventListener("click", () => {
    if (currentStep <= 1) return;
    showStep(currentStep - 1, { scroll: true });
  });

  pills.forEach((pill) => {
    pill.addEventListener("click", () => {
      const target = Number(pill.getAttribute("data-wizard-pill"));
      if (!Number.isInteger(target) || target === currentStep) return;
      if (target < currentStep) {
        showStep(target, { scroll: true });
        return;
      }
      for (let s = currentStep; s < target; s += 1) {
        if (!validateStep(s)) {
          showStep(s, { scroll: true });
          return;
        }
      }
      showStep(target, { scroll: true });
    });
  });

  form.addEventListener(
    "submit",
    (event) => {
      for (let s = 1; s <= TOTAL_STEPS; s += 1) {
        if (!validateStep(s)) {
          event.preventDefault();
          event.stopPropagation();
          showStep(s, { scroll: true });
          return;
        }
      }
    },
    true,
  );

  showStep(1);
})();
