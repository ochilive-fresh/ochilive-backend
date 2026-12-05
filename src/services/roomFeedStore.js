const prisma = require('../db/prisma');
const { listRoomPosts } = require('./roomStore');
const { getWeekStart } = require('./contestWinnerStore');

const FEED_ROOM_KEYS = ['dark-humor', 'jokes'];
const ROOM_POSTS_PER_PAGE = 12;
const ROOM_POSTS_FETCH_LIMIT = 200;

const roomLabel = (roomKey) => (roomKey === 'jokes' ? 'Jokes' : 'Dark Humor');

const toFeedShape = (post) => ({
  id: String(post.id),
  isRoomPost: true,
  roomKey: post.roomKey,
  roomLabel: roomLabel(post.roomKey),
  creatorId: post.creatorId,
  creatorName: post.creatorName,
  creatorUsername: post.creatorUsername,
  creatorProfilePictureUrl: post.creatorProfilePictureUrl || '',
  title: String(post.text || '').slice(0, 80),
  description: post.text || '',
  text: post.text || '',
  mediaUrl: post.mediaUrl || '',
  thumbnailUrl: post.thumbnailUrl || '',
  mediaType: post.mediaType || 'text',
  type: post.mediaType === 'video' ? 'video' : post.mediaType === 'photo' ? 'photo' : 'text',
  views: 0,
  likes: Number(post.likes || 0),
  comments: Array.isArray(post.comments) ? post.comments.length : 0,
  shares: 0,
  likedBy: Array.isArray(post.likedBy) ? post.likedBy.map(String) : [],
  commentThread: (Array.isArray(post.comments) ? post.comments : []).map((comment) => ({
    commentId: comment.id,
    parentCommentId: null,
    userId: comment.creatorId,
    userName: comment.creatorName,
    userUsername: comment.creatorUsername,
    userProfilePictureUrl: comment.creatorProfilePictureUrl,
    text: comment.text,
    createdAt: comment.createdAt,
  })),
  allowComments: true,
  createdAt: post.createdAt ? new Date(post.createdAt).toISOString() : new Date().toISOString(),
});

const orderRoomPosts = (posts, now) => {
  const weekStart = getWeekStart(now);
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
  const inWeek = [];
  const rest = [];
  posts.forEach((post) => {
    const createdAt = new Date(post.createdAt);
    if (createdAt >= weekStart && createdAt < weekEnd) inWeek.push(post);
    else rest.push(post);
  });
  inWeek.sort((left, right) => Number(right.likes || 0) - Number(left.likes || 0)
    || new Date(left.createdAt) - new Date(right.createdAt)
    || String(left.id).localeCompare(String(right.id)));
  rest.sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt)
    || String(right.id).localeCompare(String(left.id)));
  return [...inWeek, ...rest];
};

const getRoomFeedPool = async (now = new Date()) => {
  const lists = await Promise.all(FEED_ROOM_KEYS.map((key) => listRoomPosts(key, ROOM_POSTS_FETCH_LIMIT)));
  const rawByRoom = { 'dark-humor': lists[0] || [], jokes: lists[1] || [] };
  const creatorIds = [...new Set(Object.values(rawByRoom).flat()
    .map((post) => String(post.creatorId || ''))
    .filter(Boolean))];
  const users = creatorIds.length
    ? await prisma.user.findMany({ where: { id: { in: creatorIds } }, select: { id: true, status: true } })
    : [];
  const activeCreatorIds = new Set(users.filter((user) => user.status === 'active').map((user) => String(user.id)));
  const pool = {};
  FEED_ROOM_KEYS.forEach((key, index) => {
    const eligible = (rawByRoom[key] || []).filter((post) => activeCreatorIds.has(String(post.creatorId || '')));
    pool[key] = orderRoomPosts(eligible.map(toFeedShape), now);
  });
  return pool;
};

const roomCandidatesAfter = (list, anchorId, seenIds, excludeIds) => {
  const anchorIndex = anchorId ? list.findIndex((post) => String(post.id) === String(anchorId)) : -1;
  const after = anchorIndex >= 0 ? list.slice(anchorIndex + 1) : list;
  const unseen = after.filter((post) => !seenIds.has(String(post.id)) && !excludeIds.has(String(post.id)));
  if (unseen.length) return unseen;
  return after.filter((post) => !excludeIds.has(String(post.id)));
};

const hasMoreRoomPosts = (pool, seenIds, anchors) => FEED_ROOM_KEYS.some((key) => (
  roomCandidatesAfter(pool?.[key] || [], anchors?.[key], seenIds, new Set()).length > 0
));

const mergeRoomPosts = ({ items, pool, seenIds, anchors = {}, excludeIds = new Set() }) => {
  const queues = {};
  const nextAnchors = { ...anchors };
  FEED_ROOM_KEYS.forEach((key) => {
    queues[key] = roomCandidatesAfter(pool?.[key] || [], anchors[key], seenIds, excludeIds)
      .slice(0, ROOM_POSTS_PER_PAGE);
  });

  const roomPosts = [];
  let lastRoom = 'jokes';
  while (roomPosts.length < ROOM_POSTS_PER_PAGE) {
    const order = lastRoom === 'dark-humor' ? ['jokes', 'dark-humor'] : ['dark-humor', 'jokes'];
    let picked = null;
    for (const key of order) {
      if (queues[key]?.length) {
        picked = { key, post: queues[key].shift() };
        break;
      }
    }
    if (!picked) break;
    roomPosts.push(picked.post);
    nextAnchors[picked.key] = String(picked.post.id);
    lastRoom = picked.key;
  }

  const merged = [];
  let roomIndex = 0;
  let sinceRoom = 0;
  let gap = 4;
  for (const item of items) {
    merged.push(item);
    sinceRoom += 1;
    if (roomIndex < roomPosts.length && sinceRoom >= gap) {
      merged.push(roomPosts[roomIndex]);
      roomIndex += 1;
      sinceRoom = 0;
      gap = gap === 4 ? 5 : 4;
    }
  }
  while (roomIndex < roomPosts.length) {
    merged.push(roomPosts[roomIndex]);
    roomIndex += 1;
  }
  return { items: merged, anchors: nextAnchors };
};

module.exports = {
  FEED_ROOM_KEYS,
  getRoomFeedPool,
  mergeRoomPosts,
  hasMoreRoomPosts,
};
