'use strict';
/**
 * Official stage decisions (CAPACITI Journey Tracker).
 *
 * Rules (checked here for friendly errors, and again by database triggers so a raw
 * SQL write cannot bypass them):
 *   - stages move forward one step at a time; a decision to the current stage is rejected;
 *   - Enrolled -> In Training: admin, or the candidate's stream TDC or Tech Champ;
 *   - In Training -> Work Ready: admin, TDC or Tech Champ, and BOTH sign-offs: technical
 *     (Tech Champ) and professional (TDC). An admin may override the sign-offs alone in
 *     an emergency; the override is flagged in the audit trail;
 *   - Work Ready -> Placed, Placed -> Completed: admin, a Placement Specialist or the TDC;
 *   - rollbacks: admin or the candidate's TDC, with a written reason (10+ characters);
 *   - every decision is recorded in the append-only stage_decisions trail with the
 *     decider's role at the time.
 */
const { AppError, badRequest, forbidden, conflict } = require('../../utils/AppError');
const { avatarOf } = require('../avatar/catalog');
const rules = require('./stage.rules');
const bus = require('../../realtime/bus');
const email = require('../../services/email');

const BACKWARD_REASON_MIN = 10;
const DAY_MS = 86_400_000;
const DECIDERS = ['admin', 'tdc', 'tech_champ', 'placement_specialist'];

async function inStream(db, user, candidateId) {
  if (!rules.STREAM_SCOPED.includes(user.role)) return false;
  const c = await db.one('SELECT stream FROM candidate_profiles WHERE user_id = ?', candidateId);
  return !!c && (await rules.staffStreams(db, user.id)).includes(c.stream);
}

/** Friendly pre-check of who may approve a forward move to `toStage` (the trigger enforces it too). */
async function assertMayApprove(db, actor, candidateId, toStage) {
  if (actor.role === 'admin') return;
  const scoped = await inStream(db, actor, candidateId);
  const ok = ['training', 'work_ready'].includes(toStage)
    ? scoped && ['tdc', 'tech_champ'].includes(actor.role)
    : actor.role === 'placement_specialist' || (scoped && actor.role === 'tdc');
  if (!ok) {
    const who = ['training', 'work_ready'].includes(toStage) ? 'the candidate\'s Talent Development Coach or Tech Champ' : 'a Placement Specialist or the candidate\'s Talent Development Coach';
    throw new AppError(403, 'STAGE_NOT_AUTHORISED', `This stage is approved by ${who}`);
  }
}

/** Current Work Ready sign-offs (only those given since the candidate entered In Training). */
async function signoffStatus(db, candidateId) {
  const since = (await db.one('SELECT updated_at FROM candidate_stages WHERE candidate_id = ?', candidateId))?.updated_at || '0';
  const rows = await db.all(`SELECT s.kind, s.note, s.created_at AS "at", u.full_name AS "by", s.signed_role AS "role"
    FROM stage_signoffs s JOIN users u ON u.id = s.signed_by
    WHERE s.candidate_id = ? AND s.created_at >= ? ORDER BY s.id DESC`, candidateId, since);
  return { technical: rows.find((r) => r.kind === 'technical') || null, professional: rows.find((r) => r.kind === 'professional') || null };
}

async function signOff(db, { candidateId, kind, note, actor }) {
  if (!['technical', 'professional'].includes(kind)) throw badRequest('Choose a technical or professional sign-off');
  const need = kind === 'technical' ? 'tech_champ' : 'tdc';
  if (actor.role !== need) {
    throw new AppError(403, 'SIGNOFF_NOT_AUTHORISED', kind === 'technical' ? 'The technical sign-off is given by the Tech Champ' : 'The professional sign-off is given by the Talent Development Coach');
  }
  await rules.assertCanSeeCandidate(db, actor, candidateId);
  if (await rules.currentStage(db, candidateId) !== 'training') throw conflict('SIGNOFF_STAGE', 'Work Ready sign-offs are given while a candidate is In Training');
  const status = await signoffStatus(db, candidateId);
  if (status[kind]) throw conflict('SIGNOFF_EXISTS', `The ${kind} sign-off has already been given by ${status[kind].by}`);
  await db.run('INSERT INTO stage_signoffs (candidate_id, kind, signed_by, note) VALUES (?, ?, ?, ?)', candidateId, kind, actor.id, String(note || '').trim());
  bus.publish([candidateId], 'progress', {});
  bus.publish('staff', 'people', {});
  return signoffStatus(db, candidateId);
}

