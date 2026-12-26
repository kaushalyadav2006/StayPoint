const express = require("express");
const router = express.Router();
const Listing = require("../models/listing.js");
const Review = require("../models/review.js");
const wrapAsync = require("../utils/wrapAsync.js");

const flash = require("connect-flash");
const {
  isloggedIn,
  isHost,
  isGuest,
  isOwner,
  validateListing,
  validateBooking,
  paymentLimiter,
} = require("../middleware.js");
const listingController = require("../controllers/listings.js");
const bookingController = require("../controllers/bookings.js");

const multer = require("multer");
const { storage } = require("../cloudConfig.js");
const upload = multer({ storage }); //destination to save photo like a folder

//Index Route //CREATE ROUTE
router.route("/").get(wrapAsync(listingController.index)).post(
  isHost,

  upload.array("listing[images]", 8),
  validateListing,
  wrapAsync(listingController.createNewListing),
);

//NEW ROUTE
router.get("/new", isHost, listingController.renderNewForm);
router.get("/wishlist", isGuest, wrapAsync(listingController.renderWishlist));
router.get("/suggestions", wrapAsync(listingController.getLocationSuggestions));

router.get("/:id/booking-quote", wrapAsync(bookingController.getListingBookingQuote));
router.post("/:id/booking-quote", wrapAsync(bookingController.getListingBookingQuote));

router.get(
  "/:id/book",
  isGuest,
  (req, res) => res.redirect(`/listings/${req.params.id}#booking`),
);

router.post(
  "/:id/bookings/payment/order",
  paymentLimiter,
  isGuest,
  validateBooking,
  wrapAsync(bookingController.createPreBookingPaymentOrder),
);

router.post(
  "/:id/bookings/payment/verify",
  paymentLimiter,
  isGuest,
  wrapAsync(bookingController.verifyPreBookingPayment),
);

router.post(
  "/:id/bookings/payment/failed",
  paymentLimiter,
  isGuest,
  wrapAsync(bookingController.recordPreBookingPaymentFailure),
);

router.post(
  "/:id/bookings",
  isGuest,
  validateBooking,
  wrapAsync(bookingController.createBooking),
);

//Read : Show Route //UPDATE ROUTE //DELETE ROUTE
router
  .route("/:id")
  .get(wrapAsync(listingController.showListing))
  .put(
    isHost,
    isOwner,
    upload.array("listing[images]", 8),
    validateListing,
    wrapAsync(listingController.updateListing),
  )
  .delete(isHost, isOwner, wrapAsync(listingController.destroyListing));

//EDIT ROUTE
router.get(
  "/:id/edit",
  isHost,
  isOwner,
  wrapAsync(listingController.editListing),
);

module.exports = router;
