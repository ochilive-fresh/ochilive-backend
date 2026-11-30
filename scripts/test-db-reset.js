// Wipes all application tables so the test suite starts from a clean slate.
// Tests share the DATABASE_URL from .env (local embedded Postgres in dev).
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const prisma = require('../src/db/prisma');

const TABLES = [
  'message', 'conversation', 'notification', 'comedianRating', 'reshare',
  'follow', 'savedVideo', 'walletTransaction', 'wallet', 'roomPost',
  'roomContestRound', 'liveRoom', 'video', 'user',
];

(async () => {
  for (const table of TABLES) {
    try {
      await prisma[table].deleteMany({});
    } catch (error) {
      console.warn(`reset: skipped ${table} (${error.message})`);
    }
  }
  console.log('test database reset complete');
  await prisma.$disconnect();
})().catch(async (error) => {
  console.error('test database reset failed:', error.message);
  await prisma.$disconnect();
  process.exit(1);
});
