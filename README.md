<p align="center"><img src="public/assets/logo-full.png" alt="CAPACITI, a division of UVU Africa" height="64"></p>

<p align="center">A secure, accessible, multilingual platform that tracks each CAPACITI candidate through five official stages (Enrolled → In Training → Work Ready → Placed → Completed), with Work Ready dual sign-off, an audited stage trail, a Work Ready talent pool for placement and host companies, and a support desk whose workflow is enforced by the database itself.</p>

<p align="center">
  <b>Live app:</b> <a href="https://capacititicketsystem.onrender.com">capacititicketsystem.onrender.com</a> ·
  <b>API:</b> <a href="https://capacititicketsystem.onrender.com/api/health">/api/health</a> ·
  <b>Repository:</b> <a href="https://github.com/rebeccacamissa/CapacitiTicketSystem">GitHub</a>
</p>

![Candidate dashboard](docs/screenshots/03-candidate-dashboard.png)

## The problem

CAPACITI candidates raise support needs (connectivity, platform access, attendance, assessments, well-being, careers) through scattered channels. Requests get lost, nobody can see their status, and managers can't tell where the bottlenecks are. This system gives:

- **Candidates:** one place to ask for help, track every step live, and see their whole programme journey.
- **Support teams:** a prioritised queue, SLA tracking, workload balance and satisfaction scores.
- **Administrators:** full control of users, roles and categories, with an audit trail that can't be altered.

## Key features

| Area | Highlights |
|---|---|
| **Workflow engine** | Open → Assigned → In Progress ⇄ Waiting for Candidate → Resolved → Closed (→ Reopened). Every change runs in a **database transaction**, and **PostgreSQL triggers** reject illegal jumps, missing assignees or resolutions, and any change without an audit record. Admin overrides are one-shot and audited. |
| **Requests** | Automatic `REQ-2026-0001` references, SLA due dates by priority, search, filters, sorting, pagination, attachments with real file-type checks, internal notes, and 1–5 star satisfaction ratings |
| **Candidate journey** | Animated 5-milestone roadmap (Screening → Onboarding → Training → Work Ready → Internship) with requirement tracking and alerts when open support cases may affect progress |
| **Dashboards** | Support dashboard (queue, workload, 14-day trend, category and priority breakdowns, overdue cases, satisfaction) and admin control centre |
| **Seven roles** | Candidate, Talent Development Coach (TDC), Tech Champ, Support / Manager, Administrator, Placement Specialist and Host Company, aligned with the *CAPACITI Journey Tracker* research. See [docs/USER-ROLES.md](docs/USER-ROLES.md) |
| **Official stages & sign-offs** | Enrolled → In Training → Work Ready → Placed → Completed. The stream's TDC or Tech Champ approves In Training and Work Ready; **Work Ready needs a technical sign-off (Tech Champ) and a professional sign-off (TDC)**, which an admin can override alone in an emergency (logged). Placement Specialists (or the TDC) approve Placed and Completed. Only the TDC or an admin can roll back, with a reason. Every decision is in an append-only stage audit trail with the decider's role, enforced by database triggers |
| **Portfolio documents & AI CV tailoring** | Secure CV / project / certificate uploads, portfolio cards on the candidate dashboard, and an optional, consent-based AI assistant (Google Gemini) that tailors a CV to a job without adding anything that isn't already true |
| **Placement & host companies** | Placement Specialists work the cross-cohort Work Ready pool: talent search by skills, cohort and documents, interviews that candidates accept or decline, and recorded placements that make the official Placed decision. Host companies see only Work Ready candidates who chose to be visible (no contact details), keep a private shortlist and leave feedback; the Placement Specialist arranges interviews |
| **Presentation scorecards** | The CapaCiTi weekly rubric (6 criteria, 1–5): TDCs score Candidate Manager criteria, Tech Champs the Tech Team criteria, admins both. Click a score to see the exact rubric text; tag the AI bootcamp sprint week or 6-month programme milestone, presentation type and evidence links; a presentation tracker (pending / partial / completed); candidates see their trend, strengths and areas to improve. Enforced and audited by database triggers |
| **Coach workflow** | Coach dashboard with sign-offs owed; approval inbox for batch stage approvals with one shared note; candidate-requested reviews; evidence documents linked to checklist items; target days per stage with "past target" flags |
| **Career tools** | Guided CV builder that produces a clean PDF; interview practice with an AI interviewer (or a question bank when AI is off); a "What's next" card on the roadmap |
| **Reports & privacy** | Programme reports (time per stage, placement rate by stream and cohort, time to placement) with CSV exports; stage audit trail as CSV or PDF; POPIA tools: download my data, deletion requests handled by an admin, a privacy notice at first sign-in |
| **Accounts & email** | Password reset by email (single-use, 30-minute links), email notifications through Resend, and a production mode with demo shortcuts switched off |
| **Live** | Server-Sent Events: tickets, notifications, roadmaps and the feed update without a refresh |
| **Cammy** | An assistant that wears each user's avatar, has 7 moods, gives role-specific first-sign-in walkthroughs and answers from live data in 5 languages |
| **Avatars** | Avatar studio with two art styles (Polished and the inclusive Classic), four looks, and badge-unlocked items |
| **Engagement** | XP, levels, 12 badges, a cohort feed with reactions, and birthday celebrations |
| **Accessibility** | High contrast, 4 text sizes, dyslexia and low-vision fonts, spacing, colour-blind-safe colours, reading guide, read-aloud, voice input, easy-read mode, keyboard shortcuts, screen-reader announcements, and a private accessibility-needs profile |
| **Languages** | English, isiZulu, isiXhosa, Afrikaans, Sepedi (translations awaiting native-speaker review) |
| **Email rules & sign-up** | Candidates and CAPACITI staff must use `@capaciti.org.za` addresses; candidates confirm their email before first sign-in. Recruitment companies request access with a company work email (no Gmail/Yahoo/Outlook or throwaway inboxes; the domain must accept mail), confirm it, and are approved by a Placement Specialist |
| **Security** | bcrypt, httpOnly SameSite=Strict JWT cookie, role checks on the server, temporary-password enforcement, rate limiting, parameterised SQL, Helmet CSP, sandboxed downloads |

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | HTML5, Tailwind CSS v4, vanilla JavaScript (ES modules, `fetch`), Server-Sent Events, Web Speech API |
| Backend | Node.js 22.13+ (tested on 24), Express 5, modular middleware (auth, validation, rate limiting, errors) |
| Database | PostgreSQL (Neon in production via `DATABASE_URL`; embedded PGlite for local development and tests), with foreign keys, CHECK constraints, PL/pgSQL triggers, row locks and explicit transactions. Uploaded files are stored in the database. |
| Security | `bcryptjs`, `jsonwebtoken`, `helmet`, `cookie-parser`, `dotenv` |
| Avatars | DiceBear (Avataaars by Pablo Stanley; toonHead by Johan Melin, CC BY 4.0) |
| Testing | Node's built-in test runner (76 tests: end-to-end API tests on an in-memory Postgres database, plus AI client tests) |

