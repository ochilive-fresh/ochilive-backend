// Starts a local embedded PostgreSQL instance for development.
// Data persists in ./data/pg. Run: node scripts/dev-db.js
const path = require('path');
const EmbeddedPostgres = require('embedded-postgres').default;

const pg = new EmbeddedPostgres({
  databaseDir: path.join(__dirname, '..', 'data', 'pg'),
  user: 'postgres',
  password: 'postgres',
  port: 5432,
  persistent: true,
});

(async () => {
  try {
    await pg.initialise();
    await pg.start();
    try {
      await pg.createDatabase('ochi');
    } catch {
      // database already exists
    }
    console.log('Embedded PostgreSQL running on postgresql://postgres:postgres@localhost:5432/ochi');
    process.on('SIGINT', async () => { await pg.stop(); process.exit(0); });
    process.on('SIGTERM', async () => { await pg.stop(); process.exit(0); });
  } catch (error) {
    console.error('Failed to start embedded PostgreSQL:', error);
    process.exit(1);
  }
})();
