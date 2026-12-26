// Cloudinary is the default provider. R2 remains available as an explicit
// manual backup through MEDIA_PROVIDER=r2.
const getMediaProvider = () =>
  String(process.env.MEDIA_PROVIDER || 'cloudinary').trim().toLowerCase() === 'r2'
    ? 'r2'
    : 'cloudinary';

module.exports = { getMediaProvider };
