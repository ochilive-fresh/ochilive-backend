const prisma = require('../db/prisma');

const connectDB = async () => {
  if (!process.env.DATABASE_URL) {
    console.log('DATABASE_URL not set. Skipping database connection.');
    return false;
  }

  // Neon free tier suspends after inactivity; the first connection wakes it,
  // so retry a few times before giving up.
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      await prisma.$connect();
      await prisma.$queryRaw`SELECT 1`;
      console.log('PostgreSQL connected successfully');
      return true;
    } catch (err) {
      console.error(`PostgreSQL connection error (attempt ${attempt}/5):`, err.message);
      if (attempt < 5) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
  }
  return false;
};

module.exports = connectDB;
