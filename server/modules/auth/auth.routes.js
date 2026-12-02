'use strict';
// Owner: Member A
const express = require('express');
const { getDb } = require('../../db/connection');
const { validate, EMAIL_RE, PASSWORD_RE, DOB_RULE, NAME_RULE } = require('../../middleware/validate');
const { authenticate, signToken, setAuthCookie, clearAuthCookie } = require('../../middleware/auth');
const { rateLimit } = require('../../middleware/rateLimit');
const { demoMode } = require('../../config/env');
const { notFound, badRequest } = require('../../utils/AppError');
const service = require('./auth.service');

const router = express.Router();
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20 });
const PASSWORD = {
  type: 'string', required: true, trim: false, pattern: PASSWORD_RE, label: 'Password',
  patternMessage: 'Password needs 8+ characters with upper-case, lower-case and a number',
};

router.post(
  '/register',
  authLimiter,
  validate({
    firstName: NAME_RULE('First name'),
    surname: NAME_RULE('Surname'),
    dateOfBirth: { ...DOB_RULE, required: true },
    gender: { type: 'enum', required: true, values: ['female', 'male', 'non-binary', 'prefer-not'], label: 'Gender' },
    email: { type: 'string', required: true, max: 254, pattern: EMAIL_RE, patternMessage: 'Enter a valid email address', label: 'Email' },
    password: PASSWORD,
    cohort: { type: 'string', max: 80 },
    stream: { type: 'string', max: 80 },
    mentor: { type: 'string', max: 120 },
    techChamp: { type: 'string', max: 120 },
    supervisor: { type: 'string', max: 120 },
  }),
  async (req, res) => {
    // Candidates confirm their CAPACITI address before they can sign in (no session yet).
    const out = await service.register(req.body);
    res.status(201).json({ verificationRequired: true, email: out.user.email, devVerifyUrl: out.devVerifyUrl });
  }
);

/** External recruitment / host company sign-up: company work email, confirm, then approval. */
router.post(
  '/register-company',
  authLimiter,
  validate({
    firstName: NAME_RULE('First name'),
    surname: NAME_RULE('Surname'),
    email: { type: 'string', required: true, max: 254, pattern: EMAIL_RE, patternMessage: 'Enter a valid email address', label: 'Work email' },
    company: { type: 'string', required: true, min: 2, max: 120, label: 'Company name' },
    position: { type: 'string', max: 80, label: 'Job title' },
    password: PASSWORD,
    agree: { type: 'bool', required: true, label: 'Agreement' },
  }),
  async (req, res) => {
    if (!req.body.agree) throw badRequest('Please accept the terms to continue', { fields: { agree: 'Required' } });
    const out = await service.registerHost(req.body);
    res.status(201).json({ verificationRequired: true, approvalRequired: true, email: out.user.email, devVerifyUrl: out.devVerifyUrl });
  }
);

router.post(
  '/verify-email',
  authLimiter,
  validate({ token: { type: 'string', required: true, min: 20, max: 200, trim: false } }),
  async (req, res) => res.json(await service.verifyEmail(req.body.token))
);

/** Always 202 with the same message (no account enumeration). */
router.post(
  '/resend-verification',
  rateLimit({ windowMs: 15 * 60 * 1000, max: 5 }),
  validate({ email: { type: 'string', required: true, max: 254, pattern: EMAIL_RE, patternMessage: 'Enter a valid email address', label: 'Email' } }),
  async (req, res) => {
    const out = await service.resendVerification(req.body.email);
    res.status(202).json({ ok: true, message: 'If that account still needs confirming, we have sent a new link. It expires in 48 hours.', devVerifyUrl: out.devVerifyUrl });
  }
);

router.post(
  '/login',
  authLimiter,
  validate({
    email: { type: 'string', required: true, max: 254, label: 'Email' },
    password: { type: 'string', required: true, trim: false, max: 200, label: 'Password' },
  }),
  async (req, res) => {
    const user = await service.login({ ...req.body, email: req.body.email.toLowerCase() });
    setAuthCookie(res, signToken(user));
    res.json({ user });
  }
);

router.post('/logout', (req, res) => {
  clearAuthCookie(res);
  res.status(204).end();
});

router.get('/me', authenticate, (req, res) => res.json({ user: req.user, demoMode }));

router.post(
  '/change-password',
  authenticate,
  authLimiter,
  validate({ currentPassword: { type: 'string', required: true, trim: false, max: 200 }, newPassword: { ...PASSWORD, label: 'New password' } }),
  async (req, res) => {
    await service.changePassword(req.user.id, req.body);
    res.json({ ok: true });
  }
);

// ---- Password reset by email ------------------------------------------------------
const resetLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 5 });

/** Always 202 with the same message, whether or not the account exists (no user enumeration). */
router.post(
  '/forgot-password',
  resetLimiter,
  validate({ email: { type: 'string', required: true, max: 254, pattern: EMAIL_RE, patternMessage: 'Enter a valid email address', label: 'Email' } }),
  async (req, res) => {
    await service.forgotPassword(req.body.email);
    res.status(202).json({ ok: true, message: 'If an account exists for that email, we have sent a reset link. It expires in 30 minutes.' });
  }
);

router.post(
  '/reset-password',
  resetLimiter,
  validate({ token: { type: 'string', required: true, min: 20, max: 200, trim: false }, newPassword: { ...PASSWORD, label: 'New password' } }),
  async (req, res) => {
    await service.resetPassword(req.body);
    res.json({ ok: true });
  }
);

// ---- Demo role switcher (DEMO_MODE=true, never in production) -------------------
const DEMO_EMAILS = {
  candidate: 'rebecca.adams@capaciti.org.za',
  tdc: 'liyabona@capaciti.org.za',
  tech_champ: 'omphile@capaciti.org.za',
  placement_specialist: 'ehrin@capaciti.org.za',
  host_company: 'thandi@ubuntuanalytics.co.za',
  support: 'bradley@capaciti.org.za',
  admin: 'bianca@capaciti.org.za',
};

router.get('/demo-accounts', async (req, res) => {
  if (!demoMode) return res.json({ enabled: false, accounts: [] });
  const rows = await getDb().all(`SELECT u.full_name, u.role, sp.position, cp.stream FROM users u
    LEFT JOIN staff_profiles sp ON sp.user_id = u.id LEFT JOIN candidate_profiles cp ON cp.user_id = u.id
    WHERE u.email IN (${Object.values(DEMO_EMAILS).map(() => '?').join(',')}) AND u.is_active = 1`, Object.values(DEMO_EMAILS));
  // The role each demo account previews is the key in DEMO_EMAILS; the title is their CAPACITI position.
  res.json({ enabled: true, accounts: rows.map((r) => ({ role: r.role, name: r.full_name, title: r.position || (r.role === 'candidate' ? `Candidate${r.stream ? ` · ${r.stream}` : ''}` : '') })) });
});

router.post('/demo-login', validate({ role: { type: 'enum', required: true, values: Object.keys(DEMO_EMAILS) } }), async (req, res) => {
  if (!demoMode) throw notFound();
  const u = await getDb().one('SELECT * FROM users WHERE email = ? AND is_active = 1', DEMO_EMAILS[req.body.role]);
  if (!u) throw notFound('Demo account not found — run npm run db:reset');
  const blocked = service.accountGate(u);
  if (blocked) throw blocked;
  const user = service.publicUser(u);
  setAuthCookie(res, signToken(user));
  res.json({ user });
});

module.exports = router;
