const prisma = require('../db/prisma');
const { createVideo } = require('../services/videoStore');
const { findById } = require('../services/userStore');

const toFeedPayload = (video) => ({
  ...video,
  id: String(video.id),
  createdAt: video.createdAt ? new Date(video.createdAt).toISOString() : undefined,
});

const enrichFeedVideos = async (videos, viewer) => Promise.all(videos.map(async (video) => {
  const creator = video.creatorId ? await findById(video.creatorId) : null;
  const followingIds = Array.isArray(viewer?.followingIds) ? viewer.followingIds.map(String) : [];
  const watchedVideos = Array.isArray(viewer?.watchedVideos) ? viewer.watchedVideos.map(String) : [];
  const completedVideoIds = Array.isArray(viewer?.completedVideoIds) ? viewer.completedVideoIds.map(String) : [];
  const videoId = String(video.id || video._id || '');
  const viewerId = String(viewer?.id || '');
  const likedBy = Array.isArray(video.likedBy) ? video.likedBy.map(String) : [];
  const safeVideo = { ...video };
  delete safeVideo.likedBy;
  if (Array.isArray(safeVideo.commentThread)) {
    safeVideo.commentThread = safeVideo.commentThread.map((comment) => {
      const safeComment = { ...comment };
      delete safeComment.userId;
      return safeComment;
    });
  }
  return {
    ...safeVideo,
    creatorUsername: creator?.username || video.creatorUsername || '',
    creatorProfilePictureUrl: creator?.profilePictureUrl || '',
    isFollowing: followingIds.includes(String(video.creatorId)),
    liked: Boolean(viewerId && likedBy.includes(viewerId)),
    watched: watchedVideos.includes(videoId),
    completed: completedVideoIds.includes(videoId),
  };
}));

const visibilityFilter = (viewer) => {
  const followingIds = Array.isArray(viewer?.followingIds) ? viewer.followingIds.map(String) : [];
  const viewerId = String(viewer?.id || '');
  if (viewerId && !followingIds.includes(viewerId)) followingIds.push(viewerId);
  const or = [{ visibility: 'public' }];
  if (followingIds.length) or.push({ visibility: 'followers', creatorId: { in: followingIds } });
  if (viewerId) or.push({ visibility: 'private', creatorId: viewerId });
  return { status: 'published', OR: or };
};

