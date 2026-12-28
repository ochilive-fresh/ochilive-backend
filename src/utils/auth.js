const crypto = require('crypto');

const secret = () => process.env.AUTH_SECRET || 'ochi-live-development-secret';
const createToken = (user) => {
  const payload = Buffer.from(JSON.stringify({ sub: user.id, exp: Date.now() + 7 * 24 * 60 * 60 * 1000 })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret()).update(payload).digest('base64url');
  return `${payload}.${signature}`;
};

const verifyToken = (token) => {
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = crypto.createHmac('sha256', secret()).update(payload).digest('base64url');
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString());
  return parsed.exp > Date.now() ? parsed : null;
};

const sanitizeUser = (user) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  username: user.username,
  profilePictureUrl: user.profilePictureUrl || '',
  accountType: user.accountType || 'creator',
  role: user.role || 'user',
  comedyProfile: user.comedyProfile || null,
});

const isValidEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', '12345678', '123456789',
  '1234567890', '87654321', '11111111', '00000000', '123123123', 'qwerty123',
  'qwertyuiop', 'qazwsx123', 'iloveyou', 'letmein123', 'welcome123', 'admin123',
  'abc12345', 'passw0rd', 'p@ssw0rd', 'trustno1', 'starwars', 'football1',
]);

// Passwords only need length: any characters (letters, numbers, symbols,
// spaces) are accepted as long as the password is 8-128 chars and not one of
// the most common choices.
const getPasswordError = (value) => {
  const password = String(value || '');
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    return `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`;
  }
  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    return 'That password is too common — please choose a different one.';
  }
  return null;
};

const isValidPassword = (value) => getPasswordError(value) === null;

module.exports = {
  createToken,
  verifyToken,
  sanitizeUser,
  isValidEmail,
  isValidPassword,
  getPasswordError,
};
