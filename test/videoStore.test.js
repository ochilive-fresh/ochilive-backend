process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const prisma = require('../src/db/prisma');
const {
  createVideo,
  updateLikeState,
  findVideoById,
  clearVideoStore,
} = require('../src/services/videoStore');
const videoActionsController = require('../src/controllers/videoActionsController');
const { getVideoById, getVideoFeed } = require('../src/controllers/videoController');
const profileController = require('../src/controllers/profileController');
const { createUser, findById, findPayoutDetailsById } = require('../src/services/userStore');
const optionalAuth = require('../src/middleware/optionalAuthGuard');
const { loginUser } = require('../src/controllers/authController');
const roomController = require('../src/controllers/roomController');
const { clearRoomStore, createRoomPost, listRoomPosts, toggleRoomLike } = require('../src/services/roomStore');
const { getRoomContestData, clearRoomContestStore } = require('../src/services/roomContestStore');
const { calculatePrizeAmount, savePayoutRecipient, refreshPrizeTransfer } = require('../src/services/roomPayoutStore');
const { createToken } = require('../src/utils/auth');

const makeResponse = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

test('rooms enforce jokes media rules and support likes and comments', async () => {
  await clearRoomStore();
  const user = { id: 'room-user', name: 'Room Creator', username: 'room_creator', profilePictureUrl: '' };

  const rejected = makeResponse();
  await roomController.createPost({
    params: { roomKey: 'jokes' },
    body: { text: 'A video joke', mediaType: 'video', mediaUrl: 'https://example.com/joke.mp4' },
    user,
  }, rejected);
  assert.equal(rejected.statusCode, 400);

  const created = makeResponse();
  await roomController.createPost({
    params: { roomKey: 'jokes' },
    body: { text: 'A short joke', mediaType: 'text' },
    user,
  }, created);
  assert.equal(created.statusCode, 201);
  const postId = created.body.post.id;

  const liked = makeResponse();
  await roomController.likePost({ params: { postId }, user }, liked);
  assert.equal(liked.body.post.likes, 1);

  const commented = makeResponse();
  await roomController.commentPost({ params: { postId }, body: { text: 'This is funny.' }, user }, commented);
  assert.equal(commented.body.post.comments.length, 1);

  const feed = makeResponse();
  await roomController.getRoomPosts({ params: { roomKey: 'jokes' } }, feed);
  assert.equal(feed.body.posts.length, 1);
  assert.equal(feed.body.posts[0].likes, 1);
  await clearRoomStore();
});

test('weekly Rooms contest archives posts and records the most-liked cross-room winner', async () => {
  await clearRoomStore();
  await clearRoomContestStore();
  const postPayload = (roomKey, creatorId, creatorName) => ({
    roomKey,
    creatorId,
    creatorName,
    creatorUsername: creatorId,
    creatorProfilePictureUrl: '',
    text: `${creatorName} post`,
    mediaType: 'text',
  });
  const darkPost = await createRoomPost(postPayload('dark-humor', 'contest-user-1', 'Dark Winner'));
  const jokePost = await createRoomPost(postPayload('jokes', 'contest-user-2', 'Jokes Winner'));
  await createRoomPost(postPayload('jokes', 'contest-user-3', 'Another Creator'));
  await toggleRoomLike(darkPost.id, 'viewer-1');
  await toggleRoomLike(jokePost.id, 'viewer-1');
  await toggleRoomLike(jokePost.id, 'viewer-2');

  const current = await getRoomContestData();
  assert.equal(current.contest.status, 'active');
  assert.equal(current.contest.prizeAmount, 7);
  assert.equal(current.contest.prizeCurrency, 'USD');
  assert.equal(current.top.length, 3);
  assert.equal(current.top[0].id, jokePost.id);

  const nextWeek = await getRoomContestData(new Date(Date.now() + 8 * 24 * 60 * 60 * 1000));
  const completed = nextWeek.history.find((round) => round.startAt === current.contest.startAt);
  assert.equal(completed.status, 'complete');
  assert.equal(completed.winner.postId, jokePost.id);
  assert.equal(completed.winner.likes, 2);
  assert.equal(completed.payoutStatus, 'pending');

  await clearRoomStore();
  await clearRoomContestStore();
});

