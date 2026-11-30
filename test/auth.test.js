process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { registerUser, loginUser, checkUsernameAvailability } = require('../src/controllers/authController');
const { sendMessage } = require('../src/controllers/messageController');
const { createUser } = require('../src/services/userStore');
const { searchProfiles, rateProfile } = require('../src/controllers/profileController');
const { getVideoFeed } = require('../src/controllers/videoController');
const { createVideo, clearVideoStore } = require('../src/services/videoStore');

function createRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test('registerUser rejects weak passwords', async () => {
  const req = { body: { name: 'Test User', email: 'test@example.com', password: '123' } };
  const res = createRes();

  await registerUser(req, res);

  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /password/i);
});

test('registerUser rejects invalid email formats', async () => {
  const req = { body: { name: 'Test User', email: 'not-an-email', password: 'StrongPass123!' } };
  const res = createRes();

  await registerUser(req, res);

  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /email/i);
});

test('registerUser creates an account and returns a login session without email verification', async () => {
  const email = `signup-${Date.now()}@example.com`;
  const username = `signup_${Date.now()}`;
  const req = { body: { name: 'Signup User', email, username, password: 'StrongPass123!' } };
  const res = createRes();

  await registerUser(req, res);

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.user.email, email);
  assert.equal(res.body.user.username, username);
  assert.ok(res.body.token);

  const loginRes = createRes();
  await loginUser({ body: { identity: email, password: 'StrongPass123!' } }, loginRes);
  assert.equal(loginRes.statusCode, 200);
  assert.equal(loginRes.body.user.username, username);
});

test('sendMessage handles malformed text payloads without throwing', async () => {
  await createUser({
    id: 'message-sender-1',
    name: 'Message Sender',
    email: 'sender.message@example.com',
    username: 'message_sender',
    password: 'hashed-password',
    profilePictureUrl: '',
    bio: '',
    accountType: 'creator',
    followerIds: [],
    followingIds: [],
  });
  await createUser({
    id: 'message-receiver-1',
    name: 'Message Receiver',
    email: 'receiver.message@example.com',
    username: 'message_receiver',
    password: 'hashed-password',
    profilePictureUrl: '',
    bio: '',
    accountType: 'comedian',
    followerIds: [],
    followingIds: [],
  });

  const req = {
    user: { id: 'message-sender-1' },
    body: { receiverId: 'message-receiver-1', text: undefined },
  };
  const res = createRes();

  await sendMessage(req, res);

  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /required/i);
});

test('username availability rejects reserved names', async () => {
  const req = { query: { username: 'support' } };
  const res = createRes();

  await checkUsernameAvailability(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.available, false);
  assert.equal(res.body.reason, 'reserved');
});

test('username availability returns suggestions for a taken name', async () => {
  await createUser({
    id: 'availability-user-1',
    name: 'Taken User',
    email: 'taken.availability@example.com',
    username: 'taken_name',
    password: 'hashed-password',
    profilePictureUrl: '',
    bio: '',
    accountType: 'creator',
    followerIds: [],
    followingIds: [],
  });
  const req = { query: { username: 'taken_name' } };
  const res = createRes();

  await checkUsernameAvailability(req, res);

  assert.equal(res.body.available, false);
  assert.equal(res.body.reason, 'taken');
  assert.ok(res.body.suggestions.length > 0);
  assert.ok(!res.body.suggestions.includes('taken_name'));
});

test('searchProfiles returns users matching the query', async () => {
  await createUser({
    id: 'search-user-1',
    name: 'Alex Parker',
    email: 'alex.search@example.com',
    username: 'alex_parker',
    password: 'hashed-password',
    profilePictureUrl: '',
    bio: 'Standup comic and storyteller.',
    accountType: 'comedian',
    followerIds: ['viewer-1'],
    followingIds: [],
  });

  const req = { user: { id: 'viewer-1' }, query: { q: 'alex' } };
  const res = createRes();

  await searchProfiles(req, res);

  assert.equal(res.statusCode, 200);
  assert.ok(Array.isArray(res.body.results));
  assert.ok(res.body.results.some((user) => user.username === 'alex_parker'));
});

test('searchProfiles matches by username and name from the backend user store', async () => {
  await createUser({
    id: 'search-user-2',
    name: 'Ayomide Adeyemi',
    email: 'ayomide@example.com',
    username: 'ayo_mide',
    password: 'hashed-password',
    profilePictureUrl: '',
    bio: 'Comedy performer.',
    accountType: 'creator',
    followerIds: ['viewer-2'],
    followingIds: [],
  });

  const nameSearchReq = { user: { id: 'viewer-2' }, query: { q: 'ayomide' } };
  const nameSearchRes = createRes();
  await searchProfiles(nameSearchReq, nameSearchRes);

  assert.equal(nameSearchRes.statusCode, 200);
  assert.ok(nameSearchRes.body.results.some((user) => user.name === 'Ayomide Adeyemi'));

  const usernameSearchReq = { user: { id: 'viewer-2' }, query: { q: 'ayo' } };
  const usernameSearchRes = createRes();
  await searchProfiles(usernameSearchReq, usernameSearchRes);

  assert.equal(usernameSearchRes.statusCode, 200);
  assert.ok(usernameSearchRes.body.results.some((user) => user.username === 'ayo_mide'));
});

