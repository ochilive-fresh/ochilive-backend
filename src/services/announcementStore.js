const prisma = require('../db/prisma');
const { createNotification } = require('./notificationStore');
const { EXCLUDED_USERNAMES } = require('../config/prizeClaims');
const { getActiveAnnouncement } = require('../config/announcements');

// Creates the Alerts-tab entry for the active announcement, exactly once per
// user (deduped on recipientId + type + announcementId). Safe to call for any
// user at any time — existing rows are left untouched.
const ensureAnnouncementAlert = async (userId, { username = '' } = {}) => {
  const announcement = getActiveAnnouncement();
  if (!announcement || !userId) return null;
  if (EXCLUDED_USERNAMES.has(String(username || '').toLowerCase())) return null;
  try {
    const existing = await prisma.notification.findFirst({
      where: { recipientId: String(userId), type: 'announcement', announcementId: announcement.id },
      select: { id: true },
    });
    if (existing) return existing;
    return await createNotification({
      recipientId: String(userId),
      actorId: 'ochi-system',
      actorName: 'Ochi',
      actorUsername: 'ochilive',
      type: 'announcement',
      announcementId: announcement.id,
      videoTitle: announcement.title,
      comment: announcement.alertText,
    });
  } catch (error) {
    console.warn('Unable to create announcement alert:', error?.message || error);
    return null;
  }
};

const isAnnouncementSeen = async (userId, announcementId) => {
  const row = await prisma.userAnnouncement.findUnique({
    where: { userId_announcementId: { userId: String(userId), announcementId: String(announcementId) } },
    select: { id: true },
  });
  return Boolean(row);
};

const markAnnouncementSeen = async (userId, announcementId) => {
  return prisma.userAnnouncement.upsert({
    where: { userId_announcementId: { userId: String(userId), announcementId: String(announcementId) } },
    create: { userId: String(userId), announcementId: String(announcementId), seenAt: new Date() },
    update: { seenAt: new Date() },
  });
};

module.exports = { ensureAnnouncementAlert, isAnnouncementSeen, markAnnouncementSeen };
