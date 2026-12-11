const Listing = require("../models/listing.js");
const NewArrival = require("../models/newArrival.js");
const {
  limit: NEW_ARRIVALS_LIMIT,
  initialListings,
} = require("../config/newArrivals.js");

let initialArrivalsPromise = null;

async function addNewArrival(listingId, addedAt = new Date()) {
  try {
    await NewArrival.findOneAndUpdate(
      { listing: listingId },
      { $set: { addedAt } },
      { upsert: true, setDefaultsOnInsert: true },
    );
  } catch (error) {
    if (error?.code !== 11000) throw error;
  }

  const expiredEntries = await NewArrival.find()
    .sort({ addedAt: -1, _id: -1 })
    .skip(NEW_ARRIVALS_LIMIT)
    .select("_id")
    .lean();

  if (expiredEntries.length) {
    await NewArrival.deleteMany({
      _id: { $in: expiredEntries.map((entry) => entry._id) },
    });
  }
}

async function ensureInitialNewArrivals() {
  const existingCount = await NewArrival.countDocuments();
  if (existingCount >= NEW_ARRIVALS_LIMIT) return;

  if (!initialArrivalsPromise) {
    initialArrivalsPromise = (async () => {
      const alreadySelected = await NewArrival.distinct("listing");
      const selectedIds = new Set(alreadySelected.map(String));
      for (const [index, selection] of initialListings.entries()) {
        const listing = await Listing.findOne(selection).select("_id");
        if (!listing || selectedIds.has(String(listing._id))) continue;
        const publicationDate =
          typeof listing._id?.getTimestamp === "function"
            ? listing._id.getTimestamp()
            : new Date(0);
        const addedAt = new Date(
          publicationDate.getTime() + initialListings.length - index,
        );
        await addNewArrival(listing._id, addedAt);
        selectedIds.add(String(listing._id));
      }
    })();
  }

  try {
    await initialArrivalsPromise;
  } finally {
    initialArrivalsPromise = null;
  }
}

async function getNewArrivals(count = NEW_ARRIVALS_LIMIT) {
  await ensureInitialNewArrivals();

  const entries = await NewArrival.find()
    .sort({ addedAt: -1, _id: -1 })
    .limit(count)
    .populate({
      path: "listing",
      populate: { path: "reviews", select: "rating" },
    })
    .lean();

  return entries
    .filter((entry) => entry.listing)
    .map(({ listing, addedAt }) => ({
      ...listing,
      newArrivalAddedAt: addedAt,
    }));
}

module.exports = {
  addNewArrival,
  getNewArrivals,
};
