// Simple in-memory per-user rate limiter for post edits.
// ~10 requests per minute per authenticated user.

const WINDOW_MS = 60 * 1000;
const MAX_REQUESTS = 10;
const hits = new Map();

const editRateLimit = (req, res, next) => {
  const key = String(req.user?.id || req.ip || 'anon');
  const now = Date.now();
  const stamps = (hits.get(key) || []).filter((time) => now - time < WINDOW_MS);
  if (stamps.length >= MAX_REQUESTS) {
    return res.status(429).json({ message: 'Too many edits. Please wait a moment and try again.' });
  }
  stamps.push(now);
  hits.set(key, stamps);
  if (hits.size > 5000) {
    for (const [id, times] of hits) {
      if (!times.length || now - times[times.length - 1] > WINDOW_MS) hits.delete(id);
    }
  }
  return next();
};

module.exports = editRateLimit;
