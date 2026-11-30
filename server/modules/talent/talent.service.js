'use strict';
/**
 * Talent workspace (CAPACITI Journey Tracker).
 *
 *   placement_specialist  the cross-cohort Work Ready pool (Work Ready, Placed and Completed,
 *                         whether or not the profile is visible to employers), interviews,
 *                         placements, a private shortlist and host-company feedback.
 *   host_company          read-only: only Work Ready candidates who have made their profile
 *                         visible to employers. A private shortlist and feedback; no contact
 *                         details and no direct interview requests (the Placement Specialist
 *                         arranges interviews).
 *   candidate             their own portfolio (/me).
 */
const { notFound, conflict, forbidden } = require('../../utils/AppError');
const { avatarOf } = require('../avatar/catalog');
const bus = require('../../realtime/bus');
const email = require('../../services/email');

function parseSkills(value) {
  const skills = JSON.parse(value || '[]');
  return Array.isArray(skills) ? skills.filter((skill) => typeof skill === 'string') : [];
}

const TALENT_ROLES = ['placement_specialist', 'host_company'];
const isHost = (viewer) => viewer?.role === 'host_company';

/**
 * Candidates this viewer may see, with their OFFICIAL stage (set only by audited stage decisions).
 * viewer = { id, role } of a placement specialist, host company or admin (null = specialist pool, no shortlist).
 */
async function stageCandidates(db, viewer = null) {
  const filter = isHost(viewer)
    ? "p.is_published = 1 AND COALESCE(cs.stage, 'enrolled') = 'work_ready'"
    : "COALESCE(cs.stage, 'enrolled') IN ('work_ready', 'placed', 'completed')";
  const rows = await db.all(`
    SELECT u.id, u.full_name, u.email, u.avatar_config, u.gender, cp.stream, cp.cohort,
           p.headline, p.summary, p.skills, p.github_url, p.cv_url, COALESCE(p.is_published, 0) AS is_published,
           COALESCE(cs.stage, 'enrolled') AS stage, ps.label AS stage_label, ps.sort_order AS stage_order,
           (SELECT COUNT(*) FROM portfolio_files f WHERE f.candidate_id = u.id) AS file_count,
           (SELECT COUNT(*) FROM portfolio_files f WHERE f.candidate_id = u.id AND f.kind = 'cv') AS cv_count,
           (SELECT COUNT(*) FROM portfolio_files f WHERE f.candidate_id = u.id AND f.kind = 'certificate') AS cert_count,
           (SELECT COUNT(*) FROM host_feedback hf WHERE hf.candidate_id = u.id) AS feedback_count,
           s.candidate_id IS NOT NULL AS shortlisted, s.note AS shortlist_note
    FROM users u
    JOIN candidate_profiles cp ON cp.user_id = u.id
    LEFT JOIN candidate_portfolios p ON p.candidate_id = u.id
    LEFT JOIN candidate_stages cs ON cs.candidate_id = u.id
    JOIN programme_stages ps ON ps.key = COALESCE(cs.stage, 'enrolled')
    LEFT JOIN shortlists s ON s.candidate_id = u.id AND s.owner_id = ?
    WHERE u.role = 'candidate' AND u.is_active = 1 AND ${filter}
    ORDER BY u.full_name
  `, viewer?.id ?? null);

  const host = isHost(viewer);
  return rows.map((row) => ({
    id: row.id,
    fullName: row.full_name,
    email: host ? undefined : row.email,
    stream: row.stream || '',
    cohort: row.cohort || '',
    headline: row.headline || '',
    summary: row.summary || '',
    skills: parseSkills(row.skills),
    githubUrl: row.github_url,
    cvUrl: row.cv_url,
    avatar: avatarOf({ avatar_config: row.avatar_config, gender: row.gender }),
    stage: row.stage,
    stageLabel: row.stage_label,
    stageOrder: row.stage_order,
    isWorkReady: row.stage === 'work_ready',
    isPlaced: row.stage_order >= 4,
    isVisible: !!row.is_published,
    fileCount: row.file_count,
    hasCv: row.cv_count > 0 || !!row.cv_url,
    hasCertificate: row.cert_count > 0,
    feedbackCount: host ? undefined : row.feedback_count,
    shortlisted: !!row.shortlisted,
    shortlistNote: row.shortlist_note || '',
  }));
}

