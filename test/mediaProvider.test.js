const test = require('node:test');
const assert = require('node:assert/strict');
const { getMediaProvider } = require('../src/utils/mediaProvider');

test('new uploads always use Cloudinary, even when MEDIA_PROVIDER is set to R2', () => {
  const previous = process.env.MEDIA_PROVIDER;
  process.env.MEDIA_PROVIDER = 'r2';
  try {
    assert.equal(getMediaProvider(), 'cloudinary');
  } finally {
    if (previous === undefined) delete process.env.MEDIA_PROVIDER;
    else process.env.MEDIA_PROVIDER = previous;
  }
});
