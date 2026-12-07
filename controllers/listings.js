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
  processPaidBookingRefund,
} = require("./bookings.js");
const mailerService = require("../utils/mailer.js");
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
  if (mongoose.isValidObjectId(id)) return true;
  req.flash("error", "Invalid listing link.");
  res.redirect("/listings");
  return false;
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
    const dbFilter = {};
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
  const allListings = await Listing.find({})
    .populate("owner")
    .populate("reviews", "rating");
  res.render("listings/wishlist", { allListings });
};

module.exports.showListing = async (req, res) => {
  const { id } = req.params;
  if (!isValidListingIdOrRedirect(id, req, res)) return;

  const listing = await Listing.findById(id)
    .populate({
      path: "reviews",
      populate: {
        path: "author", // if your review has author
      },
    })
    .populate("owner");
  if (!listing) {
    req.flash("error", "Listing you requested does not exist or was removed.");
    return res.redirect("/listings");
  }
  const [availability, userBookedRanges, userListingBooking] = await Promise.all([
    getListingAvailability(listing._id, listing.totalRooms),
    req.user ? getUserUpcomingBookedRanges(req.user._id) : Promise.resolve([]),
    req.user
      ? getUserActiveBookingForListing(listing._id, req.user._id)
      : Promise.resolve(null),
  ]);

  res.render("listings/show.ejs", {
    listing,
    reviews: listing.reviews,
    bookedRanges: availability.soldOutRanges,
    availabilityRanges: availability.availabilityRanges,
    totalRooms: availability.totalRooms,
    userBookedRanges,
    userListingBooking,
    canCancelUserListingBooking: canGuestCancelBooking(userListingBooking),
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

function buildSanitizedListingFields(bodyListing, { totalRooms, location, country }) {
  const {
    longitude: _lng,
    latitude: _lat,
    coordsPinned: _pinned,
    ...rest
  } = bodyListing || {};
  return {
    ...rest,
    ...(location !== undefined ? { location } : {}),
    ...(country !== undefined ? { country } : {}),
    totalRooms,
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

  const listing = await Listing.findById(id).populate("owner", "username email");
  if (!listing) {
    req.flash("error", "The listing you requested does not exist!");
    return res.redirect("/listings");
  }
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

  const listing = await Listing.findById(id);

  if (!listing) {
    req.flash("error", "Listing you requested does not exist or was removed.");
    return res.redirect("/listings");
  }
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
      return res.redirect(`/listings/${id}/edit`);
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
        return res.redirect(`/listings/${id}/edit`);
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
  res.redirect(`/listings/${id}`);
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

  const listing = await Listing.findById(id);
  if (!listing) {
    req.flash("error", "Listing you requested does not exist or was removed.");
    return res.redirect(redirectTarget);
  }

  // Refund active paid bookings in full before deleting the listing so guests are never stranded.
  const activePaidBookings = await Booking.find({
    listing: listing._id,
    status: { $in: ["pending", "requested", "confirmed"] },
    paymentStatus: "paid",
  });

  let refundedBookingsCount = 0;
  const refundedBookings = [];
  for (const activeBooking of activePaidBookings) {
    try {
      const refundResult = await processPaidBookingRefund(
        activeBooking,
        "Listing deleted by host",
        { cancellationFee: 0 },
      );
      activeBooking.status = "cancelled";
      await activeBooking.save();
      refundedBookings.push(activeBooking);
      if (refundResult.refunded) {
        refundedBookingsCount += 1;
      }
    } catch (err) {
      req.flash(
        "error",
        err?.error?.description ||
          err?.message ||
          "Unable to refund an active paid booking on this listing right now. Listing was not deleted.",
      );
      return res.redirect(redirectTarget);
    }
  }

  const listingFallback = {
    title: listing.title,
    location: listing.location,
    country: listing.country,
  };

  const deletedListing = await Listing.findByIdAndDelete(id);
  if (!deletedListing) {
    req.flash("error", "Listing you requested does not exist or was removed.");
    return res.redirect(redirectTarget);
  }

  // Clean up Cloudinary photos, stale wishlist entries, and notify refunded guests.
  const filenames = collectListingFilenames(deletedListing);
  const cleanupTasks = [
    User.updateMany(
      { wishlist: deletedListing._id },
      { $pull: { wishlist: deletedListing._id } },
    ),
    ...filenames.map((filename) => cloudinary.uploader.destroy(filename)),
    ...refundedBookings.map((refundedBooking) =>
      mailerService.sendBookingStatusUpdateEmail(refundedBooking._id, {
        eventType: "listing_deleted",
        listingFallback,
      }),
    ),
  ];
  await Promise.allSettled(cleanupTasks);

  req.flash(
    "success",
    refundedBookingsCount > 0
      ? `Listing deleted, and ${refundedBookingsCount} paid ${refundedBookingsCount === 1 ? "booking was" : "bookings were"} cancelled and refunded.`
      : "Listing deleted!",
  );
  res.redirect(redirectTarget);
};

module.exports.index = async (req, res) => {
  const q = (req.query.q || "").trim();
  const category = (req.query.category || "").trim();
  const country = (req.query.country || "").trim();
  const { sort } = req.query;
  const filter = {};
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
    Listing.distinct("country"),
  ]);

  const countries = [
    ...new Set(rawCountries.map((item) => (item || "").trim()).filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b));

  if (q && !category && !country && allListings.length === 0) {
    req.flash(
      "error",
      "No listings found for this location. Try a different search.",
    );
    return res.redirect("/listings");
  }
  res.render("listings/index.ejs", {
    allListings,
    q,
    category,
    country,
    countries,
    sort,
  });
};
