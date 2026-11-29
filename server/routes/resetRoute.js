// routes/resetRoute.js
const express = require('express');
const rateLimit = require('express-rate-limit');
const { sendOtp, verifyOtp, resetPassword } = require('../controllers/resetController');

const router = express.Router();

const isTest = () => process.env.NODE_ENV === 'test';

// Limits code requests per IP (inbox spamming, widening a guessing window).
const otpRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skip: isTest,
  message: { message: 'Too many code requests. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Limits verify/reset attempts per IP. The per-code attempt counter in the controller covers one email;
// this covers one IP trying many emails.
const otpVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  skip: isTest,
  message: { message: 'Too many attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

router.post('/send-otp', otpRequestLimiter, sendOtp);
router.post('/verify-otp', otpVerifyLimiter, verifyOtp);
router.post('/reset-password', otpVerifyLimiter, resetPassword);

module.exports = router;