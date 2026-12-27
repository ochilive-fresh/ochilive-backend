const crypto = require('crypto');
const { S3Client, PutObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

let client;

const env = (name) => String(process.env[name] || '').trim();

const isConfigured = () => Boolean(
  env('R2_ACCOUNT_ID') && env('R2_ACCESS_KEY_ID') && env('R2_SECRET_ACCESS_KEY')
  && env('R2_BUCKET') && env('R2_PUBLIC_BASE_URL'),
);

const getClient = () => {
  if (client) return client;
  if (!isConfigured()) {
    throw new Error('R2 storage is not configured. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET and R2_PUBLIC_BASE_URL.');
  }
  client = new S3Client({
    region: 'auto',
    endpoint: `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env('R2_ACCESS_KEY_ID'),
      secretAccessKey: env('R2_SECRET_ACCESS_KEY'),
    },
  });
  return client;
};

const bucket = () => env('R2_BUCKET');
const publicBaseUrl = () => env('R2_PUBLIC_BASE_URL').replace(/\/+$/, '');

const publicUrlFor = (key) => `${publicBaseUrl()}/${key.split('/').map(encodeURIComponent).join('/')}`;

const EXT_BY_MIME = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'image/heif': 'heif',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-m4v': 'm4v', 'video/3gpp': '3gp',
};

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif']);
const ALLOWED_VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v', 'video/3gpp']);

const sanitizeSegment = (value, fallback = 'file') => {
  const cleaned = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
};

const buildKey = ({ userId, kind, resourceType, contentType, fileName }) => {
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const ext = EXT_BY_MIME[mime] || String(fileName || '').split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
  const type = resourceType === 'video' ? 'video' : 'image';
  const folder = kind === 'thumb' ? 'thumbs' : `${type}s`;
  const unique = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  return `ochi-live/${folder}/${sanitizeSegment(userId, 'user')}/${unique}.${ext}`;
};

const assertAllowedUpload = ({ resourceType, kind, contentType }) => {
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (kind === 'thumb') {
    if (mime !== 'image/jpeg' && mime !== 'image/webp' && mime !== 'image/png') {
      throw new Error('Thumbnails must be JPEG, PNG or WebP images.');
    }
    return;
  }
  const allowed = resourceType === 'video' ? ALLOWED_VIDEO_MIMES : ALLOWED_IMAGE_MIMES;
  if (!allowed.has(mime)) {
    throw new Error('Unsupported file type.');
  }
};

const createPresignedUpload = async ({ userId, kind = 'media', resourceType = 'image', contentType, fileName }) => {
  assertAllowedUpload({ resourceType, kind, contentType });
  const key = buildKey({ userId, kind, resourceType, contentType, fileName });
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const command = new PutObjectCommand({
    Bucket: bucket(),
    Key: key,
    ContentType: mime,
    CacheControl: 'public, max-age=31536000, immutable',
  });
  const uploadUrl = await getSignedUrl(getClient(), command, { expiresIn: 600 });
  return { key, uploadUrl, publicUrl: publicUrlFor(key), contentType: mime };
};

const uploadBuffer = async ({ userId, kind = 'media', resourceType = 'image', contentType, fileName, buffer }) => {
  assertAllowedUpload({ resourceType, kind, contentType });
  if (!Buffer.isBuffer(buffer)) {
    throw new Error('A media buffer is required.');
  }
  const key = buildKey({ userId, kind, resourceType, contentType, fileName });
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  await getClient().send(new PutObjectCommand({
    Bucket: bucket(),
    Key: key,
    Body: buffer,
    ContentType: mime,
    CacheControl: 'public, max-age=31536000, immutable',
  }));
  return { key, publicUrl: publicUrlFor(key), contentType: mime };
};

const headObject = async (key) => {
  const result = await getClient().send(new HeadObjectCommand({ Bucket: bucket(), Key: key }));
  return { size: result.ContentLength || 0, contentType: result.ContentType || '' };
};

const isOwnedKey = (key, userId) => {
  if (typeof key !== 'string' || !key.startsWith('ochi-live/')) return false;
  return key.includes(`/${sanitizeSegment(userId, 'user')}/`);
};

module.exports = {
  isConfigured,
  createPresignedUpload,
  uploadBuffer,
  headObject,
  isOwnedKey,
  publicUrlFor,
};
