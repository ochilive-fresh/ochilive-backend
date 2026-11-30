const prisma = require('../db/prisma');

const getRatingsForComedian = async (comedianId) => prisma.comedianRating.findMany({
  where: { comedianId: String(comedianId) },
});

const upsertRating = async (comedianId, raterId, score) => prisma.comedianRating.upsert({
  where: {
    comedianId_raterId: { comedianId: String(comedianId), raterId: String(raterId) },
  },
  update: { score: Number(score) },
  create: { comedianId: String(comedianId), raterId: String(raterId), score: Number(score) },
});

const summarizeRatings = async (comedianId) => {
  const ratings = await getRatingsForComedian(comedianId);
  const ratingCount = ratings.length;
  const rating = ratingCount ? ratings.reduce((sum, item) => sum + item.score, 0) / ratingCount : null;
  return { rating, ratingCount };
};

module.exports = { getRatingsForComedian, upsertRating, summarizeRatings };
