'use strict';
const express = require('express');
const { getDb } = require('../../db/connection');
const { authenticate, authorize } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const { badRequest } = require('../../utils/AppError');
const svc = require('./stage.service');
const rules = require('./stage.rules');
const exportsSvc = require('../reports/exports');

const router = express.Router();
router.use(authenticate);
const idParam = validate({ id: { type: 'int', required: true, min: 1 } }, 'params');

/** Staff who may see the stage board and trail (support is read-only; host companies never). */
const STAGE_VIEWERS = ['admin', 'tdc', 'tech_champ', 'placement_specialist', 'support'];

router.get('/', async (req, res) => res.json({ stages: await rules.stages(getDb()) }));

router.get('/candidates', authorize(...STAGE_VIEWERS), async (req, res) => {
  const db = getDb();
  res.json({
    candidates: await svc.candidates(db, req.user),
    stages: await rules.stages(db),
    streams: rules.STREAM_SCOPED.includes(req.user.role) ? await rules.staffStreams(db, req.user.id) : undefined,
    canDecide: svc.DECIDERS.includes(req.user.role),
  });
});

router.get('/pipeline', authorize(...STAGE_VIEWERS), async (req, res) => res.json(await svc.pipeline(getDb(), req.user)));

const trailQuery = validate({
  candidateId: { type: 'int', min: 1 },
  limit: { type: 'int', min: 1, max: 5000 },
  from: { type: 'string', max: 30, pattern: /^\d{4}-\d{2}-\d{2}/ },
  to: { type: 'string', max: 30, pattern: /^\d{4}-\d{2}-\d{2}/ },
}, 'query');

router.get('/decisions', authorize(...STAGE_VIEWERS, 'candidate'), trailQuery,
  async (req, res) => res.json({ decisions: await svc.history(getDb(), req.user, req.validQuery) }));

/** Downloadable stage audit trail (CSV or PDF), scoped like the trail itself. */
router.get('/decisions/export.:format', authorize(...STAGE_VIEWERS), trailQuery, async (req, res) => {
  const rows = (await svc.history(getDb(), req.user, { ...req.validQuery, limit: req.validQuery.limit || 5000 }))
    .map((r) => ({ ...r, override: r.isOverride ? 'Yes' : '' }));
  const columns = [
    ['createdAt', 'Date (UTC)'], ['candidateName', 'Candidate'], ['stream', 'Stream'], ['cohort', 'Cohort'],
    ['fromLabel', 'From'], ['toLabel', 'To'], ['direction', 'Direction'], ['decidedBy', 'Decided by'], ['decidedByTitle', 'Role'],
    ['override', 'Override'], ['reason', 'Reason'],
  ];
  if (req.params.format === 'csv') return exportsSvc.sendCsv(res, 'stage-audit-trail', columns, rows);
  if (req.params.format === 'pdf') return exportsSvc.sendTablePdf(res, 'stage-audit-trail', { title: 'Stage audit trail', subtitle: `${rows.length} decisions · exported by ${req.user.fullName}`, columns, rows, widths: [62, 68, 60, 50, 45, 45, 42, 58, 58, 32, 130] });
  throw badRequest('Format must be csv or pdf');
});

router.post(
  '/candidates/:id/decisions',
  authorize(...svc.DECIDERS),
  idParam,
  validate({
    toStage: { type: 'string', required: true, max: 20, label: 'Proposed stage' },
    reason: { type: 'string', required: true, max: 1000, label: 'Reason' },
    override: { type: 'bool', label: 'Emergency override' },
  }),
  async (req, res) => {
    const out = await svc.decide(getDb(), { candidateId: req.params.id, toStage: req.body.toStage, reason: req.body.reason, override: !!req.body.override, actor: req.user });
    res.status(201).json(out);
  }
);

// ---- Work Ready sign-offs (technical: Tech Champ; professional: TDC) ------------------
router.get('/candidates/:id/signoffs', authorize(...STAGE_VIEWERS), idParam, async (req, res) => {
  const db = getDb();
  await rules.assertCanSeeCandidate(db, req.user, req.params.id);
  res.json({ signoffs: await svc.signoffStatus(db, req.params.id) });
});

router.post(
  '/candidates/:id/signoffs',
  authorize('tdc', 'tech_champ'),
  idParam,
  validate({
    kind: { type: 'enum', required: true, values: ['technical', 'professional'], label: 'Sign-off' },
    note: { type: 'string', max: 1000, label: 'Note' },
  }),
  async (req, res) => res.status(201).json({ signoffs: await svc.signOff(getDb(), { candidateId: req.params.id, kind: req.body.kind, note: req.body.note, actor: req.user }) })
);

/** Stage approval inbox: approve the next stage for several candidates with one shared note. */
router.post(
  '/batch',
  authorize(...svc.DECIDERS),
  validate({
    candidateIds: { type: 'array', of: 'int', required: true, min: 1, max: 100, label: 'Candidates' },
    reason: { type: 'string', required: true, min: 3, max: 1000, label: 'Shared approval note' },
  }),
  async (req, res) => {
    const results = await svc.batchDecide(getDb(), { candidateIds: req.body.candidateIds, reason: req.body.reason, actor: req.user });
    res.json({ results, approved: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length });
  }
);

// ---- Candidate-requested review ---------------------------------------------------
router.get('/me/review', authorize('candidate'), async (req, res) => res.json({ request: await svc.myReviewRequest(getDb(), req.user.id) }));
router.post(
  '/me/review',
  authorize('candidate'),
  validate({ note: { type: 'string', max: 500, label: 'Note' } }),
  async (req, res) => res.status(201).json(await svc.requestReview(getDb(), req.user, req.body.note || ''))
);

// ---- Placements (recorded by a Placement Specialist) --------------------------------
router.get('/placements', authorize(...STAGE_VIEWERS), async (req, res) => res.json({ placements: await svc.listPlacements(getDb(), req.user) }));

router.post(
  '/candidates/:id/placement',
  authorize('placement_specialist', 'admin'),
  idParam,
  validate({
    company: { type: 'string', required: true, min: 2, max: 120, label: 'Company' },
    roleTitle: { type: 'string', required: true, min: 2, max: 120, label: 'Role' },
    startDate: { type: 'string', max: 10, pattern: /^\d{4}-\d{2}-\d{2}$/, label: 'Start date' },
    note: { type: 'string', max: 500, label: 'Note' },
  }),
  async (req, res) => res.status(201).json(await svc.recordPlacement(getDb(), { candidateId: req.params.id, ...req.body, actor: req.user }))
);

module.exports = router;
