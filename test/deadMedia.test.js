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