test('searchProfiles normalizes handles, names, and result ranking', async () => {
  await createUser({
    id: 'search-user-3',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    username: 'ada_lovelace',
    password: 'hashed-password',
    profilePictureUrl: '',
    bio: 'Creator.',
    accountType: 'creator',
    followerIds: [],
    followingIds: [],
  });

  const req = { user: { id: 'viewer-3' }, query: { q: '@ada_love' } };
  const res = createRes();

  await searchProfiles(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.results[0].username, 'ada_lovelace');
});

test('other users can rate comedian profiles and update the aggregate', async () => {
  await createUser({
    id: 'comedian-rating-target',
    name: 'Rating Comedian',
    email: 'rating.comedian@example.com',
    username: 'rating_comedian',
    password: 'hashed-password',
    accountType: 'comedian',
    comedyProfile: { completedAt: new Date(), level: 1, levelName: 'Rookie' },
    followerIds: [],
    followingIds: [],
  });

  const firstRes = createRes();
  await rateProfile({ params: { username: 'rating_comedian' }, user: { id: 'viewer-rating-1' }, body: { score: 5 } }, firstRes);
  assert.equal(firstRes.statusCode, 200);
  assert.equal(firstRes.body.rating, 5);
  assert.equal(firstRes.body.ratingCount, 1);

  const secondRes = createRes();
  await rateProfile({ params: { username: 'rating_comedian' }, user: { id: 'viewer-rating-2' }, body: { score: 3 } }, secondRes);
  assert.equal(secondRes.body.rating, 4);
  assert.equal(secondRes.body.ratingCount, 2);

  const selfRes = createRes();
  await rateProfile({ params: { username: 'rating_comedian' }, user: { id: 'comedian-rating-target' }, body: { score: 5 } }, selfRes);
  assert.equal(selfRes.statusCode, 400);
});

test('following feed in the in-memory fallback enforces visibility rules', async () => {
  await clearVideoStore();
  await createVideo({
    id: 'feed-public-video',
    creatorId: 'creator-feed-privacy',
    creatorName: 'Creator A',
    category: 'General',
    title: 'Public feed video',
    description: '',
    mediaUrl: 'https://example.com/public.mp4',
    thumbnailUrl: 'https://example.com/public.jpg',
    type: 'video',
    visibility: 'public',
    status: 'published',
    createdAt: new Date(),
  });
  await createVideo({
    id: 'feed-followers-video',
    creatorId: 'creator-feed-privacy',
    creatorName: 'Creator A',
    category: 'General',
    title: 'Followers feed video',
    description: '',
    mediaUrl: 'https://example.com/followers.mp4',
    thumbnailUrl: 'https://example.com/followers.jpg',
    type: 'video',
    visibility: 'followers',
    status: 'published',
    createdAt: new Date(),
  });
  await createVideo({
    id: 'feed-private-video',
    creatorId: 'creator-feed-privacy',
    creatorName: 'Creator A',
    category: 'General',
    title: 'Private feed video',
    description: '',
    mediaUrl: 'https://example.com/private.mp4',
    thumbnailUrl: 'https://example.com/private.jpg',
    type: 'video',
    visibility: 'private',
    status: 'published',
    createdAt: new Date(),
  });

  const req = {
    user: { id: 'viewer-feed-privacy', followingIds: ['creator-feed-privacy'] },
    query: { mode: 'following' },
  };
  const res = createRes();

  await getVideoFeed(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.length, 2);
  assert.ok(res.body.every((video) => video.visibility !== 'private'));
});

test('profile posts stay available in the in-memory fallback without MongoDB', async () => {
  const { uploadVideoPost } = require('../src/controllers/videoController');
  const { clearVideoStore } = require('../src/services/videoStore');
  const { getPosts } = require('../src/controllers/profileController');
  const { createUser } = require('../src/services/userStore');

  await clearVideoStore();
  await createUser({
    id: 'u_mem_1',
    name: 'Memory User',
    email: 'memory.user@example.com',
    username: 'memory_user',
    password: 'hashed-password',
    profilePictureUrl: '',
    bio: 'Memory user',
    accountType: 'creator',
    followerIds: [],
    followingIds: [],
  });

  const uploadReq = {
    user: { id: 'u_mem_1', name: 'Memory User', username: 'memory_user' },
    headers: { authorization: 'Bearer demo-token' },
    body: {
      title: 'Memory post',
      description: 'Stored without MongoDB',
      mediaUrl: '/uploads/memory-video.mp4',
      thumbnailUrl: '/uploads/memory-video.mp4',
      type: 'video',
      category: 'Comedy',
    },
  };
  const uploadRes = createRes();

  await uploadVideoPost(uploadReq, uploadRes);

  assert.equal(uploadRes.statusCode, 201);

  const req = { params: { username: 'memory_user' } };
  const res = createRes();
  await getPosts(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(Array.isArray(res.body), true);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0].title, 'Memory post');

  await clearVideoStore();
});

