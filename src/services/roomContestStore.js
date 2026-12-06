const prisma = require('../db/prisma');
const { listRoomPosts } = require('./roomStore');
const { getWeekStart, runContestWinnerJob } = require('./contestWinnerStore');
const { getPayoutProfile, requestPrizeTransfer, refreshPrizeTransfer } = require('./roomPayoutStore');

const comparePosts = (left, right) => (
  Number(right.likes || 0) - Number(left.likes || 0)
  || new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime()
  || String(left.id).localeCompare(String(right.id))
);

const roundId = (round) => round.id || round._id;

const normalizeRound = (round, now) => {
  const startAt = new Date(round.startAt);
  const endAt = new Date(round.endAt);
  const isActive = round.status === 'active' && endAt > now;
  return {
    id: roundId(round),
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    status: isActive ? 'active' : 'complete',
    remainingSeconds: isActive ? Math.max(0, Math.floor((endAt.getTime() - now.getTime()) / 1000)) : 0,
    prizeAmount: Number(round.prizeAmount || 7),
    prizeCurrency: round.prizeCurrency || 'USD',
    winner: round.winnerPostId ? {
      postId: round.winnerPostId,
      creatorId: round.winnerCreatorId,
      name: round.winnerName,
      roomKey: round.winnerRoomKey,
      likes: Number(round.winnerLikes || 0),
    } : null,
    payoutStatus: round.payoutStatus || (round.winnerPostId ? 'pending' : 'not-awarded'),
    completedAt: round.completedAt ? new Date(round.completedAt).toISOString() : null,
  };
};

const ensureRound = async (startAt, endAt) => {
  try {
    return await prisma.roomContestRound.upsert({
      where: { startAt },
      update: {},
      create: { startAt, endAt, status: 'active', prizeAmount: 7, prizeCurrency: 'USD' },
    });
  } catch (error) {
    if (error?.code === 'P2002') {
      return prisma.roomContestRound.findUnique({ where: { startAt } });
    }
    throw error;
  }
};

const completeRound = async (round, posts, endAt, now) => {
  if (round.status !== 'active' || endAt > now) return round;
  const weekPosts = posts.filter((post) => {
    const createdAt = new Date(post.createdAt);
    return createdAt >= new Date(round.startAt) && createdAt < endAt;
  });
  let winner = null;
  if (weekPosts.length) {
    // Winners are frozen per room in ContestWinner by runContestWinnerJob —
    // the round only mirrors the top room winner for payout/history display.
    const frozen = await prisma.contestWinner.findMany({ where: { weekStart: round.startAt } });
    if (!frozen.length) return round;
    const postById = new Map(weekPosts.map((post) => [post.id, post]));
    winner = frozen.slice().sort((left, right) => (
      Number(right.likesCount || 0) - Number(left.likesCount || 0)
      || new Date(postById.get(left.postId)?.createdAt || 0).getTime() - new Date(postById.get(right.postId)?.createdAt || 0).getTime()
      || String(left.postId).localeCompare(String(right.postId))
    ))[0];
  }
  const update = {
    status: 'complete',
    winnerPostId: winner?.postId || '',
    winnerCreatorId: winner?.userId || '',
    winnerName: winner?.userName || '',
    winnerRoomKey: winner?.room || '',
    winnerLikes: Number(winner?.likesCount || 0),
    payoutStatus: winner ? 'pending' : 'not-awarded',
    completedAt: now,
  };
  const { count } = await prisma.roomContestRound.updateMany({
    where: { id: roundId(round), status: 'active' },
    data: update,
  });
  if (count === 0) return round;
  return prisma.roomContestRound.findUnique({ where: { id: roundId(round) } });
};

const getRoomContestData = async (now = new Date()) => {
  const currentStart = getWeekStart(now);
  const currentEnd = new Date(currentStart);
  currentEnd.setUTCDate(currentEnd.getUTCDate() + 7);
  const [darkHumorPosts, jokePosts] = await Promise.all([
    listRoomPosts('dark-humor'),
    listRoomPosts('jokes'),
  ]);
  const posts = [...darkHumorPosts, ...jokePosts];
  const startsByTime = new Map([[currentStart.getTime(), currentStart]]);
  posts.forEach((post) => {
    const createdAt = new Date(post.createdAt);
    if (Number.isNaN(createdAt.getTime()) || createdAt > now) return;
    const start = getWeekStart(createdAt);
    startsByTime.set(start.getTime(), start);
  });

  const rounds = [];
  const roundStarts = [...startsByTime.values()].sort((left, right) => left - right);
  let winnersJobRan = false;
  for (const startAt of roundStarts) {
    const endAt = new Date(startAt);
    endAt.setUTCDate(endAt.getUTCDate() + 7);
    let round = await ensureRound(new Date(startAt), endAt);
    if (endAt <= now) {
      if (round.status === 'active' && !winnersJobRan) {
        winnersJobRan = true;
        try {
          await runContestWinnerJob(now);
        } catch (jobError) {
          console.warn('Contest winner job failed during round completion', jobError?.message || jobError);
        }
      }
      round = await completeRound(round, posts, endAt, now);
      try {
        if (round.winnerCreatorId && round.payoutStatus === 'pending' && !round.payoutReference && process.env.PAYSTACK_SECRET_KEY) {
          const payoutProfile = await getPayoutProfile(round.winnerCreatorId);
          if (payoutProfile?.configured && (payoutProfile.currency !== 'NGN' || Number(process.env.USD_TO_NGN_RATE) > 0)) {
            await requestPrizeTransfer(round, payoutProfile);
          }
        }
        round = await refreshPrizeTransfer(round);
      } catch (payoutError) {
        console.warn('Prize payout check failed for contest round', roundId(round), payoutError?.message || payoutError);
      }
    }
    rounds.push(normalizeRound(round, now));
  }

  const current = rounds.find((round) => round.startAt === currentStart.toISOString());
  return {
    contest: current,
    history: rounds.filter((round) => round.status === 'complete').reverse().slice(0, 12),
    top: posts
      .filter((post) => {
        const createdAt = new Date(post.createdAt);
        return createdAt >= currentStart && createdAt < currentEnd;
      })
      .sort(comparePosts)
      .slice(0, 20),
  };
};

const clearRoomContestStore = async () => prisma.roomContestRound.deleteMany({});

module.exports = { getRoomContestData, clearRoomContestStore };
