// controllers/resetController.js
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const OtpStore = require('../models/otpStore');
const { sendOTPEmail } = require('../utils/sendEmail');
const { asyncHandler, throwError } = require('../utils/errorHandler');

const MAX_ATTEMPTS = 5;
const OTP_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const GENERIC_SENT = { message: 'If that email is registered, a code has been sent.' };

const str = (v) => (typeof v === 'string' ? v : '');
const normalizeEmail = (email) => email.toLowerCase().trim();

// crypto.randomInt, not Math.random: Math.random is predictable and must never make secrets
const generateOtp = () => String(crypto.randomInt(100000, 1000000));

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * Checks a code. Every check uses up one attempt, counted ATOMICALLY in the database, so 100 parallel
 * guesses still get only MAX_ATTEMPTS tries in total (a read-then-save counter would let them all through).
 */
const checkOtp = async (email, otp) => {
  const record = await OtpStore.findOneAndUpdate(
    { email, attempts: { $lt: MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { returnDocument: 'after' }
  );
  if (!record) throwError('Invalid or expired code', 400); // no code, or all attempts used

  if (Date.now() > new Date(record.expiresAt).getTime()) {
    await OtpStore.deleteOne({ email });
    throwError('Invalid or expired code', 400);
  }
  if (!safeEqual(record.otp, otp)) throwError('Invalid or expired code', 400);
};

// ─── 1. SEND OTP ───
exports.sendOtp = asyncHandler(async (req, res) => {
  const email = str(req.body?.email);
  if (!email) throwError('Email is required', 400);
  const normalizedEmail = normalizeEmail(email);

  const user = await User.findOne({ email: normalizedEmail });
  if (!user || user.status !== 'active') return res.json(GENERIC_SENT); // same answer either way

  // Cooldown: one code per minute per account, so nobody can flood a victim's inbox
  const existing = await OtpStore.findOne({ email: normalizedEmail });
  if (existing) {
    const issuedAt = new Date(existing.expiresAt).getTime() - OTP_TTL_MS;
    if (Date.now() - issuedAt < RESEND_COOLDOWN_MS) return res.json(GENERIC_SENT);
  }

  const otp = generateOtp();
  await OtpStore.findOneAndUpdate(
    { email: normalizedEmail },
    { otp, expiresAt: Date.now() + OTP_TTL_MS, attempts: 0 },
    { upsert: true, returnDocument: 'after' }
  );

  await sendOTPEmail(normalizedEmail, otp, 'password reset');

  if (process.env.NODE_ENV !== 'production') {
    console.log(`OTP for ${normalizedEmail}: ${otp}`);
  }
  res.json(GENERIC_SENT);
});

// ─── 2. VERIFY OTP ───
exports.verifyOtp = asyncHandler(async (req, res) => {
  const email = str(req.body?.email);
  const otp = str(req.body?.otp);
  if (!email || !otp) throwError('Email and OTP required', 400);

  await checkOtp(normalizeEmail(email), otp);
  res.json({ message: 'Code verified successfully' });
});

// ─── 3. RESET PASSWORD ───
exports.resetPassword = asyncHandler(async (req, res) => {
  const email = str(req.body?.email);
  const otp = str(req.body?.otp);
  const newPassword = str(req.body?.newPassword);

  if (!email || !otp || !newPassword) throwError('Email, code, and new password required', 400);
  if (newPassword.length < 8 || newPassword.length > 72) {
    throwError('Password must be between 8 and 72 characters', 400);
  }

  const normalizedEmail = normalizeEmail(email);
  await checkOtp(normalizedEmail, otp);

  const hashed = await bcrypt.hash(newPassword, 10);
  await User.findOneAndUpdate({ email: normalizedEmail }, { password: hashed });
  await OtpStore.deleteOne({ email: normalizedEmail }); // the code works once

  res.json({ message: 'Password reset successful' });
});