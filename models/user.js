const mongoose = require("mongoose");
const Schema = mongoose.Schema;
const passportLocalMongoose = require("passport-local-mongoose").default;

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizePhoneDigits(value) {
    if (typeof value !== "string" && typeof value !== "number") return "";
    const digits = String(value).replace(/\D/g, "");
    if (digits.length === 10) return digits;
    if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
    if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
    return "";
}

const userSchema = new Schema({
    email: {
        type: String,
        required: true,
        unique: true,
        trim: true,
        lowercase: true,
    },
    phone: {
        type: String,
        trim: true,
        unique: true,
        sparse: true,
        validate: {
            validator(value) {
                return !value || /^\d{10}$/.test(value);
            },
            message: "Please enter a valid 10-digit mobile number.",
        },
    },
    resetPasswordTokenHash: {
        type: String,
        default: undefined,
    },
    resetPasswordExpiresAt: {
        type: Date,
        default: undefined,
    },
    recoveryOtpHash: {
        type: String,
        default: undefined,
    },
    recoveryOtpExpiresAt: {
        type: Date,
        default: undefined,
    },
    recoveryOtpAttempts: {
        type: Number,
        default: 0,
    },
    recoveryOtpSentAt: {
        type: Date,
        default: undefined,
    },
    pendingEmail: {
        type: String,
        trim: true,
        lowercase: true,
        default: undefined,
    },
    emailChangeOtpHash: {
        type: String,
        default: undefined,
    },
    emailChangeOtpExpiresAt: {
        type: Date,
        default: undefined,
    },
    emailChangeOtpAttempts: {
        type: Number,
        default: 0,
    },
    emailChangeOtpSentAt: {
        type: Date,
        default: undefined,
    },
    emailChangeResendCount: {
        type: Number,
        default: 0,
    },
    emailChangeResendWindowStart: {
        type: Date,
        default: undefined,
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
    fullName: {
        type: String,
        trim: true,
        maxlength: [80, "Full name cannot exceed 80 characters."],
        default: "",
    },
    gender: {
        type: String,
        enum: ["", "male", "female", "prefer-not-to-say"],
        default: "",
    },
    age: {
        type: Number,
        min: [1, "Please enter a valid age between 1 and 120."],
        max: [120, "Please enter a valid age between 1 and 120."],
        default: null,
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
    activeSessionIds: {
        type: [String],
        default: [],
    },
    isDeleted: {
        type: Boolean,
        default: false,
        index: true,
    },
    deletedAt: {
        type: Date,
        default: undefined,
    },
});

userSchema.pre("validate", function normalizeLegacyRole() {
    if (!this.isNew && this.role === "both") {
        this.role = "host";
    }
    if (this.phone === "" || this.phone === null) {
        this.phone = undefined;
    } else if (typeof this.phone === "string") {
        const normalizedPhone = normalizePhoneDigits(this.phone);
        if (normalizedPhone) {
            this.phone = normalizedPhone;
        }
    }
    if ((this.isNew || this.isModified("email")) && this.email) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(this.email)) {
            this.invalidate("email", "Please enter a valid email address.");
        }
    }
});

// Support signing in with registered username, email (case-insensitive), or 10-digit phone number.
userSchema.plugin(passportLocalMongoose, {
    usernameQueryFields: ["email", "phone"],
    findByUsername: (model, queryParameters) => {
        const normalizedOr = [];
        for (const param of queryParameters.$or || []) {
            if (typeof param.email === "string") {
                const cleanEmail = param.email.trim();
                if (cleanEmail) {
                    normalizedOr.push({ email: new RegExp(`^${escapeRegex(cleanEmail)}$`, "i") });
                }
            } else if (typeof param.phone === "string") {
                const cleanPhone = normalizePhoneDigits(param.phone) || param.phone.trim();
                if (cleanPhone) {
                    normalizedOr.push({ phone: cleanPhone });
                }
            } else if (param && Object.keys(param).length) {
                normalizedOr.push(param);
            }
        }
        const activeFilter = { isDeleted: { $ne: true } };
        const baseQuery = normalizedOr.length ? { $or: normalizedOr } : queryParameters;
        return model.findOne({ $and: [activeFilter, baseQuery] });
    },
    errorMessages: {
        IncorrectPasswordError: "Incorrect username, email, phone number, or password.",
        IncorrectUsernameError: "Incorrect username, email, phone number, or password.",
        UserExistsError: "A user with that username is already registered.",
    },
});

userSchema.statics.normalizePhoneDigits = normalizePhoneDigits;

module.exports = mongoose.model("User", userSchema);
