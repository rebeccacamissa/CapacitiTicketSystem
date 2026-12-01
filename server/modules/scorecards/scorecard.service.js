'use strict';
/**
 * Candidate weekly scorecards (presentation grading).
 *
 *   Score:  TDC (Candidate Manager criteria) and Tech Champ (Tech Team criteria) for
 *           candidates in their streams; admins for anyone and any criterion.
 *   View:   candidates (own, read-only, staff notes hidden unless shared), TDC and
 *           Tech Champ (their streams), support and admins (all), Placement
 *           Specialists (the Work Ready pool). Host companies never.
 *
 * Scorecards belong to a track (AI bootcamp sprint weeks 1-4, or the 6-month
 * programme weeks 1-26), can be tagged with a presentation milestone and type, and
 * carry deliverable evidence links. The database (trg_scorecard_guard) re-checks who
 * may score what, validates the 1-5 scores and the milestone, computes totals, and
 * audits every create and update.
 */
const { AppError, badRequest, notFound, forbidden, conflict } = require('../../utils/AppError');
const rules = require('../stages/stage.rules');
const rubric = require('./rubric');
const bus = require('../../realtime/bus');

const SCORERS = ['tdc', 'tech_champ', 'admin'];
const VIEWERS = ['candidate', 'tdc', 'tech_champ', 'admin', 'support', 'placement_specialist'];
const NOTE_MAX = 1000;
const MAX_LINKS = 8;
const TYPE_KEYS = rubric.PRESENTATION_TYPES.map((t) => t.key);
const TRACK_MAX = Object.fromEntries(rubric.TRACKS.map((t) => [t.key, t.maxWeek]));
const EVIDENCE_KEYS = rubric.EVIDENCE_KINDS.map((k) => k.key);

/** Can this user see this candidate's scorecards? Throws 404 otherwise (existence not leaked). */
async function assertCanView(db, user, candidateId) {
  if (!VIEWERS.includes(user.role)) throw notFound('Candidate not found');
  return rules.assertCanSeeCandidate(db, user, candidateId);
}

async function milestones(db) {
  return (await db.all(`SELECT key, track, week_number AS "weekNumber", title, presentation_type AS "presentationType", deliverables
    FROM presentation_milestones ORDER BY sort_order`)).map(({ deliverables, ...m }) => ({ ...m, deliverables: JSON.parse(deliverables) }));
}

/** Clean the scores and notes against the rubric and the scorer's role. */
function cleanScores(role, body) {
  const allowed = rubric.criteriaFor(role);
  const scoresIn = body.scores && typeof body.scores === 'object' && !Array.isArray(body.scores) ? body.scores : null;
  if (!scoresIn) throw badRequest('Score at least one criterion', { fields: { scores: 'Choose a score from 1 to 5' } });
  const scores = {};
  const fields = {};
  for (const [key, value] of Object.entries(scoresIn)) {
    if (value === null || value === undefined || value === '') continue;
    if (!rubric.CRITERIA_KEYS.includes(key)) { fields[key] = 'Unknown criterion'; continue; }
    if (!allowed.includes(key)) {
      const crit = rubric.CRITERIA.find((c) => c.key === key);
      const group = rubric.GROUPS.find((g) => g.key === crit.group);
      throw new AppError(403, 'SCORECARD_NOT_AUTHORISED', `${crit.label} is scored by the ${group.label} (${group.key === 'tech_team' ? 'Tech Champ' : 'Talent Development Coach'})`);
    }
    const n = Number(value);
    if (!Number.isInteger(n) || n < rubric.MIN_SCORE || n > rubric.MAX_SCORE) { fields[key] = 'Choose a score from 1 to 5'; continue; }
    scores[key] = n;
  }
  if (Object.keys(fields).length) throw badRequest('Some scores are not valid', { fields });
  if (!Object.keys(scores).length) throw badRequest('Score at least one criterion', { fields: { scores: 'Choose a score from 1 to 5' } });

  const notes = {};
  if (body.notes && typeof body.notes === 'object') {
    for (const [key, value] of Object.entries(body.notes)) {
      if (!rubric.CRITERIA_KEYS.includes(key) || typeof value !== 'string' || !value.trim()) continue;
      if (value.length > NOTE_MAX) throw badRequest('A note is too long', { fields: { [`note_${key}`]: `Keep notes under ${NOTE_MAX} characters` } });
      notes[key] = value.trim();
    }
  }
  const overall = typeof body.overallNote === 'string' ? body.overallNote.trim() : '';
  if (overall.length > NOTE_MAX * 2) throw badRequest('The overall feedback is too long', { fields: { overallNote: `Keep it under ${NOTE_MAX * 2} characters` } });
  // Project Delivery 4 has no rubric text; the UI asks for a note but the rubric makes it optional.
  return { scores, notes, overall };
}

