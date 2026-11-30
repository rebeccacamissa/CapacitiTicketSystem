'use strict';
/**
 * Shared stage helpers: the stage list, a candidate's current official stage, and who
 * may see which candidates.
 *   admin, support          every candidate
 *   tdc, tech_champ         candidates in the streams they are assigned to (staff_streams)
 *   placement_specialist    the cross-cohort Work Ready pool (Work Ready, Placed, Completed)
 *   host_company            no internal access (opted-in talent only, via /api/talent)
 *   candidate               themselves
 */
const { notFound } = require('../../utils/AppError');

const STREAM_SCOPED = ['tdc', 'tech_champ'];
const POOL_STAGES = ['work_ready', 'placed', 'completed'];

async function stages(db) {
  return db.all('SELECT key, label, sort_order AS "sortOrder", target_days AS "targetDays" FROM programme_stages ORDER BY sort_order');
}

/** A candidate with no stage row is 'enrolled' (the starting stage). */
async function currentStage(db, candidateId) {
  return (await db.one('SELECT stage FROM candidate_stages WHERE candidate_id = ?', candidateId))?.stage || 'enrolled';
}

async function staffStreams(db, userId) {
  return (await db.all('SELECT stream FROM staff_streams WHERE user_id = ? ORDER BY stream', userId)).map((r) => r.stream);
}

/**
 * SQL fragment + params restricting a candidate query (alias `cp` = candidate_profiles)
 * to what this user may see.
 */
async function scopeSql(db, user) {
  if (STREAM_SCOPED.includes(user.role)) {
    const streams = await staffStreams(db, user.id);
    if (!streams.length) return { sql: '1 = 0', params: [] };
    return { sql: `cp.stream IN (${streams.map(() => '?').join(',')})`, params: streams };
  }
  if (user.role === 'placement_specialist') {
    return { sql: `cp.user_id IN (SELECT candidate_id FROM candidate_stages WHERE stage IN (${POOL_STAGES.map((s) => `'${s}'`).join(',')}))`, params: [] };
  }
  if (user.role === 'admin' || user.role === 'support') return { sql: '1 = 1', params: [] };
  return { sql: '1 = 0', params: [] };
}

/** Throws 404 (not 403, so existence isn't leaked) if the user can't see this candidate. */
async function assertCanSeeCandidate(db, user, candidateId) {
  const cand = await db.one(`
    SELECT u.id, u.is_active, cp.stream, COALESCE(cs.stage, 'enrolled') AS stage FROM users u
    LEFT JOIN candidate_profiles cp ON cp.user_id = u.id LEFT JOIN candidate_stages cs ON cs.candidate_id = u.id
    WHERE u.id = ? AND u.role = 'candidate'
  `, candidateId);
  if (!cand) throw notFound('Candidate not found');
  const ok = user.role === 'candidate' ? user.id === cand.id
    : STREAM_SCOPED.includes(user.role) ? (await staffStreams(db, user.id)).includes(cand.stream)
      : user.role === 'placement_specialist' ? POOL_STAGES.includes(cand.stage)
        : ['admin', 'support'].includes(user.role);
  if (!ok) throw notFound('Candidate not found');
  return cand;
}

module.exports = { stages, currentStage, staffStreams, scopeSql, assertCanSeeCandidate, STREAM_SCOPED, POOL_STAGES };
