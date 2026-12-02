'use strict';
require('./env');
process.env.BCRYPT_ROUNDS = '4';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { openDatabase, setDb } = require('../server/db/connection');
const { createApp } = require('../server/app');
const policy = require('../server/utils/emailPolicy');
const auth = require('../server/modules/auth/auth.service');

let db, server, base;
const jars = {};
async function call(who, method, url, body) {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(jars[who] ? { Cookie: jars[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const c = res.headers.get('set-cookie');
  if (c) jars[who] = c.split(';')[0];
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const code = (r) => r.body?.error?.code;
const ids = {};
async function addUser(key, email, role) {
  ids[key] = await db.insert('INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, ?)', `${key} user`, email, bcrypt.hashSync('Passw0rd!', 4), role);
  await call(key, 'POST', '/auth/login', { email, password: 'Passw0rd!' });
}
const CANDIDATE = { firstName: 'Lindiwe', surname: 'Mokoena', dateOfBirth: '2002-03-04', gender: 'female', password: 'Passw0rd1' };
const COMPANY = { firstName: 'Pieter', surname: 'Nel', company: 'Karoo Data (Pty) Ltd', position: 'Talent Lead', password: 'Passw0rd1', agree: true };

before(async () => {
  db = await openDatabase({ memory: true });
  setDb(db);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  await addUser('admin', 'bianca.admin@capaciti.org.za', 'admin');
  await addUser('ps', 'ehrin.ps@capaciti.org.za', 'placement_specialist');
  await addUser('support', 'bradley.support@capaciti.org.za', 'support');
});
after(() => server.close());

test('email policy: CAPACITI addresses for candidates and staff, company work addresses for recruiters', async () => {
  const ok = (role, e) => assert.doesNotThrow(() => policy.assertEmailAllowed(role, e), `${role} ${e}`);
  const no = (role, e) => assert.throws(() => policy.assertEmailAllowed(role, e), (err) => err.code === 'EMAIL_DOMAIN_NOT_ALLOWED', `${role} ${e}`);
  ok('candidate', 'rebecca.adams@capaciti.org.za');
  ok('candidate', 'Rebecca.Adams@CAPACITI.org.za');
  for (const role of ['candidate', 'tdc', 'tech_champ', 'support', 'admin', 'placement_specialist']) {
    no(role, 'rebecca.adams@gmail.com');
    no(role, 'rebecca@capaciti.org.za.evil.com');
    no(role, 'rebecca@notcapaciti.org.za');
  }
  ok('host_company', 'thandi@ubuntuanalytics.co.za');
  for (const e of ['rebecca.adams@gmail.com', 'x@yahoo.co.za', 'x@outlook.com', 'x@hotmail.co.za', 'x@icloud.com', 'x@mweb.co.za', 'x@telkomsa.net', 'x@mailinator.com', 'x@yopmail.com', 'x@capaciti.org.za']) no('host_company', e);
  assert.throws(() => policy.assertEmailAllowed('candidate', 'not-an-email'), (err) => err.code === 'VALIDATION_ERROR');
  // Domain must exist and accept email (DNS), without blocking sign-up when DNS itself is down.
  const fake = (mx, a) => ({ resolveMx: async () => mx(), resolve4: async () => a() });
  const nx = () => { throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' }); };
  const down = () => { throw Object.assign(new Error('down'), { code: 'ESERVFAIL' }); };
  process.env.EMAIL_DOMAIN_CHECK = 'dns';
  try {
    assert.deepEqual(await policy.checkWorkEmailDomain('a@company.co.za', { resolver: fake(() => [{ exchange: 'mx.company.co.za', priority: 10 }], nx) }), { checked: true, mx: true });
    assert.deepEqual(await policy.checkWorkEmailDomain('a@company.co.za', { resolver: fake(nx, () => ['1.2.3.4']) }), { checked: true, mx: false });
    await assert.rejects(() => policy.checkWorkEmailDomain('a@no-such-company.co.za', { resolver: fake(nx, nx) }), (err) => err.code === 'EMAIL_DOMAIN_INVALID');
    assert.equal((await policy.checkWorkEmailDomain('a@company.co.za', { resolver: fake(down, down) })).checked, false);
  } finally { process.env.EMAIL_DOMAIN_CHECK = 'off'; }
});

test('candidate sign-up: CAPACITI address only, then the email must be confirmed before signing in', async () => {
  const gmail = await call('x', 'POST', '/auth/register', { ...CANDIDATE, email: 'lindiwe.mokoena@gmail.com' });
  assert.equal(gmail.status, 400);
  assert.equal(code(gmail), 'EMAIL_DOMAIN_NOT_ALLOWED');
  assert.match(gmail.body.error.details.fields.email, /CAPACITI email address/);

  const reg = await call('lindiwe', 'POST', '/auth/register', { ...CANDIDATE, email: 'lindiwe.mokoena@capaciti.org.za' });
  assert.equal(reg.status, 201);
  assert.deepEqual([reg.body.verificationRequired, reg.body.devVerifyUrl], [true, undefined]); // never leaked outside demo mode
  assert.equal(jars.lindiwe, undefined); // no session before confirming
  assert.equal(code(await call('lindiwe', 'POST', '/auth/login', { email: 'lindiwe.mokoena@capaciti.org.za', password: 'Passw0rd1' })), 'EMAIL_NOT_VERIFIED');
  assert.ok(await db.one("SELECT 1 FROM email_log WHERE kind = 'verify_email' AND to_email = 'lindiwe.mokoena@capaciti.org.za'"));

  // Re-sending: same answer whether or not the account exists; the old link stops working.
  const first = await auth.resendVerification('lindiwe.mokoena@capaciti.org.za');
  const second = await auth.resendVerification('lindiwe.mokoena@capaciti.org.za');
  const unknown = await call('x', 'POST', '/auth/resend-verification', { email: 'nobody@capaciti.org.za' });
  const known = await call('x', 'POST', '/auth/resend-verification', { email: 'lindiwe.mokoena@capaciti.org.za' });
  assert.deepEqual(unknown.body, known.body);
  assert.equal(code(await call('x', 'POST', '/auth/verify-email', { token: first.token })), 'VERIFY_TOKEN_INVALID');
  assert.equal(code(await call('x', 'POST', '/auth/verify-email', { token: 'x'.repeat(43) })), 'VERIFY_TOKEN_INVALID');
  const latest = await auth.resendVerification('lindiwe.mokoena@capaciti.org.za');
  void second;
  const ok = await call('x', 'POST', '/auth/verify-email', { token: latest.token });
  assert.deepEqual(ok.body, { role: 'candidate', approvalStatus: null });
  assert.equal(code(await call('x', 'POST', '/auth/verify-email', { token: latest.token })), 'VERIFY_TOKEN_INVALID'); // single use
  const login = await call('lindiwe', 'POST', '/auth/login', { email: 'lindiwe.mokoena@capaciti.org.za', password: 'Passw0rd1' });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.role, 'candidate');
});

test('recruitment company sign-up: work email, confirm, then Placement Specialist approval', async () => {
  for (const [email, expect] of [['pieter@gmail.com', /personal address/], ['pieter@mailinator.com', /throwaway/], ['pieter@capaciti.org.za', /CAPACITI/]]) {
    const r = await call('x', 'POST', '/auth/register-company', { ...COMPANY, email });
    assert.equal(r.status, 400, email);
    assert.match(r.body.error.details.fields.email, expect);
  }
  assert.equal((await call('x', 'POST', '/auth/register-company', { ...COMPANY, email: 'pieter@karoodata.co.za', agree: false })).status, 400);
  const reg = await call('x', 'POST', '/auth/register-company', { ...COMPANY, email: 'pieter@karoodata.co.za' });
  assert.equal(reg.status, 201);
  assert.deepEqual([reg.body.verificationRequired, reg.body.approvalRequired], [true, true]);
  const u = await db.one("SELECT id, role, approval_status, email_verified_at FROM users WHERE email = 'pieter@karoodata.co.za'");
  assert.deepEqual([u.role, u.approval_status, u.email_verified_at], ['host_company', 'pending', null]);
  assert.equal((await db.one('SELECT employee_id FROM staff_profiles WHERE user_id = ?', u.id)).employee_id, null);
  assert.equal(code(await call('pieter', 'POST', '/auth/login', { email: 'pieter@karoodata.co.za', password: 'Passw0rd1' })), 'EMAIL_NOT_VERIFIED');

  // Reviewers can't approve before the email is confirmed.
  assert.equal(code(await call('ps', 'POST', `/companies/requests/${u.id}`, { approve: true })), 'EMAIL_NOT_VERIFIED');
  const { token } = await auth.resendVerification('pieter@karoodata.co.za');
  assert.deepEqual((await call('x', 'POST', '/auth/verify-email', { token })).body, { role: 'host_company', approvalStatus: 'pending' });
  assert.ok(await db.one("SELECT 1 FROM email_log WHERE kind = 'company_request' AND to_email = 'ehrin.ps@capaciti.org.za'"));
  assert.equal(code(await call('pieter', 'POST', '/auth/login', { email: 'pieter@karoodata.co.za', password: 'Passw0rd1' })), 'ACCOUNT_PENDING_APPROVAL');

  const list = await call('ps', 'GET', '/companies/requests');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.requests.map((r) => [r.email, r.company, r.domain, r.emailVerified]), [['pieter@karoodata.co.za', 'Karoo Data (Pty) Ltd', 'karoodata.co.za', true]]);
  assert.equal(list.body.counts.pendingVerified, 1);
  assert.ok((await call('ps', 'GET', '/notifications')).body.items.some((n) => n.type === 'company_request'));
  assert.equal((await call('support', 'GET', '/companies/requests')).status, 403);

  const approve = await call('ps', 'POST', `/companies/requests/${u.id}`, { approve: true, note: 'Known partner.' });
  assert.equal(approve.body.request.approvalStatus, 'approved');
  assert.ok(await db.one("SELECT 1 FROM email_log WHERE kind = 'company_approved' AND to_email = 'pieter@karoodata.co.za'"));
  const login = await call('pieter', 'POST', '/auth/login', { email: 'pieter@karoodata.co.za', password: 'Passw0rd1' });
  assert.equal(login.status, 200);
  assert.equal((await call('pieter', 'GET', '/talent/candidates')).status, 200);

  // Declining needs a reason, and revoking applies to an existing session at once.
  assert.equal((await call('admin', 'POST', `/companies/requests/${u.id}`, { approve: false })).status, 400);
  assert.equal((await call('admin', 'POST', `/companies/requests/${u.id}`, { approve: false, note: 'Not a recruitment partner.' })).status, 200);
  const blocked = await call('pieter', 'GET', '/talent/candidates');
  assert.equal(code(blocked), 'ACCOUNT_REJECTED');
  assert.match(blocked.body.error.message, /Not a recruitment partner/);
});

test('admins can only create or re-role accounts whose email suits the role; sign-in re-checks it', async () => {
  const staffGmail = await call('admin', 'POST', '/admin/users', { firstName: 'New', surname: 'Coach', email: 'new.coach@gmail.com', role: 'tdc' });
  assert.equal(code(staffGmail), 'EMAIL_DOMAIN_NOT_ALLOWED');
  const hostCapaciti = await call('admin', 'POST', '/admin/users', { firstName: 'Odd', surname: 'Host', email: 'odd.host@capaciti.org.za', role: 'host_company', company: 'Odd Co' });
  assert.equal(code(hostCapaciti), 'EMAIL_DOMAIN_NOT_ALLOWED');
  const staff = await call('admin', 'POST', '/admin/users', { firstName: 'Naledi', surname: 'Coach', email: 'naledi.coach@capaciti.org.za', role: 'tdc', streams: ['Cybersecurity'] });
  assert.equal(staff.status, 201);
  const host = await call('admin', 'POST', '/admin/users', { firstName: 'Amy', surname: 'Hire', email: 'amy@hireright.co.za', role: 'host_company', company: 'HireRight' });
  assert.equal(host.status, 201);
  // Admin-created accounts are verified and (companies) approved.
  assert.deepEqual(await db.one('SELECT email_verified_at IS NOT NULL AS v, approval_status AS a FROM users WHERE id = ?', host.body.id), { v: true, a: 'approved' });
  // A company address can't be turned into a staff role.
  assert.equal(code(await call('admin', 'PATCH', `/admin/users/${host.body.id}`, { role: 'support' })), 'EMAIL_DOMAIN_NOT_ALLOWED');
  // An older account with a personal address can't sign in until it is fixed.
  await db.insert("INSERT INTO users (full_name, email, password_hash, role) VALUES ('Legacy Staff', 'legacy.staff@gmail.com', ?, 'support')", bcrypt.hashSync('Passw0rd!', 4));
  assert.equal(code(await call('legacy', 'POST', '/auth/login', { email: 'legacy.staff@gmail.com', password: 'Passw0rd!' })), 'EMAIL_DOMAIN_NOT_ALLOWED');
});
