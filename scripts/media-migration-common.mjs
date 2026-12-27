import { createReadStream, createWriteStream } from 'node:fs';
import { open, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import {
  S3Client,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from '@aws-sdk/client-s3';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_DIR = path.resolve(SCRIPT_DIR, '..');
const require = createRequire(import.meta.url);
export const MEDIA_LIMIT_BYTES = 1.5 * 1024 * 1024;
export const PUBLIC_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const TRANSFORMATION_SEGMENT = /^(?:a_|ac_|ar_|b_|br_|c_|dpr_|du_|e_|f_|fl_|g_|h_|if_|l_|o_|q_|r_|so_|t_|vc_|vs_|w_|x_|y_|z_)[^/]*$/i;

const MEDIA_TABLES = [
  {
    table: 'Video',
    primaryKey: 'id',
    columns: ['mediaUrl', 'thumbnailUrl', 'optimizedMediaUrl', 'optimizedThumbnailUrl'],
    pairs: [['mediaUrl', 'thumbnailUrl'], ['optimizedMediaUrl', 'optimizedThumbnailUrl']],
    metadataColumns: ['type'],
    jsonColumns: ['commentThread'],
  },
  {
    table: 'RoomPost',
    primaryKey: 'id',
    columns: ['mediaUrl', 'thumbnailUrl', 'creatorProfilePictureUrl'],
    pairs: [['mediaUrl', 'thumbnailUrl']],
    metadataColumns: ['mediaType'],
    jsonColumns: ['comments'],
  },
  {
    table: 'Message',
    primaryKey: 'id',
    columns: ['mediaUrl', 'mediaThumbnail', 'senderProfilePictureUrl'],
    pairs: [['mediaUrl', 'mediaThumbnail']],
    metadataColumns: ['mediaType'],
    jsonColumns: ['reactions'],
  },
  {
    table: 'ContestWinner',
    primaryKey: 'id',
    columns: ['postMediaUrl', 'postThumbnailUrl', 'userAvatar'],
    pairs: [['postMediaUrl', 'postThumbnailUrl']],
    metadataColumns: ['postMediaType'],
    jsonColumns: [],
  },
  {
    table: 'User',
    primaryKey: 'id',
    columns: ['profilePictureUrl'],
    pairs: [],
    metadataColumns: [],
    jsonColumns: [],
  },
  {
    table: 'Room',
    primaryKey: 'key',
    columns: ['avatar'],
    pairs: [],
    metadataColumns: [],
    jsonColumns: [],
  },
  {
    table: 'Notification',
    primaryKey: 'id',
    columns: ['actorProfilePictureUrl'],
    pairs: [],
    metadataColumns: [],
    jsonColumns: [],
  },
];

export const mediaTableSpecs = MEDIA_TABLES;

export const envValue = (name) => String(process.env[name] || '').trim();

export function parseArgs(argv) {
  const run = argv.includes('--run');
  let limit = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg.startsWith('--limit=')) limit = Number(arg.slice('--limit='.length));
    else if (arg === '--limit') limit = Number(argv[index + 1]);
  }
  if (limit !== null && (!Number.isInteger(limit) || limit < 1)) {
    throw new Error('--limit must be a positive integer.');
  }
  if (run && limit === null) {
    throw new Error('Actual media work requires both --run and --limit N.');
  }
  return { run, limit };
}

export function requiredEnv(names) {
  const missing = names.filter((name) => !envValue(name));
  if (missing.length) {
    throw new Error(`Missing process environment settings: ${missing.join(', ')}. Set them locally without sharing their values.`);
  }
}

export function createDatabasePool() {
  requiredEnv(['DATABASE_URL']);
  return new Pool({
    connectionString: envValue('DATABASE_URL'),
    max: 2,
    connectionTimeoutMillis: 10000,
    query_timeout: 60000,
  });
}