/** Deliverable evidence links: HTTPS only, known kinds, at most MAX_LINKS. */
function cleanEvidence(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw badRequest('Evidence must be a list of links', { fields: { evidence: 'Add links one by one' } });
  if (list.length > MAX_LINKS) throw badRequest(`Add at most ${MAX_LINKS} evidence links`, { fields: { evidence: `At most ${MAX_LINKS} links` } });
  return list.filter((e) => e && String(e.url || '').trim()).map((e, i) => {
    const url = String(e.url).trim();
    if (url.length > 2048 || !/^https:\/\/[^\s<>"]+$/i.test(url)) throw badRequest('Evidence links must be HTTPS addresses', { fields: { [`evidence_${i}`]: 'Enter a link that starts with https://' } });
    const kind = EVIDENCE_KEYS.includes(e.kind) ? e.kind : 'other';
    const label = String(e.label || '').trim().slice(0, 80);
    return { kind, url, ...(label ? { label } : {}) };
  });
}

/** Track, week, milestone and presentation type for a new scorecard. */
async function cleanContext(db, body) {
  const track = body.track === undefined || body.track === '' ? 'programme' : body.track;
  if (!TRACK_MAX[track]) throw badRequest('Choose the bootcamp or the 6-month programme', { fields: { track: 'Unknown track' } });
  let milestone = null;
  if (body.milestoneKey) {
    milestone = (await milestones(db)).find((m) => m.key === body.milestoneKey);
    if (!milestone || milestone.track !== track) throw badRequest('That milestone is not part of this track', { fields: { milestoneKey: 'Choose a milestone for this track' } });
  }
  const week = Number(body.weekNumber ?? milestone?.weekNumber);
  if (!Number.isInteger(week) || week < 1 || week > TRACK_MAX[track]) {
    throw badRequest(`Choose a week from 1 to ${TRACK_MAX[track]}`, { fields: { weekNumber: `Week 1 to ${TRACK_MAX[track]}` } });
  }
  if (milestone?.weekNumber && milestone.weekNumber !== week) {
    throw badRequest(`${milestone.title} is in week ${milestone.weekNumber}`, { fields: { weekNumber: `Use week ${milestone.weekNumber} for this milestone` } });
  }
  const type = body.presentationType || milestone?.presentationType || 'sprint_demo';
  if (!TYPE_KEYS.includes(type)) throw badRequest('Choose a presentation type', { fields: { presentationType: 'Unknown presentation type' } });
  return { track, week, milestoneKey: milestone?.key || null, type };
}

const ROW_SQL = `
  SELECT s.id, s.ticket_id AS "ticketId", r.reference AS "ticketReference", s.candidate_id AS "candidateId", c.full_name AS "candidateName",
         s.evaluator_id AS "evaluatorId", e.full_name AS "evaluatorName", s.evaluator_role AS "evaluatorRole",
         s.track, s.week_number AS "weekNumber", s.milestone_key AS "milestoneKey", m.title AS "milestoneTitle",
         s.presentation_type AS "presentationType", s.presentation_label AS "presentationLabel",
         s.scores_json, s.evidence_json, s.notes_visible,
         s.total_score AS "totalScore", s.max_score AS "maxScore", s.percentage_score AS "percentageScore",
         s.created_at AS "createdAt", s.updated_at AS "updatedAt", u.full_name AS "updatedByName"
  FROM presentation_scorecards s
  JOIN users c ON c.id = s.candidate_id
  JOIN users e ON e.id = s.evaluator_id
  LEFT JOIN users u ON u.id = s.updated_by
  LEFT JOIN requests r ON r.id = s.ticket_id
  LEFT JOIN presentation_milestones m ON m.key = s.milestone_key`;

const ROLE_TITLE = { tdc: 'Talent Development Coach', tech_champ: 'Tech Champ', admin: 'Administrator' };
const TYPE_LABEL = Object.fromEntries(rubric.PRESENTATION_TYPES.map((t) => [t.key, t.label]));

/** Shape a row for this viewer: candidates only see notes the evaluator chose to share. */
function shape(row, viewer) {
  const data = JSON.parse(row.scores_json);
  const showNotes = viewer.role !== 'candidate' || row.notes_visible === 1;
  const { scores_json: _s, evidence_json: ev, notes_visible: nv, ...rest } = row;
  return {
    ...rest,
    percentageScore: Number(row.percentageScore),
    evaluatorTitle: ROLE_TITLE[row.evaluatorRole] || row.evaluatorRole,
    presentationTypeLabel: TYPE_LABEL[row.presentationType] || row.presentationType,
    notesVisible: nv === 1,
    scores: data.scores || {},
    notes: showNotes ? data.notes || {} : {},
    overallNote: showNotes ? data.overall || '' : '',
    evidence: JSON.parse(ev || '[]'),
    canEdit: viewer.role === 'admin' || viewer.id === row.evaluatorId,
  };
}

async function getRow(db, id) {
  return db.one(`${ROW_SQL} WHERE s.id = ?`, id);
}

const TRACK_ORDER = { bootcamp: 0, programme: 1 };

/** Combine each presentation (track + week): the latest score per criterion, total out of 30. */
function weeklySummary(cards) {
  const byWeek = new Map();
  for (const c of [...cards].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))) {
    const key = `${c.track}:${c.weekNumber}`;
    if (!byWeek.has(key)) byWeek.set(key, { track: c.track, weekNumber: c.weekNumber, labels: new Set(), types: new Set(), milestone: null, scores: {}, evidence: [] });
    const w = byWeek.get(key);
    if (c.presentationLabel) w.labels.add(c.presentationLabel);
    w.types.add(c.presentationTypeLabel);
    if (c.milestoneTitle) w.milestone = { key: c.milestoneKey, title: c.milestoneTitle };
    Object.assign(w.scores, c.scores);
    for (const e of c.evidence || []) if (!w.evidence.some((x) => x.url === e.url)) w.evidence.push(e);
  }
  return [...byWeek.values()]
    .sort((a, b) => TRACK_ORDER[a.track] - TRACK_ORDER[b.track] || a.weekNumber - b.weekNumber)
    .map((w) => {
      const keys = Object.keys(w.scores);
      const total = keys.reduce((s, k) => s + w.scores[k], 0);
      const max = keys.length * rubric.MAX_SCORE;
      const groups = Object.fromEntries(rubric.GROUPS.map((g) => {
        const gk = rubric.CRITERIA.filter((c) => c.group === g.key && w.scores[c.key]).map((c) => c.key);
        const t = gk.reduce((s, k) => s + w.scores[k], 0);
        const all = rubric.CRITERIA.filter((c) => c.group === g.key).length;
        return [g.key, { total: t, max: gk.length * rubric.MAX_SCORE, scored: gk.length, of: all, complete: gk.length === all }];
      }));
      return {
        track: w.track,
        weekNumber: w.weekNumber,
        label: [...w.labels].join(' · '),
        presentationTypes: [...w.types],
        milestone: w.milestone,
        scores: w.scores,
        evidence: w.evidence,
        total, max,
        percentage: max ? Math.round((total * 1000) / max) / 10 : 0,
        complete: keys.length === rubric.CRITERIA.length,
        groups,
      };
    });
}

