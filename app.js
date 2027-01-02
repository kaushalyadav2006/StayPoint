if (process.env.NODE_ENV != "production") {
  require("dotenv").config({ quiet: true });
}

function validateEnv() {
  const missing = [];
  if (!process.env.ATLASDB_URL && !process.env.MONGO_URI) {
    missing.push("ATLASDB_URL (or MONGO_URI)");
  }
  if (!process.env.SECRET) {
    missing.push("SECRET");
  }
  if (!process.env.MAP_TOKEN) {
    missing.push("MAP_TOKEN");
  }
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }
}

validateEnv();

const express = require("express");
const app = express();
const helmet = require("helmet");
const mongoose = require("mongoose");
const path = require("path");
const methodOverride = require("method-override");
const ejsMate = require("ejs-mate");
const ExpressError = require("./utils/ExpressError.js");
const Listing = require("./models/listing.js");
const { getCachedSuggestedDestinations } = require("./utils/mobileDestinations.js");
const wrapAsync = require("./utils/wrapAsync.js");
const { isHostUser } = require("./middleware.js");
const { resolveActiveAccountMode } = require("./utils/accountMode.js");
const bookingController = require("./controllers/bookings.js");
const {
  priceQuote,
  computeGuestCancellationDetails,
} = require("./utils/bookingPricing.js");
const {
  startExtensionHoldCleanupWorker,
  stopExtensionHoldCleanupWorker,
} = require("./utils/bookingExtensions.js");

const listingRouter = require("./routes/listing.js");
const reviewRouter = require("./routes/review.js");
const userRouter = require("./routes/user.js");

const session = require("express-session");
const MongoStore = require("connect-mongo").default;
const flash = require("connect-flash");
const passport = require("passport");
const LocalStrategy = require("passport-local");
const User = require("./models/user.js");

const isProduction = process.env.NODE_ENV === "production";
const mongoUrl = process.env.ATLASDB_URL || process.env.MONGO_URI;
const sessionSecret = process.env.SECRET;
const port = Number(process.env.PORT) || 8080;

const DB_STATES = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

if (isProduction) {
  app.set("trust proxy", 1);
}

app.use(
  helmet({
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: [
          "'self'",
          "'unsafe-inline'",
          "https://cdn.jsdelivr.net",
          "https://api.mapbox.com",
          "https://*.razorpay.com",
          "https://unpkg.com",
        ],
        scriptSrcAttr: ["'unsafe-inline'"],
        styleSrc: [
          "'self'",
          "'unsafe-inline'",
          "https://cdn.jsdelivr.net",
          "https://cdnjs.cloudflare.com",
          "https://api.mapbox.com",
          "https://fonts.googleapis.com",
          "https://*.razorpay.com",
          "https://unpkg.com",
        ],
        fontSrc: [
          "'self'",
          "data:",
          "https://cdnjs.cloudflare.com",
          "https://fonts.gstatic.com",
        ],
        imgSrc: ["'self'", "data:", "blob:", "https:"],
        connectSrc: [
          "'self'",
          "https://api.mapbox.com",
          "https://events.mapbox.com",
          "https://*.razorpay.com",
          "https://cdn.jsdelivr.net",
        ],
        frameSrc: [
          "'self'",
          "https://*.razorpay.com",
          "https:",
        ],
        formAction: [
          "'self'",
          "https://*.razorpay.com",
          "https:",
        ],
        workerSrc: ["'self'", "blob:"],
        upgradeInsecureRequests: isProduction ? [] : null,
      },
    },
  }),
);

// Razorpay webhook needs raw request bytes before express.json() for HMAC-SHA256 verification.
app.post(
  "/webhooks/razorpay",
  express.raw({ type: "application/json" }),
  wrapAsync(bookingController.handleRazorpayWebhook),
);

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(methodOverride("_method"));
app.engine("ejs", ejsMate);
app.use(express.static(path.join(__dirname, "public")));
app.get("/js/bookingPricing.js", (req, res) => {
  res.sendFile(path.join(__dirname, "utils/bookingPricing.js"));
});

app.get("/favicon.ico", (req, res) => {
  res.redirect(302, "/staypoint-logo.svg");
});

app.get("/health", (req, res) => {
  const state = mongoose.connection.readyState;
  const isConnected = state === 1;
  res.status(isConnected ? 200 : 503).json({
    status: isConnected ? "ok" : "degraded",
    db: DB_STATES[state] || "unknown",
    uptimeSeconds: Math.round(process.uptime()),
  });
});

