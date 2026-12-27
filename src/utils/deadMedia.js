// Public media visibility filtering.
//
// HIDE_R2_POSTS continues to hide posts backed by the old R2 hosts.
// HIDE_POSTS_BEFORE adds a date-time cutoff that hides media posts created
// before the cutoff without deleting or changing records.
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

const DEAD_CLOUDINARY_HOST = 'res.cloudinary.com/fjxuel3e';

const hideDeadCloudinaryMedia = () =>
  String(process.env.HIDE_DEAD_CLOUDINARY_MEDIA || 'true').trim().toLowerCase() !== 'false';

// R2 is the active media provider, so R2-hosted posts must stay visible by
// default. Set HIDE_R2_POSTS=true only to hide legacy R2 media deliberately.
const hideR2Posts = () =>
  String(process.env.HIDE_R2_POSTS || 'false').trim().toLowerCase() === 'true';

const getPostsBeforeCutoff = () => {
  const value = String(process.env.HIDE_POSTS_BEFORE || '').trim();
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw new Error('HIDE_POSTS_BEFORE must be an ISO date-time with a timezone.');
  }
  const cutoff = new Date(value);
  if (!Number.isFinite(cutoff.getTime())) {
    throw new Error('HIDE_POSTS_BEFORE must be a valid ISO date-time.');
  }
  return cutoff;
};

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
  nullableFields = new Set(['thumbnailUrl', 'optimizedMediaUrl', 'optimizedThumbnailUrl']),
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
          nullableFields instanceof Set ? nullableFields.has(field) : nullableFields.includes(field),
        )
      )
    ));
  }
  return filters.length ? { AND: filters } : {};
};

const hideOldMediaPostsWhere = ({
  mediaFields = POST_MEDIA_URL_FIELDS,
  mediaTypeField = null,
  mediaTypeValues = ['image', 'photo', 'video'],
} = {}) => {
  const cutoff = getPostsBeforeCutoff();
  if (!cutoff) return {};

  const mediaConditions = mediaFields.map((field) => ({ [field]: { not: '' } }));
  if (mediaTypeField) {
    mediaConditions.push({ [mediaTypeField]: { in: mediaTypeValues } });
  }
  return {
    OR: [
      { createdAt: { gte: cutoff } },
      {
        AND: [
          { createdAt: { lt: cutoff } },
          { NOT: { OR: mediaConditions } },
        ],
      },
    ],
  };
};

const isHiddenByPostsBefore = (post, {
  mediaFields = POST_MEDIA_URL_FIELDS,
  mediaTypeField = null,
  mediaTypeValues = ['image', 'photo', 'video'],
} = {}) => {
  const cutoff = getPostsBeforeCutoff();
  const createdAt = new Date(post?.createdAt);
  if (!cutoff || !Number.isFinite(createdAt.getTime()) || createdAt >= cutoff) return false;
  const hasMediaUrl = mediaFields.some((field) => Boolean(post?.[field]));
  const mediaType = mediaTypeField ? String(post?.[mediaTypeField] || '').toLowerCase() : '';
  return hasMediaUrl || mediaTypeValues.includes(mediaType);
};

const publicPostWhere = (options = {}) => {
  const filters = [deadMediaWhere(options), hideOldMediaPostsWhere(options)]
    .filter((where) => Object.keys(where).length);
  return filters.length ? { AND: filters } : {};
};

module.exports = {
  deadMediaWhere,
  hideOldMediaPostsWhere,
  isHiddenByPostsBefore,
  publicPostWhere,
};
