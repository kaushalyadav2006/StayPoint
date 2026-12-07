const mongoose = require("mongoose");
const Schema = mongoose.Schema;
const passportLocalMongoose = require("passport-local-mongoose").default;

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const userSchema = new Schema({
    email: {
        type: String,
        required: true,
        unique: true,
        trim: true,
        lowercase: true,
    },
    role: {
        type: String,
        enum: ["guest", "host"],
        default: "guest",
    },
    bio: {
        type: String,
        trim: true,
        maxlength: [240, "Bio cannot exceed 240 characters."],
        default: "",
    },
    notificationPreferences: {
        bookingUpdates: {
            type: Boolean,
            default: true,
        },
        hostRequests: {
            type: Boolean,
            default: true,
        },
        promotions: {
            type: Boolean,
            default: false,
        },
    },
    privacySettings: {
        showProfileInReviews: {
            type: Boolean,
            default: true,
        },
        showWishlistSummary: {
            type: Boolean,
            default: false,
        },
        allowHostContact: {
            type: Boolean,
            default: true,
        },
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

// Support signing in with either registered email (case-insensitive) or username.
userSchema.plugin(passportLocalMongoose, {
    usernameQueryFields: ["email"],
    findByUsername: (model, queryParameters) => {
        const normalizedOr = (queryParameters.$or || []).map((param) => {
            if (typeof param.email === "string") {
                const cleanEmail = param.email.trim();
                return { email: new RegExp(`^${escapeRegex(cleanEmail)}$`, "i") };
            }
            return param;
        });
        return model.findOne({ $or: normalizedOr });
    },
    errorMessages: {
        IncorrectPasswordError: "Incorrect email, username, or password.",
        IncorrectUsernameError: "Incorrect email, username, or password.",
        UserExistsError: "A user with that username is already registered.",
    },
});

module.exports = mongoose.model("User", userSchema);
