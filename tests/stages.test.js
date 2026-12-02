'use strict';
require('./env');
process.env.NODE_ENV = 'test';
process.env.BCRYPT_ROUNDS = '4';
process.env.GEMINI_API_KEY = ''; // empty (not deleted) so .env can't switch AI on during tests; // AI tailoring must degrade gracefully without a key

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
process.env.UPLOAD_DIR = path.join(os.tmpdir(), `capaciti-test-uploads-${process.pid}`);

const { openDatabase, setDb } = require('../server/db/connection');
let db;
const { createApp } = require('../server/app');
const bcrypt = require('bcryptjs');
const { numbersNotInOriginal } = require('../server/modules/portfolio/cv-tailor.service');

let server, base;
const jars = {};
async function call(who, method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(jars[who] ? { Cookie: jars[who] } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const cookie = res.headers.get('set-cookie');
  if (cookie) jars[who] = cookie.split(';')[0];
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

const ids = {};
async function addUser(key, name, role, stream) {
  ids[key] = await db.insert('INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, ?)', name, `${key}@t.test`, bcrypt.hashSync('Passw0rd!', 4), role);
  if (role === 'candidate') await db.run('INSERT INTO candidate_profiles (user_id, stream) VALUES (?, ?)', ids[key], stream);
}
const stageOf = async (id) => (await db.one('SELECT stage FROM candidate_stages WHERE candidate_id = ?', id))?.stage || 'enrolled';
const decide = (who, id, toStage, reason, extra = {}) => call(who, 'POST', `/stages/candidates/${id}/decisions`, { toStage, reason, ...extra });
const signOff = (who, id, kind, note = 'Reviewed and ready.') => call(who, 'POST', `/stages/candidates/${id}/signoffs`, { kind, note });

before(async () => {
  db = await openDatabase({ memory: true });
  setDb(db);
  await addUser('admin', 'Admin User', 'admin');
  await addUser('support', 'Support User', 'support');
  await addUser('tdc', 'Tess Coach', 'tdc');
  await addUser('champ', 'Tom Champ', 'tech_champ');
  await addUser('ps', 'Pat Placement', 'placement_specialist');
  await addUser('host', 'Hana Host', 'host_company');
  await addUser('host2', 'Hugo Host', 'host_company');
  await addUser('dev', 'Dev Candidate', 'candidate', 'Software Development');
  await addUser('cloud', 'Cloud Candidate', 'candidate', 'Cloud Engineering');
  await db.run("INSERT INTO staff_streams (user_id, stream) VALUES (?, 'Software Development'), (?, 'Software Development')", ids.tdc, ids.champ);
  await db.run("INSERT INTO host_profiles (user_id, company) VALUES (?, 'Acme Ltd'), (?, 'Beta Co')", ids.host, ids.host2);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  for (const k of Object.keys(ids)) await call(k, 'POST', '/auth/login', { email: `${k}@t.test`, password: 'Passw0rd!' });
});
after(() => server.close());

test('TDCs and Tech Champs see only their streams; Placement Specialists only the Work Ready pool; hosts nothing internal', async () => {
  for (const who of ['tdc', 'champ']) {
    const list = await call(who, 'GET', '/stages/candidates');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.candidates.map((c) => c.fullName), ['Dev Candidate']);
  }
  assert.equal((await call('tdc', 'GET', `/progress/${ids.cloud}`)).status, 404);
  assert.equal((await call('tdc', 'GET', `/candidates/${ids.cloud}`)).status, 404);
  assert.equal((await call('tdc', 'GET', `/progress/${ids.dev}`)).status, 200);
  assert.equal((await call('tdc', 'GET', '/requests')).status, 403);
  assert.equal((await call('ps', 'GET', '/stages/candidates')).body.candidates.length, 0);
  assert.equal((await call('host', 'GET', '/stages/candidates')).status, 403);
  assert.equal((await call('host', 'GET', '/stages/decisions')).status, 403);
  assert.equal((await call('host', 'GET', `/candidates/${ids.dev}`)).status, 403);
});

test('support can no longer approve stages; hosts and candidates never can', async () => {
  const sup = await decide('support', ids.dev, 'training', 'Support trying to approve');
  assert.equal(sup.status, 403);
  assert.equal((await decide('host', ids.dev, 'training', 'Host trying to approve')).status, 403);
  assert.equal((await decide('dev', ids.dev, 'training', 'Approving myself')).status, 403);
  assert.equal((await call('support', 'GET', '/stages/candidates')).body.canDecide, false);
});

test('forward decisions go one step at a time; same-stage decisions are blocked', async () => {
  const skip = await decide('tdc', ids.dev, 'work_ready', 'Trying to skip');
  assert.equal(skip.status, 409);
  assert.equal(skip.body.error.code, 'STAGE_SKIP');
  const same = await decide('tdc', ids.dev, 'enrolled', 'Already here');
  assert.equal(same.status, 409);
  assert.equal(same.body.error.code, 'STAGE_UNCHANGED');
  assert.equal((await decide('tdc', ids.dev, 'training', '')).status, 400);
  // A Placement Specialist cannot approve training stages.
  assert.equal((await decide('ps', ids.dev, 'training', 'Not my stage')).status, 404);

  const ok = await decide('champ', ids.dev, 'training', 'Onboarding evidence verified.');
  assert.equal(ok.status, 201);
  assert.equal(ok.body.direction, 'forward');
  assert.equal(ok.body.decision.decidedByRole, 'tech_champ');
  assert.equal(ok.body.decision.decidedByTitle, 'Tech Champ');
  assert.equal(await stageOf(ids.dev), 'training');
  assert.equal((await decide('tdc', ids.cloud, 'training', 'Not my stream')).status, 404);
});

test('Work Ready needs the technical (Tech Champ) and professional (TDC) sign-offs', async () => {
  const early = await decide('tdc', ids.dev, 'work_ready', 'All assessments passed.');
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, 'SIGNOFF_REQUIRED');

  assert.equal((await signOff('tdc', ids.dev, 'technical')).body.error.code, 'SIGNOFF_NOT_AUTHORISED');
  assert.equal((await signOff('champ', ids.dev, 'professional')).body.error.code, 'SIGNOFF_NOT_AUTHORISED');
  assert.equal((await signOff('ps', ids.dev, 'technical')).status, 403);
  assert.equal((await signOff('admin', ids.dev, 'technical')).status, 403);

  const tech = await signOff('champ', ids.dev, 'technical', 'Capstone code reviewed.');
  assert.equal(tech.status, 201);
  assert.equal(tech.body.signoffs.technical.by, 'Tom Champ');
  assert.equal(tech.body.signoffs.professional, null);
  assert.equal((await signOff('champ', ids.dev, 'technical')).status, 409); // already given

  const half = await decide('champ', ids.dev, 'work_ready', 'Technical sign-off is in.');
  assert.equal(half.body.error.code, 'SIGNOFF_REQUIRED');
  const list = (await call('tdc', 'GET', '/stages/candidates')).body.candidates;
  assert.deepEqual(list[0].signoffs, { technical: true, professional: false });

  assert.equal((await signOff('tdc', ids.dev, 'professional', 'Interview-ready.')).status, 201);
  const ok = await decide('tdc', ids.dev, 'work_ready', 'Both sign-offs given.');
  assert.equal(ok.status, 201);
  assert.equal(await stageOf(ids.dev), 'work_ready');
  // Sign-offs are only given during In Training.
  assert.equal((await signOff('champ', ids.dev, 'technical')).body.error.code, 'SIGNOFF_STAGE');
});

