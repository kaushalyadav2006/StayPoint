const express = require("express");
const passport = require("passport");
const router = express.Router();
const User = require("../models/user");
const wrapAsync = require("../utils/wrapAsync.js");
const {
  saveRedirectUrl,
  isloggedIn,
  isHost,
  isGuest,
  isOwner,
  authLimiter,
  recoveryRequestLimiter,
  recoveryVerifyLimiter,
  paymentLimiter,
  pinVerifyLimiter,
} = require("../middleware.js");
const userController = require("../controllers/user.js");
const bookingController = require("../controllers/bookings.js");
const multer = require("multer");
const { storage } = require("../cloudConfig.js");
const upload = multer({
  storage,
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },
});

router
  .route("/signup")
  .get(userController.renderSignUpform)
  .post(authLimiter, wrapAsync(userController.signUp));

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

router.get("/forgot", wrapAsync(userController.renderForgotForm));
router.post(
  "/forgot/request-otp",
  recoveryRequestLimiter,
  wrapAsync(userController.requestRecoveryOtp),
);
router.post(
  "/forgot/verify-otp",
  recoveryVerifyLimiter,
  wrapAsync(userController.verifyRecoveryOtp),
);
router.post(
  "/forgot/reset-password",
  recoveryVerifyLimiter,
  wrapAsync(userController.resetPasswordWithToken),
);
router.post("/forgot/restart", userController.restartRecoveryFlow);
router
  .route("/reset-password/:token")
  .get(wrapAsync(userController.renderResetPasswordForm))
  .post(recoveryVerifyLimiter, wrapAsync(userController.resetPasswordWithToken));

router.get("/logout", userController.logout);
router.get("/profile", isloggedIn, wrapAsync(userController.renderProfile));
router.post(
  "/profile/update",
  isloggedIn,
  upload.single("profilePicture"),
  wrapAsync(userController.updateProfile),
);
router.post(
  "/profile/become-host",
  isloggedIn,
  authLimiter,
  wrapAsync(userController.becomeHost),
);
router.post(
  "/profile/switch-mode",
  isloggedIn,
  userController.switchAccountMode,
);
router.post(
  "/profile/settings/email/request-otp",
  isloggedIn,
  authLimiter,
  wrapAsync(userController.requestEmailChangeOtp),
);
router.post(
  "/profile/settings/email/resend",
  isloggedIn,
  authLimiter,
  wrapAsync(userController.resendEmailChangeOtp),
);
router.post(
  "/profile/settings/email/verify",
  isloggedIn,
  authLimiter,
  wrapAsync(userController.verifyEmailChangeOtp),
);
router.post(
  "/profile/settings/email/cancel",
  isloggedIn,
  wrapAsync(userController.cancelEmailChangeOtp),
);
router.post(
  "/profile/settings/email",
  isloggedIn,
  authLimiter,
  wrapAsync(userController.requestEmailChangeOtp),
);
router.post(
  "/profile/settings/phone",
  isloggedIn,
  wrapAsync(userController.updateSettingsPhone),
);
router.post(
  "/profile/settings/password",
  isloggedIn,
  wrapAsync(userController.updateSettingsPassword),
);
router.post(
  "/profile/settings/preferences",
  isloggedIn,
  wrapAsync(userController.updateSettingsPreferences),
);
router.post(
  "/profile/listings/pause",
  isHost,
  wrapAsync(userController.pauseAllHostListings),
);
router
  .route("/profile/account")
  .delete(
    isloggedIn,
    authLimiter,
    wrapAsync(userController.deleteAccount),
  );
router.post(
  "/profile/delete-account",
  isloggedIn,
  authLimiter,
  wrapAsync(userController.deleteAccount),
);
router.get(
  "/profile/listings",
  isHost,
  wrapAsync(userController.renderMyListings),
);
router.post(
  "/profile/listings/:id/price",
  isHost,
  isOwner,
  wrapAsync(userController.updateListingQuickPrice),
);
router
  .route("/profile/avatar")
  .post(
    isloggedIn,
    upload.single("profilePicture"),
    wrapAsync(userController.updateProfilePicture),
  )
  .delete(isloggedIn, wrapAsync(userController.removeProfilePicture));
