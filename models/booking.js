const mongoose = require("mongoose");
const Schema = mongoose.Schema;
const guestDetailSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    category: {
      type: String,
      enum: ["adult", "child", "infant"],
      default: "adult",
    },
    age: { type: Number, min: 0, max: 120, default: null },
    gender: {
      type: String,
      enum: ["male", "female", "prefer-not-to-say", ""],
      default: "",
    },
    isPrimary: { type: Boolean, default: false },
    nationality: { type: String, trim: true, maxlength: 60, default: "Indian" },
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
      required: false,
      default: "",
      trim: true,
      lowercase: true,
      validate: {
        validator: (value) =>
          !value || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value).trim()),
        message: "Please enter a valid email address.",
      },
    },
    guestPhone: {
      type: String,
      required: true,
      trim: true,
      match: [/^\d{10}$/, "Phone number must be exactly 10 digits."],
    },
    bookingForSomeoneElse: {
      type: Boolean,
      default: false,
    },
    checkIn: {
      type: Date,
      required: true,
    },
    checkOut: {
      type: Date,
      required: true,
    },
    startAt: {
      type: Date,
      required: true,
    },
    endAt: {
      type: Date,
      required: true,
    },
    guests: {
      type: Number,
      required: true,
      min: 1,
    },
    roomsBooked: {
      type: Number,
      min: 1,
      default: 1,
    },
    arrivalTime: {
      type: String,
      trim: true,
      maxlength: 20,
      default: "",
    },
    specialRequests: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    timingRequest: {
      earlyCheckInRequested: { type: Boolean, default: false },
      lateCheckOutRequested: { type: Boolean, default: false },
      status: {
        type: String,
        enum: ["none", "pending", "approved", "declined"],
        default: "none",
      },
      reviewedAt: { type: Date },
      reviewedBy: { type: Schema.Types.ObjectId, ref: "User" },
      hostNote: { type: String, trim: true, maxlength: 300, default: "" },
    },
    guestCounts: {
      adults: { type: Number, min: 1, default: 1 },
      children: { type: Number, min: 0, default: 0 },
      infants: { type: Number, min: 0, default: 0 },
    },
    childChargeAmount: {
      type: Number,
      min: 0,
      default: 0,
    },
    infantChargeAmount: {
      type: Number,
      min: 0,
      default: 0,
    },
    checkInVerification: {
      status: {
        type: String,
        enum: ["not_submitted", "pending_review", "verified", "rejected"],
        default: "not_submitted",
      },
      submittedAt: { type: Date },
      reviewedAt: { type: Date },
      reviewedBy: { type: Schema.Types.ObjectId, ref: "User" },
      rejectionReason: { type: String, trim: true, maxlength: 300, default: "" },
      guestDocs: [
        {
          guestName: { type: String, required: true, trim: true, maxlength: 80 },
          idType: {
            type: String,
            required: true,
            enum: ["aadhaar", "passport", "driving_license", "voter_id"],
          },
          encryptedIdNumber: { type: String, required: true },
          maskedIdNumber: { type: String, required: true },
          nationality: { type: String, trim: true, maxlength: 60, default: "Indian" },
          city: { type: String, trim: true, maxlength: 80, default: "" },
          submittedAt: { type: Date, default: Date.now },
        },
      ],
    },
    leadGuestChange: {
      requestedName: { type: String, trim: true, maxlength: 80 },
      requestedEmail: { type: String, trim: true, lowercase: true },
      requestedPhone: { type: String, trim: true },
      reason: { type: String, trim: true, maxlength: 300 },
      verifiedByGuest: { type: Boolean, default: false },
      status: {
        type: String,
        enum: ["none", "pending_approval", "approved", "rejected"],
        default: "none",
      },
      requestedAt: { type: Date },
      reviewedAt: { type: Date },
      reviewedBy: { type: Schema.Types.ObjectId, ref: "User" },
      reviewNotes: { type: String, trim: true, maxlength: 300 },
    },
    guestAuditLog: [
      {
        action: { type: String, trim: true },
        actorId: { type: Schema.Types.ObjectId, ref: "User" },
        actorRole: { type: String, trim: true },
        summary: { type: String, trim: true, maxlength: 300 },
        at: { type: Date, default: Date.now },
      },
    ],
    baseSubtotal: {
      type: Number,
      min: 0,
    },
    discountPercent: {
      type: Number,
      min: 0,
      max: 80,
      default: 0,
    },
    discountLabel: {
      type: String,
      trim: true,
      default: "",
    },
    discountAmount: {
      type: Number,
      min: 0,
      default: 0,
    },
    subtotal: {
      type: Number,
      min: 0,
    },
    gstRate: {
      type: Number,
      min: 0,
      max: 1,
    },
    gstAmount: {
      type: Number,
      min: 0,
    },
    totalAmount: {
      type: Number,
      required: true,
      min: 1,
    },
    platformCommissionRate: {
      type: Number,
      min: 0,
      max: 1,
      default: 0.1,
    },
    platformCommissionAmount: {
      type: Number,
      min: 0,
      default: 0,
    },
    hostNetEarnings: {
      type: Number,
      min: 0,
      default: 0,
    },
    payoutStatus: {
      type: String,
      enum: ["pending", "paid_out", "reversed"],
      default: "pending",
    },
    status: {
      type: String,
      enum: ["held", "awaiting_payment", "pending", "confirmed", "declined", "cancelled"],
      default: "pending",
    },
    heldAt: {
      type: Date,
    },
    holdExpiresAt: {
      type: Date,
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
    refundIds: [
      {
        type: String,
        trim: true,
      },
    ],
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
    checkInSecret: {
      type: String,
      trim: true,
    },
    checkInPinHash: {
      type: String,
      trim: true,
    },
    checkInVerifyAttempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    checkInVerifyLockedUntil: {
      type: Date,
    },
    checkedInAt: {
      type: Date,
    },
    reviewId: {
      type: Schema.Types.ObjectId,
      ref: "Review",
    },
    extensionCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    roomChangeNotice: {
      type: Boolean,
      default: false,
    },
    extensions: [
      {
        holdId: { type: Schema.Types.ObjectId, ref: "BookingExtensionHold" },
        oldEndAt: { type: Date, required: true },
        newEndAt: { type: Date, required: true },
        oldCheckOut: { type: Date },
        newCheckOut: { type: Date },
        extensionType: { type: String },
        durationLabel: { type: String },
        pricingMode: { type: String },
        pricingRuleLabel: { type: String },
        hourlyRateApplied: { type: Number, min: 0 },
        minChargeApplied: { type: Number, min: 0 },
        baseSubtotal: { type: Number, min: 0 },
        discountPercent: { type: Number, min: 0, max: 80 },
        discountLabel: { type: String },
        discountAmount: { type: Number, min: 0 },
        subtotal: { type: Number, min: 0 },
        gstRate: { type: Number, min: 0, max: 1 },
        gstAmount: { type: Number, min: 0 },
        amount: { type: Number, min: 1 },
        roomReassignmentRequired: { type: Boolean, default: false },
        razorpayOrderId: { type: String, trim: true },
        razorpayPaymentId: { type: String, trim: true },
        refundId: { type: String, trim: true },
        paidAt: { type: Date },
      },
    ],
  },
  { timestamps: true },
);

