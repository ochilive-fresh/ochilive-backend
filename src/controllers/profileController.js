const prisma = require('../db/prisma');
const { findById, findByUsername, findManyByIds, searchUsers, updateById, updateRelationships, usernameExists } = require('../services/userStore');
const { getUsernameValidation, normalizeUsername } = require('../utils/usernamePolicy');
const { createNotification } = require('../services/notificationStore');
const { getComedianAccess } = require('../config/comedianLevels');
const { summarizeRatings, upsertRating } = require('../services/ratingStore');
const { publicPostWhere } = require('../utils/deadMedia');
const { getMediaProvider } = require('../utils/mediaProvider');
const r2 = require('../services/r2Service');

const getWelcomeStatus = async (req, res) => {
  const user = await findById(req.user.id);
  if (!user) return res.status(404).json({ message: 'Account not found.' });
  return res.json({ seen: Boolean(user.welcomeSeenAt) });
};

const markWelcomeSeen = async (req, res) => {
  const user = await updateById(req.user.id, { welcomeSeenAt: new Date() });
  if (!user) return res.status(404).json({ message: 'Account not found.' });
  return res.json({ seen: true });
};

const displayedFollowers = (user) => Math.max(
  0,
  (Array.isArray(user?.followerIds) ? user.followerIds.length : 0) + (Number(user?.followerBoost) || 0),
);

const publicUser = (user) => ({
  id: user.id,
  name: user.name,
  username: user.username,
  bio: user.bio || '',
  profilePictureUrl: user.profilePictureUrl || '',
  accountType: user.accountType || 'creator',
  comedyProfile: user.accountType === 'comedian' ? {
    ...(user.comedyProfile || {}),
    ...getComedianAccess(user.comedyProfile),
  } : null,
});

const profilePayload = (user, viewerId) => ({
  user: publicUser(user),
  stats: {
    followers: displayedFollowers(user),
    following: Array.isArray(user.followingIds) ? user.followingIds.length : 0,
  },
  relationship: {
    isOwnProfile: user.id === viewerId,
    isFollowing: Array.isArray(user.followerIds) && user.followerIds.includes(viewerId),
    isFollowedBy: Array.isArray(user.followingIds) && user.followingIds.includes(viewerId),
    isMutual: Array.isArray(user.followerIds) && Array.isArray(user.followingIds) && user.followerIds.includes(viewerId) && user.followingIds.includes(viewerId),
  },
});

const getProfile = async (req, res) => {
  const username = req.params.username || req.user?.username;
  const user = await findByUsername(username) || await findById(username);
  if (!user) return res.status(404).json({ message: 'Profile not found.' });
  const viewerId = String(req.user?.id || '');
  const isOwnProfile = viewerId === String(user.id);
  const canSeeFollowersPosts = isOwnProfile || (Array.isArray(req.user?.followingIds) && req.user.followingIds.map(String).includes(String(user.id)));
  const payload = profilePayload(user, viewerId);

  const visibility = canSeeFollowersPosts ? ['public', 'followers'] : ['public'];
  if (isOwnProfile) visibility.push('private');
  const statuses = isOwnProfile ? ['published', 'queued'] : ['published'];
  const statsWhere = {
    creatorId: user.id,
    status: { in: statuses },
    visibility: { in: visibility },
    ...publicPostWhere(),
  };

  payload.stats.posts = await prisma.video.count({ where: statsWhere });
  if (isOwnProfile) {
    const insights = await prisma.video.aggregate({
      where: statsWhere,
      _sum: { views: true, likes: true },
    });
    payload.stats.views = Number(insights._sum?.views || 0);
    payload.stats.likes = Number(insights._sum?.likes || 0);
  }

  if (user.accountType === 'comedian') {
    payload.user.comedyProfile = { ...payload.user.comedyProfile, ...(await summarizeRatings(user.id)) };
  }
  return res.json(payload);
};

