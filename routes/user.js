const express = require("express");
const passport = require("passport");
const router = express.Router();
const User = require("../models/user");
const wrapAsyc = require("../utils/wrapAsyc");
const {
  saveRedirectUrl,
  isloggedIn,
  isHost,
  isGuest,
  isOwner,
  authLimiter,
  paymentLimiter,
} = require("../middleware.js");
const userController = require("../controllers/user.js");
const bookingController = require("../controllers/bookings.js");
const multer = require("multer");
const { storage } = require("../cloudConfig.js");
const upload = multer({ storage });

router
  .route("/signup")
  .get(userController.renderSignUpform)
  .post(authLimiter, wrapAsyc(userController.signUp));

router
  .route("/login")
  .get(userController.renderLoginForm)
  .post(
    authLimiter,
    //passport provide an authentcate() function, which is used as route middlewares to authenticate request
    saveRedirectUrl,
    userController.normalizeLoginInput,
    passport.authenticate("local", {
      failureRedirect: "/login",
      failureFlash: true,
    }),
    userController.afterLoginMsg,
  );

router.get("/forgot", userController.renderForgotForm);
router.post("/forgot/username", authLimiter, wrapAsyc(userController.recoverUsername));
router.post("/forgot/password", authLimiter, wrapAsyc(userController.requestPasswordReset));
router
  .route("/reset-password/:token")
  .get(wrapAsyc(userController.renderResetPasswordForm))
  .post(authLimiter, wrapAsyc(userController.resetPasswordWithToken));

router.get("/logout", userController.logout);
router.get("/profile", isloggedIn, wrapAsyc(userController.renderProfile));
router.post("/profile/update", isloggedIn, wrapAsyc(userController.updateProfile));
router.post("/profile/become-host", isloggedIn, wrapAsyc(userController.becomeHost));
router.post(
  "/profile/settings/email",
  isloggedIn,
  wrapAsyc(userController.updateSettingsEmail),
);
router.post(
  "/profile/settings/password",
  isloggedIn,
  wrapAsyc(userController.updateSettingsPassword),
);
router.post(
  "/profile/settings/preferences",
  isloggedIn,
  wrapAsyc(userController.updateSettingsPreferences),
);
router.get(
  "/profile/listings",
  isHost,
  wrapAsyc(userController.renderMyListings),
);
router.post(
  "/profile/listings/:id/price",
  isHost,
  isOwner,
  wrapAsyc(userController.updateListingQuickPrice),
);
router
  .route("/profile/avatar")
  .post(
    isloggedIn,
    upload.single("profilePicture"),
    wrapAsyc(userController.updateProfilePicture),
  )
  .delete(isloggedIn, wrapAsyc(userController.removeProfilePicture));
router.get("/bookings", isGuest, wrapAsyc(userController.renderBookings));
router.get(
  "/bookings/:id",
  isGuest,
  wrapAsyc(bookingController.renderBookingDetails),
);
router.post(
  "/bookings/:id/payment/order",
  paymentLimiter,
  isGuest,
  wrapAsyc(bookingController.createBookingPaymentOrder),
);
router.post(
  "/bookings/:id/payment/verify",
  paymentLimiter,
  isGuest,
  wrapAsyc(bookingController.verifyBookingPayment),
);
router.post(
  "/bookings/:id/payment/failed",
  paymentLimiter,
  isGuest,
  wrapAsyc(bookingController.recordFailedPayment),
);
router.get(
  "/bookings/:id/receipt",
  isGuest,
  wrapAsyc(bookingController.downloadBookingReceipt),
);
router
  .route("/bookings/:id/cancel")
  .post(isGuest, wrapAsyc(bookingController.cancelBooking))
  .patch(isGuest, wrapAsyc(bookingController.cancelBooking));
router.get(
  "/host/bookings",
  isHost,
  wrapAsyc(bookingController.renderHostBookings),
);
router.post(
  "/host/bookings/:id/confirm",
  isHost,
  wrapAsyc(bookingController.updateBookingStatus),
);
router.post(
  "/host/bookings/:id/decline",
  isHost,
  wrapAsyc(bookingController.updateBookingStatus),
);

router.get("/privacy", userController.renderPrivacyPage);
router.get("/terms", userController.renderTermsPage);

module.exports = router;
