#!/usr/bin/env node
// Dry run: node scripts/update-post-urls.mjs
// After reviewing both logs, update at most N references with:
// node scripts/update-post-urls.mjs --run --limit N --approve-logs --allow-production-db
// The production-database flag is required only when DATABASE_URL is remote.
import {
  createDatabasePool,
  delay,
  ensureLogFile,
  fieldSql,
  headUrl,
  indexStoredMediaReferences,
  isCloudinaryUrl,
  isR2Url,
  loadMediaRows,
  logPath,
  parseArgs,
  retry,
  writeJsonAtomic,
} from './media-migration-common.mjs';

const MIGRATION_LOG = logPath('migration-log.json');
const SHRINK_LOG = logPath('shrink-log.json');
const BACKUP_LOG = logPath('url-update-backup.json');
const args = new Set(process.argv.slice(2));
const restoring = args.has('--restore');

const isRemoteDatabase = () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return false;
  const hostname = new URL(databaseUrl).hostname.toLowerCase();
  return !['localhost', '127.0.0.1', '::1'].includes(hostname);
};

const loadApprovedChanges = async () => {
  const [migration, shrink] = await Promise.all([
    ensureLogFile(MIGRATION_LOG, { entries: [] }),
    ensureLogFile(SHRINK_LOG, { entries: [] }),
  ]);
  const changes = new Map();
  for (const log of [migration, shrink]) {
    for (const entry of log.entries || []) {
      if (entry.status !== 'uploaded') continue;
      for (const reference of entry.references || []) {
        if (!reference.newUrl || !reference.field || !reference.table || reference.recordId == null) continue;
        const key = `${reference.table}:${reference.recordId}:${reference.field}:${JSON.stringify(reference.jsonPath || [])}`;
        const change = {
          table: reference.table,
          recordId: String(reference.recordId),
          field: reference.field,
          jsonPath: reference.jsonPath || null,
          oldUrl: reference.oldUrl ?? null,
          newUrl: reference.newUrl,
        };
        const existing = changes.get(key);
        if (existing && (existing.oldUrl !== change.oldUrl || existing.newUrl !== change.newUrl)) {
          throw new Error(`Conflicting approved log entries for ${reference.table}.${reference.field}, record ${reference.recordId}.`);
        }
        changes.set(key, change);
      }
    }
  }
  return [...changes.values()];
};

const loadRestoreChanges = async () => {
  const backup = await ensureLogFile(BACKUP_LOG, { version: 1, entries: [] });
  return (backup.entries || [])
    .filter((entry) => ['applied', 'pending', 'restore-pending'].includes(entry.status))
    .map((entry) => ({
      ...entry,
      oldUrl: entry.newUrl,
      newUrl: entry.oldUrl,
      restoring: true,
    }));
};

const buildUpdate = (change) => {
  const { table, field, primaryKey } = fieldSql(change.table, change.field);
  if (change.jsonPath) {
    return {
      sql: `UPDATE ${table} SET ${field} = jsonb_set(${field}, $1::text[], to_jsonb($2::text), false) WHERE ${primaryKey} = $3 AND ${field} #>> $1::text[] = $4`,
      values: [change.jsonPath, change.newUrl, change.recordId, change.oldUrl],
    };
  }
  if (change.oldUrl === null || change.oldUrl === '') {
    return {
      sql: `UPDATE ${table} SET ${field} = $1 WHERE ${primaryKey} = $2 AND (${field} IS NULL OR ${field} = '')`,
      values: [change.newUrl, change.recordId],
    };
  }
  return {
    sql: `UPDATE ${table} SET ${field} = $1 WHERE ${primaryKey} = $2 AND ${field} = $3`,
    values: [change.newUrl, change.recordId, change.oldUrl],
  };
};

const verifyPosts = async (pool, inspectHeaders) => {
  const rowsByTable = await loadMediaRows(pool);
  const failures = [];
  const failedPostIds = new Set();
  const contentRows = [
    ...(rowsByTable.Video || []).map((row) => ({ table: 'Video', row, media: 'mediaUrl', thumb: 'thumbnailUrl' })),
    ...(rowsByTable.RoomPost || [])
      .filter((row) => String(row.mediaType || 'text').toLowerCase() !== 'text')
      .map((row) => ({ table: 'RoomPost', row, media: 'mediaUrl', thumb: 'thumbnailUrl' })),
    ...(rowsByTable.ContestWinner || [])
      .filter((row) => String(row.postMediaType || 'text').toLowerCase() !== 'text')
      .map((row) => ({ table: 'ContestWinner', row, media: 'postMediaUrl', thumb: 'postThumbnailUrl' })),
  ];
  for (const item of contentRows) {
    for (const field of [item.media, item.thumb]) {
      const url = item.row[field];
      if (!url || !isR2Url(url)) {
        failures.push({ id: String(item.row.id), field: `${item.table}.${field}`, reason: 'URL is missing or not hosted on R2.' });
        failedPostIds.add(`${item.table}:${item.row.id}`);
      }
    }
  }

  const references = indexStoredMediaReferences(rowsByTable);
  const r2Urls = [...references.keys()].filter(isR2Url);
  for (const url of references.keys()) {
    if (isCloudinaryUrl(url)) {
      for (const reference of references.get(url) || []) {
        failures.push({ id: reference.recordId, field: `${reference.table}.${reference.field}`, reason: 'Cloudinary URL remains.' });
      }
    }
  }
  if (inspectHeaders) {
    for (const url of r2Urls) {
      try {
        await retry(() => headUrl(url));
      } catch (error) {
        for (const reference of references.get(url) || []) {
          failures.push({ id: reference.recordId, field: `${reference.table}.${reference.field}`, reason: error?.message || String(error) });
          if (['Video', 'RoomPost', 'ContestWinner'].includes(reference.table)) {
            failedPostIds.add(`${reference.table}:${reference.recordId}`);
          }
        }
      }
      await delay(100);
    }
  }
  return { total: contentRows.length, ready: contentRows.length - failedPostIds.size, failures };
};