test('rollbacks: the TDC (or an admin) with a written reason; sign-offs must then be given again', async () => {
  const champ = await decide('champ', ids.dev, 'training', 'Moving back for more practice');
  assert.equal(champ.status, 403);
  assert.equal(champ.body.error.code, 'STAGE_ROLLBACK_NOT_AUTHORISED');
  assert.equal((await decide('support', ids.dev, 'training', 'Moving back for more practice')).status, 403);
  assert.equal((await decide('tdc', ids.dev, 'training', 'oops')).status, 400);

  const back = await decide('tdc', ids.dev, 'training', 'Capstone needs rework before employer interviews.');
  assert.equal(back.status, 201);
  assert.equal(back.body.direction, 'backward');
  assert.equal(back.body.decision.decidedByRole, 'tdc');
  assert.equal(await stageOf(ids.dev), 'training');

  const sign = await call('tdc', 'GET', `/stages/candidates/${ids.dev}/signoffs`);
  assert.deepEqual(sign.body.signoffs, { technical: null, professional: null });
  assert.equal((await decide('tdc', ids.dev, 'work_ready', 'Trying with the old sign-offs')).body.error.code, 'SIGNOFF_REQUIRED');

  await signOff('champ', ids.dev, 'technical', 'Rework reviewed.');
  await signOff('tdc', ids.dev, 'professional', 'Still interview-ready.');
  assert.equal((await decide('tdc', ids.dev, 'work_ready', 'Rework done; both sign-offs given again.')).status, 201);
});

