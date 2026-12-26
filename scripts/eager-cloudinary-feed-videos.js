require('dotenv').config();
const cloudinary = require('cloudinary').v2;
const { getFeedVideoEagerTransformation } = require('../src/services/cloudinaryService');

const apply = process.argv.includes('--apply');
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='));
const limit = limitArg ? Number(limitArg.slice('--limit='.length)) : Infinity;
const allowedPrefixes = ['ochi-live/uploads/', 'ochi-live/videos/', 'ochi-live/migrated/'];

if (Number.isNaN(limit) || limit < 1) {
  throw new Error('--limit must be a positive number.');
}
if (!process.env.CLOUDINARY_URL) {
  throw new Error('Cloudinary is not configured. Add CLOUDINARY_URL to backend/.env.');
}

cloudinary.config({ secure: true });

async function main() {
  const resources = [];
  let nextCursor;

  do {
    const page = await cloudinary.api.resources({
      resource_type: 'video',
      type: 'upload',
      prefix: 'ochi-live/',
      max_results: 500,
      next_cursor: nextCursor,
    });

    for (const resource of page.resources || []) {
      if (allowedPrefixes.some((prefix) => resource.public_id.startsWith(prefix))) {
        resources.push(resource.public_id);
        if (resources.length >= limit) break;
      }
    }

    if (resources.length >= limit || !page.next_cursor) break;
    nextCursor = page.next_cursor;
  } while (nextCursor);

  console.log(`${apply ? 'Queueing eager transforms for' : 'Found'} ${resources.length} feed video assets.`);
  if (!apply) {
    console.log('Dry run only. Re-run with --apply to request Cloudinary eager generation.');
    return;
  }

  let failed = 0;
  for (let index = 0; index < resources.length; index += 1) {
    try {
      await cloudinary.uploader.explicit(resources[index], {
        resource_type: 'video',
        type: 'upload',
        eager: [getFeedVideoEagerTransformation()],
        eager_async: true,
      });
    } catch (error) {
      failed += 1;
      console.error(`Eager transform request ${index + 1} failed: ${error.message}`);
    }
  }

  console.log(`Eager transform requests completed: ${resources.length - failed}/${resources.length}.`);
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