async function main() {
  const { run, limit } = parseArgs(process.argv.slice(2));
  if (run && !args.has('--approve-logs') && !restoring) {
    throw new Error('Database updates require --approve-logs after you have reviewed migration-log.json and shrink-log.json.');
  }
  if (run && !args.has('--approve-logs') && restoring) {
    throw new Error('Restoring URLs requires --approve-logs to confirm the backup file is the intended restore point.');
  }
  if (run && isRemoteDatabase() && !args.has('--allow-production-db')) {
    throw new Error('Refusing to write to a remote database. Add --allow-production-db after verifying the target database.');
  }

  const pool = createDatabasePool();
  const backup = await ensureLogFile(BACKUP_LOG, { version: 1, entries: [] });
  const changes = restoring ? await loadRestoreChanges() : await loadApprovedChanges();
  const selected = run ? changes.slice(0, limit) : changes;
  let applied = 0;
  let alreadyCurrent = 0;
  let skipped = 0;

  try {
    console.log(`URL updates available: ${changes.length}; selected: ${selected.length}; mode: ${run ? 'RUN' : 'DRY RUN'}${restoring ? ' (RESTORE)' : ''}.`);
    for (const [index, change] of selected.entries()) {
      const { sql, values } = buildUpdate(change);
      if (!run) {
        console.log(`PLAN ${index + 1}/${selected.length}: ${change.table}.${change.field}, record ${change.recordId}.`);
        continue;
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query(sql, values);
        if (result.rowCount === 1) {
          let backupEntry = null;
          if (restoring) {
            backupEntry = backup.entries.find((entry) =>
              entry.table === change.table && entry.recordId === change.recordId
              && entry.field === change.field && JSON.stringify(entry.jsonPath || []) === JSON.stringify(change.jsonPath || [])
              && ['applied', 'pending', 'restore-pending'].includes(entry.status));
            if (backupEntry) backupEntry.status = 'restore-pending';
          } else {
            backupEntry = {
              table: change.table,
              recordId: change.recordId,
              field: change.field,
              jsonPath: change.jsonPath,
              oldUrl: change.oldUrl,
              newUrl: change.newUrl,
              status: 'pending',
              changedAt: new Date().toISOString(),
            };
            backup.entries.push(backupEntry);
          }
          await writeJsonAtomic(BACKUP_LOG, backup);
          await client.query('COMMIT');
          if (backupEntry) {
            backupEntry.status = restoring ? 'restored' : 'applied';
            await writeJsonAtomic(BACKUP_LOG, backup);
          }
          applied += 1;
          console.log(`UPDATED ${index + 1}/${selected.length}: ${change.table}.${change.field}, record ${change.recordId}.`);
        } else {
          await client.query('ROLLBACK');
          skipped += 1;
          console.log(`SKIP ${index + 1}/${selected.length}: source value changed or record no longer exists.`);
        }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    alreadyCurrent = changes.length - selected.length;
    if (run && !restoring) {
      const verification = await verifyPosts(pool, true);
      console.log(`Post URL verification: ${verification.ready}/${verification.total} posts have reachable R2 media and thumbnails; ${verification.failures.length} fields failed.`);
      for (const failure of verification.failures) {
        console.log(`VERIFY-FAIL ${failure.id} ${failure.field}: ${failure.reason}`);
      }
    } else if (!run) {
      const verification = await verifyPosts(pool, false);
      console.log(`Current posts on R2: ${verification.ready}/${verification.total}; ${verification.failures.length} media fields still need migration.`);
    }
    console.log(`Done. updated=${applied}, skipped=${skipped}, not-selected=${alreadyCurrent}; backup=${BACKUP_LOG.split(/[\\/]/).pop()}.`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error?.message || String(error));
  process.exitCode = 1;
});
