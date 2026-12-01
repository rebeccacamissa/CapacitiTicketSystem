// Candidate weekly scorecards (presentation grading): the interactive 1-5 rubric form,
// the score summary, the trend chart, strengths / areas to improve, and scorecard lists.
import { api } from '../api.js';
import { esc, fmtDate, fmtRelative, t } from '../ui.js';
import { icon } from '../icons.js';

let cached = null;
/** Rubric + presentation milestones (fetched once per page). */
export async function loadRubric() {
  if (!cached) cached = api('/scorecards/rubric');
  return cached;
}

const GROUP_SCORER = { candidate_manager: 'the Talent Development Coach', tech_team: 'the Tech Champ' };
export const weekLabel = (track, week) => (track === 'bootcamp' ? t('Bootcamp week {n}', { n: week }) : t('Week {n}', { n: week }));
const shortWeek = (track, week) => (track === 'bootcamp' ? `B${week}` : `W${week}`);
const pct = (n) => (n === null || n === undefined ? '–' : `${Number(n).toFixed(n % 1 ? 1 : 0)}%`);

/** A safe external link (only https links are stored). */
const link = (e, kinds) => `<a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer" class="inline-flex max-w-full items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-xs text-salmon-50 hover:bg-white/10">
  ${icon('paperclip', 'h-3 w-3 shrink-0')}<span class="truncate">${esc(e.label || kinds.find((k) => k.key === e.kind)?.label || t('Link'))}</span></a>`;

// ---- The scoring form --------------------------------------------------------------
/**
 * @param {object} o
 * @param {object} o.rubric      rubric definition
 * @param {object[]} o.milestones presentation milestones
 * @param {string[]} o.allowed   criteria this user may score
 * @param {object} [o.existing]  scorecard being edited
 * @param {object[]} [o.candidates] candidate picker options (omit when the candidate is fixed)
 * @param {object} [o.preset]    { candidateId, track, weekNumber, milestoneKey }
 */
