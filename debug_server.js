// debug_server.js
console.log("🔍 STARTING DIAGNOSTIC...");

try {
    // 1. Check the Controller
    console.log("... Loading RestaurantController");
    const controller = require('./src/controllers/restaurantController');
    console.log("   - getMenu:", typeof controller.getMenu);
    console.log("   - getDashboard:", typeof controller.getDashboard);
    console.log("   - updateOrderStatus:", typeof controller.updateOrderStatus);

    // 2. Check the Middleware
    console.log("... Loading AuthMiddleware");
    const middleware = require('./src/middleware/authMiddleware');
    console.log("   - verifyToken:", typeof middleware.verifyToken);

    console.log("------------------------------------------------");
    
    if (typeof controller.getDashboard !== 'function') {
        console.error("❌ CRITICAL ERROR: 'getDashboard' is missing from restaurantController.js");
    } else if (typeof middleware.verifyToken !== 'function') {
        console.error("❌ CRITICAL ERROR: 'verifyToken' is missing from authMiddleware.js");
    } else {
        console.log("✅ ALL FUNCTIONS FOUND. The code is correct.");
    }

} catch (error) {
    console.error("❌ FILE ERROR:", error.message);
}