test('weekly contest likes close at the end of the round while comments remain available', async () => {
  await clearRoomStore();
  await clearRoomContestStore();
  const now = new Date();
  const start = new Date(now);
  start.setUTCDate(now.getUTCDate() - now.getUTCDay());
  start.setUTCHours(0, 0, 0, 0);
  const previousRoundPost = await createRoomPost({
    roomKey: 'dark-humor',
    creatorId: 'old-round-user',
    creatorName: 'Old Round Creator',
    text: 'Archived entry',
    mediaType: 'text',
    createdAt: new Date(start.getTime() - 1000),
  });
  const likeResponse = makeResponse();
  await roomController.likePost({ params: { postId: previousRoundPost.id }, user: { id: 'late-voter' } }, likeResponse);
  assert.equal(likeResponse.statusCode, 409);

  const commentResponse = makeResponse();
  await roomController.commentPost({
    params: { postId: previousRoundPost.id },
    body: { text: 'Still a good post.' },
    user: { id: 'commenter', name: 'Commenter' },
  }, commentResponse);
  assert.equal(commentResponse.statusCode, 200);
  assert.equal(commentResponse.body.post.comments.length, 1);
  await clearRoomStore();
  await clearRoomContestStore();
});

test('room history keeps older posts and feed ad endpoint returns configured video creative', async () => {
  await clearRoomStore();
  for (let index = 0; index < 105; index += 1) {
    await createRoomPost({
      roomKey: 'dark-humor',
      creatorId: `archive-user-${index}`,
      creatorName: `Creator ${index}`,
      text: `Archived post ${index}`,
      mediaType: 'text',
    });
  }
  assert.equal((await listRoomPosts('dark-humor')).length, 105);

  const previousUrl = process.env.OCHI_FEED_AD_VIDEO_URL;
  process.env.OCHI_FEED_AD_VIDEO_URL = 'https://ads.example.test/ochi.mp4';
  const response = makeResponse();
  roomController.getFeedAd({}, response);
  assert.equal(response.body.ad.mediaUrl, 'https://ads.example.test/ochi.mp4');
  if (previousUrl === undefined) delete process.env.OCHI_FEED_AD_VIDEO_URL;
  else process.env.OCHI_FEED_AD_VIDEO_URL = previousUrl;
  await clearRoomStore();
});

test('prize transfer amounts respect the chosen currency and configured conversion rate', () => {
  const previousRate = process.env.USD_TO_NGN_RATE;
  assert.equal(calculatePrizeAmount('USD'), 700);
  process.env.USD_TO_NGN_RATE = '1500';
  assert.equal(calculatePrizeAmount('NGN'), 1050000);
  process.env.USD_TO_NGN_RATE = '';
  assert.throws(() => calculatePrizeAmount('NGN'), /USD_TO_NGN_RATE/);
  if (previousRate === undefined) delete process.env.USD_TO_NGN_RATE;
  else process.env.USD_TO_NGN_RATE = previousRate;
});

