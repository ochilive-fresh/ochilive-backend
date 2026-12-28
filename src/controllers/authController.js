const crypto = require('crypto');
const { createToken, sanitizeUser, isValidEmail, isValidPassword, getPasswordError } = require('../utils/auth');
const { findByEmail, findUsersByEmail, countUsersByEmail, findByUsername, createUser, usernameExists, storePasswordReset, getPasswordReset, deletePasswordReset, updateById } = require('../services/userStore');
const { sendOtpEmail, sendPasswordResetEmail } = require('../services/emailService');
const { getUsernameValidation, normalizeUsername } = require('../utils/usernamePolicy');
const { ensureAnnouncementAlert } = require('../services/announcementStore');

// Fire-and-forget: never block signup on the announcement alert.
const deliverAnnouncementAlert = (user) => {
  if (!user?.id) return;
  ensureAnnouncementAlert(user.id, { username: user.username }).catch(() => {});
};

const getOtp = () => Math.floor(100000 + Math.random() * 900000).toString();
const hashCode = (code) => crypto.createHash('sha256').update(code).digest('hex');
const createUserId = () => `user_${crypto.randomUUID()}`;
const googleStates = new Map();
const googleHandoffs = new Map();

const getAdminEmails = () => new Set(
  String(process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean),
);

const resolveRole = (email) => (getAdminEmails().has(String(email || '').toLowerCase()) ? 'admin' : 'user');

const getFrontendUrl = () => String(process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, '');
const getGoogleRedirectUri = () => String(process.env.GOOGLE_REDIRECT_URI || `${process.env.BACKEND_PUBLIC_URL || 'http://localhost:5000'}/api/auth/google/callback`).replace(/\/$/, '');
const getCookie = (req, name) => String(req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);

const createGoogleAccount = async ({ name, email, picture }) => {
  const normalizedEmail = String(email || '').toLowerCase().trim();
  const existing = await findByEmail(normalizedEmail);
  if (existing) {
    if (picture || name) {
      await updateById(existing.id, {
        name: String(name || existing.name || existing.username || 'Google User').trim(),
        profilePictureUrl: String(picture || existing.profilePictureUrl || '').trim(),
      });
    }
    return { status: 200, message: 'Welcome back via Google sign-in.', user: existing };
  }

  const displayName = String(name || normalizedEmail.split('@')[0] || 'Google User').trim();
  const emailLocal = normalizeUsername(normalizedEmail.split('@')[0] || 'google_user');
  const base = getUsernameValidation(emailLocal).valid ? emailLocal : 'google_user';
  let username = base;
  let counter = 1;
  while (await usernameExists(username)) {
    username = `${base}_${counter}`;
    counter += 1;
  }

  const newUser = {
    id: createUserId(),
    name: displayName,
    email: normalizedEmail,
    username: normalizeUsername(username),
    password: 'google-oauth-account',
    profilePictureUrl: String(picture || '').trim(),
    bio: '',
    accountType: 'creator',
    role: resolveRole(normalizedEmail),
    comedyProfile: {},
    followerIds: [],
    followingIds: [],
    createdAt: new Date(),
  };

  await createUser(newUser);
  deliverAnnouncementAlert(newUser);
  return { status: 201, message: 'Google account created successfully.', user: newUser };
};

exports.registerUser = async (req, res) => {
  const { name, email, username, password } = req.body || {};
  const displayName = name?.trim() || username?.trim();

  if (!displayName || !username?.trim() || !password?.trim()) {
    return res.status(400).json({ message: 'Please provide your username and password.' });
  }

  const rawEmail = String(email || '').trim();
  const normalizedEmail = rawEmail.toLowerCase();
  const normalizedUsername = normalizeUsername(username);

  if (rawEmail && !isValidEmail(normalizedEmail)) {
    return res.status(400).json({ message: 'Please provide a valid email address.' });
  }

  const usernameValidation = getUsernameValidation(normalizedUsername);
  if (!usernameValidation.valid) {
    if (usernameValidation.reason === 'reserved') return res.status(400).json({ message: 'That username is reserved by Ochi Live. Please choose another one.' });
    return res.status(400).json({ message: 'Username must be 3-24 characters using only letters, numbers, and underscores.' });
  }

  let nameTaken;
  try {
    nameTaken = await usernameExists(normalizedUsername);
  } catch (error) {
    console.error('Unable to check username availability during signup:', error.message);
    return res.status(503).json({ message: 'Account storage is unavailable right now. Please try again shortly.' });
  }
  if (nameTaken) {
    return res.status(409).json({ message: 'That username is already taken.' });
  }

  if (!isValidPassword(password)) {
    return res.status(400).json({ message: getPasswordError(password) });
  }

  if (normalizedEmail) {
    let accountCount;
    try {
      accountCount = await countUsersByEmail(normalizedEmail);
    } catch (error) {
      console.error('Unable to check account limit during signup:', error.message);
      return res.status(503).json({ message: 'Account storage is unavailable right now. Please try again shortly.' });
    }

    if (accountCount >= 2) {
      return res.status(409).json({ message: 'This email has reached the two-account limit. Please use another email.' });
    }
  }

  const newUser = {
    id: createUserId(),
    name: displayName,
    email: normalizedEmail,
    username: normalizedUsername,
    password: password.trim(),
    profilePictureUrl: '',
    bio: '',
    accountType: 'creator',
    role: resolveRole(normalizedEmail),
    comedyProfile: {},
    followerIds: [],
    followingIds: [],
    createdAt: new Date(),
  };

  try {
    await createUser(newUser);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'That username was just taken. Please choose another one.' });
    console.error('Unable to create account:', error.message);
    if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') return res.status(503).json({ message: 'Account storage is unavailable right now. Please try again shortly.' });
    return res.status(500).json({ message: 'Unable to create your account right now.' });
  }

  deliverAnnouncementAlert(newUser);
  return res.status(201).json({
    message: 'Account created successfully.',
    token: createToken(newUser),
    user: sanitizeUser(newUser),
  });
};

