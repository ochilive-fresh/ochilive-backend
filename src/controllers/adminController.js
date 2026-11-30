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
    return res.json({ message: 'User deleted.' });
  } catch (error) {
    console.error('Admin user delete failed:', error.message);
    return res.status(500).json({ message: 'Unable to delete the user right now.' });
  }
};

exports.listContent = async (req, res) => {
  try {
    const { type = 'videos', page = 1, limit = 20 } = req.query || {};
    if (type !== 'videos') {
      return res.status(400).json({ message: 'Unsupported content type.' });
    }
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const skip = (safePage - 1) * safeLimit;

    const [videos, total] = await Promise.all([
      prisma.video.findMany({ orderBy: { createdAt: 'desc' }, skip, take: safeLimit }),
      prisma.video.count({ where: { status: { not: 'draft' } } }),
    ]);
    return res.json({ videos: videos.map(normalizeAdminVideo), hasMore: skip + safeLimit < total, page: safePage });
  } catch (error) {
    console.error('Admin content list failed:', error.message);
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
