mapboxgl.accessToken = mapToken;
const map = new mapboxgl.Map({
  container: "map",
  style: "mapbox://styles/mapbox/streets-v12",
  // style: "mapbox://styles/mapbox/standard",
  // style: "mapbox://styles/mapbox/satellite-streets-v12",
  projection: "globe",
  zoom: 8, // increase zoom for city view
  center: listing.geometry.coordinates, // [ longitude , latitude ] // New Delhi
});

// Keep page scrolling natural until the user intentionally activates the map.
const mapContainer = document.getElementById("map");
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

// Create a branded StayPoint marker and location popup.
const markerElement = document.createElement("div");
markerElement.className = "staypoint-map-pin";
markerElement.innerHTML = '<i class="fa-solid fa-house-chimney"></i>';
markerElement.setAttribute("aria-label", `Location: ${listing.location}`);

const marker1 = new mapboxgl.Marker({ element: markerElement, anchor: "bottom" })
  .setLngLat(listing.geometry.coordinates) //listing.geometry.coordinates
  .setPopup(new mapboxgl.Popup({ offset: 30 })
  .setHTML(`<div class="map-location-popup"><span class="map-popup-kicker"><i class="fa-solid fa-location-dot"></i> StayPoint location</span><strong>${listing.location}</strong><span class="map-popup-note">Exact location will be provided after booking</span></div>`))
  .addTo(map);
