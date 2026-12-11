const mongoose = require("mongoose");
const Schema = mongoose.Schema;
const guestDetailSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    age: { type: Number, required: true, min: 0, max: 120 },
    gender: {
      type: String,
      required: true,
      enum: ["male", "female", "prefer-not-to-say"],
    },
  },
  { _id: false },
);

const bookingSchema = new Schema(
  {
    listing: {
      type: Schema.Types.ObjectId,
      ref: "Listing",
      required: true,
    },
    guest: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    guestName: {
      type: String,
      required: true,
      trim: true,
    },
    guestNames: {
      type: [String],
      default: [],
      validate: {
        validator: (names) =>
          names.every((name) => {
            const trimmedName = String(name || "").trim();
            return trimmedName.length >= 2 && trimmedName.length <= 80;
          }),
        message: "Guest names must be between 2 and 80 characters.",
      },
    },
    guestDetails: {
      type: [guestDetailSchema],
      default: [],
    },
    guestEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/, "Please enter a valid email address."],
    },
    guestPhone: {
      type: String,
      required: true,
      trim: true,
      match: [/^\d{10}$/, "Phone number must be exactly 10 digits."],
    },
    checkIn: {
      type: Date,
      required: true,
    },
    checkOut: {
      type: Date,
      required: true,
    },
    guests: {
      type: Number,
      required: true,
      min: 1,
    },
    totalAmount: {
      type: Number,
      required: true,
      min: 1,
    },
    status: {
      type: String,
      enum: ["awaiting_payment", "pending", "confirmed", "declined", "cancelled"],
      default: "pending",
    },
    confirmedAt: {
      type: Date,
    },
    paymentStatus: {
      type: String,
      enum: ["unpaid", "paid", "refunded"],
      default: "unpaid",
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
    refundId: {
      type: String,
      trim: true,
    },
    cancellationFee: {
      type: Number,
      default: 0,
      min: 0,
    },
    refundAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    refundedAt: {
      type: Date,
    },
    refundPendingAt: {
      type: Date,
    },
    lastPaymentFailure: {
      reason: { type: String, trim: true },
      code: { type: String, trim: true },
      orderId: { type: String, trim: true },
      paymentId: { type: String, trim: true },
      failedAt: { type: Date },
    },
    confirmationEmailSent: {
      type: Boolean,
      default: false,
    },
    confirmationEmailSentAt: {
      type: Date,
    },
    hostNotificationSent: {
      type: Boolean,
      default: false,
    },
    hostNotificationSentAt: {
      type: Date,
    },
  },
  { timestamps: true },
);

function normalizeToUtcMidnight(value) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return null;
  return new Date(
    Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()),
  );
}

bookingSchema.pre("validate", function () {
  const normalizedCheckIn = normalizeToUtcMidnight(this.checkIn);
  const normalizedCheckOut = normalizeToUtcMidnight(this.checkOut);

  if (normalizedCheckIn) this.checkIn = normalizedCheckIn;
  if (normalizedCheckOut) this.checkOut = normalizedCheckOut;

  if (normalizedCheckIn && normalizedCheckOut && normalizedCheckOut <= normalizedCheckIn) {
    this.invalidate("checkOut", "Check-out date must be after check-in date.");
  }
});

bookingSchema.index({ listing: 1, status: 1, checkIn: 1, checkOut: 1 });
bookingSchema.index({ guest: 1, status: 1, checkIn: 1, checkOut: 1 });
bookingSchema.index({ razorpayOrderId: 1 }, { sparse: true });
bookingSchema.index({ razorpayPaymentId: 1 }, { sparse: true });

module.exports = mongoose.model("Booking", bookingSchema);
