'use strict';
/**
 * Seeds demo users, requests (driven through the real workflow pipeline so the
 * audit trail is genuine), roadmap evidence, stage decisions and the newer
 * features (review request, interview request, pending placement, linked CV).
 *   npm run db:seed    – seed if empty (also adds any missing demo accounts)
 *   npm run db:reset   – wipe the database and reseed
 *
 * Resetting a DATABASE_URL database (e.g. Neon) additionally requires
 * ALLOW_DB_RESET=true, so production data can't be wiped by accident.
 */
const fs = require('node:fs');
const bcrypt = require('bcryptjs');
const { databaseUrl, pgliteDir } = require('../config/env');

const PASSWORD = 'Capaciti@2026';

async function main() {
  if (process.argv.includes('--reset')) {
    if (databaseUrl) {
      if (process.env.ALLOW_DB_RESET !== 'true') {
        console.error('Refusing to reset a DATABASE_URL database. Set ALLOW_DB_RESET=true if you really mean it.');
        process.exit(1);
      }
      const pg = require('pg');
      const c = new pg.Client({ connectionString: databaseUrl, ssl: /localhost|127\.0\.0\.1/.test(databaseUrl) ? false : { rejectUnauthorized: false } });
      await c.connect();
      await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
      await c.end();
    } else if (fs.existsSync(pgliteDir)) {
      fs.rmSync(pgliteDir, { recursive: true, force: true });
    }
    console.log('Database cleared.');
  }

  const { initDb } = require('./connection');
  const db = await initDb();
  await seed(db);
  await db.close();
}

/**
 * Load the demo data into an empty database (no-op if there are users already).
 * Used by `npm run db:seed` / `db:reset` and by the production server on start.
 * Returns true if it seeded.
 */
