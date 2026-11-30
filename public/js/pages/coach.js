// Coach dashboard for Talent Development Coaches (TDC) and Tech Champs: their streams,
// the Work Ready sign-offs they owe, and candidates ready for a stage review.
import { api } from '../api.js';
import { initPage, ROLE_LABEL } from '../layout.js';
import { esc, countUp, t } from '../ui.js';
import { icon } from '../icons.js';
import { onLive } from '../live.js';
import { stageBadge, evidenceBar, candidateCell, signoffChips } from '../components/stage-ui.js';

const user = await initPage({ roles: ['tdc', 'tech_champ'] });
const myKind = user.role === 'tech_champ' ? 'technical' : 'professional';
document.getElementById('fac-hello').textContent = t('Hi {name}, here are your streams', { name: user.firstName });
document.getElementById('coach-role').textContent = ROLE_LABEL[user.role];
document.getElementById('coach-duty').textContent = user.role === 'tech_champ'
  ? t('You give the technical sign-off for Work Ready and can approve Enrolled to In Training and In Training to Work Ready.')
  : t('You give the professional sign-off for Work Ready, approve stage moves, and are the only coach who can move a candidate back (with a reason).');
document.getElementById('signoff-help').textContent = user.role === 'tech_champ'
  ? t('Candidates In Training without your technical sign-off.')
  : t('Candidates In Training without your professional sign-off.');
const filter = document.getElementById('fac-filter');
let data;

async function load() {
  const [list, pipe] = await Promise.all([api('/stages/candidates'), api('/stages/pipeline')]);
  data = list;
  document.getElementById('fac-streams').innerHTML = list.streams?.length
    ? list.streams.map((s) => `<span class="chip mr-1 mb-1">${esc(s)}</span>`).join('')
    : t('You are not assigned to a stream yet. Ask an administrator to assign you.');

  const owed = list.candidates.filter((c) => c.signoffs && !c.signoffs[myKind]);
  const kpis = [
    ['Candidates', pipe.total, 'users'],
    ['Awaiting my sign-off', owed.length, 'checkCircle'],
    ['Awaiting review', pipe.awaitingReview, 'hourglass'],
    ['Past stage target', pipe.overdue, 'clock'],
  ];
  document.getElementById('fac-kpis').innerHTML = kpis.map(([label, n, ic]) => `
    <article class="card"><p class="flex items-center gap-2 text-sm text-white/60">${icon(ic, 'h-4 w-4 text-salmon-50')}${t(label)}</p>
      <p class="mt-3 font-display text-4xl font-semibold tabular-nums" data-count="${n}">0</p></article>`).join('');
  countUp(document.getElementById('fac-kpis'));

  document.getElementById('fac-signoff').innerHTML = owed.length ? owed.map((c) => `
    <li><a href="/stage-decisions?candidate=${c.id}" class="block rounded-2xl border border-purple/30 bg-purple/[0.08] p-3 transition hover:bg-purple/15">
      ${candidateCell(c)}<span class="mt-2 flex flex-wrap items-center gap-1 pl-12 text-xs">${signoffChips(c.signoffs)}</span></a></li>`).join('')
    : `<li class="rounded-2xl border border-dashed border-white/15 p-6 text-center text-sm text-white/55">${t('No sign-offs waiting for you.')}</li>`;

  const ready = list.candidates.filter((c) => c.readyForReview || c.reviewRequested);
  document.getElementById('fac-ready').innerHTML = ready.length ? ready.map((c) => `
    <li><a href="/stage-decisions?candidate=${c.id}" class="block rounded-2xl border border-ok/25 bg-ok/[0.06] p-3 transition hover:bg-ok/10">
      ${candidateCell(c)}<span class="mt-2 flex flex-wrap items-center gap-1 pl-12 text-xs text-white/70">${stageBadge(c.stage, c.stageLabel)}${icon('arrowRight', 'h-3.5 w-3.5')}${stageBadge(c.nextStage.key, c.nextStage.label)}</span></a></li>`).join('')
    : `<li class="rounded-2xl border border-dashed border-white/15 p-6 text-center text-sm text-white/55">${t('Nobody is waiting for a review right now.')}</li>`;

  if (!filter.options.length) {
    filter.innerHTML = `<option value="">${t('All stages')}</option>${list.stages.map((s) => `<option value="${s.key}">${esc(t(s.label))}</option>`).join('')}`;
  }
  renderRows();
}

function renderRows() {
  const rows = data.candidates.filter((c) => !filter.value || c.stage === filter.value);
  document.getElementById('fac-rows').innerHTML = rows.length ? rows.map((c) => `
    <tr>
      <td class="py-3 pr-3">${candidateCell(c)}</td>
      <td class="py-3 pr-3 text-white/70">${esc(c.stream || '')}</td>
      <td class="py-3 pr-3">${stageBadge(c.stage, c.stageLabel)}${c.readyForReview ? ` <span class="badge bg-ok/15 text-ok">${t('Ready')}</span>` : ''}${c.reviewRequested ? ` <span class="badge bg-salmon/20 text-salmon-50">${t('Review requested')}</span>` : ''}${c.overdue ? ` <span class="badge bg-warn/15 text-warn" title="${t('{days} days in stage (target {target})', { days: c.daysInStage, target: c.targetDays })}">${t('{days} days', { days: c.daysInStage })}</span>` : ''}
        ${c.signoffs ? `<span class="mt-1 flex flex-wrap gap-1">${signoffChips(c.signoffs)}</span>` : ''}</td>
      <td class="py-3 pr-3">${evidenceBar(c.evidenceDone, c.evidenceTotal)}</td>
      <td class="py-3 text-right"><span class="flex flex-col items-end gap-1">
        <a href="/candidates?id=${c.id}" class="btn btn-ghost btn-sm">${t('Evidence')}</a>
        ${c.nextStage ? `<a href="/stage-decisions?candidate=${c.id}" class="btn btn-ghost btn-sm">${t('Review stage')}</a>` : ''}
      </span></td>
    </tr>`).join('') : `<tr><td colspan="5" class="py-6 text-center text-white/55">${t('No candidates at this stage.')}</td></tr>`;
}

filter.addEventListener('change', renderRows);
await load();
onLive('people', load);