/**
 * Talent search. q matches name, email, headline or skills; skills is a comma-separated
 * list that must ALL be present; documents: 'cv' | 'certificate' | 'any'.
 */
async function listTalent(db, viewer, { q = '', stream = '', stage = '', cohort = '', skills = '', documents = '', sort = 'name', shortlisted = false } = {}) {
  let candidates = await stageCandidates(db, viewer);
  if (shortlisted) candidates = candidates.filter((c) => c.shortlisted);
  if (q) {
    const term = q.toLocaleLowerCase();
    candidates = candidates.filter((c) => [c.fullName, c.email || '', c.headline || '', ...c.skills].some((v) => v.toLocaleLowerCase().includes(term)));
  }
  if (skills) {
    const wanted = skills.split(',').map((s) => s.trim().toLocaleLowerCase()).filter(Boolean);
    candidates = candidates.filter((c) => wanted.every((w) => c.skills.some((s) => s.toLocaleLowerCase().includes(w))));
  }
  if (stream) candidates = candidates.filter((c) => c.stream === stream);
  if (cohort) candidates = candidates.filter((c) => c.cohort === cohort);
  if (stage) candidates = candidates.filter((c) => c.stage === stage);
  if (documents === 'cv') candidates = candidates.filter((c) => c.hasCv);
  if (documents === 'certificate') candidates = candidates.filter((c) => c.hasCertificate);
  if (documents === 'any') candidates = candidates.filter((c) => c.fileCount > 0 || c.hasCv);
  if (sort === 'stage') candidates.sort((a, b) => b.stageOrder - a.stageOrder || a.fullName.localeCompare(b.fullName));
  return candidates;
}

async function summary(db, viewer) {
  const candidates = await stageCandidates(db, viewer);
  const distinct = (k) => [...new Set(candidates.map((c) => c[k]).filter(Boolean))].sort();
  const out = {
    visibleProfiles: candidates.length,
    workReadyCandidates: candidates.filter((c) => c.isWorkReady).length,
    placedCandidates: candidates.filter((c) => c.isPlaced).length,
    activeStreams: distinct('stream').length,
    shortlisted: candidates.filter((c) => c.shortlisted).length,
    streams: distinct('stream'),
    cohorts: distinct('cohort'),
    skills: [...new Set(candidates.flatMap((c) => c.skills))].sort((a, b) => a.localeCompare(b)),
  };
  if (!isHost(viewer)) {
    out.hiddenProfiles = candidates.filter((c) => c.isWorkReady && !c.isVisible).length;
    out.pendingInterviews = Number((await db.one("SELECT COUNT(*) AS n FROM interview_requests WHERE status = 'pending'")).n);
    out.hostFeedback = Number((await db.one('SELECT COUNT(*) AS n FROM host_feedback')).n);
  }
  return out;
}

async function assertVisible(db, viewer, candidateId) {
  const candidate = (await stageCandidates(db, viewer)).find((entry) => entry.id === candidateId);
  if (!candidate) throw notFound('Candidate profile not found');
  return candidate;
}

