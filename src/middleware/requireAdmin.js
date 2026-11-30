const authenticate = require('./authGuard');

const requireAdmin = (req, res, next) => {
  const user = req.user || {};
  const isAdmin = user.isAdmin === true || user.role === 'admin' || user.accountType === 'admin';
  if (!isAdmin) {
    return res.status(403).json({ message: 'Admin access required.' });
  }
  return next();
};

module.exports = [authenticate, requireAdmin];
