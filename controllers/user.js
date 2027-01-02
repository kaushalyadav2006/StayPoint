const crypto = require("crypto");
const mongoose = require("mongoose");
const User = require("../models/user");
const Listing = require("../models/listing");
const Booking = require("../models/booking.js");
const Review = require("../models/review.js");
const { cloudinary } = require("../cloudConfig.js");
const { EMAIL_REGEX, PHONE_10_DIGIT_REGEX } = require("../schema.js");
const { isHostUser } = require("../middleware.js");
const { canSwitchAccountMode } = require("../utils/accountMode.js");
const { canGuestCancelBooking } = require("./bookings.js");
const {
  getAccountDeletionEligibility,
  pauseHostListings,
  deleteAccountWithCleanup,
} = require("../utils/accountDeletion.js");
const mailerService = require("../utils/mailer.js");
const { sanitizeBookingContactForViewer } = require("../utils/privacy.js");

const SIGNUP_PASSWORD_REGEX =
  /^(?=.*[A-Za-z])(?=.*\d)(?=.*[^A-Za-z0-9\s])\S{8,}$/;

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const IST_OFFSET_MS = 330 * 60 * 1000;

function getTodayIst() {
  const istNow = new Date(Date.now() + IST_OFFSET_MS);
  return new Date(
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()) -
      IST_OFFSET_MS,
  );
}

function resolveDocTimestamp(doc) {
  if (!doc) return new Date(0);
  if (doc.updatedAt) return new Date(doc.updatedAt);
  if (doc.createdAt) return new Date(doc.createdAt);
  if (typeof doc._id?.getTimestamp === "function") {
    return doc._id.getTimestamp();
  }
  return new Date(0);
}

function refreshSessionAndRedirect(req, res, next, successMessage, redirectPath) {
  req.login(req.user, (err) => {
    if (err) return next(err);
    req.flash("success", successMessage);
    res.redirect(redirectPath);
  });
}

module.exports.renderSignUpform = (req, res) => {
  res.render("users/signup");
};

module.exports.signUp = async (req, res, next) => {
  try {
    const { username, email, phone, password, role } = req.body;
    const cleanUsername = String(username || "").trim();
    const cleanEmail = String(email || "").trim().toLowerCase();
    const rawPhone = String(phone || "").trim();
    const cleanPhone = rawPhone ? User.normalizePhoneDigits(rawPhone) : "";

    if (!cleanUsername) {
      req.flash("error", "Please choose a username.");
      return res.redirect("/signup");
    }

    if (!EMAIL_REGEX.test(cleanEmail)) {
      req.flash(
        "error",
        "Please enter a valid email address (e.g. name@example.com).",
      );
      return res.redirect("/signup");
    }

    if (rawPhone && !PHONE_10_DIGIT_REGEX.test(cleanPhone)) {
      req.flash("error", "Please enter a valid 10-digit mobile number.");
      return res.redirect("/signup");
    }

    if (!SIGNUP_PASSWORD_REGEX.test(String(password || ""))) {
      req.flash(
        "error",
        "Password must be at least 8 characters and include a letter, a number, and a special character.",
      );
      return res.redirect("/signup");
    }

    const existingEmailUser = await User.findOne({
      email: new RegExp(`^${escapeRegex(cleanEmail)}$`, "i"),
    });
    if (existingEmailUser) {
      req.flash("error", "Email already registered. Please log in.");
      return res.redirect("/signup");
    }

    if (cleanPhone) {
      const existingPhoneUser = await User.findOne({ phone: cleanPhone });
      if (existingPhoneUser) {
        req.flash("error", "Phone number already registered. Please log in.");
        return res.redirect("/signup");
      }
    }

    const allowedRoles = ["guest", "host"];
    const newUser = new User({
      email: cleanEmail,
      ...(cleanPhone ? { phone: cleanPhone } : {}),
      username: cleanUsername,
      role: allowedRoles.includes(role) ? role : "guest",
    });
    const registeredUser = await User.register(newUser, password);
    req.login(registeredUser, (err) => {
      if (err) {
        return next(err);
      }
      req.session.accountMode = isHostUser(registeredUser) ? "host" : "guest";
      req.flash("success", `Welcome to StayPoint, ${registeredUser.username}!`);
      res.redirect("/listings");
      void mailerService
        .sendWelcomeEmail({
          to: registeredUser.email,
          username: registeredUser.username,
        })
        .then((delivery) => {
          if (delivery.sent) {
            console.info(
              "Signup welcome email accepted by Gmail API.",
              delivery.messageId,
            );
          } else if (delivery.reason) {
            console.error(
              "Signup welcome email was not sent:",
              delivery.reason,
            );
          }
        })
        .catch((err) => {
          console.error("Failed to send signup welcome email:", err);
        });
    });
  } catch (err) {
    const isDuplicateKey = err?.code === 11000;
    const isDuplicateEmail =
      isDuplicateKey &&
      (err?.keyPattern?.email || /\bemail\b/i.test(err?.message || ""));
    const isDuplicatePhone =
      isDuplicateKey &&
      (err?.keyPattern?.phone || /\bphone\b/i.test(err?.message || ""));
    if (isDuplicateEmail) {
      req.flash("error", "Email already registered. Please log in.");
    } else if (isDuplicatePhone) {
      req.flash("error", "Phone number already registered. Please log in.");
    } else if (isDuplicateKey) {
      req.flash("error", "A user with that username is already registered.");
    } else {
      req.flash("error", err.message);
    }
    res.redirect("/signup");
  }
};

module.exports.normalizeLoginInput = (req, res, next) => {
  if (req.body) {
    const rawIdentifier = req.body.username ?? req.body.email ?? req.body.phone;
    if (typeof rawIdentifier === "string") {
      const trimmed = rawIdentifier.trim();
      const hasLettersOrAt = /[a-zA-Z@]/.test(trimmed);
      const normalizedPhone = !hasLettersOrAt ? User.normalizePhoneDigits(trimmed) : "";
      req.body.username = normalizedPhone || trimmed;
    }
  }
  next();
};

module.exports.renderLoginForm = (req, res) => {
  const prefillUsername = String(req.query?.username || "").trim();
  res.render("users/login", { prefillUsername });
};

function hashResetToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function hashRecoveryOtp(code) {
  return crypto
    .createHmac("sha256", process.env.SECRET)
    .update(String(code))
    .digest("hex");
}

function isRecoveryOtpMatch(code, storedHash) {
  if (typeof storedHash !== "string" || !/^[a-f\d]{64}$/i.test(storedHash)) {
    return false;
  }
  const providedHash = Buffer.from(hashRecoveryOtp(code), "hex");
  const expectedHash = Buffer.from(storedHash, "hex");
  return (
    providedHash.length === expectedHash.length &&
    crypto.timingSafeEqual(providedHash, expectedHash)
  );
}

const RECOVERY_OTP_TTL_MS = 10 * 60 * 1000;
const RECOVERY_COOLDOWN_MS = 60 * 1000;
const RECOVERY_MAX_ATTEMPTS = 5;
const RESET_TOKEN_TTL_MS = 15 * 60 * 1000;
const NEUTRAL_RECOVERY_NOTICE =
  "If an account exists for this email, we've sent a code.";

function clearRecoveryOtp(user) {
  user.recoveryOtpHash = undefined;
  user.recoveryOtpExpiresAt = undefined;
  user.recoveryOtpAttempts = 0;
}

function maskRecoveryEmail(email) {
  const [localPart, domain] = String(email || "").split("@");
  if (!localPart || !domain) return "";
  const visible = localPart.slice(0, 1);
  return `${visible}${"*".repeat(Math.max(2, localPart.length - 1))}@${domain}`;
}

