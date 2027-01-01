const Joi = require("joi");
const review = require("./models/review");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_10_DIGIT_REGEX = /^\d{10}$/;
const GUEST_GENDERS = [
  "male",
  "female",
  "prefer-not-to-say",
];

function normalizePhoneDigits(rawValue) {
  let cleaned = String(rawValue || "")
    .trim()
    .replace(/[\s\-().]/g, "");
  if (cleaned.startsWith("+")) {
    cleaned = cleaned.slice(1);
  }
  if (/^91\d{10}$/.test(cleaned)) {
    cleaned = cleaned.slice(2);
  } else if (/^0\d{10}$/.test(cleaned)) {
    cleaned = cleaned.slice(1);
  }
  return cleaned;
}

module.exports.listingSchema = Joi.object({
  listing: Joi.object({
    title: Joi.string().required(),
    description: Joi.string().required(),
    location: Joi.string().required(),
    country: Joi.string().required(),
    price: Joi.number().required().min(0),
    gstRate: Joi.any()
      .custom(() => null)
      .optional(),
    totalRooms: Joi.number().integer().min(1).max(500).empty("").default(1),
    maxGuestsPerRoom: Joi.number().integer().min(1).max(20).empty("").default(2),
    maxGuests: Joi.number().integer().min(1).max(10000).empty("").optional(),
    guestPricing: Joi.object({
      idRequiredForCheckIn: Joi.any().optional(),
    }).optional(),
    discounts: Joi.object({
      longStay3Percent: Joi.number().min(0).max(80).empty("").default(0),
      weeklyPercent: Joi.number().min(0).max(80).empty("").default(0),
    }).optional(),
    extensionPricing: Joi.object({
      hours6Percent: Joi.number().min(1).max(100).empty("").default(30),
      hours12Percent: Joi.number().min(1).max(100).empty("").default(60),
    }).optional(),
    checkInGuide: Joi.object({
      arrivalInstructions: Joi.string().trim().max(1000).allow("", null),
      directions: Joi.string().trim().max(1000).allow("", null),
      parkingInfo: Joi.string().trim().max(400).allow("", null),
    }).optional(),
    hostEmail: Joi.string()
      .trim()
      .lowercase()
      .allow("", null)
      .custom((value, helpers) => {
        if (!value) return "";
        if (!EMAIL_REGEX.test(value)) return helpers.error("string.email");
        return value;
      })
      .messages({
        "string.email":
          "Please enter a valid owner email address (e.g. name@example.com).",
      }),
    hostPhone: Joi.string()
      .trim()
      .allow("", null)
      .custom((value, helpers) => {
        if (!value) return "";
        if (!PHONE_10_DIGIT_REGEX.test(value))
          return helpers.error("string.pattern.base");
        return value;
      })
      .messages({
        "string.pattern.base":
          "Owner contact number must be exactly 10 digits.",
      }),
    longitude: Joi.number().min(-180).max(180).empty("").optional(),
    latitude: Joi.number().min(-90).max(90).empty("").optional(),
    coordsPinned: Joi.string().valid("true", "false", "").optional(),
    photoOrder: Joi.string().allow("", null).optional(),
    image: Joi.string().allow("", null),
    category: Joi.string().allow("", null),
  }).required(),
});

module.exports.reviewSchema = Joi.object({
  review: Joi.object({
    rating: Joi.number().required().min(1).max(5),
    comment: Joi.string().required(),
    bookingId: Joi.string().trim().allow("", null).optional(),
  }).required(),
});

module.exports.EMAIL_REGEX = EMAIL_REGEX;
module.exports.PHONE_10_DIGIT_REGEX = PHONE_10_DIGIT_REGEX;