test('payout setup stores only a Paystack recipient token and masked account label', async () => {
  const suffix = Date.now().toString();
  const user = {
    id: `payout-${suffix}`,
    name: 'Payout Tester',
    email: `payout-${suffix}@example.com`,
    username: `payout_${suffix}`,
    password: 'private',
    followingIds: [],
    followerIds: [],
  };
  await createUser(user);
  const previousFetch = global.fetch;
  const previousSecret = process.env.PAYSTACK_SECRET_KEY;
  const previousRate = process.env.USD_TO_NGN_RATE;
  process.env.PAYSTACK_SECRET_KEY = 'test-secret';
  process.env.USD_TO_NGN_RATE = '1500';
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    const data = String(url).endsWith('/bank?currency=NGN&perPage=100')
      ? [{ name: 'Test Bank', code: '001' }]
      : String(url).endsWith('/transferrecipient')
        ? { recipient_code: 'RCP_test', details: { account_name: 'Payout Tester', bank_name: 'Test Bank' } }
        : {};
    return { ok: true, status: 200, json: async () => ({ status: true, data }) };
  };
  try {
    const payout = await savePayoutRecipient({
      userId: user.id,
      currency: 'NGN',
      bankCode: '001',
      bankName: 'Test Bank',
      accountNumber: '1234567890',
      name: 'Payout Tester',
    });
    const stored = await findPayoutDetailsById(user.id);
    const safeStored = await findById(user.id);
    assert.equal(payout.configured, true);
    assert.equal(payout.accountLast4, '7890');
    assert.equal(stored.payoutRecipientCode, 'RCP_test');
    assert.equal(stored.payoutAccountLast4, '7890');
    assert.equal(stored.payoutAccountNumber, undefined);
    assert.equal(safeStored.payoutRecipientCode, undefined);
    assert.equal(safeStored.payoutCurrency, undefined);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].options.method, 'POST');
  } finally {
    global.fetch = previousFetch;
    if (previousSecret === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = previousSecret;
    if (previousRate === undefined) delete process.env.USD_TO_NGN_RATE;
    else process.env.USD_TO_NGN_RATE = previousRate;
  }
});

test('completed prize is transferred to the winner in their selected supported currency', async () => {
  await clearRoomStore();
  await clearRoomContestStore();
  const suffix = Date.now().toString();
  const user = {
    id: `transfer-${suffix}`,
    name: 'Transfer Winner',
    email: `transfer-${suffix}@example.com`,
    username: `transfer_${suffix}`,
    password: 'private',
    followingIds: [],
    followerIds: [],
  };
  await createUser(user);
  const previousFetch = global.fetch;
  const previousSecret = process.env.PAYSTACK_SECRET_KEY;
  process.env.PAYSTACK_SECRET_KEY = 'test-secret';
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    const data = String(url).endsWith('/bank?currency=USD&perPage=100')
      ? [{ name: 'Test USD Bank', code: 'usd001' }]
      : String(url).endsWith('/transferrecipient')
        ? { recipient_code: 'RCP_winner', details: { account_name: 'Transfer Winner', bank_name: 'Test USD Bank' } }
        : String(url).endsWith('/transfer')
          ? { status: 'success', reference: 'test-reference' }
          : {};
    return { ok: true, status: 200, json: async () => ({ status: true, data }) };
  };
  try {
    await savePayoutRecipient({
      userId: user.id,
      currency: 'USD',
      bankCode: 'usd001',
      bankName: 'Test USD Bank',
      accountNumber: '1234567890',
      name: user.name,
    });
    await createRoomPost({
      roomKey: 'dark-humor',
      creatorId: user.id,
      creatorName: user.name,
      creatorUsername: user.username,
      text: 'Winning entry',
      mediaType: 'text',
      createdAt: new Date(),
    });
    const currentRound = await getRoomContestData();
    const nextWeek = await getRoomContestData(new Date(Date.now() + 8 * 24 * 60 * 60 * 1000));
    const completed = nextWeek.history.find((round) => round.startAt === currentRound.contest.startAt);
    const transfer = requests.find(({ url }) => url.endsWith('/transfer'));
    assert.ok(transfer);
    assert.equal(JSON.parse(transfer.options.body).amount, 700);
    assert.equal(JSON.parse(transfer.options.body).currency, 'USD');
    assert.equal(completed.payoutStatus, 'paid');
  } finally {
    global.fetch = previousFetch;
    if (previousSecret === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = previousSecret;
    await clearRoomStore();
    await clearRoomContestStore();
  }
});

