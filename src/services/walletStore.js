const prisma = require('../db/prisma');

const getWallet = async (userId) => {
  const wallet = await prisma.wallet.upsert({
    where: { userId: String(userId) },
    update: {},
    create: { userId: String(userId) },
  });
  const recentTransactions = await prisma.walletTransaction.findMany({
    where: { userId: String(userId) },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return { ...wallet, recentTransactions };
};

const creditWallet = async (userId, amount, reference, currency = 'NGN', metadata = {}) => {
  const uid = String(userId);
  const existing = await prisma.walletTransaction.findUnique({
    where: { userId_reference: { userId: uid, reference: String(reference) } },
  });
  if (!existing) {
    try {
      await prisma.$transaction([
        prisma.wallet.upsert({
          where: { userId: uid },
          update: { availableBalance: { increment: Number(amount) } },
          create: { userId: uid, currency: String(currency), availableBalance: Number(amount) },
        }),
        prisma.walletTransaction.create({
          data: {
            userId: uid,
            reference: String(reference),
            type: 'funding',
            amount: Number(amount),
            currency: String(currency),
            status: 'settled',
            source: 'Paystack',
            metadata,
          },
        }),
      ]);
    } catch (error) {
      if (error.code !== 'P2002') throw error;
    }
  }
  return getWallet(uid);
};

module.exports = { getWallet, creditWallet };
