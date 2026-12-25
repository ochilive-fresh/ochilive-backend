const test = require('node:test');
const assert = require('node:assert/strict');
const { getUploadCredentials } = require('../src/services/cloudinaryService');

test('video upload signs eager transformations in Cloudinary format', () => {
  const previous = process.env.CLOUDINARY_URL;
  process.env.CLOUDINARY_URL = 'cloudinary://123456:test-secret@sample-cloud';
  try {
    const { params } = getUploadCredentials({ resourceType: 'video' });
    assert.equal(params.eager, 'c_limit,f_mp4,q_auto:eco,w_720');
    assert.equal(params.eager_async, 'true');
  } finally {
    if (previous === undefined) delete process.env.CLOUDINARY_URL;
    else process.env.CLOUDINARY_URL = previous;
  }
});
