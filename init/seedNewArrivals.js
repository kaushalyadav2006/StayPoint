const mongoose = require("mongoose");
const path = require("path");

require("dotenv").config({
  path: path.join(__dirname, "..", ".env"),
  quiet: true,
});

const Listing = require("../models/listing.js");
const NewArrival = require("../models/newArrival.js");
const { initialListings } = require("../config/newArrivals.js");
const { addNewArrival } = require("../utils/newArrivals.js");

const applyChanges = process.argv.includes("--apply");
const mongoUrl = process.env.ATLASDB_URL || process.env.MONGO_URI;

async function main() {
  if (!mongoUrl) {
    throw new Error("Set ATLASDB_URL or MONGO_URI in the project .env file.");
  }
  await mongoose.connect(mongoUrl);

  const selectedListings = [];
  for (const selection of initialListings) {
    const listing = await Listing.findOne(selection).select("_id title location country");
    if (!listing) {
      throw new Error(
        `Could not find selected listing "${selection.title}" at ${selection.location}, ${selection.country}.`,
      );
    }
    selectedListings.push(listing);
  }

  const alreadySelected = await NewArrival.distinct("listing", {
    listing: { $in: selectedListings.map((listing) => listing._id) },
  });
  const existingIds = new Set(alreadySelected.map(String));
  const missingListings = selectedListings.filter(
    (listing) => !existingIds.has(String(listing._id)),
  );

  if (!applyChanges) {
    console.log(
      `Dry run: found all ${selectedListings.length} selected listings; ${missingListings.length} need to be added to New Arrivals. Run with --apply to seed them.`,
    );
    return;
  }

  const initialAddedAt = Date.now();
  for (const [index, listing] of missingListings.entries()) {
    await addNewArrival(listing._id, new Date(initialAddedAt - index));
  }

  const seededCount = await NewArrival.countDocuments({
    listing: { $in: selectedListings.map((listing) => listing._id) },
  });
  if (seededCount !== selectedListings.length) {
    throw new Error(
      `Expected all ${selectedListings.length} selected listings to be present; found ${seededCount}.`,
    );
  }

  console.log(
    `Seeded and verified all ${seededCount} selected New Arrivals listings.`,
  );
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close();
    }
  });
