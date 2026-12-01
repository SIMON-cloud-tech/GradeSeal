// routes/authRoute.js
const express = require('express');
const rateLimit = require('express-rate-limit');
const { register, login, getProfile, logout } = require('../controllers/authController');
const authMiddleware = require('../middleware/authMiddleware');
const { saveMySignature } = require('../controllers/userController');

const router = express.Router();

const isTest = () => process.env.NODE_ENV === 'test';

// 10 login attempts per 15 minutes per IP: generous for a person, painful for a script.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skip: isTest,
  message: { message: 'Too many login attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Stops bots from mass-registering accounts.
const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  skip: isTest,
  message: { message: 'Too many accounts created from this network. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

router.post('/register', registerLimiter, register);
router.post('/login', loginLimiter, login);
router.get('/profile', authMiddleware, getProfile);
router.put('/profile/signature', authMiddleware, saveMySignature);
router.post('/logout', logout);

module.exports = router;