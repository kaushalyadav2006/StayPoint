const mongoose = require("mongoose");
const crypto = require("crypto");
const Review = require("./review.js");
const { required } = require("joi");
const Schema = mongoose.Schema;

function createListingSlug(listing) {
  const base = String(listing.title || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24)
    .replace(/-$/g, "");
  return `${base || "stay"}-${crypto.randomBytes(4).toString("hex")}`;
}

const listingSchema = new Schema({
  title: { type: String, required: true },
  slug: { type: String, trim: true, lowercase: true },
  description: String,
  image: {
    url: String,
    filename: String,
  },
  images: [
    {
      url: String,
      filename: String,
    },
  ],
  price: Number,
  gstRate: {
    type: Number,
    min: 0,
    max: 1,
    default: null,
  },
  totalRooms: {
    type: Number,
    default: 1,
    min: 1,
  },
  maxGuestsPerRoom: {
    type: Number,
    default: 2,
    min: 1,
    max: 20,
  },
  maxGuests: {
    type: Number,
    default: 2,
    min: 1,
  },
  guestPricing: {
    extraChildChargePerNight: { type: Number, default: 0, min: 0 },
    extraInfantChargePerNight: { type: Number, default: 0, min: 0 },
    idRequiredForCheckIn: { type: Boolean, default: true },
  },
  discounts: {
    longStay3Percent: { type: Number, default: 0, min: 0, max: 80 },
    weeklyPercent: { type: Number, default: 0, min: 0, max: 80 },
    monthlyPercent: { type: Number, default: 0, min: 0, max: 80 },
    weekdayPercent: { type: Number, default: 0, min: 0, max: 80 },
  },
  extensionPricing: {
    hourlyRate: { type: Number, default: null, min: 0 },
    minCharge: { type: Number, default: 0, min: 0 },
    hours6Percent: { type: Number, default: 30, min: 1, max: 100 },
    hours12Percent: { type: Number, default: 60, min: 1, max: 100 },
  },
  checkInGuide: {
    arrivalInstructions: { type: String, trim: true, maxlength: 1000, default: "" },
    directions: { type: String, trim: true, maxlength: 1000, default: "" },
    wifiName: { type: String, trim: true, maxlength: 120, default: "" },
    wifiPassword: { type: String, trim: true, maxlength: 120, default: "" },
    parkingInfo: { type: String, trim: true, maxlength: 400, default: "" },
    gateCode: { type: String, trim: true, maxlength: 120, default: "" },
    doorCode: { type: String, trim: true, maxlength: 120, default: "" },
  },
  turnoverBufferMinutes: {
    type: Number,
    default: 0,
    min: 0,
    max: 720,
  },
  hostEmail: {
    type: String,
    trim: true,
    lowercase: true,
    default: "",
    validate: {
      validator: (v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v),
      message: "Please enter a valid owner email address.",
    },
  },
  hostPhone: {
    type: String,
    trim: true,
    default: "",
    validate: {
      validator: (v) => !v || /^\d{10}$/.test(v),
      message: "Owner contact number must be exactly 10 digits.",
    },
  },
  location: String,
  country: String,
 category: String,
  reviews: [
    {
      type: Schema.Types.ObjectId,
      ref: "Review",
    },
  ],
  owner: {
    type: Schema.Types.ObjectId,
    ref: "User",
  },
  geometry: {
    type: {
      type: String, // Don't do `{ location: { type: String } }`
      enum: ["Point"], // 'location.type' must be 'Point'
      required: true,
    },
    coordinates: {
      type: [Number],
      required: true,
    },
  },
  bookingLockToken: {
    type: String,
    default: undefined,
  },
  bookingLockExpiresAt: {
    type: Date,
    default: undefined,
  },
  isArchived: {
    type: Boolean,
    default: false,
    index: true,
  },
  archivedAt: {
    type: Date,
    default: undefined,
  },
});

listingSchema.pre("validate", function () {
  if (!this.slug) this.slug = createListingSlug(this);
});

listingSchema.index({ slug: 1 }, { unique: true, sparse: true });

listingSchema.post("findOneAndDelete", async (listing) => {
  if (listing) {
    await Review.deleteMany({ _id: { $in: listing.reviews } });
    const BookingModel = mongoose.models.Booking || require("./booking.js");
    const BookingExtensionHoldModel =
      mongoose.models.BookingExtensionHold || require("./bookingExtensionHold.js");
    const HostBlockModel = mongoose.models.HostBlock || require("./hostBlock.js");
    const now = new Date();
    const istOffsetMs = 330 * 60 * 1000;
    const istNow = new Date(now.getTime() + istOffsetMs);
    const todayIst = new Date(
      Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()) -
        istOffsetMs,
    );
    await Promise.all([
      BookingModel.deleteMany({
        listing: listing._id,
        status: "awaiting_payment",
      }),
      BookingModel.updateMany(
        {
          listing: listing._id,
          status: { $in: ["pending", "requested", "confirmed", "held"] },
          $or: [
            { endAt: { $gt: now } },
            { endAt: { $exists: false }, checkOut: { $gt: todayIst } },
          ],
        },
        {
          $set: { status: "cancelled" },
          $unset: { holdExpiresAt: "" },
        },
      ),
      BookingExtensionHoldModel.updateMany(
        {
          listingId: listing._id,
          status: { $in: ["PENDING", "PAYMENT_PROCESSING"] },
        },
        {
          $set: { status: "CANCELLED" },
        },
      ),
      HostBlockModel.updateMany(
        {
          listingId: listing._id,
          status: "ACTIVE",
        },
        {
          $set: { status: "RELEASED", releasedAt: now },
        },
      ),
    ]);
  }
});

const Listing = mongoose.model("Listing", listingSchema);
module.exports = Listing;