## Quick start

```bash
git clone https://github.com/rebeccacamissa/CapacitiTicketSystem.git
cd CapacitiTicketSystem
npm install
cp .env.example .env        # set JWT_SECRET; optional DATABASE_URL (Neon); DEMO_MODE=true enables one-click role sign-in
npm run db:reset            # create the schema and load demo data (embedded Postgres unless DATABASE_URL is set)
npm start                   # builds the CSS, then serves http://localhost:3000
```

| Role | Email | Password |
|---|---|---|
| Candidate | **Rebecca Adams** `rebecca.adams@capaciti.org.za` (supervisor Liyabona, tech champ Omphile, mentor Shadley). More candidates: `sipho.ndlovu@`, `zanele.mthembu@`, `kagiso.molefe@`, `amahle.zulu@` at `capaciti.org.za` | `Capaciti@2026` |
| Talent Development Coach | **Liyabona**, Talent Development Coach (Supervisor): `liyabona@capaciti.org.za` | `Capaciti@2026` |
| Tech Champ | **Omphile**, Software Lead Tech Champ & Tech Mentor: `omphile@capaciti.org.za` | `Capaciti@2026` |
| Support / Manager | **Bradley**, IT Support Coordinator · **Eudene**, LAN & Desktop Support (FIT Team) · **Tarryn**, Scrum Master (`<name>@capaciti.org.za`) | `Capaciti@2026` |
| Administrator | **Bianca**, Lead Talent Development Coach · **Shadley**, Tech Delivery Manager & Tech Mentor | `Capaciti@2026` |
| Placement Specialist | **Ehrin**, Placement Specialist: `ehrin@capaciti.org.za` | `Capaciti@2026` |
| Host Company | **Thandi Khumalo**, Talent Acquisition Lead, Ubuntu Analytics: `thandi@ubuntuanalytics.co.za` | `Capaciti@2026` |