export function createR2Client() {
  requiredEnv(['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_PUBLIC_BASE_URL']);
  return new S3Client({
    region: 'auto',
    endpoint: `https://${envValue('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: envValue('R2_ACCESS_KEY_ID'),
      secretAccessKey: envValue('R2_SECRET_ACCESS_KEY'),
    },
  });
}

export const r2Bucket = () => envValue('R2_BUCKET');
export const r2PublicBase = () => envValue('R2_PUBLIC_BASE_URL').replace(/\/+$/, '');

export function makePublicUrl(baseUrl, key) {
  return `${String(baseUrl).replace(/\/+$/, '')}/${String(key).split('/').map(encodeURIComponent).join('/')}`;
}

export function makeMigrationKey(category, extension) {
  return `ochi-live/migrations/${category}/${Date.now()}-${randomUUID()}.${extension}`;
}

export function isCloudinaryUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.hostname.toLowerCase() === 'res.cloudinary.com'
      && cloudinaryResourceType(url) !== null;
  } catch {
    return false;
  }
}

export function cloudinaryResourceType(value) {
  try {
    const url = value instanceof URL ? value : new URL(String(value || ''));
    if (url.hostname.toLowerCase() !== 'res.cloudinary.com') return null;
    const parts = url.pathname.split('/').filter(Boolean);
    const uploadAt = parts.findIndex((part) => part === 'upload');
    const resourceType = uploadAt > 0 ? parts[uploadAt - 1] : '';
    return ['image', 'video', 'raw'].includes(resourceType) ? resourceType : null;
  } catch {
    return null;
  }
}

export function plainCloudinaryUrl(value) {
  const url = new URL(String(value || ''));
  if (url.hostname.toLowerCase() !== 'res.cloudinary.com') {
    throw new Error('Expected a Cloudinary URL.');
  }
  const parts = url.pathname.split('/').filter(Boolean);
  const uploadAt = parts.findIndex((part) => part === 'upload');
  if (uploadAt < 1 || !['image', 'video', 'raw'].includes(parts[uploadAt - 1])) {
    throw new Error('Unsupported Cloudinary delivery URL.');
  }
  const assetParts = parts.slice(uploadAt + 1);
  while (assetParts.length && TRANSFORMATION_SEGMENT.test(assetParts[0])) assetParts.shift();
  url.pathname = `/${parts.slice(0, uploadAt + 1).concat(assetParts).join('/')}`;
  return url.toString();
}

export function signedCloudinaryOriginalUrl(value) {
  if (!envValue('CLOUDINARY_URL')) return null;
  const plainUrl = plainCloudinaryUrl(value);
  const url = new URL(plainUrl);
  const parts = url.pathname.split('/').filter(Boolean);
  const uploadAt = parts.findIndex((part) => part === 'upload');
  const resourceType = parts[uploadAt - 1];
  const assetParts = parts.slice(uploadAt + 1);
  if (/^v\d+$/.test(assetParts[0] || '')) assetParts.shift();
  const filename = assetParts.at(-1) || '';
  const extension = path.extname(filename).slice(1);
  const publicId = assetParts.join('/').replace(/\.[^/.]+$/, '');
  if (!publicId || !extension) throw new Error('Cloudinary original URL does not include a public ID and format.');

  try {
    const cloudinary = require('cloudinary').v2;
    cloudinary.config({ secure: true });
    const config = cloudinary.config();
    return cloudinary.utils.private_download_url(publicId, extension, {
      cloud_name: config.cloud_name,
      api_key: config.api_key,
      api_secret: config.api_secret,
      resource_type: resourceType,
      type: 'upload',
      secure: true,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    });
  } catch {
    throw new Error('Cloudinary access is restricted; set CLOUDINARY_URL in the process environment to sign plain-original downloads. Do not paste or print its value.');
  }
}

const mediaKindFor = (value, row = {}) => {
  const mediaType = String(row.mediaType || row.postMediaType || row.type || '').toLowerCase();
  if (mediaType === 'audio' || /\.(?:aac|m4a|mp3|oga|ogg|opus|wav)(?:$|[?#])/i.test(String(value || ''))) {
    return 'audio';
  }
  return cloudinaryResourceType(value);
};

export function isR2Url(value) {
  try {
    const host = new URL(String(value || '')).hostname.toLowerCase();
    return host === 'media.ochilive.cc'
      || host.endsWith('.r2.dev')
      || host.endsWith('.r2.cloudflarestorage.com');
  } catch {
    return false;
  }
}

export function canonicalUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return `${url.hostname.toLowerCase()}${decodeURIComponent(url.pathname).replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

export async function loadMediaRows(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const result = {};
    for (const spec of MEDIA_TABLES) {
      const selectedColumns = [...new Set([spec.primaryKey, ...spec.columns, ...spec.metadataColumns, ...spec.jsonColumns])];
      const sql = `SELECT ${selectedColumns.map((column) => `"${column}"`).join(', ')} FROM "${spec.table}"`;
      result[spec.table] = (await client.query(sql)).rows;
    }
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const findOrCreateAsset = (groups, sourceUrl, resourceType, options = {}) => {
  const keyUrl = options.plainUrl || sourceUrl;
  const key = `${resourceType}|${keyUrl}|${options.posterOnly ? 'poster' : 'media'}`;
  if (!groups.has(key)) {
    groups.set(key, {
      key,
      sourceUrl,
      plainUrl: options.plainUrl || sourceUrl,
      resourceType,
      posterOnly: Boolean(options.posterOnly),
      sourceIsCloudinary: Boolean(options.sourceIsCloudinary),
      references: [],
      posterReferences: [],
    });
  }
  return groups.get(key);
};

const addJsonReferences = (groups, table, recordId, field, value, prefix = []) => {
  if (typeof value === 'string' && isCloudinaryUrl(value)) {
    const resourceType = mediaKindFor(value, row);
    const plainUrl = plainCloudinaryUrl(value);
    const asset = findOrCreateAsset(groups, plainUrl, resourceType, { plainUrl, sourceIsCloudinary: true });
    asset.references.push({
      table,
      recordId: String(recordId),
      field,
      oldUrl: value,
      jsonPath: prefix,
      role: 'json',
    });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => addJsonReferences(groups, table, recordId, field, entry, [...prefix, String(index)]));
  } else if (value && typeof value === 'object') {
    Object.entries(value).forEach(([key, entry]) => addJsonReferences(groups, table, recordId, field, entry, [...prefix, key]));
  }
};

export function collectCloudinaryAssets(rowsByTable) {
  const groups = new Map();
  const referencesByRow = new Map();

  for (const spec of MEDIA_TABLES) {
    for (const row of rowsByTable[spec.table] || []) {
      const recordId = String(row[spec.primaryKey]);
      for (const field of spec.columns) {
        const value = row[field];
        if (typeof value !== 'string' || !isCloudinaryUrl(value)) continue;
        if (spec.pairs.some(([, thumbnailField]) => thumbnailField === field)) continue;
        const resourceType = cloudinaryResourceType(value);
        const plainUrl = plainCloudinaryUrl(value);
        const asset = findOrCreateAsset(groups, plainUrl, resourceType, {
          plainUrl,
          sourceIsCloudinary: true,
        });
        asset.references.push({
          table: spec.table,
          recordId,
          field,
          oldUrl: value,
          role: 'media',
        });
        referencesByRow.set(`${spec.table}:${recordId}:${field}`, asset);
      }

      for (const [mediaField, thumbnailField] of spec.pairs) {
        const mediaUrl = row[mediaField];
        const thumbnailUrl = row[thumbnailField];
        const thumbnailIsCloudinary = typeof thumbnailUrl === 'string' && isCloudinaryUrl(thumbnailUrl);
        const mediaIsCloudinary = typeof mediaUrl === 'string' && isCloudinaryUrl(mediaUrl);
        const thumbnailNeedsPoster = thumbnailIsCloudinary || mediaIsCloudinary && !thumbnailUrl;
        if (!thumbnailNeedsPoster) continue;

        const sourceType = mediaIsCloudinary
          ? mediaKindFor(mediaUrl, row)
          : (String(row.mediaType || row.postMediaType || row.type || '').toLowerCase() === 'video' ? 'video' : 'image');
        if (sourceType === 'raw' || sourceType === 'audio') {
          if (thumbnailIsCloudinary) {
            const unsupported = findOrCreateAsset(groups, '', 'thumbnail', { posterOnly: true });
            unsupported.posterReferences.push({
              table: spec.table,
              recordId,
              field: thumbnailField,
              oldUrl: thumbnailUrl,
              role: 'thumbnail',
            });
          }
          continue;
        }

        let asset;
        if (mediaIsCloudinary) {
          const plainUrl = plainCloudinaryUrl(mediaUrl);
          asset = findOrCreateAsset(groups, plainUrl, sourceType, { plainUrl, sourceIsCloudinary: true });
        } else if (mediaUrl && isR2Url(mediaUrl)) {
          asset = findOrCreateAsset(groups, mediaUrl, sourceType, { posterOnly: true, sourceIsCloudinary: false });
        } else {
          asset = findOrCreateAsset(groups, '', 'thumbnail', { posterOnly: true });
        }
        asset.posterReferences.push({
          table: spec.table,
          recordId,
          field: thumbnailField,
          oldUrl: thumbnailUrl || null,
          role: 'thumbnail',
        });
      }

      for (const field of spec.jsonColumns) {
        addJsonReferences(groups, spec.table, recordId, field, row[field]);
      }
    }
  }

  return [...groups.values()];
}

export async function findStoredReferences(pool, url) {
  const rowsByTable = await loadMediaRows(pool);
  return indexStoredMediaReferences(rowsByTable).get(url) || [];
}

export function indexStoredMediaReferences(rowsByTable) {
  const index = new Map();
  const addReference = (url, reference) => {
    if (typeof url !== 'string' || !(isCloudinaryUrl(url) || isR2Url(url))) return;
    for (const key of new Set([url, canonicalUrl(url)])) {
      if (!key) continue;
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(reference);
    }
  };
  for (const spec of MEDIA_TABLES) {
    for (const row of rowsByTable[spec.table] || []) {
      const recordId = String(row[spec.primaryKey]);
      for (const field of spec.columns) {
        addReference(row[field], { table: spec.table, recordId, field, oldUrl: row[field], role: 'media' });
      }
      for (const field of spec.jsonColumns) {
        const walk = (value, jsonPath = []) => {
          if (typeof value === 'string') addReference(value, { table: spec.table, recordId, field, oldUrl: value, jsonPath, role: 'json' });
          else if (Array.isArray(value)) value.forEach((entry, index) => walk(entry, [...jsonPath, String(index)]));
          else if (value && typeof value === 'object') Object.entries(value).forEach(([key, entry]) => walk(entry, [...jsonPath, key]));
        };
        walk(row[field]);
      }
    }
  }
  return index;
}

export function missingVideoThumbnailReferences(rowsByTable, mediaUrl) {
  const target = canonicalUrl(mediaUrl);
  const references = [];
  for (const spec of MEDIA_TABLES) {
    for (const row of rowsByTable[spec.table] || []) {
      const recordId = String(row[spec.primaryKey]);
      for (const [mediaField, thumbnailField] of spec.pairs) {
        const source = row[mediaField];
        const mediaType = String(row.mediaType || row.postMediaType || row.type || '').toLowerCase();
        const isVideo = mediaType === 'video' || /\.(?:mp4|mov|webm|m4v|3gp)(?:$|[?#])/i.test(String(source || ''));
        if (!isVideo || canonicalUrl(source) !== target || row[thumbnailField]) continue;
        references.push({
          table: spec.table,
          recordId,
          field: thumbnailField,
          oldUrl: row[thumbnailField] ?? null,
          role: 'thumbnail',
        });
      }
    }
  }
  return references;
}

export async function retry(operation, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await delay(500 * attempt);
    }
  }
  throw lastError;
}

export const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function headUrl(url) {
  const response = await fetch(url, { method: 'HEAD', redirect: 'follow' });
  if (!response.ok) {
    const error = new Error(`HEAD returned HTTP ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  return {
    size: Number(response.headers.get('content-length')) || null,
    contentType: response.headers.get('content-type') || '',
  };
}

export async function downloadUrl(url, destination) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    const error = new Error(`Download returned HTTP ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
  return {
    size: (await stat(destination)).size,
    contentType: response.headers.get('content-type') || '',
  };
}

export async function downloadR2Object(client, key, destination) {
  const result = await client.send(new GetObjectCommand({ Bucket: r2Bucket(), Key: key }));
  if (!result.Body) throw new Error('R2 object response did not contain a body.');
  await pipeline(result.Body, createWriteStream(destination));
  return {
    size: (await stat(destination)).size,
    contentType: result.ContentType || '',
  };
}

export async function putFile(client, key, sourcePath, contentType) {
  const fileStats = await stat(sourcePath);
  await client.send(new PutObjectCommand({
    Bucket: r2Bucket(),
    Key: key,
    Body: createReadStream(sourcePath),
    ContentLength: fileStats.size,
    ContentType: contentType,
    CacheControl: PUBLIC_CACHE_CONTROL,
  }));
  const head = await client.send(new HeadObjectCommand({ Bucket: r2Bucket(), Key: key }));
  if (Number(head.ContentLength) !== fileStats.size) throw new Error('Uploaded object size verification failed.');
  return fileStats.size;
}

export async function listR2Objects(client) {
  const objects = [];
  let continuationToken;
  do {
    const page = await client.send(new ListObjectsV2Command({
      Bucket: r2Bucket(),
      ContinuationToken: continuationToken,
    }));
    objects.push(...(page.Contents || []));
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);
  return objects;
}

export async function runTool(command, args) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-5000);
    });
    child.once('error', (error) => reject(new Error(`${path.basename(command)} could not start: ${error.message}`)));
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(command)} exited with code ${code}.${stderr.trim() ? ` ${stderr.trim()}` : ''}`));
    });
  });
}

export async function probeVideo(ffprobe, filePath) {
  const output = await new Promise((resolve, reject) => {
    const child = spawn(ffprobe, [
      '-v', 'error',
      '-show_entries', 'format=format_name,duration:stream=codec_type,codec_name',
      '-of', 'json',
      filePath,
    ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-3000); });
    child.once('error', (error) => reject(new Error(`ffprobe could not start: ${error.message}`)));
    child.once('close', (code) => {
      if (code !== 0) reject(new Error(`ffprobe exited with code ${code}.${stderr.trim() ? ` ${stderr.trim()}` : ''}`));
      else {
        try { resolve(JSON.parse(stdout)); }
        catch { reject(new Error('ffprobe returned invalid JSON.')); }
      }
    });
  });
  return output;
}

export async function hasFaststartAtoms(filePath) {
  const handle = await open(filePath, 'r');
  try {
    const fileSize = (await handle.stat()).size;
    let offset = 0;
    let moovOffset = -1;
    let mdatOffset = -1;
    let hasFtyp = false;
    while (offset + 8 <= fileSize) {
      const header = Buffer.alloc(16);
      const { bytesRead } = await handle.read(header, 0, 8, offset);
      if (bytesRead < 8) break;
      let boxSize = header.readUInt32BE(0);
      const boxType = header.toString('ascii', 4, 8);
      let headerSize = 8;
      if (boxSize === 1) {
        const extended = await handle.read(header, 8, 8, offset + 8);
        if (extended.bytesRead < 8) break;
        boxSize = Number(header.readBigUInt64BE(8));
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = fileSize - offset;
      }
      if (boxSize < headerSize || offset + boxSize > fileSize) break;
      if (boxType === 'ftyp') hasFtyp = true;
      if (boxType === 'moov') moovOffset = offset;
      if (boxType === 'mdat') mdatOffset = offset;
      offset += boxSize;
    }
    return hasFtyp && moovOffset >= 0 && mdatOffset >= 0 && moovOffset < mdatOffset;
  } finally {
    await handle.close();
  }
}

export function isCopyableSmallMp4(probe, fileSize, faststart) {
  const formatName = String(probe?.format?.format_name || '').split(',');
  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  return fileSize <= MEDIA_LIMIT_BYTES
    && faststart
    && formatName.includes('mp4')
    && video?.codec_name === 'h264'
    && (!audio || audio.codec_name === 'aac');
}

export function mimeFromUrl(url, fallback = 'application/octet-stream') {
  const ext = path.extname(new URL(url).pathname).toLowerCase();
  const types = {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
    '.gif': 'image/gif', '.heic': 'image/heic', '.heif': 'image/heif',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
    '.m4v': 'video/x-m4v', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
    '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  };
  return types[ext] || fallback;
}

export async function makeTempDirectory(prefix) {
  const directory = await import('node:fs/promises').then(({ mkdtemp }) =>
    mkdtemp(path.join(os.tmpdir(), `ochilive-${prefix}-`)));
  return directory;
}

export async function writeJsonAtomic(filePath, data) {
  const temporaryPath = `${filePath}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, filePath);
}

export async function readJsonFile(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'));
}

export async function ensureLogFile(filePath, initialValue) {
  try {
    return await readJsonFile(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`Could not read log file ${path.basename(filePath)}: ${error.message}`);
    return initialValue;
  }
}

export const logPath = (name) => path.join(REPO_DIR, name);

export function getFfmpegBinary() {
  return envValue('FFMPEG_PATH') || 'ffmpeg';
}

export function getFfprobeBinary() {
  return envValue('FFPROBE_PATH') || 'ffprobe';
}

export function fieldSql(table, field) {
  const spec = MEDIA_TABLES.find((entry) => entry.table === table);
  if (!spec || (![...spec.columns, ...spec.jsonColumns].includes(field))) {
    throw new Error(`Unsupported media field ${table}.${field}.`);
  }
  return { table: `"${table}"`, field: `"${field}"`, primaryKey: `"${spec.primaryKey}"` };
}
