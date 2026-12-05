const prisma = require('../db/prisma');

const VALID_PLACEMENTS = ['room', 'feed', 'story'];
const VALID_ROOMS = ['dark_humor', 'jokes'];
const VALID_STATUSES = ['active', 'paused', 'ended'];
const VALID_MEDIA_TYPES = ['image', 'video'];
const VALID_EVENT_TYPES = ['impression', 'click', 'view'];
const CACHE_TTL_MS = 5 * 60 * 1000;
const EVENT_DEDUPE_MS = 60 * 1000;
const MAX_EVENTS_PER_BATCH = 50;

const normalizeRoom = (room) => {
  const value = String(room || '').trim().replace(/-/g, '_');
  return VALID_ROOMS.includes(value) ? value : null;
};

const parsePlacements = (placement) => String(placement || 'all')
  .split(',')
  .map((value) => value.trim())
  .filter((value) => VALID_PLACEMENTS.includes(value) || value === 'all');

const placementIncludes = (adPlacement, wanted) => {
  const placements = parsePlacements(adPlacement);
  return placements.includes('all') || placements.includes(wanted);
};

const serializeAd = (ad) => ({
  id: ad.id,
  advertiserName: ad.advertiserName,
  logoUrl: ad.logoUrl || '',
  logoText: String(ad.advertiserName || 'A').charAt(0).toUpperCase(),
  headline: ad.headline || '',
  description: ad.description || '',
  ctaLabel: ad.ctaLabel || 'Explore',
  targetUrl: ad.targetUrl || '',
  placement: ad.placement || 'all',
  room: ad.room || null,
  mediaType: ad.mediaType === 'video' ? 'video' : 'image',
  mediaUrl: ad.mediaUrl || '',
  posterUrl: ad.posterUrl || '',
  duration: ad.duration ?? null,
  status: ad.status || 'active',
  startAt: ad.startAt ? ad.startAt.toISOString() : null,
  endAt: ad.endAt ? ad.endAt.toISOString() : null,
  priority: Number(ad.priority || 0),
  createdAt: ad.createdAt ? ad.createdAt.toISOString() : undefined,
});

// All currently-active ads, cached for ~5 minutes. Filtering by placement/room happens per request.
let activeAdsCache = { at: 0, ads: [] };
const getActiveAds = async () => {
  if (Date.now() - activeAdsCache.at < CACHE_TTL_MS) return activeAdsCache.ads;
  const now = new Date();
  const ads = await prisma.ad.findMany({
    where: {
      status: 'active',
      AND: [
        { OR: [{ startAt: null }, { startAt: { lte: now } }] },
        { OR: [{ endAt: null }, { endAt: { gte: now } }] },
      ],
    },
    orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
  });
  activeAdsCache = { at: Date.now(), ads };
  return ads;
};

const invalidateAdCache = () => { activeAdsCache = { at: 0, ads: [] }; };

const listServingAds = async (placement, roomKey) => {
  const wantedRoom = normalizeRoom(roomKey);
  const ads = await getActiveAds();
  return ads
    .filter((ad) => placementIncludes(ad.placement, placement))
    .filter((ad) => !ad.room || ad.room === wantedRoom)
    .map(serializeAd);
};

const isAdminUser = (user) => {
  if (!user) return false;
  if (user.isAdmin === true || user.role === 'admin' || user.accountType === 'admin') return true;
  const emails = String(process.env.ADMIN_EMAILS || '').split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);
  return Boolean(user.email && emails.includes(String(user.email).toLowerCase()));
};

const recentAnonEvents = new Map(); // "ip|adId|type" -> timestamp

