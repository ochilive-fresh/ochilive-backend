import 'dotenv/config';
import { createRequire } from 'node:module';
import {
  S3Client,
  ListObjectsV2Command,
  PutObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
const env = (name) => String(process.env[name] || '').trim();

const args = new Set(process.argv.slice(2));
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='));
const limit = limitArg ? Number(limitArg.split('=')[1]) : Infinity;
const dryRun = args.has('--dry-run');
const allowDbWrite = args.has('--allow-db-write');
const allowProductionDb = args.has('--allow-production-db');

function findTool(name) {
  const fromPath = spawnSync(name, ['-version'], { encoding: 'utf8' });
  if (fromPath.status === 0) return name;
  const localAppData = env('LOCALAPPDATA');
  if (!localAppData) return null;
  const packagesDir = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
  if (!existsSync(packagesDir)) return null;
  const result = spawnSync('where', ['/r', packagesDir, `${name}.exe`], { encoding: 'utf8' });
  return String(result.stdout || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || null;
}

function isLocalDatabaseUrl() {
  const url = env('DATABASE_URL');
  if (!url) return false;
  return /@(?:localhost|127\.0\.0\.1|\[?::1\]?)[/:]/i.test(url);
}

async function main() {
  const required = [
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_BUCKET',
    'R2_PUBLIC_BASE_URL',
  ];
  const missing = required.filter((name) => !env(name));
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  if (!dryRun && !allowDbWrite) {
    throw new Error('Use --dry-run or add --allow-db-write. Database updates are disabled by default.');
  }
  if (!dryRun && allowDbWrite && !isLocalDatabaseUrl() && !allowProductionDb) {
    throw new Error('DATABASE_URL is not local. Add --allow-production-db only when production writes are explicitly approved.');
  }

  const ffmpeg = findTool('ffmpeg');
  const ffprobe = findTool('ffprobe');
  if (!ffmpeg || !ffprobe) throw new Error('ffmpeg and ffprobe are required.');

  const prisma = new PrismaClient();
  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env('R2_ACCESS_KEY_ID'),
      secretAccessKey: env('R2_SECRET_ACCESS_KEY'),
    },
  });
  const publicBase = env('R2_PUBLIC_BASE_URL').replace(/\/+$/, '');
  const tempDir = path.join(os.tmpdir(), 'ochilive-reencode');
  mkdirSync(tempDir, { recursive: true });

  try {
    const objects = [];
    let continuationToken;
    do {
      const page = await client.send(new ListObjectsV2Command({
        Bucket: env('R2_BUCKET'),
        ContinuationToken: continuationToken,
      }));
      for (const object of page.Contents || []) {
        if (/\.(mp4|mov|webm|m4v|3gp)$/i.test(object.Key || '') &&
            Number(object.Size || 0) > 15 * 1024 * 1024) {
          objects.push(object);
        }
      }
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (continuationToken);

    objects.sort((a, b) => Number(b.Size || 0) - Number(a.Size || 0));

    const posts = await prisma.video.findMany({
      select: {
        id: true,
        title: true,
        mediaUrl: true,
        optimizedMediaUrl: true,
      },
      where: {
        OR: [
          { optimizedMediaUrl: null },
          { optimizedMediaUrl: '' },
        ],
      },
    });

    const selected = [];
    for (const object of objects) {
      const post = posts.find((item) =>
        item.mediaUrl.includes(object.Key)
      );
      if (!post) continue;
      selected.push({ object, post });
      if (selected.length >= limit) break;
    }

    if (!selected.length) {
      console.log('No matching large videos need re-encoding.');
      return;
    }

    let originalTotal = 0;
    let optimizedTotal = 0;

    for (const { object, post } of selected) {
      const originalSize = Number(object.Size || 0);
      originalTotal += originalSize;
      const publicUrl = `${publicBase}/${String(object.Key).split('/').map(encodeURIComponent).join('/')}`;
      console.log(`${dryRun ? '[DRY RUN]' : '[ENCODE]'} ${post.id}\t${post.title || '(untitled)'}\t${(originalSize / 1024 / 1024).toFixed(2)} MB`);
      if (dryRun) continue;

      const response = await fetch(publicUrl);
      if (!response.ok) throw new Error(`Could not download source for post ${post.id}: HTTP ${response.status}`);
      const sourceBuffer = Buffer.from(await response.arrayBuffer());
      const stamp = `${Date.now()}-${post.id.replace(/[^a-z0-Z0-9_-]/g, '').slice(0, 40)}`;
      const sourcePath = path.join(tempDir, `${stamp}-source${path.extname(object.Key) || '.mp4'}`);
      const outputPath = path.join(tempDir, `${stamp}-720p.mp4`);
      const posterPath = path.join(tempDir, `${stamp}-poster.jpg`);
      require('node:fs').writeFileSync(sourcePath, sourceBuffer);

      try {
        const probe = spawnSync(ffprobe, [
          '-v', 'error',
          '-show_entries', 'format=duration',
          '-of', 'default=noprint_wrappers=1:noprint_wrappers=1',
          sourcePath,
        ], { encoding: 'utf8' });
        if (probe.status !== 0) throw new Error(`ffprobe failed for post ${post.id}`);

        const encode = spawnSync(ffmpeg, [
          '-y',
          '-i', sourcePath,
          '-vf', 'scale=w=720:h=-2:force_original_aspect_ratio=decrease:force_divisible_by=2',
          '-c:v', 'libx264',
          '-preset', 'medium',
          '-b:v', '2M',
          '-maxrate', '2M',
          '-bufsize', '4M',
          '-pix_fmt', 'yuv420p',
          '-c:a', 'aac',
          '-b:a', '128k',
          '-movflags', '+faststart',
          outputPath,
        ], { encoding: 'utf8' });
        if (encode.status !== 0) {
          const detail = String(encode.stderr || encode.stdout || '').trim().slice(-4000);
          throw new Error(`ffmpeg failed for post ${post.id}${detail ? `:\n${detail}` : ''}`);
        }

        const poster = spawnSync(ffmpeg, [
          '-y',
          '-i', sourcePath,
          '-ss', '1',
          '-frames:v', '1',
          '-vf', 'scale=w=720:h=-2',
          posterPath,
        ], { encoding: 'utf8' });
        if (poster.status !== 0) throw new Error(`Poster generation failed for post ${post.id}`);

        const videoKey = `ochi-live/optimized/videos/${stamp}.mp4`;
        const posterKey = `ochi-live/optimized/thumbs/${stamp}.jpg`;
        await client.send(new PutObjectCommand({
          Bucket: env('R2_BUCKET'),
          Key: videoKey,
          Body: readFileSync(outputPath),
          ContentType: 'video/mp4',
          CacheControl: 'public, max-age=31536000, immutable',
        }));
        await client.send(new PutObjectCommand({
          Bucket: env('R2_BUCKET'),
          Key: posterKey,
          Body: readFileSync(posterPath),
          ContentType: 'image/jpeg',
          CacheControl: 'public, max-age=31536000, immutable',
        }));

        await prisma.video.update({
          where: { id: post.id },
          data: {
            optimizedMediaUrl: `${publicBase}/${videoKey.split('/').map(encodeURIComponent).join('/')}`,
            optimizedThumbnailUrl: `${publicBase}/${posterKey.split('/').map(encodeURIComponent).join('/')}`,
          },
        });

        const optimizedSize = statSync(outputPath).size;
        optimizedTotal += optimizedSize;
        console.log(`Updated post ${post.id}: ${(optimizedSize / 1024 / 1024).toFixed(2)} MB`);
      } finally {
        for (const file of [sourcePath, outputPath, posterPath]) {
          if (existsSync(file)) unlinkSync(file);
        }
      }
    }

    if (!dryRun) {
      console.log(`Original selected total: ${(originalTotal / 1024 / 1024).toFixed(2)} MB`);
      console.log(`Optimized selected total: ${(optimizedTotal / 1024 / 1024).toFixed(2)} MB`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
