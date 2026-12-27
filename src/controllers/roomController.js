const { listRoomPosts, createRoomPost, toggleRoomLike, addRoomComment, getRoomAds, getFeedVideoAd, findPublicRoomPost, getTopRoomPosts, listRoomDefinitions, getRoomDefinition, isRoomAllowed, deleteRoomPost, findWinningContestForPost, markContestWinnerPostDeleted, countRoomPostsSince, updateRoomPostText } = require('../services/roomStore');
const { listServingAds } = require('../services/adStore');
const { getRoomContestData } = require('../services/roomContestStore');
const { getRoomWinners, getLatestRoomWinner, runContestWinnerJob, getWeekStart } = require('../services/contestWinnerStore');
const {
  listPayoutBanks, getPayoutProfile, savePayoutRecipient,
  processPendingWinnerPayouts, getPayoutServiceError,
} = require('../services/roomPayoutStore');

const getRooms = async (req, res) => {
  const [contestData, definitions] = await Promise.all([getRoomContestData(), listRoomDefinitions()]);
  res.json({ rooms: definitions,
    contest: { ...contestData.contest, prize: contestData.contest.prizeAmount, timezone: 'UTC' },
  history: contestData.history, top: contestData.top, ads: getRoomAds(), feedVideoAd: getFeedVideoAd() });
};

const getRoomAdsFor = async (roomKey) => {
  try {
    const ads = await listServingAds('room', roomKey);
    return ads.length ? ads : getRoomAds();
  } catch {
    return getRoomAds();
  }
};

const getRoomPosts = async (req, res) => {
  const roomKey = String(req.params.roomKey);
  if (!(await isRoomAllowed(roomKey))) return res.status(404).json({ message: 'Room not found.' });
  const [posts, ads] = await Promise.all([listRoomPosts(roomKey), getRoomAdsFor(roomKey)]);
  res.json({ roomKey, posts, ads });
};

// GET /rooms/:roomKey/new-count?since=<ISO> — count of visible posts created
// after `since` (defaults to the last 7 days when missing/invalid).
const getRoomNewPostCount = async (req, res) => {
  const roomKey = String(req.params.roomKey);
  if (!(await isRoomAllowed(roomKey))) return res.status(404).json({ message: 'Room not found.' });
  const sinceParam = String(req.query.since || '');
  const parsed = sinceParam ? new Date(sinceParam) : null;
  const since = parsed && !Number.isNaN(parsed.getTime())
    ? parsed
    : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const count = await countRoomPostsSince(roomKey, since);
  res.json({ roomKey, count, since: since.toISOString() });
};

const getRoomTop = async (req, res) => {
  const roomKey = String(req.params.roomKey);
  if (!(await isRoomAllowed(roomKey))) return res.status(404).json({ message: 'Room not found.' });
  const now = new Date();
  const weekStart = getWeekStart(now);
  const weekEnd = new Date(weekStart);
  weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
  const top = await getTopRoomPosts(roomKey, weekStart.toISOString(), weekEnd.toISOString());
  res.json({ roomKey, top });
};

const getRoomWinner = async (req, res) => {
  const roomKey = String(req.params.roomKey);
  if (!(await isRoomAllowed(roomKey))) return res.status(404).json({ message: 'Room not found.' });
  const winner = await getLatestRoomWinner(roomKey);
  res.json({ winner });
};

const getRoomWinnerHistory = async (req, res) => {
  const roomKey = String(req.params.roomKey);
  if (!(await isRoomAllowed(roomKey))) return res.status(404).json({ message: 'Room not found.' });
  const winners = await getRoomWinners(roomKey, 12);
  res.json({ winners });
};

const runWinnerJob = async (req, res) => {
  const results = await runContestWinnerJob();
  res.json({ success: true, ...results });
};

const getFeedAd = (req, res) => res.json({ ad: getFeedVideoAd() });

const getPayoutBanks = async (req, res) => {
  try {
    const banks = await listPayoutBanks(req.query.currency);
    return res.json({ banks });
  } catch (error) {
    const failure = getPayoutServiceError(error);
    return res.status(failure.status).json({ message: failure.message });
  }
};

const getPayoutSettings = async (req, res) => {
  const payout = await getPayoutProfile(req.user.id);
  return res.json({
    payout: payout ? {
      currency: payout.currency,
      bankName: payout.bankName,
      accountName: payout.accountName,
      accountLast4: payout.accountLast4,
      configured: payout.configured,
    } : { currency: '', bankName: '', accountName: '', accountLast4: '', configured: false },
  });
};

const savePayoutSettings = async (req, res) => {
  try {
    const payout = await savePayoutRecipient({
      userId: req.user.id,
      name: req.body.name,
      accountNumber: req.body.accountNumber,
      bankCode: req.body.bankCode,
      bankName: req.body.bankName,
      currency: req.body.currency,
    });
    const transfers = await processPendingWinnerPayouts(req.user.id);
    return res.json({ payout, transfers });
  } catch (error) {
    const failure = getPayoutServiceError(error);
    return res.status(failure.status).json({ message: failure.message });
  }
};

