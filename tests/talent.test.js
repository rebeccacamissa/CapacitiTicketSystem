'use strict';
require('./env');
process.env.NODE_ENV = 'test';
process.env.BCRYPT_ROUNDS = '4';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { openDatabase, setDb } = require('../server/db/connection');

let db;
const { createApp } = require('../server/app');
let server, base;
const cookies = {};
const ids = {};

async function call(who, method, path, body) {
  const response = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookies[who] ? { Cookie: cookies[who] } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const cookie = response.headers.get('set-cookie');
  if (cookie) cookies[who] = cookie.split(';')[0];
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function addUser(name, email, role) {
  return db.insert('INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, ?)', name, email, bcrypt.hashSync('Passw0rd!', 4), role);
}

before(async () => {
  db = await openDatabase({ memory: true });
  setDb(db);
  ids.recruiter = await addUser('Placement User', 'recruiter@test.example', 'placement_specialist');
  ids.host = await addUser('Host User', 'host@test.example', 'host_company');
  ids.candidate = await addUser('Candidate User', 'candidate@test.example', 'candidate');
  ids.support = await addUser('Support User', 'support@test.example', 'support');
  (await db.run('INSERT INTO candidate_profiles (user_id, stream, cohort) VALUES (?, ?, ?)', ids.candidate, 'Software Development', 'Test cohort'));
  const requirement = (await db.one(`
    SELECT mr.id FROM milestone_requirements mr
    JOIN milestones m ON m.id = mr.milestone_id
    ORDER BY m.sort_order, mr.sort_order LIMIT 1
  `));
  (await db.run('INSERT INTO candidate_requirement_progress (candidate_id, requirement_id, verified_by) VALUES (?, ?, ?)', ids.candidate, requirement.id, ids.support));
  ids.admin = await addUser('Admin User', 'admin@test.example', 'admin');
  // Make the candidate Work Ready through audited decisions (admin override, as no TDC/Tech Champ exists here).
  for (const [from, to, o] of [['enrolled', 'training', 0], ['training', 'work_ready', 1]]) {
    await db.run("INSERT INTO stage_decisions (candidate_id, from_stage, to_stage, direction, decided_by, reason, is_override) VALUES (?, ?, ?, 'forward', ?, 'Test setup for the talent pool', ?)", ids.candidate, from, to, ids.admin, o);
    const { changes } = await db.run('UPDATE candidate_stages SET stage = ?, updated_at = now_iso() WHERE candidate_id = ?', to, ids.candidate);
    if (!changes) await db.run('INSERT INTO candidate_stages (candidate_id, stage) VALUES (?, ?)', ids.candidate, to);
  }

  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const [user, email] of [
    ['recruiter', 'recruiter@test.example'],
    ['candidate', 'candidate@test.example'],
    ['support', 'support@test.example'],
    ['host', 'host@test.example'],
  ]) {
    const response = await call(user, 'POST', '/auth/login', { email, password: 'Passw0rd!' });
    assert.equal(response.status, 200);
  }
});

after(() => server.close());

test('Placement Specialists see the Work Ready pool; hosts only visible profiles; neither reaches ticket APIs', async () => {
  const summary = await call('recruiter', 'GET', '/talent/summary');
  assert.equal(summary.status, 200);
  assert.equal(summary.body.visibleProfiles, 1);
  assert.equal(summary.body.hiddenProfiles, 1);
  assert.equal((await call('host', 'GET', '/talent/summary')).body.visibleProfiles, 0);
  assert.equal((await call('host', 'GET', `/talent/profiles/${ids.candidate}`)).status, 404);
  assert.equal((await call('recruiter', 'GET', '/talent/profiles/1')).status, 404);
  assert.equal((await call('recruiter', 'GET', '/requests')).status, 403);
  assert.equal((await call('recruiter', 'GET', '/workflow/rules')).status, 403);
  assert.equal((await call('recruiter', 'GET', '/search?q=Candidate')).status, 403);
  assert.equal((await call('recruiter', 'GET', '/people/birthdays')).status, 403);
  assert.equal((await call('candidate', 'GET', '/talent/candidates')).status, 403);
  assert.equal((await call('support', 'GET', '/talent/candidates')).status, 403);
});

test('candidates make their profile visible to employers; hosts read only the shared data', async () => {
  const privateDraft = await call('candidate', 'GET', '/talent/me');
  assert.equal(privateDraft.status, 200);
  assert.equal(privateDraft.body.portfolio.isPublished, false);

  const publish = await call('candidate', 'PATCH', '/talent/me', {
    isPublished: true,
    headline: 'Junior software developer',
    summary: 'Interested in accessible web applications.',
    skills: 'JavaScript, SQL, JavaScript',
    githubUrl: 'https://github.com/candidate',
  });
  assert.equal(publish.status, 200);
  assert.deepEqual(publish.body.portfolio.skills, ['JavaScript', 'SQL']);

  const project = await call('candidate', 'POST', '/talent/me/projects', {
    title: 'Accessible application',
    description: 'Built an accessible application prototype.',
    projectUrl: 'https://example.com/project',
    evidenceUrl: 'https://example.com/evidence',
  });
  assert.equal(project.status, 201);

  const board = await call('host', 'GET', '/talent/candidates?q=JavaScript&stream=Software%20Development');
  assert.equal(board.status, 200);
  assert.equal(board.body.candidates.length, 1);
  assert.equal(board.body.candidates[0].fullName, 'Candidate User');
  assert.equal(board.body.candidates[0].stage, 'work_ready');

  const profile = await call('host', 'GET', `/talent/profiles/${ids.candidate}`);
  assert.equal(profile.status, 200);
  assert.equal(profile.body.profile.email, undefined);
  assert.equal((await call('recruiter', 'GET', `/talent/profiles/${ids.candidate}`)).body.profile.email, 'candidate@test.example');
  assert.equal(profile.body.profile.verifiedCredentials.length, 1);
  assert.equal(profile.body.profile.verifiedCredentials[0].verifiedBy, 'Support User');
  assert.equal(profile.body.profile.projects.length, 1);

  const rejectedLink = await call('candidate', 'PATCH', '/talent/me', { cvUrl: 'javascript:alert(1)' });
  assert.equal(rejectedLink.status, 400);
  assert.equal((await call('host', 'PATCH', `/talent/profiles/${ids.candidate}`, { summary: 'Not allowed' })).status, 404);

  await call('candidate', 'PATCH', '/talent/me', { isPublished: false });
  assert.equal((await call('host', 'GET', '/talent/summary')).body.visibleProfiles, 0);
  assert.equal((await call('host', 'GET', `/talent/profiles/${ids.candidate}`)).status, 404);
  assert.equal((await call('recruiter', 'GET', `/talent/profiles/${ids.candidate}`)).status, 200);
});
