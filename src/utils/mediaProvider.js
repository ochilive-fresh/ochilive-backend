// R2 is the default provider. Cloudinary remains available as a manual backup
// through MEDIA_PROVIDER=cloudinary.
const getMediaProvider = () =>
  String(process.env.MEDIA_PROVIDER || 'r2').trim().toLowerCase() === 'cloudinary'
    ? 'cloudinary'
    : 'r2';

module.exports = { getMediaProvider };
