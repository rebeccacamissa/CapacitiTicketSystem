// Presentations: the tracker (who has been scored for a presentation) and each
// candidate's scorecard history. TDCs and Tech Champs score their streams; admins score
// anyone; support and Placement Specialists view (read-only).
import { api } from '../api.js';
import { initPage } from '../layout.js';
import { esc, toast, setBusy, showFieldErrors, openModal, t } from '../ui.js';
import { icon } from '../icons.js';
import { onLive } from '../live.js';
import { stageBadge } from '../components/stage-ui.js';
import {
  loadRubric, scoreFormHtml, wireScoreForm, readScoreForm, validateScoreForm, summaryTilesHtml, trendChartHtml, wireTrendChart,
  insightsHtml, weeksTableHtml, cardHtml, historyHtml, weekLabel,
} from '../components/scorecard.js';

const user = await initPage({ roles: ['tdc', 'tech_champ', 'admin', 'support', 'placement_specialist'] });
const canScore = ['tdc', 'tech_champ', 'admin'].includes(user.role);
const { rubric, milestones } = await loadRubric();
const allowed = { tdc: ['attendance', 'communication'], tech_champ: ['accountability', 'creativity_ownership', 'project_delivery', 'tech'] }[user.role] || rubric.criteria.map((c) => c.key);
const params = new URLSearchParams(location.search);
const filter = document.getElementById('tr-filter');
let candidates = [];
let tracker = null;
let focus = Number(params.get('candidate')) || null;

document.getElementById('tr-scope').textContent = {
  tdc: t('Candidates in your streams. You score Attendance and Communication (Candidate Manager); the Tech Champ scores the Tech Team criteria.'),
  tech_champ: t('Candidates in your streams. You score Accountability, Creativity and Ownership, Project Delivery and Tech; the TDC scores Attendance and Communication.'),
  admin: t('Every candidate. As an administrator you can score both the Candidate Manager and Tech Team criteria.'),
  support: t('Every candidate (view only).'),
  placement_specialist: t('Candidates in the Work Ready pool (view only).'),
}[user.role];
document.getElementById('tr-new').classList.toggle('hidden', !canScore);

filter.track.innerHTML = rubric.tracks.map((tr) => `<option value="${tr.key}">${esc(t(tr.label))}</option>`).join('');
filter.track.value = params.get('track') || 'programme';
function fillMilestones() {
  const tr = rubric.tracks.find((x) => x.key === filter.track.value);
  filter.week.max = tr.maxWeek;
  if (Number(filter.week.value) > tr.maxWeek) filter.week.value = tr.maxWeek;
  filter.milestone.innerHTML = `<option value="">${t('Any presentation in this week')}</option>${milestones.filter((m) => m.track === tr.key && m.weekNumber).map((m) => `<option value="${m.key}">${weekLabel(m.track, m.weekNumber)}: ${esc(m.title)}</option>`).join('')}`;
}
fillMilestones();

// ---- Tracker --------------------------------------------------------------------------
const statusChip = (g, label) => (g
  ? `<span class="badge ${g.complete ? 'bg-ok/15 text-ok' : 'bg-warn/15 text-warn'}">${icon(g.complete ? 'checkCircle' : 'clock', 'h-3 w-3')}${g.total}/${g.max}<span class="sr-only"> ${label}${g.complete ? '' : `, ${g.scored} of ${g.of} scored`}</span></span>${g.complete ? '' : `<span class="ml-1 text-xs text-white/50">${g.scored}/${g.of}</span>`}`
  : `<span class="badge bg-white/10 text-white/60">${icon('clock', 'h-3 w-3')}${t('Pending')}</span>`);
const spark = (history) => history.slice(-8).map((h) => `<span class="inline-block w-1.5 rounded-sm align-bottom ${h.complete ? '' : 'opacity-55'}" style="height:${Math.max(3, Math.round(h.percentage / 5))}px;background:var(--color-chart)" title="${weekLabel(h.track, h.weekNumber)}: ${h.percentage}%"></span>`).join('<span class="inline-block w-0.5"></span>');

async function loadTracker() {
  const ms = milestones.find((m) => m.key === filter.milestone.value);
  if (ms?.weekNumber) filter.week.value = ms.weekNumber;
  tracker = await api('/scorecards/tracker', { query: { track: filter.track.value, week: Number(filter.week.value) || 1, milestone: filter.milestone.value || undefined } });
  const s = tracker.summary;
  document.getElementById('tr-summary').innerHTML = [[t('Candidates'), s.candidates, 'users'], [t('Completed'), s.completed, 'checkCircle'], [t('Partly scored'), s.partial, 'hourglass'], [t('Pending'), s.pending, 'clock']]
    .map(([l, n, ic]) => `<div class="rounded-2xl border border-white/10 bg-white/[0.04] p-4"><p class="flex items-center gap-2 text-xs text-white/60">${icon(ic, 'h-4 w-4 text-salmon-50')}${l}</p><p class="mt-1 font-display text-3xl font-semibold tabular-nums">${n}</p></div>`).join('');
  renderRows();
  if (!candidates.length) {
    candidates = tracker.rows.map((r) => ({ id: r.id, fullName: r.fullName, stream: r.stream }));
    const pick = document.getElementById('cand-pick');
    pick.innerHTML = candidates.length ? candidates.map((c) => `<option value="${c.id}">${esc(c.fullName)}${c.stream ? ` · ${esc(c.stream)}` : ''}</option>`).join('') : `<option value="">${t('No candidates in your scope')}</option>`;
    if (!focus || !candidates.some((c) => c.id === focus)) focus = candidates[0]?.id || null;
    if (focus) pick.value = String(focus);
    loadCandidate();
  }
}

