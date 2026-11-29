// controllers/authController.js
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { asyncHandler, throwError } = require('../utils/errorHandler');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error('JWT_SECRET is not set in environment variables');
}

const IS_PROD = process.env.NODE_ENV === 'production';

// SameSite 'lax' blocks cross-site form/POST requests (CSRF). Only use 'none' if your
// frontend is on a DIFFERENT domain from the API: set COOKIE_SAMESITE=none in that case.
const SAME_SITE = process.env.COOKIE_SAMESITE || 'lax';

const COOKIE_BASE = { httpOnly: true, secure: IS_PROD || SAME_SITE === 'none', sameSite: SAME_SITE };
const COOKIE_OPTIONS = { ...COOKIE_BASE, maxAge: 7 * 24 * 60 * 60 * 1000 };

// Only real strings get through. An object like { "$ne": null } becomes '' and is rejected.
const str = (v) => (typeof v === 'string' ? v : '');

// Compared against when the email does not exist, so "no such user" takes as long as "wrong password".
const DUMMY_HASH = bcrypt.hashSync('gradeseal-dummy-password', 10);

const generateToken = (user) =>
  jwt.sign({ id: user._id, email: user.email }, JWT_SECRET, { expiresIn: '7d', algorithm: 'HS256' });

const setAuthCookie = (res, token) => res.cookie('token', token, COOKIE_OPTIONS);
const clearAuthCookie = (res) => res.clearCookie('token', COOKIE_BASE);

const sendUserResponse = (res, user, status = 200) => {
  res.status(status).json({
    user: { id: user._id, name: user.name, email: user.email, role: user.role, status: user.status },
  });
};

// ─── REGISTER (bootstrap only) ───
// Works only while there are zero users, and never in production: create the first admin with
// scripts/createAdmin.js instead, so nobody can claim an empty system from the internet.
exports.register = asyncHandler(async (req, res) => {
  if (IS_PROD) {
    throwError('Registration is disabled. Create the admin with the seed script.', 403);
  }

  const fullName = str(req.body?.fullName).trim();
  const email = str(req.body?.email).toLowerCase().trim();
  const password = str(req.body?.password);

  if ((await User.countDocuments()) > 0) {
    throwError('Registration is disabled. Only the admin account is allowed.', 403);
  }
  if (!fullName || !email || !password) throwError('All fields are required', 400);
  if (!email.includes('@')) throwError('Enter a valid email address', 400);
  if (password.length < 8 || password.length > 72) {
    throwError('Password must be between 8 and 72 characters', 400); // bcrypt ignores anything past 72 bytes
  }

  const newUser = await User.create({
    name: fullName,
    email,
    password: await bcrypt.hash(password, 10),
    status: 'active',
    role: 'ceo',
  });

  setAuthCookie(res, generateToken(newUser));
  sendUserResponse(res, newUser, 201);
});

// ─── LOGIN ───
exports.login = asyncHandler(async (req, res) => {
  const email = str(req.body?.email).toLowerCase().trim();
  const password = str(req.body?.password);
  if (!email || !password) throwError('Email and password required', 400);

  const user = await User.findOne({ email });
  const isMatch = await bcrypt.compare(password, user ? user.password : DUMMY_HASH);

  // Same answer and same timing for "no such user" and "wrong password"
  if (!user || !isMatch) throwError('Invalid credentials', 401);

  // Checked AFTER the password, so only the real owner of the account learns it is suspended
  if (user.status !== 'active') throwError('Account is suspended', 403);

  setAuthCookie(res, generateToken(user));
  sendUserResponse(res, user);
});

// ─── PROFILE ───
exports.getProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id).select('-password');
  if (!user) throwError('User not found', 404);
  if (user.status !== 'active') {
    clearAuthCookie(res);
    throwError('Account is suspended', 403);
  }
  sendUserResponse(res, user);
});

// ─── LOGOUT ───
exports.logout = asyncHandler(async (req, res) => {
  clearAuthCookie(res);
  res.json({ message: 'Logged out successfully' });
});