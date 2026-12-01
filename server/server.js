'use strict';
/**
 * Starts the app. The port opens immediately; the database is connected (schema
 * applied) and, with --seed-if-empty (production), the demo data is loaded in the same
 * process afterwards. Until then /api/health returns 503 "starting", so hosts like
 * Render detect the port at once and only route traffic when the app is ready.
 */
const { port, databaseUrl, demoMode } = require('./config/env');
const { initDb, getDb } = require('./db/connection');
const { createApp } = require('./app');

const app = createApp();
app.locals.ready = false;
const started = Date.now();
const server = app.listen(port, () => {
  console.log(`CAPACITI Journey Tracker listening on http://localhost:${port} (preparing the database…)`);
});

(async () => {
  const db = await initDb(); // connect + apply schema
  console.log(databaseUrl ? 'Database: Postgres (DATABASE_URL)' : 'Database: embedded Postgres (PGlite). Set DATABASE_URL for persistent storage.');
  if (process.argv.includes('--seed-if-empty')) {
    const demo = require('./db/seed');
    const seeded = await demo.seed(db);
    // Demo deployments: bring an older database's demo team in line with the current roles.
    if (!seeded && demoMode) await demo.syncDemoTeam(db);
  }
  app.locals.ready = true;
  console.log(`Ready in ${Math.round((Date.now() - started) / 1000)}s`);
})().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});

const shutdown = () => {
  server.close(async () => {
    try { await getDb().close(); } catch { /* not open yet, or already closed */ }
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
