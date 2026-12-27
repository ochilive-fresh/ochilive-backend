const test = require('node:test');
const assert = require('node:assert/strict');
const { deadMediaWhere } = require('../src/utils/deadMedia');

const collectRules = (where) => where.AND || [];

const withEnv = (name, value, fn) => {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
};

test('R2 posts stay visible by default now that R2 is the media provider', () => {
  withEnv('HIDE_R2_POSTS', undefined, () => {
    const serialized = JSON.stringify(deadMediaWhere());
    assert.doesNotMatch(serialized, /media\.ochilive\.cc|\.r2\.dev|r2\.cloudflarestorage\.com/);
  });
});

test('HIDE_R2_POSTS=true hides R2 URLs across all video and poster URL fields', () => {
  withEnv('HIDE_R2_POSTS', 'true', () => {
    const rules = collectRules(deadMediaWhere());
    for (const field of ['mediaUrl', 'thumbnailUrl', 'optimizedMediaUrl', 'optimizedThumbnailUrl']) {
      for (const marker of ['media.ochilive.cc', '.r2.dev', 'r2.cloudflarestorage.com']) {
        assert.ok(rules.some((rule) => JSON.stringify(rule).includes(field) && JSON.stringify(rule).includes(marker)));
      }
    }
  });
});

test('HIDE_R2_POSTS=false removes the R2 exclusion rules', () => {
  withEnv('HIDE_R2_POSTS', 'false', () => {
    const serialized = JSON.stringify(deadMediaWhere());
    assert.doesNotMatch(serialized, /media\.ochilive\.cc|\.r2\.dev|r2\.cloudflarestorage\.com/);
  });
});

test('room post filtering uses only schema fields present on RoomPost', () => {
  const serialized = JSON.stringify(deadMediaWhere({ mediaFields: ['mediaUrl', 'thumbnailUrl'] }));
  assert.doesNotMatch(serialized, /optimizedMediaUrl|optimizedThumbnailUrl/);
});

test('HIDE_POSTS_BEFORE hides old media while preserving text and newer media', () => {
  const previous = process.env.HIDE_POSTS_BEFORE;
  process.env.HIDE_POSTS_BEFORE = '2030-01-01T00:00:00.000Z';
  const options = { mediaFields: ['mediaUrl', 'thumbnailUrl'], mediaTypeField: 'mediaType' };
  try {
    const where = require('../src/utils/deadMedia').hideOldMediaPostsWhere(options);
    assert.match(JSON.stringify(where), /2030-01-01T00:00:00\.000Z/);
  } finally {
    if (previous === undefined) delete process.env.HIDE_POSTS_BEFORE;
    else process.env.HIDE_POSTS_BEFORE = previous;
  }
});

test('unset HIDE_POSTS_BEFORE adds no date cutoff', () => {
  const previous = process.env.HIDE_POSTS_BEFORE;
  delete process.env.HIDE_POSTS_BEFORE;
  try {
    const utility = require('../src/utils/deadMedia');
    assert.deepEqual(utility.hideOldMediaPostsWhere(), {});
    assert.equal(utility.isHiddenByPostsBefore({ createdAt: '2020-01-01T00:00:00.000Z', mediaUrl: 'https://x/v.mp4' }), false);
  } finally {
    if (previous === undefined) delete process.env.HIDE_POSTS_BEFORE;
    else process.env.HIDE_POSTS_BEFORE = previous;
  }
});

const CUTOFF = '2026-12-27T00:00:00.000Z';
const BEFORE = '2026-12-20T00:00:00.000Z';
const AFTER = '2026-12-28T00:00:00.000Z';

test('HIDE_POSTS_BEFORE hides old media posts but never text or room posts', () => {
  withEnv('HIDE_POSTS_BEFORE', CUTOFF, () => {
    const { isHiddenByPostsBefore } = require('../src/utils/deadMedia');
    const videoOptions = { mediaFields: ['mediaUrl', 'thumbnailUrl', 'optimizedMediaUrl', 'optimizedThumbnailUrl'] };
    const roomOptions = { mediaFields: ['mediaUrl', 'thumbnailUrl'], mediaTypeField: 'mediaType' };

    // Old media post -> hidden.
    assert.equal(isHiddenByPostsBefore({ createdAt: BEFORE, mediaUrl: 'https://media.ochilive.cc/v.mp4', thumbnailUrl: '' }, videoOptions), true);
    // Old text post (no media anywhere) -> visible.
    assert.equal(isHiddenByPostsBefore({ createdAt: BEFORE, mediaUrl: '', thumbnailUrl: '', optimizedMediaUrl: null, optimizedThumbnailUrl: null }, videoOptions), false);
    // Old text room post -> visible.
    assert.equal(isHiddenByPostsBefore({ createdAt: BEFORE, mediaUrl: '', thumbnailUrl: '', mediaType: 'text' }, roomOptions), false);
    // Old room post flagged as media by type -> hidden.
    assert.equal(isHiddenByPostsBefore({ createdAt: BEFORE, mediaUrl: '', thumbnailUrl: '', mediaType: 'video' }, roomOptions), true);
    // New media post after the cutoff -> always visible, any provider.
    assert.equal(isHiddenByPostsBefore({ createdAt: AFTER, mediaUrl: 'https://media.ochilive.cc/v.mp4', thumbnailUrl: '' }, videoOptions), false);
    assert.equal(isHiddenByPostsBefore({ createdAt: AFTER, mediaUrl: 'https://res.cloudinary.com/x/v.mp4', thumbnailUrl: '' }, videoOptions), false);
  });
});
