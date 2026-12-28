(() => {
  const triggerBtn = document.getElementById("mobileSearchTrigger");
  const modal = document.getElementById("mobileFullSearchModal");
  const mobileForm = document.getElementById("mobileSearchForm");
  const closeBtn = document.getElementById("mobileSearchCloseBtn");
  const mobileWhere = document.getElementById("mobileWhereInput");
  const whereSummaryEl = document.querySelector("[data-mobile-where-summary]");
  const nearbyBtn = document.getElementById("mobileNearbyBtn");
  const nearbyStatus = document.getElementById("mobileNearbyStatus");
  const clearAllBtn = document.getElementById("mobileClearAllBtn");
  const nextStepBtn = document.getElementById("mobileNextStepBtn");
  const searchSubmitBtn = document.getElementById("mobileSearchSubmitBtn");
  const accCards = Array.from(document.querySelectorAll("[data-mobile-acc]"));
  const destRows = Array.from(document.querySelectorAll("[data-mobile-dest]"));
  let currentStep = "where";
  let modalHistoryPushed = false;

  const openAccordion = (name) => {
    currentStep = name;
    accCards.forEach((card) => {
      const isTarget = card.getAttribute("data-mobile-acc") === name;
      card.classList.toggle("is-open", isTarget);
      const trigger = card.querySelector("[data-mobile-acc-trigger]");
      if (trigger) trigger.setAttribute("aria-expanded", String(isTarget));
    });
    const isFinalStep = name === "who";
    if (nextStepBtn) nextStepBtn.hidden = isFinalStep;
    if (searchSubmitBtn) searchSubmitBtn.hidden = !isFinalStep;
  };

  const syncMobileWhereSummary = () => {
    if (!whereSummaryEl || !mobileWhere) return;
    const val = mobileWhere.value.trim();
    whereSummaryEl.textContent = val || "I'm flexible";
  };

  const filterSuggestedDestinations = () => {
    const needle = (mobileWhere?.value || "").trim().toLowerCase();
    destRows.forEach((row) => {
      if (!needle) {
        row.hidden = false;
        return;
      }
      const hay = row.getAttribute("data-dest-search") || "";
      row.hidden = !hay.includes(needle);
    });
  };

  if (triggerBtn && modal) {
    let closeAnimTimer = null;
    const finalizeModalClose = ({ fromPopstate = false } = {}) => {
      modal.classList.remove("is-closing");
      modal.hidden = true;
      triggerBtn.setAttribute("aria-expanded", "false");
      document.documentElement.classList.remove("m-modal-open");
      if (
        modalHistoryPushed &&
        !fromPopstate &&
        window.history?.state?.spMobileSearch
      ) {
        modalHistoryPushed = false;
        window.history.back();
      } else {
        modalHistoryPushed = false;
      }
      triggerBtn.focus();
    };

    const closeModal = ({ fromPopstate = false, immediate = false } = {}) => {
      if (modal.hidden) return;
      if (closeAnimTimer) {
        clearTimeout(closeAnimTimer);
        closeAnimTimer = null;
      }
      if (immediate) {
        finalizeModalClose({ fromPopstate });
        return;
      }
      modal.classList.add("is-closing");
      closeAnimTimer = setTimeout(() => {
        closeAnimTimer = null;
        finalizeModalClose({ fromPopstate });
      }, 350);
    };

    const openModal = () => {
      if (closeAnimTimer) {
        clearTimeout(closeAnimTimer);
        closeAnimTimer = null;
      }
      modal.classList.remove("is-closing");
      modal.hidden = false;
      triggerBtn.setAttribute("aria-expanded", "true");
      document.documentElement.classList.add("m-modal-open");
      openAccordion("where");
      syncMobileWhereSummary();
      filterSuggestedDestinations();
      if (window.history?.pushState) {
        window.history.pushState({ spMobileSearch: true }, "");
        modalHistoryPushed = true;
      }
      mobileWhere?.focus();
    };

    triggerBtn.addEventListener("click", openModal);
    closeBtn?.addEventListener("click", () => closeModal());
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !modal.hidden) {
        closeModal();
      }
    });
    window.addEventListener("popstate", () => {
      if (!modal.hidden) {
        closeModal({ fromPopstate: true });
      } else {
        modalHistoryPushed = false;
      }
    });

    document.querySelectorAll("[data-mobile-acc-trigger]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const name = btn.getAttribute("data-mobile-acc-trigger");
        if (name) {
          openAccordion(name);
          if (name === "where") mobileWhere?.focus();
        }
      });
    });

    mobileWhere?.addEventListener("input", () => {
      syncMobileWhereSummary();
      filterSuggestedDestinations();
    });

    mobileWhere?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        openAccordion("when");
      }
    });

    destRows.forEach((row) => {
      row.addEventListener("click", () => {
        const city = row.getAttribute("data-mobile-dest") || "";
        if (mobileWhere) {
          mobileWhere.value = city;
          mobileWhere.dispatchEvent(new Event("input", { bubbles: true }));
        }
        if (nearbyStatus) nearbyStatus.hidden = true;
        syncMobileWhereSummary();
        openAccordion("when");
      });
    });

    const haversineKm = (lat1, lng1, lat2, lng2) => {
      const rad = Math.PI / 180;
      const dLat = (lat2 - lat1) * rad;
      const dLng = (lng2 - lng1) * rad;
      const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
      return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    };

    nearbyBtn?.addEventListener("click", () => {
      if (!navigator.geolocation) {
        if (nearbyStatus) {
          nearbyStatus.textContent =
            "Location is not supported here. Type a city or pick below.";
          nearbyStatus.hidden = false;
        }
        return;
      }
      if (nearbyStatus) {
        nearbyStatus.textContent = "Checking your location...";
        nearbyStatus.hidden = false;
      }
      nearbyBtn.disabled = true;
      navigator.geolocation.getCurrentPosition(
        async ({ coords }) => {
          nearbyBtn.disabled = false;
          let resolvedCity = "";
          const mapToken = modal.getAttribute("data-map-token") || "";
          if (mapToken) {
            try {
              const res = await fetch(
                `https://api.mapbox.com/geocoding/v5/mapbox.places/${coords.longitude},${coords.latitude}.json?types=place,locality&limit=1&access_token=${encodeURIComponent(mapToken)}`,
              );
              if (res.ok) {
                const payload = await res.json();
                resolvedCity = payload?.features?.[0]?.text || "";
              }
            } catch {
              // Fall through to DB coordinates match
            }
          }
          if (!resolvedCity) {
            let bestCity = "";
            let bestDist = Infinity;
            destRows.forEach((row) => {
              const lat = Number(row.getAttribute("data-lat"));
              const lng = Number(row.getAttribute("data-lng"));
              if (Number.isFinite(lat) && Number.isFinite(lng)) {
                const d = haversineKm(
                  coords.latitude,
                  coords.longitude,
                  lat,
                  lng,
                );
                if (d < bestDist) {
                  bestDist = d;
                  bestCity = row.getAttribute("data-mobile-dest") || "";
                }
              }
            });
            resolvedCity = bestCity;
          }
          if (resolvedCity && mobileWhere) {
            mobileWhere.value = resolvedCity;
            mobileWhere.dispatchEvent(new Event("input", { bubbles: true }));
            syncMobileWhereSummary();
            if (nearbyStatus) nearbyStatus.hidden = true;
            openAccordion("when");
          } else if (nearbyStatus) {
            nearbyStatus.textContent =
              "No nearby stays found. Choose a city below or type one.";
            nearbyStatus.hidden = false;
          }
        },
        () => {
          nearbyBtn.disabled = false;
          if (nearbyStatus) {
            nearbyStatus.textContent =
              "Location access declined. Type a city or pick below.";
            nearbyStatus.hidden = false;
          }
        },
        { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
      );
    });

    clearAllBtn?.addEventListener("click", () => {
      mobileForm?.dispatchEvent(new CustomEvent("staypoint:clear-all"));
      if (nearbyStatus) nearbyStatus.hidden = true;
      syncMobileWhereSummary();
      filterSuggestedDestinations();
      openAccordion("where");
    });

    nextStepBtn?.addEventListener("click", () => {
      if (currentStep === "where") {
        openAccordion("when");
      } else if (currentStep === "when") {
        openAccordion("who");
      }
    });

    mobileForm?.addEventListener("submit", () => {
      modalHistoryPushed = false;
    });
  }

  // Sync mobile header theme button with global #themeToggle across all pages
  const mobileThemeBtn = document.querySelector("[data-mobile-theme-trigger]");
  const globalThemeBtn = document.getElementById("themeToggle");
  if (mobileThemeBtn && globalThemeBtn) {
    const syncMobileThemeIcon = () => {
      const isDark = document.documentElement.classList.contains("dark-mode");
      const icon = mobileThemeBtn.querySelector("i");
      if (icon) {
        icon.classList.toggle("fa-moon", !isDark);
        icon.classList.toggle("fa-sun", isDark);
      }
      mobileThemeBtn.setAttribute(
        "aria-label",
        isDark ? "Switch to light mode" : "Switch to dark mode",
      );
    };
    syncMobileThemeIcon();
    mobileThemeBtn.addEventListener("click", () => {
      globalThemeBtn.click();
      setTimeout(syncMobileThemeIcon, 0);
    });
    globalThemeBtn.addEventListener("click", () => {
      setTimeout(syncMobileThemeIcon, 0);
    });
  }
})();
