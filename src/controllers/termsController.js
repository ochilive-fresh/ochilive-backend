const prisma = require('../db/prisma');

const getTermsStatus = async (req, res) => {
  try {
    const version = String(req.query?.version || '').trim();
    if (!version) return res.status(400).json({ message: 'version is required.' });
    const row = await prisma.userTermsAcceptance.findUnique({
      where: { userId_version: { userId: String(req.user.id), version } },
      select: { acceptedAt: true },
    });
    return res.json({ accepted: Boolean(row), acceptedAt: row?.acceptedAt || null });
  } catch (error) {
    console.error('getTermsStatus error:', error.message);
    return res.status(500).json({ message: 'Unable to check terms status.' });
  }
};

const acceptTerms = async (req, res) => {
  try {
    const version = String(req.body?.version || '').trim();
    if (!version) return res.status(400).json({ message: 'version is required.' });
    const row = await prisma.userTermsAcceptance.upsert({
      where: { userId_version: { userId: String(req.user.id), version } },
      update: {},
      create: {
        userId: String(req.user.id),
        version,
        userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
      },
    });
    return res.json({ accepted: true, acceptedAt: row.acceptedAt });
  } catch (error) {
    console.error('acceptTerms error:', error.message);
    return res.status(500).json({ message: 'Unable to save your acceptance. Please try again.' });
  }
};

module.exports = { getTermsStatus, acceptTerms };