const recordAdEvents = async (events, user, viewerIp) => {
  if (isAdminUser(user)) return { recorded: 0 };
  const list = (Array.isArray(events) ? events : [])
    .slice(0, MAX_EVENTS_PER_BATCH)
    .filter((event) => event && VALID_EVENT_TYPES.includes(event.eventType) && typeof event.adId === 'string' && event.adId);
  if (!list.length) return { recorded: 0 };

  const adIds = [...new Set(list.map((event) => event.adId))];
  const placements = [...new Set(list.map((event) => String(event.placement || '')).filter((value) => VALID_PLACEMENTS.includes(value)))];
  const existing = await prisma.ad.findMany({ where: { id: { in: adIds } }, select: { id: true } });
  const validAdIds = new Set(existing.map((ad) => ad.id));

  const userId = user?.id ? String(user.id) : null;
  const since = new Date(Date.now() - EVENT_DEDUPE_MS);
  const recent = userId
    ? await prisma.adEvent.findMany({
        where: { adId: { in: adIds }, userId, createdAt: { gte: since } },
        select: { adId: true, eventType: true },
      })
    : [];
  const seen = new Set(recent.map((row) => `${row.adId}|${row.eventType}`));

  const now = Date.now();
  const rows = [];
  const batchSeen = new Set();
  for (const event of list) {
    if (!validAdIds.has(event.adId)) continue;
    const dedupeKey = `${event.adId}|${event.eventType}`;
    if (seen.has(dedupeKey) || batchSeen.has(dedupeKey)) continue;
    batchSeen.add(dedupeKey);
    if (!userId) {
      const anonKey = `${viewerIp}|${dedupeKey}`;
      const last = recentAnonEvents.get(anonKey) || 0;
      if (now - last < EVENT_DEDUPE_MS) continue;
      recentAnonEvents.set(anonKey, now);
      if (recentAnonEvents.size > 5000) recentAnonEvents.clear();
    }
    rows.push({
      adId: event.adId,
      eventType: event.eventType,
      userId,
      placement: placements.includes(event.placement) ? event.placement : '',
    });
  }
  if (!rows.length) return { recorded: 0 };
  try {
    await prisma.adEvent.createMany({ data: rows });
  } catch (error) {
    console.error('Unable to record ad events:', error.message);
    return { recorded: 0 };
  }
  return { recorded: rows.length };
};