module.exports.bookingSchema = Joi.object({
  booking: Joi.object({
    guestName: Joi.string().trim().min(2).max(80).optional().messages({
      "string.min": "Full name must be at least 2 characters.",
      "string.empty": "Please enter your full name.",
    }),
    guestNames: Joi.alternatives()
      .try(
        Joi.array()
          .items(Joi.string().trim().min(2).max(80))
          .min(1)
          .max(50),
        Joi.string().trim().min(2).max(80),
      )
      .optional(),
    guestAges: Joi.alternatives()
      .try(
        Joi.array()
          .items(Joi.number().integer().min(0).max(120).allow("", null))
          .min(1)
          .max(50),
        Joi.number().integer().min(0).max(120).allow("", null),
      )
      .optional(),
    guestGenders: Joi.alternatives()
      .try(
        Joi.array().items(Joi.string().valid(...GUEST_GENDERS, "")).min(1).max(50),
        Joi.string().valid(...GUEST_GENDERS, ""),
      )
      .optional(),
    adults: Joi.number().integer().min(1).max(10000).optional(),
    children: Joi.number().integer().min(0).max(10000).optional(),
    infants: Joi.number().integer().min(0).max(10000).optional(),
    bookingForSomeoneElse: Joi.any().optional(),
    guestEmail: Joi.when("bookingForSomeoneElse", {
      is: Joi.valid(true, "true", "on", "1", 1),
      then: Joi.string()
        .trim()
        .lowercase()
        .allow("", null)
        .optional()
        .custom((value, helpers) => {
          if (!value) return "";
          if (!EMAIL_REGEX.test(value)) return helpers.error("string.email");
          return value;
        })
        .messages({
          "string.email":
            "Please enter a valid email address (e.g. name@example.com).",
        }),
      otherwise: Joi.string()
        .trim()
        .lowercase()
        .email({ tlds: { allow: true } })
        .pattern(EMAIL_REGEX)
        .required()
        .messages({
          "string.email":
            "Please enter a valid email address (e.g. name@example.com).",
          "string.pattern.base":
            "Please enter a valid email address (e.g. name@example.com).",
          "string.empty": "Please enter your email address.",
          "any.required": "Please enter your email address.",
        }),
    }),
    guestPhone: Joi.string()
      .trim()
      .required()
      .custom((value, helpers) => {
        const normalized = normalizePhoneDigits(value);
        if (!PHONE_10_DIGIT_REGEX.test(normalized)) {
          return helpers.error("string.pattern.base");
        }
        return normalized;
      })
      .messages({
        "string.pattern.base": "Phone number must be exactly 10 digits.",
        "string.empty": "Please enter a 10-digit phone number.",
        "any.required": "Please enter a 10-digit phone number.",
      }),
    checkIn: Joi.date().optional().messages({
      "date.base": "Please select a valid check-in date.",
    }),
    checkOut: Joi.date().min(Joi.ref("checkIn")).optional().messages({
      "date.min": "Check-out date cannot be before check-in date.",
      "date.base": "Please select a valid check-out date.",
    }),
    startAt: Joi.date().optional().messages({
      "date.base": "Please select a valid start date and time.",
    }),
    endAt: Joi.date().greater(Joi.ref("startAt")).optional().messages({
      "date.greater": "End time must be after start time.",
      "date.base": "Please select a valid end date and time.",
    }),
    startTime: Joi.string().trim().pattern(/^\d{2}:\d{2}$/).optional(),
    endTime: Joi.string().trim().pattern(/^\d{2}:\d{2}$/).optional(),
    roomsBooked: Joi.number().integer().min(1).max(500).optional(),
    arrivalTime: Joi.string().trim().max(20).allow("", null).optional(),
    specialRequests: Joi.string().trim().max(500).allow("", null).optional(),
    earlyCheckInRequested: Joi.any().optional(),
    lateCheckOutRequested: Joi.any().optional(),
    guests: Joi.number().integer().min(1).max(10000).required().messages({
      "number.min": "Select at least 1 guest.",
      "number.max": "Guest count exceeds allowed limit.",
    }),
  })
    .or("guestName", "guestNames")
    .or("checkIn", "startAt")
    .or("checkOut", "endAt")
    .required(),
});
