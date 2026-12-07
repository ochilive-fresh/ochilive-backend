// Rewrites stored Cloudinary video URLs from f_auto to f_mp4 so every browser
// gets an H.264 MP4 instead of QuickTime/MOV. Idempotent and non-destructive:
// only the URL string changes; Cloudinary transcodes on delivery.
// Usage: node scripts/fix-video-urls.js [--apply]
const prisma = require('../src/db/prisma');

const MODELS = [
  { name: 'Video', fields: ['mediaUrl'] },
  { name: 'RoomPost', fields: ['mediaUrl'] },
  { name: 'Ad', fields: ['mediaUrl'] },
];

const needsFix = (url) =>
  typeof url === 'string' && url.includes('/video/upload/') && url.includes('/f_auto/');

const fix = (url) => url.replace('/f_auto/', '/f_mp4/');

(async () => {
  const apply = process.argv.includes('--apply');
  let total = 0;
  for (const { name, fields } of MODELS) {
    const delegate = prisma[name.charAt(0).toLowerCase() + name.slice(1)];
    if (!delegate?.findMany) { console.log(`${name}: no delegate, skipped`); continue; }
    const rows = await delegate.findMany({ select: { id: true, ...Object.fromEntries(fields.map((f) => [f, true])) } });
    for (const row of rows) {
      for (const field of fields) {
        const url = row[field];
        if (!needsFix(url)) continue;
        total += 1;
        console.log(`${name} ${row.id} ${field}: ${url.slice(0, 110)}`);
        if (apply) {
          await delegate.update({ where: { id: row.id }, data: { [field]: fix(url) } });
        }
      }
    }
  }
  console.log(`\n${total} URL(s) ${apply ? 'updated' : 'need updating (dry run — pass --apply)'}.`);
  await prisma.$disconnect();
})().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
