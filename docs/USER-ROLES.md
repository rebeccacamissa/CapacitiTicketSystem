# User roles

The CAPACITI Journey Tracker has seven roles, aligned with the Dev Nova research document *CAPACITI Journey Tracker*. Each role is checked **on the server** on every request: the route guard `authorize(...)`, ownership and scope checks in the services, and the database triggers. Hiding a button in the interface is never the only protection.

| Role (internal name) | Who | Home page | Demo account |
|---|---|---|---|
| **Candidate** (`candidate`) | A learner on a CAPACITI programme. Self-registers. | `/dashboard` | Rebecca Adams `rebecca.adams@capaciti.org.za` |
| **Talent Development Coach** (`tdc`) | Owns candidates' professional development for one or more streams. | `/coach` | Liyabona `liyabona@capaciti.org.za` |
| **Tech Champ** (`tech_champ`) | Owns candidates' technical readiness for one or more streams. | `/coach` | Omphile `omphile@capaciti.org.za` |
| **Support / Manager** (`support`) | IT and programme support staff. Works the ticket queue. | `/insights` | Bradley `bradley@capaciti.org.za` (also Eudene, Tarryn) |
| **Administrator** (`admin`) | Operations leads who run the platform. | `/admin` | Bianca `bianca@capaciti.org.za` (also Shadley) |
| **Placement Specialist** (`placement_specialist`) | Works the cross-cohort Work Ready pool, arranges interviews and records placements. | `/talent` | Ehrin `ehrin@capaciti.org.za` |
| **Host Company** (`host_company`) | An external hiring partner. Read-only access to Work Ready candidates who chose to be visible. | `/talent` | Thandi Khumalo, Ubuntu Analytics `thandi@ubuntuanalytics.co.za` |

All demo passwords are `Capaciti@2026`. When demo mode is on, the **Preview as** switcher in the top bar and the one-click buttons on the sign-in page switch roles instantly.

Staff accounts are created by an administrator with a temporary password that must be changed at first sign-in. TDCs and Tech Champs are assigned to **streams**; they only see candidates in those streams. Host company users are linked to a company name and get no CAPACITI employee ID.

## Email addresses and sign-up

- **Candidates and all CAPACITI staff** (TDC, Tech Champ, Support / Manager, Administrator, Placement Specialist) must use a **CAPACITI address** (`name.surname@capaciti.org.za`). Other addresses are refused at sign-up, when an admin creates or re-roles an account, and at sign-in.
- **Candidates** can sign themselves up; they must **click the emailed link** to confirm the address before their first sign-in.
- **Recruitment / host companies** request access at `/register-company` with their **company work email**. Personal providers (Gmail, Yahoo, Outlook, Hotmail, iCloud, South African ISP mailboxes and similar), throwaway inboxes and CAPACITI addresses are refused, and the email domain must exist and accept mail. They then **confirm the email** and a **Placement Specialist or admin approves** the company (Company requests page). Declining or revoking needs a reason, is emailed to the company, and ends their access immediately.
- Staff accounts are still created by an admin with a temporary password (no self sign-up for staff).

## The five official stages

Every candidate has one **official stage**: Enrolled → In Training → Work Ready → Placed → Completed.

| Move | Who can approve it |
|---|---|
| Enrolled → In Training | Admin, or the candidate's stream **TDC** or **Tech Champ** |
| In Training → Work Ready | Admin, TDC or Tech Champ, **and both sign-offs** (see below) |
| Work Ready → Placed | Admin, a **Placement Specialist**, or the candidate's TDC |
| Placed → Completed | Admin, a **Placement Specialist**, or the candidate's TDC |
| Any move back (rollback) | Admin, or the candidate's **TDC**, with a written reason (10+ characters) |