const store = MongoStore.create({
  mongoUrl,
  crypto: {
    secret: sessionSecret,
  },
  touchAfter: 24 * 3600,
});
store.on("error", (err) => {
  console.error("Error in Mongo session store:", err);
});

const sessionOption = {
  store,
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 7 * 24 * 60 * 60 * 1000,
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction,
  },
};

app.use(session(sessionOption));
app.use(flash());

app.use(passport.initialize());
app.use(passport.session());
passport.use(new LocalStrategy(User.authenticate()));

passport.serializeUser(User.serializeUser());
passport.deserializeUser(User.deserializeUser());

app.use(async (req, res, next) => {
  if (req.user?.isDeleted) {
    req.logout(() => {});
    if (req.session?.destroy) {
      req.session.destroy(() => {});
    }
    req.user = null;
  } else if (req.user?._id && req.sessionID) {
    const tracked = Array.isArray(req.user.activeSessionIds)
      ? req.user.activeSessionIds
      : [];
    if (!tracked.includes(req.sessionID)) {
      tracked.push(req.sessionID);
      req.user.activeSessionIds = tracked.slice(-25);
      void User.updateOne(
        { _id: req.user._id, isDeleted: { $ne: true } },
        {
          $push: {
            activeSessionIds: { $each: [req.sessionID], $slice: -25 },
          },
        },
      ).catch(() => {});
    }
  }
  res.locals.success = req.flash("success");
  res.locals.error = req.flash("error");
  res.locals.currUser = req.user;
  res.locals.canHost = Boolean(req.user) && isHostUser(req.user);
  res.locals.canGuest = Boolean(req.user);
  res.locals.canHostAccount = res.locals.canHost;
  res.locals.activeAccountMode = resolveActiveAccountMode(
    req.user,
    req.session.accountMode,
  );
  if (req.user) {
    req.session.accountMode = res.locals.activeAccountMode;
  }
  res.locals.mapToken = process.env.MAP_TOKEN || "";
  res.locals.priceQuote = priceQuote;
  res.locals.computeGuestCancellationDetails = computeGuestCancellationDetails;
  const rawReqPath = req.path || "/";
  res.locals.currentPath =
    rawReqPath.length > 1 ? rawReqPath.replace(/\/+$/, "") || "/" : rawReqPath;
  res.locals.mobileSuggestedDestinations = [];
  if (
    req.method === "GET" &&
    mongoose.connection.readyState === 1 &&
    !res.locals.currentPath.startsWith("/profile") &&
    res.locals.currentPath !== "/listings" &&
    res.locals.currentPath !== "/"
  ) {
    try {
      res.locals.mobileSuggestedDestinations =
        await getCachedSuggestedDestinations(Listing);
    } catch {
      res.locals.mobileSuggestedDestinations = [];
    }
  }
  next();
});

app.get("/", (req, res) => {
  res.redirect("/listings");
});

app.use("/listings", listingRouter);
app.use("/listings/:id/reviews", reviewRouter);
app.use("/", userRouter);

// 404 handler
app.use((req, res, next) => {
  next(new ExpressError(404, "Page Not Found"));
});

// error handler (ONLY ONE)
app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }
  let { statusCode = 500, message = "Something went wrong" } = err;
  if (err?.name === "MulterError") {
    statusCode = 400;
    if (err.code === "LIMIT_FILE_SIZE") {
      message = "Uploaded image is too large. Please keep each file under the upload limit.";
    } else if (err.code === "LIMIT_FILE_COUNT") {
      message = "Too many images uploaded at once.";
    }
  }
  if (isProduction && statusCode >= 500) {
    message = "Something went wrong. Please try again later.";
  }
  const wantsJson =
    req.xhr ||
    (typeof req.get === "function" &&
      String(req.get("Accept") || "").includes("application/json")) ||
    req.is?.("application/json");
  if (wantsJson) {
    return res.status(statusCode).json({ ok: false, message });
  }
  res.status(statusCode).render("listings/error.ejs", { message });
});

let server;

async function startServer() {
  await mongoose.connect(mongoUrl);
  console.log("Connected to db");
  startExtensionHoldCleanupWorker();
  server = app.listen(port, () => {
    console.log(`Server is listening on port ${port}`);
  });
  return server;
}

async function shutdown(signal) {
  console.log(`Received ${signal}. Shutting down gracefully...`);
  try {
    stopExtensionHoldCleanupWorker();
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await mongoose.connection.close();
    process.exit(0);
  } catch (err) {
    console.error("Error during graceful shutdown:", err);
    process.exit(1);
  }
}

if (require.main === module) {
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  startServer().catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
}

module.exports = { app, startServer, shutdown, validateEnv };
