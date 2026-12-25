import 'dotenv/config';
import { createRequire } from 'node:module';
import { readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  S3Client,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const env = (name) => String(process.env[name] || '').trim();

function findFfprobe() {
  const fromPath = spawnSync('ffprobe', ['-version'], { encoding: 'utf8' });
  if (fromPath.status === 0) return 'ffprobe';

  const localAppData = env('LOCALAPPDATA');
  if (!localAppData) return null;
  const packagesDir = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
  if (!existsSync(packagesDir)) return null;
  const result = spawnSync('where', ['/r', packagesDir, 'ffprobe.exe'], { encoding: 'utf8' });
  const candidate = String(result.stdout || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return candidate || null;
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
  if (missing.length) {
    throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  }

  const prisma = new PrismaClient();
  const ffprobe = findFfprobe();

  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env('R2_ACCESS_KEY_ID'),
      secretAccessKey: env('R2_SECRET_ACCESS_KEY'),
    },
  });

  try {
    const objects = [];
    let continuationToken;
    do {
      const page = await client.send(new ListObjectsV2Command({
        Bucket: env('R2_BUCKET'),
        ContinuationToken: continuationToken,
      }));
      for (const object of page.Contents || []) {
        if (/\.(mp4|mov|webm|m4v|3gp)$/i.test(object.Key || '')) {
          objects.push(object);
        }
      }
      continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (continuationToken);

    const posts = await prisma.video.findMany({
      select: {
        id: true,
        title: true,
        mediaUrl: true,
        thumbnailUrl: true,
        optimizedMediaUrl: true,
        optimizedThumbnailUrl: true,
      },
    });

    const publicBase = env('R2_PUBLIC_BASE_URL').replace(/\/+$/, '');
    const rows = [];
    let totalSize = 0;
    let countOver15MB = 0;
    let estimatedSize = 0;
    let durationMeasuredCount = 0;

    for (const object of objects) {
      const size = Number(object.Size || 0);
      totalSize += size;
      if (size > 15 * 1024 * 1024) countOver15MB += 1;

      const publicUrl = `${publicBase}/${String(object.Key).split('/').map(encodeURIComponent).join('/')}`;
      const post = posts.find((item) =>
        item.mediaUrl === publicUrl ||
        item.mediaUrl.includes(object.Key) ||
        item.optimizedMediaUrl === publicUrl ||
        item.optimizedMediaUrl?.includes(object.Key)
      );

      let duration = null;
      if (ffprobe) {
        const probed = spawnSync(ffprobe, [
          '-v', 'error',
          '-show_entries', 'format=duration',
          '-of', 'default=noprint_wrappers=1:noprint_wrappers=1',
          publicUrl,
        ], { encoding: 'utf8', timeout: 30000 });
        if (probed.status === 0) {
          const match = String(probed.stdout || '').match(/duration=([0-9.]+)/);
          const value = match ? Number(match[1]) : NaN;
          if (Number.isFinite(value)) duration = value;
        }
      }

      let estimated = null;
      if (duration) {
        estimated = Math.min(size, duration * 2 * 1000 * 1000 / 8);
        estimatedSize += estimated;
        durationMeasuredCount += 1;
      } else {
        estimatedSize += size;
      }

      rows.push({
        size,
        sizeMB: (size / 1024 / 1024).toFixed(2),
        lastModified: object.LastModified ? object.LastModified.toISOString() : 'NOT MEASURED',
        key: object.Key,
        postId: post?.id || '',
        postTitle: post?.title || '',
        duration: duration ? duration.toFixed(1) : 'NOT MEASURED',
        estimatedBytes: estimated ? Math.round(estimated) : 'NOT MEASURED',
      });
    }

    rows.sort((a, b) => b.size - a.size);
    console.log(`\nVideo objects: ${rows.length}`);
    console.log(`Total size: ${(totalSize / 1024 / 1024).toFixed(2)} MB`);
    console.log(`Videos over 15 MB: ${countOver15MB}`);
    console.log(`Estimated 720p/2 Mbps size: ${(estimatedSize / 1024 / 1024).toFixed(2)} MB`);
    console.log(`Durations measured: ${durationMeasuredCount}/${rows.length}`);
    console.log(`ffprobe: ${ffprobe ? 'available' : 'NOT AVAILABLE'}`);
    console.log('');
    console.log([
      'Size',
      'Last modified',
      'Key',
      'Post ID',
      'Post title',
      'Duration',
      'Estimated 2 Mbps',
    ].join('\t'));

    for (const row of rows) {
      const estimated = row.estimatedBytes === 'NOT MEASURED'
        ? 'NOT MEASURED'
        : `${(row.estimatedBytes / 1024 / 1024).toFixed(2)} MB`;
      console.log([
        `${row.sizeMB} MB`,
        row.lastModified,
        row.key,
        row.postId,
        row.postTitle,
        row.duration === 'NOT MEASURED' ? 'NOT MEASURED' : `${row.duration}s`,
        estimated,
      ].join('\t'));
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
