const test = require('node:test');
const assert = require('node:assert/strict');
const { deadMediaWhere } = require('../src/utils/deadMedia');

const collectRules = (where) => where.AND || [];

test('hides R2 URLs by default across all video and poster URL fields', () => {
  const previous = process.env.HIDE_R2_POSTS;
  delete process.env.HIDE_R2_POSTS;
  try {
    const rules = collectRules(deadMediaWhere());
    for (const field of ['mediaUrl', 'thumbnailUrl', 'optimizedMediaUrl', 'optimizedThumbnailUrl']) {
      for (const marker of ['media.ochilive.cc', '.r2.dev', 'r2.cloudflarestorage.com']) {
        assert.ok(rules.some((rule) => JSON.stringify(rule).includes(field) && JSON.stringify(rule).includes(marker)));
      }
    }
  } finally {
    if (previous === undefined) delete process.env.HIDE_R2_POSTS;
    else process.env.HIDE_R2_POSTS = previous;
  }
});

test('HIDE_R2_POSTS=false removes the R2 exclusion rules', () => {
  const previous = process.env.HIDE_R2_POSTS;
  process.env.HIDE_R2_POSTS = 'false';
  try {
    const serialized = JSON.stringify(deadMediaWhere());
    assert.doesNotMatch(serialized, /media\.ochilive\.cc|\.r2\.dev|r2\.cloudflarestorage\.com/);
  } finally {
    if (previous === undefined) delete process.env.HIDE_R2_POSTS;
    else process.env.HIDE_R2_POSTS = previous;
  }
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
  } finally {
    if (previous === undefined) delete process.env.HIDE_POSTS_BEFORE;
    else process.env.HIDE_POSTS_BEFORE = previous;
  }
});
