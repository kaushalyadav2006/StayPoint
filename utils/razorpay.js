const crypto = require("crypto");
const Razorpay = require("razorpay");

function getRazorpayCredentials() {
  const keyId = String(process.env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = String(process.env.RAZORPAY_KEY_SECRET || "").trim();
  return { keyId, keySecret };
}

function getRazorpayKeyId() {
  return getRazorpayCredentials().keyId;
}

function isRazorpayConfigured() {
  const { keyId, keySecret } = getRazorpayCredentials();
  return Boolean(keyId && keySecret);
}

function getRazorpayClient() {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) {
    const err = new Error(
      "Razorpay test API keys (RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET) are not configured.",
    );
    err.statusCode = 503;
    throw err;
  }
  return new Razorpay({ key_id: keyId, key_secret: keySecret });
}

function verifyRazorpaySignature({ orderId, paymentId, signature }) {
  const { keySecret } = getRazorpayCredentials();
  if (!keySecret || !orderId || !paymentId || !signature) {
    return false;
  }
  const expected = crypto
    .createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(String(signature).trim(), "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function getRazorpayWebhookSecret() {
  return String(process.env.RAZORPAY_WEBHOOK_SECRET || "").trim();
}

function verifyRazorpayWebhookSignature(
  rawBody,
  signature,
  webhookSecret = getRazorpayWebhookSecret(),
) {
  if (!webhookSecret || rawBody === undefined || rawBody === null || !signature) {
    return false;
  }
  const bodyBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(String(rawBody), "utf8");
  const expected = crypto
    .createHmac("sha256", webhookSecret)
    .update(bodyBuffer)
    .digest("hex");

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(String(signature).trim(), "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

async function createRazorpayOrder({ amountInPaise, receipt, notes = {} }) {
  const client = getRazorpayClient();
  return client.orders.create({
    amount: Math.round(amountInPaise),
    currency: "INR",
    receipt: String(receipt || "").slice(0, 40),
    notes,
  });
}

async function refundRazorpayPayment({ paymentId, amountInPaise, notes = {} }) {
  const client = getRazorpayClient();
  return client.payments.refund(paymentId, {
    amount: Math.round(amountInPaise),
    notes,
  });
}

module.exports = {
  getRazorpayCredentials,
  getRazorpayKeyId,
  isRazorpayConfigured,
  getRazorpayClient,
  verifyRazorpaySignature,
  getRazorpayWebhookSecret,
  verifyRazorpayWebhookSignature,
  createRazorpayOrder,
  refundRazorpayPayment,
};
