'use strict';
/**
 * Candidate weekly scorecards. Mounted on /api:
 *   GET  /scorecards/rubric              the rubric and presentation milestones (any signed-in user)
 *   GET  /scorecards/tracker             presentation tracker (TDC, Tech Champ, admin; support/PS read-only)
 *   POST /scorecards                     submit a scorecard (TDC, Tech Champ, admin)
 *   PUT  /scorecards/:id                 edit one (its evaluator or an admin)
 *   GET  /scorecards/:id/history         audit history (staff who can see the candidate)
 *   GET  /candidates/:id/scorecards      a candidate's scorecards, weekly totals and trend
 *   POST /tickets/:id/scorecard          submit a scorecard linked to a request (ticket)
 *   GET  /tickets/:id/scorecards         scorecards linked to a request
 */
const express = require('express');
const { getDb } = require('../../db/connection');
const { authenticate, authorize } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const svc = require('./scorecard.service');
const rubric = require('./rubric');

const router = express.Router();
const idParam = validate({ id: { type: 'int', required: true, min: 1 } }, 'params');

router.get('/scorecards/rubric', authenticate, async (req, res) => res.json({ rubric: rubric.definition(), milestones: await svc.milestones(getDb()) }));

/** Presentation tracker: who has presented and been scored for one presentation week/milestone. */
router.get('/scorecards/tracker', authenticate, authorize('tdc', 'tech_champ', 'admin', 'support', 'placement_specialist'),
  validate({ track: { type: 'enum', values: ['bootcamp', 'programme'] }, week: { type: 'int', min: 1, max: 26 }, milestone: { type: 'string', max: 40 } }, 'query'),
  async (req, res) => res.json(await svc.tracker(getDb(), req.user, { track: req.validQuery.track || 'programme', week: req.validQuery.week, milestoneKey: req.validQuery.milestone })));

router.post('/scorecards', authenticate, authorize(...svc.SCORERS), async (req, res) => {
  res.status(201).json({ scorecard: await svc.create(getDb(), req.user, req.body || {}) });
});

router.put('/scorecards/:id', authenticate, authorize(...svc.SCORERS), idParam, async (req, res) => {
  res.json({ scorecard: await svc.update(getDb(), req.user, req.params.id, req.body || {}) });
});

router.get('/scorecards/:id/history', authenticate, authorize('tdc', 'tech_champ', 'admin', 'support', 'placement_specialist'), idParam, async (req, res) => {
  res.json({ history: await svc.history(getDb(), req.user, req.params.id) });
});

router.get('/candidates/:id/scorecards', authenticate, authorize(...svc.VIEWERS), idParam, async (req, res) => {
  const db = getDb();
  res.json({ rubric: rubric.definition(), milestones: await svc.milestones(db), ...(await svc.forCandidate(db, req.user, req.params.id)) });
});

router.post('/tickets/:id/scorecard', authenticate, authorize(...svc.SCORERS), idParam, async (req, res) => {
  const db = getDb();
  const { ticket } = await svc.forTicket(db, req.user, req.params.id);
  res.status(201).json({ scorecard: await svc.create(db, req.user, { ...(req.body || {}), candidateId: ticket.candidateId, ticketId: ticket.id }) });
});

router.get('/tickets/:id/scorecards', authenticate, authorize(...svc.VIEWERS), idParam, async (req, res) => {
  res.json(await svc.forTicket(getDb(), req.user, req.params.id));
});

module.exports = router;
