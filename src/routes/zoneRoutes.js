const express = require('express');
const router = express.Router();
const { getZones, createZone, updateZone, deleteZone } = require('../controllers/zoneController');
const { verifyToken, restrictTo } = require('../middleware/authMiddleware');

router.get('/', getZones);
router.post('/', verifyToken, restrictTo('ADMIN'), createZone);
router.put('/:id', verifyToken, restrictTo('ADMIN'), updateZone);
router.patch('/:id', verifyToken, restrictTo('ADMIN'), updateZone);
router.delete('/:id', verifyToken, restrictTo('ADMIN'), deleteZone);

module.exports = router;