async function seed(db) {
  const hash = bcrypt.hashSync(PASSWORD, 10);

  if ((await db.one('SELECT COUNT(*) n FROM users')).n > 0) {
    console.log('Database already has users — skipping seed. Use `npm run db:reset` to start fresh.');
    return false;
  }

  const { createRequest } = require('../modules/requests/requests.service');
  const wf = require('../modules/workflow/transition.service');
  const gamify = require('../modules/engage/gamification.service');

  /** DOB whose next birthday is `inDays` from today (so the birthday features always demo well). */
  function dobIn(inDays, year) {
    const d = new Date();
    d.setDate(d.getDate() + inDays);
    return `${year}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  async function addUser(name, email, role, dob, extra = {}) {
    const [first, ...rest] = name.split(' ');
    const id = await db.insert('INSERT INTO users (full_name, first_name, surname, email, password_hash, role, date_of_birth, gender, avatar_config, privacy_ack_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, now_iso())',
      name, first, rest.join(' '), email, hash, role, dob, extra.gender || 'prefer-not', extra.avatar ? JSON.stringify({ ...extra.avatar, custom: true }) : null);
    if (role === 'candidate') {
      await db.run('INSERT INTO candidate_profiles (user_id, cohort, stream, mentor, tech_champ, supervisor) VALUES (?, ?, ?, ?, ?, ?)',
        id, extra.cohort, extra.stream, extra.mentor, extra.techChamp, extra.supervisor);
    } else {
      await db.run('INSERT INTO staff_profiles (user_id, position, employee_id) VALUES (?, ?, ?)', id, extra.position, extra.employeeId);
    }
    return { id, role, fullName: name, firstName: first };
  }

  // CAPACITI team (demo). Staff dates of birth are not stored: real staff details stay private.
  const staff = (name, email, role, position) => addUser(name, email, role, null, { position, employeeId: role === 'host_company' ? null : nextEmployeeId() });
  let empSeq = 0;
  function nextEmployeeId() { empSeq += 1; return `CAP-EMP-${new Date().getFullYear()}-${String(empSeq).padStart(4, '0')}`; }
  const liyabona = await staff('Liyabona', 'liyabona@capaciti.org.za', 'tdc', 'Talent Development Coach (Supervisor)');
  const bradley = await staff('Bradley', 'bradley@capaciti.org.za', 'support', 'IT Support Coordinator');
  const eudene = await staff('Eudene', 'eudene@capaciti.org.za', 'support', 'LAN & Desktop Support (FIT Team)');
  const omphile = await staff('Omphile', 'omphile@capaciti.org.za', 'tech_champ', 'Software Lead Tech Champ & Tech Mentor');
  const tarryn = await staff('Tarryn', 'tarryn@capaciti.org.za', 'support', 'Scrum Master');
  const bianca = await staff('Bianca', 'bianca@capaciti.org.za', 'admin', 'Lead Talent Development Coach');
  const shadley = await staff('Shadley', 'shadley@capaciti.org.za', 'admin', 'Tech Delivery Manager & Tech Mentor');
  const ehrin = await staff('Ehrin', 'ehrin@capaciti.org.za', 'placement_specialist', 'Placement Specialist');
  // A host company hiring contact (external partner: no CAPACITI employee ID).
  const thandi = await staff('Thandi Khumalo', 'thandi@ubuntuanalytics.co.za', 'host_company', 'Talent Acquisition Lead');
  await db.run('INSERT INTO host_profiles (user_id, company) VALUES (?, ?)', thandi.id, 'Ubuntu Analytics');
  await db.run("UPDATE users SET approval_status = 'approved', approved_at = now_iso() WHERE id = ?", thandi.id);
  await db.run("INSERT INTO employee_id_counters (year, last_value) VALUES (?, ?) ON CONFLICT (year) DO UPDATE SET last_value = GREATEST(employee_id_counters.last_value, EXCLUDED.last_value)", new Date().getFullYear(), empSeq);
  // Liyabona (Talent Development Coach) and Omphile (Tech Champ) cover these streams:
  // professional and technical sign-offs, and stage approvals.
  for (const stream of ['Software Development', 'Data Science & Analytics', 'Cybersecurity']) {
    await db.run('INSERT INTO staff_streams (user_id, stream) VALUES (?, ?)', liyabona.id, stream);
    await db.run('INSERT INTO staff_streams (user_id, stream) VALUES (?, ?)', omphile.id, stream);
  }
  const fac = liyabona;
  const admin = bianca;

  const team = { supervisor: 'Liyabona', techChamp: 'Omphile', mentor: 'Shadley' };
  const c1 = await addUser('Rebecca Adams', 'rebecca.adams@capaciti.org.za', 'candidate', dobIn(9, 2001), { cohort: '2026 Cohort 1 · Cape Town', stream: 'Software Development', ...team });
  const c2 = await addUser('Sipho Ndlovu', 'sipho.ndlovu@capaciti.org.za', 'candidate', dobIn(0, 2002), { cohort: '2026 Cohort 1 · Johannesburg', stream: 'Data Science & Analytics', ...team, gender: 'male', avatar: { v: 2, art: 'classic', look: 'tactical', skin: '614335', hair: 'shortFlat', hairColor: '2c1b18', hatColor: '4b5320', facialHair: 'beardLight', clothing: 'hoodie', clothesColor: '4b5320', graphic: 'skullOutline', accessory: 'wayfarers', accessoryColor: '151613', bg: 'camo' } });
  const c3 = await addUser('Zanele Mthembu', 'zanele.mthembu@capaciti.org.za', 'candidate', dobIn(40, 2000), { cohort: '2026 Cohort 1 · Cape Town', stream: 'Cloud Engineering', supervisor: 'Bianca', techChamp: 'Eudene', mentor: 'Shadley', gender: 'female', avatar: { v: 2, art: 'classic', look: 'doll', skin: 'ae5d29', hair: 'dreads02', hairColor: '2c1b18', hatColor: '1d2951', facialHair: 'none', clothing: 'shirtScoopNeck', clothesColor: 'ec4899', graphic: 'diamond', accessory: 'wayfarers', accessoryColor: 'f1d1d1', bg: 'sunset' } });
  const c4 = await addUser('Kagiso Molefe', 'kagiso.molefe@capaciti.org.za', 'candidate', dobIn(4, 2003), { cohort: '2026 Cohort 2 · Remote', stream: 'Cybersecurity', supervisor: 'Liyabona', techChamp: 'Bradley', mentor: 'Bianca', gender: 'male' });
  const c5 = await addUser('Amahle Zulu', 'amahle.zulu@capaciti.org.za', 'candidate', '2001-11-30', { cohort: '2026 Cohort 2 · Cape Town', stream: 'UX/UI Design', supervisor: 'Bianca', techChamp: 'Omphile', mentor: 'Shadley', gender: 'female', avatar: { v: 2, art: 'classic', look: 'runway', skin: '614335', hair: 'fro', hairColor: '2c1b18', hatColor: '1d2951', facialHair: 'none', clothing: 'blazerAndShirt', clothesColor: 'f25251', graphic: 'diamond', accessory: 'round', accessoryColor: 'd4af37', bg: 'night' } });

  // Realistic join dates for the demo candidates (stage decisions below are backdated too).
  for (const [c, d] of [[c1, 140], [c2, 120], [c3, 170], [c4, 45], [c5, 25]]) await db.run("UPDATE users SET created_at = iso_shift('-' || ? || ' days') WHERE id = ?", d, c.id);

  const cat = Object.fromEntries((await db.all('SELECT id, name FROM categories')).map((c) => [c.name, c.id]));

  async function make(candidate, category, priority, title, description, hoursAgo, steps = []) {
    const r = await createRequest(db, { actor: candidate, title, description, categoryId: cat[category], priority });
    await db.run(`UPDATE requests SET created_at = iso_shift('-' || ? || ' hours'),
      due_at = iso_add(iso_shift('-' || ? || ' hours'), (SELECT hours FROM priority_sla p WHERE p.priority = requests.priority) || ' hours')
      WHERE id = ?`, hoursAgo, hoursAgo, r.id);
    for (const s of steps) {
      if (s.assign) await wf.assignRequest(db, r.id, { assigneeId: s.assign.id, actor: s.by, note: s.note });
      else if (s.msg) await wf.addMessage(db, r.id, { actor: s.by, body: s.msg, isInternal: s.internal, notify: false });
      else await wf.transitionStatus(db, r.id, { toStatus: s.to, actor: s.by, note: s.note, message: s.message, resolution: s.resolution, notify: false });
    }
    return r;
  }

  await make(c1, 'Connectivity', 'High', 'Mobile data not loading for online classes',
    'Since Monday my data bundle has not been working and I cannot join the live sessions on Teams.', 30, [
      { assign: bradley, by: bradley, note: 'Taking this one — likely an APN issue.' },
      { to: 'In Progress', by: bradley },
      { to: 'Waiting for Candidate', by: bradley, message: 'Please send a screenshot of your APN settings and your SIM network provider.' },
    ]);
  await make(c1, 'Learning platform access', 'Medium', 'Cannot log in to the learning platform',
    'I get an "account locked" error when I try to sign in to the learning platform.', 100, [
      { assign: eudene, by: bianca },
      { to: 'In Progress', by: eudene },
      { to: 'Resolved', by: eudene, resolution: 'Account unlocked and password reset link sent.', message: 'Your account is unlocked — please check your email.' },
      { to: 'Closed', by: c1 },
    ]);
  await make(c1, 'Career support', 'Low', 'Feedback on my CV draft',
    'Could someone review my CV before the work-readiness workshop next week?', 4);
  await make(c2, 'Attendance', 'Urgent', 'Attendance marked absent while on approved leave',
    'I was on approved family responsibility leave on 3 and 4 November but am showing as absent.', 10, [
      { assign: tarryn, by: tarryn },
      { to: 'In Progress', by: tarryn, note: 'Checking the leave register with Liyabona.' },
    ]);
  await make(c2, 'Assessments', 'High', 'Request re-assessment for Module 4',
    'My Module 4 assessment submission failed to upload before the deadline due to load-shedding.', 60);
  await make(c2, 'Technical support', 'Medium', 'Laptop keyboard not working',
    'Several keys on my CAPACITI-issued laptop have stopped working.', 200, [
      { assign: eudene, by: eudene },
      { to: 'In Progress', by: eudene },
      { to: 'Resolved', by: eudene, resolution: 'Device swapped at the Cape Town office.' },
      { to: 'Reopened', by: c2, message: 'The replacement laptop has the same problem.' },
    ]);
  await make(c3, 'Administration', 'Low', 'Stipend payment date query',
    'When will the November stipend be paid? I need to plan my transport costs.', 150, [
      { assign: bianca, by: bianca },
      { to: 'In Progress', by: bianca },
      { to: 'Resolved', by: bianca, resolution: 'Confirmed stipend payment date of 25 November.' },
    ]);
  await make(c3, 'Well-being referral', 'High', 'Would like to speak to a counsellor',
    'I have been feeling overwhelmed and would like to be referred to a counsellor.', 80, [
      { assign: bianca, by: bianca },
      { to: 'In Progress', by: bianca, note: 'Confidential — referral submitted to wellness partner.' },
    ]);
  await make(c3, 'Course content', 'Medium', 'Clarification on capstone brief',
    'The capstone brief mentions an API integration — is a public API acceptable?', 2, [
      { assign: tarryn, by: tarryn, note: 'Curriculum question: confirming with Omphile (Tech Champ).' },
    ]);

  // Roadmap evidence (exit criteria) ------------------------------------------------
  const reqs = await db.all('SELECT mr.id, m.sort_order AS m, mr.sort_order AS r FROM milestone_requirements mr JOIN milestones m ON m.id = mr.milestone_id ORDER BY m.sort_order, mr.sort_order');
  async function progress(candidate, upToMilestone, partialCount, startDaysAgo) {
    let day = startDaysAgo;
    for (const r of reqs) {
      if (r.m < upToMilestone || (r.m === upToMilestone && r.r <= partialCount)) {
        await db.run("INSERT INTO candidate_requirement_progress (candidate_id, requirement_id, completed_at, verified_by) VALUES (?, ?, iso_shift('-' || ? || ' days'), ?)", candidate.id, r.id, day, liyabona.id);
        day = Math.max(1, day - 6);
      }
    }
  }
  await progress(c1, 2, 2, 120); // In Training, 2/4 exit criteria evidenced
  await progress(c2, 3, 3, 110); // Work Ready, 3/5
  await progress(c3, 4, 1, 150); // Placed, first day done
  await progress(c4, 1, 8, 40);  // Enrolled with every exit criterion evidenced: ready for a stage review
  await progress(c5, 1, 3, 20);  // Enrolled, 3/8

  // Official stage decisions, through the same database triggers as live decisions,
  // backdated for a realistic trail.
  async function decide(candidate, to, actor, reason, daysAgo, override = 0) {
    const from = (await db.one('SELECT stage FROM candidate_stages WHERE candidate_id = ?', candidate.id))?.stage || 'enrolled';
    await db.tx(async (t) => {
      await t.run("INSERT INTO stage_decisions (candidate_id, from_stage, to_stage, direction, decided_by, reason, is_override, created_at) VALUES (?, ?, ?, 'forward', ?, ?, ?, iso_shift('-' || ? || ' days'))",
        candidate.id, from, to, actor.id, reason, override, daysAgo);
      const { changes } = await t.run("UPDATE candidate_stages SET stage = ?, updated_at = iso_shift('-' || ? || ' days') WHERE candidate_id = ?", to, daysAgo, candidate.id);
      if (!changes) await t.run("INSERT INTO candidate_stages (candidate_id, stage, updated_at) VALUES (?, ?, iso_shift('-' || ? || ' days'))", candidate.id, to, daysAgo);
    });
  }
  await decide(c1, 'training', fac, 'Onboarding complete: contract signed, laptop and platform access confirmed, orientation attended.', 70);
  await decide(c2, 'training', fac, 'All enrolment documents verified and orientation attended.', 90);
  // Work Ready sign-offs (technical: Tech Champ; professional: TDC), backdated.
  const signoff = (candidate, kind, by, note, daysAgo) => db.run("INSERT INTO stage_signoffs (candidate_id, kind, signed_by, note, created_at) VALUES (?, ?, ?, ?, iso_shift('-' || ? || ' days'))", candidate.id, kind, by.id, note, daysAgo);
  await signoff(c2, 'technical', omphile, 'Capstone dashboard reviewed: clean SQL and a clear Python analysis.', 28);
  await signoff(c2, 'professional', liyabona, 'Interview-ready: CV approved, mock interview passed, 92% attendance.', 27);
  await decide(c2, 'work_ready', fac, 'Both sign-offs given. Passed every assessment with 92% attendance; capstone dashboard submitted.', 25);
  await signoff(c1, 'technical', omphile, 'Core modules complete and the portal prototype passes review.', 2);
  await decide(c3, 'training', shadley, 'Enrolment checklist complete.', 130);
  // Cloud Engineering has no Tech Champ or TDC assigned yet, so an admin used the logged emergency override.
  await decide(c3, 'work_ready', shadley, '[Emergency override of sign-offs] Cloud Engineering had no Tech Champ or TDC assigned; capstone deployed and all assessments passed.', 70, 1);
  await decide(c3, 'placed', ehrin, 'Placed: Cloud Support Intern at Cape Cloud Co. Internship agreement signed.', 12);
  await db.run("INSERT INTO placements (candidate_id, specialist_id, company, role_title, start_date, note, status, handled_by, handled_at, created_at) VALUES (?, ?, 'Cape Cloud Co', 'Cloud Support Intern', ?, 'Internship agreement signed.', 'confirmed', ?, iso_shift('-12 days'), iso_shift('-12 days'))",
    c3.id, ehrin.id, new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10), ehrin.id);

  // Profiles visible to employers (host companies see Work Ready ones only) --------------------------------------
  const savePortfolio = (id, headline, summary, skills) => db.run('INSERT INTO candidate_portfolios (candidate_id, is_published, headline, summary, skills) VALUES (?, 1, ?, ?, ?)', id, headline, summary, JSON.stringify(skills));
  await savePortfolio(c1.id, 'Software developer in training', 'Building accessible web applications and learning through practical projects.', ['JavaScript', 'HTML', 'CSS', 'Accessibility']);
  await savePortfolio(c2.id, 'Work-ready data analyst', 'Turns real-world questions into clear, useful data insights.', ['Python', 'SQL', 'Data visualisation']);
  await savePortfolio(c3.id, 'Cloud engineering graduate', 'Designs and deploys reliable cloud infrastructure and services.', ['AWS', 'Linux', 'Docker', 'Networking']);
  const addProject = (id, title, description) => db.run('INSERT INTO portfolio_items (candidate_id, title, description) VALUES (?, ?, ?)', id, title, description);
  await addProject(c1.id, 'Accessible support portal', 'A responsive portal prototype with keyboard-friendly forms and clear status updates.');
  await addProject(c2.id, 'Cohort attendance analysis', 'A data analysis project exploring attendance patterns and practical interventions.');
  await addProject(c3.id, 'Cloud deployment project', 'A containerised web service deployed with monitoring and a documented release workflow.');

  // A CV document for Sipho, linked as evidence for "CV reviewed and approved".
  const portfolio = require('../modules/portfolio/portfolio.service');
  const cv = await portfolio.saveGenerated(db, c2.id, {
    title: 'Sipho Ndlovu CV', ext: 'txt', mime: 'text/plain; charset=utf-8', source: 'upload',
    buf: Buffer.from('SIPHO NDLOVU\nJohannesburg · sipho.ndlovu@capaciti.org.za\n\nPROFILE\nData analyst in the CAPACITI Data Science & Analytics stream.\n\nSKILLS\n- Python, SQL, data visualisation\n\nPROJECTS\n- Cohort attendance analysis: explored attendance patterns and suggested practical interventions.\n', 'utf8'),
  });
  const cvReq = await db.one("SELECT mr.id FROM milestone_requirements mr JOIN milestones m ON m.id = mr.milestone_id WHERE m.key = 'work_ready' AND mr.sort_order = 1");
  await db.run('UPDATE candidate_requirement_progress SET file_id = ? WHERE candidate_id = ? AND requirement_id = ?', cv.id, c2.id, cvReq.id);

  // Newer workflows: a review request, interviews, and host-company shortlist and feedback.
  await db.run("INSERT INTO review_requests (candidate_id, stage, note, created_at) VALUES (?, 'training', ?, iso_shift('-1 days'))", c1.id, 'I think I have finished my core modules. Could you check my evidence?');
  await db.run("INSERT INTO interview_requests (specialist_id, candidate_id, company, role_title, message, proposed_at, mode, created_at) VALUES (?, ?, 'Ubuntu Analytics', 'Junior Data Analyst', 'We liked your attendance analysis project and would love to chat.', ?, 'online', iso_shift('-2 hours'))",
    ehrin.id, c2.id, new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) + 'T10:00');
  await db.run("INSERT INTO interview_requests (specialist_id, candidate_id, company, role_title, message, mode, status, candidate_note, responded_at, created_at) VALUES (?, ?, 'Cape Cloud Co', 'Cloud Support Intern', 'Your deployment project stood out.', 'in-person', 'accepted', 'Thank you, I look forward to it!', iso_shift('-10 days'), iso_shift('-14 days'))",
    ehrin.id, c3.id);
  await db.run("INSERT INTO shortlists (owner_id, candidate_id, note) VALUES (?, ?, 'Strong SQL. Ask Ehrin to set up a second interview.')", thandi.id, c2.id);
  await db.run("INSERT INTO host_feedback (host_id, candidate_id, rating, feedback, created_at) VALUES (?, ?, 4, 'Impressive attendance analysis project. We would like to see more experience with dashboards in Power BI.', iso_shift('-3 hours'))", thandi.id, c2.id);
  await db.run("INSERT INTO shortlists (owner_id, candidate_id, note) VALUES (?, ?, 'Pitch to Ubuntu Analytics and Cape Cloud Co.')", ehrin.id, c2.id);

  // ---- Presentation scorecards (weekly rubric), through the same triggers as live scoring ----
  async function scorecard(cand, by, track, week, { milestone = null, type = 'sprint_demo', label = '', scores, notes = {}, overall = '', shared = false, evidence = [], daysAgo = 0 }) {
    await db.run(`INSERT INTO presentation_scorecards (candidate_id, evaluator_id, evaluator_role, track, week_number, milestone_key, presentation_type,
        presentation_label, scores_json, evidence_json, notes_visible, created_at, updated_at)
      VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, iso_shift('-' || ? || ' days'), iso_shift('-' || ? || ' days'))`,
    cand.id, by.id, track, week, milestone, type, label, JSON.stringify({ scores, notes, overall }), JSON.stringify(evidence), shared ? 1 : 0, daysAgo, daysAgo);
  }
  const cmScores = [[3, 2], [4, 3], [4, 3], [5, 4], [5, 4]];
  const ttScores = [[2, 3, 3, 2], [3, 3, 3, 3], [3, 4, 3, 3], [4, 4, 4, 4], [4, 5, 4, 4]];
  for (let w = 1; w <= 5; w += 1) {
    const [attendance, communication] = cmScores[w - 1];
    const [accountability, creativity_ownership, project_delivery, tech] = ttScores[w - 1];
    const ms = w === 4 ? 'programme_m1' : 'programme_sprint';
    const type = w === 4 ? 'progress_review' : 'sprint_demo';
    await scorecard(c1, liyabona, 'programme', w, { milestone: ms, type, label: `Sprint ${w} demo`, scores: { attendance, communication }, overall: w === 5 ? 'Great energy in the Q&A this week.' : '', shared: w === 5, daysAgo: 60 - w * 7 });
    await scorecard(c1, omphile, 'programme', w, { milestone: ms, type, label: `Sprint ${w} demo`, scores: { accountability, creativity_ownership, project_delivery, tech },
      notes: w === 5 ? { creativity_ownership: 'Added keyboard shortcuts beyond the brief.' } : {}, overall: w === 5 ? 'Strong sprint. Next: write tests for the form validation.' : '', shared: w >= 4,
      evidence: [{ kind: 'github', url: 'https://github.com/capaciti-demo/accessible-support-portal' }, ...(w >= 4 ? [{ kind: 'demo', url: 'https://accessible-portal.example.com' }] : [])], daysAgo: 60 - w * 7 });
  }
  // Week 6: the Tech Champ has scored; the TDC's section is still pending.
  await scorecard(c1, omphile, 'programme', 6, { milestone: 'programme_sprint', label: 'Sprint 6 demo', scores: { accountability: 4, creativity_ownership: 4, project_delivery: 3, tech: 4 }, evidence: [{ kind: 'github', url: 'https://github.com/capaciti-demo/accessible-support-portal' }], daysAgo: 2 });
  for (let w = 1; w <= 4; w += 1) {
    await scorecard(c2, liyabona, 'programme', w, { label: `Sprint ${w} review`, scores: { attendance: 5, communication: 3 + (w > 2 ? 1 : 0) }, daysAgo: 100 - w * 7 });
    await scorecard(c2, omphile, 'programme', w, { label: `Sprint ${w} review`, type: w === 3 ? 'technical_walkthrough' : 'sprint_demo', scores: { accountability: 4, creativity_ownership: 3 + (w > 1 ? 1 : 0), project_delivery: 4, tech: 4 + (w > 3 ? 1 : 0) }, evidence: [{ kind: 'github', url: 'https://github.com/capaciti-demo/attendance-analysis' }], daysAgo: 100 - w * 7 });
  }
  // Kagiso: the 1-Month AI Bootcamp sprint weeks (Tech Team scored by Omphile, Candidate Manager by Liyabona).
  const bootcamp = [
    [1, { accountability: 3, creativity_ownership: 3, project_delivery: 3, tech: 3 }, [{ kind: 'github', url: 'https://github.com/capaciti-demo/kagiso-chatbot' }]],
    [2, { accountability: 3, creativity_ownership: 4, project_delivery: 3, tech: 4 }, [{ kind: 'github', url: 'https://github.com/capaciti-demo/kagiso-prompts' }]],
    [3, { accountability: 4, creativity_ownership: 4, project_delivery: 4, tech: 4 }, [{ kind: 'github', url: 'https://github.com/capaciti-demo/kagiso-sentiment' }, { kind: 'documentation', url: 'https://kagiso-sentiment.example.com/report' }]],
  ];
  for (const [w, scores, evidence] of bootcamp) {
    const type = w === 3 ? 'technical_walkthrough' : 'sprint_demo';
    await scorecard(c4, omphile, 'bootcamp', w, { milestone: `bootcamp_w${w}`, type, scores, evidence, shared: true, overall: w === 3 ? 'Clear walkthrough of the sentiment model. Add a confusion matrix next time.' : '', daysAgo: 30 - w * 7 });
    await scorecard(c4, liyabona, 'bootcamp', w, { milestone: `bootcamp_w${w}`, type, scores: { attendance: 5, communication: 3 + (w > 1 ? 1 : 0) }, daysAgo: 30 - w * 7 });
  }
  // Amahle (UX/UI Design has no Tech Champ yet): Shadley scores both groups as Tech Delivery Manager.
  await scorecard(c5, shadley, 'bootcamp', 1, { milestone: 'bootcamp_w1', label: 'AI chatbot prototype', scores: { attendance: 4, communication: 4, accountability: 4, creativity_ownership: 5, project_delivery: 4, tech: 3 },
    evidence: [{ kind: 'github', url: 'https://github.com/capaciti-demo/amahle-chatbot' }, { kind: 'portfolio', url: 'https://amahle.example.com' }], shared: true, overall: 'Lovely conversational design. Tighten the API error handling.', daysAgo: 6 });

  // ---- Engagement: XP, badges, ratings, feed -----------------------------------------
  for (const row of await db.all('SELECT candidate_id, requirement_id FROM candidate_requirement_progress')) await gamify.award(db, row.candidate_id, 'requirement', row.requirement_id);
  for (const d of await db.all("SELECT candidate_id, to_stage FROM stage_decisions WHERE direction = 'forward'")) await gamify.award(db, d.candidate_id, 'milestone', d.to_stage);
  for (const r of await db.all('SELECT id, candidate_id FROM requests')) await gamify.award(db, r.candidate_id, 'request_created', r.id);
  for (const r of await db.all("SELECT id, candidate_id FROM requests WHERE status = 'Closed'")) await gamify.award(db, r.candidate_id, 'request_closed', r.id);
  for (const r of await db.all('SELECT id, assigned_to FROM requests WHERE resolved_at IS NOT NULL AND assigned_to IS NOT NULL')) await gamify.award(db, r.assigned_to, 'resolved', r.id);
  for (const u of await db.all('SELECT id FROM users WHERE avatar_config IS NOT NULL')) await gamify.award(db, u.id, 'avatar');

  const closed = await db.all("SELECT id, candidate_id FROM requests WHERE status IN ('Resolved','Closed') ORDER BY id");
  const ratings = [[5, 'Eudene sorted my login within an hour. Brilliant support!'], [4, 'Quick turnaround on the stipend date, thank you.'], [3, null]];
  for (const [i, r] of closed.entries()) {
    if (!ratings[i]) continue;
    await db.run('INSERT INTO request_ratings (request_id, candidate_id, rating, comment) VALUES (?, ?, ?, ?)', r.id, r.candidate_id, ratings[i][0], ratings[i][1]);
    await gamify.award(db, r.candidate_id, 'rating', r.id);
  }

  await db.run("INSERT INTO feed_posts (kind, author_id, cohort, body, created_at) VALUES ('announcement', ?, NULL, ?, iso_shift('-2 days'))",
    admin.id, 'Welcome to the CAPACITI Journey Tracker! Meet Cammy, your assistant in the corner. She can walk you through everything.');
  await db.run("INSERT INTO feed_posts (kind, author_id, cohort, body, created_at) VALUES ('announcement', ?, ?, ?, iso_shift('-5 hours'))",
    tarryn.id, '2026 Cohort 1 · Cape Town', 'Reminder: capstone project check-ins are this Thursday at 10:00 in the Woodstock lab. Bring your progress board.');
  await gamify.award(db, tarryn.id, 'announcement');

  console.log('Seed complete.\n');
  console.table([
    { name: 'Rebecca Adams', role: 'candidate', email: 'rebecca.adams@capaciti.org.za' },
    { name: 'Liyabona', role: 'tdc', title: 'Talent Development Coach (Supervisor)', email: 'liyabona@capaciti.org.za' },
    { name: 'Bradley', role: 'support', title: 'IT Support Coordinator', email: 'bradley@capaciti.org.za' },
    { name: 'Eudene', role: 'support', title: 'LAN & Desktop Support (FIT Team)', email: 'eudene@capaciti.org.za' },
    { name: 'Omphile', role: 'tech_champ', title: 'Software Lead Tech Champ & Tech Mentor', email: 'omphile@capaciti.org.za' },
    { name: 'Tarryn', role: 'support', title: 'Scrum Master', email: 'tarryn@capaciti.org.za' },
    { name: 'Bianca', role: 'admin', title: 'Lead Talent Development Coach', email: 'bianca@capaciti.org.za' },
    { name: 'Shadley', role: 'admin', title: 'Tech Delivery Manager & Tech Mentor', email: 'shadley@capaciti.org.za' },
    { name: 'Ehrin', role: 'placement_specialist', title: 'Placement Specialist', email: 'ehrin@capaciti.org.za' },
    { name: 'Thandi Khumalo', role: 'host_company', title: 'Talent Acquisition Lead, Ubuntu Analytics', email: 'thandi@ubuntuanalytics.co.za' },
  ]);
  console.log(`All demo passwords: ${PASSWORD}`);
  void c5; void c4;
  return true;
}

/**
 * The documented demo team (CAPACITI Journey Tracker roles). In demo mode the server
 * syncs an existing database to it on start, so a database seeded by an older version
 * shows the current people and roles (not old demo accounts).
 */
const DEMO_STREAMS = ['Software Development', 'Data Science & Analytics', 'Cybersecurity'];
const DEMO_TEAM = [
  { name: 'Liyabona', email: 'liyabona@capaciti.org.za', role: 'tdc', position: 'Talent Development Coach (Supervisor)', streams: DEMO_STREAMS },
  { name: 'Bradley', email: 'bradley@capaciti.org.za', role: 'support', position: 'IT Support Coordinator' },
  { name: 'Eudene', email: 'eudene@capaciti.org.za', role: 'support', position: 'LAN & Desktop Support (FIT Team)' },
  { name: 'Omphile', email: 'omphile@capaciti.org.za', role: 'tech_champ', position: 'Software Lead Tech Champ & Tech Mentor', streams: DEMO_STREAMS },
  { name: 'Tarryn', email: 'tarryn@capaciti.org.za', role: 'support', position: 'Scrum Master' },
  { name: 'Bianca', email: 'bianca@capaciti.org.za', role: 'admin', position: 'Lead Talent Development Coach' },
  { name: 'Shadley', email: 'shadley@capaciti.org.za', role: 'admin', position: 'Tech Delivery Manager & Tech Mentor' },
  { name: 'Ehrin', email: 'ehrin@capaciti.org.za', role: 'placement_specialist', position: 'Placement Specialist' },
  { name: 'Thandi Khumalo', email: 'thandi@ubuntuanalytics.co.za', role: 'host_company', position: 'Talent Acquisition Lead', company: 'Ubuntu Analytics' },
];
/** Demo candidate addresses from earlier versions, renamed to CAPACITI addresses by the sync. */
const RENAMED_DEMO_EMAILS = [
  ['rebecca@capaciti.org.za', 'rebecca.adams@capaciti.org.za'],
  ['sipho@example.com', 'sipho.ndlovu@capaciti.org.za'],
  ['zanele@example.com', 'zanele.mthembu@capaciti.org.za'],
  ['kagiso@example.com', 'kagiso.molefe@capaciti.org.za'],
  ['amahle@example.com', 'amahle.zulu@capaciti.org.za'],
];
/** Demo accounts from earlier versions; deactivated by the sync (their history is kept). */
const RETIRED_DEMO_EMAILS = ['admin@capaciti.org.za', 'aisha@capaciti.org.za', 'facilitator@capaciti.org.za', 'recruiter@capaciti.org.za', 'thabo@capaciti.org.za', 'lerato@example.com'];

async function syncDemoTeam(db) {
  const changes = [];
  const hash = bcrypt.hashSync(PASSWORD, 10);
  const { nextEmployeeId } = require('../modules/people/people.service');
  await db.tx(async (t) => {
    // Older demo databases used other candidate addresses (example.com, first name only).
    for (const [oldEmail, newEmail] of RENAMED_DEMO_EMAILS) {
      if (await t.one('SELECT 1 FROM users WHERE email = ?', newEmail)) continue;
      const { changes: n } = await t.run('UPDATE users SET email = ? WHERE email = ?', newEmail, oldEmail);
      if (n) changes.push(`${oldEmail} -> ${newEmail}`);
    }
    for (const m of DEMO_TEAM) {
      let u = await t.one('SELECT id, role, is_active FROM users WHERE email = ?', m.email);
      if (!u) {
        const [first, ...rest] = m.name.split(' ');
        const id = await t.insert('INSERT INTO users (full_name, first_name, surname, email, password_hash, role, privacy_ack_at) VALUES (?, ?, ?, ?, ?, ?, now_iso())',
          m.name, first, rest.join(' '), m.email, hash, m.role);
        await t.run('INSERT INTO staff_profiles (user_id, position, employee_id) VALUES (?, ?, ?)', id, m.position, m.role === 'host_company' ? null : await nextEmployeeId(t));
        u = { id, role: m.role, is_active: 1 };
        changes.push(`added ${m.name} (${m.role})`);
      }
      if (u.role !== m.role) {
        await t.run('UPDATE users SET role = ? WHERE id = ?', m.role, u.id);
        changes.push(`${m.name}: ${u.role} -> ${m.role}`);
      }
      if (!u.is_active) { await t.run('UPDATE users SET is_active = 1 WHERE id = ?', u.id); changes.push(`reactivated ${m.name}`); }
      await t.run('UPDATE staff_profiles SET position = ? WHERE user_id = ?', m.position, u.id);
      for (const st of m.streams || []) await t.run('INSERT INTO staff_streams (user_id, stream) VALUES (?, ?) ON CONFLICT DO NOTHING', u.id, st);
      if (m.company) await t.run('INSERT INTO host_profiles (user_id, company) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET company = EXCLUDED.company', u.id, m.company);
      await t.run('UPDATE users SET email_verified_at = COALESCE(email_verified_at, now_iso()) WHERE id = ?', u.id);
      if (m.role === 'host_company') await t.run("UPDATE users SET approval_status = 'approved', approved_at = COALESCE(approved_at, now_iso()) WHERE id = ? AND approval_status IS DISTINCT FROM 'approved'", u.id);
    }
    if (!await t.one('SELECT 1 FROM users WHERE email = ?', 'rebecca.adams@capaciti.org.za')) {
      const id = await t.insert("INSERT INTO users (full_name, first_name, surname, email, password_hash, role, privacy_ack_at) VALUES ('Rebecca Adams', 'Rebecca', 'Adams', 'rebecca.adams@capaciti.org.za', ?, 'candidate', now_iso())", hash);
      await t.run("INSERT INTO candidate_profiles (user_id, cohort, stream, mentor, tech_champ, supervisor) VALUES (?, '2026 Cohort 1 · Cape Town', 'Software Development', 'Shadley', 'Omphile', 'Liyabona')", id);
      changes.push('added Rebecca Adams (candidate)');
    }
    const retired = await t.all(`SELECT full_name FROM users WHERE is_active = 1 AND email IN (${RETIRED_DEMO_EMAILS.map(() => '?').join(',')})`, RETIRED_DEMO_EMAILS);
    if (retired.length) {
      await t.run(`UPDATE users SET is_active = 0 WHERE email IN (${RETIRED_DEMO_EMAILS.map(() => '?').join(',')})`, RETIRED_DEMO_EMAILS);
      changes.push(`retired old demo accounts: ${retired.map((r) => r.full_name).join(', ')}`);
    }
  });
  // Open tickets assigned to anyone who is no longer support/admin go to Tarryn (audited).
  const wf = require('../modules/workflow/transition.service');
  const tarryn = await db.one("SELECT id, role, full_name AS \"fullName\" FROM users WHERE email = 'tarryn@capaciti.org.za'");
  const orphaned = await db.all(`SELECT r.id FROM requests r JOIN users u ON u.id = r.assigned_to
    WHERE r.status NOT IN ('Resolved', 'Closed') AND (u.role NOT IN ('support', 'admin') OR u.is_active = 0)`);
  for (const r of orphaned) {
    try {
      await wf.assignRequest(db, r.id, { assigneeId: tarryn.id, actor: tarryn, note: 'Reassigned: the previous assignee is no longer on the support team.' });
      changes.push(`reassigned request ${r.id} to Tarryn`);
    } catch (err) { console.warn(`[demo sync] could not reassign request ${r.id}: ${err.message}`); }
  }
  if (changes.length) console.log(`[demo sync] ${changes.join('; ')}`);
  return changes;
}

module.exports = { seed, syncDemoTeam, DEMO_TEAM, RETIRED_DEMO_EMAILS, RENAMED_DEMO_EMAILS };

if (require.main === module) main().catch((err) => { console.error(err); process.exit(1); });