async function getProfile(db, viewer, candidateId) {
  const candidate = await assertVisible(db, viewer, candidateId);
  const verifiedCredentials = (await db.all(`
    SELECT mr.label, m.title AS milestone, progress.completed_at AS verified_at, verifier.full_name AS verified_by
    FROM candidate_requirement_progress progress
    JOIN milestone_requirements mr ON mr.id = progress.requirement_id
    JOIN milestones m ON m.id = mr.milestone_id
    LEFT JOIN users verifier ON verifier.id = progress.verified_by
    WHERE progress.candidate_id = ?
    ORDER BY m.sort_order, mr.sort_order
  `, candidateId)).map((c) => ({ label: c.label, milestone: c.milestone, verifiedAt: c.verified_at, verifiedBy: c.verified_by }));
  const projects = await db.all(`
    SELECT id, title, description, project_url AS "projectUrl", evidence_url AS "evidenceUrl"
    FROM portfolio_items WHERE candidate_id = ? ORDER BY created_at DESC, id DESC
  `, candidateId);
  const files = await require('../portfolio/portfolio.service').list(db, candidateId);
  const host = isHost(viewer);
  const interviews = host ? [] : await db.all(`
    SELECT i.id, i.company, i.role_title AS "roleTitle", i.status, i.created_at AS "createdAt", s.full_name AS "arrangedBy"
    FROM interview_requests i LEFT JOIN users s ON s.id = i.specialist_id
    WHERE i.candidate_id = ? ORDER BY i.id DESC`, candidateId);
  const feedback = await listFeedback(db, viewer, candidateId);
  return { ...candidate, verifiedCredentials, projects, files, interviews, feedback };
}

async function getOwnPortfolio(db, candidateId) {
  await db.run('INSERT INTO candidate_portfolios (candidate_id) VALUES (?) ON CONFLICT DO NOTHING', candidateId);
  const portfolio = await db.one(`
    SELECT is_published, headline, summary, skills, github_url, cv_url FROM candidate_portfolios WHERE candidate_id = ?
  `, candidateId);
  return {
    isPublished: !!portfolio.is_published,
    headline: portfolio.headline,
    summary: portfolio.summary,
    skills: parseSkills(portfolio.skills),
    githubUrl: portfolio.github_url,
    cvUrl: portfolio.cv_url,
    projects: await db.all(`
      SELECT id, title, description, project_url AS "projectUrl", evidence_url AS "evidenceUrl"
      FROM portfolio_items WHERE candidate_id = ? ORDER BY created_at DESC, id DESC
    `, candidateId),
  };
}

async function saveOwnPortfolio(db, candidateId, data) {
  const current = await getOwnPortfolio(db, candidateId);
  const skills = data.skills === undefined ? current.skills : [...new Set(data.skills.split(',').map((skill) => skill.trim()).filter(Boolean))].slice(0, 20);
  await db.run(`
    UPDATE candidate_portfolios SET is_published = ?, headline = ?, summary = ?, skills = ?,
      github_url = ?, cv_url = ?, updated_at = now_iso()
    WHERE candidate_id = ?
  `, data.isPublished === undefined ? Number(current.isPublished) : Number(data.isPublished),
  data.headline ?? current.headline,
  data.summary ?? current.summary,
  JSON.stringify(skills),
  data.githubUrl === undefined ? current.githubUrl : data.githubUrl || null,
  data.cvUrl === undefined ? current.cvUrl : data.cvUrl || null,
  candidateId);
  return getOwnPortfolio(db, candidateId);
}

async function addProject(db, candidateId, data) {
  await getOwnPortfolio(db, candidateId);
  const id = await db.insert(`
    INSERT INTO portfolio_items (candidate_id, title, description, project_url, evidence_url) VALUES (?, ?, ?, ?, ?)
  `, candidateId, data.title, data.description || '', data.projectUrl || null, data.evidenceUrl || null);
  return db.one(`
    SELECT id, title, description, project_url AS "projectUrl", evidence_url AS "evidenceUrl" FROM portfolio_items WHERE id = ?
  `, id);
}

async function deleteProject(db, candidateId, projectId) {
  const result = await db.run('DELETE FROM portfolio_items WHERE id = ? AND candidate_id = ?', projectId, candidateId);
  if (!result.changes) throw notFound('Portfolio project not found');
}

// ---- Private shortlist (one per Placement Specialist or Host Company user) ----------
async function shortlist(db, viewer) {
  return listTalent(db, viewer, { shortlisted: true });
}

async function saveToShortlist(db, viewer, candidateId, note = '') {
  await assertVisible(db, viewer, candidateId);
  await db.run(`
    INSERT INTO shortlists (owner_id, candidate_id, note) VALUES (?, ?, ?)
    ON CONFLICT (owner_id, candidate_id) DO UPDATE SET note = EXCLUDED.note
  `, viewer.id, candidateId, note);
  return { shortlisted: true, note };
}