async function decide(db, { candidateId, toStage, reason, actor, override = false }) {
  if (!DECIDERS.includes(actor.role)) throw forbidden('You are not authorised to make stage decisions');
  const cand = await rules.assertCanSeeCandidate(db, actor, candidateId);
  if (!cand.is_active) throw conflict('CANDIDATE_INACTIVE', 'This candidate account is deactivated');
  if (override && actor.role !== 'admin') throw new AppError(403, 'STAGE_OVERRIDE_ADMIN_ONLY', 'Only an administrator can override the Work Ready sign-offs');

  const all = await rules.stages(db);
  const order = Object.fromEntries(all.map((s) => [s.key, s.sortOrder]));
  if (!order[toStage]) throw badRequest('Unknown stage', { fields: { toStage: 'Choose a valid stage' } });
  const text = String(reason || '').trim();

  const out = await db.tx(async (t) => {
    // Lock the candidate's stage row (if any) so two simultaneous decisions can't race.
    await t.one('SELECT stage FROM candidate_stages WHERE candidate_id = ? FOR UPDATE', candidateId);
    const fromStage = await rules.currentStage(t, candidateId);
    if (toStage === fromStage) throw conflict('STAGE_UNCHANGED', 'The candidate is already at this stage');
    const direction = order[toStage] > order[fromStage] ? 'forward' : 'backward';
    if (direction === 'forward' && order[toStage] !== order[fromStage] + 1) {
      const next = all.find((s) => s.sortOrder === order[fromStage] + 1);
      throw conflict('STAGE_SKIP', `Stages move one step at a time. The next stage is ${next.label}.`);
    }
    if (direction === 'backward') {
      if (!(actor.role === 'admin' || (actor.role === 'tdc' && await inStream(t, actor, candidateId)))) {
        throw new AppError(403, 'STAGE_ROLLBACK_NOT_AUTHORISED', 'Only an administrator or the candidate\'s Talent Development Coach can move a candidate back');
      }
      if (text.length < BACKWARD_REASON_MIN) {
        throw badRequest('Explain why the candidate is moving back a stage', { fields: { reason: `Write at least ${BACKWARD_REASON_MIN} characters` } });
      }
    } else {
      await assertMayApprove(t, actor, candidateId, toStage);
      if (toStage === 'work_ready') {
        const so = await signoffStatus(t, candidateId);
        if (!(so.technical && so.professional) && !override) {
          const missing = [!so.technical && 'technical (Tech Champ)', !so.professional && 'professional (TDC)'].filter(Boolean).join(' and ');
          throw conflict('SIGNOFF_REQUIRED', `Work Ready needs both sign-offs. Missing: ${missing}.`, { signoffs: so });
        }
        if (override && text.length < BACKWARD_REASON_MIN) {
          throw badRequest('Explain the emergency override', { fields: { reason: `Write at least ${BACKWARD_REASON_MIN} characters` } });
        }
      }
    }
    if (text.length < 3) throw badRequest('Give a reason for this decision', { fields: { reason: 'A reason is required' } });
    const useOverride = override && direction === 'forward' && toStage === 'work_ready' ? 1 : 0;

    const id = await t.insert(`
      INSERT INTO stage_decisions (candidate_id, from_stage, to_stage, direction, decided_by, reason, is_override) VALUES (?, ?, ?, ?, ?, ?, ?)
    `, candidateId, fromStage, toStage, direction, actor.id, useOverride ? `[Emergency override of sign-offs] ${text}` : text, useOverride);
    const { changes } = await t.run('UPDATE candidate_stages SET stage = ?, updated_at = now_iso() WHERE candidate_id = ?', toStage, candidateId);
    if (!changes) await t.run('INSERT INTO candidate_stages (candidate_id, stage) VALUES (?, ?)', candidateId, toStage);
    // A decision answers any open review request.
    await t.run("UPDATE review_requests SET status = 'resolved', resolved_at = now_iso() WHERE candidate_id = ? AND status = 'open'", candidateId);
    return { decision: await getDecision(t, id), fromStage, toStage, direction };
  });
  await afterDecision(db, out);
  return out;
}