The one-click demo buttons and the "Preview as" switcher use Rebecca, Liyabona, Omphile, Bradley, Bianca, Ehrin and Thandi.

| Script | Purpose |
|---|---|
| `npm start` / `npm run dev` | Run the app (`dev` restarts automatically on changes) |
| `npm test` / `npm run test:report` | Run the API tests / write the full report |
| `npm run demo:illegal` | Show that the database blocks illegal ticket and stage changes using raw SQL |
| `npm run db:copy-sqlite` | Copy data from an older SQLite database (`data/capaciti.db`) into Postgres |
| `npm run db:reset` / `npm run db:seed` | Reset and reseed the database / seed only if empty |
| `npm run i18n` | Rebuild translation dictionaries from `i18n-source/` |
| `npm run build:css` / `npm run watch:css` | Build or watch the Tailwind CSS |
| `npm run start:prod` | Production start: seed if empty, then serve |

## Documentation

| Document | Contents |
|---|---|
| [API documentation](docs/API.md) | Every endpoint with access rules, request and response formats, and error codes |
| [Database design](docs/DATABASE.md) | ER diagram (Mermaid), table groups, constraints and the triggers behind the state machine |
| [User roles](docs/USER-ROLES.md) | The seven roles (Candidate, Talent Development Coach, Tech Champ, Support / Manager, Administrator, Placement Specialist, Host Company): stage rights, sign-offs, presentation scorecards, permission matrix and walk-throughs |
| [Testing evidence](docs/TESTING.md) | Automated test list and results, database enforcement demo, manual checks, bugs fixed |
| [Screenshots](docs/SCREENSHOTS.md) | 29 annotated screens across all seven roles, themes, languages and mobile |
| [Deployment and GitHub](docs/DEPLOYMENT.md) | Render blueprint, Docker, environment variables, repository setup, submission checklist |
| [Limitations and roadmap](docs/LIMITATIONS-AND-ROADMAP.md) | Known limitations and short-, medium- and long-term recommendations |

## Project structure

```
capaciti-support/
├── server/
│   ├── app.js, server.js           Express app (Helmet CSP, routing, static files) and bootstrap
│   ├── config/                     env, reference lists, accessibility needs
│   ├── db/                         schema.sql (tables, triggers, reference data), connection, seed
│   ├── middleware/                 auth (JWT + RBAC), validate, rateLimit, errorHandler
│   ├── realtime/                   Server-Sent Events hub
│   ├── i18n/                       generated server dictionaries (Cammy)
│   └── modules/
│       ├── auth/          [A]      register, login, temporary passwords, demo sign-in
│       ├── requests/      [B]      requests, reference generator, search, attachments, ratings
│       ├── workflow/      [C]      state machine rules, transaction pipeline, audit engine
│       ├── analytics/     [D]      dashboard metrics
│       ├── progress/      [D]      candidate roadmap
│       ├── admin/                  users, roles, categories
│       ├── people/                 profiles, birthdays, notifications, candidate records
│       ├── engage/                 XP, badges, feed, preferences, search
│       ├── avatar/                 avatar catalogue and DiceBear renderer
│       └── cammy/                  Cammy assistant
├── public/                         HTML pages, js/ (pages, components, i18n, a11y), assets/
├── src/tailwind.css                design tokens (CAPACITI palette), themes, accessibility CSS
├── i18n-source/                    translation source: one English line next to its 4 translations
├── tests/                          end-to-end API tests
├── scripts/                        DB enforcement demo, i18n build
├── docs/                           documentation, screenshots, test evidence
└── Dockerfile, render.yaml         deployment
```

`[A]` to `[D]` are the group members' areas of ownership: Auth and Roles; Candidate Module and Search; State Machine and Audit; Dashboards and Analytics.

## Credits and licences

- **Brand:** CAPACITI logo and Colour Palette 4 belong to CAPACITI (UVU Africa).
- **Avatar art:**
  - [Avataaars](https://avataaars.com) by Pablo Stanley (free for personal and commercial use);
  - [toonHead](https://www.figma.com/community/file/1589627891082866389) by Johan Melin ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/));
  - both rendered with [DiceBear](https://www.dicebear.com).
- **Fonts:** Poppins, Space Grotesk, Lexend and Atkinson Hyperlegible (Google Fonts, SIL Open Font License).
