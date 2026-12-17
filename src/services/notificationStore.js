const prisma = require('../db/prisma');
const { emitToUser } = require('./realtime');

const NOTIFICATION_FIELDS = [
  'recipientId', 'actorId', 'actorName', 'actorUsername', 'actorProfilePictureUrl',
  'type', 'videoId', 'videoTitle', 'comment', 'commentId', 'roomKey', 'roomPostId', 'announcementId',
];

const createNotification = async (notification) => {
  try {
    if (!notification.recipientId || notification.recipientId === notification.actorId) return null;
    const data = {};
    for (const field of NOTIFICATION_FIELDS) {
      if (notification[field] !== undefined) data[field] = notification[field];
    }
    const created = await prisma.notification.create({ data });
    const entry = { ...created, id: created.id };
    emitToUser(entry.recipientId, 'notification:new', entry);
    return entry;
  } catch (error) {
    console.warn('Unable to create notification:', error?.message || error);
    return null;
  }
};

const listNotifications = async (recipientId, type) => prisma.notification.findMany({
  where: { recipientId: String(recipientId), ...(type ? { type } : {}) },
  orderBy: { createdAt: 'desc' },
  take: 100,
});

const markNotificationRead = async (id, recipientId) => {
  try {
    return await prisma.notification.update({
      where: { id: String(id), recipientId: String(recipientId) },
      data: { readAt: new Date() },
    });
  } catch {
    return null;
  }
};

const markAllNotificationsRead = async (recipientId) => {
  await prisma.notification.updateMany({
    where: { recipientId: String(recipientId), readAt: null },
    data: { readAt: new Date() },
  });
};

module.exports = { createNotification, listNotifications, markNotificationRead, markAllNotificationsRead };
