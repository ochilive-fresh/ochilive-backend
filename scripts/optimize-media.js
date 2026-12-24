#!/usr/bin/env node
/**
 * One-time media optimizer (Phase 3).
 *
 * For every published video that is "large" (bitrate > ~2.3 Mbps or odd
 * codec/resolution), downloads the ORIGINAL, re-encodes with ffmpeg to
 * ~720p-class H.264/AAC MP4 (faststart), generates a small poster, uploads
 * BOTH as NEW R2 keys, and stores the new URLs in the dedicated DB columns
 * `optimizedMediaUrl` / `optimizedThumbnailUrl`.
 *
 * The app is NOT switched to these files until you confirm they play —
 * originals are never modified or deleted.
 *
 * Usage (run from ochilive-backend/):
 *   node scripts/optimize-media.js --dry-run          # plan + estimated savings only
 *   node scripts/optimize-media.js                    # process everything (resumable)
 *   node scripts/optimize-media.js --id video_abc     # one video
 *   node scripts/optimize-media.js --limit 5          # first N candidates
 *   node scripts/optimize-media.js --force            # redo already-processed rows
 *   node scripts/optimize-media.js --concurrency 2    # parallel encodes (default 1)
 *   node scripts/optimize-media.js --delay 2000       # ms between videos (default 1500)
 *
 * Requires: ffmpeg + ffprobe on PATH for the real run (dry-run works without).
 *   Windows: winget install --id Gyan.FFmpeg  (or download gyan.dev build)
 * Resume state: scripts/.optimize-state.json — delete it to start over.
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { PrismaClient } = require('@prisma/client');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const r2 = require('../src/services/r2Service');

const execFileP = promisify(execFile);
const prisma = new PrismaClient();

// ---------- config ----------
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const DRY_RUN = flag('dry-run');
const FORCE = flag('force');
const ONLY_ID = opt('id', null);
const LIMIT = Number(opt('limit', 0)) || 0;
const CONCURRENCY = Math.max(1, Number(opt('concurrency', 1)) || 1);
const DELAY_MS = Number(opt('delay', 1500)) || 0;

const TARGET_VBITRATE = 2_000_000;   // 2 Mbps video
const MAXRATE = 2_200_000;
const ABITRATE = 96_000;             // 96 kbps audio
const MAX_DIM = 1280;                // ~720p-class long edge
const SKIP_BITRATE = 2_300_000;      // already-efficient threshold
const MIN_SIZE_BYTES = 3 * 1024 * 1024; // tiny files: skip without probing
const STATE_FILE = path.join(__dirname, '.optimize-state.json');
const LOG_FILE = path.join(__dirname, 'optimize-media.log');

const log = (msg) => {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch { /* noop */ }
};

// ---------- state (resume) ----------
const loadState = () => {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return { videos: {} }; }
};
const saveState = (state) => {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1)); } catch { /* noop */ }
};
const state = loadState();
state.videos = state.videos || {};

// ---------- MP4/MOV metadata probe (HTTP range, no full download) ----------
const u32 = (b, o) => (o + 4 <= b.length ? b.readUInt32BE(o) : null);
const u64 = (b, o) => (o + 8 <= b.length ? Number(b.readBigUInt64BE(o)) : null);
const fourcc = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

function topBoxes(buf) {
  const boxes = [];
  let off = 0;
  while (off + 8 <= buf.length) {
    let size = u32(buf, off);
    const type = fourcc(buf, off + 4);
    let header = 8;
    if (size === 1) {
      const big = u64(buf, off + 8);
      if (big == null) break;
      size = big; header = 16;
    } else if (size === 0) size = buf.length - off;
    if (!size || size < header || off + size > buf.length + 8) break;
    boxes.push({ type, start: off, size, header });
    off += size;
  }
  return boxes;
}
const childBoxes = (buf, box) => {
  const start = box.start + box.header;
  const end = Math.min(box.start + box.size, buf.length);
  return topBoxes(buf.subarray(start, end)).map((b) => ({ ...b, start: b.start + start }));
};
const findChild = (buf, box, type) => childBoxes(buf, box).find((b) => b.type === type) || null;