const getProfileRelationships = async (req, res) => {
  const target = await findByUsername(req.params.username);
  if (!target) return res.status(404).json({ message: 'Profile not found.' });
  const type = req.params.type;
  if (!['followers', 'following'].includes(type)) return res.status(400).json({ message: 'Relationship type must be followers or following.' });

  const page = Math.max(1, Number.parseInt(req.query?.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query?.limit, 10) || 24));
  const ids = Array.isArray(target[type === 'followers' ? 'followerIds' : 'followingIds'])
    ? target[type === 'followers' ? 'followerIds' : 'followingIds'].map(String)
    : [];
  const pageIds = ids.slice((page - 1) * limit, page * limit);
  const users = await findManyByIds(pageIds);
  const viewerFollowing = new Set((req.user?.followingIds || []).map(String));
  return res.json({
    users: users.map((user) => ({
      ...publicUser(user),
      isFollowing: viewerFollowing.has(String(user.id)),
    })),
    page,
    hasMore: page * limit < ids.length,
    total: ids.length,
  });
};

const rateProfile = async (req, res) => {
  const target = await findByUsername(req.params.username);
  const score = Number(req.body?.score);
  if (!target) return res.status(404).json({ message: 'Profile not found.' });
  if (target.accountType !== 'comedian') return res.status(400).json({ message: 'Only comedian profiles can be rated.' });
  if (target.id === req.user.id) return res.status(400).json({ message: 'You cannot rate your own profile.' });
  if (!Number.isInteger(score) || score < 1 || score > 5) return res.status(400).json({ message: 'Rating must be a whole number from 1 to 5.' });

  await upsertRating(target.id, req.user.id, score);
  const summary = await summarizeRatings(target.id);
  await updateById(target.id, { comedyProfile: { ...(target.comedyProfile || {}), ...summary } });
  return res.json({ rating: summary.rating, ratingCount: summary.ratingCount, message: 'Rating saved.' });
};

const updateProfile = async (req, res) => {
  const { name, username, bio, profilePictureUrl } = req.body || {};
  const updates = {};
  if (name !== undefined) {
    if (!name.trim()) return res.status(400).json({ message: 'Name cannot be empty.' });
    updates.name = name.trim();
  }
  if (username !== undefined) {
    const normalized = normalizeUsername(username);
    const validation = getUsernameValidation(normalized);
    if (!validation.valid) {
      if (validation.reason === 'reserved') return res.status(400).json({ message: 'That username is reserved by Ochi Live. Please choose another one.' });
      return res.status(400).json({ message: 'Username must be 3-24 characters using only letters, numbers, and underscores.' });
    }
    if (await usernameExists(normalized, req.user.id)) return res.status(409).json({ message: 'That username is already taken.' });
    updates.username = normalized;
  }
  if (bio !== undefined) updates.bio = String(bio).trim().slice(0, 160);
  if (profilePictureUrl !== undefined) updates.profilePictureUrl = String(profilePictureUrl).trim();
  try {
    const updated = await updateById(req.user.id, updates);
    if (!updated) return res.status(404).json({ message: 'Profile not found.' });
    return res.json(profilePayload(updated, req.user.id));
  } catch (error) {
    if (error.code === '11000' || error.code === 'P2002') return res.status(409).json({ message: 'That username is already taken.' });
    return res.status(500).json({ message: 'Unable to update profile.' });
  }
};

const updateProfilePicture = async (req, res) => {
  try {
    let picture = req.body?.profilePictureUrl;
    if (req.file?.buffer) {
      if (getMediaProvider() === 'r2') {
        const result = await r2.uploadBuffer({
          userId: req.user.id,
          resourceType: 'image',
          contentType: req.file.mimetype,
          fileName: req.file.originalname,
          buffer: req.file.buffer,
        });
        picture = result.publicUrl;
      } else {
        const { uploadBuffer } = require('../services/cloudinaryService');
        const result = await uploadBuffer(req.file.buffer, { resourceType: 'image', folder: 'ochi-live/profile-pictures' });
        picture = result.secure_url || result.url;
      }
    }
    if (!picture) return res.status(400).json({ message: 'A profile picture is required.' });
    const updated = await updateById(req.user.id, { profilePictureUrl: picture });
    if (!updated) return res.status(404).json({ message: 'Profile not found.' });
    return res.json(profilePayload(updated, req.user.id));
  } catch (error) {
    console.error('updateProfilePicture error:', error.message);
    return res.status(500).json({ message: 'Unable to update your profile picture.' });
  }
};