const validateAdInput = (body, { partial = false } = {}) => {
  const errors = [];
  const data = {};
  const out = (key, value) => { data[key] = value; };

  if (!partial || body.advertiserName !== undefined) {
    const name = String(body.advertiserName || '').trim();
    if (!name) errors.push('Advertiser name is required.');
    else out('advertiserName', name.slice(0, 120));
  }
  if (!partial || body.targetUrl !== undefined) {
    const url = String(body.targetUrl || '').trim();
    if (!url) errors.push('Target URL is required.');
    else if (!/^https:\/\//i.test(url)) errors.push('Target URL must start with https://');
    else out('targetUrl', url.slice(0, 500));
  }
  if (body.placement !== undefined) {
    const placements = parsePlacements(body.placement);
    if (!placements.length) errors.push('Choose at least one placement.');
    else out('placement', placements.join(','));
  } else if (!partial) {
    out('placement', 'all');
  }
  if (body.room !== undefined) {
    const room = body.room === null || body.room === '' || body.room === 'all' ? null : normalizeRoom(body.room);
    if (body.room && body.room !== 'all' && body.room !== '' && !room) errors.push('Room must be Dark Humor, Jokes or all.');
    else out('room', room);
  } else if (!partial) {
    out('room', null);
  }
  if (body.mediaType !== undefined) {
    const mediaType = String(body.mediaType || 'image');
    if (!VALID_MEDIA_TYPES.includes(mediaType)) errors.push('Media type must be image or video.');
    else out('mediaType', mediaType);
  } else if (!partial) {
    out('mediaType', 'image');
  }
  if (body.status !== undefined) {
    if (!VALID_STATUSES.includes(body.status)) errors.push('Status must be active, paused or ended.');
    else out('status', body.status);
  }
  for (const field of ['logoUrl', 'mediaUrl', 'posterUrl']) {
    if (body[field] !== undefined) out(field, String(body[field] || '').trim().slice(0, 1000));
  }
  for (const field of ['headline', 'description', 'ctaLabel']) {
    if (body[field] !== undefined) out(field, String(body[field] || '').trim().slice(0, field === 'description' ? 500 : 120));
  }
  if (body.ctaLabel !== undefined && !String(body.ctaLabel || '').trim()) out('ctaLabel', 'Explore');
  if (body.duration !== undefined) {
    const duration = Number(body.duration);
    out('duration', Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null);
  }
  if (body.priority !== undefined) {
    const priority = Number(body.priority);
    out('priority', Number.isFinite(priority) ? Math.round(priority) : 0);
  }
  for (const field of ['startAt', 'endAt']) {
    if (body[field] !== undefined) {
      if (body[field] === null || body[field] === '') out(field, null);
      else {
        const date = new Date(body[field]);
        if (!Number.isFinite(date.getTime())) errors.push(`${field} must be a valid date.`);
        else out(field, date);
      }
    }
  }
  const placements = parsePlacements(data.placement || 'all');
  if (placements.includes('story') && (data.mediaType || 'image') !== 'video') {
    errors.push('Story ads must be video ads.');
  }
  return { data, errors };
};

const createAd = async (body) => {
  const { data, errors } = validateAdInput(body);
  if (errors.length) return { error: errors.join(' '), status: 400 };
  const ad = await prisma.ad.create({ data });
  invalidateAdCache();
  return { ad: serializeAd(ad) };
};

const updateAd = async (id, body) => {
  const existing = await prisma.ad.findUnique({ where: { id: String(id) } });
  if (!existing) return { error: 'Ad not found.', status: 404 };
  const merged = {
    advertiserName: existing.advertiserName,
    targetUrl: existing.targetUrl,
    placement: existing.placement,
    room: existing.room,
    mediaType: existing.mediaType,
    ...body,
  };
  const { data, errors } = validateAdInput(merged, { partial: true });
  if (errors.length) return { error: errors.join(' '), status: 400 };
  const ad = await prisma.ad.update({ where: { id: existing.id }, data });
  invalidateAdCache();
  return { ad: serializeAd(ad) };
};

const setAdStatus = async (id, status) => {
  if (!VALID_STATUSES.includes(status)) return { error: 'Status must be active, paused or ended.', status: 400 };
  try {
    const ad = await prisma.ad.update({ where: { id: String(id) }, data: { status } });
    invalidateAdCache();
    return { ad: serializeAd(ad) };
  } catch {
    return { error: 'Ad not found.', status: 404 };
  }
};

const deleteAd = async (id) => {
  try {
    await prisma.ad.delete({ where: { id: String(id) } });
    invalidateAdCache();
    return { ok: true };
  } catch {
    return { error: 'Ad not found.', status: 404 };
  }
};

const adStats = async () => {
  const ads = await prisma.ad.findMany({ orderBy: { createdAt: 'desc' } });
  const adIds = ads.map((ad) => ad.id);
  const events = adIds.length ? await prisma.adEvent.findMany({
    where: { adId: { in: adIds } },
    select: { adId: true, eventType: true, createdAt: true },
  }) : [];
  const now = Date.now();
  const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
  const weekStart = new Date(now - 7 * 86400000);
  const empty = () => ({ impressions: 0, clicks: 0, views: 0, ctr: 0 });
  const statsFor = (rows) => {
    const stats = empty();
    rows.forEach((row) => {
      if (row.eventType === 'impression') stats.impressions += 1;
      else if (row.eventType === 'click') stats.clicks += 1;
      else if (row.eventType === 'view') stats.views += 1;
    });
    stats.ctr = stats.impressions ? Number(((stats.clicks / stats.impressions) * 100).toFixed(2)) : 0;
    return stats;
  };
  return ads.map((ad) => {
    const rows = events.filter((event) => event.adId === ad.id);
    return {
      ...serializeAd(ad),
      stats: {
        today: statsFor(rows.filter((row) => new Date(row.createdAt) >= dayStart)),
        week: statsFor(rows.filter((row) => new Date(row.createdAt) >= weekStart)),
        all: statsFor(rows),
      },
    };
  });
};

module.exports = {
  VALID_PLACEMENTS,
  VALID_ROOMS,
  VALID_STATUSES,
  VALID_MEDIA_TYPES,
  VALID_EVENT_TYPES,
  normalizeRoom,
  serializeAd,
  listServingAds,
  recordAdEvents,
  createAd,
  updateAd,
  setAdStatus,
  deleteAd,
  adStats,
  invalidateAdCache,
};
