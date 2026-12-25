const prisma = require('../db/prisma');
const { createVideo } = require('../services/videoStore');
const { findById } = require('../services/userStore');
const { getRoomFeedPool, mergeRoomPosts, hasMoreRoomPosts, normalizeRoomState } = require('../services/roomFeedStore');
const { deadMediaWhere } = require('../utils/deadMedia');

const toFeedPayload = (video) => ({
  ...video,
  id: String(video.id),
  createdAt: video.createdAt ? new Date(video.createdAt).toISOString() : undefined,
});

const getSeenPostIds = async (viewer) => {
  const viewerId = String(viewer?.id || '');
  if (!viewerId) return new Set();
  try {
    const rows = await prisma.seenPost.findMany({
      where: { userId: viewerId },
      select: { postId: true },
    });
    return new Set(rows.map((row) => String(row.postId)));
  } catch (error) {
    console.error('Unable to load seen posts; continuing without seen ordering:', error);
    return new Set();
  }
};

const orderUnseenFirst = (videos) => [
  ...videos.filter((video) => !video.seen),
  ...videos.filter((video) => video.seen),
];

// Same unseen-first ordering, but room posts stay pinned at their merged
// positions so the feed interleave is never broken by seen-status reshuffles.
const orderFeedPosts = (videos) => {
  const regular = videos.filter((video) => !video.isRoomPost);
  const orderedRegular = [
    ...regular.filter((video) => !video.seen),
    ...regular.filter((video) => video.seen),
  ];
  let index = 0;
  return videos.map((video) => (video.isRoomPost ? video : orderedRegular[index++]));
};

const enrichFeedVideos = async (videos, viewer, seenPostIds = null) => {
  const resolvedSeenPostIds = seenPostIds || await getSeenPostIds(viewer);
  return Promise.all(videos.map(async (video) => {
  const followingIds = Array.isArray(viewer?.followingIds) ? viewer.followingIds.map(String) : [];
  const watchedVideos = Array.isArray(viewer?.watchedVideos) ? viewer.watchedVideos.map(String) : [];
  const completedVideoIds = Array.isArray(viewer?.completedVideoIds) ? viewer.completedVideoIds.map(String) : [];
  const videoId = String(video.id || video._id || '');
  const viewerId = String(viewer?.id || '');
  const likedBy = Array.isArray(video.likedBy) ? video.likedBy.map(String) : [];
  let creator = null;
  if (video.creatorId) {
    try {
      creator = await findById(video.creatorId);
    } catch (error) {
      console.error('Unable to load feed creator details; continuing with defaults:', error);
    }
  }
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
    seen: resolvedSeenPostIds.has(videoId),
  };
  }));
};

const visibilityFilter = (viewer) => {
  const followingIds = Array.isArray(viewer?.followingIds) ? viewer.followingIds.map(String) : [];
  const viewerId = String(viewer?.id || '');
  if (viewerId && !followingIds.includes(viewerId)) followingIds.push(viewerId);
  const or = [{ visibility: 'public' }];
  if (followingIds.length) or.push({ visibility: 'followers', creatorId: { in: followingIds } });
  if (viewerId) or.push({ visibility: 'private', creatorId: viewerId });
  return { status: 'published', OR: or, ...deadMediaWhere() };
};

const FEED_PAGE_SIZE = 50;
const MIN_FEED_PAGE_SIZE = 5;
const MAX_FEED_PAGE_SIZE = 50;

const feedCreatedAtFilter = (resetAt, cursor) => {
  if (!resetAt && !cursor) return {};
  return {
    createdAt: {
      ...(resetAt ? { gte: resetAt } : {}),
      ...(cursor ? { lt: cursor } : {}),
    },
  };
};

const clampFeedPageSize = (value) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return FEED_PAGE_SIZE;
  return Math.min(MAX_FEED_PAGE_SIZE, Math.max(MIN_FEED_PAGE_SIZE, parsed));
};