/** Overall progress across presentations: average %, first vs latest, change, best. */
function trend(weeks) {
  if (!weeks.length) return { presentations: 0, average: null, first: null, latest: null, change: null, best: null };
  const pick = (w) => ({ track: w.track, weekNumber: w.weekNumber, percentage: w.percentage });
  const avg = Math.round((weeks.reduce((s, w) => s + w.percentage, 0) / weeks.length) * 10) / 10;
  const first = weeks[0];
  const latest = weeks[weeks.length - 1];
  const best = weeks.reduce((b, w) => (w.percentage > b.percentage ? w : b), weeks[0]);
  return {
    presentations: weeks.length,
    average: avg,
    first: pick(first),
    latest: pick(latest),
    change: weeks.length > 1 ? Math.round((latest.percentage - first.percentage) * 10) / 10 : null,
    best: pick(best),
  };
}

/** Average per criterion across presentations, plus strengths and areas to improve. */
function insights(weeks) {
  const criteria = rubric.CRITERIA.map((c) => {
    const vals = weeks.map((w) => w.scores[c.key]).filter(Boolean);
    const avg = vals.length ? Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 10) / 10 : null;
    const recent = vals.slice(-3);
    const earlier = vals.slice(0, Math.max(0, vals.length - 3));
    const direction = earlier.length && recent.length
      ? Math.sign(Math.round(((recent.reduce((s, v) => s + v, 0) / recent.length) - (earlier.reduce((s, v) => s + v, 0) / earlier.length)) * 10))
      : 0;
    return { key: c.key, label: c.label, group: c.group, average: avg, scored: vals.length, direction };
  });
  const rated = criteria.filter((c) => c.average !== null).sort((a, b) => b.average - a.average || a.label.localeCompare(b.label));
  const strengths = rated.filter((c) => c.average >= 4).slice(0, 3);
  const improve = [...rated].reverse().filter((c) => c.average < 3.5 && !strengths.includes(c)).slice(0, 3);
  return { criteria, strengths, improvements: improve };
}

