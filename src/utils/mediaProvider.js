// Cloudinary is the only provider enabled for new uploads. R2 upload code is
// retained, but its routes remain disabled.
const getMediaProvider = () => 'cloudinary';

module.exports = { getMediaProvider };