exports.startGoogleSignIn = (req, res) => {
  const { GOOGLE_CLIENT_ID: clientId } = process.env;
  if (!clientId) return res.status(503).json({ message: 'Google sign-in is not configured on the server.' });

  const state = crypto.randomBytes(24).toString('hex');
  googleStates.set(state, Date.now() + 10 * 60 * 1000);
  res.setHeader('Set-Cookie', `ochi_google_state=${state}; HttpOnly; SameSite=Lax; Max-Age=600${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
  const authorization = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authorization.searchParams.set('client_id', clientId);
  authorization.searchParams.set('redirect_uri', getGoogleRedirectUri());
  authorization.searchParams.set('response_type', 'code');
  authorization.searchParams.set('scope', 'openid email profile');
  authorization.searchParams.set('state', state);
  authorization.searchParams.set('access_type', 'online');
  return res.redirect(authorization.toString());
};

exports.googleCallback = async (req, res) => {
  const { code, state, error } = req.query || {};
  const stateExpiry = googleStates.get(state);
  googleStates.delete(state);
  if (error || !stateExpiry || stateExpiry < Date.now() || getCookie(req, 'ochi_google_state') !== state) {
    return res.redirect(`${getFrontendUrl()}/login?google_error=cancelled`);
  }
  if (!code || !process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    return res.redirect(`${getFrontendUrl()}/login?google_error=not_configured`);
  }

  try {
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: String(code),
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: getGoogleRedirectUri(),
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenResponse.ok) throw new Error('Google token exchange failed.');
    const tokenData = await tokenResponse.json();
    const profileResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!profileResponse.ok) throw new Error('Google profile lookup failed.');
    const profile = await profileResponse.json();
    if (!profile.email_verified || !isValidEmail(profile.email)) throw new Error('Google did not return a verified email.');

    const account = await createGoogleAccount({ name: profile.name, email: profile.email, picture: profile.picture });
    const handoffCode = crypto.randomBytes(32).toString('hex');
    googleHandoffs.set(handoffCode, { expiresAt: Date.now() + 60 * 1000, user: account.user, message: account.message });
    return res.redirect(`${getFrontendUrl()}/auth/google/callback?code=${encodeURIComponent(handoffCode)}`);
  } catch (callbackError) {
    console.error('Google OAuth callback failed:', callbackError.message);
    return res.redirect(`${getFrontendUrl()}/login?google_error=failed`);
  }
};

exports.exchangeGoogleHandoff = (req, res) => {
  const handoff = googleHandoffs.get(req.body?.code);
  if (!handoff || handoff.expiresAt < Date.now()) {
    googleHandoffs.delete(req.body?.code);
    return res.status(401).json({ message: 'Google sign-in expired. Please try again.' });
  }
  googleHandoffs.delete(req.body.code);
  return res.status(200).json({ message: handoff.message, token: createToken(handoff.user), user: sanitizeUser(handoff.user) });
};

exports.checkUsernameAvailability = async (req, res) => {
  const validation = getUsernameValidation(req.query?.username);
  if (!validation.normalized) return res.json({ username: '', available: false, reason: 'required', suggestions: [] });
  if (!validation.valid) return res.json({ username: validation.normalized, available: false, reason: validation.reason, suggestions: [] });

  const available = !(await usernameExists(validation.normalized));
  const suggestions = available ? [] : await buildUsernameSuggestions(validation.normalized);
  return res.json({ username: validation.normalized, available, reason: available ? null : 'taken', suggestions });
};

exports.requestPasswordReset = async (req, res) => {
  const normalizedEmail = String(req.body?.email || '').toLowerCase().trim();
  const normalizedUsername = normalizeUsername(req.body?.username);
  const response = { message: 'If an account matches those details, a password reset code has been sent.' };
  if (!isValidEmail(normalizedEmail) || !getUsernameValidation(normalizedUsername).valid) return res.json(response);

  const user = (await findUsersByEmail(normalizedEmail)).find((candidate) => candidate.username?.toLowerCase?.() === normalizedUsername.toLowerCase());
  if (!user) return res.json(response);

  const code = getOtp();
  const resetKey = `${normalizedEmail}:${normalizedUsername}`;
  await storePasswordReset(resetKey, { codeHash: hashCode(code), expiresAt: Date.now() + 10 * 60 * 1000, attempts: 0 });
  try {
    await sendPasswordResetEmail(normalizedEmail, code);
  } catch (error) {
    console.error(error.message);
  }
  return res.json(response);
};

exports.resetPassword = async (req, res) => {
  const normalizedEmail = String(req.body?.email || '').toLowerCase().trim();
  const normalizedUsername = normalizeUsername(req.body?.username);
  const code = String(req.body?.code || '').trim();
  const password = String(req.body?.password || '').trim();
  if (!isValidEmail(normalizedEmail) || !getUsernameValidation(normalizedUsername).valid || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ message: 'Enter a valid email, six-digit code, and new password.' });
  }
  if (!isValidPassword(password)) {
    return res.status(400).json({ message: getPasswordError(password) });
  }

  const resetKey = `${normalizedEmail}:${normalizedUsername}`;
  const reset = await getPasswordReset(resetKey);
  if (!reset || reset.expiresAt < Date.now() || reset.attempts >= 5 || reset.codeHash !== hashCode(code)) {
    if (reset) await storePasswordReset(resetKey, { ...reset, attempts: (reset.attempts || 0) + 1 });
    return res.status(400).json({ message: 'That reset code is invalid or expired. Please request a new code.' });
  }

  const user = (await findUsersByEmail(normalizedEmail)).find((candidate) => candidate.username?.toLowerCase?.() === normalizedUsername.toLowerCase());
  if (!user) return res.status(400).json({ message: 'That reset code is invalid or expired. Please request a new code.' });
  const updated = await updateById(user.id, { password });
  if (!updated) return res.status(500).json({ message: 'Unable to update your password right now.' });
  await deletePasswordReset(resetKey);
  return res.json({ message: `Your @${normalizedUsername} password has been updated. You can now log in.`, username: normalizedUsername });
};

const buildUsernameSuggestions = async (username) => {
  const candidates = [
    `${username}_live`,
    `${username}_comedy`,
    `${username}tv`,
    `the_${username}`,
  ].filter((candidate) => candidate.length <= 24);
  const suggestions = [];
  for (const candidate of candidates) {
    if (getUsernameValidation(candidate).valid && !(await usernameExists(candidate))) suggestions.push(candidate);
    if (suggestions.length === 3) break;
  }
  return suggestions;
};

exports.sendTestEmail = async (req, res) => {
  const { email } = req.body || {};

  if (!email?.trim()) {
    return res.status(400).json({ message: 'Please provide an email address.' });
  }

  try {
    await sendOtpEmail(email.toLowerCase().trim(), '123456');
    return res.status(200).json({ message: 'Test email sent successfully.' });
  } catch (error) {
    console.error(error.message);
    return res.status(500).json({ message: 'Test email could not be sent.', details: error.message });
  }
};

exports.loginUser = async (req, res) => {
  const { email, username, identity, password } = req.body || {};
  const loginIdentity = identity || email || username;

  if (!loginIdentity?.trim() || !password?.trim()) {
    return res.status(400).json({ message: 'Please provide your email or username and password.' });
  }

  const normalizedIdentity = loginIdentity.toLowerCase().trim();
  const isEmail = normalizedIdentity.includes('@');
  let matchingUsers;
  try {
    matchingUsers = isEmail
      ? await findUsersByEmail(normalizedIdentity)
      : [await findByUsername(normalizedIdentity)].filter(Boolean);
  } catch (error) {
    console.error('Unable to verify login against user storage:', error.message);
    return res.status(503).json({ message: 'Unable to verify your account right now. Please try again shortly.' });
  }
  const existingUser = matchingUsers.find((user) => user.password === password.trim());

  if (!existingUser || existingUser.password !== password.trim()) {
    return res.status(401).json({ message: 'Invalid email or password.' });
  }

  if (existingUser.status === 'suspended') {
    return res.status(403).json({ code: 'ACCOUNT_SUSPENDED', message: 'This account has been suspended. Please contact support.' });
  }

  let sessionUser = existingUser;
  if (resolveRole(existingUser.email) === 'admin' && existingUser.role !== 'admin') {
    const promoted = await updateById(existingUser.id, { role: 'admin' });
    sessionUser = promoted ? { ...existingUser, ...promoted } : { ...existingUser, role: 'admin' };
  }

  res.status(200).json({
    message: 'Login successful.',
    token: createToken(sessionUser),
    user: sanitizeUser(sessionUser),
  });
};
