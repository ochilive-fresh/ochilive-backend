const prisma = require('../db/prisma');
const { createNotification } = require('./notificationStore');
const { findPublicRoomPost, isRoomPostHiddenByCutoff } = require('./roomStore');
const { publicPostWhere } = require('../utils/deadMedia');

const ROOM_KEYS = ['dark-humor', 'jokes'];
const ROOM_LABELS = { 'dark-humor': 'Dark Humor', jokes: 'Jokes' };
const DEFAULT_PRIZE = 7;

const getWeekStart = (value) => {
  const start = new Date(value);
  start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  start.setUTCHours(0, 0, 0, 0);
  return start;
};

const weekEndFor = (weekStart) => {
  const end = new Date(weekStart);
  end.setUTCDate(end.getUTCDate() + 7);
  return end;
};

const roomLabel = (room) => ROOM_LABELS[room] || room;

const formatPrize = (amount) => `$${Number.isInteger(amount) ? amount : Number(amount).toFixed(2)}`;

const effectiveLikes = (post) => Math.max(0, Number(post.likes || 0) + Number(post.adminLikes || 0));

const pickWinner = (posts) => posts
  .slice()
  .sort((left, right) => (
    effectiveLikes(right) - effectiveLikes(left)
    || new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime()
    || String(left.id).localeCompare(String(right.id))
  ))[0] || null;

const prizeForWeek = async (weekStart) => {
  const round = await prisma.roomContestRound.findUnique({ where: { startAt: weekStart } });
  const amount = Number(round?.prizeAmount);
  return Number.isFinite(amount) && amount > 0 ? amount : DEFAULT_PRIZE;
};

const notifyWinner = async (winner) => {
  const label = roomLabel(winner.room);
  const prize = formatPrize(winner.prizeAmount);
  await createNotification({
    recipientId: winner.userId,
    actorId: 'ochi-system',
    actorName: 'Ochi',
    actorUsername: 'ochilive',
    type: 'contest-win',
    roomKey: winner.room,
    roomPostId: winner.postId,
    videoTitle: `${label} weekly winner`,
    comment: `You won this week's ${label} contest! ${prize} is yours.`,
  });
};

const runContestWinnerJob = async (now = new Date()) => {
  const results = { processed: 0, created: 0, skipped: 0, errors: [] };
  const currentWeekStart = getWeekStart(now);

  for (const room of ROOM_KEYS) {
    const posts = await prisma.roomPost.findMany({
      where: {
        roomKey: room,
        hidden: false,
        ...publicPostWhere({
          mediaFields: ['mediaUrl', 'thumbnailUrl'],
          nullableFields: [],
          mediaTypeField: 'mediaType',
        }),
      },
      orderBy: { createdAt: 'asc' },
    });

    const weekStarts = [...new Set(
      posts
        .map((post) => getWeekStart(post.createdAt).getTime())
        .filter((time) => time < currentWeekStart.getTime()),
    )].sort((left, right) => left - right);

    for (const startMs of weekStarts) {
      const weekStart = new Date(startMs);
      const weekEnd = weekEndFor(weekStart);
      results.processed += 1;

      const existing = await prisma.contestWinner.findUnique({
        where: { room_weekStart: { room, weekStart } },
      });
      if (existing) {
        results.skipped += 1;
        continue;
      }

      const weekPosts = posts.filter((post) => {
        const createdAt = new Date(post.createdAt);
        return createdAt >= weekStart && createdAt < weekEnd;
      });
      const winnerPost = pickWinner(weekPosts);
      if (!winnerPost) {
        results.skipped += 1;
        continue;
      }

      const prizeAmount = await prizeForWeek(weekStart);
      const prizeCurrency = 'USD';
      let winner;
      try {
        winner = await prisma.contestWinner.create({
        data: {
          room,
          weekStart,
          weekEnd,
          postId: winnerPost.id,
          userId: winnerPost.creatorId,
          userName: winnerPost.creatorName || '',
          userUsername: winnerPost.creatorUsername || '',
          userAvatar: winnerPost.creatorProfilePictureUrl || '',
          likesCount: effectiveLikes(winnerPost),
          prizeAmount,
          prizeCurrency,
          postText: winnerPost.text || '',
          postMediaUrl: winnerPost.mediaUrl || '',
          postThumbnailUrl: winnerPost.thumbnailUrl || '',
          postMediaType: winnerPost.mediaType || 'text',
        },
        });
      } catch (error) {
        if (error?.code === 'P2002') {
          results.skipped += 1;
          continue;
        }
        throw error;
      }
      results.created += 1;

      try {
        await notifyWinner(winner);
        await prisma.contestWinner.update({ where: { id: winner.id }, data: { notifiedAt: new Date() } });
      } catch (error) {
        results.errors.push({ room, weekStart: weekStart.toISOString(), message: error.message });
      }
    }
  }

  return results;
};

const serializeWinner = (winner, post, userExists, postHidden = false) => ({
  id: winner.id,
  room: winner.room,
  weekStart: winner.weekStart.toISOString(),
  weekEnd: winner.weekEnd.toISOString(),
  prizeAmount: Number(winner.prizeAmount),
  prizeCurrency: winner.prizeCurrency || 'USD',
  likesCount: Number(winner.likesCount || 0),
  userId: userExists ? winner.userId : '',
  userName: winner.userName,
  userUsername: winner.userUsername,
  userAvatar: winner.userAvatar,
  userDeleted: !userExists,
  postDeleted: !post && !postHidden,
  postHidden,
  postText: postHidden ? '' : (winner.postText || ''),
  post: post ? {
    id: post.id,
    text: post.text || '',
    mediaUrl: post.mediaUrl || '',
    thumbnailUrl: post.thumbnailUrl || '',
    mediaType: post.mediaType || 'text',
    likes: Number(post.likes || 0),
  } : null,
  createdAt: winner.createdAt.toISOString(),
});

const getRoomWinners = async (roomKey, limit = 10) => {
  const winners = await prisma.contestWinner.findMany({
    // postId is nullable (ON DELETE SET NULL): a removed post must not hide the win.
    where: { room: String(roomKey), OR: [{ postId: { not: '' } }, { postId: null }] },
    orderBy: { weekStart: 'desc' },
    take: Math.min(Math.max(limit, 1), 50),
  });
  return Promise.all(winners.map(async (winner) => {
    const [post, user] = await Promise.all([
      winner.postId ? findPublicRoomPost(winner.postId).catch(() => null) : null,
      winner.userId ? prisma.user.findUnique({ where: { id: winner.userId }, select: { id: true } }).catch(() => null) : null,
    ]);
    const postHidden = !post && winner.postId
      ? await isRoomPostHiddenByCutoff(winner.postId).catch(() => false)
      : false;
    return serializeWinner(winner, post, Boolean(user), postHidden);
  }));
};

const getLatestRoomWinner = async (roomKey) => {
  const winners = await getRoomWinners(roomKey, 1);
  return winners[0] || null;
};

module.exports = {
  ROOM_KEYS,
  getWeekStart,
  runContestWinnerJob,
  getRoomWinners,
  getLatestRoomWinner,
};
