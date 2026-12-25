/**
 * Check Cloudinary account usage against the free-tier 25-credit limit.
 *
 *   node scripts/check-cloudinary-usage.js
 *
 * Prints stored assets / bandwidth used this month and a rough estimate of
 * how many video views the remaining bandwidth supports.
 */
require('dotenv').config();
const cloudinary = require('cloudinary').v2;

const main = async () => {
  if (!process.env.CLOUDINARY_URL) {
    console.error('CLOUDINARY_URL is not set in .env.');
    process.exit(1);
  }
  cloudinary.config({ secure: true });

  const usage = await cloudinary.api.usage();
  const plan = usage.plan || {};
  const bandwidth = usage.bandwidth || {};
  const storage = usage.storage || {};

  const bandwidthUsed = (bandwidth.used || 0) / 1e9;
  const bandwidthLimit = (bandwidth.limit || 25) / 1e9;
  const storageUsed = (storage.used || 0) / 1e9;
  const storageLimit = (storage.limit || 25) / 1e9;

  // A transformed 720p q_auto:eco video averages ~0.5-1.5 MB per minute of
  // playback; assume ~4 MB per typical short clip view as a conservative
  // per-view cost.
  const BYTES_PER_VIEW = 4 * 1024 * 1024;
  const remainingBytes = Math.max(0, (bandwidth.limit || 25e9) - (bandwidth.used || 0));
  const estViewsLeft = Math.floor(remainingBytes / BYTES_PER_VIEW);

  console.log('Cloudinary usage this billing period');
  console.log('-------------------------------------');
  console.log(`Plan credits:        ${plan.credits || 'n/a'}`);
  console.log(`Bandwidth:           ${bandwidthUsed.toFixed(2)} / ${bandwidthLimit.toFixed(0)} GB (${((bandwidthUsed / bandwidthLimit) * 100).toFixed(1)}%)`);
  console.log(`Storage:             ${storageUsed.toFixed(2)} / ${storageLimit.toFixed(0)} GB (${((storageUsed / storageLimit) * 100).toFixed(1)}%)`);
  console.log(`Remaining bandwidth: ${(remainingBytes / 1e9).toFixed(1)} GB`);
  console.log(`~Estimated views left at ~4 MB/view: ${estViewsLeft.toLocaleString()}`);

  const pct = (bandwidth.used || 0) / (bandwidth.limit || 25e9);
  if (pct > 0.8) console.log('\nWARNING: bandwidth is above 80% of the free limit.');
  else if (pct > 0.5) console.log('\nNote: bandwidth is above 50% of the free limit.');
};

main().catch((error) => {
  console.error('Usage check failed:', error?.message || error);
  process.exit(1);
});
