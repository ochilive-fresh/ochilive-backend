const test = require('node:test');
const assert = require('node:assert/strict');
const { getMediaProvider } = require('../src/utils/mediaProvider');

test('new uploads use Cloudinary by default', () => {
  const previous = process.env.MEDIA_PROVIDER;
  delete process.env.MEDIA_PROVIDER;
  try {
    assert.equal(getMediaProvider(), 'cloudinary');
  } finally {
    if (previous === undefined) delete process.env.MEDIA_PROVIDER;
    else process.env.MEDIA_PROVIDER = previous;
  }
});

test('MEDIA_PROVIDER can enable the retained R2 backup explicitly', () => {
  const previous = process.env.MEDIA_PROVIDER;
  process.env.MEDIA_PROVIDER = 'r2';
  try {
    assert.equal(getMediaProvider(), 'r2');
  } finally {
    if (previous === undefined) delete process.env.MEDIA_PROVIDER;
    else process.env.MEDIA_PROVIDER = previous;
  }
});
