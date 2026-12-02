'use strict';
// Owner: Member A
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { getDb } = require('../../db/connection');
const { bcryptRounds, demoMode, resendApiKey } = require('../../config/env');
const { AppError, badRequest } = require('../../utils/AppError');
const { createUser } = require('../people/people.service');
const { avatarOf } = require('../avatar/catalog');
const email = require('../../services/email');
const policy = require('../../utils/emailPolicy');
const bus = require('../../realtime/bus');

// Constant-ish response time for unknown emails (prevents user enumeration by timing).
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);
const RESET_MINUTES = 30;
const VERIFY_HOURS = 48;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * Can this account use the app right now? Returns an AppError (or null). Checked at
 * sign-in and on every authenticated request, so revoking access takes effect at once.
 */
function accountGate(user) {
  if (!user.is_active) return new AppError(403, 'ACCOUNT_DISABLED', 'This account has been deactivated');
  if (!user.email_verified_at) {
    return new AppError(403, 'EMAIL_NOT_VERIFIED', 'Please confirm your email address first. Open the link we emailed you, or ask for a new one.');
  }
  // Self-registered companies start as 'pending'; NULL = created by an admin (approved).
  if (user.role === 'host_company' && ['pending', 'rejected'].includes(user.approval_status)) {
    return user.approval_status === 'rejected'
      ? new AppError(403, 'ACCOUNT_REJECTED', `Your company access request was not approved${user.approval_note ? `: ${user.approval_note}` : '.'} Contact the CAPACITI placement team if you think this is a mistake.`)
      : new AppError(403, 'ACCOUNT_PENDING_APPROVAL', 'Your email is confirmed. A CAPACITI Placement Specialist is reviewing your company access request; we will email you when it is approved.');
  }
  try { policy.assertEmailAllowed(user.role, user.email, { atSignIn: true }); } catch {
    return new AppError(403, 'EMAIL_DOMAIN_NOT_ALLOWED', policy.CAPACITI_ROLES.includes(user.role)
      ? 'CAPACITI accounts must use a CAPACITI email address. Ask an administrator to update your account.'
      : 'Company accounts must use a company work email address. Ask the CAPACITI placement team to update your account.');
  }
  return null;
}

/**
 * Send (or re-send) the email ownership link. Returns the raw token for tests. In demo
 * mode without an email service, the link is also returned so a demo can be completed.
 */
async function sendVerification(db, user) {
  await db.run('UPDATE email_verification_tokens SET used_at = now_iso() WHERE user_id = ? AND used_at IS NULL', user.id);
  const token = crypto.randomBytes(32).toString('base64url');
  await db.run("INSERT INTO email_verification_tokens (user_id, token_hash, expires_at) VALUES (?, ?, iso_shift(? || ' hours'))", user.id, sha256(token), VERIFY_HOURS);
  const url = email.link(`/verify-email?token=${token}`);
  email.notify(db, {
    to: user.email,
    kind: 'verify_email',
    subject: 'Confirm your email for the CAPACITI Journey Tracker',
    heading: `Hi ${user.first_name || user.full_name.split(' ')[0]}, please confirm your email`,
    lines: [
      `Confirm that ${user.email} is your address to finish setting up your account.`,
      `This link works once and expires in ${VERIFY_HOURS} hours. If you didn't sign up, you can ignore this email.`,
    ],
    cta: { label: 'Confirm my email', href: url },
  });
  return { token, devVerifyUrl: demoMode && !resendApiKey ? url : undefined };
}

/** Candidate self sign-up: a CAPACITI address, confirmed by email before first sign-in. */
async function register(data) {
  const db = getDb();
  const id = await createUser(db, { ...data, role: 'candidate', requireVerification: true });
  const user = await db.one('SELECT * FROM users WHERE id = ?', id);
  const { token, devVerifyUrl } = await sendVerification(db, user);
  return { user: publicUser(user), token, devVerifyUrl };
}

/**
 * External recruitment / host company sign-up: a company work email on a domain that
 * exists, confirmed by email, then approved by a Placement Specialist or admin.
 */
async function registerHost(data) {
  const db = getDb();
  policy.assertEmailAllowed('host_company', data.email);
  await policy.checkWorkEmailDomain(data.email);
  const id = await createUser(db, {
    ...data, role: 'host_company', requireVerification: true, approvalStatus: 'pending',
    gender: 'prefer-not', company: data.company, position: data.position,
  });
  const user = await db.one('SELECT * FROM users WHERE id = ?', id);
  const { token, devVerifyUrl } = await sendVerification(db, user);
  return { user: publicUser(user), token, devVerifyUrl };
}