test('Paystack prize transfers remain processing until provider verification', async () => {
  const previousFetch = global.fetch;
  const previousSecret = process.env.PAYSTACK_SECRET_KEY;
  process.env.PAYSTACK_SECRET_KEY = 'test-secret';
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ status: true, data: { status: 'success' } }) });
  try {
    const round = { id: 'round-verify-test', payoutStatus: 'processing', payoutReference: 'reference-verify-test' };
    const verified = await refreshPrizeTransfer(round);
    assert.equal(verified.payoutStatus, 'paid');
    assert.match(verified.payoutMessage, /confirmed/);
  } finally {
    global.fetch = previousFetch;
    if (previousSecret === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = previousSecret;
  }
});

test('first-visit welcome status is stored on the account', async () => {
  const suffix = Date.now().toString();
  const user = {
    id: `welcome-${suffix}`,
    name: 'Welcome Tester',
    email: `welcome-${suffix}@example.com`,
    username: `welcome_${suffix}`,
    password: 'private',
    followingIds: [],
    followerIds: [],
  };
  await createUser(user);
  const initial = makeResponse();
  await profileController.getWelcomeStatus({ user }, initial);
  assert.equal(initial.body.seen, false);

  const saved = makeResponse();
  await profileController.markWelcomeSeen({ user }, saved);
  assert.equal(saved.body.seen, true);

  const refreshed = makeResponse();
  await profileController.getWelcomeStatus({ user }, refreshed);
  assert.equal(refreshed.body.seen, true);
  assert.ok((await findById(user.id)).welcomeSeenAt);
});

test('video owners can delete posts and other users are forbidden', async () => {
  await clearVideoStore();
  const video = await createVideo({
    title: 'Owner delete test',
    mediaUrl: 'https://example.com/delete.mp4',
    creatorId: 'owner-1',
  });

  const forbiddenResponse = makeResponse();
  await videoActionsController.deleteVideoPost({
    params: { id: video.id },
    user: { id: 'other-user' },
  }, forbiddenResponse);
  assert.equal(forbiddenResponse.statusCode, 403);
  assert.equal((await findVideoById(video.id)).title, 'Owner delete test');

  const deletedResponse = makeResponse();
  await videoActionsController.deleteVideoPost({
    params: { id: video.id },
    user: { id: 'owner-1' },
  }, deletedResponse);
  assert.equal(deletedResponse.statusCode, 200);
  assert.equal(deletedResponse.body.deleted, true);
  assert.equal(await findVideoById(video.id), null);
  await clearVideoStore();
});

test('watch history persists completion and For You prioritizes unseen videos', async () => {
  await clearVideoStore();
  const suffix = Date.now().toString();
  const user = {
    id: `watcher-${suffix}`,
    name: 'Watch Tester',
    email: `watcher-${suffix}@example.com`,
    username: `watcher_${suffix}`,
    password: 'private',
    followingIds: [],
    followerIds: [],
  };
  await createUser(user);
  const watchedVideo = await createVideo({ title: 'Already watched', mediaUrl: 'https://example.com/watched.mp4' });
  const unseenVideo = await createVideo({ title: 'Not watched yet', mediaUrl: 'https://example.com/unseen.mp4' });

  const watchedResponse = makeResponse();
  await videoActionsController.recordVideoWatch({
    params: { id: watchedVideo.id },
    body: { completed: false },
    user,
  }, watchedResponse);
  assert.equal(watchedResponse.statusCode, 200);
  assert.equal(watchedResponse.body.watched, true);

  const completedResponse = makeResponse();
  await videoActionsController.recordVideoWatch({
    params: { id: watchedVideo.id },
    body: { completed: true },
    user,
  }, completedResponse);
  assert.equal(completedResponse.body.completed, true);

  const updatedUser = await findById(user.id);
  assert.deepEqual(updatedUser.watchedVideos, [watchedVideo.id]);
  assert.deepEqual(updatedUser.completedVideoIds, [watchedVideo.id]);
  assert.equal(updatedUser.lastViewedVideoId, watchedVideo.id);

  const feedResponse = makeResponse();
  await getVideoFeed({ query: { mode: 'for_you' }, user: updatedUser }, feedResponse);
  assert.deepEqual(feedResponse.body.map((video) => video.id), [unseenVideo.id]);

  await videoActionsController.recordVideoWatch({
    params: { id: unseenVideo.id },
    body: { completed: true },
    user,
  }, makeResponse());
  const exhaustedFeedResponse = makeResponse();
  await getVideoFeed({ query: { mode: 'for_you' }, user: await findById(user.id) }, exhaustedFeedResponse);
  assert.deepEqual(new Set(exhaustedFeedResponse.body.map((video) => video.id)), new Set([watchedVideo.id, unseenVideo.id]));
  assert.equal(exhaustedFeedResponse.body.every((video) => video.watched), true);

  await clearVideoStore();
});

