const express = require('express');
const optionalAuth = require('../middleware/optionalAuthGuard');
const adController = require('../controllers/adController');

const router = express.Router();

router.get('/', adController.getServingAds);
router.post('/events', optionalAuth, adController.trackAdEvents);

module.exports = router;