export function scoreFormHtml({ rubric, milestones, allowed, existing = null, candidates = null, preset = {} }) {
  const ex = existing || {};
  const track = ex.track || preset.track || 'programme';
  const lockContext = !!existing;
  const scoreRow = (c) => {
    const val = ex.scores?.[c.key];
    return `<fieldset class="rounded-2xl border border-white/10 bg-white/[0.03] p-3" data-criterion="${c.key}">
      <legend class="px-1 text-sm font-semibold">${esc(t(c.label))}</legend>
      <div class="mt-1 grid grid-cols-5 gap-1.5" role="radiogroup" aria-label="${esc(t(c.label))} ${t('score')}">
        ${c.levels.map((l) => `<label class="cursor-pointer rounded-xl border border-white/15 py-2 text-center text-base font-semibold text-white/75 transition hover:border-white/40 has-[:checked]:border-transparent has-[:checked]:bg-gradient-to-r has-[:checked]:from-purple has-[:checked]:to-salmon has-[:checked]:text-snow has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-salmon" data-level="${l.score}">
          <input type="radio" class="sr-only" name="score_${c.key}" value="${l.score}" ${val === l.score ? 'checked' : ''}>${l.score}</label>`).join('')}
      </div>
      <p class="mt-2 min-h-[2.5rem] rounded-xl bg-white/[0.04] p-2 text-xs leading-relaxed text-white/75" data-desc-for="${c.key}" aria-live="polite">${t('Choose a score to see the rubric description.')}</p>
      <label class="mt-2 block"><span class="sr-only">${esc(t(c.label))} ${t('note')}</span>
        <textarea name="note_${c.key}" rows="1" maxlength="1000" spellcheck="true" class="field !py-1.5 text-sm" placeholder="${t('Optional note on {label}', { label: t(c.label) })}">${esc(ex.notes?.[c.key] || '')}</textarea></label>
      <p class="field-error" data-error-for="note_${c.key}"></p>
    </fieldset>`;
  };
  const groups = rubric.groups.map((g) => {
    const mine = g.criteria.filter((k) => allowed.includes(k));
    if (!mine.length) return `<p class="rounded-xl border border-dashed border-white/15 p-3 text-xs text-white/55">${icon('info', 'h-3.5 w-3.5 inline')} ${t('{group} criteria ({list}) are scored by {who}.', { group: t(g.label), list: g.criteria.map((k) => t(rubric.criteria.find((c) => c.key === k).label)).join(', '), who: t(GROUP_SCORER[g.key]) })}</p>`;
    return `<section aria-label="${esc(t(g.label))}"><h3 class="mb-2 text-xs font-semibold tracking-wider text-white/55 uppercase">${esc(t(g.label))}</h3>
      <div class="grid gap-3 md:grid-cols-2">${rubric.criteria.filter((c) => mine.includes(c.key)).map(scoreRow).join('')}</div></section>`;
  }).join('');
  const msOpts = (tr) => `<option value="">${t('No milestone (free label)')}</option>${milestones.filter((m) => m.track === tr).map((m) => `<option value="${m.key}" ${ex.milestoneKey === m.key || preset.milestoneKey === m.key ? 'selected' : ''}>${m.weekNumber ? `${weekLabel(m.track, m.weekNumber)}: ` : ''}${esc(m.title)}</option>`).join('')}`;
  const evidence = ex.evidence?.length ? ex.evidence : [{ kind: 'github', url: '' }];
  return `<form class="space-y-5" novalidate data-score-form>
    <div class="grid gap-3 sm:grid-cols-2">
      ${candidates ? `<div class="sm:col-span-2"><label class="field-label" for="sc-cand">${t('Candidate')}</label><select id="sc-cand" name="candidateId" class="field" ${lockContext ? 'disabled' : ''}>${candidates.map((c) => `<option value="${c.id}" ${Number(preset.candidateId || ex.candidateId) === c.id ? 'selected' : ''}>${esc(c.fullName)}${c.stream ? ` · ${esc(c.stream)}` : ''}</option>`).join('')}</select><p class="field-error" data-error-for="candidateId"></p></div>` : ''}
      <div><label class="field-label" for="sc-track">${t('Track')}</label><select id="sc-track" name="track" class="field" ${lockContext ? 'disabled' : ''}>${rubric.tracks.map((tr) => `<option value="${tr.key}" ${tr.key === track ? 'selected' : ''}>${esc(t(tr.label))}</option>`).join('')}</select></div>
      <div><label class="field-label" for="sc-week">${t('Week')}</label><input id="sc-week" name="weekNumber" type="number" inputmode="numeric" min="1" max="${rubric.tracks.find((x) => x.key === track).maxWeek}" class="field" value="${ex.weekNumber || preset.weekNumber || ''}" ${lockContext ? 'disabled' : ''} required><p class="field-error" data-error-for="weekNumber"></p></div>
      <div class="sm:col-span-2"><label class="field-label" for="sc-ms">${t('Presentation milestone')}</label><select id="sc-ms" name="milestoneKey" class="field">${msOpts(track)}</select><p class="field-error" data-error-for="milestoneKey"></p></div>
      <div><label class="field-label" for="sc-type">${t('Presentation type')}</label><select id="sc-type" name="presentationType" class="field">${rubric.presentationTypes.map((p) => `<option value="${p.key}" ${(ex.presentationType || 'sprint_demo') === p.key ? 'selected' : ''}>${esc(t(p.label))}</option>`).join('')}</select></div>
      <div><label class="field-label" for="sc-label">${t('Label')} <span class="font-normal text-white/50">(${t('optional')})</span></label><input id="sc-label" name="presentationLabel" maxlength="120" spellcheck="true" class="field" value="${esc(ex.presentationLabel || '')}" placeholder="${t('e.g. Sprint 3 demo')}"></div>
    </div>
    <p class="hidden rounded-xl border border-purple/30 bg-purple/[0.08] p-3 text-xs text-white/75" data-ms-info></p>
    ${groups}
    <section aria-labelledby="sc-ev-title"><h3 id="sc-ev-title" class="mb-2 text-xs font-semibold tracking-wider text-white/55 uppercase">${t('Deliverables evidence')}</h3>
      <ul class="space-y-2" data-evidence>${evidence.map((e, i) => evidenceRow(rubric, e, i)).join('')}</ul>
      <button type="button" class="btn btn-ghost btn-sm mt-2" data-add-evidence>${icon('plus', 'h-4 w-4')}${t('Add a link')}</button></section>
    <div><label class="field-label" for="sc-overall">${t('Overall presentation feedback')}</label>
      <textarea id="sc-overall" name="overallNote" rows="3" maxlength="2000" spellcheck="true" class="field" placeholder="${t('What went well, and what to work on next')}">${esc(ex.overallNote || '')}</textarea><p class="field-error" data-error-for="overallNote"></p></div>
    <label class="flex items-start gap-3 text-sm"><input type="checkbox" name="notesVisible" class="mt-0.5 h-4 w-4 accent-salmon" ${ex.notesVisible ? 'checked' : ''}>
      <span>${t('Share my notes and feedback with the candidate')}<span class="block text-xs text-white/55">${t('Scores are always visible to the candidate. Notes stay internal to staff unless you tick this.')}</span></span></label>
    <div class="sticky bottom-0 -mx-1 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-night/90 p-3 backdrop-blur">
      <p class="text-sm" data-live-total aria-live="polite"></p>
      <div class="flex gap-2"><button type="button" class="btn btn-ghost" data-close>${t('Cancel')}</button><button class="btn btn-primary btn-shine">${existing ? t('Save changes') : t('Submit scorecard')}</button></div>
    </div>
  </form>`;
}

