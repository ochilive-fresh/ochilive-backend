const prisma = require('../db/prisma');
const { findById } = require('../services/userStore');
const { findPublicRoomPost, isRoomPostHiddenByCutoff } = require('../services/roomStore');
const { CLAIM_WINDOW_DAYS, EXCLUDED_USERNAMES, isClaimEligibleUser } = require('../config/prizeClaims');

const MAX_RESUBMISSIONS = 1;

const roomLabel = (room) => (room === 'jokes' ? 'Jokes' : 'Dark Humor');

const serialize = (w, post, claim, prizeClaimAllowed, postHidden = false) => ({
  id: w.id,
  room: w.room,
  roomLabel: roomLabel(w.room),
  weekStart: w.weekStart,
  weekEnd: w.weekEnd,
  prizeAmount: Number(w.prizeAmount || 0),
  prizeCurrency: w.prizeCurrency || 'USD',
  postId: w.postId || '',
  postDeleted: !post && !postHidden,
  postHidden,
  postDeletedBy: w.postDeletedBy || '',
  disqualified: Boolean(w.disqualified),
  disqualifiedReason: w.disqualifiedReason || '',
  postText: postHidden ? '' : (w.postText || ''),
  postMediaUrl: postHidden ? '' : (w.postMediaUrl || ''),
  postThumbnailUrl: postHidden ? '' : (w.postThumbnailUrl || ''),
  postMediaType: w.postMediaType || 'text',
  likesCount: w.likesCount || 0,
  claim: claim ? { status: claim.status, resubmissionCount: Number(claim.resubmissionCount || 0) } : null,
  // Popup-worthy: not disqualified and no live claim blocking it.
  claimable: !w.disqualified && (!claim || (claim.status === 'rejected' && Number(claim.resubmissionCount || 0) < MAX_RESUBMISSIONS)),
  // Whether the Claim prize button should be offered (admins/seed users can
  // still see the celebration but cannot submit a claim).
  prizeClaimAllowed: Boolean(prizeClaimAllowed),
  inWindow: true,
});

// GET /api/winners/mine — the authenticated user's own wins inside the claim
// window. celebratedAt is kept for history but no longer gates visibility:
// the popup shows on every login until the win is claimed, expires or is
// disqualified. Dismissal is tracked client-side in sessionStorage.
const getMyWins = async (req, res) => {
  const userId = req.user.id;
  try {
    const user = await findById(userId);
    // Team/seed accounts never see wins. Admins still see the celebration for
    // real wins they earned, but prizeClaimAllowed stays false for them so no
    // claim button is offered (claim rules unchanged).
    const username = String(user?.username || '').trim().toLowerCase();
    if (EXCLUDED_USERNAMES.has(username)) return res.json({ wins: [] });
    const prizeClaimAllowed = isClaimEligibleUser(user);

    const cutoff = new Date(Date.now() - CLAIM_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const winners = await prisma.contestWinner.findMany({
      where: { userId: String(userId), createdAt: { gte: cutoff } },
      orderBy: { createdAt: 'asc' },
      take: 20,
    });
    if (!winners.length) return res.json({ wins: [] });

    const claims = await prisma.prizeClaim.findMany({
      where: { winnerId: { in: winners.map((w) => w.id) } },
    });
    const claimByWinner = new Map(claims.map((c) => [c.winnerId, c]));

    const wins = await Promise.all(winners.map(async (w) => {
      const post = w.postId ? await findPublicRoomPost(w.postId).catch(() => null) : null;
      const postHidden = !post && w.postId
        ? await isRoomPostHiddenByCutoff(w.postId).catch(() => false)
        : false;
      return serialize(w, post, claimByWinner.get(w.id) || null, prizeClaimAllowed, postHidden);
    }));

    return res.json({ wins });
  } catch (error) {
    console.error('My wins failed:', error.message);
    return res.status(500).json({ message: 'Unable to load your wins right now.' });
  }
};

// POST /api/winners/:id/celebrate — kept for backwards compatibility; the
// celebratedAt column is retained but no longer used to hide the popup.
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