test('likes and comments work in the in-memory fallback without MongoDB', async () => {
  const { clearVideoStore, createVideo } = require('../src/services/videoStore');
  const { likeVideo, commentOnVideo } = require('../src/controllers/videoActionsController');

  await clearVideoStore();
  const created = await createVideo({
    id: 'video_memory_1',
    creatorId: 'u_mem_2',
    creatorName: 'Tester',
    title: 'Memory social post',
    description: 'A social test',
    mediaUrl: '/uploads/test.mp4',
    thumbnailUrl: '/uploads/test.mp4',
    category: 'Comedy',
    type: 'video',
    likes: 0,
    likedBy: [],
    comments: 0,
    commentThread: [],
    status: 'published',
    createdAt: new Date(),
  });

  const likeReq = { params: { id: created.id }, user: { id: 'viewer_1' } };
  const likeRes = createRes();
  await likeVideo(likeReq, likeRes);

  assert.equal(likeRes.statusCode, 200);
  assert.equal(likeRes.body.liked, true);
  assert.equal(likeRes.body.likes, 1);

  const commentReq = {
    params: { id: created.id },
    user: { id: 'viewer_2', name: 'Jane', username: 'jane' },
    body: { comment: 'This is funny' },
  };
  const commentRes = createRes();
  await commentOnVideo(commentReq, commentRes);

  assert.equal(commentRes.statusCode, 201);
  assert.equal(commentRes.body.video.comments, 1);
  assert.equal(commentRes.body.comment.text, 'This is funny');

  await clearVideoStore();
});

test('sendOtpEmail uses SMTP when configured', async () => {
  const originalLoad = Module._load;
  const originalHost = process.env.SMTP_HOST;
  const originalPort = process.env.SMTP_PORT;
  const originalSecure = process.env.SMTP_SECURE;
  const originalUser = process.env.SMTP_USER;
  const originalPass = process.env.SMTP_PASS;
  const originalFrom = process.env.SMTP_FROM;
  const originalAllowRealEmail = process.env.SMTP_ALLOW_REAL_EMAIL;

  process.env.SMTP_HOST = 'smtp.example.com';
  process.env.SMTP_PORT = '465';
  process.env.SMTP_SECURE = 'true';
  process.env.SMTP_USER = 'test@example.com';
  process.env.SMTP_PASS = 'test-password';
  process.env.SMTP_FROM = 'from@example.com';
  process.env.SMTP_ALLOW_REAL_EMAIL = 'true';

  let sendWasCalled = false;

  Module._load = function (request, parent, isMain) {
    if (request === 'nodemailer') {
      return {
        createTransport(config) {
          assert.equal(config.host, 'smtp.example.com');
          return {
            sendMail: async (msg) => {
              sendWasCalled = true;
              assert.equal(msg.from, 'from@example.com');
              assert.match(msg.text, /123456/);
              return { messageId: '1' };
            },
          };
        },
      };
    }

    return originalLoad.apply(this, arguments);
  };

  delete require.cache[require.resolve('../src/services/emailService')];
  const { sendOtpEmail } = require('../src/services/emailService');

  try {
    const result = await sendOtpEmail('test@example.com', '123456');
    assert.equal(result.mode, 'smtp');
    assert.equal(sendWasCalled, true);
  } finally {
    Module._load = originalLoad;
    if (originalHost === undefined) {
      delete process.env.SMTP_HOST;
    } else {
      process.env.SMTP_HOST = originalHost;
    }
    if (originalPort === undefined) {
      delete process.env.SMTP_PORT;
    } else {
      process.env.SMTP_PORT = originalPort;
    }
    if (originalSecure === undefined) {
      delete process.env.SMTP_SECURE;
    } else {
      process.env.SMTP_SECURE = originalSecure;
    }
    if (originalUser === undefined) {
      delete process.env.SMTP_USER;
    } else {
      process.env.SMTP_USER = originalUser;
    }
    if (originalPass === undefined) {
      delete process.env.SMTP_PASS;
    } else {
      process.env.SMTP_PASS = originalPass;
    }
    if (originalFrom === undefined) {
      delete process.env.SMTP_FROM;
    } else {
      process.env.SMTP_FROM = originalFrom;
    }
    if (originalAllowRealEmail === undefined) {
      delete process.env.SMTP_ALLOW_REAL_EMAIL;
    } else {
      process.env.SMTP_ALLOW_REAL_EMAIL = originalAllowRealEmail;
    }
    delete require.cache[require.resolve('../src/services/emailService')];
  }
});
