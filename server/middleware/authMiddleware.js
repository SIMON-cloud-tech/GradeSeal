// middleware/authMiddleware.js
const jwt = require('jsonwebtoken');
const User = require('../models/User');

const JWT_ERRORS = ['JsonWebTokenError', 'TokenExpiredError', 'NotBeforeError'];

module.exports = async (req, res, next) => {
  let token = null;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1]; // mobile app
  }
  if (!token && req.cookies && req.cookies.token) {
    token = req.cookies.token; // web dashboard
  }

  if (!token) {
    return res.status(401).json({ message: 'No token provided' });
  }

  try {
    // Pin the algorithm so a forged token cannot choose a weaker one
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });

    // Role and status come from the database on every request, so suspending someone takes effect at once
    const user = await User.findById(decoded.id).select('name email role status');
    if (!user) {
      return res.status(401).json({ message: 'User no longer exists' });
    }
    if (user.status !== 'active') {
      return res.status(403).json({ message: 'Account is suspended' });
    }

    req.user = { id: decoded.id, _id: decoded.id, email: user.email, name: user.name, role: user.role };
    next();
  } catch (err) {
    // Only a bad/expired token is a 401. A database failure must not look like "logged out".
    if (JWT_ERRORS.includes(err.name)) {
      return res.status(401).json({ message: 'Invalid token' });
    }
    next(err);
  }
};