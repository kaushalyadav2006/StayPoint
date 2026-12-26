const Listing = require("../models/listing");
const Booking = require("../models/booking");
const User = require("../models/user");
const mongoose = require("mongoose");
const mbxGeocoding = require("@mapbox/mapbox-sdk/services/geocoding");
const { cloudinary } = require("../cloudConfig.js");
const { isHostUser } = require("../middleware.js");
const {
  getListingAvailability,
  getUserUpcomingBookedRanges,
  getUserActiveBookingForListing,
  canGuestCancelBooking,
  getTodayUtc,
  resolveStayInterval,
  getListingIdsUnavailableForInterval,
} = require("./bookings.js");
const { priceQuote } = require("../utils/bookingPricing.js");
const { sanitizeReviewsForPublic } = require("../utils/privacy.js");
const mapToken = process.env.MAP_TOKEN;
const geocodingClient = mbxGeocoding({ accessToken: mapToken });

async function geocodeBestMatch({ location, country }) {
  const loc = (location || "").trim();
  const ctry = (country || "").trim();

  // Try both orders because some inputs resolve better as "Country, City"
  // (example: "Fiji, Nadi") than "City, Country".
  const queries = [
    [loc, ctry].filter(Boolean).join(", "),
    [ctry, loc].filter(Boolean).join(", "),
    loc,
  ].filter(Boolean);

  for (const query of queries) {
    const response = await geocodingClient
      .forwardGeocode({ query, limit: 5 })
      .send();
    const features = response?.body?.features || [];
    if (!features.length) continue;

    if (!ctry) return features[0];

    const ctryLower = ctry.toLowerCase();
    const matched =
      features.find((f) =>
        (f.place_name || "").toLowerCase().includes(ctryLower),
      ) || features[0];

    return matched;
  }
  return null;
}

function buildDefaultCategory(title, location) {
  const cleanTitle = (title || "").trim().replace(/\s+/g, " ");
  const cleanLocation = (location || "").trim().replace(/\s+/g, " ");
  return (
    [cleanTitle, cleanLocation].filter(Boolean).join(" · ").slice(0, 80) ||
    "Stay"
  );
}

function padTwo(value) {
  return String(value).padStart(2, "0");
}

function toUtcDateString(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  return `${date.getUTCFullYear()}-${padTwo(date.getUTCMonth() + 1)}-${padTwo(date.getUTCDate())}`;
}

function toUtcTimeString(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  return `${padTwo(date.getUTCHours())}:${padTwo(date.getUTCMinutes())}`;
}

