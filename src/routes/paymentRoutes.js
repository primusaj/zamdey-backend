const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/paymentController');

// 1. INITIATE PAYMENT (Customer App)
// Needs auth if only logged-in users can pay, otherwise keep open for guest checkout
router.post('/initiate', paymentController.initiatePayment);

// 2. CHECK PAYMENT STATUS (Customer App Polling)
router.get('/status/:depositId', paymentController.getPaymentStatus);

// 3. THE WEBHOOK (PawaPay Server)
// 🚨 NO AUTH MIDDLEWARE HERE. PawaPay cannot pass your JWT tokens.
// This route relies on the express.raw() bypass in app.js
router.post('/pawapay/webhook', paymentController.pawapayWebhook);

module.exports = router;