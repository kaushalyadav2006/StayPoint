const mongoose = require("mongoose");
const Review = require("./review.js");
const { required } = require("joi");
const Schema = mongoose.Schema;

const listingSchema = new Schema({
  title: { type: String, required: true },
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
  totalRooms: {
    type: Number,
    default: 1,
    min: 1,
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
});
listingSchema.post("findOneAndDelete", async (listing) => {
  if (listing) {
    await Review.deleteMany({ _id: { $in: listing.reviews } });
    const BookingModel = mongoose.models.Booking || require("./booking.js");
    const todayUtc = new Date();
    todayUtc.setUTCHours(0, 0, 0, 0);
    await BookingModel.deleteMany({
      listing: listing._id,
      status: "awaiting_payment",
    });
    await BookingModel.updateMany(
      {
        listing: listing._id,
        status: { $in: ["pending", "requested", "confirmed"] },
        checkOut: { $gt: todayUtc },
      },
      { $set: { status: "cancelled" } },
    );
  }
});

const Listing = mongoose.model("Listing", listingSchema);
module.exports = Listing;