function getCooldownRemainingSeconds(cooldownUntil) {
  const targetMs = Number(cooldownUntil) || 0;
  if (targetMs <= Date.now()) return 0;
  return Math.max(1, Math.ceil((targetMs - Date.now()) / 1000));
}

async function findActiveVerifiedRecoveryUser(rawToken) {
  const token = String(rawToken || "").trim();
  if (!token) return null;
  return User.findOne({
    resetPasswordTokenHash: hashResetToken(token),
    resetPasswordExpiresAt: { $gt: new Date() },
    isDeleted: { $ne: true },
  }).select("username");
}

function clearRecoverySessionState(req) {
  if (!req.session) return;
  delete req.session.recoveryFlow;
  delete req.session.recoveryVerified;
  delete req.session.recoveryOpenPasswordForm;
  delete req.session.recoverySuccess;
  delete req.session.recoveredAccount;
}

module.exports.renderForgotForm = async (req, res) => {
  const recoverySuccess = req.session?.recoverySuccess || null;
  if (recoverySuccess) {
    delete req.session.recoverySuccess;
    return res.render("users/forgot", {
      recoveryStep: "complete",
      recoverySuccess,
      recoveryFlow: null,
      maskedRecoveryEmail: "",
      resendCooldownSeconds: 0,
      verifiedAccount: null,
      openPasswordForm: false,
    });
  }

  const verifiedToken = req.session?.recoveryVerified?.token;
  if (verifiedToken) {
    const verifiedUser = await findActiveVerifiedRecoveryUser(verifiedToken);
    if (verifiedUser) {
      const openPasswordForm = Boolean(req.session?.recoveryOpenPasswordForm);
      delete req.session.recoveryOpenPasswordForm;
      return res.render("users/forgot", {
        recoveryStep: "verified",
        verifiedAccount: { username: verifiedUser.username },
        openPasswordForm,
        recoveryFlow: null,
        maskedRecoveryEmail: "",
        resendCooldownSeconds: 0,
        recoverySuccess: null,
      });
    }
    delete req.session.recoveryVerified;
    delete req.session.recoveryOpenPasswordForm;
    req.flash(
      "error",
      "Your verification session has expired. Please request a new code.",
    );
    return res.redirect("/forgot");
  }

  const recoveryFlow = req.session?.recoveryFlow || null;
  if (recoveryFlow?.email) {
    return res.render("users/forgot", {
      recoveryStep: "verify",
      recoveryFlow,
      maskedRecoveryEmail: maskRecoveryEmail(recoveryFlow.email),
      resendCooldownSeconds: getCooldownRemainingSeconds(
        recoveryFlow.cooldownUntil,
      ),
      verifiedAccount: null,
      openPasswordForm: false,
      recoverySuccess: null,
    });
  }

  return res.render("users/forgot", {
    recoveryStep: "request",
    recoveryFlow: null,
    maskedRecoveryEmail: "",
    resendCooldownSeconds: 0,
    verifiedAccount: null,
    openPasswordForm: false,
    recoverySuccess: null,
  });
};

module.exports.restartRecoveryFlow = (req, res) => {
  clearRecoverySessionState(req);
  return res.redirect("/forgot");
};

module.exports.requestRecoveryOtp = async (req, res) => {
  const isResend = req.body?.action === "resend";
  const existingFlow = req.session?.recoveryFlow || null;
  const rawEmail = isResend && existingFlow?.email ? existingFlow.email : req.body?.email;
  const cleanEmail = String(rawEmail || "").trim().toLowerCase();

  if (!EMAIL_REGEX.test(cleanEmail)) {
    req.flash("error", "Please enter a valid email address.");
    return res.redirect("/forgot");
  }

  const now = new Date();
  const nowMs = now.getTime();
  const sessionCooldownRemaining =
    existingFlow?.email === cleanEmail
      ? getCooldownRemainingSeconds(existingFlow.cooldownUntil)
      : 0;

  if (sessionCooldownRemaining > 0) {
    if (isResend) {
      req.flash(
        "error",
        `Please wait ${sessionCooldownRemaining} second${sessionCooldownRemaining === 1 ? "" : "s"} before requesting a new code.`,
      );
      return res.redirect("/forgot");
    }
    req.flash("success", NEUTRAL_RECOVERY_NOTICE);
    return res.redirect("/forgot");
  }

  if (req.session) {
    delete req.session.recoveryVerified;
    delete req.session.recoveryOpenPasswordForm;
    delete req.session.recoverySuccess;
  }

  const user = await User.findOne({
    email: new RegExp(`^${escapeRegex(cleanEmail)}$`, "i"),
    isDeleted: { $ne: true },
  });

  let nextCooldownUntil = nowMs + RECOVERY_COOLDOWN_MS;

  if (user) {
    const lastSentAt = user.recoveryOtpSentAt
      ? new Date(user.recoveryOtpSentAt).getTime()
      : 0;
    const withinUserCooldown = nowMs - lastSentAt < RECOVERY_COOLDOWN_MS;

    if (withinUserCooldown) {
      nextCooldownUntil = lastSentAt + RECOVERY_COOLDOWN_MS;
    } else {
      const code = String(crypto.randomInt(100000, 1000000));
      user.recoveryOtpHash = hashRecoveryOtp(code);
      user.recoveryOtpExpiresAt = new Date(nowMs + RECOVERY_OTP_TTL_MS);
      user.recoveryOtpAttempts = 0;
      user.resetPasswordTokenHash = undefined;
      user.resetPasswordExpiresAt = undefined;
      await user.save();

      const delivery = await mailerService.sendRecoveryOtpEmail({
        to: user.email,
        username: user.username,
        code,
      });
      if (!delivery.sent) {
        console.error(
          "Account recovery OTP was not sent:",
          delivery.reason || delivery.error || "unknown delivery failure",
        );
        clearRecoveryOtp(user);
        user.recoveryOtpSentAt = undefined;
        await user.save();
      } else {
        user.recoveryOtpSentAt = now;
        await user.save();
      }
    }
  }

  if (req.session) {
    req.session.recoveryFlow = {
      email: cleanEmail,
      cooldownUntil: nextCooldownUntil,
      unverifiedAttempts: 0,
    };
  }
  req.flash("success", NEUTRAL_RECOVERY_NOTICE);
  return res.redirect("/forgot");
};

