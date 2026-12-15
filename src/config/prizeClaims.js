// Prize claim configuration. Secrets/values come from environment variables;
// bank and payout-method catalogues live here so the API and admin UI share
// one source of truth.

const envNumber = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

const CLAIM_WINDOW_DAYS = envNumber('CLAIM_WINDOW_DAYS', 30);
const CLAIM_PAYOUT_DAYS = envNumber('CLAIM_PAYOUT_DAYS', 5);

// NGN conversion rate applied when a winner chooses Naira. Falls back to the
// legacy USD_TO_NGN_RATE so existing deployments keep working.
const PRIZE_NGN_RATE = (() => {
  const value = Number(process.env.PRIZE_NGN_RATE ?? process.env.USD_TO_NGN_RATE);
  return Number.isFinite(value) && value > 0 ? value : null;
})();

// Usernames that can never claim prizes (team, seed and test accounts).
// Extend via CLAIM_EXCLUDED_USERNAMES="name1,name2" without a deploy.
const EXCLUDED_USERNAMES = new Set(
  ['feedtest_user', 'feedtest']
    .concat(String(process.env.CLAIM_EXCLUDED_USERNAMES || '').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean)),
);

const NGN_BANKS = [
  'Access Bank', 'Guaranty Trust Bank (GTBank)', 'Zenith Bank', 'United Bank for Africa (UBA)',
  'First Bank of Nigeria', 'Union Bank', 'Kuda Bank', 'OPay', 'PalmPay', 'Moniepoint Microfinance Bank',
  'Sterling Bank', 'Fidelity Bank', 'Wema Bank (ALAT)', 'First City Monument Bank (FCMB)',
  'Polaris Bank', 'Unity Bank', 'Heritage Bank', 'Keystone Bank', 'Globus Bank', 'Jaiz Bank',
  'Suntrust Bank', 'Stanbic IBTC Bank', 'Ecobank Nigeria', 'VFD Microfinance Bank',
  'Titan Trust Bank', 'Signature Bank', 'Providus Bank', 'Parkway-ReadySMS Microfinance Bank',
  'MintFi Microfinance Bank', 'Rubies Microfinance Bank', 'Safeguard Trust',
  'Citibank Nigeria', 'Standard Chartered Bank', 'Coronation Merchant Bank',
  'FBNQuest Merchant Bank', 'FSDH Merchant Bank', 'Lotus Bank', 'Premium Trust Bank',
  'FairMoney Microfinance Bank', 'Carbon Microfinance Bank', 'NPF Microfinance Bank',
  'TeamApt Microfinance Bank', 'BC Kash Microfinance Bank', 'Verite Microfinance Bank',
  'Bosak Microfinance Bank', 'Newedge Finance', 'Kredi Bank',
];

const CRYPTO_PROVIDERS = [
  'Bybit', 'Binance', 'OKX', 'Coinbase', 'Kraken', 'KuCoin', 'Crypto.com',
  'Bitget', 'Gate.io', 'MEXC', 'Other exchange / self-custody wallet',
];

const CRYPTO_ASSETS = ['USDT', 'USDC', 'BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'LTC', 'TRX', 'DOGE'];

const CRYPTO_NETWORKS = [
  'TRC20 (Tron)', 'ERC20 (Ethereum)', 'BEP20 (BSC)', 'Arbitrum', 'Base',
  'Optimism', 'Polygon', 'Avalanche C-Chain', 'Solana', 'Bitcoin',
  'Ethereum', 'Other network',
];

const USD_METHODS = [
  {
    key: 'usd_bank',
    label: 'USD bank account',
    fields: ['accountHolderName', 'bankName', 'accountNumberOrIban', 'swiftBic', 'country'],
  },
  {
    key: 'usd_email',
    label: 'Wise or PayPal email',
    fields: ['email', 'emailConfirm'],
  },
  {
    key: 'usd_crypto',
    label: 'Crypto wallet',
    fields: ['provider', 'asset', 'network', 'walletAddress', 'accountId'],
  },
];

// Users who can never see or claim prizes: team/seed/test accounts listed in
// CLAIM_EXCLUDED_USERNAMES. Admins are NOT excluded — an admin who genuinely
// wins a contest is still owed the prize.
const isClaimEligibleUser = (user) => {
  if (!user) return false;
  const username = String(user.username || '').trim().toLowerCase();
  if (EXCLUDED_USERNAMES.has(username)) return false;
  return true;
};

// Normalize a Nigerian phone number to 0XXXXXXXXXX (11 digits).
// Accepts 0803..., +234803..., 234803..., and 10-digit numbers.
const normalizeNgPhone = (value) => {
  let digits = String(value || '').replace(/[^\d]/g, '');
  if (digits.startsWith('234') && digits.length === 13) digits = `0${digits.slice(3)}`;
  else if (digits.length === 10) digits = `0${digits}`;
  return /^0\d{10}$/.test(digits) ? digits : '';
};

const normalizeAccountNumber = (value) => {
  const digits = String(value || '').replace(/\D/g, '');
  return /^\d{10}$/.test(digits) ? digits : '';
};

const NAME_PATTERN = /^[\p{L} ''.-]{3,80}$/u;

module.exports = {
  CLAIM_WINDOW_DAYS,
  CLAIM_PAYOUT_DAYS,
  PRIZE_NGN_RATE,
  EXCLUDED_USERNAMES,
  NGN_BANKS,
  USD_METHODS,
  CRYPTO_PROVIDERS,
  CRYPTO_ASSETS,
  CRYPTO_NETWORKS,
  isClaimEligibleUser,
  normalizeNgPhone,
  normalizeAccountNumber,
  NAME_PATTERN,
};
