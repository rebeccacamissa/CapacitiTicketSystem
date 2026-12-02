'use strict';
/**
 * External recruitment / host company access requests. Companies sign up with a work
 * email (see utils/emailPolicy), confirm it, then a Placement Specialist or admin
 * approves or declines them here. Until approved they can't sign in.
 *   GET  /api/companies/requests?status=pending|approved|rejected|all
 *   POST /api/companies/requests/:id   { approve, note }   (note required to decline)
 */
const express = require('express');
const { getDb } = require('../../db/connection');
const { authenticate, authorize } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { badRequest, notFound, conflict } = require('../../utils/AppError');
const email = require('../../services/email');
const bus = require('../../realtime/bus');

const router = express.Router();
router.use(authenticate, authorize('placement_specialist', 'admin'));

const SQL = `
  SELECT u.id, u.full_name AS "fullName", u.email, hp.company, sp.position, u.created_at AS "createdAt",
         u.email_verified_at IS NOT NULL AS "emailVerified", u.approval_status AS "approvalStatus", u.approval_note AS "approvalNote",
         u.approved_at AS "decidedAt", d.full_name AS "decidedBy", u.is_active = 1 AS "active"
  FROM users u
  LEFT JOIN host_profiles hp ON hp.user_id = u.id
  LEFT JOIN staff_profiles sp ON sp.user_id = u.id
  LEFT JOIN users d ON d.id = u.approved_by
  WHERE u.role = 'host_company'`;

router.get('/requests', validate({ status: { type: 'enum', values: ['pending', 'approved', 'rejected', 'all'] } }, 'query'), async (req, res) => {
  const status = req.validQuery.status || 'pending';
  const rows = await getDb().all(`${SQL} ${status === 'all' ? '' : 'AND u.approval_status = ?'} ORDER BY (u.approval_status = 'pending') DESC, u.created_at DESC LIMIT 300`,
    ...(status === 'all' ? [] : [status]));
  const counts = await getDb().one(`SELECT
      COUNT(*) FILTER (WHERE approval_status = 'pending' AND email_verified_at IS NOT NULL) AS "pendingVerified",
      COUNT(*) FILTER (WHERE approval_status = 'pending' AND email_verified_at IS NULL) AS "pendingUnverified"
    FROM users WHERE role = 'host_company'`);
  res.json({ requests: rows.map((r) => ({ ...r, domain: r.email.split('@')[1] })), counts: { pendingVerified: Number(counts.pendingVerified), pendingUnverified: Number(counts.pendingUnverified) } });
});

router.post(
  '/requests/:id',
  validate({ id: { type: 'int', required: true, min: 1 } }, 'params'),
  validate({ approve: { type: 'bool', required: true }, note: { type: 'string', max: 500, label: 'Note' } }),
  async (req, res) => {
    const db = getDb();
    const u = await db.one(`${SQL} AND u.id = ?`, req.params.id);
    if (!u) throw notFound('Company request not found');
    const { approve } = req.body;
    const note = (req.body.note || '').trim();
    if (approve && !u.emailVerified) throw conflict('EMAIL_NOT_VERIFIED', 'This company has not confirmed its work email yet. It can be approved once the email is confirmed.');
    if (!approve && note.length < 3) throw badRequest('Give a short reason for declining (shared with the applicant)', { fields: { note: 'Required when declining' } });
    await db.run('UPDATE users SET approval_status = ?, approval_note = ?, approved_by = ?, approved_at = now_iso() WHERE id = ?',
      approve ? 'approved' : 'rejected', note || null, req.user.id, u.id);
    email.notify(db, {
      to: u.email,
      kind: approve ? 'company_approved' : 'company_declined',
      subject: approve ? 'Your CAPACITI Journey Tracker access is approved' : 'Your CAPACITI Journey Tracker access request',
      heading: approve ? `Welcome, ${u.fullName.split(' ')[0]}: ${u.company || 'your company'} now has access` : `Hi ${u.fullName.split(' ')[0]}`,
      lines: approve
        ? ['You can now sign in to view Work Ready CAPACITI candidates who chose to be visible, keep a shortlist and leave feedback.', ...(note ? [`Note from ${req.user.fullName}: ${note}`] : [])]
        : [`Your request for ${u.company || 'company'} access was not approved.`, `Reason: ${note}`, 'Reply to the CAPACITI placement team if you think this is a mistake.'],
      ...(approve ? { cta: { label: 'Sign in', href: email.link('/') } } : {}),
    });
    bus.publish('staff', 'people', {});
    res.json({ request: await db.one(`${SQL} AND u.id = ?`, u.id) });
  }
);

module.exports = router;
