const express = require('express');
const { registerUser, loginUser, sendTestEmail, checkUsernameAvailability, requestPasswordReset, resetPassword, startGoogleSignIn, googleCallback, exchangeGoogleHandoff } = require('../controllers/authController');
const authenticate = require('../middleware/authGuard');
const optionalAuth = require('../middleware/optionalAuthGuard');
const dashboardRoutes = require('./dashboardRoutes');
const videoRoutes = require('./videoRoutes');
const messageRoutes = require('./messageRoutes');
const roomRoutes = require('./roomRoutes');
const adRoutes = require('./adRoutes');
const adminRoutes = require('./adminRoutes');
const announcementRoutes = require('./announcementRoutes');
const uploadRoutes = require('./uploadRoutes');
const { wrapRouter } = require('../utils/asyncHandler');
const { runWinnerJob } = require('../controllers/roomController');
const profileController = require('../controllers/profileController');
const profilePictureUpload = require('multer')({
  storage: require('multer').memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, callback) => {
    if (/^image\//.test(file.mimetype)) return callback(null, true);
    return callback(new Error('Only image files are supported.'));
  },
});
const router = express.Router();

router.get('/', (req, res) => {
  res.json({ message: 'Backend API root' });
});

router.post('/auth/register', registerUser);
router.get('/auth/google/start', startGoogleSignIn);
router.get('/auth/google/callback', googleCallback);
router.post('/auth/google/exchange', exchangeGoogleHandoff);
router.get('/auth/username-availability', checkUsernameAvailability);
router.post('/auth/forgot-password', requestPasswordReset);
router.post('/auth/reset-password', resetPassword);
router.post('/auth/test-email', sendTestEmail);
router.post('/auth/login', loginUser);

const cronSecret = () => String(process.env.CRON_SECRET || '');
router.post('/internal/contest-winners/run', (req, res, next) => {
  const secret = cronSecret();
  if (!secret) return res.status(503).json({ message: 'Contest winner job is not configured.' });
  const provided = String(req.get('x-cron-secret') || req.get('authorization')?.replace(/^Bearer\s+/i, '') || '');
  if (provided !== secret) return res.status(401).json({ message: 'Unauthorized.' });
  return runWinnerJob(req, res).catch(next);
});
router.get('/profile', authenticate, (req, res) => {
  res.json({ message: 'Protected profile route reached.', user: req.user });
});

[dashboardRoutes, videoRoutes, messageRoutes, roomRoutes, adRoutes, adminRoutes].forEach(wrapRouter);

router.use('/dashboard', dashboardRoutes);
router.use('/videos', videoRoutes);
router.use('/messages', messageRoutes);
router.use('/rooms', roomRoutes);
router.use('/ads', adRoutes);
router.use('/admin', adminRoutes);
router.use('/announcements', announcementRoutes);
router.use('/uploads', uploadRoutes);
router.get('/search/profiles', authenticate, profileController.searchProfiles);
const { getMyWins, celebrateWin } = require('../controllers/winnerPopupController');
const prizeClaimController = require('../controllers/prizeClaimController');
const claimRateLimit = require('../middleware/claimRateLimit');
const { getTermsStatus, acceptTerms } = require('../controllers/termsController');

router.get('/terms/status', authenticate, getTermsStatus);
router.get('/winners/mine', authenticate, getMyWins);
router.post('/winners/:id/celebrate', authenticate, celebrateWin);
router.get('/claims/config', authenticate, prizeClaimController.getClaimConfig);
router.get('/claims/availability', authenticate, prizeClaimController.getClaimAvailability);
router.get('/claims/mine', authenticate, prizeClaimController.listMyClaims);
router.post('/claims', authenticate, claimRateLimit, prizeClaimController.submitClaim);
router.post('/terms/accept', authenticate, acceptTerms);

router.get('/profiles/:username', optionalAuth, profileController.getProfile);
router.get('/profiles/:username/relationships/:type', optionalAuth, profileController.getProfileRelationships);
router.get('/profiles/:username/posts', optionalAuth, profileController.getPosts);
router.get('/profiles/:username/reshares', optionalAuth, profileController.getReshares);
router.patch('/profile/me', authenticate, profileController.updateProfile);
router.get('/profile/me/welcome', authenticate, profileController.getWelcomeStatus);
router.post('/profile/me/welcome-seen', authenticate, profileController.markWelcomeSeen);
router.post('/profile/me/picture', authenticate, profilePictureUpload.single('picture'), profileController.updateProfilePicture);
router.post('/profile/me/comedy-onboarding', authenticate, profileController.completeComedyOnboarding);
router.post('/profiles/:username/follow', authenticate, profileController.followProfile);
router.delete('/profiles/:username/follow', authenticate, profileController.unfollowProfile);
router.post('/profiles/:username/rating', authenticate, profileController.rateProfile);

wrapRouter(router);

module.exports = router;
