#!/usr/bin/env node
// Dry run: node scripts/shrink-r2-videos.mjs
// Upload at most N new encodes: node scripts/shrink-r2-videos.mjs --run --limit N
// Reads process environment only; originals and database URLs are never changed here.
import { rm } from 'node:fs';
import { copyFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  canonicalUrl,
  createDatabasePool,
  createR2Client,
  delay,
  downloadR2Object,
  ensureLogFile,
  getFfmpegBinary,
  getFfprobeBinary,
  indexStoredMediaReferences,
  isCopyableSmallMp4,
  listR2Objects,
  loadMediaRows,
  logPath,
  makeMigrationKey,
  makePublicUrl,
  makeTempDirectory,
  MEDIA_LIMIT_BYTES,
  parseArgs,
  probeVideo,
  putFile,
  r2Bucket,
  r2PublicBase,
  requiredEnv,
  retry,
  runTool,
  writeJsonAtomic,
  hasFaststartAtoms,
} from './media-migration-common.mjs';

const SHRINK_LOG = logPath('shrink-log.json');
const VIDEO_EXTENSION = /\.(mp4|mov|webm|m4v|3gp)$/i;

const encodeVideo = async (ffmpeg, sourcePath, outputPath) => runTool(ffmpeg, [
  '-v', 'error',
  '-y',
  '-i', sourcePath,
  '-map', '0:v:0',
  '-map', '0:a:0?',
  '-vf', 'scale=720:720:force_original_aspect_ratio=decrease:force_divisible_by=2',
  '-c:v', 'libx264',
  '-preset', 'medium',
  '-crf', '28',
  '-pix_fmt', 'yuv420p',
  '-c:a', 'aac',
  '-b:a', '96k',
  '-movflags', '+faststart',
  '-sn',
  '-dn',
  outputPath,
]);

const createPoster = async (ffmpeg, videoPath, posterPath) => runTool(ffmpeg, [
  '-v', 'error',
  '-y',
  '-i', videoPath,
  '-frames:v', '1',
  '-vf', "scale=w='min(iw,320)':h='min(ih,320)':force_original_aspect_ratio=decrease:force_divisible_by=2",
  '-q:v', '3',
  '-f', 'image2',
  posterPath,
]);

const adMediaUrls = async (pool) => {
  const result = await pool.query('SELECT "mediaUrl", "posterUrl", "logoUrl" FROM "Ad"');
  return new Set(result.rows.flatMap((row) => [row.mediaUrl, row.posterUrl, row.logoUrl])
    .filter((url) => typeof url === 'string' && url)
    .map(canonicalUrl));
};

