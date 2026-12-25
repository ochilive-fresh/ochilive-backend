// Dead-media filtering for public listings.
//
// 1. The fjxuel3e Cloudinary cloud is disabled — every stored media URL on it
//    returns 401, so posts using it render as broken media. Hidden until the
//    account is restored or the files are migrated.
//    Set HIDE_DEAD_CLOUDINARY_MEDIA=false to show them again.
//
// 2. R2-hosted videos can be hidden during the Cloudinary migration without
//    deleting anything: set HIDE_R2_MEDIA_BEFORE to an ISO timestamp and every
//    post whose mediaUrl points at R2 storage AND was created before that
//    moment is excluded from public listings. New uploads (created after the
//    cutoff) are unaffected, images are unaffected (they don't match the R2
//    media markers), and unsetting the variable restores everything instantly.
const DEAD_CLOUDINARY_HOST = 'res.cloudinary.com/fjxuel3e';

// Markers that identify VIDEO files served from our R2 bucket — the /videos/
// path segment excludes images (/images/), thumbnails (/thumbs/) and text
// posts, so only videos are hidden. media.ochilive.cc is the custom domain;
// *.r2.dev covers any legacy public-bucket URLs.
const R2_MEDIA_MARKERS = [
  'media.ochilive.cc/ochi-live/videos',
  'media.ochilive.cc/ochi-live/optimized/videos',
  '.r2.dev/ochi-live/videos',
  '.r2.dev/ochi-live/optimized/videos',
];

const hideDeadCloudinaryMedia = () =>
  String(process.env.HIDE_DEAD_CLOUDINARY_MEDIA || 'true').trim().toLowerCase() !== 'false';

const r2HideCutoff = () => {
  const raw = String(process.env.HIDE_R2_MEDIA_BEFORE || '').trim();
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
};

const deadMediaWhere = () => {
  const hidden = [];
  if (hideDeadCloudinaryMedia()) {
    hidden.push({ mediaUrl: { contains: DEAD_CLOUDINARY_HOST } });
  }
  const cutoff = r2HideCutoff();
  if (cutoff) {
    hidden.push({
      AND: [
        { OR: R2_MEDIA_MARKERS.map((marker) => ({ mediaUrl: { contains: marker } })) },
        { createdAt: { lt: cutoff } },
      ],
    });
  }
  return hidden.length ? { NOT: { OR: hidden } } : {};
};

module.exports = { deadMediaWhere };