async function removeFromShortlist(db, viewer, candidateId) {
  await db.run('DELETE FROM shortlists WHERE owner_id = ? AND candidate_id = ?', viewer.id, candidateId);
  return { shortlisted: false };
}

// ---- Host-company feedback ------------------------------------------------------------
const FEEDBACK_SQL = `
  SELECT f.id, f.candidate_id AS "candidateId", c.full_name AS "candidateName", f.rating, f.feedback,
         f.created_at AS "createdAt", h.full_name AS "hostName", COALESCE(hp.company, '') AS company
  FROM host_feedback f JOIN users c ON c.id = f.candidate_id JOIN users h ON h.id = f.host_id
  LEFT JOIN host_profiles hp ON hp.user_id = f.host_id`;

/** Hosts see their own feedback; Placement Specialists and admins see all of it. */
async function listFeedback(db, viewer, candidateId = null) {
  const where = [];
  const params = [];
  if (isHost(viewer)) { where.push('f.host_id = ?'); params.push(viewer.id); }
  else if (!['placement_specialist', 'admin'].includes(viewer.role)) throw forbidden();
  if (candidateId) { where.push('f.candidate_id = ?'); params.push(candidateId); }
  return db.all(`${FEEDBACK_SQL} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY f.id DESC LIMIT 300`, params);
}

async function addFeedback(db, host, candidateId, { rating, feedback }) {
  const cand = await assertVisible(db, host, candidateId);
  const id = await db.insert('INSERT INTO host_feedback (host_id, candidate_id, rating, feedback) VALUES (?, ?, ?, ?)', host.id, candidateId, rating || null, feedback.trim());
  const specialists = await db.all("SELECT id, email FROM users WHERE role = 'placement_specialist' AND is_active = 1");
  for (const s of specialists) {
    email.notify(db, {
      to: s.email, kind: 'host_feedback', subject: `Host feedback on ${cand.fullName}`,
      heading: `${host.fullName} left feedback on ${cand.fullName}`,
      lines: [...(rating ? [`Rating: ${rating}/5.`] : []), feedback.trim()],
      cta: { label: 'Open the profile', href: email.link(`/candidate-profiles?id=${candidateId}`) },
    });
  }
  bus.publish(specialists.map((s) => s.id), 'notify', {});
  return db.one(`${FEEDBACK_SQL} WHERE f.id = ?`, id);
}

// ---- Interview requests (arranged by the Placement Specialist) -----------------------
const INTERVIEW_SQL = `
  SELECT i.id, i.candidate_id AS "candidateId", c.full_name AS "candidateName", cp.stream,
         i.specialist_id AS "specialistId", r.full_name AS "specialistName",
         i.company, i.role_title AS "roleTitle", i.message, i.proposed_at AS "proposedAt", i.mode, i.status,
         i.candidate_note AS "candidateNote", i.responded_at AS "respondedAt", i.created_at AS "createdAt"
  FROM interview_requests i
  JOIN users c ON c.id = i.candidate_id
  LEFT JOIN candidate_profiles cp ON cp.user_id = i.candidate_id
  JOIN users r ON r.id = i.specialist_id`;

