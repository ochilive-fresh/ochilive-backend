// One-time backfill: creates the active announcement's Alerts-tab entry for
// every existing user. Idempotent — safe to run twice.
//
//   node scripts/backfill-announcement.js          # apply
//   node scripts/backfill-announcement.js --dry-run # print how many would get it

require('dotenv').config();
const prisma = require('../src/db/prisma');
const { getActiveAnnouncement } = require('../src/config/announcements');
const { EXCLUDED_USERNAMES } = require('../src/config/prizeClaims');

const dryRun = process.argv.includes('--dry-run');

const main = async () => {
  const announcement = getActiveAnnouncement();
  if (!announcement) {
    console.log('No active announcement (ACTIVE_ANNOUNCEMENT_ID is empty). Nothing to do.');
    return;
  }

  const users = await prisma.user.findMany({
    select: { id: true, username: true },
  });
  const eligible = users.filter((user) => !EXCLUDED_USERNAMES.has(String(user.username || '').toLowerCase()));

  const existing = await prisma.notification.findMany({
    where: { type: 'announcement', announcementId: announcement.id },
    select: { recipientId: true },
  });
  const already = new Set(existing.map((row) => row.recipientId));
  const pending = eligible.filter((user) => !already.has(user.id));

  console.log(`Announcement: ${announcement.id}`);
  console.log(`Users total: ${users.length} | skipped (seed/team): ${users.length - eligible.length}`);
  console.log(`${dryRun ? 'Would create' : 'Creating'} alerts for: ${pending.length} user(s)`);

  if (!dryRun) {
    const { ensureAnnouncementAlert } = require('../src/services/announcementStore');
    let created = 0;
    for (const user of pending) {
      const result = await ensureAnnouncementAlert(user.id, { username: user.username });
      if (result) created += 1;
    }
    console.log(`Done. Alerts created: ${created}`);
  } else {
    console.log('Dry run — no changes written.');
  }
};

main()
  .catch((error) => {
    console.error('Backfill failed:', error?.message || error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
