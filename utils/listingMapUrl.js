function getListingMapUrl(listing) {
  const coordinates = listing?.geometry?.coordinates;
  if (Array.isArray(coordinates) && coordinates.length === 2) {
    const longitude = Number(coordinates[0]);
    const latitude = Number(coordinates[1]);
    if (
      Number.isFinite(longitude) &&
      Number.isFinite(latitude) &&
      longitude >= -180 &&
      longitude <= 180 &&
      latitude >= -90 &&
      latitude <= 90
    ) {
      return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${latitude},${longitude}`)}`;
    }
  }

  const address = [listing?.location, listing?.country]
    .map((part) => String(part || "").trim())
    .filter(Boolean)
    .join(", ");
  return address
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`
    : null;
}

module.exports = getListingMapUrl;
