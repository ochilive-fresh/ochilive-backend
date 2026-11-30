const express = require('express');
const adminGuard = require('../middleware/requireAdmin');
const adminController = require('../controllers/adminController');

const router = express.Router();

router.use(adminGuard);

router.get('/overview', adminController.getOverview);
router.get('/users', adminController.listUsers);
router.patch('/users/:id/status', adminController.updateUserStatus);
router.delete('/users/:id', adminController.deleteUser);
router.get('/content', adminController.listContent);
router.delete('/content/:id', adminController.deleteContent);
router.get('/rooms', adminController.listRooms);
router.post('/rooms/:id/end', adminController.endRoom);
router.delete('/rooms/:id', adminController.deleteRoom);

module.exports = router;
