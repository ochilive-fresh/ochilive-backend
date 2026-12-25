// Dead-media filtering for public listings.
//
// 1. The fjxuel3e Cloudinary cloud is disabled — every stored media URL on it
//    returns 401, so posts using it render as broken media. Hidden until the
//    account is restored or the files are migrated.
//    Set HIDE_DEAD_CLOUDINARY_MEDIA=false to show them again.
//
// 2. Posts whose media lives on the old Cloudflare R2 storage are hidden from
//    every public surface while Cloudinary is the media provider. Controlled
//    by HIDE_R2_POSTS (default "true"); set it to "false" to show them again.
//    Nothing is deleted — this is a query filter only. The earlier
//    filter is applied before pagination so pages do not contain gaps.
const DEAD_CLOUDINARY_HOST = 'res.cloudinary.com/fjxuel3e';

// Any post storing media on these hosts is R2-backed. Check each stored media
// and poster URL so mixed-provider posts are hidden as well.
const R2_HOST_MARKERS = [
  'media.ochilive.cc',
  '.r2.dev',
  'r2.cloudflarestorage.com',
];
const POST_MEDIA_URL_FIELDS = [
  'mediaUrl',
  'thumbnailUrl',
  'optimizedMediaUrl',
  'optimizedThumbnailUrl',
];
const POST_NULLABLE_MEDIA_URL_FIELDS = new Set([
  'thumbnailUrl',
  'optimizedMediaUrl',
  'optimizedThumbnailUrl',
]);

const hideDeadCloudinaryMedia = () =>
  String(process.env.HIDE_DEAD_CLOUDINARY_MEDIA || 'true').trim().toLowerCase() !== 'false';

const hideR2Posts = () =>
  String(process.env.HIDE_R2_POSTS || 'true').trim().toLowerCase() !== 'false';

const notContaining = (field, marker, nullable) => nullable
  ? {
    OR: [
      { [field]: null },
      { NOT: { [field]: { contains: marker, mode: 'insensitive' } } },
    ],
  }
  : { NOT: { [field]: { contains: marker, mode: 'insensitive' } } };

const deadMediaWhere = ({
  mediaFields = POST_MEDIA_URL_FIELDS,
  nullableFields = POST_NULLABLE_MEDIA_URL_FIELDS,
} = {}) => {
  const filters = [];
  if (hideDeadCloudinaryMedia()) {
    filters.push(notContaining('mediaUrl', DEAD_CLOUDINARY_HOST, false));
  }
  if (hideR2Posts()) {
    filters.push(...mediaFields.flatMap((field) =>
      R2_HOST_MARKERS.map((marker) =>
        notContaining(
          field,
          marker,
          nullableFields instanceof Set ? nullableFields.has(field) : nullableFields.includes(field)
        )
      )
    ));
  }
  return filters.length ? { AND: filters } : {};
};

module.exports = { deadMediaWhere };
