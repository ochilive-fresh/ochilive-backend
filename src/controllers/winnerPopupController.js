const prisma = require('../db/prisma');

const WIN_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

const serialize = (w) => ({
  id: w.id,
  room: w.room,
  roomLabel: w.room === 'jokes' ? 'Jokes' : 'Dark Humor',
  weekStart: w.weekStart,
  weekEnd: w.weekEnd,
  prizeAmount: w.prizeAmount,
  prizeCurrency: w.prizeCurrency,
  postId: w.postId || '',
  postDeleted: !w.postId,
  postText: w.postText || '',
  postMediaUrl: w.postMediaUrl || '',
  postThumbnailUrl: w.postThumbnailUrl || '',
  postMediaType: w.postMediaType || 'text',
  likesCount: w.likesCount || 0,
});

// GET /api/winners/mine — only the authenticated user's own uncelebrated wins.
const getMyWins = async (req, res) => {
  const userId = req.user.id;
  const cutoff = new Date(Date.now() - WIN_WINDOW_MS);
  // Silently mark wins older than 14 days as seen.
  await prisma.contestWinner.updateMany({
    where: { userId, celebratedAt: null, createdAt: { lt: cutoff } },
    data: { celebratedAt: new Date() },
  });
  const wins = await prisma.contestWinner.findMany({
    where: { userId, celebratedAt: null, createdAt: { gte: cutoff } },
    orderBy: { createdAt: 'asc' },
    take: 10,
  });
  res.json({ wins: wins.map(serialize) });
};

// POST /api/winners/:id/celebrate — only the winner themself can mark it seen.
const celebrateWin = async (req, res) => {
  const winner = await prisma.contestWinner.findUnique({ where: { id: req.params.id } });
  if (!winner || winner.userId !== req.user.id) {
    return res.status(404).json({ message: 'Win not found.' });
  }
  await prisma.contestWinner.update({
    where: { id: winner.id },
    data: { celebratedAt: winner.celebratedAt || new Date() },
  });
  res.json({ ok: true });
};

module.exports = { getMyWins, celebrateWin };
