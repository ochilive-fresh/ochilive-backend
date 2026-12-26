const crypto = require('crypto');

let cloudinary;

const getFeedVideoEagerTransformation = () => ({
  width: 540,
  crop: 'limit',
  quality: 'auto:eco',
  bit_rate: '600k',
  fetch_format: 'mp4',
});

const getCloudinary = () => {
  if (cloudinary) return cloudinary;

  try {
    cloudinary = require('cloudinary').v2;
    return cloudinary;
  } catch (error) {
    throw new Error('Cloudinary SDK is not installed. Run npm install in the backend folder.');
  }
};

const ensureCloudinaryConfig = () => {
  if (!process.env.CLOUDINARY_URL) {
    throw new Error('Cloudinary is not configured. Add CLOUDINARY_URL to backend/.env.');
  }

  getCloudinary().config({ secure: true });
};

const uploadBuffer = (buffer, { resourceType, folder, publicId } = {}) => new Promise((resolve, reject) => {
  ensureCloudinaryConfig();
  const client = getCloudinary();
  const type = resourceType || 'auto';
  const options = {
    resource_type: type,
    folder: folder || 'ochi-live/uploads',
    public_id: publicId,
    use_filename: false,
    unique_filename: true,
    overwrite: false,
  };
  if (type === 'video') {
    options.eager = [getFeedVideoEagerTransformation()];
    options.eager_async = true;
  }

  const upload = client.uploader.upload_stream(
    options,
    (error, result) => {
      if (error) return reject(error);
      return resolve(result);
    },
  );

  upload.end(buffer);
});

const getVideoThumbnailUrl = (publicId) => {
  ensureCloudinaryConfig();
  return getCloudinary().url(publicId, {
    resource_type: 'video',
    secure: true,
    format: 'jpg',
    transformation: [
      { width: 720, height: 405, crop: 'fill', gravity: 'auto' },
      // Posters are only loading backdrops — q_auto trims them to a few
      // tens of KB instead of a full-quality JPEG.
      { quality: 'auto' },
    ],
  });
};

const getOptimizedMediaUrl = (publicId, resourceType = 'image') => {
  ensureCloudinaryConfig();
  const isVideo = resourceType === 'video';
  return getCloudinary().url(publicId, {
    resource_type: resourceType,
    secure: true,
    transformation: isVideo
      ? [getFeedVideoEagerTransformation()]
      : [
        { width: 1080, crop: 'limit' },
        { quality: 'auto:good' },
        { fetch_format: 'auto' },
      ],
  });
};

const parseCloudinaryUrl = () => {
  const match = String(process.env.CLOUDINARY_URL || '').match(/cloudinary:\/\/([^:]+):([^@]+)@([^/]+)/);
  if (!match) {
    throw new Error('Cloudinary is not configured. Add CLOUDINARY_URL to backend/.env.');
  }
  return { apiKey: match[1], apiSecret: match[2], cloudName: match[3] };
};

const createUploadSignature = (params) => {
  const { apiSecret } = parseCloudinaryUrl();
  const payload = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&') + apiSecret;
  return crypto.createHash('sha1').update(payload).digest('hex');
};

const ALLOWED_SIGN_FOLDERS = /^ochi-(live|ads)\/[a-zA-Z0-9/_-]+$/;

const getUploadCredentials = ({ resourceType, folder } = {}) => {
  ensureCloudinaryConfig();
  const { apiKey, cloudName } = parseCloudinaryUrl();
  const type = resourceType === 'video' ? 'video' : 'image';
  const targetFolder = String(folder || 'ochi-live/uploads');
  if (!ALLOWED_SIGN_FOLDERS.test(targetFolder)) {
    throw new Error('Unsupported upload folder.');
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const publicId = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  const params = { folder: targetFolder, public_id: publicId, timestamp: String(timestamp) };
  if (type === 'video') {
    // Pre-generate the optimized delivery variant (720p mp4, q_auto:eco) as
    // an async eager job at upload time, so the stored asset already has a
    // compressed version and first plays don't wait on a transform.
    params.eager = getCloudinary().utils.build_eager([getFeedVideoEagerTransformation()]);
    params.eager_async = 'true';
  }
  const signature = createUploadSignature(params);
  return {
    cloudName,
    apiKey,
    uploadUrl: `https://api.cloudinary.com/v1_1/${cloudName}/${type}/upload`,
    resourceType: type,
    params: { ...params, api_key: apiKey, signature },
  };
};

const getResourceDetails = async (publicId, resourceType = 'image') => {
  ensureCloudinaryConfig();
  return getCloudinary().api.resource(String(publicId), {
    resource_type: resourceType === 'video' ? 'video' : 'image',
  });
};

module.exports = {
  uploadBuffer,
  getVideoThumbnailUrl,
  getOptimizedMediaUrl,
  getFeedVideoEagerTransformation,
  getUploadCredentials,
  getResourceDetails,
};
