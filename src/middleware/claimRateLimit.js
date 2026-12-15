// Simple in-memory per-user rate limiter for sensitive endpoints.
// ~5 requests per minute per authenticated user.

const WINDOW_MS = 60 * 1000;
const MAX_REQUESTS = 5;
const hits = new Map();

const claimRateLimit = (req, res, next) => {
  const key = String(req.user?.id || req.ip || 'anon');
  const now = Date.now();
  const stamps = (hits.get(key) || []).filter((time) => now - time < WINDOW_MS);
  if (stamps.length >= MAX_REQUESTS) {
    return res.status(429).json({ message: 'Too many requests. Please wait a moment and try again.' });
  }
  stamps.push(now);
  hits.set(key, stamps);
  // Opportunistic cleanup so the map does not grow unbounded.
  if (hits.size > 5000) {
    for (const [id, times] of hits) {
      if (!times.length || now - times[times.length - 1] > WINDOW_MS) hits.delete(id);
    }
  }
  return next();
};

module.exports = claimRateLimit;
