const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getOptimizedMediaUrl,
  getUploadCredentials,
} = require('../src/services/cloudinaryService');

test('video upload signature contains no eager or incoming transformations', () => {
  const previous = process.env.CLOUDINARY_URL;
  process.env.CLOUDINARY_URL = 'cloudinary://123456:test-secret@sample-cloud';
  try {
    const { params } = getUploadCredentials({ resourceType: 'video' });
    assert.equal(Object.hasOwn(params, 'eager'), false);
    assert.equal(Object.hasOwn(params, 'incoming'), false);
  } finally {
    if (previous === undefined) delete process.env.CLOUDINARY_URL;
    else process.env.CLOUDINARY_URL = previous;
  }
});

test('video upload response contains the original URL without a transformation', () => {
  const previous = process.env.CLOUDINARY_URL;
  process.env.CLOUDINARY_URL = 'cloudinary://123456:test-secret@sample-cloud';
  try {
    const url = getOptimizedMediaUrl('ochi-live/videos/sample', 'video');
    assert.equal(url, 'https://res.cloudinary.com/sample-cloud/video/upload/ochi-live/videos/sample');
  } finally {
    if (previous === undefined) delete process.env.CLOUDINARY_URL;
    else process.env.CLOUDINARY_URL = previous;
  }
});
