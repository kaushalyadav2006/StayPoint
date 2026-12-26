require("dotenv").config({ quiet: true });
for (const key of [
  "GMAIL_CLIENT_ID",
  "GMAIL_CLIENT_SECRET",
  "GMAIL_REFRESH_TOKEN",
  "EMAIL_FROM",
]) {
  delete process.env[key];
}

const assert = require("assert");
const mongoose = require("mongoose");
const User = require("../models/user.js");
const Listing = require("../models/listing.js");
const Booking = require("../models/booking.js");
const Review = require("../models/review.js");
const userController = require("../controllers/user.js");
const mailerService = require("../utils/mailer.js");
const { isHost } = require("../middleware.js");

if (!process.env.MAP_TOKEN) {
  process.env.MAP_TOKEN = "pk.eyJ1Ijoic21va2UiLCJhIjoic21va2UifQ.c21va2U";
}

function extractDatabaseName(mongoUri) {
  const withoutQuery = String(mongoUri || "").split("?")[0].trim();
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^/]+)$/i.exec(withoutQuery);
  return match ? decodeURIComponent(match[1]).trim() : "";
}

function validateTestMongoUrl(rawUrl) {
  const testMongoUrl = String(rawUrl || "").trim();
  if (!testMongoUrl) {
    throw new Error("Refusing to run: TEST_MONGO_URL is missing in .env");
  }
  const dbName = extractDatabaseName(testMongoUrl);
  if (!dbName || !dbName.toLowerCase().includes("test")) {
    throw new Error(`Refusing to run: DB name "${dbName}" must contain "test".`);
  }
  return { testMongoUrl, dbName };
}

function createMockReq({ user, body = {}, headers = {}, xhr = false, path = "/profile" } = {}) {
  const flashes = [];
  return {
    user,
    body,
    headers,
    xhr,
    path,
    originalUrl: path,
    session: {
      save(cb) {
        if (cb) cb();
      },
      destroy(cb) {
        if (cb) cb();
      },
    },
    flash(type, msg) {
      flashes.push({ type, msg });
    },
    get(header) {
      const target = String(header || "").toLowerCase();
      for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === target) return v;
      }
      return undefined;
    },
    isAuthenticated() {
      return Boolean(this.user);
    },
    login(u, cb) {
      this.user = u;
      if (cb) cb();
    },
    logout(cb) {
      this.user = null;
      if (cb) cb();
    },
    _flashes: flashes,
  };
}

function createMockRes() {
  return {
    statusCode: 200,
    jsonPayload: null,
    redirectUrl: null,
    locals: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.jsonPayload = payload;
      return this;
    },
    redirect(url) {
      this.redirectUrl = url;
      return this;
    },
    clearCookie() {
      return this;
    },
  };
}

