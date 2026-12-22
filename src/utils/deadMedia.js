// The fjxuel3e Cloudinary cloud is disabled — every stored media URL on it
// returns 401, so posts using it render as broken media. Hide them until the
// account is restored or the files are migrated to new storage.
// Set HIDE_DEAD_CLOUDINARY_MEDIA=false to show them again.
const DEAD_CLOUDINARY_HOST = 'res.cloudinary.com/fjxuel3e';

const hideDeadCloudinaryMedia = () =>
  String(process.env.HIDE_DEAD_CLOUDINARY_MEDIA || 'true').trim().toLowerCase() !== 'false';

const deadMediaWhere = () =>
  (hideDeadCloudinaryMedia() ? { NOT: { mediaUrl: { contains: DEAD_CLOUDINARY_HOST } } } : {});

module.exports = { deadMediaWhere };
