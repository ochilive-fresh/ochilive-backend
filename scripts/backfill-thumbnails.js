#!/usr/bin/env node
/**
 * Backfill missing video thumbnails.
 *
 * Finds published video posts whose thumbnailUrl is empty, missing, or just
 * the video URL itself (the old fallback that made profile grids mount <video>
 * elements). For each one: downloads the video, extracts a ~320px JPEG frame
 * with ffmpeg, uploads it to R2 as a thumbnail, and updates thumbnailUrl.
 *
 * DRY-RUN BY DEFAULT — prints exactly what it would do. Pass --apply to write.
 *
 * Usage (run from ochilive-backend/):
 *   node scripts/backfill-thumbnails.js            # dry run: list affected posts
 *   node scripts/backfill-thumbnails.js --apply    # generate + upload + update
 *   node scripts/backfill-thumbnails.js --id video_abc --apply   # single post
 *
 * Requires for --apply: ffmpeg + ffprobe on PATH (or FFMPEG_PATH/FFPROBE_PATH),
 * R2_* and DATABASE_URL env vars (already in .env).
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { execFile } = require('child_process');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const prisma = require('../src/db/prisma');
const r2 = require('../src/services/r2Service');

const APPLY = process.argv.includes('--apply');
const ONLY_ID = (() => {
  const i = process.argv.indexOf('--id');
  return i > -1 ? process.argv[i + 1] : null;
})();
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

const VIDEO_URL_RE = /\.(mp4|webm|mov|m4v|3gp)(\?|#|$)/i;

const isBadThumb = (post) => {
  const thumb = String(post.thumbnailUrl || '').trim();
  if (!thumb) return true;
  if (thumb === String(post.mediaUrl || '').trim()) return true;
  return VIDEO_URL_RE.test(thumb);
};

// Client-side fallback thumbnails are flat ~3KB JPEGs; real extracted frames
// are 15KB+. Anything under PLACEHOLDER_MAX_BYTES is a generated placeholder,
// not an actual video frame.
const PLACEHOLDER_MAX_BYTES = 10 * 1024;

const isPlaceholderThumb = async (post) => {
  const thumb = String(post.thumbnailUrl || '').trim();
  if (!thumb || isBadThumb(post)) return false;
  try {
    const res = await fetch(thumb, { method: 'HEAD' });
    const len = Number(res.headers.get('content-length') || 0);
    return len > 0 && len < PLACEHOLDER_MAX_BYTES;
  } catch {
    return false;
  }
};

const run = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 120000 }, (error, stdout, stderr) => {
    if (error) reject(new Error(`${cmd} failed: ${stderr || error.message}`));
    else resolve(stdout);
  });
});

const extractFrame = async (videoUrl, outPath) => {
  // Seek ~1s in (or 10% for short clips) so we skip black lead-in frames.
  const probe = await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', videoUrl]).catch(() => '');
  const duration = Number(String(probe).trim()) || 0;
  const seek = duration > 2 ? Math.min(1, duration * 0.1) : 0;
  await run(FFMPEG, [
    '-y', '-ss', String(seek), '-i', videoUrl,
    '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', outPath,
  ]);
  const stat = await fsp.stat(outPath).catch(() => null);
  if (!stat?.size) throw new Error('ffmpeg produced no frame');
  return fs.readFileSync(outPath);
};

(async () => {
  if (!r2.isConfigured()) {
    console.error('R2 is not configured — set R2_* env vars.');
    process.exit(1);
  }

  const where = {
    type: 'video',
    status: 'published',
    ...(ONLY_ID ? { id: ONLY_ID } : {}),
  };
  const posts = await prisma.video.findMany({
    where,
    select: { id: true, creatorId: true, title: true, mediaUrl: true, thumbnailUrl: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const affected = posts.filter(isBadThumb);
  // Also catch client-generated placeholder thumbnails (tiny flat JPEGs).
  for (const post of posts) {
    if (affected.includes(post)) continue;
    if (await isPlaceholderThumb(post)) affected.push(post);
  }

  console.log(`${posts.length} video posts scanned, ${affected.length} missing a real thumbnail.`);
  if (!affected.length) {
    await prisma.$disconnect();
    return;
  }

  if (!APPLY) {
    console.log('\nDRY RUN — nothing will be changed. Sample:');
    affected.slice(0, 10).forEach((p) => {
      console.log(` - ${p.id}  thumb=${p.thumbnailUrl ? 'video-url' : '(empty)'}  ${String(p.title || '').slice(0, 40)}`);
    });
    if (affected.length > 10) console.log(` ... and ${affected.length - 10} more`);
    console.log('\nRe-run with --apply to generate thumbnails and update thumbnailUrl.');
    await prisma.$disconnect();
    return;
  }

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ochi-thumb-'));
  let done = 0;
  let failed = 0;
  for (const post of affected) {
    const framePath = path.join(tmpDir, `${post.id}.jpg`);
    try {
      const buffer = await extractFrame(post.mediaUrl, framePath);
      const uploaded = await r2.uploadBuffer({
        userId: post.creatorId || 'system',
        kind: 'thumb',
        resourceType: 'image',
        contentType: 'image/jpeg',
        fileName: `${post.id}.jpg`,
        buffer,
      });
      await prisma.video.update({ where: { id: post.id }, data: { thumbnailUrl: uploaded.publicUrl } });
      done += 1;
      console.log(`ok  ${post.id}`);
    } catch (error) {
      failed += 1;
      console.warn(`ERR ${post.id}: ${error.message}`);
    } finally {
      await fsp.unlink(framePath).catch(() => {});
    }
  }
  await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  console.log(`\nDone: ${done} thumbnails backfilled, ${failed} failed.`);
  await prisma.$disconnect();
})().catch(async (error) => {
  console.error('backfill failed:', error.message);
  await prisma.$disconnect();
  process.exit(1);
});
