const Listing = require("../models/listing");
const mongoose = require("mongoose");
const mbxGeocoding = require("@mapbox/mapbox-sdk/services/geocoding");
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
  return [cleanTitle, cleanLocation].filter(Boolean).join(" · ").slice(0, 80) || "Stay";
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isValidListingIdOrRedirect(id, req, res) {
  if (mongoose.isValidObjectId(id)) return true;
  req.flash("error", "Invalid listing link.");
  res.redirect("/listings");
  return false;
}

module.exports.renderNewForm = (req, res) => {
  res.render("listings/new");
};

module.exports.renderWishlist = async (req, res) => {
  const allListings = await Listing.find({}).populate("owner");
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
  // console.log(listing); // for showing the listing data
  res.render("listings/show.ejs", { listing, reviews: listing.reviews });
};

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

  const listingData = { ...req.body.listing };
  if (!listingData.category?.trim()) {
    listingData.category = buildDefaultCategory(listingData.title, rawLocation);
  }
  const newListing = new Listing(listingData);
  newListing.owner = req.user._id;
  newListing.images = uploadedImages;
  newListing.image = uploadedImages[0];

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
  let savedListing = await newListing.save();

  console.log(savedListing);
  req.flash("success", "New listings created!");
  res.redirect(`/listings`);
};

module.exports.editListing = async (req, res) => {
  const { id } = req.params;
  if (!isValidListingIdOrRedirect(id, req, res)) return;

  const listing = await Listing.findById(id);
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

  // Fetch distinct categories from the database
  const categories = await Listing.distinct("category");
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

  listing.set({ ...req.body.listing, location: nextLocation, country: nextCountry });
  if (!listing.category?.trim()) {
    listing.category = buildDefaultCategory(listing.title, nextLocation);
  }

  // If location changed, update geometry for Mapbox
  const didLocationChange =
    (nextLocation && nextLocation !== prevLocation) ||
    (nextCountry && nextCountry !== prevCountry);

  if (nextLocation && didLocationChange) {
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

  if (req.files?.length) {
    const newImages = req.files.map((file) => ({
      url: file.path,
      filename: file.filename,
    }));
    const existingImages = listing.images?.length
      ? listing.images
      : listing.image?.url
        ? [listing.image]
        : [];
    listing.images = [...existingImages, ...newImages].slice(0, 8);
    listing.image = listing.images[0];
  }

  await listing.save();
  req.flash("success", "Listing updated!");

  // res.redirect("/listings");
  res.redirect(`/listings/${id}`);
};

module.exports.destoryListing = async (req, res) => {
  const { id } = req.params;
  if (!isValidListingIdOrRedirect(id, req, res)) return;

  const deletedListing = await Listing.findByIdAndDelete(id);
  if (!deletedListing) {
    req.flash("error", "Listing you requested does not exist or was removed.");
    return res.redirect("/listings");
  }
  req.flash("success", "Listing deleted!");
  res.redirect("/listings");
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

  let query = Listing.find(filter).populate({ path: "reviews", select: "rating" });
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