function evidenceRow(rubric, e, i) {
  return `<li class="grid gap-2 sm:grid-cols-[11rem_1fr_auto]" data-ev-row>
    <label><span class="sr-only">${t('Evidence type')}</span><select name="ev_kind" class="field !py-1.5 text-sm">${rubric.evidenceKinds.map((k) => `<option value="${k.key}" ${k.key === e.kind ? 'selected' : ''}>${esc(t(k.label))}</option>`).join('')}</select></label>
    <label><span class="sr-only">${t('Evidence link')}</span><input name="ev_url" type="url" inputmode="url" maxlength="2048" class="field !py-1.5 text-sm" placeholder="https://" value="${esc(e.url || '')}"></label>
    <button type="button" class="btn btn-ghost btn-sm" data-remove-evidence aria-label="${t('Remove link')}">${icon('close', 'h-4 w-4')}</button>
    <p class="field-error sm:col-span-3" data-error-for="evidence_${i}"></p></li>`;
}

/** Wire the score buttons, rubric descriptions, live total, milestone defaults and evidence rows. */
export function wireScoreForm(form, { rubric, milestones }) {
  const describe = (key) => {
    const c = rubric.criteria.find((x) => x.key === key);
    const out = form.querySelector(`[data-desc-for="${key}"]`);
    const checked = form.querySelector(`input[name="score_${key}"]:checked`);
    const show = (lvl, preview) => {
      out.innerHTML = `<strong class="text-white">${lvl.score} · </strong>${esc(lvl.description || lvl.fallback)}${preview ? ` <span class="text-white/45">(${t('preview')})</span>` : ''}`;
      out.classList.toggle('text-warn', !lvl.hasDescription);
      const note = form.querySelector(`[name="note_${key}"]`);
      if (note) note.placeholder = !lvl.hasDescription && !preview ? t('Please explain this score (the rubric has no text for this level)') : t('Optional note on {label}', { label: t(c.label) });
    };
    if (checked) show(c.levels[Number(checked.value) - 1], false);
    else out.textContent = t('Choose a score to see the rubric description.');
    return show;
  };
  form.querySelectorAll('[data-criterion]').forEach((fs) => {
    const key = fs.dataset.criterion;
    const c = rubric.criteria.find((x) => x.key === key);
    describe(key);
    fs.querySelectorAll('[data-level]').forEach((lab) => {
      const lvl = c.levels[Number(lab.dataset.level) - 1];
      const preview = () => { if (!fs.querySelector('input:checked') || !lab.querySelector('input').checked) describe(key)(lvl, !lab.querySelector('input').checked); };
      lab.addEventListener('mouseenter', preview);
      lab.addEventListener('mouseleave', () => describe(key));
    });
    fs.addEventListener('change', () => { describe(key); total(); });
    fs.addEventListener('focusin', (e) => { if (e.target.type === 'radio') { const l = c.levels[Number(e.target.value) - 1]; describe(key)(l, !e.target.checked); } });
  });
  const total = () => {
    const vals = [...form.querySelectorAll('input[type="radio"]:checked')].map((r) => Number(r.value));
    const sum = vals.reduce((s, v) => s + v, 0);
    const max = vals.length * 5;
    form.querySelector('[data-live-total]').innerHTML = vals.length
      ? `${t('Total')}: <strong>${sum} / ${max}</strong> · ${pct(Math.round((sum * 1000) / max) / 10)} <span class="text-white/50">· ${t('{n} of {m} criteria scored', { n: vals.length, m: form.querySelectorAll('[data-criterion]').length })}</span>`
      : `<span class="text-white/55">${t('No scores yet')}</span>`;
  };
  total();

  const trackSel = form.querySelector('[name="track"]');
  const weekIn = form.querySelector('[name="weekNumber"]');
  const msSel = form.querySelector('[name="milestoneKey"]');
  const typeSel = form.querySelector('[name="presentationType"]');
  const info = form.querySelector('[data-ms-info]');
  const showMs = () => {
    const m = milestones.find((x) => x.key === msSel.value);
    info.classList.toggle('hidden', !m);
    if (m) info.innerHTML = `<strong>${esc(m.title)}</strong>${m.weekNumber ? ` · ${weekLabel(m.track, m.weekNumber)}` : ` · ${t('any week')}`}<span class="mt-1 block">${t('Expected deliverables')}: ${m.deliverables.map(esc).join(', ')}</span>`;
  };
  trackSel.addEventListener('change', () => {
    const tr = rubric.tracks.find((x) => x.key === trackSel.value);
    weekIn.max = tr.maxWeek;
    msSel.innerHTML = `<option value="">${t('No milestone (free label)')}</option>${milestones.filter((m) => m.track === tr.key).map((m) => `<option value="${m.key}">${m.weekNumber ? `${weekLabel(m.track, m.weekNumber)}: ` : ''}${esc(m.title)}</option>`).join('')}`;
    showMs();
  });
  msSel.addEventListener('change', () => {
    const m = milestones.find((x) => x.key === msSel.value);
    if (m?.weekNumber && !weekIn.disabled) weekIn.value = m.weekNumber;
    if (m) typeSel.value = m.presentationType;
    showMs();
  });
  showMs();

  const list = form.querySelector('[data-evidence]');
  form.querySelector('[data-add-evidence]').addEventListener('click', () => {
    if (list.children.length >= 8) return;
    list.insertAdjacentHTML('beforeend', evidenceRow(rubric, { kind: 'demo', url: '' }, list.children.length));
    list.lastElementChild.querySelector('[name="ev_url"]').focus();
  });
  list.addEventListener('click', (e) => { if (e.target.closest('[data-remove-evidence]')) e.target.closest('[data-ev-row]').remove(); });
}

