const prisma = require('../db/prisma');
const { createNotification } = require('../services/notificationStore');
const { findById } = require('../services/userStore');
const { logAdminAction } = require('./adminController');
const {
  CLAIM_WINDOW_DAYS,
  CLAIM_PAYOUT_DAYS,
  PRIZE_NGN_RATE,
  NGN_BANKS,
  USD_METHODS,
  CRYPTO_PROVIDERS,
  CRYPTO_ASSETS,
  CRYPTO_NETWORKS,
  isClaimEligibleUser,
  normalizeNgPhone,
  normalizeAccountNumber,
  NAME_PATTERN,
} = require('../config/prizeClaims');

const ROOM_LABELS = { 'dark-humor': 'Dark Humor', jokes: 'Jokes' };
const roomLabel = (room) => ROOM_LABELS[room] || String(room || '');
const MAX_RESUBMISSIONS = 1;

const claimWindowCutoff = () => new Date(Date.now() - CLAIM_WINDOW_DAYS * 24 * 60 * 60 * 1000);

const isEligibleUser = isClaimEligibleUser;

const maskClaim = (claim) => ({
  id: claim.id,
  winnerId: claim.winnerId,
  status: claim.status,
  currency: claim.currency,
  amountUsd: Number(claim.amountUsd || 0),
  amountNgn: claim.amountNgn == null ? null : Number(claim.amountNgn),
  rateUsed: claim.rateUsed == null ? null : Number(claim.rateUsed),
  payoutMethod: claim.payoutMethod || '',
  accountLast4: claim.accountLast4 || '',
  adminNote: claim.status === 'rejected' ? (claim.adminNote || '') : '',
  paymentReference: claim.status === 'paid' ? (claim.paymentReference || '') : '',
  resubmissionCount: Number(claim.resubmissionCount || 0),
  claimedAt: claim.claimedAt,
  paidAt: claim.paidAt || null,
});

const serializeWin = (winner, claim) => ({
  id: winner.id,
  room: winner.room,
  roomLabel: roomLabel(winner.room),
  weekStart: winner.weekStart,
  weekEnd: winner.weekEnd,
  prizeAmount: Number(winner.prizeAmount || 0),
  prizeCurrency: winner.prizeCurrency || 'USD',
  postId: winner.postId || '',
  postDeleted: !winner.postId || Boolean(winner.postDeletedAt),
  disqualified: Boolean(winner.disqualified),
  disqualifiedReason: winner.disqualifiedReason || '',
  claim: claim ? maskClaim(claim) : null,
  claimable: !winner.disqualified && (!claim || (claim.status === 'rejected' && Number(claim.resubmissionCount || 0) < MAX_RESUBMISSIONS)),
});

const notifyClaim = (userId, comment) => createNotification({
  recipientId: userId,
  actorId: 'ochi-system',
  actorName: 'Ochi',
  actorUsername: 'ochilive',
  type: 'prize-claim',
  comment,
  videoTitle: 'Prize claim update',
});

const cleanString = (value, max = 200) => String(value ?? '').trim().slice(0, max);

const fail = (res, status, message) => res.status(status).json({ message });

// ---------------------------------------------------------------------------
// Winner-facing endpoints (all authenticated; user id always comes from JWT)
// ---------------------------------------------------------------------------

exports.getClaimConfig = async (req, res) => {
  return res.json({
    ngnRate: PRIZE_NGN_RATE,
    payoutDays: CLAIM_PAYOUT_DAYS,
    windowDays: CLAIM_WINDOW_DAYS,
    ngnBanks: NGN_BANKS,
    usdMethods: USD_METHODS,
    cryptoProviders: CRYPTO_PROVIDERS,
    cryptoAssets: CRYPTO_ASSETS,
    cryptoNetworks: CRYPTO_NETWORKS,
  });
};