- A stage changes **only** through a stage decision. The append-only `stage_decisions` trail stores who decided, **their role at the time**, when, the previous and new stage, and the reason.
- Forward decisions move **one step at a time** (no skipping). A decision to the stage the candidate is already at is rejected.
- **Support no longer approves stages.** Support can view stages and the audit trail.
- Each stage has a checklist of exit criteria. These are **supporting evidence**: ticking them never changes the stage, but when every item is ticked the candidate shows as *Ready for review*.
- The rules are checked in the API **and** by database triggers, so a raw SQL write can't bypass them.

### Work Ready dual sign-off

Work Ready needs two independent sign-offs, given while the candidate is In Training:

- **Technical** sign-off by the candidate's stream **Tech Champ**;
- **Professional** sign-off by the candidate's stream **TDC**.

Sign-offs are append-only and record the signer and their role. If a candidate is later moved back to In Training, both sign-offs must be given again.

**Emergency override.** An administrator can approve Work Ready alone, without the sign-offs, by ticking *Emergency override* and writing a reason (10+ characters). The decision is flagged `is_override` and shown as *Emergency override* in the audit trail and its CSV/PDF exports. Nobody else can override.

### Placements

The Placement Specialist records a verified placement (host company, role, start date). Recording it makes the official Work Ready → Placed decision and stores the placement; the candidate's TDC is told. Placements are no longer "reported and confirmed" by a second person.

### Presentation scorecards

Presentations are graded on the CapaCiTi weekly rubric (1 to 5 per criterion, 30 points in total). The **TDC** scores the Candidate Manager criteria (Attendance, Communication); the **Tech Champ** scores the Tech Team criteria (Accountability, Creativity and Ownership, Project Delivery, Tech); an **admin** such as Shadley (Tech Delivery Manager) can score both, for example for a stream with no Tech Champ. Scorecards are tagged with the AI bootcamp sprint week (1–4) or the 6-month programme week (1–26), a presentation milestone and type, and deliverable links (GitHub, live demo, CV, LinkedIn, portfolio, one-page tech profile). The **Presentations** page shows, per presentation, who is scored, partly scored or pending. Candidates see their scores, trend, strengths and areas to improve on their dashboard; staff notes are hidden unless the evaluator shares them. Every create and update is audited.

## Permission matrix

| Capability | Candidate | TDC | Tech Champ | Support | Admin | Placement Specialist | Host Company |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Create and follow support requests | Own | – | – | All | All | – | – |
| Internal notes, assign, change status | – | – | – | ✔ | ✔ (+ audited override) | – | – |
| See candidates | Self | Their streams | Their streams | All | All | Work Ready, Placed and Completed (all cohorts) | Work Ready **and** visible only |
| Verify exit-criteria evidence | – | ✔ (streams) | ✔ (streams) | ✔ | ✔ | – | – |
| Work Ready sign-off | – | Professional | Technical | – | – (override instead) | – | – |
| Approve forward stage moves | – | See stage table | See stage table | – | ✔ | Placed, Completed | – |
| Roll a candidate back | – | ✔ (streams) | – | – | ✔ | – | – |
| Emergency override of sign-offs | – | – | – | – | ✔ (logged) | – | – |
| Stage audit trail | Own | Their streams | Their streams | All (view) | All | The pool | – |
| Record a placement | – | – | – | – | ✔ | ✔ | – |
| Arrange interviews | – | – | – | – | ✔ | ✔ | – (the Placement Specialist arranges them) |
| See interview requests | Own | Their streams | Their streams | All | All | All | – |
| Private shortlist with notes | – | – | – | – | – | ✔ | ✔ |
| Leave feedback on a candidate | – | – | – | – | – | – | ✔ |
| Read host feedback | – | – | – | – | ✔ | ✔ | Own |
| See candidate email addresses | Own | ✔ | ✔ | ✔ | ✔ | ✔ | – |
| Score presentations (weekly rubric) | – | Attendance, Communication (streams) | Accountability, Creativity & Ownership, Project Delivery, Tech (streams) | – | ✔ (all criteria) | – | – |
| See presentation scorecards and the tracker | Own (read-only; notes only if shared) | Their streams | Their streams | All (view) | All | The pool (view) | – |
| Programme reports | – | Their streams | – | – | ✔ | – | – |
| Cohort feed | ✔ | ✔ | ✔ | ✔ (post) | ✔ (post) | – | – |
| Manage users, roles, streams, categories | – | – | – | – | ✔ | – | – |
| Avatar studio, accessibility, language, Cammy | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |

### Profile visibility (candidates)

A candidate chooses whether their profile is **visible to employers** (Profile → Profile visibility). The Placement Specialist sees every candidate in the Work Ready pool regardless. Host companies only see a candidate who is **Work Ready and visible**; once the candidate is Placed, or hides their profile, host companies lose access, including to their documents. Hosts never see the candidate's email address.

## Role walk-throughs

### Candidate
1. **Register**, then design an avatar or keep the plain default. Cammy runs a guided walkthrough at first sign-in.
2. **Dashboard:** level and XP, a live **journey roadmap** across the five stages, birthday countdown, programme team, recent requests and interview invitations.
3. **Get help:** raise a request (e.g. `REQ-2026-0042`), follow live updates, reply, accept or reopen, and rate the support.
4. **Ask for a review** when your exit criteria are evidenced; your TDC and Tech Champ are told.

### Talent Development Coach and Tech Champ
1. **My streams** (`/coach`): candidates in your streams, sign-offs waiting for you, candidates ready for review, and who is past their stage target.
2. **Sign-offs & approvals** (`/stage-decisions`): give your Work Ready sign-off with an optional note, approve stage moves (singly or in a batch with one shared note), and, for TDCs, move a candidate back with a reason.
3. **Candidate evidence:** verify exit-criteria items and link uploaded documents as evidence.

### Support / Manager
1. **Support dashboard:** incoming queue (**Assign to me**), staff workload, trends and satisfaction.
2. **Ticket queue and request detail:** assign, change priority, move status, reply or add internal notes.
3. **Candidates:** edit programme details and verify roadmap requirements. Stage decisions are view-only.

### Administrator
Everything Support can do, plus the control centre (users, roles, streams for TDCs and Tech Champs, host company users), categories, programme reports, the workflow override, rollbacks, and the emergency Work Ready override.

### Placement Specialist
1. **Talent overview** (`/talent`): Work Ready candidates, profiles not yet visible to employers, placed candidates, pending interviews and host feedback.
2. **Work Ready pool** and **Candidate profiles:** arrange interviews (the candidate accepts or declines) and **record placements**.
3. **Placements & stages:** record placements, approve Placed → Completed, and read the pool's audit trail.

### Host Company
1. **Talent overview** and **Work Ready candidates:** browse candidates who are Work Ready and chose to be visible.
2. **Candidate profiles:** shortlist (private to you) and **give feedback** (with an optional 1–5 rating). Your CAPACITI Placement Specialist arranges interviews.

## Migrating from the earlier role names

Existing databases migrate automatically at start-up: `facilitator` → `tdc`, `recruiter` → `placement_specialist`, `facilitator_streams` → `staff_streams`, `recruiter_shortlist` → `shortlists` (`recruiter_id` → `owner_id`), and `recruiter_id` → `specialist_id` on interviews and placements. The recruiter API moved from `/api/recruiter` to `/api/talent`.

## Security safeguards

- **Passwords and sessions:**
  - passwords are hashed with bcrypt (12 rounds);
  - the session JWT is in an httpOnly, SameSite=Strict cookie, marked Secure in production;
  - login and registration are rate limited, and responses for unknown e-mails take about as long as for real ones, so attackers can't tell which accounts exist.
- **Permission checks:**
  - a user's role and active status are re-read from the database on every request, so demotions and deactivations take effect immediately;
  - candidates you may not see return 404 (not 403), so their existence isn't revealed;
  - self-registration can never create staff accounts, and admins can't remove their own admin access.
- **Data and browser protection:**
  - all SQL is parameterised, and sort columns come from a fixed list;
  - Helmet sets a Content Security Policy, and scripts are allowed only from the app itself;
  - uploaded files are checked by their real contents, stored in the database and served sandboxed.