const createPost = async (req, res) => {
  const roomKey = String(req.params.roomKey);
  if (!(await isRoomAllowed(roomKey))) return res.status(404).json({ message: 'Room not found.' });
  const text = String(req.body.text || '').trim();
  const mediaType = String(req.body.mediaType || 'text');
  if (roomKey === 'jokes' && mediaType === 'video') return res.status(400).json({ message: 'Jokes rooms do not allow video posts.' });
  if (!text && !req.body.mediaUrl) return res.status(400).json({ message: 'Add text or media before posting.' });
  const normalizedMediaType = mediaType === 'photo' || mediaType === 'video' ? mediaType : 'text';
  const definition = await getRoomDefinition(roomKey);
  const allowedTypes = Array.isArray(definition?.mediaTypes) ? definition.mediaTypes : [];
  if (allowedTypes.length && !allowedTypes.includes(normalizedMediaType)) {
    return res.status(400).json({ message: `This room does not allow ${normalizedMediaType} posts.` });
  }
  const post = await createRoomPost({
    roomKey, creatorId: req.user.id, creatorName: req.user.name,
    creatorUsername: req.user.username, creatorProfilePictureUrl: req.user.profilePictureUrl || '',
    text, mediaUrl: String(req.body.mediaUrl || ''), thumbnailUrl: String(req.body.thumbnailUrl || ''),
    mediaType: normalizedMediaType,
  });
  res.status(201).json({ post });
};

const likePost = async (req, res) => {
  const existing = await findPublicRoomPost(req.params.postId);
  if (!existing || existing.hidden) return res.status(404).json({ message: 'Post not found.' });
  const post = await toggleRoomLike(req.params.postId, req.user.id);
  if (!post) return res.status(404).json({ message: 'Post not found.' });
  res.json({ post, liked: post.likedBy.includes(req.user.id) });
};

const commentPost = async (req, res) => {
  const text = String(req.body.text || '').trim();
  if (!text) return res.status(400).json({ message: 'Enter a comment.' });
  const existing = await findPublicRoomPost(req.params.postId);
  if (!existing || existing.hidden) return res.status(404).json({ message: 'Post not found.' });
  const post = await addRoomComment(req.params.postId, {
    creatorId: req.user.id, creatorName: req.user.name,
    creatorUsername: req.user.username || '', creatorProfilePictureUrl: req.user.profilePictureUrl || '',
    text,
  });
  if (!post) return res.status(404).json({ message: 'Post not found.' });
  res.json({ post });
};

// PATCH /rooms/posts/:postId — the post's own creator only. Text-only edit;
// likes, comments, media, createdAt and contest standing are never touched.
// Any ContestWinner row for the post blocks editing entirely.
const updateOwnRoomPost = async (req, res) => {
  const post = await findPublicRoomPost(req.params.postId);
  if (!post) return res.status(404).json({ message: 'Post not found.' });
  if (String(post.creatorId) !== String(req.user.id)) {
    return res.status(403).json({ message: 'You can only edit your own posts.' });
  }
  if (await findWinningContestForPost(post.id)) {
    return res.status(409).json({
      code: 'WINNING_POST',
      message: "This post can't be edited because it was a contest winner.",
    });
  }
  const text = String(req.body?.text ?? '').trim();
  if (!text && !post.mediaUrl) {
    return res.status(400).json({ message: 'Post text cannot be empty.' });
  }
  const updated = await updateRoomPostText(post.id, text);
  if (!updated) return res.status(404).json({ message: 'Post not found.' });
  return res.json({ post: updated });
};

// DELETE /rooms/posts/:postId — the post's own creator only. If the post is a
// contest winner, the first call returns 409 so the client can warn; resubmit
// with { confirmWinning: true } to proceed. The win itself is never removed —
// only stamped postDeletedAt/postDeletedBy='owner'.
const deleteOwnRoomPost = async (req, res) => {
  const post = await findPublicRoomPost(req.params.postId);
  if (!post) return res.status(404).json({ message: 'Post not found.' });
  if (String(post.creatorId) !== String(req.user.id)) {
    return res.status(403).json({ message: 'You can only delete your own posts.' });
  }
  const winningWin = await findWinningContestForPost(post.id);
  if (winningWin && req.body?.confirmWinning !== true) {
    return res.status(409).json({
      code: 'WINNING_POST',
      message: 'This post is a contest winner. Deleting it will not cancel the prize.',
      win: {
        id: winningWin.id,
        room: winningWin.room,
        weekStart: winningWin.weekStart,
        weekEnd: winningWin.weekEnd,
        prizeAmount: Number(winningWin.prizeAmount || 0),
      },
    });
  }
  if (winningWin) {
    await markContestWinnerPostDeleted(post.id, 'owner');
  }
  const removed = await deleteRoomPost(post.id);
  if (!removed) return res.status(404).json({ message: 'Post not found.' });
  return res.json({ success: true, wasWinningPost: Boolean(winningWin) });
};

module.exports = {
  getRooms, getRoomPosts, getRoomNewPostCount, getRoomTop, getRoomWinner, getRoomWinnerHistory, runWinnerJob, getFeedAd, getPayoutBanks, getPayoutSettings, savePayoutSettings,
  createPost, likePost, commentPost, updateOwnRoomPost, deleteOwnRoomPost,
};
