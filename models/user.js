const mongoose = require("mongoose");
const Schema = mongoose.Schema;
const passportLocalMongoose = require("passport-local-mongoose").default;
const userSchema = new Schema({
    email: {
        type: String,
        required: true,
        trim: true,
        lowercase: true,
    },
    role: {
        type: String,
        enum: ["guest", "host"],
        default: "guest",
    },
    profilePicture: {
        url: String,
        filename: String,
    },
});

userSchema.pre("validate", function normalizeLegacyRole() {
    if (!this.isNew && this.role === "both") {
        this.role = "host";
    }
    if ((this.isNew || this.isModified("email")) && this.email) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(this.email)) {
            this.invalidate("email", "Please enter a valid email address.");
        }
    }
});

// apply plugin correctly
userSchema.plugin(passportLocalMongoose);

module.exports = mongoose.model("User", userSchema);
