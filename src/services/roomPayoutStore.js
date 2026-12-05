const prisma = require('../db/prisma');
const { findPayoutDetailsById, updateById } = require('./userStore');

const PAYSTACK_BASE_URL = 'https://api.paystack.co';

const getPaystackSecret = () => String(process.env.PAYSTACK_SECRET_KEY || '').trim();

const paystackRequest = async (path, options = {}) => {
  const secret = getPaystackSecret();
  if (!secret) {
    const error = new Error('Prize payouts are not configured. Add PAYSTACK_SECRET_KEY to the backend environment.');
    error.status = 503;
    throw error;
  }
  const response = await fetch(`${PAYSTACK_BASE_URL}${path}`, {
    ...options,
    signal: options.signal || AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('Paystack returned an unreadable response.');
  }
  if (!response.ok || !payload.status) {
    const error = new Error(payload.message || `Paystack request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return payload.data;
};

const listPayoutBanks = async (currency) => {
  const normalizedCurrency = String(currency || '').toUpperCase();
  if (!['NGN', 'USD'].includes(normalizedCurrency)) {
    const error = new Error('Choose a supported prize payout currency.');
    error.status = 400;
    throw error;
  }
  const data = await paystackRequest(`/bank?currency=${encodeURIComponent(normalizedCurrency)}&perPage=100`);
  return (Array.isArray(data) ? data : []).map((bank) => ({
    name: String(bank.name || ''),
    code: String(bank.code || ''),
    currency: normalizedCurrency,
  })).filter((bank) => bank.name && bank.code);
};

const getPayoutProfile = async (userId) => {
  const user = await findPayoutDetailsById(String(userId));
  if (user) {
    return {
      currency: user.payoutCurrency || '',
      bankName: user.payoutBankName || '',
      accountName: user.payoutAccountName || '',
      accountLast4: user.payoutAccountLast4 || '',
      configured: Boolean(user.payoutRecipientCode),
      recipientCode: user.payoutRecipientCode || '',
    };
  }
  return null;
};

const savePayoutRecipient = async ({ userId, name, accountNumber, bankCode, bankName, currency }) => {
  const normalizedCurrency = String(currency || '').toUpperCase();
  const cleanAccountNumber = String(accountNumber || '').replace(/\s/g, '');
  if (!['USD', 'NGN'].includes(normalizedCurrency)) {
    const error = new Error('Choose USD or NGN as your prize payout currency.');
    error.status = 400;
    throw error;
  }
  if (normalizedCurrency === 'NGN' && (!Number.isFinite(Number(process.env.USD_TO_NGN_RATE)) || Number(process.env.USD_TO_NGN_RATE) <= 0)) {
    const error = new Error('NGN payouts are unavailable until USD_TO_NGN_RATE is configured on the backend.');
    error.status = 503;
    throw error;
  }
  if (!/^\d{6,20}$/.test(cleanAccountNumber) || !String(bankCode || '').trim()) {
    const error = new Error('Enter a valid bank account number and choose a bank.');
    error.status = 400;
    throw error;
  }
  if (!String(name || '').trim()) {
    const error = new Error('Enter the account holder name.');
    error.status = 400;
    throw error;
  }
  const banks = await listPayoutBanks(normalizedCurrency);
  if (!banks.some((bank) => bank.code === String(bankCode).trim())) {
    const error = new Error('Choose a bank listed for the selected payout currency.');
    error.status = 400;
    throw error;
  }
  const recipient = await paystackRequest('/transferrecipient', {
    method: 'POST',
    body: JSON.stringify({
      type: 'nuban',
      name: String(name || '').trim(),
      account_number: cleanAccountNumber,
      bank_code: String(bankCode).trim(),
      currency: normalizedCurrency,
    }),
  });
  const updates = {
    payoutRecipientCode: String(recipient.recipient_code || ''),
    payoutCurrency: normalizedCurrency,
    payoutBankName: String(bankName || recipient.details?.bank_name || '').trim(),
    payoutAccountName: String(recipient.details?.account_name || name || '').trim(),
    payoutAccountLast4: cleanAccountNumber.slice(-4),
  };
  if (!updates.payoutRecipientCode) throw new Error('Paystack did not return a payout recipient code.');
  const updatedUser = await updateById(String(userId), updates);
  if (!updatedUser) throw new Error('Account not found while saving payout details.');
  return {
    currency: updates.payoutCurrency,
    bankName: updates.payoutBankName,
    accountName: updates.payoutAccountName,
    accountLast4: updates.payoutAccountLast4,
    configured: true,
  };
};

const calculatePrizeAmount = (currency, prizeUsd = 7) => {
  if (currency === 'USD') return Math.round(prizeUsd * 100);
  if (currency === 'NGN') {
    const rate = Number(process.env.USD_TO_NGN_RATE);
    if (!Number.isFinite(rate) || rate <= 0) {
      const error = new Error('NGN prize payout is unavailable until USD_TO_NGN_RATE is configured.');
      error.status = 503;
      throw error;
    }
    return Math.round(prizeUsd * rate * 100);
  }
  const error = new Error('Winner payout currency is unsupported.');
  error.status = 400;
  throw error;
};

const roundId = (round) => String(round.id || round._id);

const claimPendingPayout = async (round, reference, profile, amount) => {
  const { count } = await prisma.roomContestRound.updateMany({
    where: {
      id: roundId(round),
      status: 'complete',
      winnerCreatorId: String(round.winnerCreatorId),
      payoutStatus: 'pending',
      payoutReference: '',
    },
    data: {
      payoutStatus: 'processing',
      payoutReference: reference,
      payoutCurrency: profile.currency,
      payoutAmount: amount,
      payoutMessage: '',
    },
  });
  if (count === 0) return null;
  return prisma.roomContestRound.findUnique({ where: { id: roundId(round) } });
};

const requestPrizeTransfer = async (round, profile) => {
  if (!profile?.configured || !profile.recipientCode) return null;
  if (!getPaystackSecret()) {
    const error = new Error('Prize payouts are not configured. Add PAYSTACK_SECRET_KEY to the backend environment.');
    error.status = 503;
    throw error;
  }
  const amount = calculatePrizeAmount(profile.currency, Number(round.prizeAmount || 7));
  const reference = `ochi-room-prize-${roundId(round)}-${profile.currency.toLowerCase()}`;
  const claimed = await claimPendingPayout(round, reference, profile, amount);
  if (!claimed) return null;

  try {
    const transfer = await paystackRequest('/transfer', {
      method: 'POST',
      body: JSON.stringify({
        source: 'balance',
        amount,
        recipient: profile.recipientCode,
        reason: `Ochi Rooms weekly contest prize ${round.startAt}`,
        reference,
        currency: profile.currency,
      }),
    });
    const paid = String(transfer.status || '').toLowerCase() === 'success';
    const update = {
      payoutStatus: paid ? 'paid' : 'processing',
      payoutMessage: paid ? 'Paystack confirmed the prize transfer.' : `Paystack transfer status: ${transfer.status || 'pending'}.`,
    };
    await prisma.roomContestRound.updateMany({
      where: { id: claimed.id, payoutReference: reference },
      data: update,
    });
    return { status: update.payoutStatus, reference };
  } catch (error) {
    await prisma.roomContestRound.updateMany({
      where: { id: claimed.id, payoutReference: reference },
      data: { payoutStatus: 'pending', payoutMessage: error.message },
    });
    return { status: 'pending', reference, message: error.message };
  }
};

const refreshPrizeTransfer = async (round) => {
  if (round.payoutStatus !== 'processing' || !round.payoutReference || !getPaystackSecret()) return round;
  try {
    const transfer = await paystackRequest(`/transfer/verify/${encodeURIComponent(round.payoutReference)}`);
    const status = String(transfer.status || '').toLowerCase();
    const payoutStatus = status === 'success' ? 'paid' : ['failed', 'reversed'].includes(status) ? 'failed' : 'processing';
    const payoutMessage = status === 'success'
      ? 'Paystack confirmed the prize transfer.'
      : payoutStatus === 'failed'
        ? `Paystack transfer ${status}; manual payout is required.`
        : `Paystack transfer status: ${status || 'pending'}.`;
    await prisma.roomContestRound.updateMany({
      where: { id: roundId(round), payoutReference: round.payoutReference },
      data: { payoutStatus, payoutMessage },
    });
    return { ...round, payoutStatus, payoutMessage };
  } catch (error) {
    console.warn('Unable to verify Ochi Rooms prize transfer:', error.message);
    return round;
  }
};

const processPendingWinnerPayouts = async (userId) => {
  const rounds = await prisma.roomContestRound.findMany({
    where: {
      status: 'complete',
      winnerCreatorId: String(userId),
      payoutStatus: 'pending',
      payoutReference: '',
    },
  });
  const profile = await getPayoutProfile(userId);
  if (!profile?.configured || !getPaystackSecret()) return [];
  const results = [];
  for (const round of rounds) {
    const result = await requestPrizeTransfer(round, profile);
    if (result) results.push(result);
  }
  return results;
};

const getPayoutServiceError = (error) => ({ status: Number(error.status) || 500, message: error.message || 'Prize payout request failed.' });

module.exports = {
  listPayoutBanks, getPayoutProfile, savePayoutRecipient, calculatePrizeAmount,
  requestPrizeTransfer, refreshPrizeTransfer, processPendingWinnerPayouts, getPayoutServiceError,
};
