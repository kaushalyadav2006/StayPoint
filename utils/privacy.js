function isReviewAuthorVisible(review) {
  const author = review?.author;
  if (!author || typeof author !== "object") return false;
  if (author.isDeleted) return false;
  return author.privacySettings?.showProfileInReviews !== false;
}

/**
 * Masks review author identity when the author has disabled "Show my name on reviews"
 * or their account is deleted/unavailable. Works for both HTML templates and public API responses.
 */
function sanitizeReviewForPublic(review, viewerUserId = null) {
  if (!review) return null;
  const plain = typeof review.toObject === "function" ? review.toObject() : { ...review };
  const rawAuthor = plain.author && typeof plain.author === "object" ? plain.author : null;
  const authorId = rawAuthor?._id || plain.author || null;
  const isViewerOwner = Boolean(
    viewerUserId && authorId && String(authorId) === String(viewerUserId),
  );
  const visible = isReviewAuthorVisible(plain);

  if (!visible) {
    return {
      ...plain,
      name: "StayPoint guest",
      displayAuthorName: "StayPoint guest",
      displayAuthorAvatarUrl: "",
      isAnonymousGuest: true,
      canDelete: isViewerOwner,
      author: null,
    };
  }

  const username = String(rawAuthor?.username || plain.name || "member").trim();
  const avatarUrl = String(rawAuthor?.profilePicture?.url || "").trim();

  return {
    ...plain,
    name: username,
    displayAuthorName: `@${username}`,
    displayAuthorAvatarUrl: avatarUrl,
    isAnonymousGuest: false,
    canDelete: isViewerOwner,
    author: {
      _id: authorId,
      username,
      profilePicture: avatarUrl ? { url: avatarUrl } : undefined,
    },
  };
}

function sanitizeReviewsForPublic(reviews = [], viewerUserId = null) {
  if (!Array.isArray(reviews)) return [];
  return reviews.map((rev) => sanitizeReviewForPublic(rev, viewerUserId)).filter(Boolean);
}

/**
 * Guest contact (email + phone) may only be shared with the listing host when:
 * 1) the booking is confirmed, AND
 * 2) the guest has enabled "Share contact with host" (allowHostContact !== false).
 */
function getHostContactShareStatus(booking) {
  if (!booking) {
    return { allowed: false, reason: "Booking unavailable." };
  }
  const status = String(booking.status || "pending").toLowerCase();
  if (status !== "confirmed") {
    return {
      allowed: false,
      reason: "Contact details unlock only after the booking is confirmed.",
    };
  }
  const guestDoc = booking.guest && typeof booking.guest === "object" ? booking.guest : null;
  if (guestDoc?.isDeleted) {
    return {
      allowed: false,
      reason: "Guest account is no longer active.",
    };
  }
  if (guestDoc?.privacySettings?.allowHostContact === false) {
    return {
      allowed: false,
      reason: "Hidden by guest privacy settings.",
    };
  }
  return { allowed: true, reason: "" };
}

function canShareContactWithHost(booking) {
  return getHostContactShareStatus(booking).allowed;
}

/**
 * Strips guest contact fields unless the viewer is the booking guest
 * or the listing host of a confirmed booking where contact sharing is enabled.
 */
function stripSensitiveInternalFields(plain, { maskLeadContact = false } = {}) {
  delete plain.checkInSecret;
  delete plain.checkInPinHash;
  delete plain.razorpaySignature;
  delete plain.razorpayOrderId;
  if (plain.checkInVerification && Array.isArray(plain.checkInVerification.guestDocs)) {
    plain.checkInVerification = {
      ...plain.checkInVerification,
      guestDocs: plain.checkInVerification.guestDocs.map((doc) => {
        if (!doc || typeof doc !== "object") return doc;
        const { encryptedIdNumber, ...safeDoc } = doc;
        return safeDoc;
      }),
    };
  }
  if (maskLeadContact && plain.leadGuestChange) {
    plain.leadGuestChange = {
      ...plain.leadGuestChange,
      requestedEmail: "",
      requestedPhone: "",
    };
  }
  return plain;
}

function sanitizeBookingContactForViewer(booking, viewerUserId, hostOwnerIdOverride = null) {
  if (!booking) return null;
  const plain = typeof booking.toObject === "function" ? booking.toObject() : { ...booking };
  const guestObj = plain.guest && typeof plain.guest === "object" ? plain.guest : null;
  const guestId = guestObj?._id || plain.guest || null;
  const hostId =
    hostOwnerIdOverride ||
    plain.listing?.owner?._id ||
    plain.listing?.owner ||
    null;

  const isBookingGuest = Boolean(
    viewerUserId && guestId && String(guestId) === String(viewerUserId),
  );
  const isListingHost = Boolean(
    viewerUserId && hostId && String(hostId) === String(viewerUserId),
  );

  if (isBookingGuest) {
    return stripSensitiveInternalFields({
      ...plain,
      hostContactAllowed: true,
      hostContactHiddenReason: "",
    });
  }

  if (!isListingHost) {
    const cleanGuest = guestObj
      ? { _id: guestId, username: guestObj.username }
      : guestId;
    return stripSensitiveInternalFields(
      {
        ...plain,
        guest: cleanGuest,
        guestEmail: undefined,
        guestPhone: undefined,
        hostContactAllowed: false,
        hostContactHiddenReason: "Unauthorized.",
      },
      { maskLeadContact: true },
    );
  }

  const shareStatus = getHostContactShareStatus(plain);
  if (shareStatus.allowed) {
    const cleanGuest = guestObj
      ? {
          _id: guestId,
          username: guestObj.username,
        }
      : guestId;
    return stripSensitiveInternalFields({
      ...plain,
      guest: cleanGuest,
      hostContactAllowed: true,
      hostContactHiddenReason: "",
    });
  }

  const cleanGuest = guestObj
    ? {
        _id: guestId,
        username: guestObj.username,
      }
    : guestId;

  return stripSensitiveInternalFields(
    {
      ...plain,
      guest: cleanGuest,
      guestEmail: "",
      guestPhone: "",
      hostContactAllowed: false,
      hostContactHiddenReason: shareStatus.reason,
    },
    { maskLeadContact: true },
  );
}

module.exports = {
  isReviewAuthorVisible,
  sanitizeReviewForPublic,
  sanitizeReviewsForPublic,
  getHostContactShareStatus,
  canShareContactWithHost,
  sanitizeBookingContactForViewer,
};