const getForYouVideos = async (viewer, cursors = {}, pageSize = FEED_PAGE_SIZE, resetAt = null) => {
  const seenPostIds = await getSeenPostIds(viewer);
  const seenList = [...seenPostIds];
  const base = visibilityFilter(viewer);
  const unseenCursor = cursors.unseen || null;
  const seenCursor = cursors.seen || null;

  const unseenWhere = {
    ...base,
    ...(seenList.length ? { id: { notIn: seenList } } : {}),
    ...feedCreatedAtFilter(resetAt, unseenCursor),
  };
  const seenWhere = {
    ...base,
    id: { in: seenList },
    ...feedCreatedAtFilter(resetAt, seenCursor),
  };

  const unseen = await prisma.video.findMany({
    where: unseenWhere,
    orderBy: { createdAt: 'desc' },
    take: pageSize,
  });

  let seen = [];
  let fetchedSeen = false;
  if (unseen.length < pageSize) {
    fetchedSeen = true;
    seen = await prisma.video.findMany({
      where: seenWhere,
      orderBy: { createdAt: 'desc' },
      take: pageSize - unseen.length,
    });
  }

  const combined = [...unseen, ...seen];
  const regularItems = combined.map(toFeedPayload);
  let feedItems = regularItems;
  let roomState = normalizeRoomState(cursors.room && typeof cursors.room === 'object' ? cursors.room : {});
  let roomPool = null;
  try {
    roomPool = await getRoomFeedPool();
    if (!roomState.seed) {
      roomState = {
        ...roomState,
        seed: `${String(viewer?.id || 'anon')}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 10)}`,
      };
    }
    const merge = mergeRoomPosts({
      items: regularItems,
      pool: roomPool,
      seenIds: seenPostIds,
      roomState,
      excludeIds: new Set(regularItems.map((item) => String(item.id))),
    });
    feedItems = merge.items;
    roomState = merge.room;
  } catch (error) {
    console.error('Unable to merge room posts into the feed:', error);
  }

  const items = await enrichFeedVideos(feedItems, viewer, seenPostIds);

  const nextUnseen = unseen.length === pageSize ? unseen[unseen.length - 1].createdAt : null;
  const nextSeen = fetchedSeen
    ? (seen.length === pageSize - unseen.length && seen.length > 0 ? seen[seen.length - 1].createdAt : null)
    : seenCursor;
  const roomCursor = roomPool && hasMoreRoomPosts(roomPool, seenPostIds, roomState)
    ? roomState
    : null;

  return {
    items: orderFeedPosts(items),
    nextCursor: nextUnseen || nextSeen || roomCursor ? {
      unseen: nextUnseen ? new Date(nextUnseen).toISOString() : null,
      seen: nextSeen ? new Date(nextSeen).toISOString() : null,
      ...(roomCursor ? { room: roomCursor } : {}),
    } : null,
  };
};

const getFollowingVideos = async (userId) => {
  if (!userId) return [];

  const videos = await prisma.video.findMany({
    where: { status: 'published', creatorId: String(userId), ...deadMediaWhere() },
    orderBy: { createdAt: 'desc' },
    take: 25,
  });

  return orderUnseenFirst(await enrichFeedVideos(videos.map(toFeedPayload), { id: userId }));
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

const getTrendingVideos = async (viewer, resetAt = null) => {
  const videos = await prisma.video.findMany({
    where: {
      ...visibilityFilter(viewer),
      ...feedCreatedAtFilter(resetAt, null),
    },
    orderBy: [{ isPinned: 'desc' }, { likes: 'desc' }, { views: 'desc' }, { createdAt: 'desc' }],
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

    const feedState = await prisma.publicFeedState.findUnique({
      where: { id: 'main' },
      select: { resetAt: true },
    });
    const resetAt = feedState?.resetAt || null;

    if (selectedMode === 'trending') {
      const payload = await getTrendingVideos(req.user, resetAt);
      return res.json(payload);
    }

    if (selectedMode === 'for_you') {
      let cursors = {};
      if (req.query.cursor) {
        try {
          const parsed = JSON.parse(req.query.cursor);
          const toDate = (value) => {
            const date = value ? new Date(value) : null;
            return date && Number.isFinite(date.getTime()) ? date : null;
          };
          const parsedRoom = parsed?.room && typeof parsed.room === 'object' ? parsed.room : null;
          const toIdList = (value) => (Array.isArray(value) ? value.map(String).slice(0, 400) : []);
          cursors = {
            unseen: toDate(parsed?.unseen),
            seen: toDate(parsed?.seen),
            room: parsedRoom ? {
              seed: typeof parsedRoom.seed === 'string' ? parsedRoom.seed : '',
              shown: parsedRoom.shown && typeof parsedRoom.shown === 'object' ? {
                'dark-humor': toIdList(parsedRoom.shown['dark-humor']),
                jokes: toIdList(parsedRoom.shown.jokes),
              } : { 'dark-humor': [], jokes: [] },
              since: Number.isFinite(Number(parsedRoom.since)) ? Number(parsedRoom.since) : 0,
              gap: Number.isFinite(Number(parsedRoom.gap)) ? Number(parsedRoom.gap) : 0,
              picks: Number.isFinite(Number(parsedRoom.picks)) ? Number(parsedRoom.picks) : 0,
              lastRoom: typeof parsedRoom.lastRoom === 'string' ? parsedRoom.lastRoom : '',
            } : null,
          };
        } catch {
          return res.status(400).json({ message: 'A valid feed cursor is required.' });
        }
      }
      const payload = await getForYouVideos(req.user, cursors, clampFeedPageSize(req.query.limit), resetAt);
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
          ...feedCreatedAtFilter(resetAt, before),
          ...deadMediaWhere(),
        },
        orderBy: { createdAt: 'desc' },
        take: 25,
      });

      return res.json(orderUnseenFirst(await enrichFeedVideos(videos.map(toFeedPayload), req.user)));
    }

    return res.status(400).json({ message: 'Unsupported feed mode.' });
  } catch (error) {
    console.error('Error fetching video feed:', error);
    return res.status(500).json({ message: 'Unable to load video feed at this time.' });
  }
};

const getVideoById = async (req, res) => {
  try {
    const video = await prisma.video.findFirst({
      where: { id: String(req.params.id), status: 'published', ...deadMediaWhere() },
    });

    if (!video) return res.status(404).json({ message: 'Video not found.' });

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
