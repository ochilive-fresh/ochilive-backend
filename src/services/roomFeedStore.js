const prisma = require('../db/prisma');
const { listRoomPosts } = require('./roomStore');
const { getWeekStart } = require('./contestWinnerStore');

const FEED_ROOM_KEYS = ['dark-humor', 'jokes'];
const ROOM_POSTS_PER_PAGE = 12;
const ROOM_POSTS_FETCH_LIMIT = 200;
const ROOM_MIX_MIN = 4;
const ROOM_MIX_MAX = 5;
const ROOM_MIX_TOP_RATIO = 0.6;
const SHOWN_IDS_LIMIT = 100;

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

const hashSeed = (value) => {
  let hash = 2166136261 >>> 0;
  const str = String(value);
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
};

const mulberry32 = (seed) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const seededShuffle = (list, seedKey) => {
  const rng = mulberry32(hashSeed(seedKey));
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
};

// Mostly the best posts (top of the canonical pool = most liked this week),
// some newer/older ones, all shuffled deterministically for this feed session.
const mixedRoomOrder = (candidates, seedKey) => {
  if (candidates.length <= 1) return candidates.slice();
  const topCount = Math.max(1, Math.ceil(candidates.length * ROOM_MIX_TOP_RATIO));
  const top = seededShuffle(candidates.slice(0, topCount), `${seedKey}:top`);
  const rest = seededShuffle(candidates.slice(topCount), `${seedKey}:rest`);
  const queue = [];
  let ti = 0;
  let ri = 0;
  let sinceRest = 0;
  while (ti < top.length || ri < rest.length) {
    if (ti < top.length && (sinceRest >= 3 || ri >= rest.length)) {
      queue.push(top[ti]);
      ti += 1;
      sinceRest = 0;
    } else if (ri < rest.length) {
      queue.push(rest[ri]);
      ri += 1;
      sinceRest += 1;
    } else {
      queue.push(top[ti]);
      ti += 1;
    }
  }
  return queue;
};

const normalizeRoomState = (roomState = {}) => ({
  seed: typeof roomState.seed === 'string' && roomState.seed ? roomState.seed : '',
  shown: {
    'dark-humor': Array.isArray(roomState.shown?.['dark-humor']) ? roomState.shown['dark-humor'].map(String) : [],
    jokes: Array.isArray(roomState.shown?.jokes) ? roomState.shown.jokes.map(String) : [],
  },
  since: Number.isFinite(Number(roomState.since)) ? Math.max(0, Number(roomState.since)) : 0,
  gap: Number.isFinite(Number(roomState.gap)) ? Number(roomState.gap) : 0,
  picks: Number.isFinite(Number(roomState.picks)) ? Math.max(0, Number(roomState.picks)) : 0,
  lastRoom: typeof roomState.lastRoom === 'string' ? roomState.lastRoom : '',
});

const roomCandidates = (list, seenIds, shownIds, excludeIds, seedKey) => {
  const blocked = new Set([...(shownIds || []), ...excludeIds].map(String));
  const candidates = (list || []).filter((post) => !blocked.has(String(post.id)));
  const unseen = candidates.filter((post) => !seenIds.has(String(post.id)));
  return mixedRoomOrder(unseen.length ? unseen : candidates, seedKey);
};

const hasMoreRoomPosts = (pool, seenIds, roomState = {}) => {
  const state = normalizeRoomState(roomState);
  return FEED_ROOM_KEYS.some((key) => roomCandidates(
    pool?.[key] || [], seenIds, state.shown[key], new Set(), `${state.seed}:${key}`,
  ).length > 0);
};

const mergeRoomPosts = ({ items, pool, seenIds, roomState = {}, excludeIds = new Set() }) => {
  const state = normalizeRoomState(roomState);
  const seed = state.seed || 'feed';
  const shown = {
    'dark-humor': new Set(state.shown['dark-humor']),
    jokes: new Set(state.shown.jokes),
  };
  const queues = {};
  FEED_ROOM_KEYS.forEach((key) => {
    queues[key] = roomCandidates(pool?.[key] || [], seenIds, state.shown[key], excludeIds, `${seed}:${key}`);
  });

  const placed = [];
  let since = state.since;
  let gap = state.gap || ROOM_MIX_MIN;
  let picks = state.picks;
  let lastRoom = state.lastRoom;

  const nextRoomPost = () => {
    if (placed.length >= ROOM_POSTS_PER_PAGE) return null;
    const available = FEED_ROOM_KEYS.filter((key) => queues[key]?.length);
    if (!available.length) return null;
    let key;
    if (available.length === 1) {
      key = available[0];
    } else {
      const alternatives = available.filter((roomKey) => roomKey !== lastRoom);
      const choices = alternatives.length ? alternatives : available;
      const roll = mulberry32(hashSeed(`${seed}:room:${picks}`))();
      key = choices[Math.floor(roll * choices.length) % choices.length];
    }
    const post = queues[key].shift();
    shown[key].add(String(post.id));
    lastRoom = key;
    picks += 1;
    return { key, post };
  };

  const nextGap = () => ROOM_MIX_MIN + Math.floor(
    mulberry32(hashSeed(`${seed}:gap:${picks}`))() * (ROOM_MIX_MAX - ROOM_MIX_MIN + 1),
  );

  const merged = [];
  // Sparse pages (fewer regular posts than one mix gap) would otherwise
  // strand every room post behind the gap counter, leaving feeds that only
  // have a handful of media posts looking empty. On those pages each regular
  // post is followed by a room post until the per-page cap is reached.
  const sparsePage = items.length > 0 && items.length < ROOM_MIX_MIN;
  for (const item of items) {
    merged.push(item);
    since += 1;
    if (since >= (sparsePage ? 1 : gap)) {
      const pick = nextRoomPost();
      if (pick) {
        merged.push(pick.post);
        placed.push(pick);
        since = 0;
        gap = nextGap();
      }
    }
  }

  // No regular posts on this page: emit room posts on their own instead of
  // dumping leftovers after a partial page.
  if (!items.length) {
    let pick = nextRoomPost();
    while (pick) {
      merged.push(pick.post);
      placed.push(pick);
      pick = nextRoomPost();
    }
  }

  return {
    items: merged,
    room: {
      seed,
      shown: {
        'dark-humor': [...shown['dark-humor']].slice(-SHOWN_IDS_LIMIT),
        jokes: [...shown.jokes].slice(-SHOWN_IDS_LIMIT),
      },
      since,
      gap,
      picks,
      lastRoom,
    },
  };
};

module.exports = {
  FEED_ROOM_KEYS,
  ROOM_MIX_MIN,
  ROOM_MIX_MAX,
  getRoomFeedPool,
  mergeRoomPosts,
  hasMoreRoomPosts,
  normalizeRoomState,
};
