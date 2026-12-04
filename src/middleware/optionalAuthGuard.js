const { verifyToken } = require('../utils/auth');
const { findById } = require('../services/userStore');

const optionalAuth = (req, res, next) => {
  const token = req.headers.authorization?.split('Bearer ')[1];
  if (!token) return next();

  let payload;
  try {
    payload = verifyToken(token);
  } catch {
    return next();
  }
  if (!payload) return next();

  return findById(payload.sub)
    .then((user) => {
      if (user && user.status !== 'suspended') req.user = { ...user, token };
      return next();
    }, (error) => {
      console.error('Optional authentication lookup failed; continuing anonymously:', error);
      return next();
    });
};

module.exports = optionalAuth;
