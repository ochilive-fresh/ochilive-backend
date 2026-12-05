const prisma = require('../db/prisma');
const { deleteVideoById: deleteStoreVideo } = require('../services/videoStore');
const {
  listUsers,
  countUsers,
  countUsersSince,
  listRecentUsers,
  deleteUserById,
  updateById,
  findById,
} = require('../services/userStore');

const toVideoId = (video) => String(video.id || video._id?.toString?.() || '');

const normalizeAdminVideo = (video) => ({
  ...video,
  id: toVideoId(video),
  _id: undefined,
  creatorId: String(video.creatorId || ''),
  title: String(video.title || 'Untitled post'),
  creatorName: String(video.creatorName || 'Ochi creator'),
  views: Number(video.views || 0),
  likes: Number(video.likes || 0),
  comments: Number(video.comments || 0),
  shares: Number(video.shares || 0),
  isPinned: video.isPinned === true,
  status: video.status || 'published',
  createdAt: video.createdAt || null,
});

const getVideoStats = async () => {
  const [totalPosts, totals] = await Promise.all([
    prisma.video.count({ where: { status: { not: 'draft' } } }),
    prisma.video.aggregate({
      where: { status: { not: 'draft' } },
      _sum: { views: true, likes: true },
    }),
  ]);
  return {
    totalPosts,
    totalViews: Number(totals._sum?.views || 0),
    totalLikes: Number(totals._sum?.likes || 0),
  };
};

const getRoomStats = async () => {
  const [totalLiveRooms, activeLiveRooms] = await Promise.all([
    prisma.liveRoom.count(),
    prisma.liveRoom.count({ where: { status: 'live' } }),
  ]);
  return { totalLiveRooms, activeLiveRooms };
};

const listRecentVideos = async (limit = 5) => prisma.video.findMany({
  orderBy: { createdAt: 'desc' },
  take: limit,
});

const listRecentRooms = async (limit = 5) => prisma.liveRoom.findMany({
  orderBy: { createdAt: 'desc' },
  take: limit,
});

const buildRecentActivity = ({ users, videos, rooms }) => {
  const events = [];
  users.forEach((user) => {
    events.push({
      id: `signup-${user.id}`,
      type: 'signup',
      summary: `@${user.username || 'user'} joined Ochi Live`,
      actor: user.username || '',
      occurredAt: user.createdAt || null,
    });
  });
  videos.forEach((video) => {
    events.push({
      id: `post-${toVideoId(video)}`,
      type: 'post',
      summary: `New post published: ${video.title || 'Untitled post'}`,
      actor: video.creatorName || video.creatorUsername || '',
      occurredAt: video.createdAt || null,
    });
  });
  rooms.forEach((room) => {
    events.push({
      id: `room-${room.id}`,
      type: 'room',
      summary: `Live room ${room.status === 'live' ? 'went live' : 'updated'}: ${room.title || 'Untitled room'}`,
      actor: room.hostId || '',
      occurredAt: room.startedAt || room.createdAt || null,
    });
  });
  return events
    .sort((a, b) => new Date(b.occurredAt || 0) - new Date(a.occurredAt || 0))
    .slice(0, 15);
};

exports.getOverview = async (req, res) => {
  try {
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [totalUsers, newUsersLast7Days, videoStats, roomStats, recentSignups, recentVideos, recentRooms] = await Promise.all([
      countUsers(),
      countUsersSince(weekAgo),
      getVideoStats(),
      getRoomStats(),
      listRecentUsers(10),
      listRecentVideos(5),
      listRecentRooms(5),
    ]);

    return res.json({
      stats: {
        totalUsers,
        newUsersLast7Days,
        totalPosts: videoStats.totalPosts,
        totalLiveRooms: roomStats.totalLiveRooms,
        activeLiveRooms: roomStats.activeLiveRooms,
        totalViews: videoStats.totalViews,
        totalLikes: videoStats.totalLikes,
      },
      recentSignups,
      recentActivity: buildRecentActivity({ users: recentSignups.slice(0, 5), videos: recentVideos, rooms: recentRooms }),
    });
  } catch (error) {
    console.error('Admin overview failed:', error.message);
    return res.status(500).json({ message: 'Unable to load the admin overview right now.' });
  }
};