/** Read the form into an API body. */
export function readScoreForm(form) {
  const scores = {};
  const notes = {};
  form.querySelectorAll('[data-criterion]').forEach((fs) => {
    const k = fs.dataset.criterion;
    const v = fs.querySelector('input:checked');
    if (v) scores[k] = Number(v.value);
    const n = form.querySelector(`[name="note_${k}"]`).value.trim();
    if (n) notes[k] = n;
  });
  const evidence = [...form.querySelectorAll('[data-ev-row]')].map((r) => ({ kind: r.querySelector('[name="ev_kind"]').value, url: r.querySelector('[name="ev_url"]').value.trim() })).filter((e) => e.url);
  const val = (n) => form.querySelector(`[name="${n}"]`)?.value;
  return {
    candidateId: val('candidateId') ? Number(val('candidateId')) : undefined,
    track: val('track'),
    weekNumber: val('weekNumber') ? Number(val('weekNumber')) : undefined,
    milestoneKey: val('milestoneKey') || null,
    presentationType: val('presentationType'),
    presentationLabel: val('presentationLabel')?.trim() || '',
    scores, notes, evidence,
    overallNote: form.overallNote.value.trim(),
    notesVisible: form.notesVisible.checked,
  };
}

/** Client-side checks before submitting (the server checks everything again). */
export function validateScoreForm(form, body) {
  const errs = {};
  if (!Object.keys(body.scores).length) errs[`note_${form.querySelector('[data-criterion]')?.dataset.criterion}`] = t('Score at least one criterion');
  const max = Number(form.querySelector('[name="weekNumber"]').max);
  if (!body.weekNumber || body.weekNumber < 1 || body.weekNumber > max) errs.weekNumber = t('Week 1 to {n}', { n: max });
  body.evidence.forEach((e, i) => { if (!/^https:\/\/\S+$/i.test(e.url)) errs[`evidence_${i}`] = t('Enter a link that starts with https://'); });
  return errs;
}