/** Side effects after a committed decision: badge, live update, email. */
async function afterDecision(db, out) {
  const { decision } = out;
  if (out.direction === 'forward') await require('../engage/gamification.service').award(db, decision.candidateId, 'milestone', out.toStage);
  bus.publish([decision.candidateId], 'progress', {});
  bus.publish([decision.candidateId], 'notify', {});
  bus.publish('staff', 'people', {});
  const cand = await db.one('SELECT email, first_name, full_name FROM users WHERE id = ?', decision.candidateId);
  email.notify(db, {
    to: cand.email,
    kind: 'stage_decision',
    subject: out.direction === 'forward' ? `You've moved to ${decision.toLabel}` : `Your programme stage changed to ${decision.toLabel}`,
    heading: out.direction === 'forward' ? `Congratulations, ${cand.first_name || cand.full_name}!` : `Hi ${cand.first_name || cand.full_name}`,
    lines: [
      `Your official CAPACITI stage is now ${decision.toLabel} (previously ${decision.fromLabel}).`,
      `Reason from ${decision.decidedBy}: ${decision.reason}`,
    ],
    cta: { label: 'Open my journey', href: email.link('/dashboard#roadmap') },
  });
}

/** Approve the next stage for several candidates at once with one shared note. Each is its own transaction. */
async function batchDecide(db, { candidateIds, reason, actor }) {
  const results = [];
  for (const id of [...new Set(candidateIds)]) {
    try {
      const cand = await rules.assertCanSeeCandidate(db, actor, id);
      const all = await rules.stages(db);
      const cur = await rules.currentStage(db, cand.id);
      const next = all.find((s) => s.sortOrder === all.find((x) => x.key === cur).sortOrder + 1);
      if (!next) throw conflict('STAGE_UNCHANGED', 'Already at the final stage');
      const out = await decide(db, { candidateId: id, toStage: next.key, reason, actor });
      results.push({ candidateId: id, ok: true, toStage: out.toStage, toLabel: out.decision.toLabel });
    } catch (err) {
      results.push({ candidateId: id, ok: false, error: err.message, code: err.code });
    }
  }
  return results;
}

const ROLE_TITLE = { admin: 'Administrator', tdc: 'Talent Development Coach', tech_champ: 'Tech Champ', placement_specialist: 'Placement Specialist', support: 'Support', candidate: 'Candidate', host_company: 'Host Company' };

const DECISION_SQL = `
  SELECT d.id, d.candidate_id AS "candidateId", c.full_name AS "candidateName", cp.stream, cp.cohort,
         d.from_stage AS "fromStage", fs.label AS "fromLabel", d.to_stage AS "toStage", ts.label AS "toLabel",
         d.direction, d.reason, d.created_at AS "createdAt", d.is_override AS "isOverride",
         d.decided_by AS "decidedById", COALESCE(u.full_name, 'System') AS "decidedBy",
         COALESCE(d.decided_role, u.role) AS "decidedByRole"
  FROM stage_decisions d
  JOIN users c ON c.id = d.candidate_id
  LEFT JOIN candidate_profiles cp ON cp.user_id = d.candidate_id
  LEFT JOIN programme_stages fs ON fs.key = d.from_stage
  JOIN programme_stages ts ON ts.key = d.to_stage
  LEFT JOIN users u ON u.id = d.decided_by`;

const shapeDecision = (d) => d && ({ ...d, isOverride: !!d.isOverride, decidedByTitle: d.decidedByRole ? ROLE_TITLE[d.decidedByRole] || d.decidedByRole : 'System' });

async function getDecision(db, id) {
  return shapeDecision(await db.one(`${DECISION_SQL} WHERE d.id = ?`, id));
}

/** Stage audit trail (actor and role, previous and new stage, time, notes). Scoped like candidates. */
async function history(db, user, { candidateId, limit = 100, from, to } = {}) {
  if (candidateId) await rules.assertCanSeeCandidate(db, user, candidateId);
  const where = [];
  const params = [];
  if (user.role === 'candidate') { where.push('d.candidate_id = ?'); params.push(user.id); }
  else {
    const scope = await rules.scopeSql(db, user);
    where.push(scope.sql); params.push(...scope.params);
  }
  if (candidateId) { where.push('d.candidate_id = ?'); params.push(candidateId); }
  if (from) { where.push('d.created_at >= ?'); params.push(from); }
  if (to) { where.push('d.created_at < ?'); params.push(to); }
  return (await db.all(`${DECISION_SQL} WHERE ${where.join(' AND ')} ORDER BY d.id DESC LIMIT ?`, [...params, limit])).map(shapeDecision);
}

