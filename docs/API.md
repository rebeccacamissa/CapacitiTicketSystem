# API documentation

Base URL: `https://<your-deployment>/api` (locally `http://localhost:3000/api`).
The frontend and the API are served by the **same** Express app, so there is no CORS setup and the auth cookie is first-party.

## Conventions

| Topic | Rule |
|---|---|
| Format | JSON in, JSON out (`Content-Type: application/json`). Body limit is 100 KB, or 36 MB for attachment uploads. |
| Authentication | JWT stored in an **httpOnly, SameSite=Strict** cookie named `capaciti_token`, set by `/auth/login` or `/auth/register`. API clients may instead send `Authorization: Bearer <token>`. |
| Authorisation | Role-based: `candidate`, `tdc`, `tech_champ`, `support`, `admin`, `placement_specialist`, `host_company` (see [USER-ROLES.md](USER-ROLES.md)). "Staff" below means `support` **or** `admin` unless stated. Placement Specialists and host companies cannot access requests, workflow, or candidate-management endpoints. Candidates get **404 (not 403)** for other people's records, so the API never reveals that a record exists. |
| Dates | ISO 8601 UTC strings, e.g. `2026-11-08T10:15:30.120Z`. Dates of birth are `YYYY-MM-DD`. |
| Rate limits | `/auth/register`, `/auth/login` and `/auth/change-password` allow 20 requests per 15 minutes per IP. `/cammy/chat` allows 40 per minute. Over the limit you get `429 RATE_LIMITED` with a `Retry-After` header. |
| Temporary passwords | Accounts created by an admin get `403 PASSWORD_CHANGE_REQUIRED` on every endpoint except `/auth/me`, `/auth/change-password` and `/auth/logout` until the password is changed. |

### Error shape

Every error looks like this:

```json
{ "error": { "code": "ILLEGAL_STATUS_TRANSITION", "message": "Cannot move a request from \"Open\" to \"Closed\". Allowed next: Assigned.",
             "details": { "enforcedBy": "application", "from": "Open", "to": "Closed", "allowed": ["Assigned"] } } }
```