// ---- Summary, chart and breakdowns ---------------------------------------------------
export function summaryTilesHtml(trend) {
  const tiles = [
    [t('Presentations scored'), trend.presentations || 0],
    [t('Average score'), pct(trend.average)],
    [t('Latest'), trend.latest ? `${pct(trend.latest.percentage)}` : '–', trend.latest ? weekLabel(trend.latest.track, trend.latest.weekNumber) : ''],
    [t('Change since first'), trend.change === null ? '–' : `${trend.change > 0 ? '+' : ''}${trend.change} ${t('pts')}`, trend.first ? t('from {w}', { w: weekLabel(trend.first.track, trend.first.weekNumber) }) : ''],
  ];
  return `<div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">${tiles.map(([label, value, sub]) => `
    <div class="rounded-2xl border border-white/10 bg-white/[0.04] p-4"><p class="text-xs text-white/60">${label}</p>
      <p class="mt-1 font-display text-3xl font-semibold tabular-nums">${value}</p>${sub ? `<p class="text-xs text-white/50">${sub}</p>` : ''}</div>`).join('')}</div>`;
}

/**
 * Score per presentation (% of the points scored), one single-hue bar per presentation.
 * Single series, so no legend: the heading names it. Hover/focus a bar for details; the
 * weekly table below is the table view.
 */
