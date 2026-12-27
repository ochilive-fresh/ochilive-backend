#!/usr/bin/env node
// Dry run: node scripts/migrate-cloudinary-to-r2.mjs
// Upload at most N unique media assets: node scripts/migrate-cloudinary-to-r2.mjs --run --limit N
// Reads process environment only; it never loads .env or updates database rows.
import { copyFile, rm } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import {
  collectCloudinaryAssets,
  createDatabasePool,
  createR2Client,
  delay,
  downloadUrl,
  ensureLogFile,
  getFfmpegBinary,
  getFfprobeBinary,
  hasFaststartAtoms,
  isCloudinaryUrl,
  headUrl,
  isCopyableSmallMp4,
  logPath,
  makeMigrationKey,
  makePublicUrl,
  makeTempDirectory,
  mimeFromUrl,
  parseArgs,
  probeVideo,
  putFile,
  r2PublicBase,
  requiredEnv,
  retry,
  runTool,
  signedCloudinaryOriginalUrl,
  loadMediaRows,
  writeJsonAtomic,
} from './media-migration-common.mjs';

const MIGRATION_LOG = logPath('migration-log.json');

const validateTool = async (tool, args) => runTool(tool, args);

const getOriginalAccess = async (url) => {
  try {
    return { head: await retry(() => headUrl(url)), accessUrl: url };
  } catch (error) {
    if (![401, 403].includes(error.status) || !isCloudinaryUrl(url)) throw error;
    const signedUrl = signedCloudinaryOriginalUrl(url);
    if (!signedUrl) {
      throw new Error(`Cloudinary returned HTTP ${error.status}; set CLOUDINARY_URL in the process environment for signed original downloads. Do not paste its value.`);
    }
    return { head: await retry(() => headUrl(signedUrl)), accessUrl: signedUrl };
  }
};

const downloadOriginal = async (sourceUrl, accessUrl, destination) => {
  try {
    return await retry(() => downloadUrl(accessUrl, destination));
  } catch (error) {
    if (accessUrl !== sourceUrl || ![401, 403].includes(error.status) || !isCloudinaryUrl(sourceUrl)) throw error;
    const signedUrl = signedCloudinaryOriginalUrl(sourceUrl);
    if (!signedUrl) {
      throw new Error(`Cloudinary returned HTTP ${error.status}; set CLOUDINARY_URL in the process environment for signed original downloads. Do not paste its value.`);
    }
    return retry(() => downloadUrl(signedUrl, destination));
  }
};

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

const createVideoPoster = async (ffmpeg, videoPath, posterPath) => runTool(ffmpeg, [
  '-v', 'error',
  '-y',
  '-i', videoPath,
  '-frames:v', '1',
  '-vf', "scale=w='min(iw,320)':h='min(ih,320)':force_original_aspect_ratio=decrease:force_divisible_by=2",
  '-q:v', '3',
  '-f', 'image2',
  posterPath,
]);

const resizeImage = async (ffmpeg, sourcePath, outputPath, maxDimension) => runTool(ffmpeg, [
  '-v', 'error',
  '-y',
  '-i', sourcePath,
  '-frames:v', '1',
  '-vf', `scale=w='min(iw,${maxDimension})':h='min(ih,${maxDimension})':force_original_aspect_ratio=decrease:force_divisible_by=2`,
  '-q:v', '3',
  '-f', 'image2',
  outputPath,
]);

const assetKey = (asset) => `${asset.resourceType}|${asset.plainUrl}|${asset.posterOnly ? 'poster' : 'media'}`;
const successStatus = (entry) => entry.status === 'uploaded';

