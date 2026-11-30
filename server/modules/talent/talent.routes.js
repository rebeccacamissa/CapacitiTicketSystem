'use strict';
const express = require('express');
const { getDb } = require('../../db/connection');
const { authenticate, authorize } = require('../../middleware/auth');
const { validate } = require('../../middleware/validate');
const svc = require('./talent.service');
const stageSvc = require('../stages/stage.service');
const exportsSvc = require('../reports/exports');
const { badRequest } = require('../../utils/AppError');

const router = express.Router();
const httpsUrl = { type: 'string', max: 2048, pattern: /^https:\/\/\S+$/i, patternMessage: 'Enter a valid HTTPS URL' };
const candidateId = validate({ id: { type: 'int', required: true, min: 1 } }, 'params');
const projectId = validate({ projectId: { type: 'int', required: true, min: 1 } }, 'params');
/** Talent viewers: Placement Specialists (Work Ready pool), Host Companies (opted-in Work Ready only), admins. */
const VIEWERS = ['placement_specialist', 'host_company', 'admin'];

router.use(authenticate);

// ---- Candidate's own portfolio ----------------------------------------------------------
router.get('/me', authorize('candidate'), async (req, res) => {
  res.json({ portfolio: await svc.getOwnPortfolio(getDb(), req.user.id) });
});

router.patch(
  '/me',
  authorize('candidate'),
  validate({
    isPublished: { type: 'bool' },
    headline: { type: 'string', max: 120 },
    summary: { type: 'string', max: 1000 },
    skills: { type: 'string', max: 500 },
    githubUrl: httpsUrl,
    cvUrl: httpsUrl,
  }),
  async (req, res) => res.json({ portfolio: await svc.saveOwnPortfolio(getDb(), req.user.id, req.body) })
);

router.post(
  '/me/projects',
  authorize('candidate'),
  validate({
    title: { type: 'string', required: true, min: 1, max: 120 },
    description: { type: 'string', max: 1000 },
    projectUrl: httpsUrl,
    evidenceUrl: httpsUrl,
  }),
  async (req, res) => res.status(201).json({ project: await svc.addProject(getDb(), req.user.id, req.body) })
);

router.delete('/me/projects/:projectId', authorize('candidate'), projectId, async (req, res) => {
  await svc.deleteProject(getDb(), req.user.id, req.params.projectId);
  res.status(204).end();
});

// ---- Talent pool ---------------------------------------------------------------------------
router.get('/summary', authorize(...VIEWERS), async (req, res) => res.json(await svc.summary(getDb(), req.user)));

router.get(
  '/candidates',
  authorize(...VIEWERS),
  validate({
    q: { type: 'string', max: 100 },
    stream: { type: 'string', max: 80 },
    stage: { type: 'string', max: 40 },
    cohort: { type: 'string', max: 80 },
    skills: { type: 'string', max: 200 },
    documents: { type: 'enum', values: ['cv', 'certificate', 'any'] },
    sort: { type: 'enum', values: ['name', 'stage'] },
  }, 'query'),
  async (req, res) => {
    const db = getDb();
    const data = await svc.summary(db, req.user);
    const pool = req.user.role === 'host_company' ? ['work_ready'] : ['work_ready', 'placed', 'completed'];
    const stages = (await db.all('SELECT key, label AS title FROM programme_stages ORDER BY sort_order')).filter((s) => pool.includes(s.key));
    res.json({
      candidates: await svc.listTalent(db, req.user, req.validQuery),
      streams: data.streams,
      cohorts: data.cohorts,
      skills: data.skills,
      stages,
    });
  }
);

router.get('/profiles/:id', authorize(...VIEWERS), candidateId, async (req, res) => {
  res.json({ profile: await svc.getProfile(getDb(), req.user, req.params.id) });
});

router.get('/portfolios', authorize(...VIEWERS), async (req, res) => {
  const candidates = await svc.listTalent(getDb(), req.user);
  const ids = candidates.map((c) => c.id);
  const projects = ids.length ? await getDb().all(`
    SELECT id, candidate_id AS "candidateId", title, description,
           project_url AS "projectUrl", evidence_url AS "evidenceUrl"
    FROM portfolio_items WHERE candidate_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at DESC, id DESC
  `, ids) : [];
  res.json({
    portfolios: candidates.map((candidate) => ({
      ...candidate,
      projects: projects.filter((project) => project.candidateId === candidate.id),
    })),
  });
});

