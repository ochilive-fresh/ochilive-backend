const express = require('express');
const { AccessToken, RoomServiceClient } = require('livekit-server-sdk');
const authenticate = require('../middleware/authGuard');
const optionalAuth = require('../middleware/optionalAuthGuard');
const requireComedian = require('../middleware/comedianGuard');
const prisma = require('../db/prisma');
const { createRoom, startRoom, endRoom } = require('../controllers/liveController');
const { getVideoFeed, getVideoById, uploadVideoPost } = require('../controllers/videoController');
const { uploadBuffer } = require('../services/cloudinaryService');
const { getMediaProvider } = require('../utils/mediaProvider');
const {
  incrementViews,
  recordVideoWatch,
  recordSeenPosts,
  deleteVideoPost,
  updateVideoPost,
  likeVideo,
  commentOnVideo,
  toggleSaveVideo,
  getSavedVideos,
  reshareVideo,
} = require('../controllers/videoActionsController');

const router = express.Router();
const multer = require('multer');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (req, file, callback) => {
    const mime = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
    if (/^(video|image)\//.test(mime)) return callback(null, true);
    // Some clients send an empty MIME type — fall back to the file extension.
    const ext = String(file.originalname || '').split('.').pop()?.toLowerCase() || '';
    if (/^(video|image)\//.test(mime) || ['mp4', 'mov', 'webm', 'm4v', '3gp', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp'].includes(ext)) {
      return callback(null, true);
    }
    return callback(new Error('Only image and video files are supported.'));
  },
});

const ensureLiveKitConfig = () => {
  if (!process.env.LIVEKIT_URL || !process.env.LIVEKIT_API_KEY || !process.env.LIVEKIT_API_SECRET) {
    throw new Error('LiveKit environment variables are missing. Configure LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET in backend/.env.');
  }
};

const createLiveKitToken = async (user, roomId, role = 'viewer') => {
  ensureLiveKitConfig();

  const token = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, {
    identity: String(user.id),
    name: user.name || user.username || 'Ochi Live viewer',
  });

  token.addGrant({
    room: String(roomId),
    roomJoin: true,
    canPublish: role === 'host',
    canSubscribe: true,
    canPublishData: true,
    canUpdateOwnMetadata: role === 'host',
  });

  return { token: await token.toJwt(), livekitUrl: process.env.LIVEKIT_URL };
};

const createRoomService = () => {
  ensureLiveKitConfig();
  const serviceUrl = process.env.LIVEKIT_URL.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
  return new RoomServiceClient(serviceUrl, process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET);
};

const getRoomForToken = async (roomId, hostId = null) => {
  const query = { id: roomId };
  if (hostId) query.hostId = hostId;

  const room = await prisma.liveRoom.findFirst({ where: query });
  if (!room) {
    throw new Error('Live room not found.');
  }
  return room;
};

const issueHostToken = async (req, res) => {
  try {
    const room = await getRoomForToken(req.params.id, req.user.id);
    const payload = await createLiveKitToken(req.user, room.id, 'host');
    return res.json({
      roomId: room.id,
      roomName: room.id,
      ...payload,
      message: 'Host token generated.',
    });
  } catch (error) {
    const message = error?.message || 'Unable to generate the host token.';
    return res.status(error?.message === 'Live room not found.' ? 404 : 500).json({ message });
  }
};

const issueViewerToken = async (req, res) => {
  try {
    const room = await getRoomForToken(req.params.id);
    if (room.status !== 'live') {
      return res.status(409).json({ message: 'This live room is not active yet.' });
    }
    if ((room.blockedParticipantIds || []).map(String).includes(String(req.user.id))) {
      return res.status(403).json({ message: 'You have been removed from this live room.' });
    }
    const payload = await createLiveKitToken(req.user, room.id, 'viewer');
    return res.json({
      roomId: room.id,
      roomName: room.id,
      ...payload,
      message: 'Viewer token generated.',
    });
  } catch (error) {
    const message = error?.message || 'Unable to generate the viewer token.';
    return res.status(error?.message === 'Live room not found.' ? 404 : 500).json({ message });
  }
};