async function run() {
  const { testMongoUrl } = validateTestMongoUrl(process.env.TEST_MONGO_URL);
  await mongoose.connect(testMongoUrl);

  const createdUsers = [];
  const createdListings = [];
  const createdBookings = [];
  const createdReviews = [];

  const origSendEmailChangeOtp = mailerService.sendEmailChangeOtp;
  const origSendAccountDeletedEmail = mailerService.sendAccountDeletedEmail;

  try {
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;

    const guest = new User({
      username: `setguest_${suffix}`,
      email: `setguest_${suffix}@example.com`,
      phone: `98${String(Math.floor(10000000 + Math.random() * 89999999))}`,
      role: "guest",
    });
    await User.register(guest, "OldPass@123");
    createdUsers.push(guest._id);

    const otherUser = new User({
      username: `setother_${suffix}`,
      email: `setother_${suffix}@example.com`,
      phone: `97${String(Math.floor(10000000 + Math.random() * 89999999))}`,
      role: "guest",
    });
    await User.register(otherUser, "OtherPass@123");
    createdUsers.push(otherUser._id);

    // 1. Security: Guest blocked from host pages & APIs (JSON 403 & HTML redirect)
    {
      let nextCalled = false;
      const reqJson = createMockReq({
        user: guest,
        xhr: true,
        headers: { accept: "application/json" },
        path: "/host/dashboard",
      });
      const resJson = createMockRes();
      isHost(reqJson, resJson, () => {
        nextCalled = true;
      });
      assert.strictEqual(nextCalled, false);
      assert.strictEqual(resJson.statusCode, 403);
      assert.strictEqual(resJson.jsonPayload.ok, false);

      const reqHtml = createMockReq({
        user: guest,
        headers: { accept: "text/html" },
        path: "/host/dashboard",
      });
      const resHtml = createMockRes();
      isHost(reqHtml, resHtml, () => {
        nextCalled = true;
      });
      assert.strictEqual(nextCalled, false);
      assert.strictEqual(resHtml.redirectUrl, "/listings");
    }

    // 2. Security: Session-only identity (forged userId & role in req.body are ignored)
    {
      otherUser.privacySettings = {
        ...(otherUser.privacySettings || {}),
        showWishlistSummary: true,
      };
      await otherUser.save();

      const req = createMockReq({
        user: await User.findById(guest._id),
        body: {
          userId: String(otherUser._id),
          role: "host",
          bookingUpdates: "false",
          promotions: "true",
          hostRequests: "false",
          showWishlistSummary: "false",
        },
        headers: { accept: "application/json" },
        xhr: true,
      });
      const res = createMockRes();
      await userController.updateSettingsPreferences(req, res, (err) => {
        if (err) throw err;
      });
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.jsonPayload.ok, true);

      const freshGuest = await User.findById(guest._id).lean();
      const freshOther = await User.findById(otherUser._id).lean();
      assert.strictEqual(freshGuest.role, "guest", "role cannot be escalated via body.role");
      assert.strictEqual(
        freshGuest.notificationPreferences.bookingUpdates,
        true,
        "booking confirmations/receipts remain Always on",
      );
      assert.strictEqual(freshGuest.notificationPreferences.promotions, true);
      assert.strictEqual(
        freshGuest.notificationPreferences.hostRequests,
        true,
        "guest cannot toggle hostRequests preference",
      );
      assert.strictEqual(freshGuest.privacySettings.showWishlistSummary, false);
      assert.strictEqual(
        freshOther.privacySettings.showWishlistSummary,
        true,
        "forged body.userId must never mutate another user",
      );
    }

    // 2b. Edit Profile saves fullName, username, gender, age, bio and rejects invalid gender/age
    {
      const badAgeReq = createMockReq({
        user: await User.findById(guest._id),
        body: {
          fullName: "Kaushal Kumar",
          username: guest.username,
          gender: "male",
          age: "150",
          bio: "Hello",
          returnTo: "/profile#tab-settings",
        },
      });
      await userController.updateProfile(badAgeReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      assert(badAgeReq._flashes.some((f) => f.type === "error"));

      const badGenderReq = createMockReq({
        user: await User.findById(guest._id),
        body: {
          fullName: "Kaushal Kumar",
          username: guest.username,
          gender: "invalid_value",
          age: "24",
          bio: "Hello",
        },
      });
      await userController.updateProfile(badGenderReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      assert(badGenderReq._flashes.some((f) => f.type === "error"));

      const okProfileReq = createMockReq({
        user: await User.findById(guest._id),
        body: {
          fullName: "Kaushal Yadav",
          username: guest.username,
          gender: "male",
          age: "24",
          bio: "Verified guest profile",
          returnTo: "/profile#tab-settings",
        },
      });
      const okProfileRes = createMockRes();
      await userController.updateProfile(okProfileReq, okProfileRes, (err) => {
        if (err) throw err;
      });
      assert(okProfileReq._flashes.some((f) => f.type === "success"));
      assert.strictEqual(okProfileRes.redirectUrl, "/profile#tab-settings");

      const freshProfile = await User.findById(guest._id).lean();
      assert.strictEqual(freshProfile.fullName, "Kaushal Yadav");
      assert.strictEqual(freshProfile.gender, "male");
      assert.strictEqual(freshProfile.age, 24);
      assert.strictEqual(freshProfile.bio, "Verified guest profile");
    }

    // 3. Phone validation: reject non-10-digit phone, accept 10-digit phone
    {
      const badReq = createMockReq({
        user: await User.findById(guest._id),
        body: { phone: "12345" },
      });
      const badRes = createMockRes();
      await userController.updateSettingsPhone(badReq, badRes, (err) => {
        if (err) throw err;
      });
      assert(badReq._flashes.some((f) => f.type === "error"));

      const newPhone = `99${String(Math.floor(10000000 + Math.random() * 89999999))}`;
      const goodReq = createMockReq({
        user: await User.findById(guest._id),
        body: { phone: newPhone },
      });
      const goodRes = createMockRes();
      await userController.updateSettingsPhone(goodReq, goodRes, (err) => {
        if (err) throw err;
      });
      assert(goodReq._flashes.some((f) => f.type === "success"));
      const fresh = await User.findById(guest._id).lean();
      assert.strictEqual(fresh.phone, newPhone);
    }

    // 4. Email change: requires current password + OTP verification, leaves old email intact on failure/wrong OTP
    {
      const wrongPwReq = createMockReq({
        user: await User.findById(guest._id),
        body: { currentPassword: "WrongPassword!", email: `new_${suffix}@example.com` },
      });
      const wrongPwRes = createMockRes();
      await userController.requestEmailChangeOtp(wrongPwReq, wrongPwRes, (err) => {
        if (err) throw err;
      });
      assert(wrongPwReq._flashes.some((f) => f.type === "error"));
      let fresh = await User.findById(guest._id).lean();
      assert.strictEqual(fresh.email, `setguest_${suffix}@example.com`);
      assert.strictEqual(fresh.pendingEmail || "", "");

      // Duplicate email rejected
      const dupReq = createMockReq({
        user: await User.findById(guest._id),
        body: { currentPassword: "OldPass@123", email: otherUser.email },
      });
      const dupRes = createMockRes();
      await userController.requestEmailChangeOtp(dupReq, dupRes, (err) => {
        if (err) throw err;
      });
      assert(dupReq._flashes.some((f) => f.type === "error"));

      // Simulated email delivery failure clears pending OTP & preserves old email
      mailerService.sendEmailChangeOtp = async () => ({ sent: false, reason: "Simulated failure" });
      const failSendReq = createMockReq({
        user: await User.findById(guest._id),
        body: { currentPassword: "OldPass@123", email: `new_${suffix}@example.com` },
      });
      const failSendRes = createMockRes();
      await userController.requestEmailChangeOtp(failSendReq, failSendRes, (err) => {
        if (err) throw err;
      });
      assert(failSendReq._flashes.some((f) => f.type === "error"));
      fresh = await User.findById(guest._id).lean();
      assert.strictEqual(fresh.email, `setguest_${suffix}@example.com`);
      assert.strictEqual(fresh.pendingEmail || "", "");

      // Valid OTP dispatch -> old email untouched until verified
      let capturedCode = "";
      mailerService.sendEmailChangeOtp = async ({ code }) => {
        capturedCode = code;
        return { sent: true };
      };
      const reqOtp = createMockReq({
        user: await User.findById(guest._id),
        body: { currentPassword: "OldPass@123", email: `verified_${suffix}@example.com` },
      });
      const resOtp = createMockRes();
      await userController.requestEmailChangeOtp(reqOtp, resOtp, (err) => {
        if (err) throw err;
      });
      assert.strictEqual(capturedCode.length, 6);
      fresh = await User.findById(guest._id).lean();
      assert.strictEqual(fresh.email, `setguest_${suffix}@example.com`);
      assert.strictEqual(fresh.pendingEmail, `verified_${suffix}@example.com`);

      // Wrong OTP fails & keeps old email
      const wrongOtpReq = createMockReq({
        user: await User.findById(guest._id),
        body: { otp: "000000" },
      });
      const wrongOtpRes = createMockRes();
      await userController.verifyEmailChangeOtp(wrongOtpReq, wrongOtpRes, (err) => {
        if (err) throw err;
      });
      assert(wrongOtpReq._flashes.some((f) => f.type === "error"));
      fresh = await User.findById(guest._id).lean();
      assert.strictEqual(fresh.email, `setguest_${suffix}@example.com`);
      assert.strictEqual(fresh.emailChangeOtpAttempts, 1);

      // Resend cooldown: immediate resend within 60s is blocked
      const earlyResendReq = createMockReq({
        user: await User.findById(guest._id),
      });
      await userController.resendEmailChangeOtp(earlyResendReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      assert(earlyResendReq._flashes.some((f) => f.type === "error" && f.msg.includes("wait")));

      // After 60s cooldown, resend succeeds with a new code and resets attempts to 0
      await User.findByIdAndUpdate(guest._id, {
        emailChangeOtpSentAt: new Date(Date.now() - 61 * 1000),
      });
      let resentCode = "";
      mailerService.sendEmailChangeOtp = async ({ code }) => {
        resentCode = code;
        return { sent: true };
      };
      const okResendReq = createMockReq({
        user: await User.findById(guest._id),
      });
      await userController.resendEmailChangeOtp(okResendReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      assert(okResendReq._flashes.some((f) => f.type === "success"));
      assert.strictEqual(resentCode.length, 6);
      assert.strictEqual((await User.findById(guest._id).lean()).emailChangeOtpAttempts, 0);

      // Hourly resend limit: 5 sends per hour blocks further resends
      await User.findByIdAndUpdate(guest._id, {
        emailChangeOtpSentAt: new Date(Date.now() - 61 * 1000),
        emailChangeResendCount: 5,
        emailChangeResendWindowStart: new Date(Date.now() - 5 * 60 * 1000),
      });
      const limitResendReq = createMockReq({
        user: await User.findById(guest._id),
      });
      await userController.resendEmailChangeOtp(limitResendReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      assert(limitResendReq._flashes.some((f) => f.type === "error" && f.msg.includes("Too many")));

      // Attempt limit: 5 wrong OTP guesses clears pending state cleanly
      for (let i = 0; i < 5; i++) {
        const tryWrong = createMockReq({
          user: await User.findById(guest._id),
          body: { otp: "111111" },
        });
        await userController.verifyEmailChangeOtp(tryWrong, createMockRes(), (err) => {
          if (err) throw err;
        });
        assert(tryWrong._flashes.some((f) => f.type === "error"));
      }
      assert.strictEqual((await User.findById(guest._id).lean()).pendingEmail || "", "");

      // Expired code test: expired timestamp rejects even with the right OTP
      await User.findByIdAndUpdate(guest._id, {
        emailChangeOtpSentAt: new Date(Date.now() - 120 * 1000),
        emailChangeResendCount: 1,
        emailChangeResendWindowStart: new Date(Date.now() - 120 * 1000),
      });
      let expCode = "";
      mailerService.sendEmailChangeOtp = async ({ code }) => {
        expCode = code;
        return { sent: true };
      };
      await userController.requestEmailChangeOtp(
        createMockReq({
          user: await User.findById(guest._id),
          body: { currentPassword: "OldPass@123", email: `expired_${suffix}@example.com` },
        }),
        createMockRes(),
        (err) => {
          if (err) throw err;
        },
      );
      await User.findByIdAndUpdate(guest._id, {
        emailChangeOtpExpiresAt: new Date(Date.now() - 5 * 1000),
      });
      const expiredVerifyReq = createMockReq({
        user: await User.findById(guest._id),
        body: { otp: expCode },
      });
      await userController.verifyEmailChangeOtp(expiredVerifyReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      assert(expiredVerifyReq._flashes.some((f) => f.type === "error" && /expired/i.test(f.msg)));
      fresh = await User.findById(guest._id).lean();
      assert.strictEqual(fresh.email, `setguest_${suffix}@example.com`);
      assert.strictEqual(fresh.pendingEmail || "", "");

      // Fresh valid request + valid OTP replaces old email cleanly
      await User.findByIdAndUpdate(guest._id, {
        emailChangeOtpSentAt: new Date(Date.now() - 120 * 1000),
        emailChangeResendCount: 1,
      });
      let finalCode = "";
      mailerService.sendEmailChangeOtp = async ({ code }) => {
        finalCode = code;
        return { sent: true };
      };
      await userController.requestEmailChangeOtp(
        createMockReq({
          user: await User.findById(guest._id),
          body: { currentPassword: "OldPass@123", email: `verified_${suffix}@example.com` },
        }),
        createMockRes(),
        (err) => {
          if (err) throw err;
        },
      );
      const verifyReq = createMockReq({
        user: await User.findById(guest._id),
        body: { otp: finalCode },
      });
      const verifyRes = createMockRes();
      await userController.verifyEmailChangeOtp(verifyReq, verifyRes, (err) => {
        if (err) throw err;
      });
      assert(verifyReq._flashes.some((f) => f.type === "success"));
      fresh = await User.findById(guest._id).lean();
      assert.strictEqual(fresh.email, `verified_${suffix}@example.com`);
      assert.strictEqual(fresh.pendingEmail || "", "");
    }

    // 5. Password validation: <8 chars, mismatch, wrong current password, valid >=8 matching
    {
      const wrongCurrentPwReq = createMockReq({
        user: await User.findById(guest._id),
        body: { currentPassword: "WrongCurrent@1", newPassword: "NewPass@123", confirmPassword: "NewPass@123" },
      });
      await userController.updateSettingsPassword(wrongCurrentPwReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      assert(wrongCurrentPwReq._flashes.some((f) => f.type === "error" && /incorrect/i.test(f.msg)));
      const shortReq = createMockReq({
        user: await User.findById(guest._id),
        body: { currentPassword: "OldPass@123", newPassword: "Abc123!", confirmPassword: "Abc123!" },
      });
      await userController.updateSettingsPassword(shortReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      assert(shortReq._flashes.some((f) => f.type === "error" && f.msg.includes("8")));

      const mismatchReq = createMockReq({
        user: await User.findById(guest._id),
        body: { currentPassword: "OldPass@123", newPassword: "NewPass@123", confirmPassword: "NewPass@456" },
      });
      await userController.updateSettingsPassword(mismatchReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      assert(mismatchReq._flashes.some((f) => f.type === "error"));

      const goodPwReq = createMockReq({
        user: await User.findById(guest._id),
        body: { currentPassword: "OldPass@123", newPassword: "NewPass@123", confirmPassword: "NewPass@123" },
      });
      await userController.updateSettingsPassword(goodPwReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      assert(goodPwReq._flashes.some((f) => f.type === "success"));

      const authCheck = await (await User.findById(guest._id)).authenticate("NewPass@123");
      assert(authCheck.user, "New password should authenticate successfully");
    }

    // 6. Become a Host requires password & promotes guest -> host
    {
      const badHostReq = createMockReq({
        user: await User.findById(guest._id),
        body: { currentPassword: "WrongPassword!" },
      });
      await userController.becomeHost(badHostReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      assert.strictEqual((await User.findById(guest._id).lean()).role, "guest");

      const okHostReq = createMockReq({
        user: await User.findById(guest._id),
        body: { currentPassword: "NewPass@123" },
      });
      await userController.becomeHost(okHostReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      const promoted = await User.findById(guest._id).lean();
      assert.strictEqual(promoted.role, "host");
      assert.strictEqual(okHostReq.session.accountMode, "host");
    }

    // 7. Delete account blocks when active stay/hold exists, succeeds after clearing blockers + deletes authored reviews
    {
      const listing = await Listing.create({
        title: `Settings Test Villa ${suffix}`,
        description: "Test property",
        price: 2500,
        location: "Jaipur",
        country: "India",
        owner: otherUser._id,
        geometry: { type: "Point", coordinates: [75.7873, 26.9124] },
        totalRooms: 1,
        maxGuests: 2,
      });
      createdListings.push(listing._id);

      const now = new Date();
      const booking = await Booking.create({
        listing: listing._id,
        guest: guest._id,
        startAt: new Date(now.getTime() + 48 * 60 * 60 * 1000),
        endAt: new Date(now.getTime() + 72 * 60 * 60 * 1000),
        checkIn: new Date(now.getTime() + 48 * 60 * 60 * 1000),
        checkOut: new Date(now.getTime() + 72 * 60 * 60 * 1000),
        roomsBooked: 1,
        guests: 1,
        adultsCount: 1,
        guestName: "Settings Guest",
        guestPhone: "9876543210",
        guestEmail: `verified_${suffix}@example.com`,
        totalAmount: 2500,
        status: "confirmed",
        paymentStatus: "paid",
        razorpayOrderId: `order_set_${suffix}`,
      });
      createdBookings.push(booking._id);

      const review = await Review.create({
        name: guest.username,
        comment: "Great place for settings test",
        rating: 5,
        author: guest._id,
        listing: listing._id,
        booking: booking._id,
        verifiedStay: true,
      });
      createdReviews.push(review._id);

      // Blocked due to active stay
      const delBlockedReq = createMockReq({
        user: await User.findById(guest._id),
        body: { currentPassword: "NewPass@123", confirmText: "DELETE" },
      });
      await userController.deleteAccount(delBlockedReq, createMockRes(), (err) => {
        if (err) throw err;
      });
      assert(delBlockedReq._flashes.some((f) => f.type === "error"));
      assert.strictEqual((await User.findById(guest._id).lean()).isDeleted, false);

      // Mark stay cancelled -> deletion allowed
      await Booking.findByIdAndUpdate(booking._id, {
        status: "cancelled",
        endAt: new Date(now.getTime() - 60 * 1000),
        checkOut: new Date(now.getTime() - 60 * 1000),
      });
      mailerService.sendAccountDeletedEmail = async () => ({ sent: true });

      const delOkReq = createMockReq({
        user: await User.findById(guest._id),
        body: { currentPassword: "NewPass@123", confirmText: "DELETE" },
      });
      const delOkRes = createMockRes();
      await userController.deleteAccount(delOkReq, delOkRes, (err) => {
        if (err) throw err;
      });
      assert.strictEqual(delOkRes.redirectUrl, "/listings?accountDeleted=1");
      const deletedUser = await User.findById(guest._id).lean();
      assert.strictEqual(deletedUser.isDeleted, true);
      const remainingReview = await Review.findById(review._id).lean();
      assert.strictEqual(remainingReview, null, "Authored reviews must be deleted on account deletion");
    }

    console.log("ALL SETTINGS TESTS PASSED");
  } finally {
    mailerService.sendEmailChangeOtp = origSendEmailChangeOtp;
    mailerService.sendAccountDeletedEmail = origSendAccountDeletedEmail;
    await Review.deleteMany({ _id: { $in: createdReviews } }).catch(() => {});
    await Booking.deleteMany({ _id: { $in: createdBookings } }).catch(() => {});
    await Listing.deleteMany({ _id: { $in: createdListings } }).catch(() => {});
    await User.deleteMany({ _id: { $in: createdUsers } }).catch(() => {});
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