module.exports.verifyRecoveryOtp = async (req, res) => {
  const flow = req.session?.recoveryFlow;
  if (!flow?.email || !EMAIL_REGEX.test(flow.email)) {
    req.flash("error", "Request a verification code to continue.");
    return res.redirect("/forgot");
  }

  const code = String(req.body?.otp || "").trim();
  if (!/^\d{6}$/.test(code)) {
    req.flash("error", "Enter the 6-digit verification code.");
    return res.redirect("/forgot");
  }

  const now = new Date();
  const user = await User.findOne({
    email: new RegExp(`^${escapeRegex(flow.email)}$`, "i"),
    isDeleted: { $ne: true },
  });

  if (!user) {
    const nextUnverifiedAttempts = (Number(flow.unverifiedAttempts) || 0) + 1;
    const attemptsRemaining = Math.max(
      0,
      RECOVERY_MAX_ATTEMPTS - nextUnverifiedAttempts,
    );
    if (attemptsRemaining === 0) {
      delete req.session.recoveryFlow;
      req.flash(
        "error",
        "Too many incorrect codes. Please request a new verification code.",
      );
      return res.redirect("/forgot");
    }
    req.session.recoveryFlow = {
      ...flow,
      unverifiedAttempts: nextUnverifiedAttempts,
    };
    req.flash(
      "error",
      `That code is incorrect. ${attemptsRemaining} attempt${attemptsRemaining === 1 ? "" : "s"} remaining.`,
    );
    return res.redirect("/forgot");
  }

  const expiresAt = user.recoveryOtpExpiresAt
    ? new Date(user.recoveryOtpExpiresAt).getTime()
    : 0;
  if (
    !user.recoveryOtpHash ||
    expiresAt <= now.getTime() ||
    user.recoveryOtpAttempts >= RECOVERY_MAX_ATTEMPTS
  ) {
    if (user.recoveryOtpHash) {
      clearRecoveryOtp(user);
      await user.save();
    }
    delete req.session.recoveryFlow;
    req.flash("error", "That code is invalid or expired. Request a new code.");
    return res.redirect("/forgot");
  }

  if (!isRecoveryOtpMatch(code, user.recoveryOtpHash)) {
    const updatedUser = await User.findOneAndUpdate(
      {
        _id: user._id,
        recoveryOtpHash: user.recoveryOtpHash,
        recoveryOtpExpiresAt: { $gt: now },
        recoveryOtpAttempts: { $lt: RECOVERY_MAX_ATTEMPTS },
      },
      { $inc: { recoveryOtpAttempts: 1 } },
      { new: true },
    );
    if (!updatedUser) {
      delete req.session.recoveryFlow;
      req.flash("error", "That code is invalid or expired. Request a new code.");
      return res.redirect("/forgot");
    }

    const attemptsRemaining = Math.max(
      0,
      RECOVERY_MAX_ATTEMPTS - updatedUser.recoveryOtpAttempts,
    );
    if (attemptsRemaining === 0) {
      clearRecoveryOtp(updatedUser);
      await updatedUser.save();
      delete req.session.recoveryFlow;
      req.flash(
        "error",
        "Too many incorrect codes. Please request a new verification code.",
      );
      return res.redirect("/forgot");
    }

    req.flash(
      "error",
      `That code is incorrect. ${attemptsRemaining} attempt${attemptsRemaining === 1 ? "" : "s"} remaining.`,
    );
    return res.redirect("/forgot");
  }

  const rawToken = crypto.randomBytes(24).toString("hex");
  const verifiedUser = await User.findOneAndUpdate(
    {
      _id: user._id,
      recoveryOtpHash: user.recoveryOtpHash,
      recoveryOtpExpiresAt: { $gt: now },
      recoveryOtpAttempts: { $lt: RECOVERY_MAX_ATTEMPTS },
    },
    {
      $unset: {
        recoveryOtpHash: "",
        recoveryOtpExpiresAt: "",
        recoveryOtpSentAt: "",
      },
      $set: {
        recoveryOtpAttempts: 0,
        resetPasswordTokenHash: hashResetToken(rawToken),
        resetPasswordExpiresAt: new Date(now.getTime() + RESET_TOKEN_TTL_MS),
      },
    },
    { new: true },
  );

  if (!verifiedUser) {
    delete req.session.recoveryFlow;
    req.flash("error", "That code is invalid or expired. Request a new code.");
    return res.redirect("/forgot");
  }

  delete req.session.recoveryFlow;
  delete req.session.recoveryOpenPasswordForm;
  delete req.session.recoverySuccess;
  req.session.recoveryVerified = { token: rawToken };
  return res.redirect("/forgot");
};

module.exports.renderResetPasswordForm = async (req, res) => {
  const token = String(req.params.token || "").trim();
  const user = await findActiveVerifiedRecoveryUser(token);

  if (!user) {
    req.flash("error", "That password reset link is invalid or has expired.");
    return res.redirect("/forgot");
  }

  res.render("users/reset-password", { token, accountLabel: user.username });
};

module.exports.resetPasswordWithToken = async (req, res) => {
  const paramToken = String(req.params?.token || "").trim();
  const sessionToken = String(req.session?.recoveryVerified?.token || "").trim();
  const token = paramToken || sessionToken;
  const isUnifiedForgotRoute = !paramToken;
  const newPassword = String(req.body?.password || "");
  const confirmPassword = String(req.body?.confirmPassword || "");

  const invalidTokenRedirect = () => {
    if (isUnifiedForgotRoute) {
      delete req.session.recoveryVerified;
      delete req.session.recoveryOpenPasswordForm;
    }
    req.flash(
      "error",
      "Your verification session is invalid or has expired. Request a new code.",
    );
    return res.redirect("/forgot");
  };

  const activeUser = await findActiveVerifiedRecoveryUser(token);
  if (!activeUser) {
    return invalidTokenRedirect();
  }

  if (newPassword.length < 8) {
    if (isUnifiedForgotRoute) req.session.recoveryOpenPasswordForm = true;
    req.flash("error", "Password must be at least 8 characters long.");
    return res.redirect(
      isUnifiedForgotRoute ? "/forgot" : `/reset-password/${token}`,
    );
  }

  if (newPassword !== confirmPassword) {
    if (isUnifiedForgotRoute) req.session.recoveryOpenPasswordForm = true;
    req.flash("error", "Passwords do not match.");
    return res.redirect(
      isUnifiedForgotRoute ? "/forgot" : `/reset-password/${token}`,
    );
  }

  const claimedUser = await User.findOneAndUpdate(
    {
      _id: activeUser._id,
      resetPasswordTokenHash: hashResetToken(token),
      resetPasswordExpiresAt: { $gt: new Date() },
      isDeleted: { $ne: true },
    },
    {
      $unset: {
        resetPasswordTokenHash: "",
        resetPasswordExpiresAt: "",
      },
    },
    { new: true },
  );

  if (!claimedUser) {
    return invalidTokenRedirect();
  }

  await claimedUser.setPassword(newPassword);
  await claimedUser.save();

  delete req.session.recoveryFlow;
  delete req.session.recoveryVerified;
  delete req.session.recoveryOpenPasswordForm;
  req.session.recoverySuccess = { username: claimedUser.username };
  return res.redirect("/forgot");
};