test('an admin can override the sign-offs alone in an emergency, and it is logged', async () => {
  assert.equal((await decide('admin', ids.cloud, 'training', 'Enrolment complete.')).status, 201);
  assert.equal((await decide('admin', ids.cloud, 'work_ready', 'No coaches assigned yet')).body.error.code, 'SIGNOFF_REQUIRED');
  const notAdmin = await decide('tdc', ids.dev, 'placed', 'Override attempt', { override: true });
  assert.equal(notAdmin.status, 403);
  assert.equal(notAdmin.body.error.code, 'STAGE_OVERRIDE_ADMIN_ONLY');
  assert.equal((await decide('admin', ids.cloud, 'work_ready', 'urgent', { override: true })).status, 400);

  const ok = await decide('admin', ids.cloud, 'work_ready', 'Cloud Engineering has no Tech Champ or TDC assigned yet.', { override: true });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.decision.isOverride, true);
  assert.match(ok.body.decision.reason, /^\[Emergency override of sign-offs\]/);
  const trail = (await call('admin', 'GET', `/stages/decisions?candidateId=${ids.cloud}`)).body.decisions;
  assert.equal(trail[0].isOverride, true);
  assert.equal(trail[0].decidedByRole, 'admin');
});

test('Placement Specialists work the Work Ready pool and record Placed; TDCs may also approve it', async () => {
  const pool = (await call('ps', 'GET', '/stages/candidates')).body.candidates.map((c) => c.fullName).sort();
  assert.deepEqual(pool, ['Cloud Candidate', 'Dev Candidate']);

  assert.equal((await call('host', 'POST', '/talent/placements', { candidateId: ids.cloud, company: 'Acme Ltd', roleTitle: 'Cloud Intern' })).status, 403);
  const rec = await call('ps', 'POST', '/talent/placements', { candidateId: ids.cloud, company: 'Acme Ltd', roleTitle: 'Cloud Intern', startDate: '2027-01-10' });
  assert.equal(rec.status, 201);
  assert.equal(rec.body.decision.decidedByRole, 'placement_specialist');
  assert.equal(await stageOf(ids.cloud), 'placed');
  const pl = await db.one('SELECT status, specialist_id FROM placements WHERE candidate_id = ?', ids.cloud);
  assert.deepEqual(pl, { status: 'confirmed', specialist_id: ids.ps });
  // Not Work Ready any more.
  assert.equal((await call('ps', 'POST', '/talent/placements', { candidateId: ids.cloud, company: 'X Co', roleTitle: 'Dev' })).body.error.code, 'PLACEMENT_STAGE');
  // Placed -> Completed by the Placement Specialist.
  assert.equal((await decide('ps', ids.cloud, 'completed', 'Internship completed successfully.')).status, 201);
  // Placement Specialists cannot roll back.
  assert.equal((await decide('ps', ids.cloud, 'placed', 'Rolling back the completion')).status, 403);
  // The TDC can approve Placed for their own stream; the Tech Champ cannot.
  assert.equal((await decide('champ', ids.dev, 'placed', 'Hired by a partner.')).status, 403);
  const placements = await call('tdc', 'GET', '/stages/placements');
  assert.equal(placements.status, 200);
  assert.equal(placements.body.placements.length, 0); // Cloud is outside the TDC's streams
});