/** Candidates in scope with official stage, evidence for the current stage, sign-offs and attention flags. */
async function candidates(db, user) {
  const scope = await rules.scopeSql(db, user);
  const rows = await db.all(`
    SELECT u.id, u.full_name AS "fullName", u.email, u.gender, u.avatar_config, u.created_at, cp.stream, cp.cohort,
           COALESCE(cs.stage, 'enrolled') AS stage, ps.label AS "stageLabel", ps.sort_order AS "stageOrder", ps.target_days AS "targetDays",
           COALESCE(cs.updated_at, u.created_at) AS "stageSince",
           (SELECT COUNT(*) FROM milestone_requirements mr JOIN milestones m ON m.id = mr.milestone_id WHERE m.key = COALESCE(cs.stage, 'enrolled')) AS "evidenceTotal",
           (SELECT COUNT(*) FROM candidate_requirement_progress p JOIN milestone_requirements mr ON mr.id = p.requirement_id
              JOIN milestones m ON m.id = mr.milestone_id WHERE p.candidate_id = u.id AND m.key = COALESCE(cs.stage, 'enrolled')) AS "evidenceDone",
           has_signoff(u.id, 'technical') AS "technicalSigned", has_signoff(u.id, 'professional') AS "professionalSigned",
           rr.created_at AS "reviewRequestedAt", rr.note AS "reviewNote",
           pl.company AS "placementCompany", pl.role_title AS "placementRole"
    FROM users u
    LEFT JOIN candidate_profiles cp ON cp.user_id = u.id
    LEFT JOIN candidate_stages cs ON cs.candidate_id = u.id
    JOIN programme_stages ps ON ps.key = COALESCE(cs.stage, 'enrolled')
    LEFT JOIN review_requests rr ON rr.candidate_id = u.id AND rr.status = 'open'
    LEFT JOIN LATERAL (SELECT company, role_title FROM placements WHERE candidate_id = u.id AND status = 'confirmed' ORDER BY id DESC LIMIT 1) pl ON true
    WHERE u.role = 'candidate' AND u.is_active = 1 AND ${scope.sql}
    ORDER BY u.full_name
  `, scope.params);
  const all = await rules.stages(db);
  const now = Date.now();
  return rows.map(({ avatar_config, gender, created_at, placementCompany, placementRole, ...r }) => {
    const next = all.find((s) => s.sortOrder === r.stageOrder + 1) || null;
    const daysInStage = Math.max(0, Math.floor((now - Date.parse(r.stageSince)) / DAY_MS));
    const inTraining = r.stage === 'training';
    return {
      ...r,
      avatar: avatarOf({ avatar_config, gender }),
      nextStage: next && { key: next.key, label: next.label },
      readyForReview: !!next && r.evidenceDone >= r.evidenceTotal,
      reviewRequested: !!r.reviewRequestedAt,
      signoffs: inTraining ? { technical: !!r.technicalSigned, professional: !!r.professionalSigned } : null,
      placement: placementCompany ? { company: placementCompany, role: placementRole } : null,
      daysInStage,
      overdue: !!(next && r.targetDays && daysInStage > r.targetDays),
      technicalSigned: undefined,
      professionalSigned: undefined,
    };
  });
}

/** Pipeline counts by stage and by stream x stage (scoped like candidates()). */
async function pipeline(db, user) {
  const list = await candidates(db, user);
  const all = await rules.stages(db);
  const byStage = Object.fromEntries(all.map((s) => [s.key, 0]));
  const streams = new Map();
  for (const c of list) {
    byStage[c.stage] += 1;
    const name = c.stream || 'No stream';
    if (!streams.has(name)) streams.set(name, { stream: name, total: 0, ...Object.fromEntries(all.map((s) => [s.key, 0])) });
    const row = streams.get(name);
    row.total += 1;
    row[c.stage] += 1;
  }
  return {
    stages: all,
    total: list.length,
    byStage,
    awaitingReview: list.filter((c) => c.readyForReview || c.reviewRequested).length,
    awaitingSignoff: list.filter((c) => c.signoffs && !(c.signoffs.technical && c.signoffs.professional)).length,
    overdue: list.filter((c) => c.overdue).length,
    byStream: [...streams.values()].sort((a, b) => b.total - a.total || a.stream.localeCompare(b.stream)),
    streams: rules.STREAM_SCOPED.includes(user.role) ? await rules.staffStreams(db, user.id) : undefined,
  };
}

