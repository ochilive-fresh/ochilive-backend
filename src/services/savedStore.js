const prisma = require('../db/prisma');

const toggleSavedVideo = async (userId, videoId) => {
  const key = { userId: String(userId), videoId: String(videoId) };
  const existing = await prisma.savedVideo.findUnique({
    where: { userId_videoId: key },
  });
  if (existing) {
    await prisma.savedVideo.delete({ where: { id: existing.id } });
    return { saved: false };
  }
  await prisma.savedVideo.create({ data: key });
  return { saved: true };
};

const getSavedVideoIds = async (userId) => {
  const rows = await prisma.savedVideo.findMany({
    where: { userId: String(userId) },
    orderBy: { createdAt: 'desc' },
    select: { videoId: true },
  });
  return rows.map((row) => row.videoId);
};

module.exports = {
  toggleSavedVideo,
  getSavedVideoIds,
};