exports.listUsers = async (req, res) => {
  try {
    const { q = '', page = 1, limit = 20 } = req.query || {};
    const result = await listUsers({ query: q, page, limit });
    return res.json({ users: result.users, hasMore: result.hasMore, page: result.page });
  } catch (error) {
    console.error('Admin user list failed:', error.message);
    return res.status(500).json({ message: 'Unable to load users right now.' });
  }
};

exports.updateUserStatus = async (req, res) => {
  const { status } = req.body || {};
  if (!['active', 'suspended'].includes(status)) {
    return res.status(400).json({ message: 'Status must be "active" or "suspended".' });
  }
  if (String(req.params.id) === String(req.user.id)) {
    return res.status(400).json({ message: 'You cannot change the status of your own admin account.' });
  }
  try {
    const target = await findById(req.params.id);
    if (!target) return res.status(404).json({ message: 'User not found.' });
    const updated = await updateById(req.params.id, { status });
    if (!updated) return res.status(404).json({ message: 'User not found.' });
    await logAdminAction(req, {
      targetType: 'user', targetId: req.params.id,
      action: status === 'suspended' ? 'suspend_user' : 'reactivate_user',
      details: { username: updated.username || '', previousStatus: target.status, newStatus: status },
    });
    const { password, payoutRecipientCode, ...safeUser } = updated;
    return res.json({ user: safeUser, message: `Account ${status === 'suspended' ? 'suspended' : 'reactivated'}.` });
  } catch (error) {
    console.error('Admin user status update failed:', error.message);
    return res.status(500).json({ message: 'Unable to update the user right now.' });
  }
};

exports.deleteUser = async (req, res) => {
  if (String(req.params.id) === String(req.user.id)) {
    return res.status(400).json({ message: 'You cannot delete your own admin account.' });
  }
  try {
    const deleted = await deleteUserById(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'User not found.' });
    await logAdminAction(req, {
      targetType: 'user', targetId: req.params.id,
      action: 'delete_user',
      details: { username: deleted.username || '' },
    });
    return res.json({ message: 'User deleted.' });
  } catch (error) {
    console.error('Admin user delete failed:', error.message);
    return res.status(500).json({ message: 'Unable to delete the user right now.' });
  }
};

const ADMIN_CONTENT_STATUSES = ['published', 'hidden', 'queued', 'draft'];

const buildContentWhere = async ({ q = '', status = '' }) => {
  const where = {};
  const trimmed = String(q || '').trim();
  if (trimmed) {
    const or = [
      { id: trimmed },
      { title: { contains: trimmed, mode: 'insensitive' } },
      { creatorName: { contains: trimmed, mode: 'insensitive' } },
      { description: { contains: trimmed, mode: 'insensitive' } },
    ];
    const user = await findById(trimmed).catch(() => null);
    if (user?.id) or.push({ creatorId: String(user.id) });
    const byUsername = await prisma.user.findFirst({
      where: { username: { equals: trimmed.replace(/^@/, '').toLowerCase() } },
      select: { id: true },
    }).catch(() => null);
    if (byUsername?.id) or.push({ creatorId: String(byUsername.id) });
    where.OR = or;
  }
  if (ADMIN_CONTENT_STATUSES.includes(status)) {
    where.status = status;
  }
  return where;
};

exports.listContent = async (req, res) => {
  try {
    const { type = 'videos', page = 1, limit = 20, q = '', status = '' } = req.query || {};
    if (type !== 'videos') {
      return res.status(400).json({ message: 'Unsupported content type.' });
    }
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const skip = (safePage - 1) * safeLimit;
    const where = await buildContentWhere({ q, status });

    const [videos, total] = await Promise.all([
      prisma.video.findMany({ where, orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }], skip, take: safeLimit }),
      prisma.video.count({ where }),
    ]);
    return res.json({ videos: videos.map(normalizeAdminVideo), hasMore: skip + safeLimit < total, page: safePage });
  } catch (error) {
    console.error('Admin content list failed:', error?.code, error?.message, error?.meta || '');
    return res.status(500).json({ message: 'Unable to load content right now.' });
  }
};

