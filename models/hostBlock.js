const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const HOST_BLOCK_REASONS = [
  "Offline Booking",
  "Maintenance",
  "Personal Use",
];

const HOST_BLOCK_SCOPES = ["full_day", "date_range", "hourly"];
const HOST_BLOCK_STATUSES = ["ACTIVE", "RELEASED"];

const hostBlockSchema = new Schema(
  {
    listingId: {
      type: Schema.Types.ObjectId,
      ref: "Listing",
      required: true,
      index: true,
    },
    hostId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    startAt: {
      type: Date,
      required: true,
    },
    endAt: {
      type: Date,
      required: true,
    },
    blockScope: {
      type: String,
      enum: HOST_BLOCK_SCOPES,
      default: "date_range",
    },
    roomsBlocked: {
      type: Number,
      default: 1,
      min: 1,
      max: 500,
    },
    reason: {
      type: String,
      enum: HOST_BLOCK_REASONS,
      required: true,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: 400,
      default: "",
    },
    status: {
      type: String,
      enum: HOST_BLOCK_STATUSES,
      default: "ACTIVE",
      index: true,
    },
    releasedAt: {
      type: Date,
    },
  },
  { timestamps: true },
);

hostBlockSchema.index({ listingId: 1, status: 1, startAt: 1, endAt: 1 });

hostBlockSchema.pre("validate", function () {
  if (this.startAt && this.endAt && this.endAt <= this.startAt) {
    this.invalidate("endAt", "Block end time must be after start time.");
  }
});

module.exports = mongoose.model("HostBlock", hostBlockSchema);
module.exports.HOST_BLOCK_REASONS = HOST_BLOCK_REASONS;
module.exports.HOST_BLOCK_SCOPES = HOST_BLOCK_SCOPES;
module.exports.HOST_BLOCK_STATUSES = HOST_BLOCK_STATUSES;