const loadUserWins = async (userId) => {
  const cutoff = claimWindowCutoff();
  const winners = await prisma.contestWinner.findMany({
    where: { userId: String(userId), createdAt: { gte: cutoff }, disqualified: false },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  if (!winners.length) return [];
  const claims = await prisma.prizeClaim.findMany({
    where: { winnerId: { in: winners.map((w) => w.id) } },
  });
  const claimByWinner = new Map(claims.map((c) => [c.winnerId, c]));
  return winners.map((w) => serializeWin(w, claimByWinner.get(w.id) || null));
};

exports.getClaimAvailability = async (req, res) => {
  try {
    const user = await findById(req.user.id);
    if (!isEligibleUser(user)) return res.json({ eligible: false, wins: [] });
    const wins = await loadUserWins(req.user.id);
    return res.json({
      eligible: true,
      wins,
      claimableCount: wins.filter((w) => w.claimable).length,
    });
  } catch (error) {
    console.error('Claim availability failed:', error.message);
    return res.status(500).json({ message: 'Unable to load prize claims right now.' });
  }
};

exports.listMyClaims = async (req, res) => {
  try {
    const claims = await prisma.prizeClaim.findMany({
      where: { userId: String(req.user.id) },
      orderBy: { claimedAt: 'desc' },
      take: 50,
    });
    return res.json({ claims: claims.map(maskClaim) });
  } catch (error) {
    console.error('My claims list failed:', error.message);
    return res.status(500).json({ message: 'Unable to load your claims right now.' });
  }
};

const validateDetails = (currency, method, details) => {
  const d = details && typeof details === 'object' ? details : {};
  if (d.confirmed !== true) return { error: 'Please confirm your payout details are correct.' };

  if (currency === 'NGN') {
    if (method !== 'ngn_bank') return { error: 'Unsupported payout method.' };
    const fields = {};
    const accountHolderName = cleanString(d.accountHolderName, 100);
    const bank = cleanString(d.bank, 100);
    const accountNumber = normalizeAccountNumber(d.accountNumber);
    const phone = normalizeNgPhone(d.phone);
    if (!NAME_PATTERN.test(accountHolderName)) fields.accountHolderName = 'Enter the account holder name (letters, spaces, hyphens, apostrophes or periods, 3–80 characters).';
    // Accept the canonical bank name or any typed name matching a bank.
    const bankMatch = NGN_BANKS.find((b) => b.toLowerCase() === bank.toLowerCase()) || (NGN_BANKS.includes(bank) ? bank : '');
    if (!bankMatch) fields.bank = 'Choose your bank from the list.';
    if (!accountNumber) fields.accountNumber = 'Account number must be exactly 10 digits.';
    if (!phone) fields.phone = 'Enter a valid phone number (e.g. 0803 000 0000, +234 803 000 0000).';
    if (Object.keys(fields).length) {
      return { error: Object.values(fields)[0], fields };
    }
    return {
      details: { accountHolderName, bank: bankMatch, accountNumber, phone },
      accountLast4: accountNumber.slice(-4),
    };
  }

  if (currency === 'USD') {
    if (method === 'usd_bank') {
      const accountHolderName = cleanString(d.accountHolderName, 100);
      const bankName = cleanString(d.bankName, 100);
      const accountNumberOrIban = cleanString(d.accountNumberOrIban, 40);
      const swiftBic = cleanString(d.swiftBic, 20).toUpperCase();
      const country = cleanString(d.country, 60);
      if (accountHolderName.length < 2) return { error: 'Enter the account holder name.' };
      if (bankName.length < 2) return { error: 'Enter the bank name.' };
      if (!/^[A-Za-z0-9]{5,34}$/.test(accountNumberOrIban)) return { error: 'Enter a valid account number or IBAN.' };
      if (!/^([A-Za-z0-9]{8}|[A-Za-z0-9]{11})$/.test(swiftBic)) return { error: 'Enter a valid SWIFT/BIC code (8 or 11 characters).' };
      if (country.length < 2) return { error: 'Enter the country.' };
      return {
        details: { accountHolderName, bankName, accountNumberOrIban, swiftBic, country },
        accountLast4: accountNumberOrIban.slice(-4),
      };
    }
    if (method === 'usd_email') {
      const email = cleanString(d.email, 254).toLowerCase();
      const emailConfirm = cleanString(d.emailConfirm, 254).toLowerCase();
      const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
      if (!emailOk) return { error: 'Enter a valid email address.' };
      if (email !== emailConfirm) return { error: 'Email addresses do not match.' };
      return {
        details: { email },
        accountLast4: email.slice(-4),
      };
    }
    if (method === 'usd_crypto') {
      const provider = cleanString(d.provider, 60);
      const asset = cleanString(d.asset, 10).toUpperCase();
      const network = cleanString(d.network, 40);
      const walletAddress = cleanString(d.walletAddress, 128);
      const accountId = cleanString(d.accountId, 100);
      if (!CRYPTO_PROVIDERS.includes(provider)) return { error: 'Choose where your crypto wallet is held.' };
      if (!CRYPTO_ASSETS.includes(asset)) return { error: 'Choose a supported crypto asset.' };
      if (!CRYPTO_NETWORKS.includes(network)) return { error: 'Choose a supported network.' };
      if (!/^[A-Za-z0-9]{20,128}$/.test(walletAddress)) return { error: 'Enter a valid wallet address (letters and numbers only, 20–128 characters).' };
      return {
        details: { provider, asset, network, walletAddress, accountId },
        accountLast4: walletAddress.slice(-4),
      };
    }
    return { error: 'Unsupported payout method.' };
  }

  return { error: 'Choose a supported currency.' };
};

exports.submitClaim = async (req, res) => {
  try {
    const winnerId = cleanString(req.body?.winnerId, 64);
    const currency = cleanString(req.body?.currency, 10).toUpperCase();
    const method = cleanString(req.body?.method, 30);
    if (!winnerId || !['NGN', 'USD'].includes(currency)) {
      return fail(res, 400, 'Choose a win and a supported currency.');
    }

    const winner = await prisma.contestWinner.findUnique({ where: { id: winnerId } });
    const user = await findById(req.user.id);
    // Same 404 for missing wins and wins owned by someone else: do not leak existence.
    if (!winner || String(winner.userId) !== String(req.user.id) || !isEligibleUser(user)) {
      return fail(res, 404, 'Win not found.');
    }
    if (winner.disqualified) {
      return fail(res, 403, `This win was disqualified.${winner.disqualifiedReason ? ` ${winner.disqualifiedReason}` : ''}`);
    }
    if (new Date(winner.createdAt) < claimWindowCutoff()) {
      return fail(res, 410, 'This win is outside the claim window and can no longer be claimed.');
    }

    const existing = await prisma.prizeClaim.findUnique({ where: { winnerId } });
    const resubmitting = existing && existing.status === 'rejected';
    if (existing && !resubmitting) {
      return fail(res, 409, existing.status === 'paid' ? 'This prize has already been claimed and paid.' : 'A claim for this win is already pending review.');
    }
    if (resubmitting && Number(existing.resubmissionCount || 0) >= MAX_RESUBMISSIONS) {
      return fail(res, 409, 'This claim was already resubmitted and can no longer be changed.');
    }

    const amountUsd = Number(winner.prizeAmount || 0);
    // No automatic FX conversion: the prize is always $X USD. For NGN bank
    // payouts the admin converts manually at payment time.
    const amountNgn = null;
    const rateUsed = null;

    const validated = validateDetails(currency, method, req.body?.details);
    if (validated.error) {
      return res.status(400).json({ message: validated.error, fields: validated.fields || {} });
    }

    const data = {
      userId: String(req.user.id),
      currency,
      amountUsd,
      amountNgn,
      rateUsed,
      payoutMethod: method,
      payoutDetails: JSON.stringify(validated.details),
      accountLast4: validated.accountLast4,
      status: 'pending',
      adminNote: '',
      paymentReference: '',
      paidAt: null,
      paidBy: '',
    };

    let claim;
    try {
      claim = resubmitting
        ? await prisma.prizeClaim.update({
            where: { id: existing.id },
            data: { ...data, resubmissionCount: { increment: 1 }, claimedAt: new Date() },
          })
        : await prisma.prizeClaim.create({ data: { ...data, winnerId } });
    } catch (error) {
      if (error?.code === 'P2002') return fail(res, 409, 'A claim for this win already exists.');
      throw error;
    }

    await notifyClaim(req.user.id, 'Your prize claim was received. We will pay you soon.');
    return res.status(resubmitting ? 200 : 201).json({ claim: maskClaim(claim) });
  } catch (error) {
    console.error('Prize claim submit failed:', error.message);
    return res.status(500).json({ message: 'Couldn’t submit your claim. Tap to retry.' });
  }
};

// ---------------------------------------------------------------------------
// Admin endpoints (mounted under /admin which already applies adminGuard)
// ---------------------------------------------------------------------------

const { findRoomPostRaw } = require('../services/roomStore');

const winnerInfo = async (claim) => {
  const winner = await prisma.contestWinner.findUnique({ where: { id: claim.winnerId } }).catch(() => null);
  const post = winner?.postId ? await findRoomPostRaw(winner.postId).catch(() => null) : null;
  return {
    winnerId: claim.winnerId,
    room: winner?.room || '',
    roomLabel: roomLabel(winner?.room),
    weekStart: winner?.weekStart || null,
    weekEnd: winner?.weekEnd || null,
    prizeAmount: winner ? Number(winner.prizeAmount || 0) : null,
    prizeCurrency: winner?.prizeCurrency || 'USD',
    postId: winner?.postId || '',
    postText: winner?.postText || '',
    postExists: Boolean(post),
    postDeletedBy: winner?.postDeletedBy || '',
    disqualified: Boolean(winner?.disqualified),
    disqualifiedReason: winner?.disqualifiedReason || '',
    userId: claim.userId,
  };
};

const adminSerialize = (claim, winner) => ({
  ...maskClaim(claim),
  payoutDetails: (() => { try { return JSON.parse(claim.payoutDetails || '{}'); } catch { return {}; } })(),
  winner,
});

exports.adminListClaims = async (req, res) => {
  try {
    const status = cleanString(req.query?.status, 20).toLowerCase();
    const page = Math.max(1, Number(req.query?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query?.limit) || 20));
    const where = ['pending', 'paid', 'rejected'].includes(status) ? { status } : {};
    const [claims, total, pendingCount] = await Promise.all([
      prisma.prizeClaim.findMany({
        where,
        orderBy: { claimedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.prizeClaim.count({ where }),
      prisma.prizeClaim.count({ where: { status: 'pending' } }),
    ]);
    const items = await Promise.all(claims.map(async (claim) => {
      const winner = await winnerInfo(claim);
      const user = await prisma.user.findUnique({ where: { id: claim.userId }, select: { id: true, username: true, name: true, profilePictureUrl: true } }).catch(() => null);
      return { ...adminSerialize(claim, winner), username: user?.username || '', userName: user?.name || '', userAvatar: user?.profilePictureUrl || '' };
    }));
    return res.json({ claims: items, hasMore: page * limit < total, page, total, pendingCount });
  } catch (error) {
    console.error('Admin prize claims list failed:', error.message);
    return res.status(500).json({ message: 'Unable to load prize claims right now.' });
  }
};

exports.adminGetClaim = async (req, res) => {
  try {
    const claim = await prisma.prizeClaim.findUnique({ where: { id: String(req.params.id || '') } });
    if (!claim) return fail(res, 404, 'Claim not found.');
    const winner = await winnerInfo(claim);
    const user = await prisma.user.findUnique({ where: { id: claim.userId }, select: { id: true, username: true, name: true, email: true, profilePictureUrl: true } }).catch(() => null);
    return res.json({ claim: { ...adminSerialize(claim, winner), username: user?.username || '', userName: user?.name || '', userEmail: user?.email || '', userAvatar: user?.profilePictureUrl || '' } });
  } catch (error) {
    console.error('Admin prize claim detail failed:', error.message);
    return res.status(500).json({ message: 'Unable to load the claim right now.' });
  }
};

exports.adminMarkPaid = async (req, res) => {
  try {
    const claim = await prisma.prizeClaim.findUnique({ where: { id: String(req.params.id || '') } });
    if (!claim) return fail(res, 404, 'Claim not found.');
    if (claim.status !== 'pending') return fail(res, 409, `This claim is already ${claim.status}.`);

    const paymentReference = cleanString(req.body?.paymentReference, 120);
    let paidAt = new Date();
    if (req.body?.paidAt) {
      const parsed = new Date(req.body.paidAt);
      if (Number.isNaN(parsed.getTime())) return fail(res, 400, 'Enter a valid payment date.');
      paidAt = parsed;
    }

    const updated = await prisma.prizeClaim.update({
      where: { id: claim.id },
      data: {
        status: 'paid',
        paymentReference,
        paidAt,
        paidBy: String(req.user?.id || ''),
      },
    });
    const prize = `$${Number(claim.amountUsd || 0).toFixed(Number.isInteger(claim.amountUsd) ? 0 : 2)}`;
    await notifyClaim(claim.userId, `Your ${prize} prize has been paid.${paymentReference ? ` Reference: ${paymentReference}.` : ''}`);
    await logAdminAction(req, {
      targetType: 'prize_claim', targetId: claim.id, action: 'mark_prize_paid',
      details: { winnerId: claim.winnerId, paymentReference, amountUsd: claim.amountUsd, currency: claim.currency },
    });
    return res.json({ claim: maskClaim(updated), message: 'Claim marked as paid.' });
  } catch (error) {
    console.error('Admin mark prize paid failed:', error.message);
    return res.status(500).json({ message: 'Unable to update the claim right now.' });
  }
};

exports.adminRejectClaim = async (req, res) => {
  try {
    const claim = await prisma.prizeClaim.findUnique({ where: { id: String(req.params.id || '') } });
    if (!claim) return fail(res, 404, 'Claim not found.');
    if (claim.status !== 'pending') return fail(res, 409, `This claim is already ${claim.status}.`);

    const reason = cleanString(req.body?.reason, 300);
    if (reason.length < 3) return fail(res, 400, 'Enter a short reason for the rejection.');

    const updated = await prisma.prizeClaim.update({
      where: { id: claim.id },
      data: { status: 'rejected', adminNote: reason },
    });
    await notifyClaim(claim.userId, `Your prize claim was rejected. ${reason}`);
    await logAdminAction(req, {
      targetType: 'prize_claim', targetId: claim.id, action: 'reject_prize_claim',
      details: { winnerId: claim.winnerId, reason },
    });
    return res.json({ claim: maskClaim(updated), message: 'Claim rejected.' });
  } catch (error) {
    console.error('Admin reject prize claim failed:', error.message);
    return res.status(500).json({ message: 'Unable to update the claim right now.' });
  }
};