| HTTP | Codes |
|---|---|
| 400 | `VALIDATION_ERROR` (with `details.fields` listing each field's message), `INVALID_JSON` |
| 401 | `UNAUTHENTICATED`, `INVALID_CREDENTIALS` |
| 403 | `FORBIDDEN`, `ACCOUNT_DISABLED`, `PASSWORD_CHANGE_REQUIRED` |
| 404 | `NOT_FOUND` |
| 409 | **Workflow, application layer:** `ILLEGAL_STATUS_TRANSITION`, `NO_CHANGE`, `UNKNOWN_STATUS`, `REQUEST_FINALISED`, `REQUEST_CLOSED`, `NOT_RESOLVED` |
|     | **Workflow, database layer** (raised by PostgreSQL triggers): `DB_ILLEGAL_TRANSITION`, `DB_ASSIGNEE_REQUIRED`, `DB_RESOLUTION_REQUIRED`, `DB_AUDIT_REQUIRED`, `DB_INVALID_ASSIGNEE`, `DB_AUDIT_LOG_IMMUTABLE` |
|     | **Data:** `EMAIL_TAKEN`, `EMPLOYEE_ID_TAKEN`, `DUPLICATE`, `HAS_ACTIVE_ASSIGNMENTS`, `USER_HAS_HISTORY` |
| 429 | `RATE_LIMITED` |
| 500 | `INTERNAL_ERROR` (no internal details are exposed in production) |

---

## 1. Health

| Method | Path | Access | Description |
|---|---|---|---|
| GET | `/health` | Public | `{ "status": "ok" }`. Used by hosting health checks. |

## 2. Authentication (`/auth`)

| Method | Path | Access | Body / query | Response |
|---|---|---|---|---|
| POST | `/auth/register` | Public (20 per 15 min) | `firstName`, `surname`, `dateOfBirth`, `gender`, `email` (**must be @capaciti.org.za**), `password`, optional programme fields | `201 { verificationRequired: true, email }`. Always creates a **candidate**. **No session yet:** the user must confirm the emailed link first. `400 EMAIL_DOMAIN_NOT_ALLOWED` for other addresses, `409 EMAIL_TAKEN`. |
| POST | `/auth/register-company` | Public (20 per 15 min) | `firstName`, `surname`, `email` (company work address), `company`, optional `position`, `password`, `agree: true` | `201 { verificationRequired, approvalRequired, email }`. Creates a pending **host company** account. Rejects personal providers (Gmail, Yahoo, Outlook, SA ISP mailboxes...), throwaway inboxes and CAPACITI addresses (`EMAIL_DOMAIN_NOT_ALLOWED`), and domains with no mail server (`EMAIL_DOMAIN_INVALID`, DNS check). |
| POST | `/auth/verify-email` | Public | `token` (from the emailed link) | `{ role, approvalStatus }`. Single use, expires after 48 hours (`400 VERIFY_TOKEN_INVALID`). For companies, Placement Specialists and admins are emailed to review. |
| POST | `/auth/resend-verification` | Public (5 per 15 min) | `email` | Always `202` with the same message (no account enumeration); unconfirmed accounts get a new link and older links stop working. |

In demo mode **without** an email service (`RESEND_API_KEY` unset), these responses also include `devVerifyUrl` so a demo can be completed on screen; never in production with email configured.

**Sign-in rules** (checked on `POST /auth/login` and on every authenticated request, so access can be withdrawn immediately): `403 EMAIL_NOT_VERIFIED` (email not confirmed), `403 ACCOUNT_PENDING_APPROVAL` / `403 ACCOUNT_REJECTED` (companies), `403 EMAIL_DOMAIN_NOT_ALLOWED` (an account whose address doesn't suit its role, e.g. a staff account on Gmail), `403 ACCOUNT_DISABLED`.
| POST | `/auth/login` | Public | `email`, `password` | `200 { user }` and sets the cookie. `user.mustChangePassword` tells the client to redirect. |
| POST | `/auth/logout` | Any | – | `204` and clears the cookie. |
| GET | `/auth/me` | Signed in | – | `{ user, demoMode }`. `user` includes `role`, `avatar`, `preferences`, `language`, `tourDone` and `mustChangePassword`. |
| POST | `/auth/change-password` | Signed in | `currentPassword`, `newPassword` | `{ ok: true }`. Clears the temporary-password flag. |
| GET | `/auth/demo-accounts` | Public | – | `{ enabled, accounts[] }`. Only populated when `DEMO_MODE` is on. |
| POST | `/auth/demo-login` | Public (demo only) | `role` | Signs in as the seeded demo user for that role. Returns 404 when demo mode is off. |
| POST | `/auth/forgot-password` | Public (5 per 15 min) | `email` | Always `202` with the same message (no account enumeration). If the account exists, emails a single-use link valid for 30 minutes. Only a SHA-256 hash of the token is stored. |
| POST | `/auth/reset-password` | Public (5 per 15 min) | `token`, `newPassword` | Sets the password and invalidates all of the user's open reset links. `400 RESET_TOKEN_INVALID` for unknown, used or expired tokens. |

**Example**

```bash
curl -c jar.txt -H "Content-Type: application/json" \
     -d '{"email":"bradley@capaciti.org.za","password":"Capaciti@2026"}' http://localhost:3000/api/auth/login
```

## 3. Support requests (`/requests`)

| Method | Path | Access | Body / query | Response |
|---|---|---|---|---|
| GET | `/requests/categories` | Candidate or staff | – | Active categories (`id`, `name`, `description`, `is_blocker`). |
| GET | `/requests/staff` | Staff | – | Active support and admin users, used for assignment. |
| GET | `/requests` | Candidate or staff (candidates see only their own) | `q`, `status` (or `active`), `categoryId`, `priority`, `assigned` (`me`\|`unassigned`\|user id, staff only), `overdue`, `sort` (`created`\|`updated`\|`due`\|`priority`\|`reference`\|`status`), `order` (`asc`\|`desc`), `page`, `pageSize` (5–100) | `{ items[], total, page, pageSize, pages }` |
| POST | `/requests` | Candidate | `title` (5–150), `description` (10–5000), `categoryId`, `priority` (`Low`\|`Medium`\|`High`\|`Urgent`, default `Medium`) | `201 { request, badges[] }`. Generates a reference such as `REQ-2026-0042` and calculates the SLA due date. |
| GET | `/requests/:id` | Owner or staff | – | `{ request, messages[], allowedNext[], attachments[], rating }`. Internal notes, internal files and the candidate's e-mail and accessibility needs are only sent to staff. |
| POST | `/requests/:id/attachments` | Owner or staff | `{ files: [{ name, data: "data:<mime>;base64,…" }], isInternal? }`. Up to 5 files of 5 MB each. | `201 { ids[] }`. The real file type is checked from the file contents, not the name. |
| GET | `/requests/attachments/:id` | Owner or staff | – | The file, sent with `X-Content-Type-Options: nosniff` and a sandboxed CSP. Images are shown inline; other files download. |
| POST | `/requests/:id/rating` | Candidate (owner) | `rating` (1–5), `comment?` | `{ ok, badges[] }`. Only allowed once the request is Resolved or Closed; can be updated. |

## Talent workspace (`/talent`)

Formerly `/recruiter`. Two audiences, both read-only towards candidate records:

- **Placement Specialist** (and admin): the cross-cohort **Work Ready pool** (Work Ready, Placed and Completed), whether or not the profile is visible to employers. Rows include `email` and `isVisible`.
- **Host Company**: only candidates who are **Work Ready and visible** (`isPublished`). No email addresses, no interview requests, no placements. Anything else returns 404.

A candidate's profile is hidden from employers by default; only the candidate can edit it or make it visible.

| Method | Path | Access | Body / query | Response |
|---|---|---|---|---|
| GET | `/talent/me` | Candidate | – | The signed-in candidate's portfolio and projects. |
| PATCH | `/talent/me` | Candidate | Optional `isPublished` (visible to employers), `headline`, `summary`, comma-separated `skills`, HTTPS `githubUrl`, HTTPS `cvUrl` | `{ portfolio }`. |
| POST | `/talent/me/projects` | Candidate | `title`, optional `description`, HTTPS `projectUrl`, HTTPS `evidenceUrl` | `201 { project }`. |
| DELETE | `/talent/me/projects/:projectId` | Project owner | – | `204`. |
| GET | `/talent/summary` | Placement Specialist, Host, Admin | – | Counts. Specialists also get `hiddenProfiles`, `pendingInterviews`, `hostFeedback`. |
| GET | `/talent/candidates` | Placement Specialist, Host, Admin | Optional `q`, `stream`, `stage`, `cohort`, `skills` (comma list, all required), `documents` (`cv` \| `certificate` \| `any`), `sort` (`name` \| `stage`) | Candidate rows (official `stage`, `shortlisted`, `shortlistNote`, `fileCount`) and filter options. Hosts get only the `work_ready` stage option. |
| GET | `/talent/profiles/:id` | Placement Specialist, Host, Admin | – | Profile, verified programme requirements, projects, files, `feedback` (hosts: their own) and, for specialists, `interviews`. 404 outside the viewer's scope. |
| GET | `/talent/portfolios` | Placement Specialist, Host, Admin | – | Profiles in scope with their projects. |
| GET / PUT / DELETE | `/talent/shortlist`, `/talent/shortlist/:id` | Placement Specialist, Host, Admin | PUT: optional `note` (≤ 500) | The viewer's **private** shortlist. 404 if the candidate is outside the viewer's scope. |
| GET | `/talent/shortlist/export.csv` / `.pdf` | Placement Specialist, Host, Admin | – | The shortlist with notes (no email column for hosts). |
| GET | `/talent/feedback` | Placement Specialist, Admin (all); Host (own) | – | Host company feedback. |
| POST | `/talent/profiles/:id/feedback` | Host | `feedback` (3–1000), optional `rating` (1–5) | `201 { feedback }`; Placement Specialists are emailed. |
| POST | `/talent/interviews` | Placement Specialist, Admin | `candidateId`, `company`, `roleTitle`, optional `message`, `proposedAt`, `mode` | `201 { interview }`; candidate is emailed. Work Ready candidates only (`409 INTERVIEW_STAGE`); one pending request per company and candidate. |
| POST | `/talent/interviews/:id/withdraw` | Placement Specialist (own), Admin | – | Withdraws a pending request. |
| POST | `/talent/placements` | Placement Specialist, Admin | `candidateId`, `company`, `roleTitle`, optional `startDate`, `note` | Records the placement **and** the official Work Ready → Placed decision. `409 PLACEMENT_STAGE` if not Work Ready. The candidate's TDC is emailed. |

## Official stages (`/stages`)

Stages: `enrolled` → `training` → `work_ready` → `placed` → `completed`. Rules are enforced in the service **and** by triggers (see [DATABASE.md](DATABASE.md) and [USER-ROLES.md](USER-ROLES.md)):

- Enrolled → In Training → Work Ready: admin, or the stream's TDC or Tech Champ. Work Ready also needs the **technical** (Tech Champ) and **professional** (TDC) sign-offs, unless an admin sends `override: true` (logged).
- Work Ready → Placed → Completed: admin, a Placement Specialist, or the stream's TDC.
- Backward: admin or the stream's TDC, reason ≥ 10 characters.

"Viewers" below are admin, TDC and Tech Champ (their streams), Placement Specialist (the Work Ready pool) and Support (all, read-only).

| Method | Path | Access | Body / query | Response |
|---|---|---|---|---|
| GET | `/stages` | Signed in | – | `{ stages }` in order |
| GET | `/stages/candidates` | Viewers | – | Candidates with `stage`, `evidenceDone/Total`, `nextStage`, `readyForReview`, `signoffs` (`{ technical, professional }` while In Training), `placement`, `daysInStage`, `targetDays`, `overdue`, `reviewRequested`; plus `canDecide` |
| GET | `/stages/pipeline` | Viewers | – | `total`, `byStage`, `awaitingReview`, `awaitingSignoff`, `overdue`, `byStream` |
| POST | `/stages/candidates/:id/decisions` | Admin, TDC, Tech Champ, Placement Specialist | `toStage`, `reason`, optional `override` (admin, Work Ready only) | `201 { decision, fromStage, toStage, direction }`. Errors: `STAGE_SKIP`, `STAGE_UNCHANGED`, `SIGNOFF_REQUIRED` (409); `STAGE_NOT_AUTHORISED`, `STAGE_ROLLBACK_NOT_AUTHORISED`, `STAGE_OVERRIDE_ADMIN_ONLY` (403); 400 for a missing or short reason; 404 outside the viewer's scope |
| GET | `/stages/candidates/:id/signoffs` | Viewers | – | `{ signoffs: { technical, professional } }`, each `{ by, role, note, at }` or `null` |
| POST | `/stages/candidates/:id/signoffs` | TDC (`professional`), Tech Champ (`technical`) | `kind`, optional `note` | `201 { signoffs }`. `SIGNOFF_NOT_AUTHORISED` (403), `SIGNOFF_STAGE` (not In Training) or `SIGNOFF_EXISTS` (409) |
| POST | `/stages/candidates/:id/placement` | Placement Specialist, Admin | `company`, `roleTitle`, optional `startDate`, `note` | Same as `POST /talent/placements` |
| GET | `/stages/decisions` | Viewers, Candidate (own) | Optional `candidateId`, `limit`, `from`, `to` | `{ decisions }`: `decidedBy`, `decidedByRole`, `decidedByTitle`, `isOverride`, when, why, from → to, direction |
| GET | `/stages/decisions/export.csv` / `.pdf` | Viewers | Optional `candidateId`, `from`, `to` | The audit trail as a download, with **Role** and **Override** columns. CSV cells are protected against spreadsheet formula injection. |
| POST | `/stages/batch` | Admin, TDC, Tech Champ, Placement Specialist | `candidateIds` (1–100), `reason` | Approves the next stage for each candidate (one transaction each, same rules). `{ results: [{ candidateId, ok, toLabel \| error }], approved, failed }` |
| GET / POST | `/stages/me/review` | Candidate | POST: optional `note` | Ask the stream's TDC and Tech Champ (or admins) for a stage review; emails them. `409 REVIEW_ALREADY_REQUESTED` if one is open. Any stage decision resolves it. |
| GET | `/stages/placements` | Viewers | – | Recorded placements in scope |

## Presentation scorecards (weekly rubric)

The *CapaCiTi - Candidate Weekly Scorecard Rubrics*: six criteria scored 1 to 5. **Candidate Manager** (Attendance, Communication) is scored by the candidate's TDC; **Tech Team** (Accountability, Creativity and Ownership, Project Delivery, Tech) by the candidate's Tech Champ; admins may score both. Each scorecard belongs to a **track** (`bootcamp`: AI Bootcamp / Skill Accelerator sprint weeks 1–4; `programme`: the 6-month programme, weeks 1–26), may be tagged with a **presentation milestone** and **type**, and carries **evidence links** (HTTPS only). One scorecard per evaluator, candidate, track and week; a presentation's total combines the latest score per criterion (out of 30).

| Method | Path | Access | Body / query | Response |
|---|---|---|---|---|
| GET | `/scorecards/rubric` | Signed in | – | `{ rubric, milestones }`: groups, criteria with verbatim level texts (Project Delivery 4 has none), tracks, presentation types, evidence kinds; the milestone catalogue |
| GET | `/scorecards/tracker` | TDC, Tech Champ (their streams), admin, support (all, view), Placement Specialist (pool, view) | `track`, `week` and/or `milestone` | Per candidate: `status` (`pending`/`partial`/`completed`), Candidate Manager and Tech Team totals, score, evidence count, history and average; plus a summary |
| POST | `/scorecards` | TDC, Tech Champ, admin | `candidateId`, `track`, `weekNumber` (or a `milestoneKey` that fixes it), optional `presentationType`, `presentationLabel`, `scores` (criterion → 1–5), `notes` (per criterion), `overallNote`, `evidence` (`[{ kind, url }]`), `notesVisible`, `ticketId` | `201 { scorecard }` with `totalScore`, `maxScore`, `percentageScore`. `SCORECARD_NOT_AUTHORISED` (403) for criteria outside your group or candidates outside your streams; `SCORECARD_EXISTS` (409) |
| PUT | `/scorecards/:id` | Its evaluator, or an admin | Same fields (criteria stay within the original evaluator's group) | `{ scorecard }`; audited |
| GET | `/scorecards/:id/history` | Staff who can see the candidate | – | Every create and update (who, role, when, scores) |
| GET | `/candidates/:id/scorecards` | Candidate (own; staff notes only if shared), TDC/Tech Champ (streams), support, admin, Placement Specialist (pool). Hosts never | – | `{ scorecards, weeks, trend, insights, canScore, scorableCriteria, rubric, milestones }`. `insights` gives the average per criterion, strengths and areas to improve |
| POST | `/tickets/:id/scorecard` | TDC, Tech Champ, admin (candidate in scope) | As `POST /scorecards` without `candidateId` | A scorecard linked to that request |
| GET | `/tickets/:id/scorecards` | The request's candidate, or staff who can see the candidate | – | `{ ticket, scorecards }` |

## Company access requests (`/companies`)

Placement Specialists and admins approve recruitment / host companies after they confirm their work email.

| Method | Path | Access | Body / query | Response |
|---|---|---|---|---|
| GET | `/companies/requests` | Placement Specialist, Admin | `status` = `pending` (default) \| `approved` \| `rejected` \| `all` | `{ requests: [{ id, fullName, email, domain, company, position, emailVerified, approvalStatus, approvalNote, decidedBy, decidedAt }], counts }` |
| POST | `/companies/requests/:id` | Placement Specialist, Admin | `approve` (boolean), `note` (required to decline, shared with the applicant) | `{ request }`; the company is emailed. `409 EMAIL_NOT_VERIFIED` if it hasn't confirmed its email. Declining an approved company revokes access at once. |

Admins can also create accounts directly (`POST /admin/users`): the email must suit the role (CAPACITI address for candidates and staff; company work address for host companies), and admin-created accounts are confirmed and approved.

## Career tools (`/career`)

| Method | Path | Access | Body | Response |
|---|---|---|---|---|
| GET / PUT | `/career/cv` | Candidate | PUT: `cv` (structured CV) | CV builder data (prefilled from the profile and portfolio on first use). Links must be https. |
| GET | `/career/cv/pdf` | Candidate | `?save=1` to store it | The CV as PDF; with `save=1`, stored in the candidate's documents (`source: cv_builder`) |
| GET / POST | `/career/mock-interviews` | Candidate (10 per hour) | `jobTitle`, optional `jobDescription`, `fileId` or `useBuilder`, `consent` | Five role-specific questions (AI when `GEMINI_API_KEY` is set; otherwise a question bank). CV content is only sent to the AI with `consent: true`. |
| POST | `/career/mock-interviews/:id/answers` | Owner | `answers` (one per question) | AI feedback (overall, strengths, improvements, per-question tip, readiness) or a self-review checklist without AI |
| GET | `/career/interviews` | Candidate (own), Placement Specialist/Support/Admin (all), TDC and Tech Champ (own streams) | – | Interview requests |
| POST | `/career/interviews/:id/respond` | Candidate | `accept`, optional `note` | Accept or decline; the Placement Specialist is emailed |

## Reports (`/reports`, admin; TDCs see their streams)

| Method | Path | Query | Response |
|---|---|---|---|
| GET | `/reports/programme` | Optional `stream`, `cohort` | Totals, average days per stage (completed spans and "so far"), placement and completion rates by stream and cohort, average days to Placed / Completed, candidates past their stage target |
| GET | `/reports/programme/export.csv` | `type` = `candidates` | `streams` | `cohorts` | `stages` | CSV download |

## Privacy / POPIA (`/privacy`)

| Method | Path | Access | Response |
|---|---|---|---|
| GET | `/privacy/export-data` | Any signed-in user | JSON download of everything held about the user (password hash excluded) |
| POST | `/privacy/acknowledge` | Any | Records that the privacy notice was read |
| GET / POST / DELETE | `/privacy/deletion-request` | Any | View, create (optional `reason`) or cancel your own deletion request. Admins are emailed. |
| GET | `/privacy/requests` | Admin | All deletion requests |
| POST | `/privacy/requests/:id` | Admin | `action` = `complete` (anonymise: personal data and files removed, audit records kept but no longer identify the person; the account is deactivated) or `decline` (reason required). Admins can't handle their own request. |

## Portfolio documents and AI CV tailoring (`/portfolio`)

| Method | Path | Access | Body | Response |
|---|---|---|---|---|
| GET | `/portfolio/files` | Candidate | – | Own files (`kind`: `cv` / `project` / `certificate`) |
| POST | `/portfolio/files` | Candidate | `kind`, optional `title`, `name`, `data` (base64 data URL) | `201 { file }`. Same checks as ticket attachments: allowed type per kind, magic bytes, 5 MB, max 20 files |
| DELETE | `/portfolio/files/:id` | Owner | – | `204` |
| GET | `/portfolio/files/:id` | Owner; support/admin; TDC or Tech Champ for the candidate's stream; Placement Specialist for the Work Ready pool; host only while Work Ready and visible | – | The file, served with a sandbox CSP and `nosniff` (404 otherwise) |
| GET | `/portfolio/cv/ai-status` | Candidate | – | `{ enabled }` (true when `GEMINI_API_KEY` is set) |
| POST | `/portfolio/cv/tailor` | Candidate (10 per hour) | `jobTitle`, optional `jobDescription`, `fileId` (own PDF/TXT CV) **or** `cvText`, `consent: true` | `{ result: { tailoredCv, changes[], gapsNotAdded[], honestyNotes, numbersToCheck } }`. Nothing is saved. `503 AI_NOT_CONFIGURED` without a key |
| POST | `/portfolio/cv/tailored` | Candidate | `title`, `text` (the reviewed, possibly edited draft) | `201 { file }` saved as a text CV with `source: ai_tailored` |
## 4. Workflow (`/workflow`): transaction-backed state machine

| Method | Path | Access | Body | Response |
|---|---|---|---|---|
| GET | `/workflow/rules` | Candidate or staff | – | Statuses, priorities, transitions (read from the `status_transitions` table) and the moves candidates are allowed to make. |
| POST | `/workflow/requests/:id/transition` | Per role rules | `toStatus`, `note?` (internal), `message?` (sent to the candidate), `resolution?` (required for `Resolved`), `assigneeId?`, `override?` (admin only) | `{ request, allowedNext[], badges[] }` |
| POST | `/workflow/requests/:id/assign` | Staff | `assigneeId`, `note?` | `{ request }`. Moves Open or Reopened requests to Assigned. |
| POST | `/workflow/requests/:id/priority` | Staff | `priority`, `note?` | `{ request }`. Recalculates the SLA due date. |
| POST | `/workflow/requests/:id/messages` | Owner or staff | `body`, `isInternal?` (staff only) | `201 { autoTransitioned }`. A candidate reply on *Waiting for Candidate* automatically moves the request back to *In Progress*. |
| GET | `/workflow/requests/:id/history` | Owner or staff | – | Audit trail. Candidates don't see internal notes or assignment entries. |
| POST | `/workflow/db-probe` | Admin | `requestId`, `toStatus`, `withAudit` | Skips application validation and sends raw SQL to the database. **Always rolled back.** Returns `409 DB_ILLEGAL_TRANSITION` when the database trigger blocks the move. |

**Transition pipeline:** `BEGIN IMMEDIATE`, then load and authorise, check the application rules, issue an admin override token if needed, insert the `audit_log` row, `UPDATE requests` (the trigger re-checks the move), add any message, and `COMMIT`. If any step fails, everything is rolled back.

## 5. Dashboards and analytics

| Method | Path | Access | Response |
|---|---|---|---|
| GET | `/analytics/summary` | Staff | `totals` (total, open, in progress, waiting, resolved, overdue, unassigned, average resolution hours), `byStatus`, `byCategory`, `byPriority`, `workload` (per staff: active, overdue, resolved, average hours, average rating), `resolutionByCategory`, `oldestOverdue`, `trend` (14 days created vs resolved), `incoming` (unassigned queue), `csat` (average, distribution, recent comments), `users` |
| GET | `/analytics/me` | Candidate | `{ total, active, awaiting_you, resolved }` |

## 6. Candidate journey (`/progress`)

| Method | Path | Access | Body | Response |
|---|---|---|---|---|
| GET | `/progress/me` | Candidate | – | Roadmap: one node per official stage with its exit criteria, `activeIndex` (= official stage), `stage` (label, since, next, last decision), `readyForReview`, `percentComplete`, `blockers` (open tickets in categories flagged as blockers) |
| GET | `/progress/candidates` | Support, Admin, TDC and Tech Champ (own streams) | – | Simple candidate list |
| GET | `/progress/:candidateId` | Support, Admin, TDC and Tech Champ (own streams), Placement Specialist (Work Ready pool, read-only) | – | That candidate's roadmap |
| PUT | `/progress/:candidateId/requirements/:requirementId` | Support, Admin, TDC and Tech Champ (own streams) | `completed` (boolean) | Updated roadmap. Awards XP and pushes a live update. **Evidence never changes the official stage**; milestone badges come from stage decisions. |

## 7. Profiles, people and notifications

| Method | Path | Access | Body | Response |
|---|---|---|---|---|
| GET | `/meta/options` | Public | – | Lists of streams, cohorts and positions |
| GET | `/profile/me` | Signed in | – | Full profile: avatar, preferences, language, accessibility needs, birthday info, programme details or staff details |
| PATCH | `/profile/me` | Signed in | `firstName?`, `surname?`, `dateOfBirth?`, `gender?` | `{ profile }` |
| PATCH | `/profile/preferences` | Signed in | `theme` (`dark`\|`light`\|`contrast`\|`system`), `textSize` (`normal`…`largest`), `font` (`default`\|`lexend`\|`atkinson`), `spacing`, `cbSafe`, `largeTargets`, `easyRead`, `readingGuide`, `reduceMotion`, `autoRead`, `speechRate` | `{ preferences }` |
| PUT | `/profile/accessibility` | Signed in | `needs[]` (from a fixed list), `notes` (≤500) | `{ accessibility }`. Visible only to the user and staff. |
| PUT | `/profile/language` | Signed in | `language` (`en`\|`zu`\|`xh`\|`af`\|`nso`) | `{ language }` |
| POST | `/profile/tour` | Signed in | `done` | `{ ok, badges[] }` |
| GET | `/people/birthdays` | Signed in | – | `{ today[], upcoming[] }`. Only the day and month are shared, never the birth year. |
| GET | `/notifications` | Signed in | – | `{ items[] }`, each with an English `title` and translatable `tkey`/`vars` |
| GET | `/candidates` | Staff | – | Candidates with programme details, open requests and accessibility flags |
| GET | `/candidates/:id` | Staff | – | Candidate profile |
| PATCH | `/candidates/:id` | Staff | `firstName?`, `surname?`, `dateOfBirth?`, `cohort?`, `stream?`, `mentor?`, `techChamp?`, `supervisor?` | `{ profile }` |

## 8. Administration (`/admin`, admin only)

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/admin/users` | – | All users with role, status, temporary-password flag and workload |
| POST | `/admin/users` | `firstName`, `surname`, `email`, `role`, `dateOfBirth?`, `gender?`. Staff also need `employeeId` (and optionally `position`); candidates take the programme fields. | `201 { id, tempPassword }`. The temporary password is **shown once**, and the user must change it at first sign-in. |
| PUT | `/admin/users/:id/streams` | `streams` (array of stream names) | `{ streams }`. TDCs and Tech Champs only: the streams they cover. They can also be created with `streams` on `POST /admin/users`. Host company users need `company` on `POST /admin/users` and get no employee ID. |
| POST | `/admin/users/:id/reset-password` | – | `{ tempPassword }` |
| PATCH | `/admin/users/:id` | `role?`, `isActive?` | `{ ok }`. Admins can't demote themselves, and staff with active cases can't be demoted. |
| DELETE | `/admin/users/:id` | – | `204`. Refused with `409 USER_HAS_HISTORY` if the user has any support history; deactivate them instead. |
| GET | `/admin/categories` | – | Categories with request counts |
| POST | `/admin/categories` | `name`, `description?`, `isBlocker?` | `201 { id }` |
| PATCH | `/admin/categories/:id` | `name?`, `description?`, `isActive?`, `isBlocker?` | `{ ok }` |

## 9. Engagement

| Method | Path | Access | Body / query | Response |
|---|---|---|---|---|
| GET | `/avatar/catalog` | Signed in | – | Art styles, looks, presets, palettes and items, with `locked` flags based on the user's badges |
| PUT | `/profile/avatar` | Signed in | `{ avatar: {...design} }` | `{ avatar, badges[] }`. Validated, including badge-locked items. |
| DELETE | `/profile/avatar` | Signed in | – | `204`. Reverts to the default avatar for the user's gender. |
| GET | `/avatar.svg` | Public | `c` (base64url design), `s` (expression frame) | SVG image, cached as immutable |
| GET | `/me/progress` | Signed in | – | `{ xp, level, levelProgress, levelSize, badges[] }` |
| GET | `/search` | Signed in | `q` | `{ requests[], candidates[] }`. Candidates only search their own requests. |
| GET | `/feed` | Signed in | `limit?`, `before?` | `{ posts[] }`. Candidates see global posts plus their own cohort's. |
| POST | `/feed` | Staff | `body`, `cohort?` | `201 { id }` |
| POST | `/feed/:id/react` | Signed in | `reaction` (`cheer`\|`love`\|`fire`\|`star`) | `{ active }`. Toggles the reaction. |
| DELETE | `/feed/:id` | Staff | – | `204` |
| POST | `/cammy/chat` | Signed in | `message` (≤500) | `{ reply, actions[], suggestions[{label,q}], mood?, command? }`, in the user's language |

## 10. Real-time updates

`GET /events` (signed in) is a **Server-Sent Events** stream. The event types are `request`, `notify`, `progress`, `feed`, `xp` and `people`. Events only signal that something changed; the client then fetches the data it is allowed to see, so no sensitive data travels in events.