function renderRows() {
  const want = filter.status.value;
  const rows = tracker.rows.filter((r) => !want || r.status === want);
  document.getElementById('tr-rows').innerHTML = rows.length ? rows.map((r) => {
    const mine = r.scorecardIds.find((s) => s.canEdit && (user.role === 'admin' || s.evaluatorRole === user.role));
    return `<tr>
      <td class="py-3 pr-3"><span class="block font-medium">${esc(r.fullName)}</span><span class="flex flex-wrap items-center gap-1 text-xs text-white/55">${esc(r.stream || '')}${r.cohort ? ` · ${esc(r.cohort)}` : ''} ${stageBadge(r.stage, rubricStage(r.stage))}</span></td>
      <td class="py-3 pr-3">${statusChip(r.candidateManager, t('Candidate Manager'))}</td>
      <td class="py-3 pr-3">${statusChip(r.techTeam, t('Tech Team'))}</td>
      <td class="py-3 pr-3 tabular-nums">${r.percentage === null ? '<span class="text-white/40">–</span>' : `<strong>${r.percentage}%</strong> <span class="text-xs text-white/50">${r.total}/${r.max}</span>`}${r.evidenceCount ? ` <span class="text-xs text-white/50">${icon('paperclip', 'h-3 w-3 inline')}${r.evidenceCount}</span>` : ''}</td>
      <td class="py-3 pr-3"><span class="flex h-6 items-end" aria-label="${t('{n} presentations, average {avg}%', { n: r.history.length, avg: r.average ?? 0 })}">${spark(r.history)}</span>${r.average !== null ? `<span class="text-xs text-white/50">${t('avg')} ${r.average}%</span>` : ''}</td>
      <td class="py-3 text-right"><span class="flex flex-wrap justify-end gap-1">
        ${canScore ? `<button type="button" class="btn ${mine ? 'btn-ghost' : 'btn-primary'} btn-sm" data-score="${r.id}" ${mine ? `data-edit="${mine.id}"` : ''}>${mine ? t('Edit score') : t('Score')}</button>` : ''}
        <button type="button" class="btn btn-ghost btn-sm" data-view="${r.id}">${t('History')}</button></span></td>
    </tr>`;
  }).join('') : `<tr><td colspan="6" class="py-6 text-center text-white/55">${t('No candidates match.')}</td></tr>`;
}
const STAGE_LABEL = { enrolled: 'Enrolled', training: 'In Training', work_ready: 'Work Ready', placed: 'Placed', completed: 'Completed' };
const rubricStage = (k) => STAGE_LABEL[k] || k;

filter.addEventListener('change', (e) => {
  if (e.target.name === 'track') { fillMilestones(); filter.week.value = 1; }
  if (e.target.name === 'week') filter.milestone.value = '';
  if (e.target.name === 'status') return renderRows();
  loadTracker().catch((err) => toast(err.message, 'error'));
});
document.getElementById('tr-rows').addEventListener('click', async (e) => {
  const s = e.target.closest('[data-score]');
  if (s) {
    if (s.dataset.edit) return openEdit(Number(s.dataset.edit));
    return openScore({ candidateId: Number(s.dataset.score), track: filter.track.value, weekNumber: Number(filter.week.value), milestoneKey: filter.milestone.value || undefined });
  }
  const v = e.target.closest('[data-view]');
  if (v) {
    focus = Number(v.dataset.view);
    document.getElementById('cand-pick').value = String(focus);
    await loadCandidate();
    document.getElementById('cand').scrollIntoView({ behavior: 'smooth' });
  }
});
document.getElementById('tr-new').addEventListener('click', () => openScore({ candidateId: focus, track: filter.track.value, weekNumber: Number(filter.week.value), milestoneKey: filter.milestone.value || undefined }));

// ---- Score / edit drawer --------------------------------------------------------------
function openScore(preset) {
  const m = openModal(`<div class="p-6"><h2 class="text-xl">${t('Presentation scorecard')}</h2>
    <p class="mt-1 text-sm text-white/60">${t('Click a score from 1 to 5 to see the exact rubric description for that level.')}</p>
    <div class="mt-5">${scoreFormHtml({ rubric, milestones, allowed, candidates, preset })}</div></div>`, { wide: true });
  wire(m, null);
}