test('For You feed falls back to newest-first posts when seen history fails', async () => {
  const suffix = Date.now().toString();
  const user = {
    id: `seen-fallback-${suffix}`,
    name: 'Seen Fallback Tester',
    email: `seen-fallback-${suffix}@example.com`,
    username: `seen_fallback_${suffix}`,
    password: 'private',
    followingIds: [],
    followerIds: [],
  };
  await createUser(user);
  const olderPost = await createVideo({
    title: 'Older post',
    mediaUrl: 'https://example.com/older.mp4',
    createdAt: new Date(Date.now() - 10_000),
  });
  const newerPost = await createVideo({
    title: 'Newer post',
    mediaUrl: 'https://example.com/newer.mp4',
    createdAt: new Date(),
  });
  const originalFindMany = prisma.seenPost.findMany;
  let seenQueries = 0;
  prisma.seenPost.findMany = async () => {
    seenQueries += 1;
    throw Object.assign(new Error('Forced seen history failure'), { code: 'P2021' });
  };

  try {
    const response = makeResponse();
    await getVideoFeed({ query: { mode: 'for_you' }, user }, response);

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body.items.map((video) => video.id), [newerPost.id, olderPost.id]);
    assert.equal(response.body.items.every((video) => video.seen === false), true);
    assert.equal(seenQueries, 1);
  } finally {
    prisma.seenPost.findMany = originalFindMany;
    await prisma.video.deleteMany({ where: { id: { in: [olderPost.id, newerPost.id] } } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  }
});

test('For You cursor loads further posts and keeps watched videos in the feed', async () => {
  const suffix = Date.now().toString();
  const user = {
    id: `cursor-watcher-${suffix}`,
    name: 'Cursor Tester',
    email: `cursor-${suffix}@example.com`,
    username: `cursor_${suffix}`,
    password: 'private',
    followingIds: [],
    followerIds: [],
  };
  await createUser(user);
  const posts = [];
  try {
    for (let index = 0; index < 52; index += 1) {
      posts.push(await createVideo({
        title: `Cursor post ${index}`,
        mediaUrl: `https://example.com/cursor-${index}.mp4`,
        createdAt: new Date(Date.now() - index * 1000),
      }));
    }
    await videoActionsController.recordVideoWatch({
      params: { id: posts[0].id },
      body: { completed: true },
      user,
    }, makeResponse());

    const firstPage = makeResponse();
    await getVideoFeed({ query: { mode: 'for_you' }, user: await findById(user.id) }, firstPage);
    assert.equal(firstPage.body.items.length, 50);
    assert.equal(firstPage.body.items.some((video) => video.id === posts[0].id), true);

    const secondPage = makeResponse();
    await getVideoFeed({
      query: { mode: 'for_you', cursor: JSON.stringify(firstPage.body.nextCursor) },
      user: await findById(user.id),
    }, secondPage);
    assert.deepEqual(secondPage.body.items.map((video) => video.id), [posts[50].id, posts[51].id]);
    assert.equal(secondPage.body.nextCursor, null);
  } finally {
    if (posts.length) await prisma.video.deleteMany({ where: { id: { in: posts.map((post) => post.id) } } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  }
});

test('memory video likes can be added and removed without incorrect counts', async () => {
  await clearVideoStore();
  const video = await createVideo({ title: 'Like test', mediaUrl: 'https://example.com/video.mp4' });

  const liked = await updateLikeState(video.id, 'viewer-1');
  assert.equal(liked.liked, true);
  assert.equal(liked.likes, 1);

  const unliked = await updateLikeState(video.id, 'viewer-1');
  assert.equal(unliked.liked, false);
  assert.equal(unliked.likes, 0);

  await clearVideoStore();
});

test('comments are enabled by default and can be disabled per video', async () => {
  await clearVideoStore();
  const defaultVideo = await createVideo({ title: 'Default comments', mediaUrl: 'https://example.com/default.mp4' });
  const disabledVideo = await createVideo({
    title: 'Disabled comments',
    mediaUrl: 'https://example.com/disabled.mp4',
    allowComments: false,
  });

  assert.equal((await findVideoById(defaultVideo.id)).allowComments, true);
  assert.equal((await findVideoById(disabledVideo.id)).allowComments, false);

  await clearVideoStore();
});

test('comment endpoint stores replies against a parent and rejects disabled comments', async () => {
  await clearVideoStore();
  const video = await createVideo({ title: 'Thread test', mediaUrl: 'https://example.com/thread.mp4' });
  const rootResponse = makeResponse();

  await videoActionsController.commentOnVideo({
    params: { id: video.id },
    body: { comment: 'Root comment' },
    user: { id: 'viewer-1', name: 'Viewer' },
  }, rootResponse);

  assert.equal(rootResponse.statusCode, 201);
  const rootId = rootResponse.body.comment.commentId;
  const replyResponse = makeResponse();
  await videoActionsController.commentOnVideo({
    params: { id: video.id },
    body: { comment: 'A real reply', parentCommentId: rootId },
    user: { id: 'viewer-2', name: 'Another viewer' },
  }, replyResponse);

  assert.equal(replyResponse.statusCode, 201);
  assert.equal(replyResponse.body.comment.parentCommentId, rootId);
  assert.equal(replyResponse.body.video.comments, 2);

  const disabledVideo = await createVideo({
    title: 'No comments',
    mediaUrl: 'https://example.com/no-comments.mp4',
    allowComments: false,
  });
  const disabledResponse = makeResponse();
  await videoActionsController.commentOnVideo({
    params: { id: disabledVideo.id },
    body: { comment: 'Should not be accepted' },
    user: { id: 'viewer-1', name: 'Viewer' },
  }, disabledResponse);

  assert.equal(disabledResponse.statusCode, 403);
  await clearVideoStore();
});

test('like endpoint toggles state and keeps the count in sync', async () => {
  await clearVideoStore();
  const video = await createVideo({ title: 'Toggle test', mediaUrl: 'https://example.com/toggle.mp4' });
  const req = { params: { id: video.id }, user: { id: 'viewer-1', name: 'Viewer' } };
  const firstResponse = makeResponse();

  await videoActionsController.likeVideo(req, firstResponse);
  assert.equal(firstResponse.body.liked, true);
  assert.equal(firstResponse.body.likes, 1);

  const secondResponse = makeResponse();
  await videoActionsController.likeVideo(req, secondResponse);
  assert.equal(secondResponse.body.liked, false);
  assert.equal(secondResponse.body.likes, 0);
  await clearVideoStore();
});

test('video detail endpoint respects follower and private visibility', async () => {
  await clearVideoStore();
  const video = await createVideo({
    title: 'Private test',
    mediaUrl: 'https://example.com/private.mp4',
    creatorId: 'creator-1',
    visibility: 'private',
  });
  const response = makeResponse();

  await getVideoById({ params: { id: video.id }, user: { id: 'viewer-1', followingIds: [] } }, response);
  assert.equal(response.statusCode, 404);

  const ownerResponse = makeResponse();
  await getVideoById({ params: { id: video.id }, user: { id: 'creator-1', followingIds: [] } }, ownerResponse);
  assert.equal(ownerResponse.statusCode, 200);
  assert.equal(ownerResponse.body.id, video.id);
  await clearVideoStore();
});

test('For You and video details include a creator’s own followers-only posts without exposing them to strangers', async () => {
  await clearVideoStore();
  const creatorId = `visibility-owner-${Date.now()}`;
  const followerPost = await createVideo({
    creatorId,
    title: 'Owner followers post',
    mediaUrl: 'https://example.com/owner-followers.mp4',
    visibility: 'followers',
  });
  const otherFollowersPost = await createVideo({
    creatorId: `${creatorId}-other`,
    title: 'Another creator followers post',
    mediaUrl: 'https://example.com/other-followers.mp4',
    visibility: 'followers',
  });

  const feedResponse = makeResponse();
  await getVideoFeed({
    query: { mode: 'for_you' },
    user: { id: creatorId, followingIds: [] },
  }, feedResponse);
  assert.ok(feedResponse.body.some((video) => video.id === followerPost.id));
  assert.ok(!feedResponse.body.some((video) => video.id === otherFollowersPost.id));

  const ownerResponse = makeResponse();
  await getVideoById({ params: { id: followerPost.id }, user: { id: creatorId, followingIds: [] } }, ownerResponse);
  assert.equal(ownerResponse.statusCode, 200);

  const strangerResponse = makeResponse();
  await getVideoById({ params: { id: followerPost.id }, user: { id: `${creatorId}-stranger`, followingIds: [] } }, strangerResponse);
  assert.equal(strangerResponse.statusCode, 404);
  await clearVideoStore();
});

test('anonymous visitors can view public video details without receiving private identity fields', async () => {
  await clearVideoStore();
  const video = await createVideo({
    title: 'Public post',
    mediaUrl: 'https://example.com/public.mp4',
    creatorId: 'creator-public',
    visibility: 'public',
    likedBy: ['viewer-private-id'],
  });
  const response = makeResponse();

  await getVideoById({ params: { id: video.id } }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.id, video.id);
  assert.equal(response.body.liked, false);
  assert.equal(Object.hasOwn(response.body, 'likedBy'), false);
  await clearVideoStore();
});

test('anonymous profile reads expose only published public posts', async () => {
  await clearVideoStore();
  const suffix = Date.now().toString();
  const creator = {
    id: `public-creator-${suffix}`,
    name: 'Public Creator',
    email: `private-${suffix}@example.com`,
    username: `public_${suffix}`,
    password: 'not-returned',
    followerIds: [],
    followingIds: [],
  };
  await createUser(creator);
  await createVideo({ creatorId: creator.id, creatorName: creator.name, title: 'Public', mediaUrl: 'https://example.com/public.mp4', visibility: 'public', views: 10, likes: 3 });
  await createVideo({ creatorId: creator.id, creatorName: creator.name, title: 'Followers', mediaUrl: 'https://example.com/followers.mp4', visibility: 'followers' });
  await createVideo({ creatorId: creator.id, creatorName: creator.name, title: 'Private', mediaUrl: 'https://example.com/private.mp4', visibility: 'private' });
  await createVideo({ creatorId: creator.id, creatorName: creator.name, title: 'Queued', mediaUrl: 'https://example.com/queued.mp4', status: 'queued' });
  const profileResponse = makeResponse();

  await profileController.getProfile({ params: { username: creator.username } }, profileResponse);

  assert.equal(profileResponse.statusCode, 200);
  assert.equal(profileResponse.body.stats.posts, 1);
  assert.equal(Object.hasOwn(profileResponse.body.user, 'email'), false);
  assert.equal(Object.hasOwn(profileResponse.body.user, 'password'), false);

  const ownerProfileResponse = makeResponse();
  await profileController.getProfile({ params: { username: creator.username }, user: { id: creator.id, followingIds: [] } }, ownerProfileResponse);
  assert.equal(ownerProfileResponse.body.stats.views, 10);
  assert.equal(ownerProfileResponse.body.stats.likes, 3);

  const postsResponse = makeResponse();
  await profileController.getPosts({ params: { username: creator.username } }, postsResponse);
  assert.deepEqual(postsResponse.body.map((post) => post.title), ['Public']);
  await clearVideoStore();
});

test('profile relationship lists paginate and return only public user fields', async () => {
  const suffix = Date.now().toString();
  const firstUser = { id: `relationship-first-${suffix}`, name: 'First User', email: `first-${suffix}@example.com`, username: `first_${suffix}`, password: 'private' };
  const secondUser = { id: `relationship-second-${suffix}`, name: 'Second User', email: `second-${suffix}@example.com`, username: `second_${suffix}`, password: 'private' };
  const creator = {
    id: `relationship-creator-${suffix}`,
    name: 'Relationship Creator',
    email: `creator-${suffix}@example.com`,
    username: `creator_${suffix}`,
    password: 'private',
    followerIds: [firstUser.id, secondUser.id],
    followingIds: [],
  };
  await createUser(creator);
  await createUser(firstUser);
  await createUser(secondUser);

  const response = makeResponse();
  await profileController.getProfileRelationships({
    params: { username: creator.username, type: 'followers' },
    query: { page: '1', limit: '1' },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.users.length, 1);
  assert.equal(response.body.users[0].id, firstUser.id);
  assert.equal(response.body.hasMore, true);
  assert.equal(response.body.total, 2);
  assert.equal(Object.hasOwn(response.body.users[0], 'email'), false);
  assert.equal(Object.hasOwn(response.body.users[0], 'password'), false);
});

test('optional authentication falls back to anonymous reads for expired sessions and lookup failures', async () => {
  const feedPost = await createVideo({ title: 'Public feed post', mediaUrl: 'https://example.com/public.mp4' });
  const anonymousResponse = makeResponse();
  let anonymousNextCalled = false;
  optionalAuth({ headers: {} }, anonymousResponse, () => { anonymousNextCalled = true; });
  assert.equal(anonymousNextCalled, true);

  const expiredPayload = Buffer.from(JSON.stringify({ sub: 'expired-user', exp: Date.now() - 1 })).toString('base64url');
  const authSecret = process.env.AUTH_SECRET || 'ochi-live-development-secret';
  const expiredSignature = crypto.createHmac('sha256', authSecret).update(expiredPayload).digest('base64url');
  const expiredResponse = makeResponse();
  let expiredNextCalled = false;
  const expiredRequest = { headers: { authorization: `Bearer ${expiredPayload}.${expiredSignature}` }, query: { mode: 'for_you' } };
  optionalAuth(expiredRequest, expiredResponse, () => { expiredNextCalled = true; });
  assert.equal(expiredNextCalled, true);
  assert.equal(expiredResponse.statusCode, 200);
  const expiredFeedResponse = makeResponse();
  await getVideoFeed(expiredRequest, expiredFeedResponse);
  assert.equal(expiredFeedResponse.statusCode, 200);
  assert.ok(expiredFeedResponse.body.items.some((video) => video.id === feedPost.id));

  const originalFindUnique = prisma.user.findUnique;
  prisma.user.findUnique = async () => { throw new Error('Forced user lookup failure'); };
  try {
    const lookupResponse = makeResponse();
    let lookupNextCalled = false;
    const lookupRequest = { headers: { authorization: `Bearer ${createToken({ id: 'lookup-failure-user' })}` }, query: { mode: 'for_you' } };
    await optionalAuth(lookupRequest, lookupResponse, () => { lookupNextCalled = true; });
    assert.equal(lookupNextCalled, true);
    assert.equal(lookupResponse.statusCode, 200);
    const lookupFeedResponse = makeResponse();
    await getVideoFeed(lookupRequest, lookupFeedResponse);
    assert.equal(lookupFeedResponse.statusCode, 200);
    assert.ok(lookupFeedResponse.body.items.some((video) => video.id === feedPost.id));
  } finally {
    prisma.user.findUnique = originalFindUnique;
    await prisma.video.delete({ where: { id: feedPost.id } });
  }
});