async function forCandidate(db, viewer, candidateId) {
  const cand = await assertCanView(db, viewer, candidateId);
  const rows = await db.all(`${ROW_SQL} WHERE s.candidate_id = ? ORDER BY s.track, s.week_number DESC, s.updated_at DESC`, candidateId);
  const scorecards = rows.map((r) => shape(r, viewer));
  const weeks = weeklySummary(scorecards);
  const name = (await db.one('SELECT full_name FROM users WHERE id = ?', candidateId)).full_name;
  return {
    candidate: { id: cand.id, fullName: name, stream: cand.stream, stage: cand.stage },
    scorecards, weeks, trend: trend(weeks), insights: insights(weeks),
    canScore: SCORERS.includes(viewer.role),
    scorableCriteria: SCORERS.includes(viewer.role) ? rubric.criteriaFor(viewer.role) : [],
  };
}

/**
 * Presentation tracker: for one presentation (track + week), every candidate in the
 * viewer's scope with Candidate Manager and Tech Team status, plus their history.
 */
async function tracker(db, viewer, { track = 'programme', week, milestoneKey } = {}) {
  if (!['tdc', 'tech_champ', 'admin', 'support', 'placement_specialist'].includes(viewer.role)) throw forbidden();
  if (!TRACK_MAX[track]) throw badRequest('Unknown track');
  let w = Number(week);
  if (milestoneKey) {
    const m = (await milestones(db)).find((x) => x.key === milestoneKey && x.track === track);
    if (!m) throw badRequest('That milestone is not part of this track');
    if (m.weekNumber) w = m.weekNumber;
  }
  if (!Number.isInteger(w) || w < 1 || w > TRACK_MAX[track]) throw badRequest(`Choose a week from 1 to ${TRACK_MAX[track]}`);
  const scope = await rules.scopeSql(db, viewer);
  const cands = await db.all(`
    SELECT u.id, u.full_name AS "fullName", cp.stream, cp.cohort, COALESCE(cs.stage, 'enrolled') AS stage
    FROM users u LEFT JOIN candidate_profiles cp ON cp.user_id = u.id LEFT JOIN candidate_stages cs ON cs.candidate_id = u.id
    WHERE u.role = 'candidate' AND u.is_active = 1 AND ${scope.sql} ORDER BY u.full_name`, scope.params);
  if (!cands.length) return { track, weekNumber: w, rows: [], summary: { candidates: 0, completed: 0, partial: 0, pending: 0 } };
  const ids = cands.map((c) => c.id);
  const all = (await db.all(`${ROW_SQL} WHERE s.candidate_id IN (${ids.map(() => '?').join(',')}) ORDER BY s.updated_at`, ids)).map((r) => shape(r, viewer));
  const rows = cands.map((c) => {
    const mine = all.filter((s) => s.candidateId === c.id);
    const weeks = weeklySummary(mine);
    const thisWeek = weeks.find((x) => x.track === track && x.weekNumber === w) || null;
    // A group nobody has scored yet for this presentation is reported as null (pending).
    const cm = thisWeek?.groups.candidate_manager.scored ? thisWeek.groups.candidate_manager : null;
    const tt = thisWeek?.groups.tech_team.scored ? thisWeek.groups.tech_team : null;
    const status = thisWeek?.complete ? 'completed' : thisWeek ? 'partial' : 'pending';
    return {
      ...c,
      status,
      candidateManager: cm ? { scored: cm.scored, of: cm.of, total: cm.total, max: cm.max, complete: cm.complete } : null,
      techTeam: tt ? { scored: tt.scored, of: tt.of, total: tt.total, max: tt.max, complete: tt.complete } : null,
      total: thisWeek?.total ?? null,
      max: thisWeek?.max ?? null,
      percentage: thisWeek?.percentage ?? null,
      evidenceCount: thisWeek?.evidence.length || 0,
      scorecardIds: mine.filter((s) => s.track === track && s.weekNumber === w).map((s) => ({ id: s.id, evaluatorRole: s.evaluatorRole, canEdit: s.canEdit })),
      history: weeks.map((x) => ({ track: x.track, weekNumber: x.weekNumber, percentage: x.percentage, complete: x.complete })),
      average: trend(weeks).average,
    };
  });
  return {
    track, weekNumber: w,
    rows,
    summary: {
      candidates: rows.length,
      completed: rows.filter((r) => r.status === 'completed').length,
      partial: rows.filter((r) => r.status === 'partial').length,
      pending: rows.filter((r) => r.status === 'pending').length,
    },
  };
}

