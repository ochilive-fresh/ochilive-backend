const prisma = require('../db/prisma');

const passwordResets = new Map();

const USER_FIELDS = [
  'name', 'email', 'username', 'password', 'profilePictureUrl', 'bio',
  'accountType', 'role', 'status', 'comedyProfile', 'followerIds',
  'followingIds', 'watchedVideos', 'completedVideoIds', 'lastViewedVideoId',
  'welcomeSeenAt', 'payoutCurrency', 'payoutBankName', 'payoutAccountName',
  'payoutAccountLast4', 'payoutRecipientCode',
];

const pickUserFields = (source = {}) => {
  const data = {};
  for (const field of USER_FIELDS) {
    if (source[field] !== undefined) data[field] = source[field];
  }
  return data;
};

const PAYOUT_FIELDS = ['payoutRecipientCode', 'payoutCurrency', 'payoutBankName', 'payoutAccountName', 'payoutAccountLast4'];

const stripPayoutDetails = (user) => {
  if (!user) return null;
  const safe = { ...user };
  for (const field of PAYOUT_FIELDS) delete safe[field];
  return safe;
};

const stripSecrets = (user) => {
  if (!user) return null;
  const safe = { ...user };
  delete safe.password;
  delete safe.payoutRecipientCode;
  return safe;
};

const normalizeSearchText = (value) => String(value || '')
  .normalize('NFKD')
  .replace(/[̀-ͯ]/g, '')
  .toLowerCase()
  .replace(/^@+/, '')
  .replace(/[_-]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const buildSearchFilter = (terms) => ({
  AND: terms.map((term) => ({
    OR: [
      { username: { contains: term, mode: 'insensitive' } },
      { name: { contains: term, mode: 'insensitive' } },
      { email: { contains: term, mode: 'insensitive' } },
    ],
  })),
});

const findByEmail = async (email) => prisma.user.findFirst({ where: { email } });

const findUsersByEmail = async (email) => prisma.user.findMany({ where: { email } });

const countUsersByEmail = async (email) => (await findUsersByEmail(email)).length;

const findById = async (id) => {
  if (!id) return null;
  return stripPayoutDetails(await prisma.user.findUnique({ where: { id: String(id) } }));
};

const findPayoutDetailsById = async (id) => {
  if (!id) return null;
  return prisma.user.findUnique({
    where: { id: String(id) },
    select: {
      id: true,
      payoutRecipientCode: true,
      payoutCurrency: true,
      payoutBankName: true,
      payoutAccountName: true,
      payoutAccountLast4: true,
    },
  });
};

const findManyByIds = async (ids) => {
  const requestedIds = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))];
  if (!requestedIds.length) return [];
  const users = await prisma.user.findMany({ where: { id: { in: requestedIds } } });
  const usersById = new Map(users.map((user) => [String(user.id), user]));
  return requestedIds.map((id) => usersById.get(id)).filter(Boolean);
};

const findByUsername = async (username) => {
  if (!username) return null;
  return prisma.user.findFirst({ where: { username: { equals: String(username).trim(), mode: 'insensitive' } } });
};

const searchUsers = async (query, limit = 12) => {
  const normalized = normalizeSearchText(query);
  if (!normalized) return [];
  const terms = normalized.split(' ').filter(Boolean);

  const matchesUser = (user) => {
    const haystack = normalizeSearchText(`${user.username} ${user.name} ${user.email}`);
    return terms.every((term) => haystack.includes(term));
  };
  const scoreUser = (user) => {
    const username = normalizeSearchText(user.username);
    const name = normalizeSearchText(user.name);
    if (username === normalized) return 0;
    if (username.startsWith(normalized)) return 1;
    if (name === normalized) return 2;
    if (name.startsWith(normalized)) return 3;
    return 4;
  };

  const users = await prisma.user.findMany({
    where: buildSearchFilter(terms),
    take: Math.max(limit, 50),
  });
  return users
    .filter(matchesUser)
    .sort((first, second) => scoreUser(first) - scoreUser(second))
    .slice(0, limit);
};

