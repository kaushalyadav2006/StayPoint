const CATEGORY_ICON_MAP = {
  Beach: "fa-umbrella-beach",
  Mountains: "fa-mountain",
  "Iconic Cities": "fa-mountain-city",
  Camping: "fa-campground",
  Castles: "fa-fort-awesome",
  "Amazing Pools": "fa-person-swimming",
  Farms: "fa-tractor",
  Arctic: "fa-snowflake",
  Domes: "fa-igloo",
  Boats: "fa-sailboat",
  Rooms: "fa-bed",
  Trending: "fa-fire",
};

const CACHE_TTL_MS = 60 * 1000;
let cachedDestinations = [];
let cacheExpiresAt = 0;

/**
 * Aggregate up to 6 active city destinations from listing records for the mobile search overlay.
 */
function buildSuggestedDestinations(listings = []) {
  const cityDestMap = new Map();
  for (const doc of listings) {
    const rawLoc = String(doc?.location || "").trim();
    const rawCountry = String(doc?.country || "").trim();
    if (!rawLoc && !rawCountry) continue;
    const cityQuery = (rawLoc || rawCountry).split(",")[0].trim();
    if (!cityQuery) continue;
    const key = cityQuery.toLowerCase();
    const displayLabel =
      rawLoc &&
      rawCountry &&
      !rawLoc.toLowerCase().includes(rawCountry.toLowerCase())
        ? `${rawLoc}, ${rawCountry}`
        : rawLoc || rawCountry;
    if (!cityDestMap.has(key)) {
      const coords =
        Array.isArray(doc?.geometry?.coordinates) &&
        doc.geometry.coordinates.length === 2
          ? doc.geometry.coordinates
          : null;
      cityDestMap.set(key, {
        cityQuery,
        title: displayLabel,
        count: 0,
        categories: new Map(),
        coords,
      });
    }
    const entry = cityDestMap.get(key);
    entry.count += 1;
    if (doc?.category) {
      entry.categories.set(
        doc.category,
        (entry.categories.get(doc.category) || 0) + 1,
      );
    }
    if (
      !entry.coords &&
      Array.isArray(doc?.geometry?.coordinates) &&
      doc.geometry.coordinates.length === 2
    ) {
      entry.coords = doc.geometry.coordinates;
    }
  }

  return [...cityDestMap.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 6)
    .map((item) => {
      let topCat = "";
      let topCatCount = 0;
      for (const [catName, catCount] of item.categories.entries()) {
        if (catCount > topCatCount) {
          topCat = catName;
          topCatCount = catCount;
        }
      }
      return {
        cityQuery: item.cityQuery,
        title: item.title,
        subtitle: `${item.count} ${item.count === 1 ? "stay" : "stays"}${topCat ? ` \u00b7 ${topCat}` : ""}`,
        icon: CATEGORY_ICON_MAP[topCat] || "fa-location-dot",
        lat: item.coords ? item.coords[1] : null,
        lng: item.coords ? item.coords[0] : null,
      };
    });
}

/**
 * Return cached active city destinations for non-index pages without querying on every request.
 */
async function getCachedSuggestedDestinations(ListingModel) {
  const now = Date.now();
  if (now < cacheExpiresAt && cachedDestinations.length) {
    return cachedDestinations;
  }
  const docs = await ListingModel.find(
    { isArchived: { $ne: true } },
    { location: 1, country: 1, category: 1, geometry: 1 },
  ).lean();
  cachedDestinations = buildSuggestedDestinations(docs);
  cacheExpiresAt = now + CACHE_TTL_MS;
  return cachedDestinations;
}

module.exports = {
  buildSuggestedDestinations,
  getCachedSuggestedDestinations,
};
