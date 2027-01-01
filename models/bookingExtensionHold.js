const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const EXTENSION_HOLD_STATUSES = [
  "PENDING",
  "PAYMENT_PROCESSING",
  "PAID",
  "EXPIRED",
  "CANCELLED",
];

const bookingExtensionHoldSchema = new Schema(
  {
    bookingId: {
      type: Schema.Types.ObjectId,
      ref: "Booking",
      required: true,
      index: true,
    },
    listingId: {
      type: Schema.Types.ObjectId,
      ref: "Listing",
      required: true,
      index: true,
    },
    guestId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    roomsBooked: {
      type: Number,
      default: 1,
      min: 1,
      max: 500,
    },
    oldEndAt: {
      type: Date,
      required: true,
    },
    newEndAt: {
      type: Date,
      required: true,
    },
    oldCheckOut: {
      type: Date,
      required: true,
    },
    newCheckOut: {
      type: Date,
      required: true,
    },
    extensionType: {
      type: String,
      enum: ["hours_6", "hours_12", "night_1", "partial", "custom"],
      default: "custom",
    },
    durationLabel: {
      type: String,
      trim: true,
    },
    pricingMode: {
      type: String,
      enum: ["hourly", "nightly", "hybrid"],
      default: "hybrid",
    },
    pricingRuleLabel: {
      type: String,
      trim: true,
    },
    hourlyRateApplied: {
      type: Number,
      default: 0,
      min: 0,
    },
    minChargeApplied: {
      type: Number,
      default: 0,
      min: 0,
    },
    baseSubtotal: {
      type: Number,
      default: 0,
      min: 0,
    },
    discountPercent: {
      type: Number,
      default: 0,
      min: 0,
      max: 80,
    },
    discountLabel: {
      type: String,
      trim: true,
      default: "",
    },
    discountAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    subtotal: {
      type: Number,
      required: true,
      min: 0,
    },
    gstRate: {
      type: Number,
      required: true,
      min: 0,
      max: 1,
    },
    gstAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    amount: {
      type: Number,
      required: true,
      min: 1,
    },
    roomReassignmentRequired: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: EXTENSION_HOLD_STATUSES,
      default: "PENDING",
      index: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    razorpayOrderId: {
      type: String,
      trim: true,
    },
    razorpayPaymentId: {
      type: String,
      trim: true,
    },
    razorpaySignature: {
      type: String,
      trim: true,
    },
    paidAt: {
      type: Date,
    },
    cancelledAt: {
      type: Date,
    },
    refundId: {
      type: String,
      trim: true,
    },
    failureReason: {
      type: String,
      trim: true,
    },
  },
  { timestamps: true },
);

bookingExtensionHoldSchema.index({ listingId: 1, status: 1, expiresAt: 1 });
bookingExtensionHoldSchema.index({ razorpayOrderId: 1 }, { unique: true, sparse: true });
bookingExtensionHoldSchema.index({ razorpayPaymentId: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model("BookingExtensionHold", bookingExtensionHoldSchema);
module.exports.EXTENSION_HOLD_STATUSES = EXTENSION_HOLD_STATUSES;