const IST_OFFSET_MS = 330 * 60 * 1000;

function normalizeToIstMidnight(value) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return null;
  const ist = new Date(value.getTime() + IST_OFFSET_MS);
  return new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) -
      IST_OFFSET_MS,
  );
}

function toValidDate(value) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function buildDefaultStayTimestamp(dateValue, hourIst) {
  const istDay = normalizeToIstMidnight(dateValue);
  if (!istDay) return null;
  const shifted = new Date(istDay.getTime() + IST_OFFSET_MS);
  return new Date(
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
      hourIst,
      0,
      0,
      0,
    ) - IST_OFFSET_MS,
  );
}

bookingSchema.pre("validate", function () {
  const rawStartAt = toValidDate(this.startAt);
  const rawEndAt = toValidDate(this.endAt);
  const rawCheckIn = toValidDate(this.checkIn);
  const rawCheckOut = toValidDate(this.checkOut);

  const normalizedCheckIn = normalizeToIstMidnight(rawCheckIn || rawStartAt);
  const normalizedCheckOut = normalizeToIstMidnight(rawCheckOut || rawEndAt);

  if (normalizedCheckIn) this.checkIn = normalizedCheckIn;
  if (normalizedCheckOut) this.checkOut = normalizedCheckOut;

  const resolvedStartAt = rawStartAt || buildDefaultStayTimestamp(normalizedCheckIn, 14);
  const resolvedEndAt = rawEndAt || buildDefaultStayTimestamp(normalizedCheckOut, 11);

  if (resolvedStartAt) this.startAt = resolvedStartAt;
  if (resolvedEndAt) this.endAt = resolvedEndAt;

  if (resolvedStartAt && resolvedEndAt && resolvedEndAt <= resolvedStartAt) {
    this.invalidate("endAt", "End time must be after start time.");
  }
  if (
    !rawStartAt &&
    !rawEndAt &&
    normalizedCheckIn &&
    normalizedCheckOut &&
    normalizedCheckOut <= normalizedCheckIn
  ) {
    this.invalidate("checkOut", "Check-out date must be after check-in date.");
  }
});

bookingSchema.index({ listing: 1, status: 1, checkIn: 1, checkOut: 1 });
bookingSchema.index({ listing: 1, status: 1, startAt: 1, endAt: 1 });
bookingSchema.index({ guest: 1, status: 1, checkIn: 1, checkOut: 1 });
bookingSchema.index({ guest: 1, status: 1, startAt: 1, endAt: 1 });
bookingSchema.index({ status: 1, holdExpiresAt: 1 });
bookingSchema.index({ razorpayOrderId: 1 }, { sparse: true });
bookingSchema.index({ razorpayPaymentId: 1 }, { sparse: true });

module.exports = mongoose.model("Booking", bookingSchema);
