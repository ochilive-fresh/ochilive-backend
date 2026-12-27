const prisma = require('../db/prisma');
const { deadMediaWhere, isHiddenByPostsBefore, publicPostWhere } = require('../utils/deadMedia');

const ROOM_POST_VISIBILITY_OPTIONS = {
  mediaFields: ['mediaUrl', 'thumbnailUrl'],
  nullableFields: [],
  mediaTypeField: 'mediaType',
};

const publicRoomPostWhere = () => publicPostWhere(ROOM_POST_VISIBILITY_OPTIONS);

const ads = [
  { id: 'ochi-ad-1', advertiserName: 'Bazaart', headline: 'Create better moments', description: 'Discover tools made for creators.', logoText: 'B', logoUrl: '', ctaLabel: 'Explore', targetUrl: 'https://www.bazaart.com/', mediaType: 'image' },
  { id: 'ochi-ad-2', advertiserName: 'Ochi Community', headline: 'Back the funniest voice', description: 'Join this week’s room challenge.', logoText: 'O', logoUrl: '', ctaLabel: 'Explore rooms', targetUrl: '/rooms', mediaType: 'image' },
];

const normalize = (post) => ({
  id: post.id,
  roomKey: post.roomKey,
  creatorId: post.creatorId,
  creatorName: post.creatorName,
  creatorUsername: post.creatorUsername,
  creatorProfilePictureUrl: post.creatorProfilePictureUrl,
  text: post.text || '',
  mediaUrl: post.mediaUrl || '',
  thumbnailUrl: post.thumbnailUrl || '',
  mediaType: post.mediaType || 'text',
  likes: Math.max(0, Number(post.likes || 0) + Number(post.adminLikes || 0)),
  genuineLikes: Number(post.likes || 0),
  adminLikes: Number(post.adminLikes || 0),
  hidden: Boolean(post.hidden),
  pinned: Boolean(post.pinned),
  likedBy: Array.isArray(post.likedBy) ? post.likedBy.map(String) : [],
  comments: Array.isArray(post.comments) ? post.comments : [],
  createdAt: post.createdAt ? new Date(post.createdAt).toISOString() : new Date().toISOString(),
  editedAt: post.editedAt ? new Date(post.editedAt).toISOString() : null,
});

