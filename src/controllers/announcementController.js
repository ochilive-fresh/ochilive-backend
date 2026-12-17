const { getActiveAnnouncement, ANNOUNCEMENTS } = require('../config/announcements');
const { isAnnouncementSeen, markAnnouncementSeen } = require('../services/announcementStore');

// GET /announcements/active — the caller's own seen-status for the active
// announcement. User id always comes from the JWT via authGuard.
const getActiveAnnouncementStatus = async (req, res) => {
  const announcement = getActiveAnnouncement();
  if (!announcement) return res.json({ active: null });
  const seen = await isAnnouncementSeen(req.user.id, announcement.id);
  return res.json({ active: { id: announcement.id, seen } });
};

// POST /announcements/:id/seen — records dismissal for the caller only.
const markSeen = async (req, res) => {
  const id = String(req.params.id || '');
  if (!ANNOUNCEMENTS[id]) return res.status(404).json({ message: 'Unknown announcement.' });
  await markAnnouncementSeen(req.user.id, id);
  return res.json({ ok: true });
};

module.exports = { getActiveAnnouncementStatus, markSeen };
