'use strict';
require('./env');
process.env.NODE_ENV = 'test';
process.env.BCRYPT_ROUNDS = '4';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDatabase, setDb } = require('../server/db/connection');
const { seed, syncDemoTeam, DEMO_TEAM, RETIRED_DEMO_EMAILS } = require('../server/db/seed');

test('demo data: the seed matches the documented roles, and an older demo database is synced to them', async () => {
  const db = await openDatabase({ memory: true });
  setDb(db);
  assert.equal(await seed(db), true);
  assert.equal(await seed(db), false); // only seeds an empty database

  const roleOf = async (email) => (await db.one('SELECT role, is_active FROM users WHERE email = ?', email));
  for (const m of DEMO_TEAM) assert.deepEqual(await roleOf(m.email), { role: m.role, is_active: 1 }, m.name);
  assert.equal((await syncDemoTeam(db)).length, 0); // already in line: nothing to change

  // Make it look like an older demo deployment: wrong roles, a missing host, old demo accounts.
  const omphile = (await db.one("SELECT id FROM users WHERE email = 'omphile@capaciti.org.za'")).id;
  await db.run("UPDATE users SET role = 'support' WHERE id = ?", omphile);
  await db.run('DELETE FROM staff_streams WHERE user_id = ?', omphile);
  await db.run("UPDATE requests SET assigned_to = ? WHERE id = (SELECT MIN(id) FROM requests WHERE status NOT IN ('Resolved', 'Closed'))", omphile);
  await db.run("UPDATE users SET is_active = 0 WHERE email = 'thandi@ubuntuanalytics.co.za'");
  await db.run("UPDATE users SET role = 'support' WHERE email = 'ehrin@capaciti.org.za'");
  await db.run("INSERT INTO users (full_name, email, password_hash, role) VALUES ('Naledi Sithole', 'facilitator@capaciti.org.za', 'x', 'tdc'), ('Recruiter Demo', 'recruiter@capaciti.org.za', 'x', 'placement_specialist'), ('Lerato Khumalo', 'lerato@example.com', 'x', 'candidate')");

  const changes = await syncDemoTeam(db);
  assert.ok(changes.some((c) => c.includes('Omphile: support -> tech_champ')));
  assert.ok(changes.some((c) => c.includes('retired old demo accounts')));
  assert.ok(changes.some((c) => c.startsWith('reassigned request')));
  for (const m of DEMO_TEAM) assert.deepEqual(await roleOf(m.email), { role: m.role, is_active: 1 }, m.name);
  assert.deepEqual((await db.all('SELECT stream FROM staff_streams WHERE user_id = ? ORDER BY stream', omphile)).map((r) => r.stream), ['Cybersecurity', 'Data Science & Analytics', 'Software Development']);
  for (const e of RETIRED_DEMO_EMAILS) {
    const u = await db.one('SELECT is_active FROM users WHERE email = ?', e);
    if (u) assert.equal(u.is_active, 0, e);
  }
  // No open ticket is left with someone outside the support team.
  assert.equal((await db.one(`SELECT COUNT(*) AS n FROM requests r JOIN users u ON u.id = r.assigned_to
    WHERE r.status NOT IN ('Resolved', 'Closed') AND u.role NOT IN ('support', 'admin')`)).n, 0);

  // The demo sign-in buttons show exactly the documented people.
  process.env.DEMO_MODE = 'true';
  delete require.cache[require.resolve('../server/config/env')];
  delete require.cache[require.resolve('../server/modules/auth/auth.routes')];
  delete require.cache[require.resolve('../server/app')];
  const server = require('../server/app').createApp().listen(0);
  const { accounts } = await (await fetch(`http://127.0.0.1:${server.address().port}/api/auth/demo-accounts`)).json();
  server.close();
  assert.deepEqual(accounts.map((a) => `${a.role}:${a.name}`).sort(), [
    'admin:Bianca', 'candidate:Rebecca Adams', 'host_company:Thandi Khumalo', 'placement_specialist:Ehrin',
    'support:Bradley', 'tdc:Liyabona', 'tech_champ:Omphile',
  ]);
  await db.close();
});
