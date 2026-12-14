const multer = require('multer');
const path = require('path');

const storage = multer.memoryStorage();

const IMAGE_EXT_REGEX = /\.(jpe?g|png|gif|webp|avif|heic|heif|bmp|svg)$/i;

// Security: Only allow actual images to be uploaded
const fileFilter = (req, file, cb) => {
    const isImageMime = file.mimetype && file.mimetype.startsWith('image/');
    const isImageExt = IMAGE_EXT_REGEX.test(path.extname(file.originalname || ''));
    if (isImageMime || isImageExt) {
        cb(null, true);
    } else {
        cb(new Error('Invalid file type. Only images are allowed!'), false);
    }
};

// Initialize Multer with memory storage (persisted to PostgreSQL via mediaStorage)
const upload = multer({
    storage,
    fileFilter,
    limits: {
        fileSize: 10 * 1024 * 1024 // 10MB limit
    }
});

module.exports = upload;