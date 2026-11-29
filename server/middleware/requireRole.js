// middleware/requireRole.js
/**
 * Restrict a route to specific roles, e.g. requireRole('ceo') or requireRole('ceo', 'qa').
 * Must come AFTER authMiddleware, which already loaded the user's current role and status from the
 * database, so this does not query the database a second time.
 */
module.exports = (...allowedRoles) => (req, res, next) => {
  const role = req.user && req.user.role;
  if (!role) {
    return res.status(401).json({ message: 'Not authenticated' });
  }
  if (!allowedRoles.includes(role)) {
    return res.status(403).json({
      message: `Forbidden. Requires role: ${allowedRoles.join(' or ')}`,
    });
  }
  next();
};