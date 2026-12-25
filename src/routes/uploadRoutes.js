const express = require('express');
const authenticate = require('../middleware/authGuard');
const {
  getUploadCredentials,
  getResourceDetails,
  getVideoThumbnailUrl,
  getOptimizedMediaUrl,
} = require('../services/cloudinaryService');
const r2 = require('../services/r2Service');
const { getMediaProvider } = require('../utils/mediaProvider');

const router = express.Router();

const isValidPublicId = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9/_-]{0,254}$/.test(value) && !value.includes('..');

// Lets the frontend pick the active upload path. Controlled by the backend
// MEDIA_PROVIDER setting (default "cloudinary"); the R2 endpoints below stay
// dormant unless MEDIA_PROVIDER=r2.
router.get('/provider', (req, res) => {
  res.json({ provider: getMediaProvider() });
});

// Issues a short-lived Cloudinary signature so the browser can upload the
// file directly to Cloudinary instead of proxying bytes through Render.
router.post('/sign', authenticate, (req, res) => {
  if (getMediaProvider() !== 'cloudinary') {
    return res.status(503).json({ message: 'Cloudinary uploads are not enabled.' });
  }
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
  if (getMediaProvider() !== 'cloudinary') {
    return res.status(503).json({ message: 'Cloudinary uploads are not enabled.' });
  }
  try {
    const { publicId, resourceType, duration, width, height } = req.body || {};
    const type = resourceType === 'video' ? 'video' : 'image';
    if (!isValidPublicId(publicId)) {
      return res.status(400).json({ message: 'Invalid upload reference.' });
    }
    const resource = await getResourceDetails(publicId, type);
    const isVideo = type === 'video';
    const num = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
    return res.status(201).json({
      message: 'File uploaded.',
      url: resource.secure_url,
      mediaUrl: getOptimizedMediaUrl(publicId, type),
      thumbnailUrl: isVideo ? getVideoThumbnailUrl(publicId) : resource.secure_url,
      publicId,
      resourceType: type,
      duration: num(duration) ?? (resource.duration != null ? Number(resource.duration) : null),
      width: num(width) ?? resource.width ?? null,
      height: num(height) ?? resource.height ?? null,
    });
  } catch (error) {
    console.error('Cloudinary finalize failed:', error?.message);
    const status = error.message?.includes('not found') ? 404 : 502;
    return res.status(status).json({ message: 'Uploaded file could not be confirmed. Please try again.' });
  }
});

// ===== Cloudflare R2 direct uploads =====
// The browser PUTs the file straight to R2 with a short-lived presigned URL;
// Render never sees the bytes. /r2/finalize confirms the object exists and
// returns the same payload shape the media endpoints have always produced.

router.post('/r2/sign', authenticate, async (req, res) => {
  try {
    if (getMediaProvider() !== 'r2') {
      return res.status(503).json({ message: 'R2 uploads are not enabled.' });
    }
    if (!r2.isConfigured()) {
      return res.status(503).json({ message: 'Storage is not configured.' });
    }
    const { kind = 'media', resourceType = 'image', contentType, fileName } = req.body || {};
    const upload = await r2.createPresignedUpload({
      userId: req.user.id,
      kind: kind === 'thumb' ? 'thumb' : 'media',
      resourceType,
      contentType,
      fileName,
    });
    return res.json({ upload });
  } catch (error) {
    const status = error.message?.includes('not configured') ? 503 : 400;
    return res.status(status).json({ message: error.message || 'Unable to prepare upload.' });
  }
});

router.post('/r2/finalize', authenticate, async (req, res) => {
  try {
    if (getMediaProvider() !== 'r2') {
      return res.status(503).json({ message: 'R2 uploads are not enabled.' });
    }
    if (!r2.isConfigured()) {
      return res.status(503).json({ message: 'Storage is not configured.' });
    }
    const { key, thumbKey, resourceType = 'image', width, height, duration } = req.body || {};
    if (!r2.isOwnedKey(key, req.user.id)) {
      return res.status(400).json({ message: 'Invalid upload reference.' });
    }
    const type = resourceType === 'video' ? 'video' : 'image';
    const meta = await r2.headObject(key);
    if (!meta.size) {
      return res.status(404).json({ message: 'Uploaded file could not be confirmed. Please try again.' });
    }
    let thumbnailUrl = '';
    if (thumbKey) {
      if (!r2.isOwnedKey(thumbKey, req.user.id)) {
        return res.status(400).json({ message: 'Invalid thumbnail reference.' });
      }
      const thumbMeta = await r2.headObject(thumbKey).catch(() => null);
      if (thumbMeta?.size) thumbnailUrl = r2.publicUrlFor(thumbKey);
    }
    const publicUrl = r2.publicUrlFor(key);
    return res.status(201).json({
      message: 'File uploaded.',
      url: publicUrl,
      mediaUrl: publicUrl,
      thumbnailUrl: thumbnailUrl || (type === 'image' ? publicUrl : ''),
      publicId: key,
      resourceType: type,
      duration: duration != null ? Number(duration) || null : null,
      width: width != null ? Number(width) || null : null,
      height: height != null ? Number(height) || null : null,
    });
  } catch (error) {
    console.error('R2 finalize failed:', error?.message);
    const status = error?.name === 'NotFound' || error?.$metadata?.httpStatusCode === 404 ? 404 : 502;
    return res.status(status).json({ message: 'Uploaded file could not be confirmed. Please try again.' });
  }
});

module.exports = router;
