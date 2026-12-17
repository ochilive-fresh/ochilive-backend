// One-time announcements. ACTIVE_ANNOUNCEMENT_ID controls both the pop-up and
// the Alerts-tab alert for new users: set the env var to empty (or a different
// id) to disable delivery. The full wording lives in the frontend config
// (src/config/announcements.js); only the alert text is needed server-side.

const ANNOUNCEMENTS = {
  'comments-live-2026-12': {
    id: 'comments-live-2026-12',
    title: 'Comments are now live!',
    alertText: 'Comments are now live! You can comment on your favorite posts. Sorry for the inconvenience, and thank you for waiting.',
  },
};

const envFlag = process.env.ACTIVE_ANNOUNCEMENT_ID;
const ACTIVE_ANNOUNCEMENT_ID = envFlag === undefined
  ? 'comments-live-2026-12'
  : (envFlag || null);

const getActiveAnnouncement = () => {
  if (!ACTIVE_ANNOUNCEMENT_ID) return null;
  const announcement = ANNOUNCEMENTS[ACTIVE_ANNOUNCEMENT_ID];
  return announcement ? { ...announcement } : null;
};

module.exports = { ANNOUNCEMENTS, ACTIVE_ANNOUNCEMENT_ID, getActiveAnnouncement };
