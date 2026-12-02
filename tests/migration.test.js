'use strict';
require('./env');
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../server/db/connection');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'server', 'db', 'schema.sql'), 'utf8');

test('an existing database with the old roles and tables migrates to the Journey Tracker roles', async () => {
  const db = await openDatabase({ memory: true });
  // Recreate the pre-rename shape: old table/column names and old role values.
  await db.exec(`
    ALTER TABLE users DROP CONSTRAINT users_role_check;
    ALTER TABLE staff_streams RENAME TO facilitator_streams;
    ALTER TABLE shortlists RENAME COLUMN owner_id TO recruiter_id;
    ALTER TABLE shortlists RENAME TO recruiter_shortlist;
    ALTER TABLE interview_requests RENAME COLUMN specialist_id TO recruiter_id;
    ALTER TABLE placements RENAME COLUMN specialist_id TO recruiter_id;
  `);
  const fac = await db.insert("INSERT INTO users (full_name, email, password_hash, role) VALUES ('Old Facil', 'f@t.test', 'x', 'facilitator')");
  const rec = await db.insert("INSERT INTO users (full_name, email, password_hash, role) VALUES ('Old Recruiter', 'r@t.test', 'x', 'recruiter')");
  const cand = await db.insert("INSERT INTO users (full_name, email, password_hash, role) VALUES ('Cand', 'c@t.test', 'x', 'candidate')");
  await db.run("INSERT INTO facilitator_streams (user_id, stream) VALUES (?, 'Software Development')", fac);
  await db.run('INSERT INTO recruiter_shortlist (recruiter_id, candidate_id, note) VALUES (?, ?, ?)', rec, cand, 'kept');

  // Re-applying the schema (as every start does) migrates in place.
  await db.tx(async (t) => t.exec(SCHEMA));

  const roles = Object.fromEntries((await db.all('SELECT email, role FROM users')).map((r) => [r.email, r.role]));
  assert.deepEqual(roles, { 'f@t.test': 'tdc', 'r@t.test': 'placement_specialist', 'c@t.test': 'candidate' });
  assert.deepEqual(await db.one('SELECT user_id, stream FROM staff_streams'), { user_id: fac, stream: 'Software Development' });
  assert.deepEqual(await db.one('SELECT owner_id, note FROM shortlists'), { owner_id: rec, note: 'kept' });
  assert.ok(await db.one("SELECT 1 FROM information_schema.columns WHERE table_name = 'interview_requests' AND column_name = 'specialist_id'"));
  assert.ok(await db.one("SELECT 1 FROM information_schema.columns WHERE table_name = 'placements' AND column_name = 'specialist_id'"));
  // The old role names are rejected from now on.
  await assert.rejects(() => db.run("INSERT INTO users (full_name, email, password_hash, role) VALUES ('X', 'x@t.test', 'x', 'facilitator')"), (err) => err.code === '23514');
  await db.close();
});
