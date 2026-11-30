// Talent overview. Placement Specialists: the cross-cohort Work Ready pool, interviews and
// host feedback. Host companies: Work Ready candidates who chose to be visible.
import { api } from '../api.js';
import { initPage } from '../layout.js';
import { icon } from '../icons.js';
import { esc, t, fmtRelative } from '../ui.js';

const user = await initPage({ roles: ['placement_specialist', 'host_company'] });
const host = user.role === 'host_company';
document.getElementById('talent-chip').textContent = host ? t('Host company') : t('Placement Specialist');
document.getElementById('talent-intro').textContent = host
  ? t('Browse Work Ready CAPACITI candidates who chose to make their profile visible. Shortlist people you like and leave feedback; your Placement Specialist arranges the interviews.')
  : t('The Work Ready pool across every cohort, including candidates whose profile is not visible to employers yet. Arrange interviews and record placements.');
document.getElementById('fb-help').textContent = host
  ? t('Feedback you have shared with the CAPACITI placement team.')
  : t('What host companies are saying about candidates in the pool.');

const [data, { feedback }] = await Promise.all([api('/talent/summary'), api('/talent/feedback')]);
const metrics = host
  ? [['Visible candidates', data.visibleProfiles, 'users'], ['On my shortlist', data.shortlisted, 'star'], ['Streams', data.activeStreams, 'chart'], ['Feedback given', feedback.length, 'chat']]
  : [['Work Ready now', data.workReadyCandidates, 'checkCircle'], ['Not visible to employers', data.hiddenProfiles, 'lock'], ['Placed or completed', data.placedCandidates, 'flag'], ['Pending interviews', data.pendingInterviews, 'calendar']];
document.getElementById('talent-kpis').innerHTML = metrics.map(([label, count, symbol]) => `
  <article class="card">
    <p class="flex items-center gap-2 text-sm text-white/60">${icon(symbol, 'h-4 w-4 text-salmon-50')}${t(label)}</p>
    <p class="mt-3 font-display text-4xl font-semibold tabular-nums">${count}</p>
  </article>`).join('');

const stars = (n) => (n ? `<span class="text-salmon-50" aria-label="${t('{n} out of 5', { n })}">${'★'.repeat(n)}<span class="text-white/25">${'★'.repeat(5 - n)}</span></span>` : '');
document.getElementById('talent-feedback').innerHTML = feedback.length ? feedback.slice(0, 8).map((f) => `
  <li class="rounded-2xl border border-white/10 bg-white/[0.03] p-3">
    <div class="flex flex-wrap items-center gap-2 text-sm">
      <a href="/candidate-profiles?id=${f.candidateId}" class="font-semibold hover:underline">${esc(f.candidateName)}</a>
      ${stars(f.rating)}
      <span class="ml-auto text-xs text-white/50">${fmtRelative(f.createdAt)}</span>
    </div>
    <p class="mt-1 text-sm text-white/80" translate="no">${esc(f.feedback)}</p>
    ${host ? '' : `<p class="mt-1 text-xs text-white/50">${esc(f.hostName)}${f.company ? ` · ${esc(f.company)}` : ''}</p>`}
  </li>`).join('')
  : `<li class="rounded-2xl border border-dashed border-white/15 p-6 text-center text-sm text-white/55">${t('No feedback yet.')}</li>`;
