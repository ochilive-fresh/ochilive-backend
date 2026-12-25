const { PrismaClient } = require('@prisma/client');
const {
  S3Client,
  ListObjectsV2Command,
} = require('@aws-sdk/client-s3');
const { spawnSync } = require('child_process');

const env = (name) => String(process.env[name] || '').trim();
const prisma = new PrismaClient();

async function durationSecondsFromUrl(url) {
  if (!url) return null;
  const result = spawnSync('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:noprint_wrappers=1',
    url,
  ], { encoding: 'utf8', timeout: 30000 });
  if (result.status !== 0) return null;
  const value = Number(String(result.stdout || '').match(/duration=([0-9.]+)/)?.[1]);
  return Number.isFinite(value) ? value : null;
}

async function main() {
  const required = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_PUBLIC_BASE_URL'];
  const missing = required.filter((name) => !env(name));
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);

  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env('R2_ACCESS_KEY_ID'),
      secretAccessKey: env('R2_SECRET_ACCESS_KEY'),
    },
  });

  const objects = [];
  let continuationToken;
  do {
    const page = await client.send(new ListObjectsV2Command({
      Bucket: env('R2_BUCKET'),
      ContinuationToken: continuationToken,
    }));
    for (const object of page.Contents || []) {
      if (!/\.(mp4|mov|webm|m4v|3gp)$/i.test(object.Key || '')) continue;
      objects.push(object);
    }
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);

  const posts = await prisma.video.findMany({
    select: { id: true, title: true, mediaUrl: true, optimizedMediaUrl: true },
  });
  const baseUrl = env('R2_PUBLIC_BASE_URL').replace(/\/+$/, '');

  const rows = [];
  let countOver15Mb = 0;
  let estimatedSavingBytes = 0;
  let durationMeasuredCount = 0;

  for (const object of objects) {
    const size = Number(object.Size || 0);
    if (size > 15 * 1024 * 1024) countOver15Mb += 1;
    const publicUrl = `${baseUrl}/${object.Key.split('/').map(encodeURIComponent).join('/')}`;
    const post = posts.find((item) =>
      item.mediaUrl === publicUrl ||
      item.mediaUrl.includes(object.Key) ||
      item.optimizedMediaUrl === publicUrl ||
      item.optimizedMediaUrl?.includes(object.Key)
    );

    let duration = null;
    if (size > 15 * 1024 * 1024) duration = await durationSecondsFromUrl(publicUrl);
    let estimatedTarget = null;
    if (duration) {
      estimatedTarget = duration * 2 * 1000 * 1000 / 8;
      estimatedSavingBytes += Math.max(0, size - estimatedTarget);
      durationMeasuredCount += 1;
    }

    rows.push({
      key: object.Key,
      sizeBytes: size,
      sizeMB: (size / 1024 / 1024).toFixed(2),
      lastModified: object.LastModified ? object.LastModified.toISOString() : '',
      postId: post?.id || '',
      postTitle: post?.title || '',
      durationSeconds: duration ? duration.toFixed(1) : 'NOT MEASURED',
      estimated720p2MbpsBytes: estimatedTarget ? Math.round(estimatedTarget) : 'NOT MEASURED',
      estimatedSavingBytes: estimatedTarget ? Math.round(Math.max(0, size - estimatedTarget)) : 'NOT MEASURED',
    });
  }

  rows.sort((a, b) => b.sizeBytes - a.sizeBytes);
  console.log(JSON.stringify({
    totalVideoObjects: objects.length,
    countOver15MB: countOver15Mb,
    durationMeasuredCount,
    estimatedSavingBytes: durationMeasuredCount ? Math.round(estimatedSavingBytes) : 'NOT MEASURED',
  }, null, 2));
  console.log('\nObjects sorted by size:');
  rows.forEach((row) => console.log(JSON.stringify(row)));
}

main()
  .finally(() => prisma.$disconnect())
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