function resolveSearchIntervalFromQuery(query = {}) {
  const hasAny =
    query.startAt || query.endAt || query.checkIn || query.checkOut;
  if (!hasAny) {
    return {
      hasInterval: false,
      startAt: null,
      endAt: null,
      startAtIso: "",
      endAtIso: "",
      checkIn: "",
      checkOut: "",
      startTime: "",
      endTime: "",
    };
  }
  const interval = resolveStayInterval({
    checkIn: query.checkIn,
    checkOut: query.checkOut,
    startAt: query.startAt,
    endAt: query.endAt,
    startTime: query.startTime,
    endTime: query.endTime,
  });
  if (
    !interval.startAt ||
    !interval.endAt ||
    interval.endAt <= interval.startAt
  ) {
    return {
      hasInterval: false,
      startAt: null,
      endAt: null,
      startAtIso: "",
      endAtIso: "",
      checkIn: String(query.checkIn || "").trim(),
      checkOut: String(query.checkOut || "").trim(),
      startTime: String(query.startTime || "").trim(),
      endTime: String(query.endTime || "").trim(),
    };
  }
  return {
    hasInterval: true,
    startAt: interval.startAt,
    endAt: interval.endAt,
    startAtIso: interval.startAt.toISOString(),
    endAtIso: interval.endAt.toISOString(),
    checkIn: toUtcDateString(interval.checkInDate || interval.startAt),
    checkOut: toUtcDateString(interval.checkOutDate || interval.endAt),
    startTime: toUtcTimeString(interval.startAt),
    endTime: toUtcTimeString(interval.endAt),
  };
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const SUGGESTION_CACHE_TTL_MS = 5 * 60 * 1000;
const SUGGESTION_CACHE_MAX = 200;
const suggestionCache = new Map();

const POPULAR_LOCATIONS = [
  { location: "Jaipur, Rajasthan", country: "India", countryCode: "IN" },
  { location: "Goa", country: "India", countryCode: "IN" },
  { location: "Udaipur, Rajasthan", country: "India", countryCode: "IN" },
  { location: "Manali, Himachal Pradesh", country: "India", countryCode: "IN" },
  { location: "Rishikesh, Uttarakhand", country: "India", countryCode: "IN" },
  { location: "Indore, Madhya Pradesh", country: "India", countryCode: "IN" },
  { location: "Shimla, Himachal Pradesh", country: "India", countryCode: "IN" },
  { location: "Mumbai, Maharashtra", country: "India", countryCode: "IN" },
  { location: "New Delhi, Delhi", country: "India", countryCode: "IN" },
  { location: "Bengaluru, Karnataka", country: "India", countryCode: "IN" },
  { location: "Munnar, Kerala", country: "India", countryCode: "IN" },
  { location: "Darjeeling, West Bengal", country: "India", countryCode: "IN" },
  { location: "Leh, Ladakh", country: "India", countryCode: "IN" },
  {
    location: "New York, New York",
    country: "United States",
    countryCode: "US",
  },
  { location: "Aspen, Colorado", country: "United States", countryCode: "US" },
  {
    location: "Malibu, California",
    country: "United States",
    countryCode: "US",
  },
  { location: "Miami, Florida", country: "United States", countryCode: "US" },
  { location: "London, England", country: "United Kingdom", countryCode: "GB" },
  {
    location: "Edinburgh, Scotland",
    country: "United Kingdom",
    countryCode: "GB",
  },
  { location: "Paris, Île-de-France", country: "France", countryCode: "FR" },
  { location: "Florence, Tuscany", country: "Italy", countryCode: "IT" },
  { location: "Amalfi, Campania", country: "Italy", countryCode: "IT" },
  { location: "Zermatt, Valais", country: "Switzerland", countryCode: "CH" },
  { location: "Ubud, Bali", country: "Indonesia", countryCode: "ID" },
  { location: "Tokyo", country: "Japan", countryCode: "JP" },
  { location: "Kyoto", country: "Japan", countryCode: "JP" },
  { location: "Dubai", country: "United Arab Emirates", countryCode: "AE" },
  { location: "Banff, Alberta", country: "Canada", countryCode: "CA" },
  { location: "Phuket", country: "Thailand", countryCode: "TH" },
  { location: "Santorini", country: "Greece", countryCode: "GR" },
];

function getCachedSuggestions(cacheKey) {
  const entry = suggestionCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > SUGGESTION_CACHE_TTL_MS) {
    suggestionCache.delete(cacheKey);
    return null;
  }
  return entry.data;
}

function setCachedSuggestions(cacheKey, data) {
  if (suggestionCache.size >= SUGGESTION_CACHE_MAX) {
    const oldestKey = suggestionCache.keys().next().value;
    if (oldestKey) suggestionCache.delete(oldestKey);
  }
  suggestionCache.set(cacheKey, { createdAt: Date.now(), data });
}

function formatMapboxSuggestion(feature) {
  const context = Array.isArray(feature?.context) ? feature.context : [];
  const region = context.find((c) => c.id?.startsWith("region."))?.text || "";
  const countryCtx = context.find((c) => c.id?.startsWith("country."));
  const country =
    countryCtx?.text ||
    (feature?.place_type?.includes("country") ? feature.text : "");
  const countryCode = (
    countryCtx?.short_code ||
    feature?.properties?.short_code ||
    ""
  ).toUpperCase();
  const primary = (feature?.text || "").trim();
  const value = [primary, region && region !== primary ? region : ""]
    .filter(Boolean)
    .join(", ");
  const placeName = (feature?.place_name || "").trim();
  const subtitle = placeName.startsWith(value)
    ? placeName.slice(value.length).replace(/^[,\s]+/, "")
    : placeName;
  return {
    value: value || placeName,
    label: value || placeName,
    subtitle: subtitle || country,
    country,
    countryCode,
    coordinates:
      Array.isArray(feature?.center) && feature.center.length === 2
        ? feature.center
        : null,
  };
}

function isValidListingIdOrRedirect(id, req, res) {
  if (typeof id === "string" && /^[a-z0-9-]{1,100}$/i.test(id)) return true;
  req.flash("error", "Invalid listing link.");
  res.redirect("/listings");
  return false;
}