/** The ticket, if this user may see it (candidates: their own; staff: by candidate scope). */
async function ticketFor(db, user, ticketId) {
  const t = await db.one('SELECT id, reference, candidate_id AS "candidateId", title FROM requests WHERE id = ?', ticketId);
  if (!t) throw notFound('Request not found');
  if (user.role === 'candidate') { if (t.candidateId !== user.id) throw notFound('Request not found'); }
  else await assertCanView(db, user, t.candidateId);
  return t;
}

async function forTicket(db, user, ticketId) {
  const t = await ticketFor(db, user, ticketId);
  const rows = await db.all(`${ROW_SQL} WHERE s.ticket_id = ? ORDER BY s.week_number DESC, s.updated_at DESC`, t.id);
  return { ticket: t, scorecards: rows.map((r) => shape(r, user)) };
}

async function create(db, user, body) {
  if (!SCORERS.includes(user.role)) throw forbidden('Only Talent Development Coaches, Tech Champs and admins score presentations');
  const candidateId = Number(body.candidateId);
  if (!Number.isInteger(candidateId) || candidateId < 1) throw badRequest('Choose a candidate', { fields: { candidateId: 'Choose a candidate' } });
  const ctx = await cleanContext(db, body);
  await assertCanView(db, user, candidateId);
  if (body.ticketId) {
    const t = await ticketFor(db, user, Number(body.ticketId));
    if (t.candidateId !== candidateId) throw badRequest('That request belongs to a different candidate', { fields: { ticketId: 'Request does not match the candidate' } });
  }
  const label = String(body.presentationLabel || '').trim().slice(0, 120);
  const { scores, notes, overall } = cleanScores(user.role, body);
  const evidence = cleanEvidence(body.evidence);
  const existing = await db.one('SELECT id FROM presentation_scorecards WHERE candidate_id = ? AND track = ? AND week_number = ? AND evaluator_id = ?', candidateId, ctx.track, ctx.week, user.id);
  if (existing) throw conflict('SCORECARD_EXISTS', `You already scored week ${ctx.week} for this candidate. Edit that scorecard instead.`, { scorecardId: existing.id });
  const id = await db.insert(`INSERT INTO presentation_scorecards (ticket_id, candidate_id, evaluator_id, evaluator_role, track, week_number, milestone_key,
      presentation_type, presentation_label, scores_json, evidence_json, notes_visible)
    VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?)`, body.ticketId ? Number(body.ticketId) : null, candidateId, user.id, ctx.track, ctx.week, ctx.milestoneKey,
  ctx.type, label, JSON.stringify({ scores, notes, overall }), JSON.stringify(evidence), body.notesVisible ? 1 : 0);
  changed(candidateId);
  return shape(await getRow(db, id), user);
}