exports.deleteContent = async (req, res) => {
  const id = String(req.params.id || '');
  if (!id) return res.status(400).json({ message: 'Content id is required.' });
  try {
    const deleted = await deleteStoreVideo(id);
    if (!deleted) return res.status(404).json({ message: 'Content not found.' });
    await prisma.reshare.deleteMany({ where: { postId: id } });
    await logAdminAction(req, {
      targetType: 'post', targetId: id, action: 'delete_post',
      details: { title: deleted.title || '' },
    });
    return res.json({ message: 'Content deleted.' });
  } catch (error) {
    console.error('Admin content delete failed:', error.message);
    return res.status(500).json({ message: 'Unable to delete the content right now.' });
  }
};

const normalizeAdminRoom = (room) => ({
  id: String(room.id),
  hostId: String(room.hostId || ''),
  title: String(room.title || 'Untitled room'),
  description: String(room.description || ''),
  format: room.format || 'standup',
  visibility: room.visibility || 'public',
  status: room.status || 'draft',
  startedAt: room.startedAt || null,
  endedAt: room.endedAt || null,
  expiresAt: room.expiresAt || null,
  viewerCount: Number(room.viewerCount || 0),
  createdAt: room.createdAt || null,
});

exports.listRooms = async (req, res) => {
  try {
    const { status = '', page = 1, limit = 20 } = req.query || {};
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const skip = (safePage - 1) * safeLimit;
    const where = status && ['draft', 'ready', 'live', 'ended'].includes(status) ? { status } : {};
    const [rooms, total] = await Promise.all([
      prisma.liveRoom.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: safeLimit }),
      prisma.liveRoom.count({ where }),
    ]);
    return res.json({ rooms: rooms.map(normalizeAdminRoom), hasMore: skip + safeLimit < total, page: safePage });
  } catch (error) {
    console.error('Admin room list failed:', error.message);
    return res.status(500).json({ message: 'Unable to load live rooms right now.' });
  }
};

exports.endRoom = async (req, res) => {
  try {
    const id = String(req.params.id || '');
    const room = await prisma.liveRoom.findUnique({ where: { id } });
    if (!room) return res.status(404).json({ message: 'Live room not found.' });
    if (room.status === 'ended') return res.json({ room: normalizeAdminRoom(room), message: 'Room already ended.' });
    const updated = await prisma.liveRoom.update({
      where: { id },
      data: { status: 'ended', endedAt: new Date() },
    });
    return res.json({ room: normalizeAdminRoom(updated), message: 'Live room ended.' });
  } catch (error) {
    console.error('Admin end room failed:', error.message);
    return res.status(500).json({ message: 'Unable to end the live room right now.' });
  }
};

exports.deleteRoom = async (req, res) => {
  try {
    const id = String(req.params.id || '');
    const room = await prisma.liveRoom.findUnique({ where: { id } });
    if (!room) return res.status(404).json({ message: 'Live room not found.' });
    await prisma.liveRoom.delete({ where: { id } });
    return res.json({ message: 'Live room deleted.' });
  } catch (error) {
    console.error('Admin delete room failed:', error.message);
    return res.status(500).json({ message: 'Unable to delete the live room right now.' });
  }
};

const logAdminAction = async (req, { targetType, targetId, action, metric = '', previousValue = null, newValue = null, details = {} }) => {
  try {
    await prisma.adminActionLog.create({
      data: {
        adminId: String(req.user?.id || ''),
        adminName: String(req.user?.name || ''),
        adminUsername: String(req.user?.username || ''),
        targetType,
        targetId: String(targetId || ''),
        action,
        metric,
        previousValue: previousValue == null ? null : Number(previousValue),
        newValue: newValue == null ? null : Number(newValue),
        details,
      },
    });
  } catch (error) {
    console.error('Admin action log failed:', error.message);
  }
};

