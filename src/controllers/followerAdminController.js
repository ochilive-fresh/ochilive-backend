const prisma = require('../db/prisma');
const { logAdminAction } = require('./adminController');

const MAX_FOLLOWER_ADJUSTMENT = 10000000;

const genuineFollowers = (user) => (Array.isArray(user?.followerIds) ? user.followerIds.length : 0);

const displayedFollowers = (user) =>
  Math.max(0, genuineFollowers(user) + (Number(user?.followerBoost) || 0));

const toAccount = (user) => ({
  id: String(user.id),
  name: user.name || '',
  username: user.username || '',
  email: user.email || '',
  profilePictureUrl: user.profilePictureUrl || '',
  status: user.status || 'active',
  role: user.role || '',
  createdAt: user.createdAt || null,
  genuineFollowers: genuineFollowers(user),
  followerBoost: Number(user.followerBoost) || 0,
  followers: displayedFollowers(user),
});

const buildSearchWhere = (query) => {
  const q = String(query || '').trim();
  if (!q) return {};
  return {
    OR: [
      { username: { contains: q, mode: 'insensitive' } },
      { name: { contains: q, mode: 'insensitive' } },
      { email: { contains: q, mode: 'insensitive' } },
      ...(q.length >= 4 ? [{ id: { contains: q, mode: 'insensitive' } }] : []),
    ],
  };
};

exports.listAccounts = async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query?.limit) || 20));
    const where = buildSearchWhere(req.query?.q);
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.user.count({ where }),
    ]);
    return res.json({
      accounts: users.map(toAccount),
      hasMore: page * limit < total,
      page,
      total,
    });
  } catch (error) {
    console.error('Admin follower accounts list failed:', error.message);
    return res.status(500).json({ message: 'Unable to load accounts right now.' });
  }
};

exports.getAccount = async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: String(req.params.id || '') } });
    if (!user) return res.status(404).json({ message: 'Account not found.' });
    return res.json({ account: toAccount(user) });
  } catch (error) {
    console.error('Admin follower account detail failed:', error.message);
    return res.status(500).json({ message: 'Unable to load the account right now.' });
  }
};

exports.adjustFollowers = async (req, res) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: String(req.params.id || '') } });
    if (!user) return res.status(404).json({ message: 'Account not found.' });
    const mode = String(req.body?.mode || '');
    const amount = Number(req.body?.amount);
    if (!['add', 'subtract', 'set'].includes(mode)) {
      return res.status(400).json({ message: 'Mode must be "add", "subtract" or "set".' });
    }
    if (!Number.isFinite(amount) || amount < 0 || amount > MAX_FOLLOWER_ADJUSTMENT || !Number.isInteger(amount)) {
      return res.status(400).json({ message: `Amount must be a whole number between 0 and ${MAX_FOLLOWER_ADJUSTMENT}.` });
    }

    const genuine = genuineFollowers(user);
    const boost = Number(user.followerBoost) || 0;
    const previousValue = displayedFollowers(user);
    const newValue = mode === 'set'
      ? amount
      : Math.max(0, mode === 'add' ? previousValue + amount : previousValue - amount);
    const newBoost = newValue - genuine;

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { followerBoost: newBoost },
    });

    await logAdminAction(req, {
      targetType: 'user',
      targetId: user.id,
      action: 'adjust_followers',
      metric: 'followers',
      previousValue,
      newValue,
      details: {
        mode,
        amount,
        username: user.username || '',
        genuineFollowers: genuine,
        followerBoost: newBoost,
      },
    });

    return res.json({ account: toAccount(updated), message: 'Follower count updated.' });
  } catch (error) {
    console.error('Admin follower adjust failed:', error.message);
    return res.status(500).json({ message: 'Unable to adjust followers right now.' });
  }
};

exports.listLogs = async (req, res) => {
  try {
    const page = Math.max(1, Number(req.query?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query?.limit) || 20));
    const where = { action: 'adjust_followers' };
    const [logs, total] = await Promise.all([
      prisma.adminActionLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.adminActionLog.count({ where }),
    ]);
    return res.json({ logs, hasMore: page * limit < total, page, total });
  } catch (error) {
    console.error('Admin follower logs failed:', error.message);
    return res.status(500).json({ message: 'Unable to load the adjustment log right now.' });
  }
};
