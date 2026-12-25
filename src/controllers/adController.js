const {
  listServingAds, recordAdEvents, createAd, updateAd, setAdStatus, deleteAd, adStats, serializeAd,
} = require('../services/adStore');
const prisma = require('../db/prisma');
const { uploadBuffer, getOptimizedMediaUrl } = require('../services/cloudinaryService');
const { logAdminAction } = require('./adminController');

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_VIDEO_TYPES = new Set(['video/mp4', 'video/webm']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 30 * 1024 * 1024;

const getServingAds = async (req, res) => {
  try {
    const placement = String(req.query.placement || '');
    if (!['room', 'feed', 'story'].includes(placement)) {
      return res.status(400).json({ message: 'A valid placement is required.' });
    }
    const ads = await listServingAds(placement, req.query.room);
    return res.json({ ads });
  } catch (error) {
    console.error('Unable to load ads:', error);
    return res.status(500).json({ message: 'Unable to load ads right now.' });
  }
};

const trackAdEvents = async (req, res) => {
  try {
    const events = Array.isArray(req.body?.events) ? req.body.events : [req.body];
    const result = await recordAdEvents(events, req.user, req.ip || '');
    return res.status(202).json(result);
  } catch (error) {
    console.error('Unable to record ad events:', error);
    return res.status(500).json({ message: 'Unable to record ad events.' });
  }
};

const listAdminAds = async (req, res) => {
  try {
    const ads = await adStats();
    return res.json({ ads });
  } catch (error) {
    console.error('Unable to list ads:', error);
    return res.status(500).json({ message: 'Unable to load ads.' });
  }
};

const createAdminAd = async (req, res) => {
  const result = await createAd(req.body || {});
  if (result.error) return res.status(result.status).json({ message: result.error });
  await logAdminAction(req, {
    targetType: 'ad', targetId: result.ad.id, action: 'create_ad',
    details: { advertiserName: result.ad.advertiserName, placement: result.ad.placement },
  });
  return res.status(201).json({ ad: result.ad });
};

const updateAdminAd = async (req, res) => {
  const result = await updateAd(req.params.id, req.body || {});
  if (result.error) return res.status(result.status).json({ message: result.error });
  await logAdminAction(req, {
    targetType: 'ad', targetId: result.ad.id, action: 'update_ad',
    details: { advertiserName: result.ad.advertiserName, placement: result.ad.placement, status: result.ad.status },
  });
  return res.json({ ad: result.ad });
};

const setAdminAdStatus = async (req, res) => {
  const result = await setAdStatus(req.params.id, String(req.body?.status || ''));
  if (result.error) return res.status(result.status).json({ message: result.error });
  await logAdminAction(req, {
    targetType: 'ad', targetId: result.ad.id, action: 'ad_status',
    details: { status: result.ad.status },
  });
  return res.json({ ad: result.ad });
};

const deleteAdminAd = async (req, res) => {
  const result = await deleteAd(req.params.id);
  if (result.error) return res.status(result.status).json({ message: result.error });
  await logAdminAction(req, {
    targetType: 'ad', targetId: String(req.params.id), action: 'delete_ad',
  });
  return res.json({ message: 'Ad deleted.' });
};

const uploadAdMedia = async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'No file provided.' });
    const { mimetype, size, buffer } = req.file;
    const isImage = ALLOWED_IMAGE_TYPES.has(mimetype);
    const isVideo = ALLOWED_VIDEO_TYPES.has(mimetype);
    if (!isImage && !isVideo) {
      return res.status(400).json({ message: 'Only JPG, PNG, WebP, MP4 and WebM files are supported.' });
    }
    if (isImage && size > MAX_IMAGE_BYTES) return res.status(413).json({ message: 'Image files must be 5 MB or smaller.' });
    if (isVideo && size > MAX_VIDEO_BYTES) return res.status(413).json({ message: 'Video files must be 30 MB or smaller.' });
    const result = await uploadBuffer(buffer, {
      resourceType: isVideo ? 'video' : 'image',
      folder: 'ochi-ads',
    });
    const adResourceType = isVideo ? 'video' : 'image';
    return res.status(201).json({
      message: 'File uploaded.',
      url: result.public_id ? getOptimizedMediaUrl(result.public_id, adResourceType) : result.secure_url,
      publicId: result.public_id,
      resourceType: isVideo ? 'video' : 'image',
      duration: result.duration || null,
      width: result.width || null,
      height: result.height || null,
    });
  } catch (error) {
    console.error('Ad media upload failed:', error.message);
    const status = error.message?.includes('not configured') ? 503 : 500;
    return res.status(status).json({ message: error.message || 'Unable to upload media.' });
  }
};

const getAdByIdAdmin = async (req, res) => {
  const ad = await prisma.ad.findUnique({ where: { id: String(req.params.id) } });
  if (!ad) return res.status(404).json({ message: 'Ad not found.' });
  return res.json({ ad: serializeAd(ad) });
};

module.exports = {
  getServingAds,
  trackAdEvents,
  listAdminAds,
  createAdminAd,
  updateAdminAd,
  setAdminAdStatus,
  deleteAdminAd,
  uploadAdMedia,
  getAdByIdAdmin,
};
