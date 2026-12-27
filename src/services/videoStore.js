const prisma = require('../db/prisma');
const { publicPostWhere } = require('../utils/deadMedia');

const makeId = () => `video_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

const normalizeVideo = (video = {}) => {
  const createdAt = video.createdAt ? new Date(video.createdAt) : new Date();
  const id = video.id || video._id?.toString?.() || makeId();
  const status = ['published', 'queued', 'draft', 'hidden'].includes(video.status) ? video.status : 'published';

  return {
    ...video,
    id,
    _id: id,
    title: String(video.title || 'Untitled post'),
    creatorId: String(video.creatorId || 'unknown'),
    creatorName: String(video.creatorName || 'Ochi creator'),
    category: String(video.category || 'General'),
    description: String(video.description || ''),
    mediaUrl: String(video.mediaUrl || ''),
    thumbnailUrl: String(video.thumbnailUrl || video.mediaUrl || ''),
    optimizedMediaUrl: video.optimizedMediaUrl ? String(video.optimizedMediaUrl) : null,
    optimizedThumbnailUrl: video.optimizedThumbnailUrl ? String(video.optimizedThumbnailUrl) : null,
    views: Number(video.views || 0),
    likes: Number(video.likes || 0),
    comments: Number(video.comments || 0),
    shares: Number(video.shares || 0),
    isPinned: video.isPinned === true,
    likedBy: Array.isArray(video.likedBy) ? video.likedBy.map(String) : [],
    commentThread: Array.isArray(video.commentThread) ? video.commentThread.map((comment) => ({
      ...comment,
      commentId: comment.commentId || comment._id?.toString?.() || makeId(),
      parentCommentId: comment.parentCommentId || null,
    })) : [],
    allowComments: video.allowComments !== false,
    type: video.type === 'photo' ? 'photo' : 'video',
    visibility: ['public', 'followers', 'private'].includes(video.visibility) ? video.visibility : 'public',
    status,
    createdAt,
  };
};

const VIDEO_FIELDS = [
  'creatorId', 'title', 'creatorName', 'category', 'description', 'mediaUrl',
  'thumbnailUrl', 'views', 'likes', 'comments', 'likedBy', 'commentThread', 'allowComments',
  'type', 'visibility', 'status', 'createdAt',
  'optimizedMediaUrl', 'optimizedThumbnailUrl',
];

const pickVideoFields = (source = {}) => {
  const data = {};
  for (const field of VIDEO_FIELDS) {
    if (source[field] !== undefined) data[field] = source[field];
  }
  return data;
};

const createVideo = async (video) => {
  const normalized = normalizeVideo({ ...video, id: video.id || makeId() });
  const created = await prisma.video.create({ data: { id: normalized.id, ...pickVideoFields(normalized) } });
  return normalizeVideo(created);
};

const findVideoById = async (id) => {
  if (!id) return null;
  const video = await prisma.video.findFirst({
    where: { id: String(id), ...publicPostWhere() },
  });
  return video ? normalizeVideo(video) : null;
};

const deleteVideoById = async (id) => {
  if (!id) return null;
  try {
    return await prisma.video.delete({ where: { id: String(id) } });
  } catch (error) {
    if (error.code === 'P2025') return null;
    throw error;
  }
};

const listPublishedVideos = async () => {
  const videos = await prisma.video.findMany({
    where: { status: 'published', ...publicPostWhere() },
    orderBy: { createdAt: 'desc' },
  });
  return videos.map(normalizeVideo);
};

const listVideosByCreator = async (creatorId) => {
  const videos = await prisma.video.findMany({
    where: { creatorId: String(creatorId), status: { in: ['published', 'queued'] }, ...publicPostWhere() },
    orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }],
  });
  return videos.map(normalizeVideo);
};

const countVideosByCreator = async (creatorId) => prisma.video.count({
  where: {
    creatorId: String(creatorId),
    status: { in: ['published', 'queued'] },
    ...publicPostWhere(),
  },
});

const updateLikeState = async (videoId, userId) => {
  const video = await prisma.video.findUnique({ where: { id: String(videoId) } });
  if (!video) return null;

  const alreadyLiked = (video.likedBy || []).map(String).includes(String(userId));
  const updated = await prisma.video.update({
    where: { id: String(videoId) },
    data: {
      likedBy: alreadyLiked ? video.likedBy.filter((value) => String(value) !== String(userId)) : [...(video.likedBy || []), String(userId)],
      likes: Math.max(0, Number(video.likes || 0) + (alreadyLiked ? -1 : 1)),
    },
  });
  return { ...normalizeVideo(updated), liked: !alreadyLiked };
};

const addCommentToVideo = async (videoId, commentEntry) => {
  const video = await prisma.video.findUnique({ where: { id: String(videoId) } });
  if (!video) return null;
  const thread = Array.isArray(video.commentThread) ? video.commentThread : [];
  const updated = await prisma.video.update({
    where: { id: String(videoId) },
    data: { commentThread: [...thread, commentEntry], comments: { increment: 1 } },
  });
  return normalizeVideo(updated);
};

const updateVideoCaption = async (videoId, caption) => {
  const video = await prisma.video.findUnique({ where: { id: String(videoId) } });
  if (!video) return null;
  const description = String(caption || '').trim();
  const updated = await prisma.video.update({
    where: { id: String(videoId) },
    data: { description, title: description || 'New clip' },
  });
  return normalizeVideo(updated);
};

const clearVideoStore = async () => prisma.video.deleteMany({});

module.exports = {
  createVideo,
  findVideoById,
  deleteVideoById,
  listPublishedVideos,
  listVideosByCreator,
  countVideosByCreator,
  updateLikeState,
  addCommentToVideo,
  updateVideoCaption,
  clearVideoStore,
};