async function openEdit(id) {
  const data = await api(`/candidates/${cardCandidate(id)}/scorecards`).catch(() => null);
  const card = data?.scorecards.find((s) => s.id === id);
  if (!card) return toast(t('Scorecard not found'), 'error');
  const crit = { tdc: ['attendance', 'communication'], tech_champ: ['accountability', 'creativity_ownership', 'project_delivery', 'tech'] }[card.evaluatorRole] || rubric.criteria.map((c) => c.key);
  const m = openModal(`<div class="p-6"><h2 class="text-xl">${t('Edit scorecard')}: ${esc(card.candidateName)}</h2>
    <p class="mt-1 text-sm text-white/60">${t('Scored by {name}', { name: esc(card.evaluatorName) })}. ${t('Every change is kept in the scorecard history.')}</p>
    <div class="mt-5">${scoreFormHtml({ rubric, milestones, allowed: crit, existing: card })}</div></div>`, { wide: true });
  wire(m, card);
}
const cardCandidate = (id) => (tracker?.rows.find((r) => r.scorecardIds.some((s) => s.id === id))?.id) || focus;

function wire(m, existing) {
  const form = m.el.querySelector('[data-score-form]');
  wireScoreForm(form, { rubric, milestones });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = readScoreForm(form);
    if (existing) { body.weekNumber = existing.weekNumber; }
    const errs = validateScoreForm(form, body);
    if (!showFieldErrors(form, errs)) { toast(Object.values(errs)[0], 'error'); return; }
    const btn = form.querySelector('.btn-primary');
    setBusy(btn, true, 'Saving…');
    try {
      const out = existing
        ? await api(`/scorecards/${existing.id}`, { method: 'PUT', body })
        : await api('/scorecards', { method: 'POST', body });
      m.close();
      toast(t('Scorecard saved: {total}/{max} ({pct}%)', { total: out.scorecard.totalScore, max: out.scorecard.maxScore, pct: out.scorecard.percentageScore }), 'success');
      focus = out.scorecard.candidateId;
      document.getElementById('cand-pick').value = String(focus);
      await Promise.all([loadTracker(), loadCandidate()]);
    } catch (err) {
      setBusy(btn, false);
      showFieldErrors(form, err.details?.fields || {});
      toast(err.message, 'error');
      if (err.code === 'SCORECARD_EXISTS' && err.details?.scorecardId) { m.close(); openEdit(err.details.scorecardId); }
    }
  });
}

// ---- Candidate progress ----------------------------------------------------------------
async function loadCandidate() {
  const body = document.getElementById('cand-body');
  if (!focus) { body.innerHTML = ''; return; }
  const d = await api(`/candidates/${focus}/scorecards`);
  body.innerHTML = `
    ${summaryTilesHtml(d.trend)}
    <div><h3 class="text-sm font-semibold">${t('Score per presentation')}</h3><div class="mt-2">${trendChartHtml(d.weeks, { width: body.clientWidth })}</div></div>
    ${d.weeks.length ? `<div>${insightsHtml(d.insights)}</div><div><h3 class="text-sm font-semibold">${t('Scores per presentation')}</h3><div class="mt-2">${weeksTableHtml(d.weeks, rubric)}</div></div>` : ''}
    <div><h3 class="text-sm font-semibold">${t('Scorecards')}</h3>
      <ul class="mt-2 space-y-3">${d.scorecards.length ? d.scorecards.map((s) => cardHtml(s, rubric, { canEdit: true })).join('') : `<li class="text-sm text-white/55">${t('No scorecards yet.')}</li>`}</ul></div>`;
  wireTrendChart(body, d.weeks);
}
document.getElementById('cand-pick').addEventListener('change', (e) => { focus = Number(e.target.value); history.replaceState(null, '', `?candidate=${focus}`); loadCandidate(); });
document.getElementById('cand-body').addEventListener('click', async (e) => {
  const ed = e.target.closest('[data-edit-card]');
  if (ed) return openEdit(Number(ed.dataset.editCard));
  const h = e.target.closest('[data-card-history]');
  if (h) {
    const { history: rows } = await api(`/scorecards/${h.dataset.cardHistory}/history`);
    openModal(`<div class="p-6"><h2 class="text-xl">${t('Scorecard history')}</h2><p class="mt-1 text-sm text-white/60">${t('Every create and update is recorded and cannot be changed.')}</p><div class="mt-4">${historyHtml(rows, rubric)}</div>
      <div class="mt-5 flex justify-end"><button type="button" class="btn btn-ghost" data-close>${t('Close')}</button></div></div>`);
  }
});

await loadTracker();
onLive('people', () => Promise.all([loadTracker(), loadCandidate()]).catch(() => {}));