test('the database itself rejects stage changes that bypass the rules', async () => {
  await assert.rejects(() => db.run("UPDATE candidate_stages SET stage = 'placed' WHERE candidate_id = ?", ids.dev), /STAGE_AUDIT_REQUIRED/);
  const fresh = await db.insert("INSERT INTO users (full_name, email, password_hash, role) VALUES ('Raw Candidate', 'raw@t.test', 'x', 'candidate')");
  await db.run("INSERT INTO candidate_profiles (user_id, stream) VALUES (?, 'Software Development')", fresh);
  await assert.rejects(() => db.run("INSERT INTO candidate_stages (candidate_id, stage) VALUES (?, 'placed')", fresh), /STAGE_AUDIT_REQUIRED/);
  const raw = (from, to, dir, by, reason = 'raw insert attempt', override = 0) => db.run(
    'INSERT INTO stage_decisions (candidate_id, from_stage, to_stage, direction, decided_by, reason, is_override) VALUES (?, ?, ?, ?, ?, ?, ?)', fresh, from, to, dir, by, reason, override);
  await assert.rejects(() => raw('enrolled', 'work_ready', 'forward', ids.admin), /STAGE_SKIP/);
  await assert.rejects(() => raw('enrolled', 'training', 'forward', ids.support), /STAGE_NOT_AUTHORISED/);
  await assert.rejects(() => raw('enrolled', 'training', 'forward', ids.ps), /STAGE_NOT_AUTHORISED/);
  await assert.rejects(() => raw('enrolled', 'training', 'forward', ids.tdc, 'override', 1), /STAGE_OVERRIDE_ADMIN_ONLY/);
  await raw('enrolled', 'training', 'forward', ids.tdc);
  await db.run("INSERT INTO candidate_stages (candidate_id, stage) VALUES (?, 'training')", fresh);
  await assert.rejects(() => raw('training', 'work_ready', 'forward', ids.admin), /SIGNOFF_REQUIRED/);
  await assert.rejects(() => raw('training', 'enrolled', 'backward', ids.champ, 'Rolling back without authority'), /STAGE_ROLLBACK_NOT_AUTHORISED/);
  await assert.rejects(() => raw('training', 'enrolled', 'backward', ids.tdc, 'short'), /STAGE_REASON_REQUIRED/);
  // Sign-offs: right person, right kind, append-only.
  await assert.rejects(() => db.run("INSERT INTO stage_signoffs (candidate_id, kind, signed_by) VALUES (?, 'technical', ?)", fresh, ids.tdc), /SIGNOFF_NOT_AUTHORISED/);
  await assert.rejects(() => db.run("INSERT INTO stage_signoffs (candidate_id, kind, signed_by) VALUES (?, 'professional', ?)", fresh, ids.admin), /SIGNOFF_NOT_AUTHORISED/);
  await db.run("INSERT INTO stage_signoffs (candidate_id, kind, signed_by) VALUES (?, 'technical', ?)", fresh, ids.champ);
  assert.equal((await db.one('SELECT signed_role FROM stage_signoffs WHERE candidate_id = ?', fresh)).signed_role, 'tech_champ');
  await assert.rejects(() => db.run('UPDATE stage_signoffs SET note = ?', 'edited'), /AUDIT_LOG_IMMUTABLE/);
  await assert.rejects(() => db.run('DELETE FROM stage_signoffs'), /AUDIT_LOG_IMMUTABLE/);
  // The trail is append-only and snapshots the decider's role.
  assert.equal((await db.one('SELECT decided_role FROM stage_decisions WHERE candidate_id = ? ORDER BY id DESC LIMIT 1', fresh)).decided_role, 'tdc');
  await assert.rejects(() => db.run("UPDATE stage_decisions SET reason = 'edited'"), /AUDIT_LOG_IMMUTABLE/);
  await assert.rejects(() => db.run('DELETE FROM stage_decisions'), /AUDIT_LOG_IMMUTABLE/);
});