const updateById = async (id, updates) => {
  if (!id) return null;
  const data = pickUserFields(updates);
  if (!Object.keys(data).length) return findById(id);
  try {
    return await prisma.user.update({ where: { id: String(id) }, data });
  } catch (error) {
    if (error.code === 'P2025') return null;
    throw error;
  }
};

const recordVideoWatch = async (userId, videoId, completed = false) => {
  const user = await prisma.user.findUnique({ where: { id: String(userId) } });
  if (!user) return null;
  const videoIdStr = String(videoId);
  const watched = [...new Set([...(user.watchedVideos || []).map(String), videoIdStr])];
  const completedIds = completed
    ? [...new Set([...(user.completedVideoIds || []).map(String), videoIdStr])]
    : user.completedVideoIds;
  return prisma.user.update({
    where: { id: String(userId) },
    data: { watchedVideos: watched, completedVideoIds: completedIds, lastViewedVideoId: videoIdStr },
  });
};

const updateRelationships = async (id, update) => {
  const data = {};
  if (update.followerIds !== undefined) data.followerIds = (update.followerIds || []).map(String);
  if (update.followingIds !== undefined) data.followingIds = (update.followingIds || []).map(String);
  try {
    return await prisma.user.update({ where: { id: String(id) }, data });
  } catch (error) {
    if (error.code === 'P2025') return null;
    throw error;
  }
};

const usernameExists = async (username, exceptId) => {
  const normalized = String(username || '').trim();
  if (!normalized) return false;
  const existing = await prisma.user.findFirst({
    where: { username: { equals: normalized, mode: 'insensitive' }, ...(exceptId ? { id: { not: String(exceptId) } } : {}) },
    select: { id: true },
  });
  return Boolean(existing);
};

const createUser = async (user) => {
  const data = pickUserFields(user);
  if (user.id !== undefined) data.id = String(user.id);
  try {
    return await prisma.user.create({ data });
  } catch (error) {
    if (error.code === 'P2002') {
      const dup = new Error('Duplicate key');
      dup.code = '11000';
      dup.keyValue = error.meta?.target;
      throw dup;
    }
    throw error;
  }
};

const listUsers = async ({ query = '', page = 1, limit = 20 } = {}) => {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const skip = (safePage - 1) * safeLimit;
  const normalized = normalizeSearchText(query);
  const terms = normalized ? normalized.split(' ').filter(Boolean) : [];
  const where = terms.length ? buildSearchFilter(terms) : {};

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: safeLimit,
    }),
    prisma.user.count({ where }),
  ]);
  return { users: users.map(stripSecrets), total, hasMore: skip + safeLimit < total, page: safePage };
};

const countUsers = async () => prisma.user.count();

const countUsersSince = async (date) => {
  const since = date instanceof Date ? date : new Date(date);
  return prisma.user.count({ where: { createdAt: { gte: since } } });
};

const listRecentUsers = async (limit = 10) => {
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 10));
  const users = await prisma.user.findMany({ orderBy: { createdAt: 'desc' }, take: safeLimit });
  return users.map(stripSecrets);
};

const deleteUserById = async (id) => {
  if (!id) return null;
  try {
    const deleted = await prisma.user.delete({ where: { id: String(id) } });
    return stripSecrets(deleted);
  } catch (error) {
    if (error.code === 'P2025') return null;
    throw error;
  }
};

const storePasswordReset = async (email, payload) => {
  passwordResets.set(email, payload);
  return payload;
};

const getPasswordReset = async (email) => passwordResets.get(email) || null;

const deletePasswordReset = async (email) => {
  passwordResets.delete(email);
};

module.exports = {
  findByEmail,
  findUsersByEmail,
  countUsersByEmail,
  findById,
  findPayoutDetailsById,
  findManyByIds,
  findByUsername,
  searchUsers,
  updateById,
  recordVideoWatch,
  updateRelationships,
  usernameExists,
  createUser,
  listUsers,
  countUsers,
  countUsersSince,
  listRecentUsers,
  deleteUserById,
  storePasswordReset,
  getPasswordReset,
  deletePasswordReset,
};
