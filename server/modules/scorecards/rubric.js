'use strict';
/**
 * CapaCiTi - Candidate Weekly Scorecard Rubrics (presentation grading).
 * Six criteria scored 1-5, in two evaluator groups. Texts are verbatim from the rubric.
 *
 *   candidate_manager  scored by the candidate's Talent Development Coach (or an admin)
 *   tech_team          scored by the candidate's Tech Champ (or an admin)
 */

const GROUPS = [
  { key: 'candidate_manager', label: 'Candidate Manager', scoredBy: ['tdc', 'admin'] },
  { key: 'tech_team', label: 'Tech Team', scoredBy: ['tech_champ', 'admin'] },
];

const CRITERIA = [
  {
    key: 'attendance', label: 'Attendance', group: 'candidate_manager',
    levels: {
      1: "Candidate - Only attended 1 day (X3 Check-In's)",
      2: "Candidate - Only attended 2 days (X6 Check-In's)",
      3: "Candidate - Only attended 3 days (X9 Check-In's)",
      4: "Candidate - Only attended 4 days (X12 Check-In's)",
      5: "Candidate - Attended 5 days (X15 Check-In's)",
    },
  },
  {
    key: 'communication', label: 'Communication', group: 'candidate_manager',
    levels: {
      1: 'Does not participate, ask questions or engage with content - is nonresponsive and disinterested',
      2: "Is reactive in responses and only interacts when engaged. Meets minimum requirements of content only and doesn't delve beyond what is required.",
      3: 'Asks some questions and shows understanding of content, shows some interaction and curiosity out of own initiative (on 3 or more occasions)',
      4: "Often communicates in a way that encourages further exploration of self, group and topics. Is actively engaged but doesn't really move beyond content that is provided. Is proactive",
      5: 'Ask questions that show deep thinking, goes beyond provided content, is curious, engages with the group and CM in a thoughtful way',
    },
  },
  {
    key: 'accountability', label: 'Accountability', group: 'tech_team',
    levels: {
      1: 'Minimal Accountability: Candidate shows little to no effort in understanding the work with an assessment result of 0% to 20%. Limited engagement and responsibility for their learning and process.',
      2: 'Limited Accountability: Candidate displays occasional engagement but lack consistency with an assessment result of 20% to 40%. Show Intermittent interest in understanding the work. Candidates lacks consistently engage with tasks and course material',
      3: 'Moderate Accountability: Candidates demonstrate a reasonable level of engagement with an assessment result of 40% to 60%. Acknowledges mistakes and learns from them, can action constructive criticism well.',
      4: 'Strong Accountability: Candidates consistently engage with tasks and course material. Taking initiative to seek clarification when needed and actively participate in discussions. Shows a strong commitment to understanding the work with an assessment result of 60% to 80%.',
      5: 'Exceptional Accountability: Listens to the ideas of others and changes opinion if necessary. Acknowledges mistakes and takes ownership. Drives own learning and encourages others. Candidate exhibits outstanding accountability for their learning with an assessment result of 80%+',
    },
  },
  {
    key: 'creativity_ownership', label: 'Creativity and Ownership', group: 'tech_team',
    levels: {
      1: 'Not meeting the provided brief set out in the LMS',
      2: 'Meeting parts of the brief, but not in its entirety (some elements missing)',
      3: 'Carrying out instructions as per the brief provided, no less or no extra',
      4: 'Showing some initiative to research and improve on the brief provided',
      5: 'Showing initiative to research and enhance the provided brief to add additional interactivity/design/functionality',
    },
  },
  {
    key: 'project_delivery', label: 'Project Delivery', group: 'tech_team',
    levels: {
      1: 'Team was not able to work effectively together, sprint was not met for the week',
      2: 'Challenges faced in terms of meeting sprint and/or communication within the team',
      3: 'Sprint was met and team worked well together to achieve desired weekly outcomes',
      4: null, // No rubric text in the chart: score 4 is allowed, with an optional note.
      5: 'Team exceeded expectations regarding team work and sprint for the week, adding in functionality/interactivity/design',
    },
  },
  {
    key: 'tech', label: 'Tech', group: 'tech_team',
    levels: {
      1: 'No submission of tasks and weekly sprints.',
      2: 'Work was submitted not of a workplace appropriate standard.',
      3: 'Work submitted, was good, some effort made',
      4: 'Work submitted was of a high standard. The individual overdelivers',
      5: 'Individual work is of the highest standard. Candidate is workready',
    },
  },
];

/** Presentation types evaluators can tag a scorecard with. */
const PRESENTATION_TYPES = [
  { key: 'sprint_demo', label: 'Sprint Demo' },
  { key: 'technical_walkthrough', label: 'Technical Walkthrough' },
  { key: 'milestone_demo', label: 'Milestone Demo' },
  { key: 'progress_review', label: 'Progress Review' },
  { key: 'capstone_showcase', label: 'Capstone / Industry Showcase' },
  { key: 'career_brand_review', label: 'Career Brand & Portfolio Review' },
];

/** Tracks: the short AI bootcamp (4 sprint weeks) and the 6-month programme (26 weeks). */
const TRACKS = [
  { key: 'bootcamp', label: 'AI Bootcamp / Skill Accelerator', maxWeek: 4 },
  { key: 'programme', label: '6-month programme', maxWeek: 26 },
];

/** Deliverable evidence links shown with a scorecard. */
const EVIDENCE_KINDS = [
  { key: 'github', label: 'GitHub repository' },
  { key: 'demo', label: 'Live demo / deployment' },
  { key: 'documentation', label: 'Documentation' },
  { key: 'cv', label: 'CV' },
  { key: 'linkedin', label: 'LinkedIn' },
  { key: 'portfolio', label: 'Portfolio' },
  { key: 'tech_profile', label: 'One-page tech profile' },
  { key: 'other', label: 'Other' },
];

const NO_TEXT = 'No rubric description is given for this level. Add a note to explain the score.';
const MIN_SCORE = 1;
const MAX_SCORE = 5;
const MAX_WEEK = 26; // 6-month programme
const CRITERIA_KEYS = CRITERIA.map((c) => c.key);

/** Criteria this role may score (admins: all). */
function criteriaFor(role) {
  const groups = GROUPS.filter((g) => g.scoredBy.includes(role)).map((g) => g.key);
  return CRITERIA.filter((c) => groups.includes(c.group)).map((c) => c.key);
}

/** The structured rubric for the API and UI. */
function definition() {
  return {
    title: 'CapaCiTi - Candidate Weekly Scorecard Rubrics',
    scale: { min: MIN_SCORE, max: MAX_SCORE },
    maxWeek: MAX_WEEK,
    maxTotal: CRITERIA.length * MAX_SCORE,
    tracks: TRACKS,
    presentationTypes: PRESENTATION_TYPES,
    evidenceKinds: EVIDENCE_KINDS,
    groups: GROUPS.map((g) => ({ ...g, criteria: CRITERIA.filter((c) => c.group === g.key).map((c) => c.key) })),
    criteria: CRITERIA.map((c) => ({
      key: c.key, label: c.label, group: c.group,
      levels: [1, 2, 3, 4, 5].map((n) => ({ score: n, description: c.levels[n], hasDescription: !!c.levels[n], fallback: c.levels[n] ? undefined : NO_TEXT })),
    })),
  };
}

module.exports = { GROUPS, CRITERIA, CRITERIA_KEYS, MIN_SCORE, MAX_SCORE, MAX_WEEK, TRACKS, PRESENTATION_TYPES, EVIDENCE_KINDS, criteriaFor, definition };
