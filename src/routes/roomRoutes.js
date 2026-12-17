const express = require('express');
const authenticate = require('../middleware/authGuard');
const optionalAuth = require('../middleware/optionalAuthGuard');
const editRateLimit = require('../middleware/editRateLimit');
const {
  getRooms, getRoomPosts, getRoomNewPostCount, getRoomTop, getRoomWinner, getRoomWinnerHistory, getFeedAd, getPayoutBanks, getPayoutSettings, savePayoutSettings,
  createPost, likePost, commentPost, updateOwnRoomPost, deleteOwnRoomPost,
} = require('../controllers/roomController');

const router = express.Router();
router.get('/', optionalAuth, getRooms);
router.get('/feed-ad', getFeedAd);
router.get('/payout/banks', authenticate, getPayoutBanks);
router.get('/payout/settings', authenticate, getPayoutSettings);
router.put('/payout/settings', authenticate, savePayoutSettings);
router.get('/:roomKey/top', optionalAuth, getRoomTop);
router.get('/:roomKey/winner', optionalAuth, getRoomWinner);
router.get('/:roomKey/winners', optionalAuth, getRoomWinnerHistory);
router.get('/:roomKey/new-count', optionalAuth, getRoomNewPostCount);
router.get('/:roomKey/posts', optionalAuth, getRoomPosts);
router.post('/:roomKey/posts', authenticate, createPost);
router.post('/posts/:postId/like', authenticate, likePost);
router.post('/posts/:postId/comments', authenticate, commentPost);
router.patch('/posts/:postId', authenticate, editRateLimit, updateOwnRoomPost);
router.delete('/posts/:postId', authenticate, deleteOwnRoomPost);

module.exports = router;
