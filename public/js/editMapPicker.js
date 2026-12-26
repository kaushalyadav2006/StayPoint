(() => {
  const HOST_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const HOST_PHONE_REGEX = /^\d{10}$/;

  const hostEmailInput = document.getElementById("hostEmail");
  const hostPhoneInput = document.getElementById("hostPhone");
  const listingForm =
    document.querySelector(".edit-listing-form") ||
    document.querySelector(".new-listing-form");

  function validateHostEmail() {
    if (!hostEmailInput) return true;
    const value = hostEmailInput.value.trim();
    if (!value) {
      hostEmailInput.setCustomValidity("");
      return true;
    }
    if (!HOST_EMAIL_REGEX.test(value)) {
      hostEmailInput.setCustomValidity(
        "Please enter a valid owner email address (e.g. name@example.com).",
      );
      return false;
    }
    hostEmailInput.setCustomValidity("");
    return true;
  }

  function sanitizeAndValidateHostPhone() {
    if (!hostPhoneInput) return true;
    const digitsOnly = hostPhoneInput.value.replace(/\D/g, "").slice(0, 10);
    if (hostPhoneInput.value !== digitsOnly) {
      hostPhoneInput.value = digitsOnly;
    }
    if (!digitsOnly) {
      hostPhoneInput.setCustomValidity("");
      return true;
    }
    if (!HOST_PHONE_REGEX.test(digitsOnly)) {
      hostPhoneInput.setCustomValidity(
        "Owner contact number must be exactly 10 digits.",
      );
      return false;
    }
    hostPhoneInput.setCustomValidity("");
    return true;
  }

  if (hostEmailInput) {
    hostEmailInput.addEventListener("input", validateHostEmail);
    hostEmailInput.addEventListener("blur", () => {
      hostEmailInput.value = hostEmailInput.value.trim();
      validateHostEmail();
    });
    validateHostEmail();
  }

  if (hostPhoneInput) {
    hostPhoneInput.addEventListener("input", sanitizeAndValidateHostPhone);
    hostPhoneInput.addEventListener("blur", sanitizeAndValidateHostPhone);
    sanitizeAndValidateHostPhone();
  }

  if (listingForm) {
    listingForm.addEventListener(
      "submit",
      (event) => {
        const emailValid = validateHostEmail();
        const phoneValid = sanitizeAndValidateHostPhone();
        if (!emailValid || !phoneValid) {
          event.preventDefault();
          event.stopPropagation();
          listingForm.classList.add("was-validated");
        }
      },
      true,
    );
  }

  const mapContainer = document.getElementById("editLocationMap");
  if (!mapContainer) return;

  const lngInput = document.getElementById("listingLng");
  const latInput = document.getElementById("listingLat");
  const pinnedInput = document.getElementById("coordsPinnedInput");
  const coordsDisplay = document.getElementById("mapCoordsDisplay");
  const pickerStatus = document.getElementById("mapPickerStatus");
  const findOnMapBtn = document.getElementById("geocodeAddressBtn");
  const useCurrentLocationBtn = document.getElementById("useCurrentLocationBtn");
  const fillFromPinBtn = document.getElementById("reverseGeocodePinBtn");
  const resetPinBtn = document.getElementById("resetMapPinBtn");
  const searchResultsEl = document.getElementById("mapSearchResults");
  const locationInput = document.getElementById("location");
  const countryInput = document.getElementById("country");

  const mapToken = (mapContainer.dataset.mapToken || "").trim();
  const hasSavedCoords = mapContainer.dataset.hasSavedCoords === "true";
  const parsedInitialLng = Number(mapContainer.dataset.lng);
  const parsedInitialLat = Number(mapContainer.dataset.lat);
  const parsedInitialZoom = Number(mapContainer.dataset.zoom);
  const initialLng = Number.isFinite(parsedInitialLng) ? parsedInitialLng : 77.209;
  const initialLat = Number.isFinite(parsedInitialLat) ? parsedInitialLat : 28.6139;
  const initialZoom = Number.isFinite(parsedInitialZoom)
    ? Math.min(20, Math.max(1, parsedInitialZoom))
    : 11;

  function resolveCountryIso2(rawValue) {
    if (typeof window.staypointResolveCountryCode === "function") {
      return window.staypointResolveCountryCode(rawValue) || "";
    }
    const norm = String(rawValue || "").trim().toLowerCase();
    if (!norm) return "";
    if (norm === "india" || norm === "bharat" || norm === "in") return "IN";
    if (/^[a-z]{2}$/.test(norm)) return norm.toUpperCase();
    return "";
  }

  function setStatus(message, isError = false) {
    if (!pickerStatus) return;
    pickerStatus.textContent = message || "";
    pickerStatus.classList.toggle("is-error", Boolean(isError));
  }

  function updateCoordsDisplay(lng, lat, isPinnedOrSaved = true) {
    if (!coordsDisplay) return;
    if (!isPinnedOrSaved) {
      coordsDisplay.textContent = "Pin not set yet";
      return;
    }
    coordsDisplay.textContent = `Lat ${lat.toFixed(5)}, Lng ${lng.toFixed(5)}`;
  }

  function applyCoordinates(lng, lat, { markPinned = true } = {}) {
    const cleanLng = Number(lng.toFixed(6));
    const cleanLat = Number(lat.toFixed(6));
    if (lngInput) lngInput.value = String(cleanLng);
    if (latInput) latInput.value = String(cleanLat);
    if (pinnedInput) pinnedInput.value = markPinned ? "true" : "false";
    updateCoordsDisplay(cleanLng, cleanLat, markPinned || hasSavedCoords);
    if (markPinned) {
      mapContainer.classList.remove("is-pin-error");
    }
  }

  updateCoordsDisplay(initialLng, initialLat, hasSavedCoords || pinnedInput?.value === "true");
  mapContainer.dataset.centerLng = String(initialLng);
  mapContainer.dataset.centerLat = String(initialLat);

  window.staypointValidateMapPinStep = () => {
    const confirmed = hasSavedCoords || pinnedInput?.value === "true";
    if (confirmed) {
      mapContainer.classList.remove("is-pin-error");
      return true;
    }
    mapContainer.classList.add("is-pin-error");
    setStatus(
      "Please click the map or drag the pin to set your listing's exact location before continuing.",
      true,
    );
    mapContainer.scrollIntoView({ behavior: "smooth", block: "center" });
    return false;
  };

  if (typeof mapboxgl === "undefined" || !mapToken) {
    setStatus(
      "Map preview unavailable. Map pin coordinates are required to save a listing.",
      !hasSavedCoords,
    );
    return;
  }

  mapboxgl.accessToken = mapToken;
  const map = new mapboxgl.Map({
    container: mapContainer,
    style: "mapbox://styles/mapbox/streets-v12",
    center: [initialLng, initialLat],
    zoom: initialZoom,
  });
  map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), "top-right");

  function syncCenterDataset(lng, lat) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    mapContainer.dataset.centerLng = String(Number(lng.toFixed(6)));
    mapContainer.dataset.centerLat = String(Number(lat.toFixed(6)));
  }

  map.on("moveend", () => {
    const center = map.getCenter();
    syncCenterDataset(center.lng, center.lat);
  });

  // Match the show page: keep page scrolling natural until the user clicks the map.
  const setMapZoomEnabled = (enabled) => {
    if (enabled) {
      map.scrollZoom.enable();
      mapContainer.classList.remove("map-scroll-locked");
    } else {
      map.scrollZoom.disable();
      mapContainer.classList.add("map-scroll-locked");
    }
  };

  setMapZoomEnabled(false);
  map.on("load", () => map.resize());
  window.addEventListener("staypoint:wizard-step-change", (event) => {
    if (event?.detail?.step === 2) {
      requestAnimationFrame(() => map.resize());
    }
  });
  mapContainer.addEventListener("click", () => setMapZoomEnabled(true));
  document.addEventListener("pointerdown", (event) => {
    if (!mapContainer.contains(event.target)) setMapZoomEnabled(false);
  });
  window.addEventListener("scroll", () => setMapZoomEnabled(false), { passive: true });

  const markerElement = document.createElement("div");
  markerElement.className = "staypoint-map-pin edit-map-draggable-pin";
  if (!hasSavedCoords && pinnedInput?.value !== "true") {
    markerElement.classList.add("is-unpinned");
  }
  markerElement.innerHTML = '<i class="fa-solid fa-house-chimney"></i>';
  markerElement.setAttribute("aria-label", "Drag pin to update stay location");

  const marker = new mapboxgl.Marker({
    element: markerElement,
    anchor: "bottom",
    draggable: true,
  })
    .setLngLat([initialLng, initialLat])
    .addTo(map);

  function movePin(lng, lat, { markPinned = true, fly = false } = {}) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    marker.setLngLat([lng, lat]);
    markerElement.classList.toggle("is-unpinned", !hasSavedCoords && !markPinned);
    applyCoordinates(lng, lat, { markPinned });
    if (fly) {
      syncCenterDataset(lng, lat);
      map.flyTo({
        center: [lng, lat],
        zoom: Math.max(map.getZoom(), 14),
        essential: true,
      });
    }
  }

  function centreMapOnly(lng, lat, label = "") {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    syncCenterDataset(lng, lat);
    map.flyTo({
      center: [lng, lat],
      zoom: Math.max(map.getZoom(), 14),
      essential: true,
    });
    const placeText = label ? ` near "${label}"` : "";
    setStatus(
      `Map centred${placeText}. Click the map or drag the pin to confirm exact coordinates.`,
    );
  }

  function clearSearchResults() {
    if (!searchResultsEl) return;
    searchResultsEl.innerHTML = "";
    searchResultsEl.hidden = true;
  }

  function renderSearchResults(features, query) {
    if (!searchResultsEl) return;
    searchResultsEl.innerHTML = "";

    const header = document.createElement("div");
    header.className = "edit-map-results-header";

    const title = document.createElement("span");
    title.textContent = features.length
      ? `Select a match to centre the map (${features.length} found):`
      : `No matches found for "${query}"`;

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "edit-map-results-close";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", clearSearchResults);

    header.appendChild(title);
    header.appendChild(closeBtn);
    searchResultsEl.appendChild(header);

    if (!features.length) {
      const emptyBox = document.createElement("div");
      emptyBox.className = "edit-map-results-empty";
      emptyBox.textContent =
        "No matching place found. Zoom the map to your area and click or drag the pin manually.";
      searchResultsEl.appendChild(emptyBox);
      searchResultsEl.hidden = false;
      return;
    }

    const list = document.createElement("div");
    list.className = "edit-map-results-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Map search results");

    features.slice(0, 5).forEach((feature) => {
      const center = feature?.center;
      if (!Array.isArray(center) || center.length !== 2) return;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "edit-map-result-item";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", "false");

      const topRow = document.createElement("span");
      topRow.className = "edit-map-result-top";

      const nameEl = document.createElement("strong");
      nameEl.textContent = feature.text || feature.place_name || "Location";

      const typeLabel = Array.isArray(feature.place_type)
        ? feature.place_type[0] || ""
        : "";
      topRow.appendChild(nameEl);
      if (typeLabel) {
        const badge = document.createElement("span");
        badge.className = "edit-map-result-type";
        badge.textContent = typeLabel;
        topRow.appendChild(badge);
      }

      const subEl = document.createElement("small");
      subEl.className = "edit-map-result-sub";
      subEl.textContent = feature.place_name || "";

      btn.appendChild(topRow);
      if (subEl.textContent) btn.appendChild(subEl);

      btn.addEventListener("click", () => {
        list.querySelectorAll(".edit-map-result-item").forEach((el) => {
          el.classList.remove("is-selected");
          el.setAttribute("aria-selected", "false");
        });
        btn.classList.add("is-selected");
        btn.setAttribute("aria-selected", "true");
        // Only centre the map; the host must still click or drag the pin to save its position.
        centreMapOnly(center[0], center[1], feature.place_name || feature.text || "");
      });

      list.appendChild(btn);
    });

    searchResultsEl.appendChild(list);
    searchResultsEl.hidden = false;
  }

  marker.on("dragend", () => {
    const { lng, lat } = marker.getLngLat();
    markerElement.classList.remove("is-unpinned");
    applyCoordinates(lng, lat, { markPinned: true });
    setStatus("Pin position set. Your typed location text is kept unchanged.");
  });

  map.on("click", (event) => {
    const { lng, lat } = event.lngLat;
    movePin(lng, lat, { markPinned: true });
    setStatus("Pin placed at clicked spot. Drag to fine-tune if needed.");
  });

  async function searchLocationsAndList(query) {
    const cleanQuery = String(query || "").trim();
    if (!cleanQuery) {
      clearSearchResults();
      setStatus("Enter a location first to search on the map.", true);
      return;
    }
    setStatus("Searching matching places on Geocoding v5...");
    try {
      const mapCenter = map.getCenter();
      const params = new URLSearchParams({
        limit: "5",
        proximity: `${mapCenter.lng.toFixed(6)},${mapCenter.lat.toFixed(6)}`,
        access_token: mapToken,
      });
      const countryCode = resolveCountryIso2(countryInput?.value || "");
      if (countryCode) {
        params.set("country", countryCode.toLowerCase());
      }
      const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(cleanQuery)}.json?${params.toString()}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error("Geocoding failed");
      const data = await res.json();
      const features = Array.isArray(data?.features) ? data.features.slice(0, 5) : [];
      renderSearchResults(features, cleanQuery);
      if (!features.length) {
        setStatus(
          "No matching place found. Zoom the map and click or drag the pin manually.",
          true,
        );
        return;
      }
      setStatus(
        `Showing ${features.length} ${features.length === 1 ? "result" : "results"}. Select one to centre the map, then click or drag the pin.`,
      );
    } catch {
      clearSearchResults();
      setStatus("Unable to reach map geocoding service right now. Drop the pin manually.", true);
    }
  }

  if (findOnMapBtn) {
    findOnMapBtn.addEventListener("click", () => {
      const query = [locationInput?.value, countryInput?.value]
        .map((v) => String(v || "").trim())
        .filter(Boolean)
        .join(", ");
      searchLocationsAndList(query);
    });
  }

  if (useCurrentLocationBtn) {
    useCurrentLocationBtn.addEventListener("click", () => {
      if (!navigator.geolocation) {
        setStatus("Your browser does not support current location. Move the pin manually.", true);
        return;
      }

      useCurrentLocationBtn.disabled = true;
      setStatus("Getting your current location...");
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          useCurrentLocationBtn.disabled = false;
          if (!Number.isFinite(coords.longitude) || !Number.isFinite(coords.latitude)) {
            setStatus("Your browser returned an invalid location. Move the pin manually.", true);
            return;
          }

          clearSearchResults();
          movePin(coords.longitude, coords.latitude, { markPinned: true, fly: true });
          setStatus(
            "Current location pinned. Click the map or drag the pin to fine-tune (typed address kept).",
          );
        },
        (error) => {
          useCurrentLocationBtn.disabled = false;
          const message =
            error.code === error.PERMISSION_DENIED
              ? "Location access was denied. Allow it in your browser settings and try again."
              : error.code === error.POSITION_UNAVAILABLE
                ? "Your current location is unavailable. Move the pin manually or try again."
                : error.code === error.TIMEOUT
                  ? "Finding your location timed out. Try again or move the pin manually."
                  : "Unable to get your current location. Move the pin manually.";
          setStatus(message, true);
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
      );
    });
  }

  if (fillFromPinBtn) {
    fillFromPinBtn.addEventListener("click", async () => {
      const { lng, lat } = marker.getLngLat();
      setStatus("Reading address for pinned coordinates...");
      try {
        const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${lng},${lat}.json?types=place,locality,neighborhood,address&limit=1&access_token=${encodeURIComponent(mapToken)}`;
        const res = await fetch(url);
        if (!res.ok) throw new Error("Reverse geocoding failed");
        const data = await res.json();
        const feature = data?.features?.[0];
        if (!feature) {
          setStatus("No street/city label found at that pin — coordinates will still save!", false);
          return;
        }
        const ctx = Array.isArray(feature.context) ? feature.context : [];
        const region = ctx.find((c) => c.id?.startsWith("region."))?.text || "";
        const placeText =
          ctx.find((c) => c.id?.startsWith("place."))?.text || feature.text || "";
        const countryText =
          ctx.find((c) => c.id?.startsWith("country."))?.text || "";
        const nextLocationText = [placeText, region && region !== placeText ? region : ""]
          .filter(Boolean)
          .join(", ");
        const filled = [];
        if (locationInput && !locationInput.value.trim() && nextLocationText) {
          locationInput.value = nextLocationText;
          locationInput.dataset.suppressSuggest = "1";
          locationInput.dispatchEvent(new Event("input", { bubbles: true }));
          filled.push("location");
        }
        if (countryInput && !countryInput.value.trim() && countryText) {
          countryInput.value = countryText;
          countryInput.dataset.suppressSuggest = "1";
          countryInput.dispatchEvent(new Event("input", { bubbles: true }));
          filled.push("country");
        }
        if (filled.length) {
          setStatus(`Filled blank ${filled.join(" & ")} from pin (${nextLocationText || feature.place_name}).`);
        } else {
          setStatus(
            `Pin area: ${nextLocationText || feature.place_name}. Kept your typed location and country.`,
          );
        }
      } catch {
        setStatus("Could not read address for the pinned spot right now.", true);
      }
    });
  }

  if (resetPinBtn) {
    resetPinBtn.addEventListener("click", () => {
      clearSearchResults();
      movePin(initialLng, initialLat, { markPinned: false });
      syncCenterDataset(initialLng, initialLat);
      map.flyTo({
        center: [initialLng, initialLat],
        zoom: initialZoom,
        essential: true,
      });
      setStatus(
        hasSavedCoords
          ? "Pin reset to saved coordinates."
          : "Map reset. Click the map or drag the pin to set your location.",
      );
    });
  }

  locationInput?.addEventListener("staypoint:suggest-select", (event) => {
    const detail = event.detail || {};
    clearSearchResults();
    if (Array.isArray(detail.coordinates) && detail.coordinates.length === 2) {
      centreMapOnly(detail.coordinates[0], detail.coordinates[1], detail.value || "");
      return;
    }
    const query = [detail.value, detail.country || countryInput?.value]
      .filter(Boolean)
      .join(", ");
    if (query) searchLocationsAndList(query);
  });
})();
