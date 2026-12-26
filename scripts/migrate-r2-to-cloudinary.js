/**
 * Migrate Cloudflare R2-hosted videos to Cloudinary.
 *
 * For every Video row whose mediaUrl points at R2 (r2.dev or the
 * media.ochilive.cc custom domain), this script asks Cloudinary to fetch the
 * file directly from the public R2 URL, then rewrites mediaUrl /
 * thumbnailUrl to Cloudinary optimized-delivery URLs.
 *
 * Safety properties:
 *   - R2 objects are NEVER deleted; the bucket keeps every original.
 *   - Every rewritten row's previous URLs are recorded in
 *     .migrate-state.json, so the migration is fully reversible.
 *   - Resumable: already-migrated rows are skipped via the state file.
 *   - Dry-run by default-ish: pass --dry-run to only list the plan.
 *
 * Usage:
 *   node scripts/migrate-r2-to-cloudinary.js --dry-run
 *   node scripts/migrate-r2-to-cloudinary.js --limit=5
 *   node scripts/migrate-r2-to-cloudinary.js --allow-production-db
 */
require('dotenv').config();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PrismaClient } = require('@prisma/client');
const cloudinary = require('cloudinary').v2;
const {
  getOptimizedMediaUrl,
  getVideoThumbnailUrl,
  getFeedVideoEagerTransformation,
} = require('../src/services/cloudinaryService');

const STATE_FILE = path.join(__dirname, '.migrate-r2-to-cloudinary-state.json');
const R2_HOST_PATTERN = /r2\.dev|media\.ochilive\.cc/;

const args = new Set(process.argv.slice(2));
const limitArg = process.argv.find((a) => a.startsWith('--limit='));
const limit = limitArg ? Number(limitArg.split('=')[1]) : Infinity;
const dryRun = args.has('--dry-run');
const allowDbWrite = args.has('--allow-db-write');
const allowProductionDb = args.has('--allow-production-db');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|heic|heif)(\?|$)/i;
const resourceTypeFor = (url) => (IMAGE_EXT.test(String(url || '')) ? 'image' : 'video');

const loadState = () => {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
  catch { return { migrated: {}, failed: {} }; }
};
const saveState = (state) => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));