async function main() {
  const { run, limit } = parseArgs(process.argv.slice(2));
  requiredEnv(['DATABASE_URL', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_PUBLIC_BASE_URL']);
  const ffmpeg = getFfmpegBinary();
  const ffprobe = getFfprobeBinary();
  if (run) {
    await runTool(ffmpeg, ['-version']);
    await runTool(ffprobe, ['-version']);
  }

  const pool = createDatabasePool();
  const r2Client = createR2Client();
  const log = await ensureLogFile(SHRINK_LOG, { version: 1, entries: [] });
  if (!Array.isArray(log.entries)) throw new Error('shrink-log.json must contain an entries array.');
  const priorSuccess = new Set(log.entries.filter((entry) => entry.status === 'uploaded').map((entry) => entry.key));

  try {
    const [objects, rowsByTable, excludedAdUrls] = await Promise.all([
      listR2Objects(r2Client),
      loadMediaRows(pool),
      adMediaUrls(pool),
    ]);
    const referenceIndex = indexStoredMediaReferences(rowsByTable);
    const candidates = objects
      .filter((object) => VIDEO_EXTENSION.test(object.Key || '') && Number(object.Size || 0) > MEDIA_LIMIT_BYTES)
      .filter((object) => !String(object.Key || '').toLowerCase().includes('/ads/'))
      .filter((object) => !excludedAdUrls.has(canonicalUrl(makePublicUrl(r2PublicBase(), object.Key))))
      .sort((left, right) => Number(right.Size || 0) - Number(left.Size || 0))
      .filter((object) => !priorSuccess.has(object.Key));
    const selected = run ? candidates.slice(0, limit) : candidates;

    console.log(`Large R2 videos: ${candidates.length}; selected: ${selected.length}; mode: ${run ? 'RUN' : 'DRY RUN'}.`);
    for (const [index, object] of selected.entries()) {
      const oldUrl = makePublicUrl(r2PublicBase(), object.Key);
      const references = referenceIndex.get(canonicalUrl(oldUrl)) || [];
      const entry = {
        key: object.Key,
        oldUrl,
        newUrl: null,
        sourceSizeBytes: Number(object.Size || 0),
        outputSizeBytes: null,
        thumbnailUrl: null,
        thumbnailSizeBytes: null,
        status: 'planned',
        error: null,
        references,
        processedAt: new Date().toISOString(),
      };

      if (!run) {
        log.entries = log.entries.filter((existing) => existing.key !== entry.key);
        log.entries.push(entry);
        await writeJsonAtomic(SHRINK_LOG, log);
        console.log(`PLAN ${index + 1}/${selected.length}: ${entry.sourceSizeBytes} bytes, ${references.length} stored refs.`);
        await delay(250);
        continue;
      }

      try {
        const tempDir = await makeTempDirectory('r2-shrink');
        const sourcePath = path.join(tempDir, `source${path.extname(object.Key) || '.video'}`);
        const videoPath = path.join(tempDir, 'shrunk.mp4');
        const posterPath = path.join(tempDir, 'thumbnail.jpg');
        try {
          const downloaded = await retry(() => downloadR2Object(r2Client, object.Key, sourcePath));
          entry.sourceSizeBytes = downloaded.size;
          const probe = await probeVideo(ffprobe, sourcePath);
          const faststart = await hasFaststartAtoms(sourcePath);
          const copyAsIs = isCopyableSmallMp4(probe, downloaded.size, faststart);
          if (copyAsIs) await copyFile(sourcePath, videoPath);
          else {
            await encodeVideo(ffmpeg, sourcePath, videoPath);
            if ((await stat(videoPath)).size >= downloaded.size) {
              throw new Error('Re-encoded video was not smaller than its original; upload was not attempted.');
            }
          }
          await createPoster(ffmpeg, videoPath, posterPath);
          const videoKey = makeMigrationKey('shrunk-videos', 'mp4');
          entry.outputSizeBytes = await retry(() => putFile(r2Client, videoKey, videoPath, 'video/mp4'));
          entry.newUrl = makePublicUrl(r2PublicBase(), videoKey);
          const posterKey = makeMigrationKey('thumbs', 'jpg');
          entry.thumbnailSizeBytes = await retry(() => putFile(r2Client, posterKey, posterPath, 'image/jpeg'));
          entry.thumbnailUrl = makePublicUrl(r2PublicBase(), posterKey);
          entry.status = 'uploaded';
          entry.references = references.map((reference) => ({
            ...reference,
            newUrl: /thumbnail/i.test(reference.field) ? entry.thumbnailUrl : entry.newUrl,
          }));
        } finally {
          await rm(tempDir, { recursive: true, force: true });
        }
      } catch (error) {
        entry.status = 'failed';
        entry.error = error?.message || String(error);
      }

      log.entries = log.entries.filter((existing) => existing.key !== entry.key);
      log.entries.push(entry);
      await writeJsonAtomic(SHRINK_LOG, log);
      console.log(`${entry.status.toUpperCase()} ${index + 1}/${selected.length}: ${entry.sourceSizeBytes} -> ${entry.outputSizeBytes ?? '-'} bytes.`);
      await delay(350);
    }

    const counts = log.entries.reduce((result, entry) => {
      result[entry.status] = (result[entry.status] || 0) + 1;
      return result;
    }, {});
    console.log(`Log: ${path.basename(SHRINK_LOG)}; totals: ${JSON.stringify(counts)}.`);
  } finally {
    await pool.end();
    r2Client.destroy();
  }
}

main().catch((error) => {
  console.error(error?.message || String(error));
  process.exitCode = 1;
});