export function trendChartHtml(weeks, { id = 'sc-trend', width = 640 } = {}) {
  if (!weeks.length) return `<p class="rounded-2xl border border-dashed border-white/15 p-6 text-center text-sm text-white/55">${t('No presentations scored yet.')}</p>`;
  // Drawn at the container's real pixel width so text stays at its true size on every screen.
  const W = Math.max(280, Math.round(width)), H = 220, padL = 34, padR = 8, padT = 22, padB = 26;
  const n = weeks.length;
  const band = (W - padL - padR) / n;
  const gap = 2;
  const bw = Math.max(4, Math.min(36, band - gap));
  const y = (v) => padT + (H - padT - padB) * (1 - v / 100);
  const every = Math.max(1, Math.ceil(n / Math.max(4, Math.floor((W - padL) / 34))));
  const grid = [0, 50, 100].map((v) => `<line x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}" stroke="currentColor" stroke-opacity="${v ? 0.1 : 0.25}" stroke-width="1"/>
    <text x="${padL - 6}" y="${y(v) + 3}" text-anchor="end" font-size="10" fill="currentColor" fill-opacity="0.55">${v}%</text>`).join('');
  const bars = weeks.map((w, i) => {
    const cx = padL + band * i + band / 2;
    const x = cx - bw / 2;
    const top = y(w.percentage);
    const h = Math.max(0, y(0) - top);
    const r = Math.min(4, bw / 2, h);
    // Rounded data end, square at the baseline.
    const d = h > 0 ? `M${x},${y(0)} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${y(0)} Z` : '';
    const label = `${weekLabel(w.track, w.weekNumber)}: ${pct(w.percentage)} (${w.total}/${w.max})${w.milestone ? `, ${w.milestone.title}` : ''}`;
    return `<g class="sc-bar" tabindex="0" role="img" aria-label="${esc(label)}" data-i="${i}">
      <rect x="${padL + band * i}" y="${padT}" width="${band}" height="${H - padT - padB}" fill="transparent"/>
      <path d="${d}" fill="var(--color-chart)" ${w.complete ? '' : 'fill-opacity="0.55"'}/>
      ${i % every === 0 || i === n - 1 ? `<text x="${cx}" y="${H - 8}" text-anchor="middle" font-size="10" fill="currentColor" fill-opacity="0.6">${shortWeek(w.track, w.weekNumber)}</text>` : ''}
      ${i === n - 1 ? `<text x="${cx}" y="${top - 6}" text-anchor="middle" font-size="11" font-weight="600" fill="currentColor">${pct(w.percentage)}</text>` : ''}
    </g>`;
  }).join('');
  return `<div class="relative" data-chart="${id}">
    <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" class="block text-white" role="group" aria-label="${t('Score per presentation, as a percentage of the points scored')}">${grid}${bars}</svg>
    <div class="pointer-events-none absolute z-10 hidden max-w-[16rem] rounded-xl border border-white/15 bg-night/95 p-2.5 text-xs shadow-xl" data-tip role="status"></div>
    <p class="mt-1 text-[0.7rem] text-white/50">${t('Lighter bars: not every criterion scored yet. B = bootcamp week, W = programme week.')}</p>
  </div>`;
}

