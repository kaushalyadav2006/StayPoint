(() => {
  const mapContainer = document.getElementById("map");
  if (!mapContainer) return;

  const coords = Array.isArray(listing?.geometry?.coordinates)
    ? listing.geometry.coordinates
    : [];
  const lng = Number(coords[0]);
  const lat = Number(coords[1]);
  const hasValidCoords =
    coords.length === 2 &&
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lng >= -180 &&
    lng <= 180 &&
    lat >= -90 &&
    lat <= 90;

  if (typeof mapboxgl === "undefined" || !mapToken || !hasValidCoords) {
    const fallback = document.createElement("div");
    fallback.className = "map-location-popup";
    const strong = document.createElement("strong");
    strong.textContent = listing?.location || "Location preview unavailable";
    const note = document.createElement("span");
    note.className = "map-popup-note";
    note.textContent = "Exact location will be provided after booking";
    fallback.append(strong, document.createElement("br"), note);
    mapContainer.replaceChildren(fallback);
    return;
  }

  mapboxgl.accessToken = mapToken;
  const map = new mapboxgl.Map({
    container: "map",
    style: "mapbox://styles/mapbox/streets-v12",
    projection: "globe",
    zoom: 8,
    center: [lng, lat],
  });

  // Keep page scrolling natural until the user intentionally activates the map.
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
  mapContainer.addEventListener("click", () => setMapZoomEnabled(true));
  document.addEventListener("pointerdown", (event) => {
    if (!mapContainer.contains(event.target)) setMapZoomEnabled(false);
  });
  window.addEventListener("scroll", () => setMapZoomEnabled(false), { passive: true });

  // Create a branded StayPoint marker and XSS-safe DOM popup.
  const markerElement = document.createElement("div");
  markerElement.className = "staypoint-map-pin";
  const pinIcon = document.createElement("i");
  pinIcon.className = "fa-solid fa-house-chimney";
  pinIcon.setAttribute("aria-hidden", "true");
  markerElement.append(pinIcon);
  markerElement.setAttribute("aria-label", `Location: ${String(listing?.location || "StayPoint")}`);

  const popupRoot = document.createElement("div");
  popupRoot.className = "map-location-popup";

  const kicker = document.createElement("span");
  kicker.className = "map-popup-kicker";
  const kickerIcon = document.createElement("i");
  kickerIcon.className = "fa-solid fa-location-dot";
  kickerIcon.setAttribute("aria-hidden", "true");
  kicker.append(kickerIcon, document.createTextNode(" StayPoint location"));

  const titleEl = document.createElement("strong");
  titleEl.textContent = String(listing?.location || "StayPoint stay");

  const noteEl = document.createElement("span");
  noteEl.className = "map-popup-note";
  noteEl.textContent = "Exact location will be provided after booking";

  popupRoot.append(kicker, titleEl, noteEl);

  new mapboxgl.Marker({ element: markerElement, anchor: "bottom" })
    .setLngLat([lng, lat])
    .setPopup(new mapboxgl.Popup({ offset: 30 }).setDOMContent(popupRoot))
    .addTo(map);
})();