test('stage audit trail: actor and role; scoped by stream, pool and candidate', async () => {
  const all = await call('admin', 'GET', '/stages/decisions');
  assert.ok(all.body.decisions.every((d) => d.decidedBy && d.decidedByTitle));
  const tdc = await call('tdc', 'GET', '/stages/decisions');
  assert.ok(tdc.body.decisions.length > 0 && tdc.body.decisions.every((d) => d.stream === 'Software Development'));
  assert.equal((await call('tdc', 'GET', `/stages/decisions?candidateId=${ids.cloud}`)).status, 404);
  const mine = await call('dev', 'GET', '/stages/decisions');
  assert.ok(mine.body.decisions.every((d) => d.candidateId === ids.dev));
  assert.equal((await call('support', 'GET', '/stages/decisions')).status, 200); // read-only
  const csv = await fetch(`${base}/stages/decisions/export.csv`, { headers: { Cookie: jars.admin } });
  assert.match(await csv.text(), /Role.*Override/);
});

test('pipeline counts candidates by stage and stream', async () => {
  const p = await call('admin', 'GET', '/stages/pipeline');
  assert.equal(p.status, 200);
  assert.equal(p.body.byStage.work_ready, 1);
  assert.equal(p.body.byStage.completed, 1);
  const f = await call('tdc', 'GET', '/stages/pipeline');
  assert.ok(f.body.byStream.every((s) => s.stream === 'Software Development'));
  assert.equal((await call('dev', 'GET', '/stages/pipeline')).status, 403);
});

const PDF = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n% test cv\n').toString('base64')}`;
test('portfolio files: real type checks and access rules', async () => {
  const fake = await call('dev', 'POST', '/portfolio/files', { kind: 'cv', name: 'cv.pdf', data: `data:application/pdf;base64,${Buffer.from('MZ not a pdf').toString('base64')}` });
  assert.equal(fake.status, 400);
  const up = await call('dev', 'POST', '/portfolio/files', { kind: 'cv', title: 'My CV', name: 'cv.pdf', data: PDF });
  assert.equal(up.status, 201);
  const id = up.body.file.id;
  assert.equal((await call('dev', 'GET', `/portfolio/files/${id}`)).status, 200);
  assert.equal((await call('tdc', 'GET', `/portfolio/files/${id}`)).status, 200);
  assert.equal((await call('ps', 'GET', `/portfolio/files/${id}`)).status, 200); // Work Ready pool
  assert.equal((await call('cloud', 'GET', `/portfolio/files/${id}`)).status, 404);
  // Hosts only once the Work Ready candidate makes their profile visible.
  assert.equal((await call('host', 'GET', `/portfolio/files/${id}`)).status, 404);
  await call('dev', 'PATCH', '/talent/me', { isPublished: true, headline: 'Developer' });
  assert.equal((await call('host', 'GET', `/portfolio/files/${id}`)).status, 200);
});

test('host companies: only visible Work Ready candidates, private shortlist, feedback, no contact details or interviews', async () => {
  await call('cloud', 'PATCH', '/talent/me', { isPublished: true, headline: 'Cloud engineer' }); // completed: not shown to hosts
  const board = await call('host', 'GET', '/talent/candidates');
  assert.equal(board.status, 200);
  assert.deepEqual(board.body.candidates.map((c) => c.fullName), ['Dev Candidate']);
  assert.equal(board.body.candidates[0].email, undefined);
  assert.deepEqual(board.body.stages.map((s) => s.key), ['work_ready']);
  assert.equal((await call('host', 'GET', `/talent/profiles/${ids.cloud}`)).status, 404);
  const profile = await call('host', 'GET', `/talent/profiles/${ids.dev}`);
  assert.equal(profile.body.profile.email, undefined);
  assert.deepEqual(profile.body.profile.interviews, []);

  assert.equal((await call('host', 'PUT', `/talent/shortlist/${ids.dev}`, { note: 'Great fit' })).status, 200);
  assert.equal((await call('host', 'GET', '/talent/shortlist')).body.candidates.length, 1);
  assert.equal((await call('host2', 'GET', '/talent/shortlist')).body.candidates.length, 0);
  assert.equal((await call('host', 'PUT', `/talent/shortlist/${ids.cloud}`, {})).status, 404);

  assert.equal((await call('host', 'POST', `/talent/profiles/${ids.dev}/feedback`, { feedback: 'x' })).status, 400);
  const fb = await call('host', 'POST', `/talent/profiles/${ids.dev}/feedback`, { rating: 4, feedback: 'Strong portfolio; would like more testing experience.' });
  assert.equal(fb.status, 201);
  assert.equal(fb.body.feedback.company, 'Acme Ltd');
  assert.equal((await call('host2', 'GET', '/talent/feedback')).body.feedback.length, 0);
  assert.equal((await call('ps', 'GET', '/talent/feedback')).body.feedback.length, 1);
  assert.equal((await call('ps', 'POST', `/talent/profiles/${ids.dev}/feedback`, { feedback: 'Not a host' })).status, 403);

  assert.equal((await call('host', 'POST', '/talent/interviews', { candidateId: ids.dev, company: 'Acme Ltd', roleTitle: 'Dev' })).status, 403);
  assert.equal((await call('host', 'GET', '/requests')).status, 403);
  assert.equal((await call('host', 'GET', '/people/birthdays')).status, 403);
  // Hidden again: gone from the host view, still in the Placement Specialist's pool.
  await call('dev', 'PATCH', '/talent/me', { isPublished: false });
  assert.equal((await call('host', 'GET', '/talent/candidates')).body.candidates.length, 0);
  const pool = (await call('ps', 'GET', '/talent/candidates')).body.candidates;
  assert.ok(pool.some((c) => c.id === ids.dev && c.isVisible === false && c.email === 'dev@t.test'));
});