// ---- Private shortlist: only its owner can see it --------------------------------------
router.get('/shortlist', authorize(...VIEWERS), async (req, res) => res.json({ candidates: await svc.shortlist(getDb(), req.user) }));

router.put(
  '/shortlist/:id',
  authorize(...VIEWERS),
  candidateId,
  validate({ note: { type: 'string', max: 500, label: 'Note' } }),
  async (req, res) => res.json(await svc.saveToShortlist(getDb(), req.user, req.params.id, req.body.note || ''))
);

router.delete('/shortlist/:id', authorize(...VIEWERS), candidateId, async (req, res) => res.json(await svc.removeFromShortlist(getDb(), req.user, req.params.id)));

/** Download the shortlist with notes (CSV or PDF). Host exports carry no contact details. */
router.get('/shortlist/export.:format', authorize(...VIEWERS), async (req, res) => {
  const rows = await svc.shortlist(getDb(), req.user);
  const host = req.user.role === 'host_company';
  const columns = [
    ['fullName', 'Candidate'], ...(host ? [] : [['email', 'Email']]), ['stream', 'Stream'], ['cohort', 'Cohort'], ['stageLabel', 'Official stage'],
    ['headline', 'Headline'], ['skills', 'Skills'], [(r) => (r.hasCv ? 'Yes' : 'No'), 'CV'], ['shortlistNote', 'My note'],
  ];
  const widths = host ? [95, 90, 95, 65, 110, 120, 25, 160] : [80, 110, 75, 85, 55, 90, 100, 25, 140];
  if (req.params.format === 'csv') return exportsSvc.sendCsv(res, 'shortlist', columns, rows);
  if (req.params.format === 'pdf') return exportsSvc.sendTablePdf(res, 'shortlist', { title: 'My shortlist', subtitle: `${rows.length} candidates · ${req.user.fullName}`, columns, rows, widths });
  throw badRequest('Format must be csv or pdf');
});

// ---- Host-company feedback ----------------------------------------------------------------
router.get('/feedback', authorize(...VIEWERS), async (req, res) => res.json({ feedback: await svc.listFeedback(getDb(), req.user) }));

router.post(
  '/profiles/:id/feedback',
  authorize('host_company'),
  candidateId,
  validate({
    rating: { type: 'int', min: 1, max: 5, label: 'Rating' },
    feedback: { type: 'string', required: true, min: 3, max: 1000, label: 'Feedback' },
  }),
  async (req, res) => res.status(201).json({ feedback: await svc.addFeedback(getDb(), req.user, req.params.id, req.body) })
);

// ---- Interviews and placements (Placement Specialist) -------------------------------------
router.post(
  '/interviews',
  authorize('placement_specialist', 'admin'),
  validate({
    candidateId: { type: 'int', required: true, min: 1 },
    company: { type: 'string', required: true, min: 2, max: 120, label: 'Company' },
    roleTitle: { type: 'string', required: true, min: 2, max: 120, label: 'Role' },
    message: { type: 'string', max: 1000, label: 'Message' },
    proposedAt: { type: 'string', max: 30, pattern: /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/, patternMessage: 'Choose a valid date and time', label: 'Proposed time' },
    mode: { type: 'enum', values: ['online', 'in-person', 'phone'], default: 'online' },
  }),
  async (req, res) => res.status(201).json({ interview: await svc.requestInterview(getDb(), req.user, req.body.candidateId, req.body) })
);

router.post('/interviews/:id/withdraw', authorize('placement_specialist', 'admin'), candidateId, async (req, res) => res.json(await svc.withdrawInterview(getDb(), req.user, req.params.id)));

/** Record a placement: moves the candidate from Work Ready to Placed (audited). */
router.post(
  '/placements',
  authorize('placement_specialist', 'admin'),
  validate({
    candidateId: { type: 'int', required: true, min: 1 },
    company: { type: 'string', required: true, min: 2, max: 120, label: 'Company' },
    roleTitle: { type: 'string', required: true, min: 2, max: 120, label: 'Role' },
    startDate: { type: 'string', max: 10, pattern: /^\d{4}-\d{2}-\d{2}$/, patternMessage: 'Choose a valid date', label: 'Start date' },
    note: { type: 'string', max: 500 },
  }),
  async (req, res) => res.status(201).json(await stageSvc.recordPlacement(getDb(), { ...req.body, actor: req.user }))
);

module.exports = router;
