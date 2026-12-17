const express = require('express');
const authenticate = require('../middleware/authGuard');
const { getActiveAnnouncementStatus, markSeen } = require('../controllers/announcementController');

const router = express.Router();
router.get('/active', authenticate, getActiveAnnouncementStatus);
router.post('/:id/seen', authenticate, markSeen);

module.exports = router;
