if (process.env.NODE_ENV != "production") {
  // require("dotenv").config();
   require("dotenv").config({ quiet: true });
}
// console.log(process.env.SECRET);

const express = require("express");
const app = express();
const mongoose = require("mongoose");
const path = require("path");
const methodOverride = require("method-override");
const ejsMate = require("ejs-mate"); //for styling multiple ejs template
const ExpressError = require("./utils/ExpressError.js");

const listingRouter = require("./routes/listing.js");
const reviewRouter = require("./routes/review.js");
const userRouter = require("./routes/user.js");

const session = require("express-session");
const MongoStore = require("connect-mongo").default;
const flash = require("connect-flash");
const passport = require("passport");
const LocalStrategy = require("passport-local");
const User = require("./models/user.js");
const mongoUrl = process.env.ATLASDB_URL || process.env.MONGO_URI;
app.use(express.static("public"));

main()
  .then(() => {
    console.log("Connected to db");
  })
  .catch((err) => {
    console.log(err);
  });

async function main() {
  await mongoose.connect(mongoUrl);
}

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.urlencoded({ extended: true }));
app.use(methodOverride("_method"));
app.engine("ejs", ejsMate);
app.use(express.static(path.join(__dirname, "/public")));

const store = MongoStore.create({
  mongoUrl,
  crypto: {
    secret: process.env.SECRET,
  },
  touchAfter: 24 * 3600,
});
store.on("error", (err) => {
  console.log("error in mongo store", err);
});
const sessionOption = {
  store,
  secret: process.env.SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    expires: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    maxAge: 7 * 24 * 60 * 60 * 1000,
    httpOnly: true,
  },
};

// app.get("/", (req, res) => {
//   res.send("hii , I'm root");
// });

app.use(session(sessionOption));
app.use(flash()); //use it before routes

app.use(passport.initialize()); // a middleware that initialize passport
app.use(passport.session()); //a web application need the ability to identify users as they browse from page to page
passport.use(new LocalStrategy(User.authenticate())); //static method to authenticate model---Generate a function that use in passports's localStrategy

passport.serializeUser(User.serializeUser()); //searialize users into the session
passport.deserializeUser(User.deserializeUser()); //desearialize session--if, user ended his session

app.use((req, res, next) => {
  res.locals.success = req.flash("success");
  res.locals.error = req.flash("error");
  res.locals.currUser = req.user;
  const currentRole = req.user?.role || "both";
  res.locals.canHost = Boolean(req.user) && (currentRole === "host" || currentRole === "both");
  res.locals.canGuest = Boolean(req.user) && (currentRole === "guest" || currentRole === "both");
  res.locals.mapToken = process.env.MAP_TOKEN || "";
  next();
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
  let { statusCode = 500, message = "Something went wrong" } = err;
  res.status(statusCode).render("listings/error.ejs", { message });
});

app.listen(8080, () => {
  console.log("server is litening to port 8080");
});
