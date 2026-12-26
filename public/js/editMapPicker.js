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
  const locationInput = document.getElementById("location");
  const countryInput = document.getElementById("country");

  const mapToken = (mapContainer.dataset.mapToken || "").trim();
  const parsedInitialLng = Number(mapContainer.dataset.lng);
  const parsedInitialLat = Number(mapContainer.dataset.lat);
  const parsedInitialZoom = Number(mapContainer.dataset.zoom);
  const initialLng = Number.isFinite(parsedInitialLng) ? parsedInitialLng : 77.209;
  const initialLat = Number.isFinite(parsedInitialLat) ? parsedInitialLat : 28.6139;
  const initialZoom = Number.isFinite(parsedInitialZoom)
    ? Math.min(20, Math.max(1, parsedInitialZoom))
    : 11;

  function setStatus(message, isError = false) {
    if (!pickerStatus) return;
    pickerStatus.textContent = message || "";
    pickerStatus.classList.toggle("is-error", Boolean(isError));
  }

  function updateCoordsDisplay(lng, lat) {
    if (coordsDisplay) {
      coordsDisplay.textContent = `Lat ${lat.toFixed(5)}, Lng ${lng.toFixed(5)}`;
    }
  }

  function applyCoordinates(lng, lat, { markPinned = true } = {}) {
    const cleanLng = Number(lng.toFixed(6));
    const cleanLat = Number(lat.toFixed(6));
    if (lngInput) lngInput.value = String(cleanLng);
    if (latInput) latInput.value = String(cleanLat);
    if (pinnedInput) pinnedInput.value = markPinned ? "true" : "false";
    updateCoordsDisplay(cleanLng, cleanLat);
  }

  updateCoordsDisplay(initialLng, initialLat);

  if (typeof mapboxgl === "undefined" || !mapToken) {
    setStatus(
      "Map preview unavailable offline. Updating Location and Country text will still geocode on Save.",
      false,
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
    applyCoordinates(lng, lat, { markPinned });
    if (fly) {
      map.flyTo({
        center: [lng, lat],
        zoom: Math.max(map.getZoom(), 12),
        essential: true,
      });
    }
  }

  marker.on("dragend", () => {
    const { lng, lat } = marker.getLngLat();
    applyCoordinates(lng, lat, { markPinned: true });
    setStatus("Pin updated. Click Save to apply this map location.");
  });

  map.on("click", (event) => {
    const { lng, lat } = event.lngLat;
    movePin(lng, lat, { markPinned: true });
    setStatus("Pin moved to clicked spot. Click Save to update.");
  });

  async function geocodeAddressAndMovePin(query) {
    const cleanQuery = String(query || "").trim();
    if (!cleanQuery) {
      setStatus("Enter a location or country first to search on the map.", true);
      return;
    }
    setStatus("Searching address on map...");
    try {
      const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(cleanQuery)}.json?limit=1&access_token=${encodeURIComponent(mapToken)}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error("Geocoding failed");
      const data = await res.json();
      const center = data?.features?.[0]?.center;
      if (!Array.isArray(center) || center.length !== 2) {
        setStatus("Could not find that exact address on the map. Drag the pin manually.", true);
        return;
      }
      movePin(center[0], center[1], { markPinned: true, fly: true });
      setStatus(`Map centered near "${data.features[0].place_name}". Drag pin to fine-tune.`);
    } catch {
      setStatus("Unable to reach map geocoding service right now.", true);
    }
  }

  if (findOnMapBtn) {
    findOnMapBtn.addEventListener("click", () => {
      const query = [locationInput?.value, countryInput?.value]
        .map((v) => String(v || "").trim())
        .filter(Boolean)
        .join(", ");
      geocodeAddressAndMovePin(query);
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

          movePin(coords.longitude, coords.latitude, { markPinned: true, fly: true });
          setStatus("Current location found. Looking up the address...");
          fillFromPinBtn?.click();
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
        if (locationInput && nextLocationText) {
          locationInput.value = nextLocationText;
          locationInput.dispatchEvent(new Event("input", { bubbles: true }));
        }
        if (countryInput && countryText) {
          countryInput.value = countryText;
          countryInput.dispatchEvent(new Event("input", { bubbles: true }));
        }
        setStatus(`Location updated from pin: ${nextLocationText || feature.place_name}.`);
      } catch {
        setStatus("Could not read address for the pinned spot right now.", true);
      }
    });
  }

  if (resetPinBtn) {
    resetPinBtn.addEventListener("click", () => {
      movePin(initialLng, initialLat, { markPinned: false });
      map.flyTo({
        center: [initialLng, initialLat],
        zoom: initialZoom,
        essential: true,
      });
      setStatus("Pin reset. Choose the listing location on the map.");
    });
  }

  locationInput?.addEventListener("staypoint:suggest-select", (event) => {
    const detail = event.detail || {};
    if (Array.isArray(detail.coordinates) && detail.coordinates.length === 2) {
      movePin(detail.coordinates[0], detail.coordinates[1], {
        markPinned: true,
        fly: true,
      });
      setStatus(`Map moved to "${detail.value}". Drag pin to adjust if needed.`);
      return;
    }
    const query = [detail.value, detail.country || countryInput?.value]
      .filter(Boolean)
      .join(", ");
    if (query) geocodeAddressAndMovePin(query);
  });
})();