const completeComedyOnboarding = async (req, res) => {
  const { comedyStyle, experience, influences, motivation, audience } = req.body || {};
  const answers = { comedyStyle, experience, influences, motivation, audience };
  if (Object.values(answers).some((value) => !String(value || '').trim())) {
    return res.status(400).json({ message: 'Please answer every comedy onboarding question.' });
  }

  const updated = await updateById(req.user.id, {
    accountType: 'comedian',
    comedyProfile: {
      level: 1,
      levelName: 'Rookie',
      rating: null,
      ratingCount: 0,
      totalLiveMinutes: 0,
      monthlyLiveStreams: 0,
      completedLiveStreams: 0,
      ticketPublishingEnabled: false,
      pricingMode: 'free',
      comedyStyle: comedyStyle.trim(),
      experience: experience.trim(),
      influences: influences.trim(),
      motivation: motivation.trim(),
      audience: audience.trim(),
      completedAt: new Date(),
    },
  });
  if (!updated) return res.status(404).json({ message: 'Profile not found.' });
  return res.json({ ...profilePayload(updated, req.user.id), message: 'You are now a comedian on Ochi Live.' });
};

const followProfile = async (req, res) => {
  const target = await findByUsername(req.params.username);
  if (!target) return res.status(404).json({ message: 'Profile not found.' });
  if (target.id === req.user.id) return res.status(400).json({ message: 'You cannot follow yourself.' });
  const alreadyFollowing = Array.isArray(target.followerIds) && target.followerIds.includes(req.user.id);
  const targetFollowers = Array.from(new Set([...(target.followerIds || []), String(req.user.id)]));
  const viewerFollowing = Array.from(new Set([...(req.user.followingIds || []), String(target.id)]));
  const updated = await updateRelationships(target.id, { followerIds: targetFollowers });
  await updateRelationships(req.user.id, { followingIds: viewerFollowing });
  if (!alreadyFollowing) await createNotification({ recipientId: target.id, actorId: req.user.id, actorName: req.user.name, actorUsername: req.user.username, actorProfilePictureUrl: req.user.profilePictureUrl, type: 'follow' });
  return res.json({ ...profilePayload(updated, req.user.id), message: 'Profile followed.' });
};

const searchProfiles = async (req, res) => {
  const query = String(req.query?.q || '').trim();
  if (!query) return res.json({ query, results: [] });

  const users = await searchUsers(query, 12);
  const viewerId = req.user?.id;

  const results = (users || [])
    .filter((user) => user?.username && user?.id !== viewerId)
    .map((user) => {
      const isFollowing = Array.isArray(user.followerIds) && user.followerIds.includes(viewerId);
      const isFollowedBy = Array.isArray(user.followingIds) && user.followingIds.includes(viewerId);

      return {
        id: user.id,
        name: user.name,
        username: user.username,
        bio: user.bio || '',
        profilePictureUrl: user.profilePictureUrl || '',
        accountType: user.accountType || 'creator',
        isFollowing,
        isFollowedBy,
        isMutual: isFollowing && isFollowedBy,
        relationship: {
          isFollowing,
          isFollowedBy,
          isMutual: isFollowing && isFollowedBy,
        },
        stats: {
          followers: displayedFollowers(user),
          following: Array.isArray(user.followingIds) ? user.followingIds.length : 0,
        },
      };
    });

  return res.json({ query, results });
};

const unfollowProfile = async (req, res) => {
  const target = await findByUsername(req.params.username);
  if (!target) return res.status(404).json({ message: 'Profile not found.' });
  const targetFollowers = (target.followerIds || []).filter((id) => id !== req.user.id);
  const viewerFollowing = (req.user.followingIds || []).filter((id) => id !== target.id);
  const updated = await updateRelationships(target.id, { followerIds: targetFollowers });
  await updateRelationships(req.user.id, { followingIds: viewerFollowing });
  return res.json({ ...profilePayload(updated, req.user.id), message: 'Profile unfollowed.' });
};

