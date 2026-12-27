import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  collectCloudinaryAssets,
  hasFaststartAtoms,
  indexStoredMediaReferences,
  isCopyableSmallMp4,
  mediaTableSpecs,
  parseArgs,
  plainCloudinaryUrl,
  signedCloudinaryOriginalUrl,
} from '../scripts/media-migration-common.mjs';

test('strips Cloudinary delivery transforms while preserving the original asset path', () => {
  const transformed = 'https://res.cloudinary.com/demo/video/upload/f_mp4,vc_h264,w_720,c_limit,q_70/v123/standup/clip.mp4?token=sample';
  assert.equal(
    plainCloudinaryUrl(transformed),
    'https://res.cloudinary.com/demo/video/upload/v123/standup/clip.mp4?token=sample',
  );
});

test('creates a signed Cloudinary URL for a plain original without exposing credentials', () => {
  const previous = process.env.CLOUDINARY_URL;
  process.env.CLOUDINARY_URL = 'cloudinary://fake_key:fake_secret@demo';
  try {
    const signed = new URL(signedCloudinaryOriginalUrl(
      'https://res.cloudinary.com/demo/video/upload/f_mp4,vc_h264/v123/folder/clip.mp4',
    ));
    assert.equal(signed.hostname, 'api.cloudinary.com');
    assert.equal(signed.pathname, '/v1_1/demo/video/download');
    assert.equal(signed.searchParams.has('signature'), true);
    assert.equal(signed.searchParams.get('public_id'), 'folder/clip');
  } finally {
    if (previous === undefined) delete process.env.CLOUDINARY_URL;
    else process.env.CLOUDINARY_URL = previous;
  }
});

test('groups Cloudinary video thumbnails with their source video instead of fetching them', () => {
  const rows = Object.fromEntries(mediaTableSpecs.map((spec) => [spec.table, []]));
  rows.Video.push({
    id: 'post-1',
    type: 'video',
    mediaUrl: 'https://res.cloudinary.com/demo/video/upload/f_mp4/v1/clips/one.mp4',
    thumbnailUrl: 'https://res.cloudinary.com/demo/video/upload/so_0,f_jpg/v1/clips/one.jpg',
    optimizedMediaUrl: null,
    optimizedThumbnailUrl: null,
    commentThread: [],
  });

  const assets = collectCloudinaryAssets(rows);
  assert.equal(assets.length, 1);
  assert.equal(assets[0].resourceType, 'video');
  assert.equal(assets[0].references.length, 1);
  assert.equal(assets[0].posterReferences.length, 1);
  assert.equal(assets[0].posterReferences[0].oldUrl, 'https://res.cloudinary.com/demo/video/upload/so_0,f_jpg/v1/clips/one.jpg');
});

test('adds a generated poster reference when a Cloudinary video has no stored thumbnail', () => {
  const rows = Object.fromEntries(mediaTableSpecs.map((spec) => [spec.table, []]));
  rows.Video.push({
    id: 'post-2',
    type: 'video',
    mediaUrl: 'https://res.cloudinary.com/demo/video/upload/v1/clips/two.mp4',
    thumbnailUrl: null,
    optimizedMediaUrl: null,
    optimizedThumbnailUrl: null,
    commentThread: [],
  });

  const asset = collectCloudinaryAssets(rows)[0];
  assert.equal(asset.posterReferences.length, 1);
  assert.equal(asset.posterReferences[0].field, 'thumbnailUrl');
  assert.equal(asset.posterReferences[0].oldUrl, null);
});

test('indexes media references without treating ordinary JSON text as a URL', () => {
  const rows = Object.fromEntries(mediaTableSpecs.map((spec) => [spec.table, []]));
  rows.User.push({ id: 'user-1', profilePictureUrl: 'https://res.cloudinary.com/demo/image/upload/v2/users/avatar.jpg' });
  rows.Video.push({
    id: 'post-3',
    mediaUrl: 'https://media.ochilive.cc/ochi-live/videos/file.mp4',
    thumbnailUrl: '',
    optimizedMediaUrl: null,
    optimizedThumbnailUrl: null,
    commentThread: [{ text: 'not a URL' }],
  });

  const index = indexStoredMediaReferences(rows);
  assert.equal(index.get('https://media.ochilive.cc/ochi-live/videos/file.mp4').length, 1);
  assert.equal(index.has('not a URL'), false);
});

test('copies only small faststart H.264 MP4 sources without re-encoding', () => {
  const probe = {
    format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
    streams: [{ codec_type: 'video', codec_name: 'h264' }, { codec_type: 'audio', codec_name: 'aac' }],
  };
  assert.equal(isCopyableSmallMp4(probe, 1024, true), true);
  assert.equal(isCopyableSmallMp4(probe, 2 * 1024 * 1024, true), false);
  assert.equal(isCopyableSmallMp4(probe, 1024, false), false);
});

test('detects moov-before-mdat faststart atom order', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ochilive-faststart-test-'));
  const file = path.join(directory, 'sample.mp4');
  const atom = (name) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8, 0);
    header.write(name, 4, 4, 'ascii');
    return header;
  };
  try {
    await writeFile(file, Buffer.concat([atom('ftyp'), atom('moov'), atom('mdat')]));
    assert.equal(await hasFaststartAtoms(file), true);
    await writeFile(file, Buffer.concat([atom('ftyp'), atom('mdat'), atom('moov')]));
    assert.equal(await hasFaststartAtoms(file), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('requires a positive limit before any actual media run', () => {
  assert.throws(() => parseArgs(['--run']), /--limit N/);
  assert.deepEqual(parseArgs(['--run', '--limit', '3']), { run: true, limit: 3 });
  assert.deepEqual(parseArgs([]), { run: false, limit: null });
});