test('AI CV tailoring needs consent and reports itself unavailable without a key', async () => {
  assert.equal((await call('dev', 'GET', '/portfolio/cv/ai-status')).body.enabled, false);
  const noConsent = await call('dev', 'POST', '/portfolio/cv/tailor', { jobTitle: 'Junior developer', cvText: 'x'.repeat(80), consent: false });
  assert.equal(noConsent.status, 400);
  const off = await call('dev', 'POST', '/portfolio/cv/tailor', { jobTitle: 'Junior developer', cvText: 'Experience: built a web app. '.repeat(5), consent: true });
  assert.equal(off.status, 503);
  assert.equal(off.body.error.code, 'AI_NOT_CONFIGURED');
  assert.equal((await call('host', 'POST', '/portfolio/cv/tailor', { jobTitle: 'x', consent: true })).status, 403);
  const saved = await call('dev', 'POST', '/portfolio/cv/tailored', { title: 'CV for Junior developer', text: 'Dev Candidate\nSkills: JavaScript, SQL\n' });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.file.source, 'ai_tailored');
});

test('invented numbers in a tailored CV are flagged for the candidate to check', () => {
  assert.deepEqual(numbersNotInOriginal('Built 2 apps in 2025.', 'Built 2 apps in 2025, improving speed by 40%.'), ['40%']);
  assert.deepEqual(numbersNotInOriginal('Led a team of 3.', 'Led a team of 3.'), []);
});

test('admins create TDCs, Tech Champs (with streams) and host company users (no employee ID)', async () => {
  const champ = await call('admin', 'POST', '/admin/users', { firstName: 'New', surname: 'Champ', email: 'newchamp@t.test', role: 'tech_champ', streams: ['Cloud Engineering'] });
  assert.equal(champ.status, 201);
  assert.deepEqual((await db.all('SELECT stream FROM staff_streams WHERE user_id = ?', champ.body.id)).map((r) => r.stream), ['Cloud Engineering']);
  assert.equal((await call('admin', 'POST', '/admin/users', { firstName: 'No', surname: 'Company', email: 'nocompany@t.test', role: 'host_company' })).status, 400);
  const host = await call('admin', 'POST', '/admin/users', { firstName: 'Nia', surname: 'Host', email: 'nia@gamma-group.test', role: 'host_company', company: 'Gamma Group' });
  assert.equal(host.status, 201);
  const sp = await db.one('SELECT employee_id FROM staff_profiles WHERE user_id = ?', host.body.id);
  assert.equal(sp.employee_id, null);
  assert.equal((await call('admin', 'POST', '/admin/users', { firstName: 'Old', surname: 'Role', email: 'old@t.test', role: 'facilitator' })).status, 400);
});