async function main() {
  const { run, limit } = parseArgs(process.argv.slice(2));
  requiredEnv(['DATABASE_URL']);
  if (run) requiredEnv(['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_PUBLIC_BASE_URL']);

  const ffmpeg = getFfmpegBinary();
  const ffprobe = getFfprobeBinary();
  if (run) {
    await validateTool(ffmpeg, ['-version']);
    await validateTool(ffprobe, ['-version']);
  }

  const pool = createDatabasePool();
  const log = await ensureLogFile(MIGRATION_LOG, { version: 1, entries: [] });
  if (!Array.isArray(log.entries)) throw new Error('migration-log.json must contain an entries array.');
  const priorSuccess = new Set(log.entries.filter(successStatus).map((entry) => entry.assetKey));
  let r2Client;

  try {
    const assets = collectCloudinaryAssets(await loadMediaRows(pool));
    const pending = assets.filter((asset) => !priorSuccess.has(assetKey(asset)));
    const selected = run ? pending.slice(0, limit) : pending;
    console.log(`Cloudinary assets discovered: ${assets.length}; pending: ${pending.length}; selected: ${selected.length}; mode: ${run ? 'RUN' : 'DRY RUN'}.`);
    if (run) r2Client = createR2Client();

    for (const [index, asset] of selected.entries()) {
      const key = assetKey(asset);
      const entry = {
        assetKey: key,
        resourceType: asset.resourceType,
        sourceUrl: asset.sourceUrl || null,
        plainOriginalUrl: asset.sourceIsCloudinary ? asset.plainUrl : null,
        sourceSizeBytes: null,
        mediaUrl: null,
        mediaSizeBytes: null,
        thumbnailUrl: null,
        thumbnailSizeBytes: null,
        status: 'planned',
        error: null,
        references: [
          ...asset.references.map((reference) => ({ ...reference, newUrl: null })),
          ...asset.posterReferences.map((reference) => ({ ...reference, newUrl: null })),
        ],
        processedAt: new Date().toISOString(),
      };

      try {
        if (!asset.sourceUrl || asset.resourceType === 'thumbnail') {
          throw new Error('A source media URL is not available; Cloudinary thumbnails are never downloaded.');
        }
        const { head, accessUrl } = await getOriginalAccess(asset.sourceUrl);
        entry.sourceSizeBytes = head.size;
        if (!run) {
          entry.status = 'planned';
          log.entries = log.entries.filter((existing) => existing.assetKey !== entry.assetKey);
          log.entries.push(entry);
          await writeJsonAtomic(MIGRATION_LOG, log);
          console.log(`PLAN ${index + 1}/${selected.length}: ${asset.resourceType}, ${asset.references.length} media refs, ${asset.posterReferences.length} poster refs.`);
          await delay(350);
          continue;
        }

        const tempDir = await makeTempDirectory('cloudinary-migration');
        const sourceExt = path.extname(new URL(asset.sourceUrl).pathname) || '.source';
        const sourcePath = path.join(tempDir, `source${sourceExt}`);
        const outputPath = path.join(tempDir, asset.resourceType === 'video' ? 'video.mp4' : 'image.jpg');
        const posterPath = path.join(tempDir, 'thumbnail.jpg');

        try {
          const downloaded = await downloadOriginal(asset.sourceUrl, accessUrl, sourcePath);
          entry.sourceSizeBytes = downloaded.size;

          if (asset.resourceType === 'video' && !asset.posterOnly) {
            const probe = await probeVideo(ffprobe, sourcePath);
            const faststart = await hasFaststartAtoms(sourcePath);
            const copyAsIs = isCopyableSmallMp4(probe, downloaded.size, faststart);
            if (copyAsIs) {
              await copyFile(sourcePath, outputPath);
            } else {
              await encodeVideo(ffmpeg, sourcePath, outputPath);
              if ((await stat(outputPath)).size >= downloaded.size) {
                throw new Error('Re-encoded video was not smaller than its original; upload was not attempted.');
              }
            }
            await createVideoPoster(ffmpeg, outputPath, posterPath);

            const videoKey = makeMigrationKey('videos', 'mp4');
            entry.mediaSizeBytes = await retry(() => putFile(r2Client, videoKey, outputPath, 'video/mp4'));
            entry.mediaUrl = makePublicUrl(r2PublicBase(), videoKey);
            const posterKey = makeMigrationKey('thumbs', 'jpg');
            entry.thumbnailSizeBytes = await retry(() => putFile(r2Client, posterKey, posterPath, 'image/jpeg'));
            entry.thumbnailUrl = makePublicUrl(r2PublicBase(), posterKey);
            for (const reference of entry.references) {
              reference.newUrl = reference.role === 'thumbnail' ? entry.thumbnailUrl : entry.mediaUrl;
            }
          } else if (asset.resourceType === 'image' && !asset.posterOnly) {
            await resizeImage(ffmpeg, sourcePath, outputPath, 1080);
            const imageKey = makeMigrationKey('images', 'jpg');
            entry.mediaSizeBytes = await retry(() => putFile(r2Client, imageKey, outputPath, 'image/jpeg'));
            entry.mediaUrl = makePublicUrl(r2PublicBase(), imageKey);

            if (asset.posterReferences.length) {
              await resizeImage(ffmpeg, outputPath, posterPath, 320);
              const posterKey = makeMigrationKey('thumbs', 'jpg');
              entry.thumbnailSizeBytes = await retry(() => putFile(r2Client, posterKey, posterPath, 'image/jpeg'));
              entry.thumbnailUrl = makePublicUrl(r2PublicBase(), posterKey);
            }
            for (const reference of entry.references) reference.newUrl = entry.mediaUrl;
            for (const reference of entry.references.filter((item) => item.role === 'thumbnail')) {
              reference.newUrl = entry.thumbnailUrl || entry.mediaUrl;
            }
          } else if (asset.resourceType === 'video' && asset.posterOnly) {
            await createVideoPoster(ffmpeg, sourcePath, posterPath);
            const posterKey = makeMigrationKey('thumbs', 'jpg');
            entry.thumbnailSizeBytes = await retry(() => putFile(r2Client, posterKey, posterPath, 'image/jpeg'));
            entry.thumbnailUrl = makePublicUrl(r2PublicBase(), posterKey);
            for (const reference of entry.references) reference.newUrl = entry.thumbnailUrl;
          } else if (asset.resourceType === 'image' && asset.posterOnly) {
            await resizeImage(ffmpeg, sourcePath, posterPath, 320);
            const posterKey = makeMigrationKey('thumbs', 'jpg');
            entry.thumbnailSizeBytes = await retry(() => putFile(r2Client, posterKey, posterPath, 'image/jpeg'));
            entry.thumbnailUrl = makePublicUrl(r2PublicBase(), posterKey);
            for (const reference of entry.references) reference.newUrl = entry.thumbnailUrl;
          } else if (['raw', 'audio'].includes(asset.resourceType) && !asset.posterOnly) {
            const extension = path.extname(new URL(asset.sourceUrl).pathname).slice(1) || 'bin';
            const rawKey = makeMigrationKey(asset.resourceType === 'audio' ? 'messages' : 'raw', extension);
            const contentType = head.contentType || downloaded.contentType || mimeFromUrl(asset.sourceUrl);
            entry.mediaSizeBytes = await retry(() => putFile(r2Client, rawKey, sourcePath, contentType));
            entry.mediaUrl = makePublicUrl(r2PublicBase(), rawKey);
            for (const reference of entry.references) reference.newUrl = entry.mediaUrl;
          } else {
            throw new Error(`Unsupported source type: ${asset.resourceType}.`);
          }

          entry.status = 'uploaded';
        } finally {
          await rm(tempDir, { recursive: true, force: true });
        }
      } catch (error) {
        entry.status = 'failed';
        entry.error = error?.message || String(error);
      }

      log.entries = log.entries.filter((existing) => existing.assetKey !== entry.assetKey);
      log.entries.push(entry);
      await writeJsonAtomic(MIGRATION_LOG, log);
      console.log(`${entry.status.toUpperCase()} ${index + 1}/${selected.length}: ${entry.resourceType}, media ${entry.mediaSizeBytes ?? '-'} bytes, poster ${entry.thumbnailSizeBytes ?? '-'} bytes.`);
      await delay(350);
    }

    const counts = log.entries.reduce((result, entry) => {
      result[entry.status] = (result[entry.status] || 0) + 1;
      return result;
    }, {});
    console.log(`Log: ${path.basename(MIGRATION_LOG)}; totals: ${JSON.stringify(counts)}.`);
  } finally {
    await pool.end();
    if (r2Client) r2Client.destroy();
  }
}

main().catch((error) => {
  console.error(error?.message || String(error));
  process.exitCode = 1;
});