async function findListingByIdentifier(identifier) {
  const listingBySlug = await Listing.findOne({ slug: identifier });
  if (listingBySlug) return listingBySlug;
  if (mongoose.isValidObjectId(identifier)) return Listing.findById(identifier);
  return null;
}

async function ensureListingSlugs(listings) {
  await Promise.all(
    listings
      .filter((listing) => !listing.slug)
      .map((listing) => listing.save()),
  );
}

module.exports.getLocationSuggestions = async (req, res) => {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ suggestions: [] });
  }
  if (!isHostUser(req.user)) {
    return res.status(403).json({ suggestions: [] });
  }

  const q = String(req.query.q || "")
    .trim()
    .slice(0, 80);
  const country = String(req.query.country || "")
    .trim()
    .slice(0, 80);
  const rawCode = String(req.query.countryCode || "")
    .trim()
    .toUpperCase();
  const countryCode = /^[A-Z]{2}$/.test(rawCode) ? rawCode : "";

  const cacheKey = `${q.toLowerCase()}|${country.toLowerCase()}|${countryCode}`;
  const cached = getCachedSuggestions(cacheKey);
  if (cached) {
    return res.json({ suggestions: cached });
  }

  const results = [];
  const seen = new Set();
  const pushUnique = (item) => {
    const val = (item?.value || "").trim();
    if (!val) return;
    const ctry = (item?.country || "").trim();
    const key = `${val.toLowerCase()}|${ctry.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({
      value: val,
      label: item.label || val,
      subtitle: item.subtitle || ctry,
      country: ctry,
      countryCode: item.countryCode || "",
    });
  };

  if (q.length >= 2 && mapToken) {
    try {
      const queryText =
        country && !q.toLowerCase().includes(country.toLowerCase())
          ? `${q}, ${country}`
          : q;
      const geoOptions = {
        query: queryText,
        types: ["place", "locality", "neighborhood", "district", "region"],
        limit: 6,
      };
      if (countryCode) {
        geoOptions.country = [countryCode.toLowerCase()];
      }
      const response = await geocodingClient.forwardGeocode(geoOptions).send();
      const features = response?.body?.features || [];
      features.map(formatMapboxSuggestion).forEach(pushUnique);
    } catch (err) {
      // Fall back gracefully to existing listing locations and curated destinations.
    }
  }

  if (results.length < 7) {
    const dbFilter = { isArchived: { $ne: true } };
    if (q) {
      dbFilter.location = new RegExp(escapeRegex(q), "i");
    }
    if (country) {
      dbFilter.country = new RegExp(`^${escapeRegex(country)}$`, "i");
    }
    const existing = await Listing.find(dbFilter)
      .select("location country")
      .limit(20)
      .lean();
    existing.forEach((doc) => {
      pushUnique({
        value: doc.location,
        label: doc.location,
        subtitle: doc.country || "",
        country: doc.country || "",
      });
    });
  }

  if (results.length < 7) {
    const qLower = q.toLowerCase();
    const ctryLower = country.toLowerCase();
    const matchedPopular = POPULAR_LOCATIONS.filter((item) => {
      const countryOk =
        !ctryLower ||
        item.country.toLowerCase() === ctryLower ||
        (countryCode && item.countryCode === countryCode);
      if (!countryOk) return false;
      if (!qLower) return true;
      return item.location.toLowerCase().includes(qLower);
    }).sort((a, b) => {
      if (!qLower) return 0;
      const aStart = a.location.toLowerCase().startsWith(qLower) ? 0 : 1;
      const bStart = b.location.toLowerCase().startsWith(qLower) ? 0 : 1;
      return aStart - bStart;
    });
    matchedPopular.forEach((item) => {
      pushUnique({
        value: item.location,
        label: item.location,
        subtitle: item.country,
        country: item.country,
        countryCode: item.countryCode,
      });
    });
  }

  const finalSuggestions = results.slice(0, 7);
  setCachedSuggestions(cacheKey, finalSuggestions);
  return res.json({ suggestions: finalSuggestions });
};

module.exports.renderNewForm = (req, res) => {
  res.render("listings/new");
};

module.exports.renderWishlist = async (req, res) => {
  const allListings = await Listing.find({ isArchived: { $ne: true } })
    .populate("owner")
    .populate("reviews", "rating");
  await ensureListingSlugs(allListings);
  res.render("listings/wishlist", { allListings });
};

module.exports.showListing = async (req, res) => {
  const { id } = req.params;
  if (!isValidListingIdOrRedirect(id, req, res)) return;

  const listing = await findListingByIdentifier(id);
  if (!listing) {
    req.flash("error", "Listing you requested does not exist or was removed.");
    return res.redirect("/listings");
  }
  if (!listing.slug) await listing.save();
  const querySuffixIndex = req.originalUrl ? req.originalUrl.indexOf("?") : -1;
  const querySuffix = querySuffixIndex >= 0 ? req.originalUrl.slice(querySuffixIndex) : "";
  if (id !== listing.slug) {
    return res.redirect(301, `/listings/${listing.slug}${querySuffix}`);
  }
  await listing.populate([
    {
      path: "reviews",
      populate: {
        path: "author",
        select: "username profilePicture privacySettings isDeleted",
      },
    },
    { path: "owner", select: "username fullName profilePicture" },
  ]);
  const publicReviews = sanitizeReviewsForPublic(listing.reviews || [], req.user?._id);
  const now = new Date();
  const [availability, userBookedRanges, userListingBooking, eligibleReviewBooking] =
    await Promise.all([
      getListingAvailability(listing._id, listing.totalRooms),
      req.user ? getUserUpcomingBookedRanges(req.user._id) : Promise.resolve([]),
      req.user
        ? getUserActiveBookingForListing(listing._id, req.user._id)
        : Promise.resolve(null),
      req.user
        ? Booking.findOne({
            listing: listing._id,
            guest: req.user._id,
            status: "confirmed",
            paymentStatus: "paid",
            $or: [{ reviewId: { $exists: false } }, { reviewId: null }],
            $and: [
              {
                $or: [
                  { endAt: { $lte: now } },
                  { endAt: { $exists: false }, checkOut: { $lte: now } },
                ],
              },
            ],
          })
            .sort({ endAt: -1, checkOut: -1 })
            .select("_id checkIn checkOut startAt endAt")
            .lean()
        : Promise.resolve(null),
    ]);

  const initialSearchInterval = resolveSearchIntervalFromQuery(req.query);
  const listingAllInQuote = initialSearchInterval.hasInterval
    ? priceQuote({
        listing,
        startAt: initialSearchInterval.startAt,
        endAt: initialSearchInterval.endAt,
      })
    : priceQuote({ listing, nights: 1 });

  res.render("listings/show.ejs", {
    listing,
    reviews: publicReviews,
    bookedRanges: availability.soldOutRanges,
    availabilityRanges: availability.availabilityRanges,
    blockedRanges: availability.blockedRanges || [],
    totalRooms: availability.totalRooms,
    userBookedRanges,
    userListingBooking,
    canCancelUserListingBooking: canGuestCancelBooking(userListingBooking),
    canLeaveVerifiedReview: Boolean(eligibleReviewBooking),
    eligibleReviewBooking,
    initialSearchInterval,
    listingAllInQuote,
  });
};

function parseSubmittedCoordinates(bodyListing) {
  const rawLng = bodyListing?.longitude;
  const rawLat = bodyListing?.latitude;
  const lng = rawLng !== undefined && rawLng !== "" ? Number(rawLng) : NaN;
  const lat = rawLat !== undefined && rawLat !== "" ? Number(rawLat) : NaN;
  if (
    !Number.isFinite(lng) ||
    !Number.isFinite(lat) ||
    lng < -180 ||
    lng > 180 ||
    lat < -90 ||
    lat > 90
  ) {
    return null;
  }
  return [Number(lng.toFixed(6)), Number(lat.toFixed(6))];
}

function sanitizeDiscountPct(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(80, Math.round(n));
}

function sanitizeExtensionPct(val, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(100, Math.round(n));
}

function sanitizeGuestNightlyFee(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(50000, Math.round(n));
}

function buildSanitizedListingFields(bodyListing, { totalRooms, location, country }) {
  const {
    longitude: _lng,
    latitude: _lat,
    coordsPinned: _pinned,
    gstRate: rawGstRate,
    maxGuests: rawMaxGuests,
    discounts: rawDiscounts,
    extensionPricing: rawExtPricing,
    guestPricing: rawGuestPricing,
    checkInGuide: rawGuide,
    ...rest
  } = bodyListing || {};
  const normalizedGstRate =
    rawGstRate === 0 || rawGstRate === "0" ? 0 : null;
  const maxGuests = Math.max(
    1,
    Math.min(50, Math.floor(Number(rawMaxGuests) || 4)),
  );
  const discounts = {
    longStay3Percent: sanitizeDiscountPct(rawDiscounts?.longStay3Percent),
    weeklyPercent: sanitizeDiscountPct(rawDiscounts?.weeklyPercent),
    monthlyPercent: sanitizeDiscountPct(rawDiscounts?.monthlyPercent),
    weekdayPercent: sanitizeDiscountPct(rawDiscounts?.weekdayPercent),
  };
  const hourlyRaw = rawExtPricing?.hourlyRate;
  const minRaw = rawExtPricing?.minCharge;
  const extensionPricing = {
    hourlyRate:
      hourlyRaw !== undefined && hourlyRaw !== null && hourlyRaw !== "" && Number(hourlyRaw) >= 0
        ? Math.min(1000000, Math.round(Number(hourlyRaw)))
        : null,
    minCharge:
      minRaw !== undefined && minRaw !== null && minRaw !== "" && Number(minRaw) > 0
        ? Math.min(1000000, Math.round(Number(minRaw)))
        : 0,
    hours6Percent: sanitizeExtensionPct(rawExtPricing?.hours6Percent, 30),
    hours12Percent: sanitizeExtensionPct(rawExtPricing?.hours12Percent, 60),
  };
  const checkInGuide = {
    arrivalInstructions: String(rawGuide?.arrivalInstructions || "")
      .trim()
      .slice(0, 1000),
    directions: String(rawGuide?.directions || "")
      .trim()
      .slice(0, 1000),
    wifiName: String(rawGuide?.wifiName || "")
      .trim()
      .slice(0, 120),
    wifiPassword: String(rawGuide?.wifiPassword || "")
      .trim()
      .slice(0, 120),
    parkingInfo: String(rawGuide?.parkingInfo || "")
      .trim()
      .slice(0, 400),
    gateCode: String(rawGuide?.gateCode || "")
      .trim()
      .slice(0, 60),
    doorCode: String(rawGuide?.doorCode || "")
      .trim()
      .slice(0, 60),
  };
  const guestPricing = {
    extraChildChargePerNight: sanitizeGuestNightlyFee(rawGuestPricing?.extraChildChargePerNight),
    extraInfantChargePerNight: sanitizeGuestNightlyFee(rawGuestPricing?.extraInfantChargePerNight),
    idRequiredForCheckIn:
      rawGuestPricing?.idRequiredForCheckIn === "false" ||
      rawGuestPricing?.idRequiredForCheckIn === false ||
      rawGuestPricing?.idRequiredForCheckIn === "off"
        ? false
        : true,
  };
  return {
    ...rest,
    ...(location !== undefined ? { location } : {}),
    ...(country !== undefined ? { country } : {}),
    gstRate: normalizedGstRate,
    totalRooms,
    maxGuests,
    discounts,
    extensionPricing,
    guestPricing,
    checkInGuide,
    hostEmail: String(bodyListing?.hostEmail || "")
      .trim()
      .toLowerCase(),
    hostPhone: String(bodyListing?.hostPhone || "").trim(),
  };
}

module.exports.createNewListing = async (req, res, next) => {
  const rawLocation = (req.body.listing?.location || "").trim();
  const rawCountry = (req.body.listing?.country || "").trim();

  const uploadedImages = (req.files || []).map((file) => ({
    url: file.path,
    filename: file.filename,
  }));
  if (!uploadedImages.length) {
    req.flash("error", "Please upload at least one photo for your listing.");
    return res.redirect("/listings/new");
  }

  const totalRooms = Math.max(
    1,
    Math.min(500, Math.floor(Number(req.body.listing?.totalRooms) || 1)),
  );
  const listingData = buildSanitizedListingFields(req.body.listing, {
    totalRooms,
  });
  if (!listingData.category?.trim()) {
    listingData.category = buildDefaultCategory(listingData.title, rawLocation);
  }
  const newListing = new Listing(listingData);
  newListing.owner = req.user._id;
  newListing.images = uploadedImages;
  newListing.image = uploadedImages[0];

  const submittedCoords = parseSubmittedCoordinates(req.body.listing);
  if (submittedCoords && req.body.listing?.coordsPinned === "true") {
    newListing.geometry = { type: "Point", coordinates: submittedCoords };
  } else {
    const feature = await geocodeBestMatch({
      location: rawLocation,
      country: rawCountry,
    });
    if (!feature?.geometry?.coordinates) {
      req.flash(
        "error",
        "Could not find that location on the map. Please enter a more specific location (e.g. City, State, Country).",
      );
      return res.redirect("/listings/new");
    }

    newListing.geometry = feature.geometry; // from mapbox
  }
  let savedListing = await newListing.save();

  console.log(savedListing);
  req.flash("success", "New listings created!");
  res.redirect(`/listings`);
};

module.exports.editListing = async (req, res) => {
  const { id } = req.params;
  if (!isValidListingIdOrRedirect(id, req, res)) return;

  const listing = await findListingByIdentifier(id);
  if (!listing) {
    req.flash("error", "The listing you requested does not exist!");
    return res.redirect("/listings");
  }
  if (!listing.slug) await listing.save();
  if (id !== listing.slug) {
    return res.redirect(301, `/listings/${listing.slug}/edit`);
  }
  await listing.populate("owner", "username email");
  const currentImages = listing.images?.length
    ? listing.images
    : listing.image?.url
      ? [listing.image]
      : [];
  const originalImageUrl = currentImages[0]?.url || "";

  const baseCategories = [
    "Rooms",
    "Iconic Cities",
    "Mountains",
    "Castles",
    "Amazing Pools",
    "Camping",
    "Farms",
    "Arctic",
    "Domes",
    "Boats",
    "Beach",
  ];
  const distinctCategories = await Listing.distinct("category");
  const categories = [
    ...new Set([...baseCategories, ...distinctCategories.filter(Boolean)]),
  ];
  res.render("listings/edit.ejs", { listing, originalImageUrl, categories });
};

module.exports.updateListing = async (req, res) => {
  const { id } = req.params;
  if (!isValidListingIdOrRedirect(id, req, res)) return;

  const listing = await findListingByIdentifier(id);
  if (!listing) {
    req.flash("error", "Listing you requested does not exist or was removed.");
    return res.redirect("/listings");
  }
  if (!listing.slug) await listing.save();
  const nextLocation = (req.body.listing?.location || "").trim();
  const nextCountry = (req.body.listing?.country || "").trim();
  const prevLocation = (listing.location || "").trim();
  const prevCountry = (listing.country || "").trim();

  const nextTotalRooms = Math.max(
    1,
    Math.min(
      500,
      Math.floor(Number(req.body.listing?.totalRooms) || listing.totalRooms || 1),
    ),
  );
  listing.set(
    buildSanitizedListingFields(req.body.listing, {
      totalRooms: nextTotalRooms,
      location: nextLocation,
      country: nextCountry,
    }),
  );
  if (!listing.category?.trim()) {
    listing.category = buildDefaultCategory(listing.title, nextLocation);
  }

  const submittedCoords = parseSubmittedCoordinates(req.body.listing);
  const prevCoords = Array.isArray(listing.geometry?.coordinates)
    ? listing.geometry.coordinates
    : [];
  const didCoordsChange = Boolean(
    submittedCoords &&
      (req.body.listing?.coordsPinned === "true" ||
        prevCoords.length !== 2 ||
        Math.abs(Number(prevCoords[0]) - submittedCoords[0]) > 1e-6 ||
        Math.abs(Number(prevCoords[1]) - submittedCoords[1]) > 1e-6),
  );

  // Use pinned/updated coordinates directly when set on map; otherwise geocode updated address text.
  const didLocationChange =
    (nextLocation && nextLocation !== prevLocation) ||
    (nextCountry && nextCountry !== prevCountry);

  if (didCoordsChange) {
    listing.geometry = { type: "Point", coordinates: submittedCoords };
  } else if (nextLocation && didLocationChange) {
    const feature = await geocodeBestMatch({
      location: nextLocation,
      country: nextCountry,
    });
    if (!feature?.geometry?.coordinates) {
      req.flash(
        "error",
        "Could not find that updated location on the map. Please enter a more specific location.",
      );
      return res.redirect(`/listings/${listing.slug}/edit`);
    }
    listing.geometry = feature.geometry;
  }

  const uploadedImages = Array.isArray(req.files)
    ? req.files.map((file) => ({
        url: file.path,
        filename: file.filename,
      }))
    : [];

  const existingImages = listing.images?.length
    ? listing.images
    : listing.image?.url
      ? [listing.image]
      : [];

  const rawPhotoOrder = String(req.body.listing?.photoOrder || "").trim();
  if (rawPhotoOrder) {
    let parsedOrder = null;
    try {
      const candidate = JSON.parse(rawPhotoOrder);
      if (Array.isArray(candidate)) parsedOrder = candidate;
    } catch {
      parsedOrder = null;
    }

    if (parsedOrder !== null) {
      const existingByKey = new Map();
      existingImages.forEach((img) => {
        if (img.filename) existingByKey.set(`fn:${img.filename}`, img);
        if (img.url) existingByKey.set(`url:${img.url}`, img);
      });

      const usedNewIndexes = new Set();
      const orderedImages = [];

      for (const token of parsedOrder) {
        if (!token || typeof token !== "object") continue;
        if (token.kind === "existing") {
          const matched =
            (token.filename && existingByKey.get(`fn:${token.filename}`)) ||
            (token.url && existingByKey.get(`url:${token.url}`));
          if (matched && !orderedImages.includes(matched)) {
            orderedImages.push(matched);
          }
        } else if (token.kind === "new") {
          const newIdx = Number(token.newIndex);
          if (
            Number.isInteger(newIdx) &&
            newIdx >= 0 &&
            newIdx < uploadedImages.length &&
            !usedNewIndexes.has(newIdx)
          ) {
            usedNewIndexes.add(newIdx);
            orderedImages.push(uploadedImages[newIdx]);
          }
        }
      }

      uploadedImages.forEach((img, idx) => {
        if (!usedNewIndexes.has(idx)) {
          orderedImages.push(img);
        }
      });

      if (orderedImages.length === 0) {
        req.flash("error", "Please keep or upload at least one listing photo.");
        return res.redirect(`/listings/${listing.slug}/edit`);
      }

      listing.images = orderedImages.slice(0, 8);
      listing.image = listing.images[0];
    }
  } else if (uploadedImages.length) {
    listing.images = [...existingImages, ...uploadedImages].slice(0, 8);
    listing.image = listing.images[0];
  }

  await listing.save();
  req.flash("success", "Listing updated!");

  // res.redirect("/listings");
  res.redirect(`/listings/${listing.slug}`);
};

function collectListingFilenames(listing) {
  const filenames = new Set();
  if (Array.isArray(listing?.images)) {
    for (const img of listing.images) {
      const fn = String(img?.filename || "").trim();
      if (fn && fn !== "listingimage") filenames.add(fn);
    }
  }
  const primaryFn = String(listing?.image?.filename || "").trim();
  if (primaryFn && primaryFn !== "listingimage") {
    filenames.add(primaryFn);
  }
  return [...filenames];
}

module.exports.destroyListing = async (req, res) => {
  const { id } = req.params;
  const fromMyListings =
    req.body?.redirectTo === "/profile/listings" ||
    (typeof req.get === "function" &&
      (req.get("Referrer") || "").includes("/profile/listings"));
  const redirectTarget = fromMyListings ? "/profile/listings" : "/listings";

  if (!isValidListingIdOrRedirect(id, req, res)) return;

  const listing = await findListingByIdentifier(id);
  if (!listing) {
    req.flash("error", "Listing you requested does not exist or was removed.");
    return res.redirect(redirectTarget);
  }

  const activePaidBooking = await Booking.exists({
    listing: listing._id,
    status: { $in: ["pending", "requested", "confirmed"] },
    paymentStatus: "paid",
    checkOut: { $gt: getTodayUtc() },
  });
  if (activePaidBooking) {
    req.flash(
      "error",
      "This listing cannot be deleted while it has upcoming paid bookings. The guest must cancel the booking first.",
    );
    return res.redirect(redirectTarget);
  }

  const deletedListing = await Listing.findByIdAndDelete(id);
  if (!deletedListing) {
    req.flash("error", "Listing you requested does not exist or was removed.");
    return res.redirect(redirectTarget);
  }

  // Clean up Cloudinary photos and stale wishlist entries.
  const filenames = collectListingFilenames(deletedListing);
  const cleanupTasks = [
    User.updateMany(
      { wishlist: deletedListing._id },
      { $pull: { wishlist: deletedListing._id } },
    ),
    ...filenames.map((filename) => cloudinary.uploader.destroy(filename)),
  ];
  await Promise.allSettled(cleanupTasks);

  req.flash("success", "Listing deleted!");
  res.redirect(redirectTarget);
};

module.exports.index = async (req, res) => {
  const q = (req.query.q || "").trim();
  const category = (req.query.category || "").trim();
  const country = (req.query.country || "").trim();
  const { sort } = req.query;
  const filter = { isArchived: { $ne: true } };
  if (q) {
    const regex = new RegExp(escapeRegex(q), "i");
    filter.$or = [{ title: regex }, { location: regex }, { country: regex }];
  }
  if (category) {
    filter.category = category;
  }
  if (country) {
    filter.country = new RegExp(`^${escapeRegex(country)}$`, "i");
  }

  let query = Listing.find(filter).populate({
    path: "reviews",
    select: "rating",
  });
  if (sort === "price-asc") {
    query = query.sort({ price: 1 });
  } else if (sort === "price-desc") {
    query = query.sort({ price: -1 });
  }

  const [allListings, rawCountries] = await Promise.all([
    query,
    Listing.distinct("country", { isArchived: { $ne: true } }),
  ]);
  await ensureListingSlugs(allListings);

  const countries = [
    ...new Set(rawCountries.map((item) => (item || "").trim()).filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b));

  const rawGuests = Number(req.query.guests);
  const guests =
    Number.isInteger(rawGuests) && rawGuests > 0 ? Math.min(50, rawGuests) : 0;

  const searchInterval = resolveSearchIntervalFromQuery(req.query);
  let filteredListings = allListings;
  if (guests > 0) {
    filteredListings = filteredListings.filter(
      (listing) => Math.max(1, Number(listing.maxGuests) || 4) >= guests,
    );
  }

  let soldOutListingIds = [];
  if (searchInterval.hasInterval && filteredListings.length > 0) {
    const unavailableIds = await getListingIdsUnavailableForInterval(
      filteredListings.map((l) => l._id),
      searchInterval.startAt,
      searchInterval.endAt,
    );
    filteredListings = filteredListings.filter(
      (listing) => !unavailableIds.has(String(listing._id)),
    );
  } else if (filteredListings.length > 0) {
    const todayUtc = getTodayUtc();
    const defaultStartAt = new Date(todayUtc.getTime() + 14 * 60 * 60 * 1000);
    const defaultEndAt = new Date(todayUtc.getTime() + 35 * 60 * 60 * 1000);
    const soldOutSet = await getListingIdsUnavailableForInterval(
      filteredListings.map((l) => l._id),
      defaultStartAt,
      defaultEndAt,
    );
    soldOutListingIds = [...soldOutSet];
  }

  const listingQuotes = {};
  for (const listing of filteredListings) {
    listingQuotes[String(listing._id)] = searchInterval.hasInterval
      ? priceQuote({
          listing,
          startAt: searchInterval.startAt,
          endAt: searchInterval.endAt,
        })
      : priceQuote({ listing, nights: 1 });
  }

  if (sort === "price-asc") {
    filteredListings.sort(
      (a, b) =>
        (listingQuotes[String(a._id)]?.totalAmount || 0) -
        (listingQuotes[String(b._id)]?.totalAmount || 0),
    );
  } else if (sort === "price-desc") {
    filteredListings.sort(
      (a, b) =>
        (listingQuotes[String(b._id)]?.totalAmount || 0) -
        (listingQuotes[String(a._id)]?.totalAmount || 0),
    );
  }

  if (
    q &&
    !category &&
    !country &&
    !searchInterval.hasInterval &&
    !guests &&
    filteredListings.length === 0
  ) {
    req.flash(
      "error",
      "No listings found for this location. Try a different search.",
    );
    return res.redirect("/listings");
  }
  if (req.query.accountDeleted === "1" && (!res.locals.success || res.locals.success.length === 0)) {
    res.locals.success = ["Your StayPoint account and all reviews you authored have been permanently deleted."];
  }

  res.render("listings/index.ejs", {
    allListings: filteredListings,
    q,
    category,
    country,
    countries,
    sort,
    guests,
    searchInterval,
    listingQuotes,
    soldOutListingIds,
  });
};
