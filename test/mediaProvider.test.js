const test = require('node:test');
const assert = require('node:assert/strict');
const { getMediaProvider } = require('../src/utils/mediaProvider');

test('new uploads use R2 by default', () => {
  const previous = process.env.MEDIA_PROVIDER;
  delete process.env.MEDIA_PROVIDER;
  try {
    assert.equal(getMediaProvider(), 'r2');
  } finally {
    if (previous === undefined) delete process.env.MEDIA_PROVIDER;
    else process.env.MEDIA_PROVIDER = previous;
  }
});

test('MEDIA_PROVIDER can select Cloudinary as the manual backup', () => {
  const previous = process.env.MEDIA_PROVIDER;
  process.env.MEDIA_PROVIDER = 'cloudinary';
  try {
    assert.equal(getMediaProvider(), 'cloudinary');
  } finally {
    if (previous === undefined) delete process.env.MEDIA_PROVIDER;
    else process.env.MEDIA_PROVIDER = previous;
  }
});