const formatPost = (post) => ({
  id: post.id || post._id?.toString(),
  title: post.title,
  description: post.description || '',
  mediaUrl: post.mediaUrl,
  thumbnailUrl: post.optimizedThumbnailUrl || post.thumbnailUrl || post.optimizedMediaUrl || post.mediaUrl,
  optimizedMediaUrl: post.optimizedMediaUrl || null,
  optimizedThumbnailUrl: post.optimizedThumbnailUrl || null,
  category: post.category,
  duration: post.duration || '',
  createdAt: post.createdAt,
  type: post.type,
  likes: Number(post.likes || 0),
  comments: Number(post.comments || 0),
  allowComments: post.allowComments !== false,
  commentThread: Array.isArray(post.commentThread) ? post.commentThread.map((comment) => ({
    commentId: comment.commentId,
    parentCommentId: comment.parentCommentId || null,
    userName: comment.userName || '',
    text: comment.text,
    createdAt: comment.createdAt,
  })) : [],
});

const getPosts = async (req, res) => {
  const user = await findByUsername(req.params.username);
  if (!user) return res.status(404).json({ message: 'Profile not found.' });
  const viewerId = String(req.user?.id || '');
  const canSeeFollowersPosts = viewerId === String(user.id) || (Array.isArray(req.user?.followingIds) && req.user.followingIds.map(String).includes(String(user.id)));
  const visibility = canSeeFollowersPosts ? ['public', 'followers'] : ['public'];
  if (viewerId === String(user.id)) visibility.push('private');
  const statuses = viewerId === String(user.id) ? ['published', 'queued'] : ['published'];
  const where = { creatorId: user.id, status: { in: statuses }, visibility: { in: visibility }, ...publicPostWhere() };

  const format = (post) => ({
    ...formatPost(post),
    creatorId: user.id,
    creatorName: user.name,
    creatorUsername: user.username,
  });

  const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(24, Math.max(1, parseInt(req.query.limit, 10) || 15));
  if (!hasPagination) {
    const posts = await prisma.video.findMany({ where, orderBy: { createdAt: 'desc' } });
    return res.json(posts.map(format));
  }

  const [total, posts] = await Promise.all([
    prisma.video.count({ where }),
    prisma.video.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return res.json({
    posts: posts.map(format),
    page,
    limit,
    total,
    hasMore: page * limit < total,
  });
};

const getReshares = async (req, res) => {
  const user = await findByUsername(req.params.username);
  if (!user) return res.status(404).json({ message: 'Profile not found.' });
  const viewerId = String(req.user?.id || '');
  const followingIds = Array.isArray(req.user?.followingIds) ? req.user.followingIds.map(String) : [];
  if (viewerId === String(user.id) && !followingIds.includes(viewerId)) followingIds.push(viewerId);
  const reshares = await prisma.reshare.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
  });
  const postIds = reshares.map((item) => String(item.postId)).filter(Boolean);
  const posts = postIds.length
    ? await prisma.video.findMany({ where: { id: { in: postIds }, status: 'published', ...publicPostWhere() } })
    : [];
  const postMap = new Map(posts.map((post) => [String(post.id), post]));
  const visibleReshares = reshares.flatMap((item) => {
    const post = postMap.get(String(item.postId));
    if (!post) return [];
    const creatorId = String(post.creatorId || '');
    const canView = post.visibility === 'public'
      || (post.visibility === 'followers' && followingIds.includes(creatorId))
      || (post.visibility === 'private' && creatorId === viewerId);
    return canView ? [{ post, resharedAt: item.createdAt }] : [];
  });
  const formattedReshares = await Promise.all(visibleReshares.map(async ({ post, resharedAt }) => {
    const creator = post.creatorId ? await findById(post.creatorId) : null;
    return {
      ...formatPost(post),
      creatorId: post.creatorId,
      creatorName: creator?.name || post.creatorName || 'Ochi Creator',
      creatorUsername: creator?.username || post.creatorUsername || '',
      resharedAt,
    };
  }));
  return res.json(formattedReshares);
};

module.exports = {
  getWelcomeStatus,
  markWelcomeSeen,
  getProfile,
  getProfileRelationships,
  updateProfile,
  updateProfilePicture,
  completeComedyOnboarding,
  followProfile,
  unfollowProfile,
  rateProfile,
  searchProfiles,
  getPosts,
  getReshares,
};
