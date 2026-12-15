const express = require('express');
const adminGuard = require('../middleware/requireAdmin');
const adminController = require('../controllers/adminController');
const adController = require('../controllers/adController');
const adminRoomController = require('../controllers/adminRoomController');
const followerAdminController = require('../controllers/followerAdminController');
const prizeClaimController = require('../controllers/prizeClaimController');
const adUpload = require('multer')({
  storage: require('multer').memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 },
});

const router = express.Router();

router.use(adminGuard);

router.get('/overview', adminController.getOverview);
router.get('/users', adminController.listUsers);
router.get('/users/:id', adminController.getUserDetail);
router.get('/followers/accounts', followerAdminController.listAccounts);
router.get('/followers/accounts/:id', followerAdminController.getAccount);
router.post('/followers/accounts/:id/adjust', followerAdminController.adjustFollowers);
router.get('/followers/logs', followerAdminController.listLogs);
router.get('/prize-claims', prizeClaimController.adminListClaims);
router.get('/prize-claims/:id', prizeClaimController.adminGetClaim);
router.post('/prize-claims/:id/paid', prizeClaimController.adminMarkPaid);
router.post('/prize-claims/:id/reject', prizeClaimController.adminRejectClaim);
router.patch('/users/:id/status', adminController.updateUserStatus);
router.delete('/users/:id', adminController.deleteUser);
router.get('/content', adminController.listContent);
router.get('/content/:id', adminController.getContent);
router.patch('/content/:id', adminController.updateContent);
router.post('/content/:id/status', adminController.setContentStatus);
router.post('/content/:id/pin', adminController.toggleContentPin);
router.post('/content/:id/engagement', adminController.adjustContentEngagement);
router.delete('/content/:id', adminController.deleteContent);
router.get('/rooms', adminController.listRooms);
router.post('/rooms/:id/end', adminController.endRoom);
router.delete('/rooms/:id', adminController.deleteRoom);

// Community room management (Dark Humor, Jokes, and any future rooms)
router.get('/community-rooms', adminRoomController.listCommunityRooms);
router.patch('/community-rooms/:roomKey', adminRoomController.updateCommunityRoom);
router.get('/community-rooms/:roomKey/posts', adminRoomController.listCommunityRoomPosts);
router.get('/community-rooms/posts/:postId/winning-win', adminRoomController.getPostWinningWin);
router.post('/community-rooms/posts/:postId/likes', adminRoomController.adjustCommunityPostLikes);
router.post('/community-rooms/posts/:postId/visibility', adminRoomController.setCommunityPostHidden);
router.post('/community-rooms/posts/:postId/pin', adminRoomController.setCommunityPostPinned);
router.delete('/community-rooms/posts/:postId', adminRoomController.deleteCommunityPost);
router.get('/activity', adminController.listActivity);
router.get('/ads', adController.listAdminAds);
router.post('/ads', adController.createAdminAd);
router.post('/ads/upload', adUpload.single('file'), adController.uploadAdMedia);
router.get('/ads/:id', adController.getAdByIdAdmin);
router.patch('/ads/:id', adController.updateAdminAd);
router.post('/ads/:id/status', adController.setAdminAdStatus);
router.delete('/ads/:id', adController.deleteAdminAd);

module.exports = router;