const CODECS = {
  avc1: 'h264', avc3: 'h264', hvc1: 'hevc', hev1: 'hevc', av01: 'av1', mp4v: 'mpeg4',
  mp4a: 'aac', 'ac-3': 'ac3', 'ec-3': 'eac3', Opus: 'opus', mp3: 'mp3',
};

function parseMoov(buf, moov) {
  const out = { durationSec: null, width: 0, height: 0, videoCodec: null, audioCodec: null };
  const mvhd = findChild(buf, moov, 'mvhd');
  if (mvhd) {
    const v = buf[mvhd.start + mvhd.header];
    const ts = u32(buf, mvhd.start + mvhd.header + (v === 1 ? 20 : 12));
    const dur = v === 1 ? u64(buf, mvhd.start + mvhd.header + (v === 1 ? 28 : 16)) : u32(buf, mvhd.start + mvhd.header + (v === 1 ? 28 : 16));
    if (ts && dur != null) out.durationSec = dur / ts;
  }
  for (const trak of childBoxes(buf, moov).filter((b) => b.type === 'trak')) {
    const tkhd = findChild(buf, trak, 'tkhd');
    if (tkhd) {
      const end = tkhd.start + tkhd.size;
      if (end <= buf.length) {
        const w = buf.readUInt32BE(end - 8) / 65536;
        const h = buf.readUInt32BE(end - 4) / 65536;
        if (w > out.width) { out.width = Math.round(w); out.height = Math.round(h); }
      }
    }
    const mdia = findChild(buf, trak, 'mdia');
    const minf = mdia && findChild(buf, mdia, 'minf');
    const stbl = minf && findChild(buf, minf, 'stbl');
    const stsd = stbl && findChild(buf, stbl, 'stsd');
    if (!stsd) continue;
    let off = stsd.start + stsd.header + 8;
    const end = Math.min(stsd.start + stsd.size, buf.length);
    while (off + 8 <= end) {
      const size = u32(buf, off);
      const format = fourcc(buf, off + 4);
      if (!size || off + size > end + 8) break;
      const codec = CODECS[format] || format.toLowerCase();
      const isAudio = ['aac', 'ac3', 'eac3', 'opus', 'mp3'].includes(codec);
      if (isAudio && !out.audioCodec) out.audioCodec = codec;
      if (!isAudio && !out.videoCodec) out.videoCodec = codec;
      off += size;
    }
  }
  return out;
}