const listRoomPosts = async (roomKey, limit = null, { includeHidden = false } = {}) => {
  const posts = await prisma.roomPost.findMany({
    where: {
      roomKey: String(roomKey),
      ...(includeHidden ? {} : { hidden: false }),
      ...publicRoomPostWhere(),
    },
    orderBy: [{ pinned: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
    ...(limit ? { take: limit } : {}),
  });
  return posts.map(normalize);
};

const createRoomPost = async (payload) => {
  const post = await prisma.roomPost.create({
    data: {
      roomKey: String(payload.roomKey),
      creatorId: String(payload.creatorId),
      creatorName: String(payload.creatorName || ''),
      creatorUsername: String(payload.creatorUsername || ''),
      creatorProfilePictureUrl: String(payload.creatorProfilePictureUrl || ''),
      text: String(payload.text || ''),
      mediaUrl: String(payload.mediaUrl || ''),
      thumbnailUrl: String(payload.thumbnailUrl || ''),
      mediaType: String(payload.mediaType || 'text'),
      ...(payload.createdAt ? { createdAt: new Date(payload.createdAt) } : {}),
    },
  });
  return normalize(post);
};

const findRoomPost = async (id) => {
  const post = await prisma.roomPost.findFirst({
    where: {
      id: String(id),
      ...deadMediaWhere({ mediaFields: ['mediaUrl', 'thumbnailUrl'], nullableFields: [] }),
    },
  });
  return post ? normalize(post) : null;
};

const findPublicRoomPost = async (id) => {
  if (!id) return null;
  const post = await prisma.roomPost.findFirst({
    where: {
      id: String(id),
      ...publicRoomPostWhere(),
    },
  });
  return post ? normalize(post) : null;
};

const isRoomPostHiddenByCutoff = async (id) => {
  if (!id) return false;
  const post = await prisma.roomPost.findUnique({
    where: { id: String(id) },
    select: { createdAt: true, mediaUrl: true, thumbnailUrl: true, mediaType: true },
  });
  return post ? isHiddenByPostsBefore(post, ROOM_POST_VISIBILITY_OPTIONS) : false;
};

const toggleRoomLike = async (id, userId) => {
  const post = await prisma.roomPost.findUnique({ where: { id: String(id) } });
  if (!post) return null;
  const liked = (post.likedBy || []).map(String).includes(String(userId));
  const likedBy = liked
    ? post.likedBy.filter((value) => String(value) !== String(userId))
    : [...(post.likedBy || []), String(userId)];
  const updated = await prisma.roomPost.update({
    where: { id: String(id) },
    data: { likedBy, likes: Math.max(0, Number(post.likes || 0) + (liked ? -1 : 1)) },
  });
  return normalize(updated);
};

const addRoomComment = async (id, comment) => {
  const post = await prisma.roomPost.findUnique({ where: { id: String(id) } });
  if (!post) return null;
  const entry = { ...comment, id: `comment_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, createdAt: new Date().toISOString() };
  const comments = [...(Array.isArray(post.comments) ? post.comments : []), entry];
  const updated = await prisma.roomPost.update({ where: { id: String(id) }, data: { comments } });
  return normalize(updated);
};

const getTopRoomPosts = async (roomKey, startAt, endAt) => {
  const roomKeys = roomKey ? [roomKey] : ['dark-humor', 'jokes'];
  const posts = (await Promise.all(roomKeys.map(listRoomPosts))).flat();
  return posts
    .filter((post) => {
      const createdAt = new Date(post.createdAt);
      return (!startAt || createdAt >= new Date(startAt)) && (!endAt || createdAt < new Date(endAt));
    })
    .sort((left, right) => Number(right.likes || 0) - Number(left.likes || 0)
      || new Date(left.createdAt) - new Date(right.createdAt))
    .slice(0, STORY_MAX_POSTS);
};

const STORY_MAX_POSTS = 20;

const getRoomAds = () => ads;

// ---------- Community room registry (dynamic, DB-driven) ----------

const FALLBACK_ROOM_DEFINITIONS = [
  { key: 'dark-humor', label: 'Dark Humor', active: true, mediaTypes: ['text', 'photo', 'video'], avatar: '/room-assets/dark-humor.jpeg', sortOrder: 1 },
  { key: 'jokes', label: 'Jokes', active: true, mediaTypes: ['text', 'photo'], avatar: '/room-assets/jokes.jpeg', sortOrder: 2 },
  { key: 'open-mic', label: 'Open Mic', active: false, mediaTypes: ['text', 'photo', 'video'], avatar: '', sortOrder: 3 },
  { key: 'story-battle', label: 'Story Battle', active: false, mediaTypes: ['text', 'photo', 'video'], avatar: '', sortOrder: 4 },
];

const normalizeRoomDefinition = (room) => ({
  key: String(room.key),
  label: String(room.label || room.key),
  active: Boolean(room.active),
  mediaTypes: Array.isArray(room.mediaTypes) ? room.mediaTypes.map(String) : [],
  avatar: String(room.avatar || ''),
  sortOrder: Number(room.sortOrder || 0),
});

const listRoomDefinitions = async () => {
  try {
    const [rooms, postRoomKeys] = await Promise.all([
      prisma.room.findMany({ orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }),
      prisma.roomPost.findMany({ distinct: ['roomKey'], select: { roomKey: true } }),
    ]);
    const known = new Set(rooms.map((room) => room.key));
    const orphans = (postRoomKeys || [])
      .map((row) => String(row.roomKey || '').trim())
      .filter((key) => key && !known.has(key))
      .map((key, index) => ({
        key,
        label: key,
        active: true,
        mediaTypes: ['text', 'photo', 'video'],
        avatar: '',
        sortOrder: 100 + index,
      }));
    return [...rooms.map(normalizeRoomDefinition), ...orphans];
  } catch (error) {
    console.error('Room definitions lookup failed, using fallback:', error.message);
    return FALLBACK_ROOM_DEFINITIONS;
  }
};

const getRoomDefinition = async (key) => {
  const rooms = await listRoomDefinitions();
  return rooms.find((room) => room.key === String(key)) || null;
};

const isRoomAllowed = async (key) => {
  const definition = await getRoomDefinition(key);
  return Boolean(definition && definition.active);
};

const setRoomActive = async (key, active) => {
  const roomKey = String(key || '').trim();
  if (!roomKey) return null;
  try {
    const room = await prisma.room.upsert({
      where: { key: roomKey },
      update: { active: Boolean(active) },
      create: {
        key: roomKey,
        label: roomKey,
        active: Boolean(active),
        mediaTypes: ['text', 'photo', 'video'],
      },
    });
    return normalizeRoomDefinition(room);
  } catch {
    return null;
  }
};

// ---------- Admin room management ----------

const countComments = (comments) => (Array.isArray(comments) ? comments.length : 0);

const listAdminRoomSummaries = async () => {
  const [definitions, allRows] = await Promise.all([
    listRoomDefinitions(),
    prisma.roomPost.findMany({ select: { roomKey: true, likes: true, adminLikes: true, hidden: true, comments: true } }),
  ]);
  const statsByRoom = {};
  for (const row of allRows || []) {
    const stats = statsByRoom[row.roomKey] || (statsByRoom[row.roomKey] = { postCount: 0, totalLikes: 0, totalComments: 0, hiddenCount: 0 });
    stats.postCount += 1;
    stats.totalLikes += Math.max(0, Number(row.likes || 0) + Number(row.adminLikes || 0));
    stats.totalComments += countComments(row.comments);
    if (row.hidden) stats.hiddenCount += 1;
  }
  return definitions.map((definition) => ({
    ...definition,
    postCount: statsByRoom[definition.key]?.postCount || 0,
    totalLikes: statsByRoom[definition.key]?.totalLikes || 0,
    totalComments: statsByRoom[definition.key]?.totalComments || 0,
    hiddenCount: statsByRoom[definition.key]?.hiddenCount || 0,
  }));
};

const ADMIN_POST_SORTS = {
  newest: [{ pinned: 'desc' }, { createdAt: 'desc' }],
  oldest: [{ pinned: 'desc' }, { createdAt: 'asc' }],
  likes: [{ adminLikes: 'desc' }, { likes: 'desc' }, { createdAt: 'desc' }],
};

const listAdminRoomPosts = async (roomKey, { q = '', sort = 'newest', filter = 'all', page = 1, limit = 20 } = {}) => {
  const where = { roomKey: String(roomKey) };
  if (filter === 'visible') where.hidden = false;
  if (filter === 'hidden') where.hidden = true;
  const query = String(q || '').trim();
  if (query) {
    where.OR = [
      { text: { contains: query, mode: 'insensitive' } },
      { creatorName: { contains: query, mode: 'insensitive' } },
      { creatorUsername: { contains: query, mode: 'insensitive' } },
    ];
  }
  const take = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const pageNumber = Math.max(Number(page) || 1, 1);
  const commentSort = sort === 'comments';
  const orderBy = ADMIN_POST_SORTS[sort] || ADMIN_POST_SORTS.newest;
  const [total, rows] = await Promise.all([
    prisma.roomPost.count({ where }),
    commentSort
      ? prisma.roomPost.findMany({ where, orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }] })
      : prisma.roomPost.findMany({ where, orderBy, skip: (pageNumber - 1) * take, take }),
  ]);
  let posts = rows.map(normalize);
  if (commentSort) {
    posts.sort((a, b) => countComments(b.comments) - countComments(a.comments));
    posts = posts.slice((pageNumber - 1) * take, pageNumber * take);
  }
  const skip = (pageNumber - 1) * take;
  return {
    posts,
    page: pageNumber,
    limit: take,
    total,
    hasMore: skip + posts.length < total,
  };
};

const findRoomPostRaw = async (id) => prisma.roomPost.findUnique({ where: { id: String(id) } });

const displayedLikes = (post) => Math.max(0, Number(post.likes || 0) + Number(post.adminLikes || 0));

const adjustRoomPostLikes = async (postId, { mode, amount }) => {
  const post = await findRoomPostRaw(postId);
  if (!post) return { error: 'not_found' };
  const previous = displayedLikes(post);
  const genuine = Number(post.likes || 0);
  let target;
  if (mode === 'set') {
    target = Math.round(Number(amount));
    if (!Number.isFinite(target) || target < 0 || target > 1000000) return { error: 'invalid_amount' };
  } else {
    const delta = Math.round(Number(amount));
    if (!Number.isFinite(delta) || delta <= 0 || delta > 1000000) return { error: 'invalid_amount' };
    target = mode === 'add' ? previous + delta : previous - delta;
    if (target < 0) return { error: 'negative_result', previous };
  }
  const nextAdminLikes = target - genuine;
  const updated = await prisma.roomPost.update({
    where: { id: post.id },
    data: { adminLikes: nextAdminLikes },
  });
  const next = displayedLikes(updated);
  return {
    post: normalize(updated),
    previousLikes: previous,
    newLikes: next,
    delta: next - previous,
    mode,
    amount: Math.abs(next - previous),
    genuineLikes: genuine,
    adminLikes: nextAdminLikes,
    roomKey: post.roomKey,
  };
};

const setRoomPostHidden = async (postId, hidden) => {
  const post = await prisma.roomPost.update({
    where: { id: String(postId) },
    data: { hidden: Boolean(hidden) },
  });
  return post ? normalize(post) : null;
};

const setRoomPostPinned = async (postId, pinned) => {
  const post = await prisma.roomPost.update({
    where: { id: String(postId) },
    data: { pinned: Boolean(pinned) },
  });
  return post ? normalize(post) : null;
};

// Edit only touches `text` and stamps `editedAt` — likes, comments, media,
// createdAt and ranking fields are never modified here.
const updateRoomPostText = async (postId, text) => {
  const post = await prisma.roomPost.update({
    where: { id: String(postId) },
    data: { text: String(text || ''), editedAt: new Date() },
  });
  return post ? normalize(post) : null;
};

const deleteRoomPost = async (postId) => {
  const post = await prisma.roomPost.findUnique({ where: { id: String(postId) } });
  if (!post) return null;
  await prisma.roomPost.delete({ where: { id: String(postId) } });
  return { id: post.id, roomKey: post.roomKey };
};

const getFeedVideoAd = () => {
  const mediaUrl = String(process.env.OCHI_FEED_AD_VIDEO_URL || '').trim();
  return {
    id: 'ochi-feed-video-ad',
    name: process.env.OCHI_FEED_AD_NAME || 'Ochi Community',
    title: process.env.OCHI_FEED_AD_TITLE || 'A new stage is waiting.',
    description: process.env.OCHI_FEED_AD_DESCRIPTION || 'Explore comedy, meet creators, and join the next Ochi Rooms challenge.',
    logoText: 'O',
    ctaText: process.env.OCHI_FEED_AD_CTA || 'Explore Ochi',
    ctaUrl: process.env.OCHI_FEED_AD_URL || '/rooms',
    mediaUrl,
  };
};

const clearRoomStore = async () => prisma.roomPost.deleteMany({});

// Winning-post helpers. The ContestWinner row is a frozen record: deleting a
// post must never remove it (the postId FK is ON DELETE SET NULL), but we still
// stamp when/who removed the post so the UI can show "Post removed".
const findWinningContestForPost = async (postId) => {
  if (!postId) return null;
  return prisma.contestWinner.findFirst({
    where: { postId: String(postId) },
    orderBy: { createdAt: 'desc' },
  });
};

const markContestWinnerPostDeleted = async (postId, deletedBy) => {
  if (!postId) return { count: 0 };
  // Capture ids first: the FK SET NULL clears postId when the post row goes.
  const winners = await prisma.contestWinner.findMany({
    where: { postId: String(postId) },
    select: { id: true },
  });
  if (!winners.length) return { count: 0 };
  await prisma.contestWinner.updateMany({
    where: { id: { in: winners.map((w) => w.id) } },
    data: { postDeletedAt: new Date(), postDeletedBy: String(deletedBy || '') },
  });
  return { count: winners.length, winnerIds: winners.map((w) => w.id) };
};

const setContestWinnerDisqualified = async (winnerId, { reason = '', by = '' } = {}) => {
  return prisma.contestWinner.update({
    where: { id: String(winnerId) },
    data: {
      disqualified: true,
      disqualifiedReason: String(reason || '').slice(0, 300),
      disqualifiedBy: String(by || ''),
    },
  });
};

const countRoomPostsSince = async (roomKey, since) => {
  const date = since instanceof Date ? since : new Date(since);
  if (Number.isNaN(date.getTime())) return 0;
  return prisma.roomPost.count({
    where: {
      roomKey: String(roomKey),
      hidden: false,
      createdAt: { gt: date },
      ...publicRoomPostWhere(),
    },
  });
};

module.exports = {
  listRoomPosts, createRoomPost, findRoomPost, findPublicRoomPost, findRoomPostRaw, isRoomPostHiddenByCutoff, toggleRoomLike, addRoomComment, getTopRoomPosts, getRoomAds, getFeedVideoAd, clearRoomStore,
  listRoomDefinitions, getRoomDefinition, isRoomAllowed, setRoomActive,
  listAdminRoomSummaries, listAdminRoomPosts, adjustRoomPostLikes, setRoomPostHidden, setRoomPostPinned, deleteRoomPost,
  updateRoomPostText,
  findWinningContestForPost, markContestWinnerPostDeleted, setContestWinnerDisqualified, countRoomPostsSince,
};