/** Confirm an email address. Host companies then wait for approval (reviewers are told). */
async function verifyEmail(token) {
  const db = getDb();
  const userId = await db.tx(async (t) => {
    const row = await t.one(`SELECT id, user_id FROM email_verification_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > now_iso() FOR UPDATE`, sha256(String(token)));
    if (!row) throw new AppError(400, 'VERIFY_TOKEN_INVALID', 'This confirmation link is invalid or has expired. Sign in to ask for a new one.');
    await t.run('UPDATE email_verification_tokens SET used_at = now_iso() WHERE user_id = ? AND used_at IS NULL', row.user_id);
    await t.run('UPDATE users SET email_verified_at = COALESCE(email_verified_at, now_iso()) WHERE id = ?', row.user_id);
    return row.user_id;
  });
  const u = await db.one('SELECT u.id, u.full_name, u.email, u.role, u.approval_status, hp.company FROM users u LEFT JOIN host_profiles hp ON hp.user_id = u.id WHERE u.id = ?', userId);
  if (u.role === 'host_company' && u.approval_status === 'pending') {
    const reviewers = await db.all("SELECT id, email FROM users WHERE role IN ('placement_specialist', 'admin') AND is_active = 1");
    for (const r of reviewers) {
      email.notify(db, {
        to: r.email, kind: 'company_request', subject: `Company access request: ${u.company || u.full_name}`,
        heading: `${u.full_name} (${u.company || 'a company'}) is asking for access`,
        lines: [`Work email: ${u.email} (confirmed).`, 'Approve or decline the request before they can see Work Ready candidates.'],
        cta: { label: 'Review company requests', href: email.link('/company-requests') },
      });
    }
    bus.publish(reviewers.map((r) => r.id), 'notify', {});
  }
  return { role: u.role, approvalStatus: u.approval_status };
}

/** Always "succeeds" (no account enumeration); only unverified accounts get a new link. */
async function resendVerification(addr) {
  const db = getDb();
  const user = await db.one('SELECT * FROM users WHERE email = ?', String(addr).toLowerCase());
  if (!user || user.email_verified_at || !user.is_active) return {};
  return sendVerification(db, user);
}

async function login({ email: addr, password }) {
  const user = await getDb().one('SELECT * FROM users WHERE email = ?', addr.toLowerCase());
  const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password');
  const blocked = accountGate(user);
  if (blocked) throw blocked;
  return publicUser(user);
}

async function changePassword(userId, { currentPassword, newPassword }) {
  const db = getDb();
  const user = await db.one('SELECT password_hash FROM users WHERE id = ?', userId);
  if (!(await bcrypt.compare(currentPassword, user.password_hash))) {
    throw badRequest('Current password is incorrect', { fields: { currentPassword: 'Current password is incorrect' } });
  }
  if (currentPassword === newPassword) {
    throw badRequest('Choose a password different from your current one', { fields: { newPassword: 'Must differ from the current password' } });
  }
  const hash = await bcrypt.hash(newPassword, bcryptRounds);
  await db.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hash, userId);
}

/**
 * Start a password reset. Always "succeeds" from the caller's point of view, so the
 * response never reveals whether an account exists. The token is random (256 bits),
 * only its SHA-256 hash is stored, it expires after 30 minutes and works once.
 * Returns the raw token only for tests (never sent in the HTTP response).
 */
async function forgotPassword(addr) {
  const db = getDb();
  const user = await db.one('SELECT id, first_name, full_name, email, is_active FROM users WHERE email = ?', addr.toLowerCase());
  if (!user || !user.is_active) return null;
  // At most 3 live tokens per user; older ones are invalidated.
  await db.run('UPDATE password_reset_tokens SET used_at = now_iso() WHERE user_id = ? AND used_at IS NULL AND id NOT IN (SELECT id FROM password_reset_tokens WHERE user_id = ? AND used_at IS NULL ORDER BY id DESC LIMIT 2)', user.id, user.id);
  const token = crypto.randomBytes(32).toString('base64url');
  await db.run("INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, iso_shift(? || ' minutes'))", user.id, sha256(token), RESET_MINUTES);
  email.notify(db, {
    to: user.email,
    kind: 'password_reset',
    subject: 'Reset your CAPACITI password',
    heading: `Hi ${user.first_name || user.full_name.split(' ')[0]}, reset your password`,
    lines: [
      `Someone (hopefully you) asked to reset the password for ${user.email}.`,
      `This link works once and expires in ${RESET_MINUTES} minutes. If you didn't ask for this, you can ignore this email: your password stays the same.`,
    ],
    cta: { label: 'Choose a new password', href: email.link(`/reset-password?token=${token}`) },
  });
  return token;
}

async function resetPassword({ token, newPassword }) {
  const db = getDb();
  const hash = await bcrypt.hash(newPassword, bcryptRounds);
  return db.tx(async (t) => {
    const row = await t.one(`
      SELECT prt.id, prt.user_id FROM password_reset_tokens prt JOIN users u ON u.id = prt.user_id
      WHERE prt.token_hash = ? AND prt.used_at IS NULL AND prt.expires_at > now_iso() AND u.is_active = 1
      FOR UPDATE OF prt
    `, sha256(String(token)));
    if (!row) throw new AppError(400, 'RESET_TOKEN_INVALID', 'This reset link is invalid or has expired. Please request a new one.');
    await t.run('UPDATE password_reset_tokens SET used_at = now_iso() WHERE user_id = ? AND used_at IS NULL', row.user_id);
    await t.run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', hash, row.user_id);
    return row.user_id;
  });
}

function publicUser(u) {
  return {
    id: u.id, fullName: u.full_name, firstName: u.first_name || u.full_name.split(' ')[0], email: u.email, role: u.role,
    gender: u.gender, avatar: avatarOf(u), mustChangePassword: !!u.must_change_password, tourDone: !!u.tour_done, language: u.language || 'en',
    privacyAcknowledged: !!u.privacy_ack_at,
  };
}

module.exports = { register, registerHost, verifyEmail, resendVerification, accountGate, login, changePassword, forgotPassword, resetPassword, publicUser };