async function update(db, user, id, body) {
  if (!SCORERS.includes(user.role)) throw forbidden('Only Talent Development Coaches, Tech Champs and admins score presentations');
  const row = await db.one(`SELECT id, candidate_id, evaluator_id, evaluator_role, track, week_number, milestone_key, presentation_type,
    presentation_label, evidence_json, notes_visible FROM presentation_scorecards WHERE id = ?`, id);
  if (!row) throw notFound('Scorecard not found');
  await assertCanView(db, user, row.candidate_id);
  if (user.role !== 'admin' && row.evaluator_id !== user.id) throw new AppError(403, 'SCORECARD_NOT_AUTHORISED', 'Only the evaluator or an admin can change a scorecard');
  // Validate against the original evaluator's criteria (an admin editing a TDC's card keeps it to TDC criteria).
  const { scores, notes, overall } = cleanScores(row.evaluator_role, body);
  let milestoneKey = row.milestone_key;
  if (body.milestoneKey !== undefined) {
    milestoneKey = body.milestoneKey || null;
    if (milestoneKey) await cleanContext(db, { track: row.track, weekNumber: row.week_number, milestoneKey });
  }
  const type = body.presentationType === undefined ? row.presentation_type : body.presentationType;
  if (!TYPE_KEYS.includes(type)) throw badRequest('Choose a presentation type', { fields: { presentationType: 'Unknown presentation type' } });
  const evidence = body.evidence === undefined ? JSON.parse(row.evidence_json) : cleanEvidence(body.evidence);
  const label = body.presentationLabel === undefined ? row.presentation_label : String(body.presentationLabel).trim().slice(0, 120);
  const visible = body.notesVisible === undefined ? row.notes_visible : (body.notesVisible ? 1 : 0);
  await db.run(`UPDATE presentation_scorecards SET scores_json = ?, evidence_json = ?, milestone_key = ?, presentation_type = ?, presentation_label = ?,
    notes_visible = ?, updated_by = ? WHERE id = ?`,
  JSON.stringify({ scores, notes, overall }), JSON.stringify(evidence), milestoneKey, type, label, visible, user.id, id);
  changed(row.candidate_id);
  return shape(await getRow(db, id), user);
}

async function history(db, user, id) {
  const row = await db.one('SELECT candidate_id FROM presentation_scorecards WHERE id = ?', id);
  if (!row || user.role === 'candidate') throw notFound('Scorecard not found');
  await assertCanView(db, user, row.candidate_id);
  return (await db.all(`SELECT a.action, a.total_score AS "totalScore", a.created_at AS "at", a.actor_role AS "actorRole", u.full_name AS "actor", a.scores_json
    FROM scorecard_audit a LEFT JOIN users u ON u.id = a.actor_id WHERE a.scorecard_id = ? ORDER BY a.id`, id))
    .map(({ scores_json, ...r }) => ({ ...r, scores: JSON.parse(scores_json).scores || {} }));
}

function changed(candidateId) {
  bus.publish([candidateId], 'progress', {});
  bus.publish('staff', 'people', {});
}

module.exports = { forCandidate, forTicket, tracker, milestones, create, update, history, weeklySummary, trend, insights, SCORERS, VIEWERS };