const removeLiveParticipant = async (req, res) => {
  const identity = String(req.body?.identity || '').trim();
  if (!identity) return res.status(400).json({ message: 'Choose a participant to remove.' });
  if (identity === String(req.user.id)) return res.status(400).json({ message: 'You cannot remove yourself from your room.' });

  try {
    const room = await prisma.liveRoom.findFirst({ where: { id: String(req.params.id), hostId: String(req.user.id), status: 'live' } });
    if (!room) return res.status(404).json({ message: 'Live room not found or no longer active.' });
    const livekit = createRoomService();
    const participants = await livekit.listParticipants(room.id);
    if (!participants.some((participant) => participant.identity === identity)) {
      return res.status(404).json({ message: 'Participant is no longer in this room.' });
    }

    const alreadyBlocked = (room.blockedParticipantIds || []).map(String).includes(identity);
    const setBlocked = async (blocked) => {
      const ids = (room.blockedParticipantIds || []).map(String);
      const next = blocked ? [...new Set([...ids, identity])] : ids.filter((value) => value !== identity);
      await prisma.liveRoom.update({ where: { id: room.id }, data: { blockedParticipantIds: next } });
    };
    if (!alreadyBlocked) {
      await setBlocked(true);
    }

    try {
      await livekit.removeParticipant(room.id, identity, { revokeTokenTs: BigInt(Math.floor(Date.now() / 1000)) });
    } catch (error) {
      if (!alreadyBlocked) {
        await setBlocked(false);
      }
      throw error;
    }

    return res.json({ ok: true, message: 'Participant removed from the room.' });
  } catch (error) {
    console.error('Unable to remove live room participant:', error.message);
    const status = error?.message?.includes('environment variables are missing') ? 503 : 502;
    return res.status(status).json({ message: error?.message || 'Unable to remove this participant.' });
  }
};

router.get('/', optionalAuth, getVideoFeed);
router.post('/upload', authenticate, uploadVideoPost);
// Stream single media uploads to Cloudinary at /videos/upload-file.
const handleMediaUpload = (req, res, next) => {
  upload.single('file')(req, res, (error) => {
    if (!error) return next();
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ message: 'Media files must be 100 MB or smaller.' });
    }
    return res.status(400).json({ message: error.message || 'Unsupported media upload.' });
  });
};

router.post('/upload-file', authenticate, handleMediaUpload, async (req, res) => {
  if (getMediaProvider() === 'r2') {
    return res.status(410).json({ message: 'Use the signed R2 upload flow for media uploads.' });
  }
  const fileMeta = req.file ? {
    name: req.file.originalname,
    mimetype: req.file.mimetype,
    size: req.file.size,
  } : null;
  try {
    // build public path
    if (!req.file) return res.status(400).json({ message: 'No file provided.' });
    const mime = String(req.file.mimetype || '').split(';')[0].trim().toLowerCase();
    const ext = String(req.file.originalname || '').split('.').pop()?.toLowerCase() || '';
    const isVideo = mime.startsWith('video/') || (!mime && ['mp4', 'mov', 'webm', 'm4v', '3gp'].includes(ext));
    const resourceType = isVideo ? 'video' : 'image';
    const result = await uploadBuffer(req.file.buffer, {
      resourceType,
      folder: `ochi-live/${resourceType}s/${req.user.id}`,
    });
    return res.status(201).json({
      message: 'File uploaded.',
      url: result.secure_url,
      mediaUrl: result.secure_url,
      thumbnailUrl: resourceType === 'image' ? result.secure_url : null,
      publicId: result.public_id,
      resourceType,
      duration: result.duration || null,
      width: result.width || null,
      height: result.height || null,
    });
  } catch (error) {
    console.error('Cloudinary media upload failed:', {
      file: fileMeta,
      error: error?.message,
      httpCode: error?.http_code || error?.httpCode || null,
      cloudinaryError: error?.error || null,
    });
    const status = error.message?.includes('not configured') ? 503 : 500;
    return res.status(status).json({ message: error.message || 'Unable to upload media.' });
  }
});
router.post('/live/rooms', authenticate, requireComedian, createRoom);
router.post('/live/rooms/:id/start', authenticate, requireComedian, startRoom);
router.post('/live/rooms/:id/end', authenticate, requireComedian, endRoom);
router.post('/live/rooms/:id/host-token', authenticate, requireComedian, issueHostToken);
router.post('/live/rooms/:id/viewer-token', authenticate, issueViewerToken);
router.post('/live/rooms/:id/participants/remove', authenticate, removeLiveParticipant);
router.post('/:id/view', incrementViews);
router.post('/:id/watch', authenticate, recordVideoWatch);
router.post('/seen', authenticate, recordSeenPosts);
router.delete('/:id', authenticate, deleteVideoPost);
router.patch('/:id', authenticate, updateVideoPost);
router.post('/:id/like', authenticate, likeVideo);
router.post('/:id/reshare', authenticate, reshareVideo);
router.post('/:id/comments', authenticate, commentOnVideo);
router.post('/:id/save', authenticate, toggleSaveVideo);
router.get('/saved', authenticate, getSavedVideos);
router.get('/:id', optionalAuth, getVideoById);

module.exports = router;