const main = async () => {
  const databaseUrl = String(process.env.DATABASE_URL || '');
  const isProdDb = /neon\.tech|supabase\.co|pooler\.supabase/i.test(databaseUrl) && !/localhost|127\.0\.0\.1/.test(databaseUrl);
  if (isProdDb && !allowProductionDb) {
    console.error('Refusing to run against a remote database without --allow-production-db.');
    process.exit(1);
  }
  if (!dryRun && !allowDbWrite) {
    console.error('Refusing to write to the database without --allow-db-write.');
    process.exit(1);
  }
  if (!process.env.CLOUDINARY_URL) {
    console.error('CLOUDINARY_URL is not set in .env.');
    process.exit(1);
  }

  cloudinary.config({ secure: true });
  const prisma = new PrismaClient();
  const state = loadState();

  const videos = await prisma.video.findMany({
    where: {
      mediaUrl: { contains: 'ochi-live' },
      OR: [
        { mediaUrl: { contains: 'r2.dev' } },
        { mediaUrl: { contains: 'media.ochilive.cc' } },
      ],
    },
    select: { id: true, mediaUrl: true, thumbnailUrl: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });

  const pending = videos.filter((v) => R2_HOST_PATTERN.test(v.mediaUrl || '') && !state.migrated[v.id]);
  console.log(`Found ${videos.length} R2-hosted videos; ${pending.length} pending migration${dryRun ? ' (dry run)' : ''}.`);

  let done = 0;
  let failed = 0;
  for (const video of pending.slice(0, limit)) {
    const mediaUrl = video.mediaUrl;
    const resourceType = resourceTypeFor(mediaUrl);
    try {
      // HEAD-check the source still exists before handing it to Cloudinary.
      const head = await fetch(mediaUrl, { method: 'HEAD' });
      if (!head.ok) {
        console.log(`  SKIP ${video.id}: source returned ${head.status}`);
        state.failed[video.id] = { reason: `source ${head.status}`, at: new Date().toISOString() };
        failed++;
        continue;
      }

      if (dryRun) {
        console.log(`  PLAN ${video.id}: ${mediaUrl}`);
        done++;
        continue;
      }

      // Cloudinary fetches the file server-side — no bytes pass through here.
      let result;
      try {
        result = await cloudinary.uploader.upload(mediaUrl, {
          resource_type: resourceType,
          folder: 'ochilive/migrated',
          use_filename: false,
          unique_filename: true,
          overwrite: false,
          // Keep the original codec where possible; delivery URLs below apply
          // q_auto:eco / f_auto / 720px transformations for mobile data.
          ...(resourceType === 'video' ? { video_codec: 'auto' } : {}),
        });
      } catch (uploadError) {
        // Large videos exceed Cloudinary's synchronous fetch-processing limit.
        // Fallback: download locally and use chunked upload, which handles
        // big files and lets Cloudinary transcode asynchronously.
        if (!/too large|eager_async/i.test(uploadError?.message || '')) throw uploadError;
        console.log(`  RETRY ${video.id}: large file, using chunked upload`);
        const tmpFile = path.join(os.tmpdir(), `ochi-migrate-${video.id}.${resourceType === 'video' ? 'mp4' : 'img'}`);
        const download = await fetch(mediaUrl);
        if (!download.ok || !download.body) throw new Error(`download failed: ${download.status}`);
        fs.writeFileSync(tmpFile, Buffer.from(await download.arrayBuffer()));
        try {
          result = await cloudinary.uploader.upload(tmpFile, {
            resource_type: resourceType,
            folder: 'ochilive/migrated',
            use_filename: false,
            unique_filename: true,
            overwrite: false,
            chunk_size: 20 * 1024 * 1024,
            // No video_codec:'auto' — forcing a codec transcode during upload
            // is what triggers the "too large to process synchronously"
            // error on big files. Instead queue the exact delivery
            // transformation (540p mp4 q_auto:eco, capped at 600 kbps) as an async eager job;
            // the stored original stays untouched and the derived variant is
            // generated in the background.
            ...(resourceType === 'video'
              ? { eager: [getFeedVideoEagerTransformation()], eager_async: true }
              : {}),
          });
        } finally {
          try { fs.unlinkSync(tmpFile); } catch { /* best effort */ }
        }
      }
      if (!result?.public_id) throw new Error('Cloudinary returned no public_id');

      const newMediaUrl = getOptimizedMediaUrl(result.public_id, resourceType);
      const newThumbUrl = resourceType === 'video'
        ? getVideoThumbnailUrl(result.public_id)
        : result.secure_url;

      await prisma.video.update({
        where: { id: video.id },
        data: { mediaUrl: newMediaUrl, thumbnailUrl: newThumbUrl },
      });

      state.migrated[video.id] = {
        oldMediaUrl: mediaUrl,
        oldThumbnailUrl: video.thumbnailUrl,
        newMediaUrl,
        newThumbnailUrl: newThumbUrl,
        publicId: result.public_id,
        bytes: result.bytes,
        at: new Date().toISOString(),
      };
      saveState(state);
      done++;
      console.log(`  OK ${video.id} -> ${result.public_id} (${Math.round((result.bytes || 0) / 1024)} KB)`);
    } catch (error) {
      state.failed[video.id] = { reason: error?.message || String(error), at: new Date().toISOString() };
      saveState(state);
      failed++;
      console.log(`  FAIL ${video.id}: ${error?.message || error}`);
    }
    await sleep(400); // be polite to Cloudinary's fetch queue
  }

  console.log(`Done. migrated=${done} failed=${failed} remaining=${Math.max(0, pending.length - done - failed)}`);
  await prisma.$disconnect();
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
