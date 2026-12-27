// Wipes all application tables so the test suite starts from a clean slate.
//
// SAFETY: this script deletes EVERY row in the app tables. It must only ever
// run against a disposable test database. It refuses to run unless
// ALLOW_DESTRUCTIVE_TEST_RESET=1 is set, and it refuses outright when
// DATABASE_URL points at a remote host (anything that isn't localhost).
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

if (process.env.ALLOW_DESTRUCTIVE_TEST_RESET !== '1') {
  console.error(
    'test-db-reset: refusing to wipe tables. Set ALLOW_DESTRUCTIVE_TEST_RESET=1 ' +
    'and point DATABASE_URL at a disposable test database first.'
  );
  process.exit(1);
}

const databaseUrl = process.env.DATABASE_URL || '';
let hostname = '';
try { hostname = new URL(databaseUrl).hostname; } catch { /* invalid URL */ }
const isLocal = ['localhost', '127.0.0.1', '::1', ''].includes(hostname);
if (!isLocal) {
  console.error(
    `test-db-reset: refusing to wipe remote database host "${hostname}". ` +
    'Point DATABASE_URL at a local test database first.'
  );
  process.exit(1);
}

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
