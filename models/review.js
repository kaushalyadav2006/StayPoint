const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const reviewSchema = new Schema({
  name: {
    type: String,
    required: true,
    trim: true,
  },
  comment: String,
  rating: {
    type: Number,
    min: 1,
    max: 5,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  author: {
    type: Schema.Types.ObjectId,
    ref: "User",
  },
  listing: {
    type: Schema.Types.ObjectId,
    ref: "Listing",
    index: true,
  },
  booking: {
    type: Schema.Types.ObjectId,
    ref: "Booking",
  },
  verifiedStay: {
    type: Boolean,
    default: false,
  },
});

reviewSchema.index({ booking: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model("Review", reviewSchema);
