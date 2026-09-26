const express = require('express');
const router = express.Router();
const restaurantController = require('../controllers/restaurantController');

// Route: GET /api/menu
router.get('/', restaurantController.getMenu);

module.exports = router;