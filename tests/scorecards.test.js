'use strict';
require('./env');
process.env.NODE_ENV = 'test';
process.env.BCRYPT_ROUNDS = '4';
process.env.GEMINI_API_KEY = '';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { openDatabase, setDb } = require('../server/db/connection');
const { createApp } = require('../server/app');
const rubric = require('../server/modules/scorecards/rubric');

let db, server, base;
const jars = {};
const ids = {};
async function call(who, method, url, body) {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(jars[who] ? { Cookie: jars[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const c = res.headers.get('set-cookie');
  if (c) jars[who] = c.split(';')[0];
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
async function addUser(key, name, role, stream) {
  ids[key] = await db.insert('INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, ?)', name, `${key}@t.test`, bcrypt.hashSync('Passw0rd!', 4), role);
  if (role === 'candidate') await db.run('INSERT INTO candidate_profiles (user_id, stream) VALUES (?, ?)', ids[key], stream);
}

before(async () => {
  db = await openDatabase({ memory: true });
  setDb(db);
  await addUser('admin', 'Admin User', 'admin');
  await addUser('support', 'Support User', 'support');
  await addUser('tdc', 'Tess Coach', 'tdc');
  await addUser('champ', 'Tom Champ', 'tech_champ');
  await addUser('champ2', 'Other Champ', 'tech_champ');
  await addUser('ps', 'Pat Placement', 'placement_specialist');
  await addUser('host', 'Hana Host', 'host_company');
  await addUser('dev', 'Dev Candidate', 'candidate', 'Software Development');
  await addUser('other', 'Other Candidate', 'candidate', 'Software Development');
  await addUser('cloud', 'Cloud Candidate', 'candidate', 'Cloud Engineering');
  await db.run("INSERT INTO staff_streams (user_id, stream) VALUES (?, 'Software Development'), (?, 'Software Development'), (?, 'Cybersecurity')", ids.tdc, ids.champ, ids.champ2);
  const { createRequest } = require('../server/modules/requests/requests.service');
  const ticket = await createRequest(db, { actor: { id: ids.dev, role: 'candidate', fullName: 'Dev Candidate' }, title: 'Week 3 presentation', description: 'Sprint demo review for week 3, please score it.', categoryId: (await db.one('SELECT id FROM categories LIMIT 1')).id, priority: 'Low' });
  ids.ticket = ticket.id;
  ids.ticketRef = ticket.reference;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const k of Object.keys(ids).filter((x) => !x.startsWith('ticket'))) await call(k, 'POST', '/auth/login', { email: `${k}@t.test`, password: 'Passw0rd!' });
});
after(() => server.close());

test('the rubric is served with the exact 1-5 descriptions and two evaluator groups', async () => {
  const { body } = await call('dev', 'GET', '/scorecards/rubric');
  assert.equal(body.rubric.criteria.length, 6);
  assert.equal(body.rubric.maxTotal, 30);
  assert.deepEqual(body.rubric.groups.map((g) => g.label), ['Candidate Manager', 'Tech Team']);
  const attendance = body.rubric.criteria.find((c) => c.key === 'attendance');
  assert.equal(attendance.levels[4].description, "Candidate - Attended 5 days (X15 Check-In's)");
  const delivery = body.rubric.criteria.find((c) => c.key === 'project_delivery');
  assert.equal(delivery.levels[3].description, null); // score 4 has no rubric text
  assert.equal(delivery.levels[3].hasDescription, false);
  assert.match(body.rubric.criteria.find((c) => c.key === 'tech').levels[4].description, /Candidate is workready/);
  assert.deepEqual(rubric.criteriaFor('tdc'), ['attendance', 'communication']);
  assert.deepEqual(rubric.criteriaFor('tech_champ'), ['accountability', 'creativity_ownership', 'project_delivery', 'tech']);
  assert.equal(rubric.criteriaFor('admin').length, 6);
});

test('TDC scores the Candidate Manager criteria; totals are computed by the database', async () => {
  const bad = await call('tdc', 'POST', '/scorecards', { candidateId: ids.dev, weekNumber: 3, scores: { tech: 5 } });
  assert.equal(bad.status, 403);
  assert.equal(bad.body.error.code, 'SCORECARD_NOT_AUTHORISED');
  assert.equal((await call('tdc', 'POST', '/scorecards', { candidateId: ids.dev, weekNumber: 3, scores: { attendance: 6 } })).status, 400);
  assert.equal((await call('tdc', 'POST', '/scorecards', { candidateId: ids.dev, weekNumber: 27, scores: { attendance: 5 } })).status, 400);
  assert.equal((await call('tdc', 'POST', '/scorecards', { candidateId: ids.dev, weekNumber: 3, scores: {} })).status, 400);
  const ok = await call('tdc', 'POST', '/scorecards', {
    candidateId: ids.dev, weekNumber: 3, presentationLabel: 'Sprint 3 demo',
    scores: { attendance: 5, communication: 3 }, notes: { communication: 'Asked good questions twice.' }, overallNote: 'Solid week.', notesVisible: false,
  });
  assert.equal(ok.status, 201);
  const s = ok.body.scorecard;
  assert.deepEqual([s.totalScore, s.maxScore, s.percentageScore, s.evaluatorRole], [8, 10, 80, 'tdc']);
  const dup = await call('tdc', 'POST', '/scorecards', { candidateId: ids.dev, weekNumber: 3, scores: { attendance: 4 } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'SCORECARD_EXISTS');
});

test('Tech Champ scores the Tech Team criteria on a ticket; stream scope is enforced', async () => {
  assert.equal((await call('champ', 'POST', `/tickets/${ids.ticket}/scorecard`, { weekNumber: 3, scores: { attendance: 5 } })).status, 403);
  assert.equal((await call('champ2', 'POST', `/tickets/${ids.ticket}/scorecard`, { weekNumber: 3, scores: { tech: 4 } })).status, 404); // other stream
  assert.equal((await call('champ', 'POST', '/scorecards', { candidateId: ids.cloud, weekNumber: 3, scores: { tech: 4 } })).status, 404);
  const ok = await call('champ', 'POST', `/tickets/${ids.ticket}/scorecard`, {
    weekNumber: 3, scores: { accountability: 4, creativity_ownership: 5, project_delivery: 4, tech: 4 }, notes: { project_delivery: 'Exceeded the sprint goal slightly.' }, notesVisible: true,
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.scorecard.ticketId, ids.ticket);
  assert.equal(ok.body.scorecard.ticketReference, ids.ticketRef);
  assert.equal(ok.body.scorecard.totalScore, 17);
  const onTicket = await call('admin', 'GET', `/tickets/${ids.ticket}/scorecards`);
  assert.equal(onTicket.body.scorecards.length, 1);
  // A ticket can't be attached to a different candidate.
  assert.equal((await call('admin', 'POST', '/scorecards', { candidateId: ids.other, ticketId: ids.ticket, weekNumber: 3, scores: { tech: 3 } })).status, 400);
});

test('weekly summary combines both groups out of 30, and the trend tracks progress', async () => {
  await call('tdc', 'POST', '/scorecards', { candidateId: ids.dev, weekNumber: 1, scores: { attendance: 3, communication: 2 } });
  await call('champ', 'POST', '/scorecards', { candidateId: ids.dev, weekNumber: 1, scores: { accountability: 2, creativity_ownership: 3, project_delivery: 3, tech: 2 } });
  const { body } = await call('tdc', 'GET', `/candidates/${ids.dev}/scorecards`);
  assert.equal(body.canScore, true);
  assert.deepEqual(body.scorableCriteria, ['attendance', 'communication']);
  const [w1, w3] = body.weeks;
  assert.deepEqual([w1.weekNumber, w1.total, w1.max, w1.complete], [1, 15, 30, true]);
  assert.deepEqual([w3.weekNumber, w3.total, w3.max, w3.percentage, w3.complete], [3, 25, 30, 83.3, true]);
  assert.equal(w3.groups.candidate_manager.total, 8);
  assert.equal(w3.groups.tech_team.total, 17);
  assert.equal(w3.label, 'Sprint 3 demo');
  assert.deepEqual([body.trend.presentations, body.trend.first.percentage, body.trend.latest.percentage, body.trend.change], [2, 50, 83.3, 33.3]);
});

test('candidates see their own scorecards read-only, without unshared staff notes', async () => {
  const mine = await call('dev', 'GET', `/candidates/${ids.dev}/scorecards`);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.canScore, false);
  const tdcCard = mine.body.scorecards.find((s) => s.evaluatorRole === 'tdc' && s.weekNumber === 3);
  assert.deepEqual(tdcCard.notes, {});
  assert.equal(tdcCard.overallNote, '');
  const champCard = mine.body.scorecards.find((s) => s.evaluatorRole === 'tech_champ');
  assert.equal(champCard.notes.project_delivery, 'Exceeded the sprint goal slightly.'); // shared
  assert.equal((await call('dev', 'GET', `/candidates/${ids.other}/scorecards`)).status, 404);
  assert.equal((await call('dev', 'POST', '/scorecards', { candidateId: ids.dev, weekNumber: 4, scores: { attendance: 5 } })).status, 403);
  const exp = await fetch(`${base}/privacy/export-data`, { headers: { Cookie: jars.dev } });
  const data = JSON.parse(await exp.text());
  const exported = data.weeklyScorecards.find((s) => s.evaluator_role === 'tdc' && s.week_number === 3);
  assert.equal(exported.notes, undefined);
  assert.equal(exported.total_score, 8);
});

test('support views all, placement specialists only their pool, hosts never', async () => {
  const sup = await call('support', 'GET', `/candidates/${ids.dev}/scorecards`);
  assert.equal(sup.status, 200);
  assert.equal(sup.body.canScore, false);
  assert.equal(sup.body.scorecards.find((s) => s.evaluatorRole === 'tdc' && s.weekNumber === 3).overallNote, 'Solid week.');
  assert.equal((await call('support', 'POST', '/scorecards', { candidateId: ids.dev, weekNumber: 5, scores: { attendance: 5 } })).status, 403);
  assert.equal((await call('ps', 'GET', `/candidates/${ids.dev}/scorecards`)).status, 404); // not Work Ready
  assert.equal((await call('host', 'GET', `/candidates/${ids.dev}/scorecards`)).status, 403);
  assert.equal((await call('host', 'GET', '/scorecards/rubric')).status, 200);
});

test('edits: only the evaluator or an admin; every change is audited and the audit is append-only', async () => {
  const card = (await call('tdc', 'GET', `/candidates/${ids.dev}/scorecards`)).body.scorecards.find((s) => s.evaluatorRole === 'tdc' && s.weekNumber === 3);
  assert.equal((await call('champ', 'PUT', `/scorecards/${card.id}`, { scores: { attendance: 1 } })).status, 403);
  const own = await call('tdc', 'PUT', `/scorecards/${card.id}`, { scores: { attendance: 4, communication: 4 }, notesVisible: true, overallNote: 'Updated after the check-in log.' });
  assert.equal(own.status, 200);
  assert.equal(own.body.scorecard.totalScore, 8);
  assert.equal(own.body.scorecard.notesVisible, true);
  // An admin editing a TDC's card stays within the TDC's criteria.
  assert.equal((await call('admin', 'PUT', `/scorecards/${card.id}`, { scores: { tech: 5 } })).status, 403);
  const adm = await call('admin', 'PUT', `/scorecards/${card.id}`, { scores: { attendance: 5, communication: 4 } });
  assert.equal(adm.body.scorecard.updatedByName, 'Admin User');
  const hist = await call('tdc', 'GET', `/scorecards/${card.id}/history`);
  assert.deepEqual(hist.body.history.map((h) => [h.action, h.actor, h.totalScore]), [['created', 'Tess Coach', 8], ['updated', 'Tess Coach', 8], ['updated', 'Admin User', 9]]);
  assert.equal((await call('dev', 'GET', `/scorecards/${card.id}/history`)).status, 403);
  await assert.rejects(() => db.run('UPDATE scorecard_audit SET total_score = 0'), /AUDIT_LOG_IMMUTABLE/);
  await assert.rejects(() => db.run('DELETE FROM presentation_scorecards'), /AUDIT_LOG_IMMUTABLE/);
});

test('the database rejects scorecards that bypass the rules', async () => {
  const raw = (evaluator, scores, candidate = ids.dev, week = 9) => db.run(
    "INSERT INTO presentation_scorecards (candidate_id, evaluator_id, evaluator_role, week_number, scores_json) VALUES (?, ?, '', ?, ?)", candidate, evaluator, week, JSON.stringify({ scores }));
  await assert.rejects(() => raw(ids.support, { attendance: 3 }), /SCORECARD_NOT_AUTHORISED/);
  await assert.rejects(() => raw(ids.tdc, { tech: 3 }), /SCORECARD_CRITERION/);
  await assert.rejects(() => raw(ids.champ, { tech: 7 }), /SCORECARD_SCORE/);
  await assert.rejects(() => raw(ids.champ, { tech: 3.5 }), /SCORECARD_SCORE/);
  await assert.rejects(() => raw(ids.champ, {}), /SCORECARD_SCORES/);
  await assert.rejects(() => raw(ids.champ, { tech: 3 }, ids.cloud), /SCORECARD_NOT_AUTHORISED/);
  await assert.rejects(() => raw(ids.admin, { tech: 3 }, ids.tdc), /SCORECARD_CANDIDATE/);
  // Forged totals are recomputed.
  await db.run("INSERT INTO presentation_scorecards (candidate_id, evaluator_id, evaluator_role, week_number, scores_json, total_score, max_score) VALUES (?, ?, 'admin', 10, ?, 30, 30)", ids.dev, ids.champ, JSON.stringify({ scores: { tech: 2 } }));
  const row = await db.one('SELECT evaluator_role, total_score, max_score FROM presentation_scorecards WHERE week_number = 10');
  assert.deepEqual(row, { evaluator_role: 'tech_champ', total_score: 2, max_score: 5 });
  // The candidate, evaluator and week can't be changed, and updates must name who made them.
  await assert.rejects(() => db.run('UPDATE presentation_scorecards SET week_number = 11 WHERE week_number = 10'), /SCORECARD_IMMUTABLE/);
  await assert.rejects(() => db.run('UPDATE presentation_scorecards SET notes_visible = 1 WHERE week_number = 10'), /SCORECARD_ACTOR_REQUIRED/);
  // Users with scorecards can't be removed (deactivate instead).
  assert.equal((await call('admin', 'DELETE', `/admin/users/${ids.champ}`)).status, 409);
});

test('milestone-linked scorecards: bootcamp sprint weeks and programme checkpoints, types and evidence', async () => {
  const { body } = await call('champ', 'GET', '/scorecards/rubric');
  assert.deepEqual(body.milestones.filter((m) => m.track === 'bootcamp').map((m) => m.weekNumber), [1, 2, 3, 4]);
  assert.match(body.milestones.find((m) => m.key === 'bootcamp_w1').title, /Chatbot Prototype/);
  assert.ok(body.milestones.find((m) => m.key === 'bootcamp_w4').deliverables.includes('One-page tech profile'));
  assert.ok(body.rubric.presentationTypes.some((t) => t.label === 'Capstone / Industry Showcase'));
  // Bootcamp week 1 doesn't clash with programme week 1.
  const boot = await call('champ', 'POST', '/scorecards', {
    candidateId: ids.dev, track: 'bootcamp', milestoneKey: 'bootcamp_w4',
    scores: { accountability: 5, creativity_ownership: 5, project_delivery: 5, tech: 5 },
    evidence: [{ kind: 'github', url: 'https://github.com/dev/ai-showcase' }, { kind: 'demo', url: 'https://ai-showcase.example.com', label: 'Live demo' }, { kind: 'tech_profile', url: 'https://example.com/dev-profile.pdf' }],
  });
  assert.equal(boot.status, 201);
  const b = boot.body.scorecard;
  assert.deepEqual([b.track, b.weekNumber, b.milestoneKey, b.presentationType, b.presentationTypeLabel], ['bootcamp', 4, 'bootcamp_w4', 'capstone_showcase', 'Capstone / Industry Showcase']);
  assert.equal(b.evidence.length, 3);
  assert.equal(b.milestoneTitle, 'Showcase: End-to-End Solution, Live Demo, Documentation & Career Brand');
  const p1 = await call('champ', 'POST', '/scorecards', { candidateId: ids.dev, track: 'bootcamp', weekNumber: 1, scores: { tech: 3 } });
  assert.equal(p1.status, 201); // programme week 1 already exists; bootcamp week 1 is separate
  // Validation: bootcamp has 4 weeks; milestone must match track and week; links must be HTTPS.
  assert.equal((await call('champ', 'POST', '/scorecards', { candidateId: ids.dev, track: 'bootcamp', weekNumber: 5, scores: { tech: 3 } })).status, 400);
  assert.equal((await call('champ', 'POST', '/scorecards', { candidateId: ids.dev, track: 'programme', milestoneKey: 'bootcamp_w2', weekNumber: 2, scores: { tech: 3 } })).status, 400);
  assert.equal((await call('champ', 'POST', '/scorecards', { candidateId: ids.dev, milestoneKey: 'programme_m2', weekNumber: 9, scores: { tech: 3 } })).status, 400);
  assert.equal((await call('champ', 'POST', '/scorecards', { candidateId: ids.dev, weekNumber: 12, presentationType: 'karaoke', scores: { tech: 3 } })).status, 400);
  assert.equal((await call('champ', 'POST', '/scorecards', { candidateId: ids.dev, weekNumber: 12, scores: { tech: 3 }, evidence: [{ kind: 'github', url: 'javascript:alert(1)' }] })).status, 400);
  // The weekly sprint review fits any programme week; the database checks milestones too.
  const sprint = await call('champ', 'POST', '/scorecards', { candidateId: ids.dev, milestoneKey: 'programme_sprint', weekNumber: 12, scores: { tech: 4 } });
  assert.equal(sprint.body.scorecard.presentationType, 'sprint_demo');
  await assert.rejects(() => db.run("UPDATE presentation_scorecards SET milestone_key = 'programme_m6', updated_by = ? WHERE id = ?", ids.admin, sprint.body.scorecard.id), /SCORECARD_MILESTONE/);
});

test('presentation tracker: pending, partial and completed per presentation, scoped by role', async () => {
  const t = await call('champ', 'GET', '/scorecards/tracker?track=programme&week=3');
  assert.equal(t.status, 200);
  const dev = t.body.rows.find((r) => r.fullName === 'Dev Candidate');
  assert.equal(dev.status, 'completed');
  assert.deepEqual([dev.candidateManager.complete, dev.techTeam.complete, dev.total, dev.max], [true, true, 26, 30]);
  assert.ok(dev.history.length >= 3);
  assert.equal(t.body.rows.find((r) => r.fullName === 'Other Candidate').status, 'pending');
  assert.ok(!t.body.rows.some((r) => r.fullName === 'Cloud Candidate')); // outside the stream
  assert.deepEqual(t.body.summary, { candidates: 2, completed: 1, partial: 0, pending: 1 });
  const boot = await call('admin', 'GET', '/scorecards/tracker?track=bootcamp&milestone=bootcamp_w4');
  assert.equal(boot.body.weekNumber, 4);
  const devBoot = boot.body.rows.find((r) => r.fullName === 'Dev Candidate');
  assert.deepEqual([devBoot.status, devBoot.techTeam.complete, devBoot.candidateManager, devBoot.evidenceCount], ['partial', true, null, 3]);
  assert.ok(boot.body.rows.some((r) => r.fullName === 'Cloud Candidate')); // admins see everyone
  assert.equal((await call('support', 'GET', '/scorecards/tracker?week=3')).status, 200);
  assert.equal((await call('dev', 'GET', '/scorecards/tracker?week=3')).status, 403);
  assert.equal((await call('host', 'GET', '/scorecards/tracker?week=3')).status, 403);
  assert.equal((await call('champ', 'GET', '/scorecards/tracker?track=bootcamp&week=9')).status, 400);
});

test('candidate breakdown: average, trend, strengths and areas to improve', async () => {
  const { body } = await call('dev', 'GET', `/candidates/${ids.dev}/scorecards`);
  assert.ok(body.trend.presentations >= 4);
  assert.ok(body.trend.average > 0);
  const byKey = Object.fromEntries(body.insights.criteria.map((c) => [c.key, c]));
  assert.ok(byKey.creativity_ownership.average >= 4);
  assert.ok(body.insights.strengths.some((c) => c.key === 'creativity_ownership'));
  assert.ok(body.insights.improvements.every((c) => c.average < 3.5));
  // Bootcamp presentations come before programme weeks in the timeline.
  assert.equal(body.weeks[0].track, 'bootcamp');
  assert.equal(body.weeks.find((w) => w.track === 'bootcamp' && w.weekNumber === 4).milestone.key, 'bootcamp_w4');
});