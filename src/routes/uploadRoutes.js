const express = require('express');
const authenticate = require('../middleware/authGuard');
const {
  getUploadCredentials,
  getResourceDetails,
  getVideoThumbnailUrl,
  getOptimizedMediaUrl,
} = require('../services/cloudinaryService');

const router = express.Router();

const isValidPublicId = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9/_-]{0,254}$/.test(value) && !value.includes('..');

// Issues a short-lived Cloudinary signature so the browser can upload the
// file directly to Cloudinary instead of proxying bytes through Render.
router.post('/sign', authenticate, (req, res) => {
  try {
    const { resourceType, folder } = req.body || {};
    const credentials = getUploadCredentials({ resourceType, folder });
    return res.json({ upload: credentials });
  } catch (error) {
    const status = error.message?.includes('not configured') ? 503 : 400;
    return res.status(status).json({ message: error.message || 'Unable to prepare upload.' });
  }
});

// After the browser finishes the direct upload it reports the public id;
// we fetch authoritative metadata from Cloudinary and return the same
// payload shape the old multipart endpoint produced.
router.post('/finalize', authenticate, async (req, res) => {
  try {
    const { publicId, resourceType } = req.body || {};
    const type = resourceType === 'video' ? 'video' : 'image';
    if (!isValidPublicId(publicId)) {
      return res.status(400).json({ message: 'Invalid upload reference.' });
    }
    const resource = await getResourceDetails(publicId, type);
    const isVideo = type === 'video';
    return res.status(201).json({
      message: 'File uploaded.',
      url: resource.secure_url,
      mediaUrl: getOptimizedMediaUrl(publicId, type),
      thumbnailUrl: isVideo ? getVideoThumbnailUrl(publicId) : resource.secure_url,
      publicId,
      resourceType: type,
      duration: resource.duration != null ? Number(resource.duration) : null,
      width: resource.width || null,
      height: resource.height || null,
    });
  } catch (error) {
    console.error('Cloudinary finalize failed:', error?.message);
    const status = error.message?.includes('not found') ? 404 : 502;
    return res.status(status).json({ message: 'Uploaded file could not be confirmed. Please try again.' });
  }
});

module.exports = router;
