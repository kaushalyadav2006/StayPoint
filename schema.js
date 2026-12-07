const Joi = require("joi");
const review = require("./models/review");

module.exports.listingSchema = Joi.object({
  listing: Joi.object({
    title: Joi.string().required(),
    description: Joi.string().required(),
    location: Joi.string().required(),
    country: Joi.string().required(),
    price: Joi.number().required().min(0),
    totalRooms: Joi.number().integer().min(1).max(500).empty("").default(1),
    image: Joi.string().allow("", null),
    category: Joi.string().allow("", null),
  }).required(),
});

module.exports.reviewSchema = Joi.object({
  review: Joi.object({
    rating: Joi.number().required().min(1).max(5),
    comment: Joi.string().required(),
  }).required(),
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_10_DIGIT_REGEX = /^\d{10}$/;

module.exports.EMAIL_REGEX = EMAIL_REGEX;
module.exports.PHONE_10_DIGIT_REGEX = PHONE_10_DIGIT_REGEX;

module.exports.bookingSchema = Joi.object({
  booking: Joi.object({
    guestName: Joi.string().trim().min(2).max(80).required().messages({
      "string.min": "Full name must be at least 2 characters.",
      "string.empty": "Please enter your full name.",
    }),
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
    checkIn: Joi.date().required().messages({
      "date.base": "Please select a valid check-in date.",
      "any.required": "Please select a check-in date.",
    }),
    checkOut: Joi.date().greater(Joi.ref("checkIn")).required().messages({
      "date.greater": "Check-out date must be after check-in date.",
      "date.base": "Please select a valid check-out date.",
      "any.required": "Please select a check-out date.",
    }),
    guests: Joi.number().integer().min(1).max(50).required().messages({
      "number.min": "Select at least 1 guest.",
      "number.max": "Maximum 50 guests allowed.",
    }),
  }).required(),
});