const getForYouVideos = async (viewer, before) => {
  const watchedVideos = Array.isArray(viewer?.watchedVideos) ? viewer.watchedVideos.map(String) : [];

  const baseWhere = {
    ...visibilityFilter(viewer),
    ...(before ? { createdAt: { lt: before } } : {}),
  };

  let videos = await prisma.video.findMany({
    where: {
      ...baseWhere,
      ...(watchedVideos.length ? { id: { notIn: watchedVideos } } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });

  if (!videos.length && watchedVideos.length && !before) {
    videos = await prisma.video.findMany({
      where: baseWhere,
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  return enrichFeedVideos(videos.map(toFeedPayload), viewer);
};

const getFollowingVideos = async (userId) => {
  if (!userId) return [];

  const videos = await prisma.video.findMany({
    where: { status: 'published', creatorId: String(userId) },
    orderBy: { createdAt: 'desc' },
    take: 25,
  });

  return enrichFeedVideos(videos.map(toFeedPayload), { id: userId });
};

const getRecentLiveRooms = async () => {
  const liveRooms = await prisma.liveRoom.findMany({
    where: {
      status: 'live',
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    orderBy: { startedAt: 'desc' },
    take: 20,
  });

  const mapped = await Promise.all((liveRooms || []).map(async (room) => {
    const host = room.hostId ? await findById(room.hostId) : null;
    return {
      id: room.id,
      creatorId: room.hostId,
      creatorName: host?.name || 'Live Creator',
      title: room.title || 'Live now',
      description: room.description || 'Join the room and watch the moment unfold.',
      category: 'Live',
      mediaUrl: 'https://images.unsplash.com/photo-1524504388940-b1c1722653e1?auto=format&fit=crop&w=1200&q=80',
      thumbnailUrl: 'https://images.unsplash.com/photo-1524504388940-b1c1722653e1?auto=format&fit=crop&w=1200&q=80',
      views: Number(room.viewerCount || 0),
      likes: 0,
      comments: 0,
      type: 'live',
      isLive: true,
      startedAt: room.startedAt ? new Date(room.startedAt).toISOString() : undefined,
      createdAt: room.startedAt ? new Date(room.startedAt).toISOString() : undefined,
    };
  }));

  return mapped;
};

const getTrendingVideos = async (viewer) => {
  const videos = await prisma.video.findMany({
    where: visibilityFilter(viewer),
    orderBy: [{ likes: 'desc' }, { views: 'desc' }, { createdAt: 'desc' }],
    take: 25,
  });

  return enrichFeedVideos(videos.map(toFeedPayload), viewer);
};

const getVideoFeed = async (req, res) => {
  try {
    const mode = String(req.query.mode || 'for_you').toLowerCase();
    const validModes = ['for_you', 'following', 'trending', 'recent_live'];
    const selectedMode = validModes.includes(mode) ? mode : 'for_you';
    const before = req.query.before ? new Date(req.query.before) : null;
    if (req.query.before && !Number.isFinite(before.getTime())) {
      return res.status(400).json({ message: 'A valid feed cursor is required.' });
    }

    if (selectedMode === 'recent_live') {
      const payload = await getRecentLiveRooms();
      return res.json(payload);
    }

    if (selectedMode === 'trending') {
      const payload = await getTrendingVideos(req.user);
      return res.json(payload);
    }

    if (selectedMode === 'following') {
      const followingIds = Array.isArray(req.user?.followingIds) ? req.user.followingIds.map(String) : [];
      const viewerId = String(req.user?.id || '');
      if (!followingIds.length) {
        return res.json([]);
      }

      const videos = await prisma.video.findMany({
        where: {
          status: 'published',
          creatorId: { in: followingIds },
          OR: [
            { visibility: 'public' },
            { visibility: 'followers' },
            { visibility: 'private', creatorId: viewerId },
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 25,
      });

      return res.json(await enrichFeedVideos(videos.map(toFeedPayload), req.user));
    }

    const payload = await getForYouVideos(req.user, before);
    return res.json(payload);
  } catch (error) {
    console.error('Error fetching video feed:', error.message);
    return res.status(500).json({ message: 'Unable to load video feed at this time.' });
  }
};

const getVideoById = async (req, res) => {
  try {
    const video = await prisma.video.findUnique({ where: { id: String(req.params.id) } });

    if (!video || video.status !== 'published') return res.status(404).json({ message: 'Video not found.' });

    const viewerId = String(req.user?.id || '');
    const followingIds = Array.isArray(req.user?.followingIds) ? req.user.followingIds.map(String) : [];
    const creatorId = String(video.creatorId || '');
    const canView = video.visibility === 'public'
      || (video.visibility === 'followers' && (creatorId === viewerId || followingIds.includes(creatorId)))
      || (video.visibility === 'private' && creatorId === viewerId);
    if (!canView) return res.status(404).json({ message: 'Video not found.' });

    const creator = creatorId ? await findById(creatorId) : null;
    const payload = toFeedPayload(video);
    const safePayload = { ...payload };
    delete safePayload.likedBy;
    if (Array.isArray(safePayload.commentThread)) {
      safePayload.commentThread = safePayload.commentThread.map((comment) => {
        const safeComment = { ...comment };
        delete safeComment.userId;
        return safeComment;
      });
    }
    return res.json({
      ...safePayload,
      creatorUsername: creator?.username || video.creatorUsername || '',
      creatorProfilePictureUrl: creator?.profilePictureUrl || '',
      isFollowing: followingIds.includes(creatorId),
      liked: Array.isArray(video.likedBy) && video.likedBy.map(String).includes(viewerId),
    });
  } catch (error) {
    console.error('Error fetching video:', error.message);
    return res.status(500).json({ message: 'Unable to load this video at this time.' });
  }
};

const uploadVideoPost = async (req, res) => {
  const { title, mediaUrl, thumbnailUrl, category, description, type, visibility, allowComments } = req.body || {};

  if (!title?.trim() || !mediaUrl?.trim()) {
    return res.status(400).json({ message: 'Title and media URL are required.' });
  }

  try {
    const video = await createVideo({
      creatorId: req.user?.id,
      title: title.trim(),
      creatorName: req.user?.name || 'Ochi Creator',
      category: category?.trim() || 'General',
      description: description?.trim() || '',
      mediaUrl: mediaUrl.trim(),
      thumbnailUrl: thumbnailUrl?.trim() || mediaUrl.trim(),
      type: type === 'photo' ? 'photo' : 'video',
      visibility: ['public', 'followers', 'private'].includes(visibility) ? visibility : 'public',
      allowComments: allowComments !== false,
      views: 0,
      likes: 0,
      comments: 0,
      status: 'published',
      createdAt: new Date(),
    });

    return res.status(201).json({ message: 'Media uploaded successfully.', upload: video });
  } catch (error) {
    console.error('Error uploading video post:', error.message);
    return res.status(500).json({ message: 'Unable to upload video at this time.' });
  }
};

module.exports = {
  getVideoFeed,
  getVideoById,
  uploadVideoPost,
};