async function fetchRange(url, start, end) {
  const r = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
  if (r.status !== 206 && r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

// Returns {durationSec,width,height,videoCodec,audioCodec} or nulls on failure.
async function probeRemote(url, size) {
  try {
    const headSize = Math.min(size, 1024 * 1024);
    let buf = await fetchRange(url, 0, headSize - 1);
    let moov = topBoxes(buf).find((b) => b.type === 'moov');
    if (moov && moov.start + moov.size <= buf.length) return parseMoov(buf, moov);
    if (moov) {
      const need = moov.start + moov.size;
      buf = await fetchRange(url, 0, Math.min(need, size) - 1);
      moov = topBoxes(buf).find((b) => b.type === 'moov');
      if (moov && moov.start + moov.size <= buf.length) return parseMoov(buf, moov);
    }
    const tailSize = Math.min(size, 16 * 1024 * 1024);
    const tail = await fetchRange(url, size - tailSize, size - 1);
    for (let i = tail.length - 8; i >= 0; i--) {
      if (tail.toString('latin1', i + 4, i + 8) === 'moov') {
        const boxSize = tail.readUInt32BE(i);
        if (boxSize > 8 && i + boxSize <= tail.length) {
          return parseMoov(tail, { type: 'moov', start: i, size: boxSize, header: 8 });
        }
      }
    }
  } catch { /* fall through */ }
  return { durationSec: null, width: 0, height: 0, videoCodec: null, audioCodec: null };
}

// ---------- helpers ----------
const which = async (bin) => {
  try { await execFileP(bin, ['-version'], { timeout: 10000 }); return true; } catch { return false; }
};

const ffmpegBin = async () => {
  for (const b of ['ffmpeg', 'ffmpeg.exe']) if (await which(b)) return b;
  return null;
};
const ffprobeBin = async () => {
  for (const b of ['ffprobe', 'ffprobe.exe']) if (await which(b)) return b;
  return null;
};

const probeLocal = async (ffprobe, file) => {
  try {
    const { stdout } = await execFileP(ffprobe, [
      '-v', 'error', '-print_format', 'json',
      '-show_entries', 'format=duration,size:stream=codec_type,codec_name,width,height',
      file,
    ], { timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
    const j = JSON.parse(stdout);
    const v = (j.streams || []).find((s) => s.codec_type === 'video');
    const a = (j.streams || []).find((s) => s.codec_type === 'audio');
    return {
      durationSec: Number(j.format?.duration) || null,
      width: v?.width || 0,
      height: v?.height || 0,
      videoCodec: v?.codec_name || null,
      audioCodec: a?.codec_name || null,
    };
  } catch { return { durationSec: null, width: 0, height: 0, videoCodec: null, audioCodec: null }; }
};

const download = async (url, dest) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`download HTTP ${r.status}`);
  const ws = fs.createWriteStream(dest);
  const { Readable } = require('stream');
  Readable.fromWeb(r.body).pipe(ws);
  await new Promise((res, rej) => { ws.on('finish', res); ws.on('error', rej); });
};

// ---------- R2 upload (new keys only) ----------
let s3;
const s3Client = () => {
  if (s3) return s3;
  const env = (n) => String(process.env[n] || '').trim();
  if (!(env('R2_ACCOUNT_ID') && env('R2_ACCESS_KEY_ID') && env('R2_SECRET_ACCESS_KEY') && env('R2_BUCKET'))) {
    throw new Error('R2 env vars missing (R2_ACCOUNT_ID / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_BUCKET).');
  }
  s3 = new S3Client({
    region: 'auto',
    endpoint: `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: env('R2_ACCESS_KEY_ID'), secretAccessKey: env('R2_SECRET_ACCESS_KEY') },
  });
  return s3;
};

const putR2 = async (key, filePath, contentType) => {
  const env = (n) => String(process.env[n] || '').trim();
  await s3Client().send(new PutObjectCommand({
    Bucket: env('R2_BUCKET'),
    Key: key,
    Body: fs.createReadStream(filePath),
    ContentType: contentType,
    ContentLength: fs.statSync(filePath).size,
    CacheControl: 'public, max-age=31536000, immutable',
  }));
  return r2.publicUrlFor(key);
};

const sanitize = (v, fb = 'user') => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || fb;

// ---------- main ----------
const headSize = async (url) => {
  try {
    const r = await fetch(url, { method: 'HEAD' });
    return r.ok ? Number(r.headers.get('content-length') || 0) : 0;
  } catch { return 0; }
};

const isCandidate = (v) => {
  if (!v || v.type !== 'video' || !v.mediaUrl) return false;
  if (!/^https?:\/\//.test(v.mediaUrl)) return false;
  if (v.mediaUrl.includes('res.cloudinary.com')) return false; // dead media, filtered anyway
  return true;
};

const needsOptimize = (size, meta) => {
  if (size <= MIN_SIZE_BYTES) return { needed: false, reason: 'tiny file' };
  const dur = meta?.durationSec;
  if (!dur) return { needed: true, reason: 'duration unknown — will verify after download' };
  const bitrate = (size * 8) / dur;
  const maxDim = Math.max(meta.width || 0, meta.height || 0);
  const efficient = bitrate <= SKIP_BITRATE && maxDim <= MAX_DIM && meta.videoCodec === 'h264';
  return efficient
    ? { needed: false, reason: `already efficient (${(bitrate / 1e6).toFixed(2)} Mbps, ${meta.width}x${meta.height}, ${meta.videoCodec})` }
    : { needed: true, reason: `${(bitrate / 1e6).toFixed(2)} Mbps ${meta.width}x${meta.height} ${meta.videoCodec || '?'}` };
};

const estimateOutBytes = (meta) => {
  const dur = meta?.durationSec || 30;
  return Math.round(dur * (TARGET_VBITRATE + ABITRATE) / 8);
};

async function processVideo(v, ffmpeg, ffprobe, tmpDir) {
  const id = v.id;
  const prev = state.videos[id];
  if (prev?.status === 'done' && !FORCE) return 'skip-state';

  const size = await headSize(v.mediaUrl);
  if (!size) { state.videos[id] = { status: 'failed', error: 'HEAD failed', at: Date.now() }; return 'failed'; }
  const meta = await probeRemote(v.mediaUrl, size);
  const verdict = needsOptimize(size, meta);
  if (!verdict.needed) {
    state.videos[id] = { status: 'skipped', reason: verdict.reason, size, at: Date.now() };
    return 'skipped';
  }

  const estMB = (estimateOutBytes(meta) / 1048576).toFixed(1);
  log(`ENCODE ${id} — in ${(size / 1048576).toFixed(1)}MB (${verdict.reason}) → est ~${estMB}MB`);

  const inFile = path.join(tmpDir, `${id}-in${path.extname(new URL(v.mediaUrl).pathname) || '.mp4'}`);
  const outFile = path.join(tmpDir, `${id}-out.mp4`);
  const posterFile = path.join(tmpDir, `${id}-poster.jpg`);
  try {
    await download(v.mediaUrl, inFile);
    const local = await probeLocal(ffprobe, inFile);
    // Authoritative skip-check on the real file.
    const localVerdict = needsOptimize(fs.statSync(inFile).size, local);
    if (!localVerdict.needed) {
      state.videos[id] = { status: 'skipped', reason: `local: ${localVerdict.reason}`, size, at: Date.now() };
      return 'skipped';
    }

    await execFileP(ffmpeg, [
      '-y', '-i', inFile,
      '-map', '0:v:0', '-map', '0:a:0?',
      '-vf', `scale=${MAX_DIM}:${MAX_DIM}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
      '-c:v', 'libx264', '-preset', 'veryfast',
      '-b:v', `${TARGET_VBITRATE}`, '-maxrate', `${MAXRATE}`, '-bufsize', '4000k',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', `${ABITRATE}`, '-ac', '2',
      '-movflags', '+faststart',
      outFile,
    ], { timeout: 30 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 });

    const outSize = fs.statSync(outFile).size;
    if (!outSize || outSize >= size * 0.98) {
      state.videos[id] = { status: 'skipped', reason: `re-encode not smaller (${(outSize / 1048576).toFixed(1)}MB >= in)`, size, at: Date.now() };
      return 'skipped';
    }

    // Poster at ~1s (or 10% in), 640px wide JPEG.
    const seek = local.durationSec ? Math.min(1, local.durationSec * 0.1) : 0.5;
    try {
      await execFileP(ffmpeg, ['-y', '-ss', String(seek), '-i', inFile, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', posterFile], { timeout: 60000 });
    } catch { /* poster optional */ }

    const owner = sanitize(v.creatorId || 'user');
    const videoKey = `ochi-live/videos-opt/${owner}/${id}.mp4`;
    const posterKey = fs.existsSync(posterFile) && fs.statSync(posterFile).size > 0
      ? `ochi-live/thumbs-opt/${owner}/${id}.jpg`
      : null;

    const optimizedUrl = await putR2(videoKey, outFile, 'video/mp4');
    let thumbUrl = null;
    if (posterKey) thumbUrl = await putR2(posterKey, posterFile, 'image/jpeg');

    await prisma.video.update({
      where: { id },
      data: { optimizedMediaUrl: optimizedUrl, optimizedThumbnailUrl: thumbUrl },
    });

    state.videos[id] = {
      status: 'done', size, optimizedSize: outSize,
      optimizedMediaUrl: optimizedUrl, optimizedThumbnailUrl: thumbUrl, at: Date.now(),
    };
    saveState(state);
    log(`DONE ${id} — ${(size / 1048576).toFixed(1)}MB → ${(outSize / 1048576).toFixed(1)}MB (${((1 - outSize / size) * 100).toFixed(0)}% smaller)`);
    return 'done';
  } catch (e) {
    state.videos[id] = { status: 'failed', error: String(e.message || e).slice(0, 300), size, at: Date.now() };
    saveState(state);
    log(`FAIL ${id} — ${e.message || e}`);
    return 'failed';
  } finally {
    for (const f of [inFile, outFile, posterFile]) { try { fs.unlinkSync(f); } catch { /* noop */ } }
  }
}

(async () => {
  log(`=== optimize-media ${DRY_RUN ? 'DRY-RUN' : 'RUN'} ===`);
  if (!r2.isConfigured()) { console.error('R2 not configured — check env vars.'); process.exit(1); }

  let videos;
  if (ONLY_ID) {
    videos = await prisma.video.findMany({ where: { id: ONLY_ID } });
  } else {
    videos = await prisma.video.findMany({
      where: { status: 'published', type: 'video' },
      select: { id: true, mediaUrl: true, thumbnailUrl: true, type: true, creatorId: true, status: true, optimizedMediaUrl: true },
      orderBy: { createdAt: 'desc' },
    });
  }
  videos = videos.filter(isCandidate);
  if (ONLY_ID === null && !FORCE) videos = videos.filter((v) => !v.optimizedMediaUrl);
  if (LIMIT) videos = videos.slice(0, LIMIT);

  log(`${videos.length} candidate video(s) after filters.`);

  if (DRY_RUN) {
    let totalIn = 0, totalEst = 0, nOpt = 0, nSkip = 0;
    for (const v of videos) {
      const prev = state.videos[v.id];
      if (prev?.status === 'done' && !FORCE) { console.log(`  [done] ${v.id}`); continue; }
      const size = await headSize(v.mediaUrl);
      if (!size) { console.log(`  [fail ] ${v.id} HEAD failed`); continue; }
      const meta = await probeRemote(v.mediaUrl, size);
      const verdict = needsOptimize(size, meta);
      const est = estimateOutBytes(meta) / 1048576;
      if (verdict.needed) {
        nOpt++;
        totalIn += size; totalEst += est * 1048576;
        console.log(`  [ENCODE] ${v.id} ${(size / 1048576).toFixed(1)}MB -> ~${est.toFixed(1)}MB  (${verdict.reason})`);
      } else {
        nSkip++;
        console.log(`  [skip  ] ${v.id} ${(size / 1048576).toFixed(1)}MB  (${verdict.reason})`);
      }
      await new Promise((r) => setTimeout(r, 150)); // be polite to R2
    }
    console.log(`\nPlan: ${nOpt} to encode, ${nSkip} already efficient.`);
    console.log(`Current size of encodes: ${(totalIn / 1048576).toFixed(1)} MB`);
    console.log(`Estimated after:        ~${(totalEst / 1048576).toFixed(1)} MB`);
    console.log(`Est. savings:           ~${((totalIn - totalEst) / 1048576).toFixed(1)} MB (${totalIn ? ((1 - totalEst / totalIn) * 100).toFixed(0) : 0}%)`);
    await prisma.$disconnect();
    return;
  }

  const ffmpeg = await ffmpegBin();
  const ffprobe = await ffprobeBin();
  if (!ffmpeg || !ffprobe) {
    console.error('ffmpeg/ffprobe not found on PATH.');
    console.error('Install: winget install --id Gyan.FFmpeg   (then reopen this terminal)');
    console.error('Or download a build from https://www.gyan.dev/ffmpeg/builds/ and add bin/ to PATH.');
    await prisma.$disconnect();
    process.exit(1);
  }
  log(`ffmpeg: ok`);

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ochi-opt-'));
  const queue = [...videos];
  const results = { done: 0, skipped: 0, failed: 0 };

  async function worker() {
    while (queue.length) {
      const v = queue.shift();
      const r = await processVideo(v, ffmpeg, ffprobe, tmpDir);
      if (r === 'done') results.done++;
      else if (r === 'skipped' || r === 'skip-state') results.skipped++;
      else if (r === 'failed') results.failed++;
      if (DELAY_MS) await new Promise((r2) => setTimeout(r2, DELAY_MS));
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  log(`=== finished: ${results.done} encoded, ${results.skipped} skipped, ${results.failed} failed ===`);
  console.log(`\nDone: ${results.done} encoded | ${results.skipped} skipped | ${results.failed} failed`);
  console.log(`Optimized URLs are in optimizedMediaUrl/optimizedThumbnailUrl — the app does NOT use them yet.`);
  console.log(`Verify playback first, then ask me to switch the app over (Phase 3b).`);
  await prisma.$disconnect();
})().catch(async (e) => {
  console.error('FATAL', e);
  try { await prisma.$disconnect(); } catch { /* noop */ }
  process.exit(1);
});
