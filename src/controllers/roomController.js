const { listRoomPosts, createRoomPost, toggleRoomLike, addRoomComment, getRoomAds, getFeedVideoAd, findRoomPost, getTopRoomPosts } = require('../services/roomStore');
const { getRoomContestData } = require('../services/roomContestStore');
const { getRoomWinners, getLatestRoomWinner, runContestWinnerJob } = require('../services/contestWinnerStore');
const {
  listPayoutBanks, getPayoutProfile, savePayoutRecipient,
  processPendingWinnerPayouts, getPayoutServiceError,
} = require('../services/roomPayoutStore');

const validRooms = ['dark-humor', 'jokes'];

const getRooms = async (req, res) => {
  const contestData = await getRoomContestData();
  res.json({ rooms: [
    { key: 'dark-humor', label: 'Dark Humor', active: true, mediaTypes: ['text', 'photo', 'video'], avatar: '/room-assets/dark-humor.jpeg' },
    { key: 'jokes', label: 'Jokes', active: true, mediaTypes: ['text', 'photo'], avatar: '/room-assets/jokes.jpeg' },
    { key: 'open-mic', label: 'Open Mic', active: false },
    { key: 'story-battle', label: 'Story Battle', active: false },
  ], contest: { ...contestData.contest, prize: contestData.contest.prizeAmount, timezone: 'UTC' },
  history: contestData.history, top: contestData.top, ads: getRoomAds(), feedVideoAd: getFeedVideoAd() });
};

const getRoomPosts = async (req, res) => {
  const roomKey = String(req.params.roomKey);
  if (!validRooms.includes(roomKey)) return res.status(404).json({ message: 'Room not found.' });
  const [posts, contestData] = await Promise.all([listRoomPosts(roomKey), getRoomContestData()]);
  res.json({ roomKey, posts, ads: getRoomAds(), top: contestData.top, contest: contestData.contest, history: contestData.history });
};

const getRoomTop = async (req, res) => {
  const roomKey = String(req.params.roomKey);
  if (!validRooms.includes(roomKey)) return res.status(404).json({ message: 'Room not found.' });
  const { contest } = await getRoomContestData();
  const top = await getTopRoomPosts(roomKey, contest?.startAt, contest?.endAt);
  res.json({ roomKey, top });
};

const getRoomWinner = async (req, res) => {
  const roomKey = String(req.params.roomKey);
  if (!validRooms.includes(roomKey)) return res.status(404).json({ message: 'Room not found.' });
  const winner = await getLatestRoomWinner(roomKey);
  res.json({ winner });
};

const getRoomWinnerHistory = async (req, res) => {
  const roomKey = String(req.params.roomKey);
  if (!validRooms.includes(roomKey)) return res.status(404).json({ message: 'Room not found.' });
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
  if (!validRooms.includes(roomKey)) return res.status(404).json({ message: 'Room not found.' });
  const text = String(req.body.text || '').trim();
  const mediaType = String(req.body.mediaType || 'text');
  if (roomKey === 'jokes' && mediaType === 'video') return res.status(400).json({ message: 'Jokes rooms do not allow video posts.' });
  if (!text && !req.body.mediaUrl) return res.status(400).json({ message: 'Add text or media before posting.' });
  const post = await createRoomPost({
    roomKey, creatorId: req.user.id, creatorName: req.user.name,
    creatorUsername: req.user.username, creatorProfilePictureUrl: req.user.profilePictureUrl || '',
    text, mediaUrl: String(req.body.mediaUrl || ''), thumbnailUrl: String(req.body.thumbnailUrl || ''),
    mediaType: mediaType === 'photo' || mediaType === 'video' ? mediaType : 'text',
  });
  res.status(201).json({ post });
};

const likePost = async (req, res) => {
  const existing = await findRoomPost(req.params.postId);
  if (!existing) return res.status(404).json({ message: 'Post not found.' });
  const { contest } = await getRoomContestData();
  const createdAt = new Date(existing.createdAt);
  if (createdAt < new Date(contest.startAt) || createdAt >= new Date(contest.endAt)) {
    return res.status(409).json({ message: 'Voting for this weekly contest has closed. The post remains available to view and comment on.' });
  }
  const post = await toggleRoomLike(req.params.postId, req.user.id);
  if (!post) return res.status(404).json({ message: 'Post not found.' });
  res.json({ post, liked: post.likedBy.includes(req.user.id) });
};

const commentPost = async (req, res) => {
  const text = String(req.body.text || '').trim();
  if (!text) return res.status(400).json({ message: 'Enter a comment.' });
  const post = await addRoomComment(req.params.postId, {
    creatorId: req.user.id, creatorName: req.user.name,
    creatorUsername: req.user.username || '', creatorProfilePictureUrl: req.user.profilePictureUrl || '',
    text,
  });
  if (!post) return res.status(404).json({ message: 'Post not found.' });
  res.json({ post });
};

module.exports = {
  getRooms, getRoomPosts, getRoomTop, getRoomWinner, getRoomWinnerHistory, runWinnerJob, getFeedAd, getPayoutBanks, getPayoutSettings, savePayoutSettings,
  createPost, likePost, commentPost,
};