const findAdminVideo = async (id) => {
  if (!id) return null;
  return prisma.video.findUnique({ where: { id: String(id) } });
};

exports.getContent = async (req, res) => {
  try {
    const video = await findAdminVideo(req.params.id);
    if (!video) return res.status(404).json({ message: 'Post not found.' });
    const [reshareCount, commentCount] = await Promise.all([
      prisma.reshare.count({ where: { postId: String(video.id) } }),
      Array.isArray(video.commentThread) ? Promise.resolve(video.commentThread.length) : Promise.resolve(0),
    ]);
    const creator = video.creatorId ? await findById(video.creatorId).catch(() => null) : null;
    return res.json({
      post: {
        ...normalizeAdminVideo(video),
        creatorUsername: creator?.username || '',
        creatorProfilePictureUrl: creator?.profilePictureUrl || '',
        reshareCount,
        commentThreadCount: commentCount,
        likedByCount: Array.isArray(video.likedBy) ? video.likedBy.length : 0,
      },
    });
  } catch (error) {
    console.error('Admin post detail failed:', error.message);
    return res.status(500).json({ message: 'Unable to load the post right now.' });
  }
};

exports.updateContent = async (req, res) => {
  try {
    const video = await findAdminVideo(req.params.id);
    if (!video) return res.status(404).json({ message: 'Post not found.' });
    const title = req.body?.title !== undefined ? String(req.body.title).trim().slice(0, 200) : undefined;
    const description = req.body?.description !== undefined ? String(req.body.description).trim().slice(0, 2000) : undefined;
    if (title === undefined && description === undefined) {
      return res.status(400).json({ message: 'Provide a title or description to update.' });
    }
    const data = {};
    if (title !== undefined) data.title = title || 'Untitled post';
    if (description !== undefined) data.description = description;
    const updated = await prisma.video.update({ where: { id: video.id }, data });
    await logAdminAction(req, {
      targetType: 'post', targetId: video.id, action: 'edit_post',
      details: { fields: Object.keys(data) },
    });
    return res.json({ post: normalizeAdminVideo(updated), message: 'Post updated.' });
  } catch (error) {
    console.error('Admin post edit failed:', error.message);
    return res.status(500).json({ message: 'Unable to update the post right now.' });
  }
};

exports.setContentStatus = async (req, res) => {
  try {
    const video = await findAdminVideo(req.params.id);
    if (!video) return res.status(404).json({ message: 'Post not found.' });
    const status = String(req.body?.status || '');
    if (!['published', 'hidden'].includes(status)) {
      return res.status(400).json({ message: 'Status must be "published" or "hidden".' });
    }
    if (video.status === status) {
      return res.json({ post: normalizeAdminVideo(video), message: `Post already ${status === 'hidden' ? 'hidden' : 'visible'}.` });
    }
    const updated = await prisma.video.update({ where: { id: video.id }, data: { status } });
    await logAdminAction(req, {
      targetType: 'post', targetId: video.id,
      action: status === 'hidden' ? 'hide_post' : 'restore_post',
      details: { previousStatus: video.status, newStatus: status },
    });
    return res.json({ post: normalizeAdminVideo(updated), message: status === 'hidden' ? 'Post hidden.' : 'Post restored.' });
  } catch (error) {
    console.error('Admin post status failed:', error.message);
    return res.status(500).json({ message: 'Unable to update the post status right now.' });
  }
};

exports.toggleContentPin = async (req, res) => {
  try {
    const video = await findAdminVideo(req.params.id);
    if (!video) return res.status(404).json({ message: 'Post not found.' });
    const isPinned = !(video.isPinned === true);
    const updated = await prisma.video.update({ where: { id: video.id }, data: { isPinned } });
    await logAdminAction(req, {
      targetType: 'post', targetId: video.id,
      action: isPinned ? 'pin_post' : 'unpin_post',
      details: { isPinned },
    });
    return res.json({ post: normalizeAdminVideo(updated), message: isPinned ? 'Post pinned.' : 'Post unpinned.' });
  } catch (error) {
    console.error('Admin post pin failed:', error.message);
    return res.status(500).json({ message: 'Unable to update the post right now.' });
  }
};