router.get("/bookings", isGuest, wrapAsync(userController.renderBookings));
router.get(
  "/bookings/:id",
  isGuest,
  wrapAsync(bookingController.renderBookingDetails),
);
router.post(
  "/bookings/:id/payment/order",
  paymentLimiter,
  isGuest,
  wrapAsync(bookingController.createBookingPaymentOrder),
);
router.post(
  "/bookings/:id/payment/verify",
  paymentLimiter,
  isGuest,
  wrapAsync(bookingController.verifyBookingPayment),
);
router.post(
  "/bookings/:id/payment/failed",
  paymentLimiter,
  isGuest,
  wrapAsync(bookingController.recordFailedPayment),
);
router.get(
  "/bookings/:id/receipt",
  isGuest,
  wrapAsync(bookingController.downloadBookingReceipt),
);
router.post(
  "/bookings/:id/extensions/check",
  isGuest,
  wrapAsync(bookingController.checkBookingExtension),
);
router.post(
  "/bookings/:id/extensions/hold",
  paymentLimiter,
  isGuest,
  wrapAsync(bookingController.createBookingExtensionHold),
);
router.post(
  "/bookings/:id/extensions/:holdId/verify",
  paymentLimiter,
  isGuest,
  wrapAsync(bookingController.verifyBookingExtensionPayment),
);
router.post(
  "/bookings/:id/extensions/:holdId/fail",
  paymentLimiter,
  isGuest,
  wrapAsync(bookingController.failOrCancelBookingExtensionHold),
);
router
  .route("/bookings/:id/cancel")
  .post(isGuest, wrapAsync(bookingController.cancelBooking))
  .patch(isGuest, wrapAsync(bookingController.cancelBooking));
router.get(
  "/host/bookings",
  isHost,
  wrapAsync(bookingController.renderHostBookings),
);
router.post(
  "/host/bookings/:id/confirm",
  isHost,
  wrapAsync(bookingController.updateBookingStatus),
);
router.post(
  "/host/bookings/:id/decline",
  isHost,
  wrapAsync(bookingController.updateBookingStatus),
);
router.post(
  "/host/bookings/:id/timing-request/decision",
  isHost,
  wrapAsync(bookingController.decideBookingTimingRequest),
);

router.get("/privacy", userController.renderPrivacyPage);
router.get("/terms", userController.renderTermsPage);

router.post(
  "/bookings/:id/checkin/verify-pin",
  pinVerifyLimiter,
  isloggedIn,
  wrapAsync(bookingController.verifyBookingCheckInPin),
);

router.post(
  "/bookings/:id/guests",
  isloggedIn,
  wrapAsync(bookingController.upsertBookingGuest),
);

router.post(
  "/bookings/:id/guests/:guestIndex/remove",
  isloggedIn,
  wrapAsync(bookingController.removeBookingGuest),
);

router.delete(
  "/bookings/:id/guests/:guestIndex",
  isloggedIn,
  wrapAsync(bookingController.removeBookingGuest),
);

router.post(
  "/bookings/:id/lead-guest/request",
  isloggedIn,
  wrapAsync(bookingController.requestLeadGuestChange),
);

router.post(
  "/bookings/:id/lead-guest/decision",
  isloggedIn,
  isHost,
  wrapAsync(bookingController.decideLeadGuestChange),
);

router.get(
  "/host/listings/:id/calendar",
  isloggedIn,
  isHost,
  wrapAsync(bookingController.renderHostListingCalendar),
);

router.post(
  "/host/listings/:id/blocks",
  isloggedIn,
  isHost,
  wrapAsync(bookingController.createHostBlock),
);

router.post(
  "/host/listings/:id/blocks/:blockId/release",
  isloggedIn,
  isHost,
  wrapAsync(bookingController.releaseHostBlock),
);

router.post(
  "/host/listings/:id/guide",
  isloggedIn,
  isHost,
  wrapAsync(bookingController.updateListingCheckInGuide),
);

router.post(
  "/host/listings/:id/settings",
  isloggedIn,
  isHost,
  wrapAsync(bookingController.updateListingCapacityAndDiscounts),
);

module.exports = router;
