const test = require('node:test');
const assert = require('node:assert/strict');
const { getOptimizedMediaUrl, getUploadCredentials } = require('../src/services/cloudinaryService');

test('video upload signs eager transformations in Cloudinary format', () => {
  const previous = process.env.CLOUDINARY_URL;
  process.env.CLOUDINARY_URL = 'cloudinary://123456:test-secret@sample-cloud';
  try {
    const { params } = getUploadCredentials({ resourceType: 'video' });
    assert.equal(params.eager, 'br_600k,c_limit,f_mp4,q_auto:eco,w_540');
    assert.equal(params.eager_async, 'true');
  } finally {
    if (previous === undefined) delete process.env.CLOUDINARY_URL;
    else process.env.CLOUDINARY_URL = previous;
  }
});

test('video delivery URL uses the eager feed transformation', () => {
  const previous = process.env.CLOUDINARY_URL;
  process.env.CLOUDINARY_URL = 'cloudinary://123456:test-secret@sample-cloud';
  try {
    const url = getOptimizedMediaUrl('ochi-live/videos/sample', 'video');
    assert.match(url, /br_600k,c_limit,f_mp4,q_auto:eco,w_540/);
  } finally {
    if (previous === undefined) delete process.env.CLOUDINARY_URL;
    else process.env.CLOUDINARY_URL = previous;
  }
});