const ENGAGEMENT_METRICS = ['views', 'likes', 'comments', 'shares'];
const MAX_ENGAGEMENT_ADJUSTMENT = 1000000;

exports.adjustContentEngagement = async (req, res) => {
  try {
    const video = await findAdminVideo(req.params.id);
    if (!video) return res.status(404).json({ message: 'Post not found.' });
    const metric = String(req.body?.metric || '');
    const mode = String(req.body?.mode || '');
    const amount = Number(req.body?.amount);
    if (!ENGAGEMENT_METRICS.includes(metric)) {
      return res.status(400).json({ message: 'Metric must be one of: views, likes, comments, shares.' });
    }
    if (!['add', 'subtract', 'set'].includes(mode)) {
      return res.status(400).json({ message: 'Mode must be "add", "subtract" or "set".' });
    }
    if (!Number.isFinite(amount) || amount < 0 || amount > MAX_ENGAGEMENT_ADJUSTMENT || !Number.isInteger(amount)) {
      return res.status(400).json({ message: `Amount must be a whole number between 0 and ${MAX_ENGAGEMENT_ADJUSTMENT}.` });
    }

    const previousValue = Number(video[metric] || 0);
    const newValue = mode === 'set'
      ? amount
      : Math.max(0, mode === 'add' ? previousValue + amount : previousValue - amount);
    const updated = await prisma.video.update({
      where: { id: video.id },
      data: { [metric]: newValue },
    });
    await logAdminAction(req, {
      targetType: 'post', targetId: video.id,
      action: `adjust_${metric}`, metric,
      previousValue, newValue,
      details: { mode, amount },
    });
    return res.json({ post: normalizeAdminVideo(updated), message: `${metric[0].toUpperCase() + metric.slice(1)} updated.` });
  } catch (error) {
    console.error('Admin engagement adjust failed:', error.message);
    return res.status(500).json({ message: 'Unable to adjust engagement right now.' });
  }
};

exports.getUserDetail = async (req, res) => {
  try {
    const userId = String(req.params.id || '');
    const user = await findById(userId);
    if (!user) return res.status(404).json({ message: 'User not found.' });
    const [posts, totals, reshareCount] = await Promise.all([
      prisma.video.findMany({
        where: { creatorId: userId },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }).catch((error) => {
        console.error('Admin user detail posts failed:', error?.code, error?.message);
        return [];
      }),
      prisma.video.aggregate({
        where: { creatorId: userId },
        _sum: { views: true, likes: true, comments: true, shares: true },
        _count: { _all: true },
      }).catch((error) => {
        console.error('Admin user detail stats failed:', error?.code, error?.message);
        return null;
      }),
      prisma.reshare.count({ where: { userId } }).catch((error) => {
        console.error('Admin user detail reshare count failed:', error?.code, error?.message);
        return 0;
      }),
    ]);
    const { password, payoutRecipientCode, ...safeUser } = user;
    return res.json({
      user: safeUser,
      engagement: {
        postCount: totals?._count?._all || 0,
        reshareCount,
        totalViews: Number(totals?._sum?.views || 0),
        totalLikes: Number(totals?._sum?.likes || 0),
        totalComments: Number(totals?._sum?.comments || 0),
        totalShares: Number(totals?._sum?.shares || 0),
      },
      posts: (posts || []).map(normalizeAdminVideo),
    });
  } catch (error) {
    console.error('Admin user detail failed:', error?.code, error?.message);
    return res.status(500).json({ message: 'Unable to load the user right now.' });
  }
};

exports.listActivity = async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query?.limit) || 20));
    const [logs, total] = await Promise.all([
      prisma.adminActionLog.findMany({
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.adminActionLog.count(),
    ]);
    return res.json({ logs, hasMore: page * limit < total, page });
  } catch (error) {
    console.error('Admin activity list failed:', error.message);
    return res.status(500).json({ message: 'Unable to load the activity log right now.' });
  }
};

exports.logAdminAction = logAdminAction;
