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
  'First Bank of Nigeria', 'Kuda Bank', 'OPay', 'PalmPay', 'Sterling Bank', 'Fidelity Bank',
  'Wema Bank (ALAT)', 'First City Monument Bank (FCMB)', 'Polaris Bank', 'Unity Bank',
  'Heritage Bank', 'Keystone Bank', 'Globus Bank', 'Jaiz Bank', 'Suntrust Bank',
  'Stanbic IBTC Bank', 'Ecobank Nigeria', 'VFD Microfinance Bank', 'Titan Trust Bank',
  'Signature Bank', 'Providus Bank', 'Parkway-ReadySMS Microfinance Bank',
  'MintFi Microfinance Bank', 'Rubies Microfinance Bank', 'Safeguard Trust',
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
};
