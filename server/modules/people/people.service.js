'use strict';
/**
 * Users, profiles, avatars, birthdays and notifications.
 * Owner: Member A (accounts) + Member D (dashboard data)
 */
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { bcryptRounds } = require('../../config/env');
const { avatarOf } = require('../avatar/catalog');
const { conflict, notFound, badRequest } = require('../../utils/AppError');
const { assertEmailAllowed } = require('../../utils/emailPolicy');

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

/** 12-char temporary password that always satisfies the password policy. */
function generateTempPassword() {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!@#$%*?'];
  const all = sets.join('');
  const chars = sets.map((s) => s[crypto.randomInt(s.length)]);
  while (chars.length < 12) chars.push(all[crypto.randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

const EMPLOYEE_ID_RE = /^CAP-EMP-\d{4}-\d{4}$/;

/**
 * Next unique staff employee ID, e.g. CAP-EMP-2026-0007. The yearly counter row is
 * locked by the upsert until the transaction ends, so concurrent creations never
 * get the same number; IDs already in use (e.g. typed in by hand) are skipped.
 */
async function nextEmployeeId(db, now = new Date()) {
  const year = now.getUTCFullYear();
  for (;;) {
    const { last_value: n } = await db.one(`INSERT INTO employee_id_counters (year, last_value) VALUES (?, 1)
      ON CONFLICT (year) DO UPDATE SET last_value = employee_id_counters.last_value + 1 RETURNING last_value`, year);
    const id = `CAP-EMP-${year}-${String(n).padStart(4, '0')}`;
    if (!await db.one('SELECT 1 FROM staff_profiles WHERE employee_id = ?', id)) return id;
  }
}

/** Replace a TDC's or Tech Champ's stream assignments (names must be known streams). */
async function setStaffStreams(db, userId, streams) {
  const known = require('../../config/options').streams;
  const clean = [...new Set(streams)].filter((s) => known.includes(s));
  await db.run('DELETE FROM staff_streams WHERE user_id = ?', userId);
  for (const s of clean) await db.run('INSERT INTO staff_streams (user_id, stream) VALUES (?, ?)', userId, s);
  return clean;
}

/**
 * Create an account. The email must suit the role (CAPACITI address for candidates and
 * staff; company work address for host companies). Options:
 *   u.requireVerification  self sign-up: the user must click an emailed link first
 *   u.approvalStatus       host companies: 'pending' (self sign-up) or 'approved' (admin)
 */
async function createUser(db, u) {
  const email = u.email.toLowerCase();
  assertEmailAllowed(u.role, email);
  if (await db.one('SELECT 1 FROM users WHERE email = ?', email)) {
    throw conflict('EMAIL_TAKEN', 'An account with that email already exists');
  }
  if (u.employeeId && u.role !== 'candidate' && !EMPLOYEE_ID_RE.test(u.employeeId)) {
    throw badRequest('Employee IDs use the format CAP-EMP-YYYY-NNNN. Leave it blank to generate one.', { fields: { employeeId: 'Use CAP-EMP-YYYY-NNNN, or leave blank' } });
  }
  if (u.employeeId && await db.one('SELECT 1 FROM staff_profiles WHERE employee_id = ?', u.employeeId)) {
    throw conflict('EMPLOYEE_ID_TAKEN', 'That employee ID is already in use');
  }
  const hash = await bcrypt.hash(u.password, bcryptRounds);
  const approval = u.role === 'host_company' ? (u.approvalStatus || 'approved') : null;
  return db.tx(async (t) => {
    const id = await t.insert(`
      INSERT INTO users (full_name, first_name, surname, email, password_hash, role, date_of_birth, gender, must_change_password,
        email_verified_at, approval_status, approved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? THEN NULL ELSE now_iso() END, ?::text, CASE WHEN ?::text = 'approved' THEN now_iso() END)
    `, `${u.firstName} ${u.surname}`, u.firstName, u.surname, email, hash, u.role,
    u.dateOfBirth || null, u.gender || 'prefer-not', u.mustChangePassword ? 1 : 0,
    !!u.requireVerification, approval, approval);

    if (u.role === 'candidate') {
      await t.run('INSERT INTO candidate_profiles (user_id, cohort, stream, mentor, tech_champ, supervisor, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, u.cohort || null, u.stream || null, u.mentor || null, u.techChamp || null, u.supervisor || null, u.createdBy || id);
    } else {
      await t.run('INSERT INTO staff_profiles (user_id, position, employee_id) VALUES (?, ?, ?)', id, u.position || null, u.role === 'host_company' ? null : u.employeeId || await nextEmployeeId(t));
    }
    if (['tdc', 'tech_champ'].includes(u.role)) await setStaffStreams(t, id, u.streams || []);
    if (u.role === 'host_company') {
      if (!u.company || u.company.trim().length < 2) throw badRequest('Enter the host company name', { fields: { company: 'Required for host company users' } });
      await t.run('INSERT INTO host_profiles (user_id, company) VALUES (?, ?)', id, u.company.trim());
    }
    return id;
  });
}

async function getProfile(db, userId) {
  const u = await db.one(`
    SELECT u.id, u.full_name, u.first_name, u.surname, u.email, u.role, u.is_active, u.date_of_birth, u.gender, u.avatar_config, u.preferences, u.tour_done, u.accessibility, u.language, u.created_at, u.privacy_ack_at,
           cp.cohort, cp.stream, cp.mentor, cp.tech_champ, cp.supervisor, cp.updated_at AS profile_updated_at,
           sp.position, sp.employee_id
    FROM users u
    LEFT JOIN candidate_profiles cp ON cp.user_id = u.id
    LEFT JOIN staff_profiles sp ON sp.user_id = u.id
    WHERE u.id = ?
  `, userId);
  if (!u) throw notFound('User not found');
  const out = shapeProfile(u);
  if (['tdc', 'tech_champ'].includes(u.role)) out.staff.streams = (await db.all('SELECT stream FROM staff_streams WHERE user_id = ? ORDER BY stream', userId)).map((r) => r.stream);
  if (u.role === 'host_company') out.staff.company = (await db.one('SELECT company FROM host_profiles WHERE user_id = ?', userId))?.company || null;
  return out;
}

function shapeProfile(u) {
  return {
    id: u.id,
    fullName: u.full_name,
    firstName: u.first_name || u.full_name.split(' ')[0],
    surname: u.surname || u.full_name.split(' ').slice(1).join(' '),
    email: u.email,
    role: u.role,
    isActive: !!u.is_active,
    dateOfBirth: u.date_of_birth,
    gender: u.gender,
    avatar: avatarOf(u),
    preferences: JSON.parse(u.preferences || '{}'),
    tourDone: !!u.tour_done,
    language: u.language || 'en',
    accessibility: JSON.parse(u.accessibility || '{}'),
    createdAt: u.created_at,
    privacyAcknowledgedAt: u.privacy_ack_at || null,
    birthday: u.date_of_birth ? birthdayInfo(u.date_of_birth) : null,
    candidate: u.role === 'candidate'
      ? { cohort: u.cohort, stream: u.stream, mentor: u.mentor, techChamp: u.tech_champ, supervisor: u.supervisor, updatedAt: u.profile_updated_at }
      : undefined,
    staff: u.role !== 'candidate' ? { position: u.position, employeeId: u.employee_id } : undefined,
  };
}

async function updateCandidateProfile(db, candidateId, data, actor) {
  const u = await db.one("SELECT id FROM users WHERE id = ? AND role = 'candidate'", candidateId);
  if (!u) throw notFound('Candidate not found');
  await db.tx(async (t) => {
    if (data.firstName || data.surname || data.dateOfBirth !== undefined) {
      const cur = await t.one('SELECT first_name, surname, full_name, date_of_birth FROM users WHERE id = ?', candidateId);
      const first = data.firstName || cur.first_name || cur.full_name.split(' ')[0];
      const last = data.surname || cur.surname || cur.full_name.split(' ').slice(1).join(' ');
      await t.run('UPDATE users SET first_name = ?, surname = ?, full_name = ?, date_of_birth = ? WHERE id = ?',
        first, last, `${first} ${last}`, data.dateOfBirth === undefined ? cur.date_of_birth : data.dateOfBirth || null, candidateId);
    }
    await t.run(`
      INSERT INTO candidate_profiles (user_id, cohort, stream, mentor, tech_champ, supervisor, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET
        cohort = COALESCE(EXCLUDED.cohort, candidate_profiles.cohort), stream = COALESCE(EXCLUDED.stream, candidate_profiles.stream),
        mentor = COALESCE(EXCLUDED.mentor, candidate_profiles.mentor), tech_champ = COALESCE(EXCLUDED.tech_champ, candidate_profiles.tech_champ),
        supervisor = COALESCE(EXCLUDED.supervisor, candidate_profiles.supervisor),
        updated_by = EXCLUDED.updated_by, updated_at = now_iso()
    `, candidateId, data.cohort ?? null, data.stream ?? null, data.mentor ?? null, data.techChamp ?? null, data.supervisor ?? null, actor.id);
  });
  return getProfile(db, candidateId);
}

// ---------------------------------------------------------------------------
// Birthdays (server local time — SAST in production)
// ---------------------------------------------------------------------------
function nextBirthday(dob, now = new Date()) {
  const [, mm, dd] = dob.split('-').map(Number);
  const make = (y) => {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    return new Date(y, mm - 1, mm === 2 && dd === 29 && !leap ? 28 : dd);
  };
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let next = make(now.getFullYear());
  if (next < today) next = make(now.getFullYear() + 1);
  return next;
}

function birthdayInfo(dob, now = new Date()) {
  const next = nextBirthday(dob, now);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysUntil = Math.round((next - today) / 86_400_000);
  return { next: `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`, daysUntil, isToday: daysUntil === 0, turning: next.getFullYear() - Number(dob.slice(0, 4)) };
}

async function birthdays(db, { withinDays = 14 } = {}) {
  const rows = await db.all(`
    SELECT u.id, u.full_name, u.first_name, u.role, u.date_of_birth, u.gender, u.avatar_config, cp.cohort, cp.stream
    FROM users u LEFT JOIN candidate_profiles cp ON cp.user_id = u.id
    WHERE u.is_active = 1 AND u.date_of_birth IS NOT NULL
  `);
  const list = rows.map((r) => {
    const b = birthdayInfo(r.date_of_birth);
    // Only month/day is shared with other users — never the birth year.
    return { id: r.id, name: r.full_name, firstName: r.first_name || r.full_name.split(' ')[0], role: r.role,
      cohort: r.cohort, stream: r.stream, avatar: avatarOf(r),
      date: b.next, daysUntil: b.daysUntil, isToday: b.isToday };
  }).filter((b) => b.daysUntil <= withinDays).sort((a, b) => a.daysUntil - b.daysUntil);
  return { today: list.filter((b) => b.isToday), upcoming: list.filter((b) => !b.isToday) };
}

// ---------------------------------------------------------------------------
// Notifications (computed, not stored)
// ---------------------------------------------------------------------------
async function notifications(db, user) {
  const items = [];
  const { today } = await birthdays(db, { withinDays: 0 });
  for (const b of today) {
    if (b.id === user.id) items.push({ type: 'birthday-self', tone: 'celebrate', title: `Happy birthday, ${b.firstName}!`, tkey: 'Happy birthday, {name}!', body: 'The whole CAPACITI team is celebrating you today.', bkey: 'The whole CAPACITI team is celebrating you today.', vars: { name: b.firstName }, href: user.role === 'candidate' ? '/dashboard' : null });
    else if (b.role === 'candidate' && ['support', 'admin'].includes(user.role)) items.push({ type: 'birthday', tone: 'celebrate', title: `It's ${b.firstName}'s birthday today`, tkey: "It's {name}'s birthday today", vars: { name: b.firstName }, body: b.cohort ? `${b.cohort}${b.stream ? ` · ${b.stream}` : ''}` : 'Send them some love!', href: null });
  }

  // Company access requests with a confirmed work email, waiting for a decision.
  if (['placement_specialist', 'admin'].includes(user.role)) {
    const { n } = await db.one("SELECT COUNT(*) AS n FROM users WHERE role = 'host_company' AND approval_status = 'pending' AND email_verified_at IS NOT NULL AND is_active = 1");
    if (Number(n)) items.push({ type: 'company_request', tone: 'info', title: `${n} company access request${Number(n) > 1 ? 's' : ''} to review`, tkey: 'Company access requests to review: {n}', vars: { n: Number(n) }, body: 'Recruitment companies waiting for approval.', bkey: 'Recruitment companies waiting for approval.', href: '/company-requests' });
  }

  if (user.role === 'placement_specialist') {
    const answered = await db.all("SELECT i.id, i.status, u.full_name FROM interview_requests i JOIN users u ON u.id = i.candidate_id WHERE i.specialist_id = ? AND i.status IN ('accepted','declined') AND i.responded_at >= iso_shift('-7 days') ORDER BY i.responded_at DESC", user.id);
    for (const r of answered) items.push({ type: 'interview', tone: r.status === 'accepted' ? 'ok' : 'info', title: `${r.full_name} ${r.status} your interview request`, tkey: r.status === 'accepted' ? '{name} accepted your interview request' : '{name} declined your interview request', vars: { name: r.full_name }, body: '', href: '/interviews' });
    const fresh = await db.all("SELECT c.full_name FROM candidate_stages cs JOIN users c ON c.id = cs.candidate_id WHERE cs.stage = 'work_ready' AND cs.updated_at >= iso_shift('-7 days') AND c.is_active = 1 ORDER BY cs.updated_at DESC");
    if (fresh.length) items.push({ type: 'pool', tone: 'celebrate', title: `${fresh.length} new Work Ready candidate${fresh.length > 1 ? 's' : ''} this week`, tkey: 'New Work Ready candidates this week: {n}', vars: { n: fresh.length }, body: fresh.slice(0, 3).map((r) => r.full_name).join(', '), href: '/talent-board' });
    const fb = await db.all("SELECT c.full_name, hp.company FROM host_feedback f JOIN users c ON c.id = f.candidate_id LEFT JOIN host_profiles hp ON hp.user_id = f.host_id WHERE f.created_at >= iso_shift('-7 days') ORDER BY f.id DESC LIMIT 5");
    for (const r of fb) items.push({ type: 'feedback', tone: 'info', title: `${r.company || 'A host company'} left feedback on ${r.full_name}`, tkey: '{company} left feedback on {name}', vars: { company: r.company || 'A host company', name: r.full_name }, body: '', href: '/talent-board' });
    return items;
  }

  if (user.role === 'host_company') {
    const fresh = await db.one("SELECT COUNT(*) AS n FROM candidate_stages cs JOIN candidate_portfolios p ON p.candidate_id = cs.candidate_id AND p.is_published = 1 WHERE cs.stage = 'work_ready' AND cs.updated_at >= iso_shift('-7 days')");
    if (Number(fresh.n)) items.push({ type: 'pool', tone: 'celebrate', title: `${fresh.n} new Work Ready candidate${fresh.n > 1 ? 's' : ''} to view`, tkey: 'New Work Ready candidates this week: {n}', vars: { n: Number(fresh.n) }, body: '', href: '/talent-board' });
    return items;
  }

  if (['tdc', 'tech_champ', 'admin', 'support'].includes(user.role)) {
    const stage = require('../stages/stage.service');
    const list = await stage.candidates(db, user);
    const ready = list.filter((c) => c.readyForReview || c.reviewRequested);
    if (ready.length) items.push({ type: 'review', tone: 'info', title: `${ready.length} candidate${ready.length > 1 ? 's' : ''} ready for a stage review`, tkey: 'Candidates ready for a stage review: {n}', bkey: 'Every exit criterion is evidenced, or the candidate asked for a review.', vars: { n: ready.length }, body: 'Every exit criterion is evidenced, or the candidate asked for a review.', href: '/stage-decisions' });
    const kind = user.role === 'tech_champ' ? 'technical' : user.role === 'tdc' ? 'professional' : null;
    const toSign = kind ? list.filter((c) => c.signoffs && !c.signoffs[kind]).length : 0;
    if (toSign) items.push({ type: 'signoff', tone: 'info', title: `${toSign} candidate${toSign > 1 ? 's' : ''} in training without your ${kind} sign-off`, tkey: kind === 'technical' ? 'Candidates awaiting your technical sign-off: {n}' : 'Candidates awaiting your professional sign-off: {n}', vars: { n: toSign }, body: 'Work Ready needs both the technical and the professional sign-off.', bkey: 'Work Ready needs both the technical and the professional sign-off.', href: '/stage-decisions' });
    const stuck = list.filter((c) => c.overdue).length;
    if (stuck) items.push({ type: 'stuck', tone: 'warn', title: `${stuck} candidate${stuck > 1 ? 's are' : ' is'} past the expected time in their stage`, tkey: 'Candidates past their stage target: {n}', vars: { n: stuck }, body: 'Check whether they need support.', bkey: 'Check whether they need support.', href: ['tdc', 'tech_champ'].includes(user.role) ? '/coach' : user.role === 'admin' ? '/reports' : '/stage-decisions' });
    // Accessibility needs changed in the last 7 days (candidates this user can see).
    const ids = list.map((c) => c.id);
    const a11y = ids.length ? await db.all(`SELECT id, full_name FROM users WHERE id IN (${ids.map(() => '?').join(',')})
      AND accessibility_updated_at >= iso_shift('-7 days') AND accessibility <> '{}' ORDER BY accessibility_updated_at DESC`, ids) : [];
    for (const c of a11y) items.push({ type: 'accessibility', tone: 'info', title: `${c.full_name} updated their accessibility needs`, tkey: '{name} updated their accessibility needs', vars: { name: c.full_name }, body: 'Review and arrange accommodations.', bkey: 'Review and arrange accommodations.', href: `/candidates?id=${c.id}` });
    if (['tdc', 'tech_champ'].includes(user.role)) return items;
    const del = user.role === 'admin' ? await db.one("SELECT COUNT(*) n FROM deletion_requests WHERE status = 'open'") : { n: 0 };
    if (del.n) items.push({ type: 'privacy', tone: 'warn', title: `${del.n} account deletion request${del.n > 1 ? 's' : ''}`, tkey: 'Account deletion requests: {n}', vars: { n: del.n }, body: 'POPIA requests need a response.', bkey: 'POPIA requests need a response.', href: '/admin#privacy' });
  }

  if (user.role === 'candidate') {
    const last = await db.one(`SELECT d.to_stage, d.direction, ps.label, d.created_at FROM stage_decisions d JOIN programme_stages ps ON ps.key = d.to_stage
      WHERE d.candidate_id = ? AND d.direction <> 'initial' AND d.created_at >= iso_shift('-7 days') ORDER BY d.id DESC LIMIT 1`, user.id);
    if (last) items.push({ type: 'stage', tone: last.direction === 'forward' ? 'ok' : 'warn', title: `Your official stage is now ${last.label}`, tkey: 'Your official stage is now {stage}', vars: { stage: last.label }, body: 'Open your roadmap to see the decision.', bkey: 'Open your roadmap to see the decision.', href: '/dashboard#roadmap' });
    // Announcements for everyone or for this candidate's cohort (last 3 days). Never staff-only alerts.
    const news = await db.all(`SELECT p.id, p.body, a.full_name FROM feed_posts p LEFT JOIN users a ON a.id = p.author_id
      WHERE p.kind = 'announcement' AND p.created_at >= iso_shift('-3 days')
        AND (p.cohort IS NULL OR p.cohort = (SELECT cohort FROM candidate_profiles WHERE user_id = ?)) ORDER BY p.id DESC LIMIT 3`, user.id);
    for (const n of news) items.push({ type: 'announcement', tone: 'info', title: `Announcement from ${n.full_name || 'the programme team'}`, tkey: 'Announcement from {name}', vars: { name: n.full_name || 'the programme team' }, body: n.body.length > 140 ? `${n.body.slice(0, 140)}…` : n.body, href: '/feed' });
    const invites = await db.all("SELECT id, company FROM interview_requests WHERE candidate_id = ? AND status = 'pending'", user.id);
    for (const i of invites) items.push({ type: 'interview', tone: 'celebrate', title: `Interview request from ${i.company}`, tkey: 'Interview request from {company}', vars: { company: i.company }, body: 'Accept or decline on your dashboard.', bkey: 'Accept or decline on your dashboard.', href: '/dashboard#interviews' });
    const waiting = await db.all("SELECT id, reference, title FROM requests WHERE candidate_id = ? AND status = 'Waiting for Candidate'", user.id);
    for (const r of waiting) items.push({ type: 'action', tone: 'warn', title: `${r.reference} needs your reply`, tkey: '{ref} needs your reply', vars: { ref: r.reference }, body: r.title, href: `/request?id=${r.id}` });
    const resolved = await db.all("SELECT id, reference FROM requests WHERE candidate_id = ? AND status = 'Resolved'", user.id);
    for (const r of resolved) items.push({ type: 'info', tone: 'ok', title: `${r.reference} was resolved`, tkey: '{ref} was resolved', bkey: 'Please confirm the fix or reopen it.', vars: { ref: r.reference }, body: 'Please confirm the fix or reopen it.', href: `/request?id=${r.id}` });
  } else {
    const { n: unassigned } = await db.one("SELECT COUNT(*) n FROM requests WHERE assigned_to IS NULL AND status IN ('Open','Reopened')");
    if (unassigned) items.push({ type: 'queue', tone: 'info', title: `${unassigned} unassigned request${unassigned > 1 ? 's' : ''}`, tkey: 'Unassigned requests: {n}', bkey: 'New tickets are waiting in the queue.', vars: { n: unassigned }, body: 'New tickets are waiting in the queue.', href: '/requests?assigned=unassigned' });
    const { n: overdue } = await db.one("SELECT COUNT(*) n FROM requests WHERE assigned_to = ? AND status NOT IN ('Resolved','Closed') AND due_at < now_iso()", user.id);
    if (overdue) items.push({ type: 'overdue', tone: 'warn', title: `${overdue} of your cases ${overdue > 1 ? 'are' : 'is'} overdue`, tkey: 'Your overdue cases: {n}', bkey: 'Past the SLA due date.', vars: { n: overdue }, body: 'Past the SLA due date.', href: '/requests?assigned=me&overdue=true' });
    const replied = await db.all(`
      SELECT r.id, r.reference FROM requests r
      WHERE r.assigned_to = ? AND r.status = 'In Progress'
        AND (SELECT u.role FROM request_messages m JOIN users u ON u.id = m.author_id WHERE m.request_id = r.id ORDER BY m.id DESC LIMIT 1) = 'candidate'
    `, user.id);
    for (const r of replied) items.push({ type: 'reply', tone: 'info', title: `New candidate reply on ${r.reference}`, tkey: 'New candidate reply on {ref}', bkey: 'The candidate has responded.', vars: { ref: r.reference }, body: 'The candidate has responded.', href: `/request?id=${r.id}` });
  }
  return items;
}

module.exports = {
  generateTempPassword, createUser, setStaffStreams, nextEmployeeId, EMPLOYEE_ID_RE, getProfile, updateCandidateProfile,
  birthdays, birthdayInfo, notifications,
};
