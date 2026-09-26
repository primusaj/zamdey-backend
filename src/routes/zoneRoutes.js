const express = require('express');
const router = express.Router();
const { getZones, createZone } = require('../controllers/zoneController');

router.get('/', getZones);
router.post('/', createZone);

module.exports = router;