const prisma = require('../db/prisma');

const ads = [
  { id: 'ochi-ad-1', name: 'Bazaart', title: 'Create better moments', description: 'Discover tools made for creators.', logoText: 'B', accent: '#c5e84c', ctaText: 'Explore', ctaUrl: 'https://www.bazaart.com/' },
  { id: 'ochi-ad-2', name: 'Ochi Community', title: 'Back the funniest voice', description: 'Join this week’s room challenge.', logoText: 'O', accent: '#c5e84c', ctaText: 'Explore rooms', ctaUrl: '/rooms' },
];

const normalize = (post) => ({
  id: post.id,
  roomKey: post.roomKey,
  creatorId: post.creatorId,
  creatorName: post.creatorName,
  creatorUsername: post.creatorUsername,
  creatorProfilePictureUrl: post.creatorProfilePictureUrl,
  text: post.text || '',
  mediaUrl: post.mediaUrl || '',
  thumbnailUrl: post.thumbnailUrl || '',
  mediaType: post.mediaType || 'text',
  likes: Number(post.likes || 0),
  likedBy: Array.isArray(post.likedBy) ? post.likedBy.map(String) : [],
  comments: Array.isArray(post.comments) ? post.comments : [],
  createdAt: post.createdAt ? new Date(post.createdAt).toISOString() : new Date().toISOString(),
});

const listRoomPosts = async (roomKey) => {
  const posts = await prisma.roomPost.findMany({
    where: { roomKey: String(roomKey) },
    orderBy: { createdAt: 'desc' },
  });
  return posts.map(normalize);
};

const createRoomPost = async (payload) => {
  const post = await prisma.roomPost.create({
    data: {
      roomKey: String(payload.roomKey),
      creatorId: String(payload.creatorId),
      creatorName: String(payload.creatorName || ''),
      creatorUsername: String(payload.creatorUsername || ''),
      creatorProfilePictureUrl: String(payload.creatorProfilePictureUrl || ''),
      text: String(payload.text || ''),
      mediaUrl: String(payload.mediaUrl || ''),
      thumbnailUrl: String(payload.thumbnailUrl || ''),
      mediaType: String(payload.mediaType || 'text'),
      ...(payload.createdAt ? { createdAt: new Date(payload.createdAt) } : {}),
    },
  });
  return normalize(post);
};

const findRoomPost = async (id) => {
  const post = await prisma.roomPost.findUnique({ where: { id: String(id) } });
  return post ? normalize(post) : null;
};

const toggleRoomLike = async (id, userId) => {
  const post = await prisma.roomPost.findUnique({ where: { id: String(id) } });
  if (!post) return null;
  const liked = (post.likedBy || []).map(String).includes(String(userId));
  const likedBy = liked
    ? post.likedBy.filter((value) => String(value) !== String(userId))
    : [...(post.likedBy || []), String(userId)];
  const updated = await prisma.roomPost.update({
    where: { id: String(id) },
    data: { likedBy, likes: Math.max(0, Number(post.likes || 0) + (liked ? -1 : 1)) },
  });
  return normalize(updated);
};

const addRoomComment = async (id, comment) => {
  const post = await prisma.roomPost.findUnique({ where: { id: String(id) } });
  if (!post) return null;
  const entry = { ...comment, id: `comment_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, createdAt: new Date().toISOString() };
  const comments = [...(Array.isArray(post.comments) ? post.comments : []), entry];
  const updated = await prisma.roomPost.update({ where: { id: String(id) }, data: { comments } });
  return normalize(updated);
};

const getTopRoomPosts = async (roomKey, startAt, endAt) => {
  const roomKeys = roomKey ? [roomKey] : ['dark-humor', 'jokes'];
  const posts = (await Promise.all(roomKeys.map(listRoomPosts))).flat();
  return posts
    .filter((post) => {
      const createdAt = new Date(post.createdAt);
      return (!startAt || createdAt >= new Date(startAt)) && (!endAt || createdAt < new Date(endAt));
    })
    .sort((left, right) => Number(right.likes || 0) - Number(left.likes || 0)
      || new Date(left.createdAt) - new Date(right.createdAt))
    .slice(0, 20);
};

const getRoomAds = () => ads;

const getFeedVideoAd = () => {
  const mediaUrl = String(process.env.OCHI_FEED_AD_VIDEO_URL || '').trim();
  return {
    id: 'ochi-feed-video-ad',
    name: process.env.OCHI_FEED_AD_NAME || 'Ochi Community',
    title: process.env.OCHI_FEED_AD_TITLE || 'A new stage is waiting.',
    description: process.env.OCHI_FEED_AD_DESCRIPTION || 'Explore comedy, meet creators, and join the next Ochi Rooms challenge.',
    logoText: 'O',
    ctaText: process.env.OCHI_FEED_AD_CTA || 'Explore Ochi',
    ctaUrl: process.env.OCHI_FEED_AD_URL || '/rooms',
    mediaUrl,
  };
};

const clearRoomStore = async () => prisma.roomPost.deleteMany({});

module.exports = { listRoomPosts, createRoomPost, findRoomPost, toggleRoomLike, addRoomComment, getTopRoomPosts, getRoomAds, getFeedVideoAd, clearRoomStore };