module.exports.renderProfile = async (req, res) => {
  const hostEnabled = isHostUser(req.user);
  const todayIst = getTodayIst();

  const [userBookings, authoredReviewsRaw, wishlistCatalog, hostListingsRaw, deletionEligibility] =
    await Promise.all([
      Booking.find({
        guest: req.user._id,
        status: { $nin: ["awaiting_payment", "held"] },
      })
        .populate({
          path: "listing",
          select: "_id slug title location country price category image images totalRooms",
        })
        .sort({ checkIn: 1, createdAt: -1 })
        .lean(),
      Review.find({ author: req.user._id }).sort({ createdAt: -1 }).lean(),
      Listing.find({ isArchived: { $ne: true } })
        .select("_id slug title location country price category image images")
        .sort({ _id: -1 })
        .lean(),
      hostEnabled
        ? Listing.find({ owner: req.user._id, isArchived: { $ne: true } })
            .sort({ _id: -1 })
            .lean()
        : Promise.resolve([]),
      getAccountDeletionEligibility(req.user._id),
    ]);

  const hostListingIds = hostListingsRaw.map((listing) => listing._id);
  const reviewIds = authoredReviewsRaw.map((rev) => rev._id);

  const [hostBookingsRaw, reviewedListings] = await Promise.all([
    hostEnabled && hostListingIds.length
      ? Booking.find({
          listing: { $in: hostListingIds },
          status: { $nin: ["awaiting_payment", "held"] },
        })
          .populate("guest", "username email phone privacySettings isDeleted")
          .populate({
            path: "listing",
            select: "_id slug title location country image images owner",
          })
          .sort({ createdAt: -1 })
          .lean()
      : Promise.resolve([]),
    reviewIds.length
      ? Listing.find({ reviews: { $in: reviewIds } })
          .select("_id slug title location country image images reviews")
          .lean()
      : Promise.resolve([]),
  ]);

  const bookingsByListing = new Map();
  for (const booking of hostBookingsRaw) {
    const key = String(booking.listing?._id || booking.listing);
    if (!bookingsByListing.has(key)) bookingsByListing.set(key, []);
    bookingsByListing.get(key).push(booking);
  }

  let totalHostPending = 0;
  let totalHostConfirmed = 0;

  const yourListings = hostListingsRaw.map((listing) => {
    const itemBookings = bookingsByListing.get(String(listing._id)) || [];
    const pendingCount = itemBookings.filter((b) => {
      const st = b.status || "pending";
      return st === "pending" || st === "requested";
    }).length;
    const confirmedCount = itemBookings.filter(
      (b) => b.status === "confirmed",
    ).length;

    totalHostPending += pendingCount;
    totalHostConfirmed += confirmedCount;

    return {
      ...listing,
      totalRooms: Math.max(1, Math.floor(Number(listing.totalRooms) || 1)),
      pendingCount,
      confirmedCount,
      updatedTimestamp: resolveDocTimestamp(listing),
    };
  });

  const sanitizedHostBookingsRaw = hostBookingsRaw.map((b) =>
    sanitizeBookingContactForViewer(b, req.user._id, req.user._id),
  );
  const hostBookingsList = [
    ...sanitizedHostBookingsRaw.filter((b) => {
      const st = b.status || "pending";
      return st === "pending" || st === "requested";
    }),
    ...sanitizedHostBookingsRaw.filter((b) => {
      const st = b.status || "pending";
      return st !== "pending" && st !== "requested";
    }),
  ];

  const reviewListingMap = new Map();
  for (const listing of reviewedListings) {
    for (const rid of listing.reviews || []) {
      reviewListingMap.set(String(rid), {
        _id: listing._id,
        slug: listing.slug,
        title: listing.title,
        location: listing.location,
        country: listing.country,
        image: listing.images?.[0]?.url || listing.image?.url || "",
      });
    }
  }

  const myReviews = authoredReviewsRaw.map((review) => ({
    ...review,
    listing: reviewListingMap.get(String(review._id)) || null,
  }));

  const upcomingTrips = userBookings
    .filter((b) => {
      const st = b.status || "pending";
      const isActive =
        st === "confirmed" || st === "pending" || st === "requested";
      if (!isActive || !b.checkOut) return false;
      return new Date(b.checkOut) >= todayIst;
    })
    .map((b) => ({
      ...b,
      isUpcoming: true,
      canCancel: canGuestCancelBooking(b),
    }));

  const upcomingIds = new Set(upcomingTrips.map((b) => String(b._id)));
  const allTrips = [...userBookings]
    .sort(
      (a, b) =>
        new Date(b.createdAt || b.checkIn || 0) -
        new Date(a.createdAt || a.checkIn || 0),
    )
    .map((b) => ({
      ...b,
      isUpcoming: upcomingIds.has(String(b._id)),
      canCancel: canGuestCancelBooking(b),
    }));

  const pastTripsCount = allTrips.filter((b) => !b.isUpcoming).length;

  const recentActivities = [];
  for (const booking of allTrips.slice(0, 4)) {
    const st = booking.status || "pending";
    const statusLabel =
      st === "confirmed"
        ? "Confirmed"
        : st === "cancelled"
          ? "Cancelled"
          : st === "declined"
            ? "Declined"
            : "Requested";
    recentActivities.push({
      type: "booking",
      icon: "fa-suitcase-rolling",
      title: `${statusLabel} stay at ${booking.listing?.title || "StayPoint property"}`,
      subtitle: booking.listing
        ? `${booking.listing.location}, ${booking.listing.country}`
        : `Booking #${String(booking._id).slice(-6).toUpperCase()}`,
      status: st,
      date: resolveDocTimestamp(booking),
      url: `/bookings/${booking._id}`,
    });
  }

  for (const review of myReviews.slice(0, 3)) {
    recentActivities.push({
      type: "review",
      icon: "fa-star",
      title: `Reviewed ${review.listing?.title || "a stay"} (${review.rating || 5}/5)`,
      subtitle: String(review.comment || "").slice(0, 90),
      status: "review",
      date: review.createdAt ? new Date(review.createdAt) : new Date(0),
      url: review.listing
        ? `/listings/${review.listing.slug || review.listing._id}`
        : "/profile#tab-reviews",
    });
  }

  if (hostEnabled) {
    for (const hostBooking of hostBookingsList.slice(0, 3)) {
      const st = hostBooking.status || "pending";
      const guestName = hostBooking.guest?.username || hostBooking.guestName || "Guest";
      recentActivities.push({
        type: "host_booking",
        icon: "fa-house-user",
        title: `${guestName} · ${st === "confirmed" ? "confirmed" : st === "declined" ? "declined" : st === "cancelled" ? "cancelled" : "requested"} ${hostBooking.listing?.title || "listing"}`,
        subtitle: `Guest reservation · ₹${Number(hostBooking.totalAmount || 0).toLocaleString("en-IN")}`,
        status: st,
        date: resolveDocTimestamp(hostBooking),
        url: "/host/bookings",
      });
    }

    for (const listing of yourListings.slice(0, 3)) {
      recentActivities.push({
        type: "listing",
        icon: "fa-house-chimney-window",
        title: `Listing active: ${listing.title}`,
        subtitle: `${listing.location}, ${listing.country} · ₹${Number(listing.price || 0).toLocaleString("en-IN")}/night`,
        status: "listing",
        date: listing.updatedTimestamp || resolveDocTimestamp(listing),
        url: `/listings/${listing.slug || listing._id}`,
      });
    }
  }

  recentActivities.sort((a, b) => b.date - a.date);

  const profileStats = {
    upcomingTripsCount: upcomingTrips.length,
    pastTripsCount,
    totalTrips: allTrips.length,
    totalListings: yourListings.length,
    totalHostBookings: hostBookingsList.length,
    pendingHostRequestsCount: totalHostPending,
    confirmedHostBookingsCount: totalHostConfirmed,
    totalReviews: myReviews.length,
  };

  res.render("users/profile", {
    listingCount: yourListings.length,
    profileStats,
    upcomingTrips,
    allTrips,
    yourListings,
    hostBookingsList,
    myReviews,
    recentActivities: recentActivities.slice(0, 6),
    wishlistCatalog,
    deletionEligibility,
  });
};

const ALLOWED_PROFILE_GENDERS = new Set(["", "male", "female", "prefer-not-to-say"]);

