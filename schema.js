const Joi = require("joi");
const review = require("./models/review");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_10_DIGIT_REGEX = /^\d{10}$/;
const GUEST_GENDERS = [
  "male",
  "female",
  "prefer-not-to-say",
];

module.exports.listingSchema = Joi.object({
  listing: Joi.object({
    title: Joi.string().required(),
    description: Joi.string().required(),
    location: Joi.string().required(),
    country: Joi.string().required(),
    price: Joi.number().required().min(0),
    gstRate: Joi.any()
      .custom((value, helpers) => {
        if (value === undefined || value === null || value === "") return null;
        if (value === 0 || value === "0") return 0;
        return helpers.error("any.invalid");
      })
      .optional(),
    totalRooms: Joi.number().integer().min(1).max(500).empty("").default(1),
    maxGuests: Joi.number().integer().min(1).max(50).empty("").default(4),
    guestPricing: Joi.object({
      extraChildChargePerNight: Joi.number().min(0).max(50000).empty("").default(0),
      extraInfantChargePerNight: Joi.number().min(0).max(50000).empty("").default(0),
      idRequiredForCheckIn: Joi.any().optional(),
    }).optional(),
    discounts: Joi.object({
      longStay3Percent: Joi.number().min(0).max(80).empty("").default(0),
      weeklyPercent: Joi.number().min(0).max(80).empty("").default(0),
      monthlyPercent: Joi.number().min(0).max(80).empty("").default(0),
      weekdayPercent: Joi.number().min(0).max(80).empty("").default(0),
    }).optional(),
    extensionPricing: Joi.object({
      hourlyRate: Joi.number().min(0).max(1000000).empty("").allow(null).default(null),
      minCharge: Joi.number().min(0).max(1000000).empty("").default(0),
      hours6Percent: Joi.number().min(1).max(100).empty("").default(30),
      hours12Percent: Joi.number().min(1).max(100).empty("").default(60),
    }).optional(),
    checkInGuide: Joi.object({
      arrivalInstructions: Joi.string().trim().max(1000).allow("", null),
      directions: Joi.string().trim().max(1000).allow("", null),
      wifiName: Joi.string().trim().max(120).allow("", null),
      wifiPassword: Joi.string().trim().max(120).allow("", null),
      parkingInfo: Joi.string().trim().max(400).allow("", null),
      gateCode: Joi.string().trim().max(120).allow("", null),
      doorCode: Joi.string().trim().max(120).allow("", null),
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
    adults: Joi.number().integer().min(1).max(50).optional(),
    children: Joi.number().integer().min(0).max(50).optional(),
    infants: Joi.number().integer().min(0).max(50).optional(),
    guestEmail: Joi.string()
      .trim()
      .email({ tlds: { allow: true } })
      .pattern(EMAIL_REGEX)
      .required()
      .messages({
        "string.email": "Please enter a valid email address (e.g. name@example.com).",
        "string.pattern.base": "Please enter a valid email address (e.g. name@example.com).",
        "string.empty": "Please enter your email address.",
      }),
    guestPhone: Joi.string()
      .trim()
      .pattern(PHONE_10_DIGIT_REGEX)
      .required()
      .messages({
        "string.pattern.base": "Phone number must be exactly 10 digits.",
        "string.empty": "Please enter a 10-digit phone number.",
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
    guests: Joi.number().integer().min(1).max(50).required().messages({
      "number.min": "Select at least 1 guest.",
      "number.max": "Maximum 50 guests allowed.",
    }),
  })
    .or("guestName", "guestNames")
    .or("checkIn", "startAt")
    .or("checkOut", "endAt")
    .required(),
});
