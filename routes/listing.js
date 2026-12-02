const express = require("express");
const router = express.Router();
const Listing = require("../models/listing.js");
const Review = require("../models/review.js");
const wrapAsync = require("../utils/wrapAsyc.js");

const flash = require("connect-flash");
const {
  isloggedIn,
  isOwner,
  validateListing,
  validateBooking,
} = require("../middleware.js");
const listingController = require("../controllers/listings.js");
const bookingController = require("../controllers/bookings.js");

const multer = require("multer");
const { storage } = require("../cloudConfig.js");
const upload = multer({ storage }); //destination to save photo like a folder

//Index Route //CREATE ROUTE
router.route("/").get(wrapAsync(listingController.index)).post(
  isloggedIn,

  upload.array("listing[images]", 8),
  validateListing,
  wrapAsync(listingController.createNewListing),
);

//NEW ROUTE
router.get("/new", isloggedIn, listingController.renderNewForm);
router.get("/wishlist", isloggedIn, wrapAsync(listingController.renderWishlist));

router.get(
  "/:id/book",
  isloggedIn,
  wrapAsync(bookingController.renderBookingPage),
);

router.post(
  "/:id/bookings",
  isloggedIn,
  validateBooking,
  wrapAsync(bookingController.createBooking),
);

//Read : Show Route //UPDATE ROUTE //DELETE ROUTE
router
  .route("/:id")
  .get(wrapAsync(listingController.showListing))
  .put(
    isloggedIn,
    isOwner,
    upload.array("listing[images]", 8),
    validateListing,
    wrapAsync(listingController.updateListing),
  )
  .delete(isloggedIn, isOwner, wrapAsync(listingController.destoryListing));

//EDIT ROUTE
router.get(
  "/:id/edit",
  isloggedIn,
  isOwner,
  wrapAsync(listingController.editListing),
);

module.exports = router;