/** Tooltip for the trend chart (hover and keyboard focus). */
export function wireTrendChart(root, weeks) {
  const wrap = root.querySelector('[data-chart]');
  if (!wrap) return;
  const tip = wrap.querySelector('[data-tip]');
  const show = (g) => {
    const w = weeks[Number(g.dataset.i)];
    tip.innerHTML = `<p class="font-semibold">${weekLabel(w.track, w.weekNumber)}${w.label ? ` · ${esc(w.label)}` : ''}</p>
      ${w.milestone ? `<p class="text-white/65">${esc(w.milestone.title)}</p>` : ''}
      <p class="mt-1"><strong>${pct(w.percentage)}</strong> · ${w.total}/${w.max} ${t('points')}${w.complete ? '' : ` · ${t('partly scored')}`}</p>`;
    const box = g.getBoundingClientRect();
    const host = wrap.getBoundingClientRect();
    tip.classList.remove('hidden');
    const left = Math.min(Math.max(0, box.left - host.left + box.width / 2 - tip.offsetWidth / 2), host.width - tip.offsetWidth);
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(0, box.top - host.top - tip.offsetHeight + 16)}px`;
  };
  wrap.querySelectorAll('.sc-bar').forEach((g) => {
    g.addEventListener('mouseenter', () => show(g));
    g.addEventListener('focus', () => show(g));
    g.addEventListener('mouseleave', () => tip.classList.add('hidden'));
    g.addEventListener('blur', () => tip.classList.add('hidden'));
  });
}

export function insightsHtml(ins) {
  const item = (c, good) => `<li class="flex items-center justify-between gap-2 rounded-xl bg-white/[0.04] px-3 py-2 text-sm">
    <span>${esc(t(c.label))}</span><span class="flex items-center gap-1.5 tabular-nums ${good ? 'text-ok' : 'text-warn'}">${icon(good ? 'checkCircle' : 'target', 'h-3.5 w-3.5')}${c.average.toFixed(1)} / 5</span></li>`;
  const avgRows = ins.criteria.map((c) => `<tr><td class="py-1.5 pr-3">${esc(t(c.label))}</td>
    <td class="py-1.5 pr-3 tabular-nums">${c.average === null ? '–' : `${c.average.toFixed(1)} / 5`}</td>
    <td class="py-1.5 text-xs text-white/60">${c.direction > 0 ? `${icon('arrowRight', 'h-3 w-3 inline -rotate-45')} ${t('improving')}` : c.direction < 0 ? `${icon('arrowRight', 'h-3 w-3 inline rotate-45')} ${t('slipping')}` : c.scored ? t('steady') : t('not scored yet')}</td></tr>`).join('');
  return `<div class="grid gap-4 lg:grid-cols-3">
    <div><h4 class="text-sm font-semibold">${t('Strengths')}</h4><ul class="mt-2 space-y-1.5">${ins.strengths.length ? ins.strengths.map((c) => item(c, true)).join('') : `<li class="text-xs text-white/55">${t('Strengths appear once criteria average 4 or more.')}</li>`}</ul></div>
    <div><h4 class="text-sm font-semibold">${t('Areas to improve')}</h4><ul class="mt-2 space-y-1.5">${ins.improvements.length ? ins.improvements.map((c) => item(c, false)).join('') : `<li class="text-xs text-white/55">${t('Nothing below 3.5 on average. Keep it up!')}</li>`}</ul></div>
    <div class="overflow-x-auto"><h4 class="text-sm font-semibold">${t('Average per criterion')}</h4>
      <table class="mt-2 w-full text-left text-sm"><caption class="sr-only">${t('Average per criterion')}</caption><tbody class="divide-y divide-white/10">${avgRows}</tbody></table></div>
  </div>`;
}

/** Table view of each presentation (also the accessible alternative to the chart). */
export function weeksTableHtml(weeks, rubric) {
  if (!weeks.length) return '';
  return `<div class="overflow-x-auto"><table class="w-full min-w-[40rem] text-left text-sm">
    <caption class="sr-only">${t('Scores per presentation')}</caption>
    <thead class="text-xs tracking-wider text-white/50 uppercase"><tr><th class="py-2 pr-3 font-medium">${t('Presentation')}</th>
      ${rubric.criteria.map((c) => `<th class="py-2 pr-2 text-center font-medium" title="${esc(t(c.label))}">${esc(t(c.label)).split(' ')[0]}</th>`).join('')}
      <th class="py-2 pr-2 text-right font-medium">${t('Total')}</th><th class="py-2 text-right font-medium">%</th></tr></thead>
    <tbody class="divide-y divide-white/10">${[...weeks].reverse().map((w) => `<tr>
      <td class="py-2 pr-3"><span class="font-medium">${weekLabel(w.track, w.weekNumber)}</span>${w.milestone ? `<span class="block text-xs text-white/55">${esc(w.milestone.title)}</span>` : w.label ? `<span class="block text-xs text-white/55">${esc(w.label)}</span>` : ''}</td>
      ${rubric.criteria.map((c) => `<td class="py-2 pr-2 text-center tabular-nums">${w.scores[c.key] ?? '<span class="text-white/30">–</span>'}</td>`).join('')}
      <td class="py-2 pr-2 text-right tabular-nums">${w.total}/${w.max}</td><td class="py-2 text-right font-semibold tabular-nums">${pct(w.percentage)}</td></tr>`).join('')}</tbody></table></div>`;
}

/** One scorecard (an evaluator's section for a presentation). */
export function cardHtml(s, rubric, { showCandidate = false, canEdit = false } = {}) {
  const scored = rubric.criteria.filter((c) => s.scores[c.key]);
  return `<li class="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div class="min-w-0">
        <p class="font-semibold">${showCandidate ? `${esc(s.candidateName)} · ` : ''}${weekLabel(s.track, s.weekNumber)}${s.presentationLabel ? ` · ${esc(s.presentationLabel)}` : ''}</p>
        <p class="text-xs text-white/55">${esc(t(s.presentationTypeLabel))}${s.milestoneTitle ? ` · ${esc(s.milestoneTitle)}` : ''}${s.ticketReference ? ` · ${esc(s.ticketReference)}` : ''}</p>
        <p class="text-xs text-white/55">${t('Scored by {name}', { name: esc(s.evaluatorName) })} (${esc(t(s.evaluatorTitle))}) · ${fmtRelative(s.updatedAt)}${s.updatedByName ? ` · ${t('edited by {name}', { name: esc(s.updatedByName) })}` : ''}</p>
      </div>
      <div class="flex items-center gap-2"><span class="badge bg-purple/25 text-purple-30 tabular-nums">${s.totalScore}/${s.maxScore} · ${pct(s.percentageScore)}</span>
        ${canEdit && s.canEdit ? `<button type="button" class="btn btn-ghost btn-sm" data-edit-card="${s.id}">${icon('pencil', 'h-3.5 w-3.5')}${t('Edit')}</button>` : ''}
        ${canEdit ? `<button type="button" class="btn btn-ghost btn-sm" data-card-history="${s.id}">${t('History')}</button>` : ''}</div>
    </div>
    <ul class="mt-3 grid gap-2 sm:grid-cols-2">${scored.map((c) => {
      const lvl = c.levels[s.scores[c.key] - 1];
      return `<li class="rounded-xl bg-white/[0.04] p-2.5 text-sm"><p class="flex items-center justify-between gap-2"><span class="font-medium">${esc(t(c.label))}</span><span class="tabular-nums font-semibold">${s.scores[c.key]} / 5</span></p>
        <p class="mt-1 text-xs text-white/60">${esc(lvl.description || t('No rubric description for this level.'))}</p>
        ${s.notes[c.key] ? `<p class="mt-1 text-xs text-white/85" translate="no">${icon('chat', 'h-3 w-3 inline')} ${esc(s.notes[c.key])}</p>` : ''}</li>`;
    }).join('')}</ul>
    ${s.overallNote ? `<p class="mt-3 rounded-xl border border-white/10 p-3 text-sm text-white/80" translate="no">${esc(s.overallNote)}</p>` : ''}
    ${s.evidence?.length ? `<div class="mt-3 flex flex-wrap gap-1.5">${s.evidence.map((e) => link(e, rubric.evidenceKinds)).join('')}</div>` : ''}
    ${canEdit ? `<p class="mt-2 text-[0.7rem] text-white/45">${s.notesVisible ? t('Notes are shared with the candidate.') : t('Notes are internal to staff.')}</p>` : ''}
  </li>`;
}

/** Audit history list for a scorecard. */
export function historyHtml(history, rubric) {
  return `<ol class="space-y-2">${history.map((h) => `<li class="rounded-xl bg-white/[0.04] p-3 text-sm">
    <p><strong>${h.action === 'created' ? t('Created') : t('Updated')}</strong> ${t('by {name}', { name: esc(h.actor || t('Unknown')) })} · ${fmtDate(h.at)} · ${t('total {n}', { n: h.totalScore })}</p>
    <p class="mt-1 text-xs text-white/60">${rubric.criteria.filter((c) => h.scores[c.key]).map((c) => `${esc(t(c.label))} ${h.scores[c.key]}`).join(' · ')}</p></li>`).join('')}</ol>`;
}