// ---- Candidate-requested review ---------------------------------------------------
async function requestReview(db, candidate, note = '') {
  const stage = await rules.currentStage(db, candidate.id);
  if (stage === 'completed') throw conflict('STAGE_UNCHANGED', 'You have already completed the programme');
  const existing = await db.one("SELECT id FROM review_requests WHERE candidate_id = ? AND status = 'open'", candidate.id);
  if (existing) throw conflict('REVIEW_ALREADY_REQUESTED', 'You have already asked for a review. Your coach will respond soon.');
  await db.run('INSERT INTO review_requests (candidate_id, stage, note) VALUES (?, ?, ?)', candidate.id, stage, note);
  const info = await db.one(`SELECT u.full_name, cp.stream, ps.label FROM users u LEFT JOIN candidate_profiles cp ON cp.user_id = u.id
    JOIN programme_stages ps ON ps.key = ? WHERE u.id = ?`, stage, candidate.id);
  // Alert the stream's TDCs and Tech Champs (or admins if the stream has none).
  let staff = await db.all(`SELECT DISTINCT u.id, u.email FROM users u JOIN staff_streams ss ON ss.user_id = u.id
    WHERE ss.stream = ? AND u.role IN ('tdc', 'tech_champ') AND u.is_active = 1`, info.stream || '');
  if (!staff.length) staff = await db.all("SELECT id, email FROM users WHERE role = 'admin' AND is_active = 1");
  for (const s of staff) {
    email.notify(db, {
      to: s.email, kind: 'review_request', subject: `${info.full_name} asked for a stage review`,
      heading: `${info.full_name} is asking for a stage review`,
      lines: [`Current stage: ${info.label}${info.stream ? ` (${info.stream})` : ''}.`, ...(note ? [`Their note: ${note}`] : [])],
      cta: { label: 'Review now', href: email.link(`/stage-decisions?candidate=${candidate.id}`) },
    });
  }
  bus.publish(staff.map((s) => s.id), 'notify', {});
  bus.publish('staff', 'people', {});
  return { ok: true };
}

async function myReviewRequest(db, candidateId) {
  return (await db.one(`SELECT id, stage, note, created_at AS "createdAt" FROM review_requests WHERE candidate_id = ? AND status = 'open'`, candidateId)) || null;
}

// ---- Placement outcomes (recorded by a Placement Specialist) --------------------------
/** Record a verified placement: the official Work Ready -> Placed decision plus the placement details. */
async function recordPlacement(db, { candidateId, company, roleTitle, startDate, note, actor }) {
  if (!['placement_specialist', 'admin'].includes(actor.role)) throw forbidden('Placements are recorded by a Placement Specialist');
  if (await rules.currentStage(db, candidateId) !== 'work_ready') {
    throw conflict('PLACEMENT_STAGE', 'Only Work Ready candidates can be placed. The candidate needs both Work Ready sign-offs first.');
  }
  const out = await decide(db, { candidateId, toStage: 'placed', reason: `Placed: ${roleTitle} at ${company}${startDate ? `, starting ${startDate}` : ''}.${note ? ` ${note}` : ''}`, actor });
  const id = await db.insert(`INSERT INTO placements (candidate_id, specialist_id, company, role_title, start_date, note, status, handled_by, handled_at)
    VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?, now_iso())`, candidateId, actor.id, company, roleTitle, startDate || null, note || '', actor.id);
  // Let the candidate's TDC know.
  const tdcs = await db.all(`SELECT u.id, u.email FROM users u JOIN staff_streams ss ON ss.user_id = u.id
    JOIN candidate_profiles cp ON cp.stream = ss.stream AND cp.user_id = ? WHERE u.role = 'tdc' AND u.is_active = 1`, candidateId);
  for (const s of tdcs) {
    email.notify(db, { to: s.email, kind: 'placement', subject: `${out.decision.candidateName} has been placed`, heading: `${out.decision.candidateName} has been placed`, lines: [`${roleTitle} at ${company}.`, `Recorded by ${actor.fullName}.`] });
  }
  bus.publish(tdcs.map((s) => s.id), 'notify', {});
  return { id, decision: out.decision };
}

async function listPlacements(db, user) {
  const scope = await rules.scopeSql(db, user);
  return db.all(`
    SELECT p.id, p.candidate_id AS "candidateId", u.full_name AS "candidateName", cp.stream, cp.cohort, p.company, p.role_title AS "roleTitle",
           p.start_date AS "startDate", p.note, p.status, p.created_at AS "createdAt", s.full_name AS "recordedBy",
           COALESCE(cs.stage, 'enrolled') AS stage
    FROM placements p JOIN users u ON u.id = p.candidate_id
    LEFT JOIN candidate_profiles cp ON cp.user_id = p.candidate_id
    LEFT JOIN candidate_stages cs ON cs.candidate_id = p.candidate_id
    LEFT JOIN users s ON s.id = p.specialist_id
    WHERE ${scope.sql} ORDER BY p.id DESC LIMIT 200`, scope.params);
}

module.exports = {
  decide, batchDecide, history, candidates, pipeline, getDecision, requestReview, myReviewRequest,
  signOff, signoffStatus, recordPlacement, listPlacements, BACKWARD_REASON_MIN, DECIDERS, ROLE_TITLE,
};