async function requestInterview(db, specialist, candidateId, data) {
  const cand = await assertVisible(db, specialist, candidateId);
  if (!cand.isWorkReady) throw conflict('INTERVIEW_STAGE', 'Interviews are arranged for Work Ready candidates');
  const open = await db.one("SELECT 1 FROM interview_requests WHERE specialist_id = ? AND candidate_id = ? AND company = ? AND status = 'pending'", specialist.id, candidateId, data.company);
  if (open) throw conflict('INTERVIEW_PENDING', `There is already a pending interview request with ${data.company} for this candidate`);
  const id = await db.insert(`
    INSERT INTO interview_requests (specialist_id, candidate_id, company, role_title, message, proposed_at, mode) VALUES (?, ?, ?, ?, ?, ?, ?)
  `, specialist.id, candidateId, data.company, data.roleTitle, data.message || '', data.proposedAt || null, data.mode || 'online');
  const user = await db.one('SELECT email, first_name, full_name FROM users WHERE id = ?', candidateId);
  email.notify(db, {
    to: user.email, kind: 'interview_request', subject: `Interview request from ${data.company}`,
    heading: `Good news, ${user.first_name || user.full_name}: ${data.company} would like to interview you`,
    lines: [`Role: ${data.roleTitle}.`, ...(data.proposedAt ? [`Proposed time: ${data.proposedAt.replace('T', ' ')} (${data.mode || 'online'}).`] : []), ...(data.message ? [`Message: ${data.message}`] : []), `Arranged by ${specialist.fullName}, your Placement Specialist.`, 'Accept or decline from your dashboard.'],
    cta: { label: 'Respond on my dashboard', href: email.link('/dashboard#interviews') },
  });
  bus.publish([candidateId], 'notify', {});
  bus.publish([candidateId], 'interview', {});
  bus.publish('staff', 'interview', {});
  return db.one(`${INTERVIEW_SQL} WHERE i.id = ?`, id);
}

/** Candidate: requests to them. Placement Specialist/admin/support: all. TDC/Tech Champ: their streams. */
async function listInterviews(db, user) {
  if (user.role === 'candidate') return db.all(`${INTERVIEW_SQL} WHERE i.candidate_id = ? ORDER BY (i.status = 'pending') DESC, i.id DESC`, user.id);
  if (user.role === 'placement_specialist') return db.all(`${INTERVIEW_SQL} ORDER BY (i.status = 'pending') DESC, i.id DESC LIMIT 300`);
  const scope = await require('../stages/stage.rules').scopeSql(db, user);
  return db.all(`${INTERVIEW_SQL} WHERE ${scope.sql} ORDER BY i.id DESC LIMIT 300`, scope.params);
}

async function respondInterview(db, candidate, id, { accept, note }) {
  const row = await db.one("SELECT * FROM interview_requests WHERE id = ? AND candidate_id = ? AND status = 'pending'", id, candidate.id);
  if (!row) throw notFound('Pending interview request not found');
  await db.run('UPDATE interview_requests SET status = ?, candidate_note = ?, responded_at = now_iso() WHERE id = ?', accept ? 'accepted' : 'declined', note || null, id);
  const rec = await db.one('SELECT email FROM users WHERE id = ?', row.specialist_id);
  email.notify(db, {
    to: rec.email, kind: 'interview_response', subject: `${candidate.fullName} ${accept ? 'accepted' : 'declined'} the interview with ${row.company}`,
    heading: `${candidate.fullName} ${accept ? 'accepted' : 'declined'} the interview request`,
    lines: [`${row.role_title} at ${row.company}.`, ...(note ? [`Their note: ${note}`] : [])],
    cta: { label: 'Open interviews', href: email.link('/interviews') },
  });
  bus.publish([row.specialist_id], 'notify', {});
  bus.publish([row.specialist_id], 'interview', {});
  bus.publish('staff', 'interview', {});
  return db.one(`${INTERVIEW_SQL} WHERE i.id = ?`, id);
}

async function withdrawInterview(db, specialist, id) {
  const own = specialist.role === 'admin' ? '' : ' AND specialist_id = ?';
  const params = specialist.role === 'admin' ? [id] : [id, specialist.id];
  const { changes } = await db.run(`UPDATE interview_requests SET status = 'withdrawn', responded_at = now_iso() WHERE id = ?${own} AND status = 'pending'`, ...params);
  if (!changes) throw notFound('Pending interview request not found');
  const row = await db.one('SELECT candidate_id FROM interview_requests WHERE id = ?', id);
  bus.publish([row.candidate_id], 'interview', {});
  return { ok: true };
}

module.exports = {
  TALENT_ROLES, listTalent, summary, getProfile, getOwnPortfolio, saveOwnPortfolio, addProject, deleteProject,
  shortlist, saveToShortlist, removeFromShortlist, listFeedback, addFeedback,
  requestInterview, listInterviews, respondInterview, withdrawInterview,
};