module.exports.updateProfile = async (req, res, next) => {
  const {
    fullName,
    username,
    gender,
    age,
    bio,
    removeProfilePicture,
    returnTo,
  } = req.body || {};

  const targetRedirect =
    String(returnTo || "").trim() === "/profile#tab-settings"
      ? "/profile#tab-settings"
      : "/profile";

  const cleanFullName = String(fullName ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const cleanUsername = String(username || "").trim();
  const cleanGender = String(gender ?? "").trim().toLowerCase();
  const rawAge = age === undefined || age === null ? "" : String(age).trim();
  const cleanBio = String(bio ?? "")
    .replace(/\r\n/g, "\n")
    .trim();

  const failValidation = async (message) => {
    if (req.file?.filename) {
      await destroyCloudinaryAsset(req.file.filename);
    }
    req.flash("error", message);
    return res.redirect(targetRedirect);
  };

  if (cleanFullName && (cleanFullName.length < 2 || cleanFullName.length > 80)) {
    return failValidation("Full name must be between 2 and 80 characters.");
  }

  if (cleanUsername.length < 2 || cleanUsername.length > 40) {
    return failValidation("Username must be between 2 and 40 characters.");
  }

  if (!ALLOWED_PROFILE_GENDERS.has(cleanGender)) {
    return failValidation("Please select a valid gender option.");
  }

  let parsedAge = null;
  if (rawAge !== "") {
    if (!/^\d+$/.test(rawAge)) {
      return failValidation("Please enter a valid whole-number age between 1 and 120.");
    }
    parsedAge = Number(rawAge);
    if (!Number.isInteger(parsedAge) || parsedAge < 1 || parsedAge > 120) {
      return failValidation("Please enter a valid age between 1 and 120.");
    }
  }

  if (cleanBio.length > 240) {
    return failValidation("Bio must be 240 characters or fewer.");
  }

  const duplicateUsername = await User.findOne({
    _id: { $ne: req.user._id },
    username: new RegExp(`^${escapeRegex(cleanUsername)}$`, "i"),
  }).select("_id");

  if (duplicateUsername) {
    return failValidation("That username is already taken. Please choose another.");
  }

  const previousFilename = req.user.profilePicture?.filename;
  let filenameToDestroy = null;

  if (req.file) {
    req.user.profilePicture = {
      url: req.file.path,
      filename: req.file.filename,
    };
    if (previousFilename && previousFilename !== req.file.filename) {
      filenameToDestroy = previousFilename;
    }
  } else if (String(removeProfilePicture || "") === "1") {
    if (previousFilename) {
      filenameToDestroy = previousFilename;
    }
    req.user.profilePicture = undefined;
  }

  req.user.fullName = cleanFullName;
  req.user.username = cleanUsername;
  req.user.gender = cleanGender;
  req.user.age = parsedAge;
  req.user.bio = cleanBio;
  await req.user.save();

  if (filenameToDestroy) {
    await destroyCloudinaryAsset(filenameToDestroy);
  }

  refreshSessionAndRedirect(req, res, next, "Your profile was updated.", targetRedirect);
};

module.exports.becomeHost = async (req, res, next) => {
  if (isHostUser(req.user)) {
    req.flash("success", "Your account already includes Host & Guest access.");
    return res.redirect("/profile");
  }

  const currentPassword = String(req.body?.currentPassword || "");
  if (!currentPassword) {
    req.flash("error", "Enter your current password to become a host.");
    return res.redirect("/profile");
  }

  const authentication = await req.user.authenticate(currentPassword);
  if (!authentication?.user) {
    req.flash("error", "Your current password is incorrect.");
    return res.redirect("/profile");
  }

  req.user.role = "host";
  req.session.accountMode = "host";
  await req.user.save();

  refreshSessionAndRedirect(
    req,
    res,
    next,
    "Host & Guest features are now unlocked on your account.",
    "/profile",
  );
};

module.exports.switchAccountMode = (req, res) => {
  const requestedMode = String(req.body?.mode || "");
  if (!canSwitchAccountMode(req.user, requestedMode)) {
    req.flash("error", "Only Host & Guest accounts can switch account modes.");
    return res.redirect("/profile");
  }

  req.session.accountMode = requestedMode;
  req.flash(
    "success",
    requestedMode === "host"
      ? "Switched to Host mode."
      : "Switched to Guest mode.",
  );
  const returnTo = String(req.body?.returnTo || "");
  const redirectTarget =
    returnTo === "/profile" || returnTo === "/listings"
      ? returnTo
      : requestedMode === "host"
        ? "/profile/listings"
        : "/listings";
  return res.redirect(redirectTarget);
};

const EMAIL_CHANGE_OTP_TTL_MS = 10 * 60 * 1000;
const EMAIL_CHANGE_RESEND_COOLDOWN_MS = 60 * 1000;
const EMAIL_CHANGE_RESEND_WINDOW_MS = 60 * 60 * 1000;
const EMAIL_CHANGE_MAX_RESENDS_PER_HOUR = 5;
const EMAIL_CHANGE_MAX_ATTEMPTS = 5;

function clearEmailChangeState(user) {
  user.pendingEmail = undefined;
  user.emailChangeOtpHash = undefined;
  user.emailChangeOtpExpiresAt = undefined;
  user.emailChangeOtpAttempts = 0;
}

function getEmailChangeResendAllowance(user, nowMs = Date.now()) {
  const lastSentMs = user.emailChangeOtpSentAt
    ? new Date(user.emailChangeOtpSentAt).getTime()
    : 0;
  if (lastSentMs && nowMs - lastSentMs < EMAIL_CHANGE_RESEND_COOLDOWN_MS) {
    const waitSeconds = Math.max(
      1,
      Math.ceil((EMAIL_CHANGE_RESEND_COOLDOWN_MS - (nowMs - lastSentMs)) / 1000),
    );
    return {
      allowed: false,
      reason: "cooldown",
      waitSeconds,
      message: `Please wait ${waitSeconds}s before requesting another verification code.`,
    };
  }

  const windowStartMs = user.emailChangeResendWindowStart
    ? new Date(user.emailChangeResendWindowStart).getTime()
    : 0;
  const inActiveWindow =
    Boolean(windowStartMs) && nowMs - windowStartMs < EMAIL_CHANGE_RESEND_WINDOW_MS;
  const countInWindow = inActiveWindow ? Number(user.emailChangeResendCount || 0) : 0;
  if (countInWindow >= EMAIL_CHANGE_MAX_RESENDS_PER_HOUR) {
    return {
      allowed: false,
      reason: "hourly_limit",
      waitSeconds: Math.ceil((EMAIL_CHANGE_RESEND_WINDOW_MS - (nowMs - windowStartMs)) / 1000),
      message: "Too many verification codes requested. Please try again in an hour.",
    };
  }

  return { allowed: true, inActiveWindow, countInWindow };
}

function markEmailChangeOtpSent(user, now, resendAllowance) {
  user.emailChangeOtpSentAt = now;
  if (resendAllowance.inActiveWindow) {
    user.emailChangeResendCount = (resendAllowance.countInWindow || 0) + 1;
  } else {
    user.emailChangeResendWindowStart = now;
    user.emailChangeResendCount = 1;
  }
}

module.exports.requestEmailChangeOtp = async (req, res) => {
  const cleanEmail = String(req.body?.email || "").trim().toLowerCase();
  const currentPassword = String(req.body?.currentPassword || "");
  const settingsEmailRedirect = "/profile?security=email#tab-settings";

  if (!EMAIL_REGEX.test(cleanEmail)) {
    req.flash(
      "error",
      "Please enter a valid email address (e.g. name@example.com).",
    );
    return res.redirect(settingsEmailRedirect);
  }

  if (!currentPassword) {
    req.flash("error", "Enter your current password to verify an email change.");
    return res.redirect(settingsEmailRedirect);
  }

  if (cleanEmail === String(req.user.email || "").trim().toLowerCase()) {
    req.flash("error", "New email address must be different from your current email.");
    return res.redirect(settingsEmailRedirect);
  }

  const authentication = await req.user.authenticate(currentPassword);
  if (!authentication?.user) {
    req.flash("error", "Your current password is incorrect.");
    return res.redirect(settingsEmailRedirect);
  }

  const duplicateEmail = await User.findOne({
    _id: { $ne: req.user._id },
    email: new RegExp(`^${escapeRegex(cleanEmail)}$`, "i"),
  }).select("_id");

  if (duplicateEmail) {
    req.flash("error", "That email address is already registered to another account.");
    return res.redirect(settingsEmailRedirect);
  }

  const now = new Date();
  const resendAllowance = getEmailChangeResendAllowance(req.user, now.getTime());
  if (!resendAllowance.allowed) {
    req.flash("error", resendAllowance.message);
    return res.redirect(settingsEmailRedirect);
  }

  const code = String(crypto.randomInt(100000, 1000000));
  req.user.pendingEmail = cleanEmail;
  req.user.emailChangeOtpHash = hashRecoveryOtp(code);
  req.user.emailChangeOtpExpiresAt = new Date(now.getTime() + EMAIL_CHANGE_OTP_TTL_MS);
  req.user.emailChangeOtpAttempts = 0;
  await req.user.save();

  const delivery = await mailerService.sendEmailChangeOtp({
    to: cleanEmail,
    username: req.user.username,
    code,
  });
  if (!delivery.sent) {
    clearEmailChangeState(req.user);
    await req.user.save();
    req.flash(
      "error",
      "Could not send the verification code to that email address. Please check email service configuration and try again.",
    );
    return res.redirect(settingsEmailRedirect);
  }

  markEmailChangeOtpSent(req.user, now, resendAllowance);
  await req.user.save();

  req.flash(
    "success",
    `Verification code sent to ${cleanEmail}. It expires in 10 minutes.`,
  );
  return res.redirect(settingsEmailRedirect);
};

module.exports.resendEmailChangeOtp = async (req, res) => {
  const settingsEmailRedirect = "/profile?security=email#tab-settings";
  const pendingEmail = String(req.user.pendingEmail || "").trim().toLowerCase();
  const now = new Date();
  const expiresAt = req.user.emailChangeOtpExpiresAt
    ? new Date(req.user.emailChangeOtpExpiresAt).getTime()
    : 0;

  if (!pendingEmail || !req.user.emailChangeOtpHash || expiresAt <= now.getTime()) {
    clearEmailChangeState(req.user);
    await req.user.save();
    req.flash("error", "Your email verification session expired. Please request a new code.");
    return res.redirect(settingsEmailRedirect);
  }

  const resendAllowance = getEmailChangeResendAllowance(req.user, now.getTime());
  if (!resendAllowance.allowed) {
    req.flash("error", resendAllowance.message);
    return res.redirect(settingsEmailRedirect);
  }

  const code = String(crypto.randomInt(100000, 1000000));
  req.user.emailChangeOtpHash = hashRecoveryOtp(code);
  req.user.emailChangeOtpExpiresAt = new Date(now.getTime() + EMAIL_CHANGE_OTP_TTL_MS);
  req.user.emailChangeOtpAttempts = 0;
  await req.user.save();

  const delivery = await mailerService.sendEmailChangeOtp({
    to: pendingEmail,
    username: req.user.username,
    code,
  });
  if (!delivery.sent) {
    req.flash(
      "error",
      "Could not resend the verification code right now. Please try again shortly.",
    );
    return res.redirect(settingsEmailRedirect);
  }

  markEmailChangeOtpSent(req.user, now, resendAllowance);
  await req.user.save();

  req.flash("success", `A new 6-digit verification code was sent to ${pendingEmail}.`);
  return res.redirect(settingsEmailRedirect);
};

module.exports.verifyEmailChangeOtp = async (req, res, next) => {
  const settingsEmailRedirect = "/profile?security=email#tab-settings";
  const code = String(req.body?.otp || "").trim();
  const pendingEmail = String(req.user.pendingEmail || "").trim().toLowerCase();
  const expiresAt = req.user.emailChangeOtpExpiresAt
    ? new Date(req.user.emailChangeOtpExpiresAt).getTime()
    : 0;

  if (!pendingEmail || !req.user.emailChangeOtpHash || expiresAt <= Date.now()) {
    clearEmailChangeState(req.user);
    await req.user.save();
    req.flash("error", "Your email verification code expired. Please request a new code.");
    return res.redirect(settingsEmailRedirect);
  }

  if ((req.user.emailChangeOtpAttempts || 0) >= EMAIL_CHANGE_MAX_ATTEMPTS) {
    clearEmailChangeState(req.user);
    await req.user.save();
    req.flash("error", "Too many incorrect attempts. Please request a new email verification code.");
    return res.redirect(settingsEmailRedirect);
  }

  if (!/^\d{6}$/.test(code)) {
    req.flash("error", "Enter the 6-digit verification code sent to your new email.");
    return res.redirect(settingsEmailRedirect);
  }

  if (!isRecoveryOtpMatch(code, req.user.emailChangeOtpHash)) {
    req.user.emailChangeOtpAttempts = (req.user.emailChangeOtpAttempts || 0) + 1;
    const remaining = Math.max(0, EMAIL_CHANGE_MAX_ATTEMPTS - req.user.emailChangeOtpAttempts);
    if (remaining === 0) {
      clearEmailChangeState(req.user);
    }
    await req.user.save();
    req.flash(
      "error",
      remaining
        ? `Incorrect verification code. ${remaining} ${remaining === 1 ? "attempt" : "attempts"} left.`
        : "Too many incorrect attempts. Please request a new email verification code.",
    );
    return res.redirect(settingsEmailRedirect);
  }

  const duplicateEmail = await User.findOne({
    _id: { $ne: req.user._id },
    email: new RegExp(`^${escapeRegex(pendingEmail)}$`, "i"),
  }).select("_id");

  if (duplicateEmail) {
    clearEmailChangeState(req.user);
    await req.user.save();
    req.flash("error", "That email address is already registered to another account.");
    return res.redirect(settingsEmailRedirect);
  }

  req.user.email = pendingEmail;
  clearEmailChangeState(req.user);
  await req.user.save();

  refreshSessionAndRedirect(
    req,
    res,
    next,
    "Your new email address has been verified and updated.",
    "/profile#tab-settings",
  );
};

module.exports.cancelEmailChangeOtp = async (req, res) => {
  clearEmailChangeState(req.user);
  await req.user.save();
  req.flash("success", "Enter a different email address to continue.");
  return res.redirect("/profile?security=email#tab-settings");
};

module.exports.updateSettingsEmail = module.exports.requestEmailChangeOtp;

module.exports.updateSettingsPhone = async (req, res, next) => {
  const rawPhone = String(req.body?.phone || "").trim();
  const cleanPhone = rawPhone ? User.normalizePhoneDigits(rawPhone) : "";

  if (rawPhone && !PHONE_10_DIGIT_REGEX.test(cleanPhone)) {
    req.flash("error", "Please enter a valid 10-digit mobile number.");
    return res.redirect("/profile#tab-settings");
  }

  if (cleanPhone) {
    const duplicatePhone = await User.findOne({
      _id: { $ne: req.user._id },
      phone: cleanPhone,
    }).select("_id");

    if (duplicatePhone) {
      req.flash("error", "That phone number is already registered to another account.");
      return res.redirect("/profile#tab-settings");
    }
  }

  req.user.phone = cleanPhone || undefined;
  await req.user.save();

  refreshSessionAndRedirect(
    req,
    res,
    next,
    cleanPhone
      ? "Your phone number has been updated."
      : "Your phone number has been removed.",
    "/profile#tab-settings",
  );
};

module.exports.updateSettingsPassword = async (req, res, next) => {
  const currentPassword = String(req.body?.currentPassword || "");
  const newPassword = String(req.body?.newPassword || "");
  const confirmPassword = String(req.body?.confirmPassword || "");

  const settingsPasswordRedirect = "/profile?security=password#tab-settings";
  if (!currentPassword || !newPassword || !confirmPassword) {
    req.flash("error", "Please complete all password fields.");
    return res.redirect(settingsPasswordRedirect);
  }

  if (newPassword.length < 8) {
    req.flash("error", "New password must be at least 8 characters long.");
    return res.redirect(settingsPasswordRedirect);
  }

  if (newPassword !== confirmPassword) {
    req.flash("error", "New passwords do not match.");
    return res.redirect(settingsPasswordRedirect);
  }

  try {
    await req.user.changePassword(currentPassword, newPassword);
    refreshSessionAndRedirect(
      req,
      res,
      next,
      "Your password was updated successfully.",
      "/profile#tab-settings",
    );
  } catch (err) {
    if (
      err?.name === "IncorrectPasswordError" ||
      /incorrect/i.test(err?.message || "")
    ) {
      req.flash("error", "Your current password is incorrect.");
    } else {
      req.flash("error", err?.message || "Unable to update password.");
    }
    return res.redirect(settingsPasswordRedirect);
  }
};

module.exports.updateSettingsPreferences = async (req, res, next) => {
  const body = req.body || {};
  const wantsJson =
    req.xhr ||
    req.is("application/json") ||
    String(req.get?.("Accept") || "").includes("application/json");
  const toBool = (val) => val === "true" || val === "on" || val === true;
  const hostCapable = isHostUser(req.user);

  const nextPrefs = {
    bookingUpdates: true, // Always on: confirmations & receipts cannot be disabled
    hostRequests: hostCapable ? toBool(body.hostRequests) : true,
    promotions: toBool(body.promotions),
  };
  const nextPrivacy = {
    showProfileInReviews: toBool(body.showProfileInReviews),
    showWishlistSummary: toBool(body.showWishlistSummary),
    allowHostContact: toBool(body.allowHostContact),
  };

  req.user.notificationPreferences = nextPrefs;
  req.user.privacySettings = nextPrivacy;

  await req.user.save();

  if (wantsJson) {
    return req.login(req.user, (err) => {
      if (err) return next(err);
      return res.json({
        ok: true,
        notificationPreferences: nextPrefs,
        privacySettings: nextPrivacy,
      });
    });
  }

  refreshSessionAndRedirect(
    req,
    res,
    next,
    "Your notification and privacy preferences were saved.",
    "/profile#tab-settings",
  );
};

async function destroyCloudinaryAsset(filename) {
  if (!filename) return;
  try {
    await cloudinary.uploader.destroy(filename);
  } catch (err) {
    console.error("Failed to delete profile picture from Cloudinary:", err);
  }
}

module.exports.updateProfilePicture = async (req, res) => {
  if (!req.file) {
    req.flash("error", "Please choose an image to upload.");
    return res.redirect("/profile");
  }

  const previousFilename = req.user.profilePicture?.filename;
  req.user.profilePicture = {
    url: req.file.path,
    filename: req.file.filename,
  };
  await req.user.save();

  if (previousFilename !== req.file.filename) {
    await destroyCloudinaryAsset(previousFilename);
  }

  req.flash("success", "Your profile picture was updated.");
  res.redirect("/profile");
};

module.exports.removeProfilePicture = async (req, res) => {
  if (!req.user.profilePicture?.url && !req.user.profilePicture?.filename) {
    req.flash("error", "You do not have a profile picture to remove.");
    return res.redirect("/profile");
  }

  const previousFilename = req.user.profilePicture?.filename;
  req.user.profilePicture = undefined;
  await req.user.save();

  await destroyCloudinaryAsset(previousFilename);

  req.flash("success", "Your profile picture was removed.");
  res.redirect("/profile");
};

module.exports.renderMyListings = async (req, res) => {
  const listings = await Listing.find({ owner: req.user._id, isArchived: { $ne: true } })
    .sort({ _id: -1 })
    .lean();

  const listingIds = listings.map((listing) => listing._id);
  const bookings = listingIds.length
    ? await Booking.find({
        listing: { $in: listingIds },
        status: { $nin: ["awaiting_payment", "held"] },
      })
        .populate("guest", "username email phone privacySettings isDeleted")
        .sort({ createdAt: -1 })
        .lean()
    : [];

  const sanitizedMyListingBookings = bookings.map((b) =>
    sanitizeBookingContactForViewer(b, req.user._id, req.user._id),
  );

  const bookingsByListing = new Map();
  for (const booking of sanitizedMyListingBookings) {
    const key = String(booking.listing);
    if (!bookingsByListing.has(key)) bookingsByListing.set(key, []);
    bookingsByListing.get(key).push(booking);
  }

  let totalPending = 0;
  let totalConfirmed = 0;

  const hostListings = listings.map((listing) => {
    const itemBookings = bookingsByListing.get(String(listing._id)) || [];
    const pendingBookings = itemBookings.filter(
      (b) => (b.status || "pending") === "pending" || b.status === "requested",
    );
    const confirmedBookings = itemBookings.filter(
      (b) => b.status === "confirmed",
    );
    totalPending += pendingBookings.length;
    totalConfirmed += confirmedBookings.length;

    const orderedBookings = [
      ...pendingBookings,
      ...itemBookings.filter(
        (b) => (b.status || "pending") !== "pending" && b.status !== "requested",
      ),
    ];

    return {
      ...listing,
      totalRooms: Math.max(1, Math.floor(Number(listing.totalRooms) || 1)),
      pendingCount: pendingBookings.length,
      confirmedCount: confirmedBookings.length,
      totalBookingsCount: itemBookings.length,
      bookings: orderedBookings,
    };
  });

  res.render("users/my-listings.ejs", {
    hostListings,
    hostStats: {
      totalListings: hostListings.length,
      totalPending,
      totalConfirmed,
    },
  });
};

module.exports.updateListingQuickPrice = async (req, res) => {
  const { id } = req.params;
  const nextPrice = Number(req.body?.price);

  if (!Number.isFinite(nextPrice) || nextPrice < 1) {
    req.flash("error", "Please enter a valid nightly price of at least ₹1.");
    return res.redirect("/profile/listings");
  }

  await Listing.findByIdAndUpdate(id, { price: Math.round(nextPrice) });
  req.flash("success", "Nightly price updated.");
  res.redirect("/profile/listings");
};

module.exports.renderBookings = async (req, res) => {
  const bookings = await Booking.find({
    guest: req.user._id,
    status: { $nin: ["awaiting_payment", "held"] },
  })
    .populate("listing")
    .sort({ createdAt: -1 });
  res.render("users/bookings.ejs", { bookings, canGuestCancelBooking });
};

module.exports.afterLoginMsg = async (req, res) => {
  req.session.accountMode = isHostUser(req.user) ? "host" : "guest";
  req.flash("success", `Welcome back, ${req.user.username}!`);
  let redirectUrl = res.locals.redirectUrl || "/listings";
  res.redirect(redirectUrl);
};

module.exports.logout = (req, res, next) => {
  req.logout((err) => {
    if (err) {
      return next(err);
    }
    req.flash("success", "You have been logged out successfully!");
    res.redirect("/listings");
  });
};

const LEGAL_PAGES = {
  privacy: {
    activeDoc: "privacy",
    title: "Privacy Policy",
    kicker: "StayPoint Trust & Privacy",
    heroIcon: "fa-shield-halved",
    lastUpdated: "December 2026",
    subtitle:
      "How StayPoint collects, uses, and protects your account, booking, and payment information.",
    sections: [
      {
        id: "information-we-collect",
        heading: "Information We Collect",
        paragraphs: [
          "When you create an account, list a stay, leave a review, or request a booking on StayPoint, we store only the information needed to run the platform safely.",
        ],
        bullets: [
          "Account details: username, email address, optional 10-digit mobile number, profile bio, and profile photo.",
          "Booking details: guest name, contact email, phone number, selected dates, guest count, and stay totals.",
          "Listing & review content: property descriptions, locations, uploaded photos, nightly rates, and guest reviews.",
        ],
      },
      {
        id: "payment-security",
        heading: "Payments & Razorpay Security",
        paragraphs: [
          "All booking payments on StayPoint are processed through Razorpay Checkout. StayPoint never stores your debit/credit card numbers, CVV, UPI PINs, or netbanking passwords.",
          "After payment signature verification, StayPoint retains only transaction identifiers (Razorpay Order ID, Payment ID, Refund ID, and payment status) to confirm reservations, issue GST receipts, and process refunds.",
        ],
      },
      {
        id: "how-we-use-data",
        heading: "How We Use Your Information",
        paragraphs: [
          "Your details are used strictly to operate StayPoint features:",
        ],
        bullets: [
          "Connecting guests and hosts for booking requests, confirmations, cancellations, and refunds.",
          "Sending booking confirmation emails and generating downloadable PDF payment or cancellation receipts.",
          "Preventing overlapping room double-bookings, duplicate payments, and unauthorized account access.",
        ],
      },
      {
        id: "third-party-services",
        heading: "Service Providers & Storage",
        paragraphs: [
          "StayPoint relies on trusted infrastructure services for core capabilities, including MongoDB Atlas for encrypted database storage, Cloudinary for uploaded images, Mapbox for property location maps, and Razorpay for payment & refund processing.",
        ],
      },
      {
        id: "cookies-and-controls",
        heading: "Cookies, Preferences & Account Control",
        paragraphs: [
          "StayPoint uses an HTTP-only session cookie to keep you signed in securely, and stores your light/dark theme preference locally in your browser.",
          "You can update your profile details, email address, password, wishlist, and profile photo anytime from your Profile & Settings page.",
        ],
      },
    ],
  },
  terms: {
    activeDoc: "terms",
    title: "Terms of Service",
    kicker: "StayPoint Platform Terms",
    heroIcon: "fa-file-contract",
    lastUpdated: "December 2026",
    subtitle:
      "Rules and policies governing property listings, reservations, Razorpay payments, cancellations, and refunds on StayPoint.",
    sections: [
      {
        id: "accounts-and-roles",
        heading: "Accounts & Eligibility",
        paragraphs: [
          "By registering on StayPoint, you agree to provide accurate account details (including a valid email address and 10-digit mobile number) and keep your login credentials secure.",
          "Users can browse and book stays as Guests, or enable Host access to publish and manage property listings.",
        ],
      },
      {
        id: "bookings-and-payments",
        heading: "Booking Requests, GST & Payments",
        paragraphs: [
          "Stay totals are calculated from the property's nightly rate, stay duration, and applicable Indian hotel GST slabs (0% up to ₹1,000/night, 5% for ₹1,001–₹7,500/night, and 18% above ₹7,500/night, unless marked tax-exempt).",
          "Payment via Razorpay must be confirmed before your booking is finalized. If room capacity is available, the booking is automatically confirmed; otherwise, the payment is fully refunded. You receive an email and downloadable PDF receipt.",
        ],
      },
      {
        id: "cancellation-and-refunds",
        heading: "Cancellations & Refund Policy",
        paragraphs: [
          "Clear refund rules apply depending on who initiates the cancellation:",
        ],
        bullets: [
          "Guest cancellation: Paid bookings cancelled 7 or more calendar days before check-in receive a full refund. Cancellations 2–6 calendar days before check-in incur a fee of 10% of the pre-GST stay subtotal, capped at ₹500. Cancellations less than 2 calendar days before check-in incur a fee of 50% of the pre-GST stay subtotal. Calendar days are counted from the check-in date. Cancellations are not available after check-in; no-shows are not refundable.",
          "Host cancellation or room unavailability after payment results in a full refund with no guest cancellation fee.",
          "Host actions: Hosts may decline unpaid pending requests, but cannot decline a booking after payment has been confirmed or delete a listing with an upcoming paid booking. The guest must initiate cancellation under the guest cancellation policy.",
          "Refund receipts: A downloadable Cancellation & Refund PDF receipt showing the deducted fee and refunded total is available from My bookings.",
        ],
      },
      {
        id: "host-responsibilities",
        heading: "Host Responsibilities",
        paragraphs: [
          "Hosts are responsible for keeping property descriptions, room counts, nightly pricing, photos, and contact details accurate, and for promptly reviewing booking requests.",
        ],
      },
      {
        id: "acceptable-use",
        heading: "Acceptable Use & Updates",
        paragraphs: [
          "You agree not to submit fraudulent bookings, manipulate payment verification, upload misleading listings or abusive reviews, or interfere with platform availability. StayPoint may update these terms as new platform features are introduced.",
        ],
      },
    ],
  },
};

function renderLegalPage(res, key) {
  const pageData = LEGAL_PAGES[key];
  return res.render("legal.ejs", pageData);
}

module.exports.renderPrivacyPage = (req, res) => renderLegalPage(res, "privacy");
module.exports.renderTermsPage = (req, res) => renderLegalPage(res, "terms");

module.exports.pauseAllHostListings = async (req, res) => {
  if (!isHostUser(req.user)) {
    req.flash("error", "Only host accounts can pause listings.");
    return res.redirect("/profile#tab-settings");
  }

  const result = await pauseHostListings(req.user._id);
  if (!result.ok) {
    req.flash("error", result.message || "Unable to pause listings right now.");
    return res.redirect("/profile#tab-settings");
  }

  req.flash(
    "success",
    `Paused ${result.pausedCount} ${result.pausedCount === 1 ? "listing" : "listings"}. Past booking history remains intact.`,
  );
  return res.redirect("/profile#tab-settings");
};

module.exports.deleteAccount = async (req, res, next) => {
  const currentPassword = String(req.body?.currentPassword || "");
  const hasConfirmText = req.body?.confirmText !== undefined;
  const confirmText = String(req.body?.confirmText || "").trim().toUpperCase();

  if (!currentPassword) {
    req.flash("error", "Enter your current password to delete your account.");
    return res.redirect("/profile#tab-settings");
  }

  if (hasConfirmText && confirmText !== "DELETE") {
    req.flash("error", "Type DELETE to confirm permanent account deletion.");
    return res.redirect("/profile#tab-settings");
  }

  const authentication = await req.user.authenticate(currentPassword);
  if (!authentication?.user) {
    req.flash("error", "Your current password is incorrect.");
    return res.redirect("/profile#tab-settings");
  }

  const outcome = await deleteAccountWithCleanup({
    userId: req.user._id,
    sessionIds: req.sessionID ? [req.sessionID] : [],
  });
  if (!outcome.ok) {
    req.flash("error", outcome.message || "Account cannot be deleted right now.");
    return res.redirect("/profile#tab-settings");
  }

  void mailerService
    .sendAccountDeletedEmail({
      to: outcome.originalEmail,
      username: outcome.originalUsername,
      deletedReviewsCount: outcome.deletedReviewsCount,
      deletedListingsCount: outcome.deletedListingsCount,
      archivedListingsCount: outcome.archivedListingsCount,
    })
    .catch((err) => {
      console.error("Failed to send account deletion confirmation email:", err);
    });

  return req.logout((logoutErr) => {
    if (logoutErr) return next(logoutErr);
    if (!req.session) {
      return res.redirect("/listings?accountDeleted=1");
    }
    return req.session.destroy(() => {
      res.clearCookie("connect.sid");
      return res.redirect("/listings?accountDeleted=1");
    });
  });
};
