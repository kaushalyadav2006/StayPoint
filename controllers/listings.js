const Listing = require("../models/listing");
const Booking = require("../models/booking");
const BookingExtensionHold = require("../models/bookingExtensionHold");
const User = require("../models/user");
const mongoose = require("mongoose");
const mbxGeocoding = require("@mapbox/mapbox-sdk/services/geocoding");
const { cloudinary } = require("../cloudConfig.js");
const { isHostUser } = require("../middleware.js");
const {
  getListingAvailability,
  getUserUpcomingBookedRanges,
  getUserActiveBookingsForListing,
  getUserActiveBookingForListing,
  canGuestCancelBooking,
  getTodayIst,
  resolveStayInterval,
  getListingIdsUnavailableForInterval,
} = require("./bookings.js");
const { priceQuote } = require("../utils/bookingPricing.js");
const { getListingMaxTotalGuests } = require("../utils/guestManagement.js");
const { sanitizeReviewsForPublic } = require("../utils/privacy.js");
const { buildSuggestedDestinations } = require("../utils/mobileDestinations.js");
const mapToken = process.env.MAP_TOKEN;
const geocodingClient = mbxGeocoding({ accessToken: mapToken });

async function geocodeBestMatch() {
  // Never silently guess and save geocoded coordinates; hosts must click or drag the map pin.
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

const IST_OFFSET_MS = 330 * 60 * 1000;

function toIstDateString(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return `${ist.getUTCFullYear()}-${padTwo(ist.getUTCMonth() + 1)}-${padTwo(ist.getUTCDate())}`;
}

function toIstTimeString(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return `${padTwo(ist.getUTCHours())}:${padTwo(ist.getUTCMinutes())}`;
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
    checkIn: toIstDateString(interval.checkInDate || interval.startAt),
    checkOut: toIstDateString(interval.checkOutDate || interval.endAt),
    startTime: toIstTimeString(interval.startAt),
    endTime: toIstTimeString(interval.endAt),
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
  const locality =
    context.find((c) => c.id?.startsWith("locality."))?.text || "";
  const place = context.find((c) => c.id?.startsWith("place."))?.text || "";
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
  const rawAddress = feature?.address ? String(feature.address).trim() : "";
  const rawText = (feature?.text || "").trim();
  const primary =
    rawAddress && rawText && !rawText.startsWith(rawAddress)
      ? `${rawAddress} ${rawText}`
      : rawText;
  const parts = [primary];
  for (const part of [place, locality, region]) {
    if (part && !parts.some((p) => p.toLowerCase() === part.toLowerCase())) {
      parts.push(part);
    }
  }
  const value = parts.slice(0, 3).join(", ");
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
    placeType: Array.isArray(feature?.place_type)
      ? feature.place_type[0] || ""
      : "",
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
  const proxMatch = String(req.query.proximity || "")
    .trim()
    .match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
  let proximity = null;
  if (proxMatch) {
    const proxLng = Number(proxMatch[1]);
    const proxLat = Number(proxMatch[2]);
    if (
      Number.isFinite(proxLng) &&
      Number.isFinite(proxLat) &&
      proxLng >= -180 &&
      proxLng <= 180 &&
      proxLat >= -90 &&
      proxLat <= 90
    ) {
      proximity = [proxLng, proxLat];
    }
  }
  const proxKey = proximity
    ? `${proximity[0].toFixed(2)},${proximity[1].toFixed(2)}`
    : "";

  const cacheKey = `${q.toLowerCase()}|${country.toLowerCase()}|${countryCode}|${proxKey}`;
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
      placeType: item.placeType || "",
      coordinates:
        Array.isArray(item?.coordinates) && item.coordinates.length === 2
          ? item.coordinates
          : null,
    });
  };

  if (q.length >= 2 && mapToken) {
    try {
      const queryText =
        !countryCode && country && !q.toLowerCase().includes(country.toLowerCase())
          ? `${q}, ${country}`
          : q;
      const geoOptions = {
        query: queryText,
        types: [
          "address",
          "locality",
          "neighborhood",
          "place",
          "district",
          "region",
        ],
        limit: 6,
      };
      if (countryCode) {
        geoOptions.countries = [countryCode.toLowerCase()];
      }
      if (proximity) {
        geoOptions.proximity = proximity;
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
  const [availability, userBookedRanges, userListingBookings, eligibleReviewBooking] =
    await Promise.all([
      getListingAvailability(listing._id, listing.totalRooms),
      req.user ? getUserUpcomingBookedRanges(req.user._id) : Promise.resolve([]),
      req.user
        ? getUserActiveBookingsForListing(listing._id, req.user._id)
        : Promise.resolve([]),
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

  const userListingBooking = userListingBookings[0] || null;
  res.render("listings/show.ejs", {
    listing,
    reviews: publicReviews,
    bookedRanges: availability.soldOutRanges,
    availabilityRanges: availability.availabilityRanges,
    blockedRanges: availability.blockedRanges || [],
    totalRooms: availability.totalRooms,
    userBookedRanges,
    userListingBookings,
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

function buildSanitizedListingFields(bodyListing, { totalRooms, location, country }) {
  const {
    longitude: _lng,
    latitude: _lat,
    coordsPinned: _pinned,
    gstRate: _rawGstRate,
    maxGuestsPerRoom: rawMaxGuestsPerRoom,
    maxGuests: _rawMaxGuests,
    discounts: rawDiscounts,
    extensionPricing: rawExtPricing,
    guestPricing: rawGuestPricing,
    checkInGuide: rawGuide,
    ...rest
  } = bodyListing || {};
  const normalizedGstRate = null;
  const maxGuestsPerRoom =
    rawMaxGuestsPerRoom !== undefined &&
    rawMaxGuestsPerRoom !== null &&
    String(rawMaxGuestsPerRoom).trim() !== ""
      ? Math.max(1, Math.min(20, Math.floor(Number(rawMaxGuestsPerRoom) || 2)))
      : 2;
  const maxGuests = totalRooms * maxGuestsPerRoom;
  const discounts = {
    longStay3Percent: sanitizeDiscountPct(rawDiscounts?.longStay3Percent),
    weeklyPercent: sanitizeDiscountPct(rawDiscounts?.weeklyPercent),
  };
  const extensionPricing = {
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
    parkingInfo: String(rawGuide?.parkingInfo || "")
      .trim()
      .slice(0, 400),
  };
  const guestPricing = {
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
    maxGuestsPerRoom,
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
        "Please click the map or drag the pin to set your listing's exact location before saving.",
      );
      return res.redirect("/listings/new");
    }

    newListing.geometry = feature.geometry;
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
  const hasExistingCoords =
    prevCoords.length === 2 &&
    Number.isFinite(Number(prevCoords[0])) &&
    Number.isFinite(Number(prevCoords[1]));
  const didHostPinCoords = Boolean(
    submittedCoords && req.body.listing?.coordsPinned === "true",
  );

  // Only update saved coordinates when the host explicitly places or drags the pin;
  // otherwise keep existing coordinates intact and never save a guessed geocode fallback.
  if (didHostPinCoords) {
    listing.geometry = { type: "Point", coordinates: submittedCoords };
  } else if (!hasExistingCoords) {
    const feature = await geocodeBestMatch({
      location: nextLocation,
      country: nextCountry,
    });
    if (!feature?.geometry?.coordinates) {
      req.flash(
        "error",
        "Please click the map or drag the pin to set your listing's exact location before saving.",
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

  const now = new Date();
  const todayIst = getTodayIst();
  const activePaidBooking = await Booking.exists({
    listing: listing._id,
    status: { $in: ["pending", "requested", "confirmed", "held"] },
    paymentStatus: "paid",
    $or: [
      { endAt: { $gt: now } },
      { endAt: { $exists: false }, checkOut: { $gt: todayIst } },
    ],
  });
  if (activePaidBooking) {
    req.flash(
      "error",
      "This listing cannot be deleted while it has upcoming paid bookings. The guest must cancel the booking first.",
    );
    return res.redirect(redirectTarget);
  }

  const [activeHeldBooking, activeExtensionHold] = await Promise.all([
    Booking.exists({
      listing: listing._id,
      status: "held",
      holdExpiresAt: { $gt: now },
    }),
    BookingExtensionHold.exists({
      listingId: listing._id,
      status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
      expiresAt: { $gt: now },
    }),
  ]);
  if (activeHeldBooking || activeExtensionHold) {
    req.flash(
      "error",
      "This listing has an active payment checkout in progress. Please try again in a few minutes.",
    );
    return res.redirect(redirectTarget);
  }

  const deletedListing = await Listing.findByIdAndDelete(listing._id);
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
  const offer = (req.query.offer || "").trim();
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
  if (offer === "discount") {
    filter.$and = [
      ...(filter.$and || []),
      {
        $or: [
          { "discounts.longStay3Percent": { $gt: 0 } },
          { "discounts.weeklyPercent": { $gt: 0 } },
        ],
      },
    ];
  }

  let query = Listing.find(filter).populate({
    path: "reviews",
    select: "rating",
  });
  if (sort === "price-asc") {
    query = query.sort({ price: 1 });
  } else if (sort === "price-desc") {
    query = query.sort({ price: -1 });
  } else if (sort === "recent") {
    query = query.sort({ _id: -1 });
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
    Number.isInteger(rawGuests) && rawGuests > 0 ? Math.min(10000, rawGuests) : 0;

  const searchInterval = resolveSearchIntervalFromQuery(req.query);
  let filteredListings = allListings;
  if (guests > 0) {
    filteredListings = filteredListings.filter(
      (listing) => getListingMaxTotalGuests(listing) >= guests,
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
    const todayIst = getTodayIst();
    const defaultStartAt = new Date(todayIst.getTime() + 14 * 60 * 60 * 1000);
    const defaultEndAt = new Date(todayIst.getTime() + 35 * 60 * 60 * 1000);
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

  const getReviewStats = (listing) => {
    const valid = (Array.isArray(listing?.reviews) ? listing.reviews : [])
      .map((r) => Number(r?.rating))
      .filter((n) => Number.isFinite(n) && n >= 1 && n <= 5);
    const count = valid.length;
    const avg = count ? valid.reduce((s, n) => s + n, 0) / count : 0;
    return { count, avg };
  };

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
  } else if (sort === "top-rated") {
    filteredListings.sort((a, b) => {
      const aStats = getReviewStats(a);
      const bStats = getReviewStats(b);
      const avgDiff = (bStats.count > 0 ? bStats.avg : -1) - (aStats.count > 0 ? aStats.avg : -1);
      if (Math.abs(avgDiff) > 0.0001) return avgDiff;
      return bStats.count - aStats.count;
    });
  } else if (sort === "recent") {
    const getCreatedTime = (doc) => {
      if (doc?.createdAt) return new Date(doc.createdAt).getTime();
      if (doc?._id && typeof doc._id.getTimestamp === "function") {
        return doc._id.getTimestamp().getTime();
      }
      return 0;
    };
    filteredListings.sort((a, b) => getCreatedTime(b) - getCreatedTime(a));
  } else if (sort === "popular" && filteredListings.length > 0) {
    const listingIds = filteredListings.map((l) => l._id);
    const bookingCounts = await Booking.aggregate([
      {
        $match: {
          listing: { $in: listingIds },
          status: { $in: ["confirmed", "pending", "requested"] },
        },
      },
      { $group: { _id: "$listing", count: { $sum: 1 } } },
    ]);
    const bookingsByListingId = new Map(
      bookingCounts.map((row) => [String(row._id), Number(row.count) || 0]),
    );
    filteredListings.sort((a, b) => {
      const bookingDiff =
        (bookingsByListingId.get(String(b._id)) || 0) -
        (bookingsByListingId.get(String(a._id)) || 0);
      if (bookingDiff !== 0) return bookingDiff;
      const aStats = getReviewStats(a);
      const bStats = getReviewStats(b);
      if (bStats.count !== aStats.count) return bStats.count - aStats.count;
      return bStats.avg - aStats.avg;
    });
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

  // Real discount check (for mobile offer banner, only when actual discounts exist)
  let maxDiscountPercent = 0;
  let discountedCount = 0;
  for (const listing of filteredListings) {
    const bestPct = Math.max(
      Number(listing.discounts?.longStay3Percent || 0),
      Number(listing.discounts?.weeklyPercent || 0),
    );
    if (bestPct > 0) {
      discountedCount += 1;
      if (bestPct > maxDiscountPercent) maxDiscountPercent = bestPct;
    }
  }
  const mobileOffer =
    maxDiscountPercent > 0
      ? {
          maxDiscountPercent,
          discountedCount,
          ctaUrl: "/listings?offer=discount",
        }
      : null;

  // Upcoming weekend (Friday -> Sunday, 2 nights IST) showcase using real DB listings & pricing
  let mobileWeekendShowcase = null;
  if (filteredListings.length > 0) {
    const nowIst = new Date(Date.now() + IST_OFFSET_MS);
    const istDay = nowIst.getUTCDay();
    const daysUntilFri = (5 - istDay + 7) % 7;
    const fridayDate = new Date(
      Date.UTC(
        nowIst.getUTCFullYear(),
        nowIst.getUTCMonth(),
        nowIst.getUTCDate() + daysUntilFri,
      ) - IST_OFFSET_MS,
    );
    const sundayDate = new Date(fridayDate.getTime() + 2 * 24 * 60 * 60 * 1000);
    const checkInIso = toIstDateString(fridayDate);
    const checkOutIso = toIstDateString(sundayDate);

    const cityBuckets = new Map();
    for (const listing of filteredListings) {
      const rawCity = String(listing.location || listing.country || "")
        .split(",")[0]
        .trim();
      if (!rawCity) continue;
      const key = rawCity.toLowerCase();
      if (!cityBuckets.has(key)) {
        cityBuckets.set(key, { city: rawCity, items: [] });
      }
      cityBuckets.get(key).items.push(listing);
    }

    let chosenBucket = null;
    for (const bucket of cityBuckets.values()) {
      if (
        !chosenBucket ||
        bucket.items.length > chosenBucket.items.length
      ) {
        chosenBucket = bucket;
      }
    }

    if (chosenBucket && chosenBucket.items.length > 0) {
      const weekendStartAt = new Date(`${checkInIso}T14:00:00Z`);
      const weekendEndAt = new Date(`${checkOutIso}T11:00:00Z`);
      mobileWeekendShowcase = {
        city: chosenBucket.city,
        checkIn: checkInIso,
        checkOut: checkOutIso,
        seeAllUrl: `/listings?q=${encodeURIComponent(chosenBucket.city)}&checkIn=${checkInIso}&checkOut=${checkOutIso}`,
        items: chosenBucket.items.slice(0, 10).map((listing) => ({
          listing,
          quote2Nights: priceQuote({
            listing,
            startAt: weekendStartAt,
            endAt: weekendEndAt,
            nights: 2,
          }),
        })),
      };
    }
  }

  // Suggested destinations from real DB cities that have active listings
  const destinationSource =
    !q && !category && !country && !offer
      ? allListings
      : await Listing.find(
          { isArchived: { $ne: true } },
          { location: 1, country: 1, category: 1, geometry: 1 },
        ).lean();
  const mobileSuggestedDestinations = buildSuggestedDestinations(destinationSource);

  const hasSearched = Object.prototype.hasOwnProperty.call(req.query, "q");

  res.render("listings/index.ejs", {
    allListings: filteredListings,
    q,
    category,
    country,
    countries,
    sort,
    guests,
    offer,
    hasSearched,
    searchInterval,
    listingQuotes,
    soldOutListingIds,
    mobileOffer,
    mobileWeekendShowcase,
    mobileSuggestedDestinations,
  });
};
