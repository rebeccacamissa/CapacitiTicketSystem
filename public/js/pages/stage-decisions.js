// Official stage decisions (CAPACITI Journey Tracker).
//   Enrolled -> In Training -> Work Ready: admin, or the stream's TDC or Tech Champ.
//   Work Ready needs the technical (Tech Champ) and professional (TDC) sign-offs; an admin
//   may override them alone in an emergency (logged).
//   Work Ready -> Placed -> Completed: admin, a Placement Specialist, or the TDC.
//   Rollbacks: admin or the TDC, with a written reason. Support can view only.
import { api } from '../api.js';
import { initPage } from '../layout.js';
import { esc, toast, setBusy, showFieldErrors, fmtDate, fmtRelative, t } from '../ui.js';
import { icon } from '../icons.js';
import { onLive } from '../live.js';
import { stageBadge, decisionItem, signoffChips } from '../components/stage-ui.js';

const user = await initPage({ roles: ['admin', 'tdc', 'tech_champ', 'placement_specialist', 'support'] });
const role = user.role;
const isAdmin = role === 'admin';
const canRollBack = isAdmin || role === 'tdc';
const recordsPlacements = isAdmin || role === 'placement_specialist';
const MIN_REASON = 10;
const form = document.getElementById('decide');
const pick = document.getElementById('sd-candidate');
const params = new URLSearchParams(location.search);
let candidates = [];
let stages = [];
let decisions = [];
let canDecide = false;
let focus = Number(params.get('candidate')) || null;

/** May this user approve a forward move to `key`? (Stream scoping is already applied by the API.) */
function mayApprove(key) {
  if (isAdmin) return true;
  if (['training', 'work_ready'].includes(key)) return ['tdc', 'tech_champ'].includes(role);
  return ['placement_specialist', 'tdc'].includes(role);
}

document.getElementById('back-rule').textContent = canRollBack
  ? t('You can also move a candidate back a stage, with a written reason.')
  : t('Only the Talent Development Coach or an administrator can move a candidate back.');
document.getElementById('trail-scope').textContent = {
  admin: t('Every stage decision, newest first.'),
  support: t('Every stage decision, newest first (view only).'),
  placement_specialist: t('Decisions for candidates in the Work Ready pool.'),
}[role] || t('Decisions for candidates in your streams.');

async function loadCandidates() {
  ({ candidates, stages, canDecide } = await api('/stages/candidates'));
  const keep = Number(pick.value) || focus;
  pick.innerHTML = candidates.length
    ? candidates.map((c) => `<option value="${c.id}">${esc(c.fullName)} · ${esc(t(c.stageLabel))}${c.readyForReview || c.reviewRequested ? ` · ${t('ready for review')}` : ''}${c.overdue ? ` · ${t('past target')}` : ''}</option>`).join('')
    : `<option value="">${t('No candidates in your scope')}</option>`;
  if (keep && candidates.some((c) => c.id === keep)) pick.value = String(keep);
  const ro = document.getElementById('sd-readonly');
  ro.classList.toggle('hidden', canDecide);
  form.classList.toggle('hidden', !canDecide);
  if (!canDecide) ro.textContent = t('Support can view stages and the audit trail. Stage approvals are made by Talent Development Coaches, Tech Champs, Placement Specialists and administrators.');
  document.getElementById('inbox-card').classList.toggle('hidden', !['admin', 'tdc', 'tech_champ'].includes(role));
  renderInbox();
  renderPlacementForm();
  await renderCandidate();
}

async function renderCandidate() {
  const c = candidates.find((x) => x.id === Number(pick.value));
  const box = document.getElementById('sd-current');
  const sbox = document.getElementById('sd-signoff');
  if (!c) { box.innerHTML = ''; sbox.innerHTML = ''; form.toStage.innerHTML = ''; return; }
  const rm = await api(`/progress/${c.id}`);
  const current = rm.milestones[rm.activeIndex];
  const missing = current.requirements.filter((r) => !r.completed);
  box.innerHTML = `
    <div class="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
      <div class="flex flex-wrap items-center gap-2 text-sm"><span class="text-white/60">${t('Current official stage')}</span>${stageBadge(c.stage, c.stageLabel)}<span class="text-xs text-white/45">${t('since {date}', { date: fmtDate(rm.stage.since) })}</span></div>
      ${current.totalCount ? `<p class="mt-3 text-sm font-medium">${t('Exit criteria evidenced: {done} of {total}', { done: current.completedCount, total: current.totalCount })}</p>
        ${missing.length ? `<ul class="mt-1 list-disc pl-5 text-xs text-warn">${missing.map((r) => `<li>${t('Not yet evidenced')}: ${esc(t(r.label))}</li>`).join('')}</ul>
          <p class="mt-2 text-xs text-white/55">${t('Evidence supports the decision but does not block it. Explain any gaps in your reason.')}</p>`
        : `<p class="mt-1 flex items-center gap-1.5 text-xs text-ok">${icon('checkCircle', 'h-3.5 w-3.5')}${t('Every exit criterion is evidenced.')}</p>`}` : ''}
      ${c.placement ? `<p class="mt-2 text-xs text-white/70">${icon('trophy', 'h-3.5 w-3.5 inline')} ${esc(c.placement.role)} · ${esc(c.placement.company)}</p>` : ''}
      <a href="${role === 'placement_specialist' ? `/candidate-profiles?id=${c.id}` : `/candidates?id=${c.id}`}" class="mt-3 inline-flex text-xs font-semibold text-salmon-50 hover:underline">${role === 'placement_specialist' ? t('Open candidate profile') : t('Open evidence and roadmap')}</a>
    </div>`;
  await renderSignoffs(c);

  const order = stages.findIndex((s) => s.key === c.stage);
  const next = stages[order + 1];
  const both = !!(c.signoffs?.technical && c.signoffs?.professional);
  const opts = [];
  const help = [];
  if (next && mayApprove(next.key)) {
    const blocked = next.key === 'work_ready' && !both && !isAdmin;
    opts.push(`<option value="${next.key}" ${blocked ? 'disabled' : ''}>${t('Approve: {stage}', { stage: t(next.label) })}${blocked ? ` (${t('needs both sign-offs')})` : ''}</option>`);
    if (blocked) help.push(t('Work Ready needs the technical sign-off (Tech Champ) and the professional sign-off (TDC).'));
    if (next.key === 'placed' && role === 'placement_specialist') help.push(t('Tip: use "Record placement" above to save the company and role with the decision.'));
  } else if (next) {
    help.push(t('{stage} is approved by {who}.', { stage: t(next.label), who: ['training', 'work_ready'].includes(next.key) ? t("the candidate's TDC or Tech Champ") : t('a Placement Specialist or the TDC') }));
  }
  if (canRollBack) for (let i = order - 1; i >= 0; i -= 1) opts.push(`<option value="${stages[i].key}" data-back="1">${t('Move back to: {stage}', { stage: t(stages[i].label) })}</option>`);
  const usable = opts.filter((o) => !o.includes(' disabled>'));
  // Never preselect a rollback: if the forward step isn't available, start from a neutral choice.
  const forwardUsable = usable.length && !usable[0].includes('data-back');
  if (usable.length && !forwardUsable) opts.unshift(`<option value="">${t('Choose a decision')}</option>`);
  form.toStage.innerHTML = opts.join('') || `<option value="">${next ? t('No decision available for your role') : t('Programme completed: no further stages')}</option>`;
  form.toStage.value = forwardUsable ? [...form.toStage.options].find((o) => !o.disabled).value : '';
  form.toStage.disabled = !usable.length;
  document.getElementById('sd-submit').disabled = !usable.length;
  document.getElementById('sd-stage-help').textContent = help.join(' ');
  syncButton();
  if (focus) { focus = c.id; renderTrail(); }
}

/** Work Ready sign-offs: status for everyone; the TDC and Tech Champ give theirs here. */
async function renderSignoffs(c) {
  const sbox = document.getElementById('sd-signoff');
  if (c.stage !== 'training') { sbox.innerHTML = ''; return; }
  const { signoffs } = await api(`/stages/candidates/${c.id}/signoffs`);
  const myKind = role === 'tech_champ' ? 'technical' : role === 'tdc' ? 'professional' : null;
  const row = (kind, label, who) => {
    const s = signoffs[kind];
    return `<li class="flex flex-wrap items-start gap-2 text-sm">
      <span class="badge ${s ? 'bg-ok/15 text-ok' : 'bg-white/10 text-white/60'}">${icon(s ? 'checkCircle' : 'clock', 'h-3 w-3')}${t(label)}</span>
      <span class="min-w-0 flex-1 text-xs text-white/65">${s ? `${t('Signed by {name}', { name: esc(s.by) })} · ${fmtRelative(s.at)}${s.note ? `<span class="block text-white/80" translate="no">${esc(s.note)}</span>` : ''}` : t('Waiting for {who}', { who: t(who) })}</span></li>`;
  };
  sbox.innerHTML = `<div class="rounded-2xl border border-purple/30 bg-purple/[0.06] p-4">
    <p class="text-sm font-semibold">${t('Work Ready sign-offs')}</p>
    <ul class="mt-2 space-y-2">${row('technical', 'Technical sign-off', 'the Tech Champ')}${row('professional', 'Professional sign-off', 'the Talent Development Coach')}</ul>
    ${myKind && !signoffs[myKind] ? `<form id="so-form" class="mt-3 space-y-2" novalidate>
      <label for="so-note" class="field-label">${myKind === 'technical' ? t('Your technical sign-off note') : t('Your professional sign-off note')} <span class="font-normal text-white/50">(${t('optional')})</span></label>
      <textarea id="so-note" name="note" rows="2" maxlength="1000" class="field" placeholder="${myKind === 'technical' ? t('e.g. Capstone code reviewed; meets the technical bar.') : t('e.g. CV approved, mock interview passed, attendance 92%.')}"></textarea>
      <button class="btn btn-primary btn-sm" data-kind="${myKind}">${myKind === 'technical' ? t('Give technical sign-off') : t('Give professional sign-off')}</button>
    </form>` : ''}
  </div>`;
  document.getElementById('so-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    setBusy(btn, true, 'Saving…');
    try {
      await api(`/stages/candidates/${c.id}/signoffs`, { method: 'POST', body: { kind: btn.dataset.kind, note: e.target.note.value.trim() } });
      toast(t('Sign-off recorded for {name}', { name: c.fullName }), 'success');
      await loadCandidates();
    } catch (err) { toast(err.message, 'error'); setBusy(btn, false); }
  });
}

function syncButton() {
  const opt = form.toStage.selectedOptions[0];
  const back = opt?.dataset.back;
  const c = candidates.find((x) => x.id === Number(pick.value));
  const needsOverride = isAdmin && opt?.value === 'work_ready' && !(c?.signoffs?.technical && c?.signoffs?.professional);
  const wrap = document.getElementById('sd-override-wrap');
  wrap.classList.toggle('hidden', !needsOverride);
  if (!needsOverride) form.override.checked = false;
  const btn = document.getElementById('sd-submit');
  btn.textContent = back ? t('Move back a stage') : needsOverride ? t('Approve with emergency override') : t('Approve decision');
  btn.classList.toggle('btn-primary', !back);
  btn.classList.toggle('btn-ghost', !!back);
  form.reason.placeholder = back ? t('Required: explain clearly why the candidate is moving back a stage.')
    : needsOverride ? t('Required: explain the emergency and why the sign-offs cannot be given.')
      : t('e.g. All assessments passed with 85% attendance; capstone submitted.');
}

pick.addEventListener('change', () => { focus = Number(pick.value); history.replaceState(null, '', `?candidate=${focus}`); renderCandidate(); });
form.toStage.addEventListener('change', syncButton);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const c = candidates.find((x) => x.id === Number(pick.value));
  const opt = form.toStage.selectedOptions[0];
  if (!c) return;
  if (!opt?.value || opt.disabled) { showFieldErrors(form, { toStage: t('Choose a decision') }); return; }
  const back = !!opt.dataset.back;
  const needsOverride = !document.getElementById('sd-override-wrap').classList.contains('hidden');
  const override = needsOverride && form.override.checked;
  const reason = form.reason.value.trim();
  const errs = {};
  if (reason.length < 3) errs.reason = t('A reason is required');
  if ((back || override) && reason.length < MIN_REASON) errs.reason = t('Write at least {n} characters explaining why', { n: MIN_REASON });
  if (needsOverride && !override) errs.reason = t('Work Ready needs both sign-offs. Tick "Emergency override" only if this is an emergency.');
  showFieldErrors(form, errs);
  if (Object.keys(errs).length) return;
  if (back && !confirm(t('Move {name} back to {stage}? This is recorded in the audit trail.', { name: c.fullName, stage: opt.textContent }))) return;
  if (override && !confirm(t('Approve Work Ready for {name} without both sign-offs? The override is recorded in the audit trail.', { name: c.fullName }))) return;

  const btn = document.getElementById('sd-submit');
  setBusy(btn, true, 'Saving…');
  try {
    const res = await api(`/stages/candidates/${c.id}/decisions`, { method: 'POST', body: { toStage: opt.value, reason, override } });
    toast(t('{name} is now at {stage}', { name: c.fullName, stage: t(res.decision.toLabel) }), 'success');
    form.reason.value = '';
    await Promise.all([loadCandidates(), loadTrail(), loadPlacements()]);
  } catch (err) {
    toast(err.message, 'error');
    showFieldErrors(form, err.details?.fields);
  }
  setBusy(btn, false);
  syncButton();
});

// ---- Approval inbox (batch) ------------------------------------------------------
const inbox = document.getElementById('inbox');
const inboxForm = document.getElementById('inbox-form');
const approveBtn = document.getElementById('inbox-approve');
function renderInbox() {
  const ready = candidates.filter((c) => c.nextStage && (c.readyForReview || c.reviewRequested) && mayApprove(c.nextStage.key)
    && (c.nextStage.key !== 'work_ready' || (c.signoffs?.technical && c.signoffs?.professional)));
  inbox.innerHTML = ready.length ? ready.map((c) => `
    <li><label class="flex cursor-pointer items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3 transition hover:bg-white/[0.07] has-[:checked]:border-salmon/50 has-[:checked]:bg-salmon/[0.08]">
      <input type="checkbox" value="${c.id}" class="mt-1 h-4 w-4 accent-salmon" data-inbox>
      <span class="min-w-0 flex-1">
        <span class="block font-medium">${esc(c.fullName)}</span>
        <span class="mt-1 flex flex-wrap items-center gap-1 text-xs">${stageBadge(c.stage, c.stageLabel)}${icon('arrowRight', 'h-3 w-3 text-white/50')}${stageBadge(c.nextStage.key, c.nextStage.label)}
          <span class="text-white/50">· ${t('{done} of {total} evidenced', { done: c.evidenceDone, total: c.evidenceTotal })}</span></span>
        ${c.reviewRequested ? `<span class="mt-1 block text-xs text-salmon-50">${icon('flag', 'h-3 w-3 inline')} ${t('Candidate asked for a review')}${c.reviewNote ? `: <span translate="no">${esc(c.reviewNote)}</span>` : ''}</span>` : ''}
        ${c.overdue ? `<span class="mt-1 block text-xs text-warn">${icon('clock', 'h-3 w-3 inline')} ${t('{days} days in stage (target {target})', { days: c.daysInStage, target: c.targetDays })}</span>` : ''}
      </span>
      <a href="/stage-decisions?candidate=${c.id}" class="text-xs font-semibold text-salmon-50 hover:underline" data-review-one>${t('Review')}</a>
    </label></li>`).join('')
    : `<li class="rounded-2xl border border-dashed border-white/15 p-6 text-center text-sm text-white/55 md:col-span-2">${t('Nobody is waiting for your approval right now.')}</li>`;
  const waiting = candidates.filter((c) => c.signoffs && (c.readyForReview || c.reviewRequested) && !(c.signoffs.technical && c.signoffs.professional));
  if (waiting.length) {
    inbox.insertAdjacentHTML('beforeend', `<li class="md:col-span-2 rounded-2xl border border-purple/30 bg-purple/[0.06] p-3 text-sm">
      <p class="font-medium">${t('Waiting for Work Ready sign-offs')}</p>
      <ul class="mt-2 space-y-1">${waiting.map((c) => `<li class="flex flex-wrap items-center gap-2"><a class="hover:underline" href="/stage-decisions?candidate=${c.id}">${esc(c.fullName)}</a>${signoffChips(c.signoffs)}</li>`).join('')}</ul></li>`);
  }
  syncInbox();
}
function syncInbox() {
  const n = inbox.querySelectorAll('[data-inbox]:checked').length;
  approveBtn.disabled = !n;
  approveBtn.textContent = n ? t('Approve selected ({n})', { n }) : t('Approve selected');
}
inbox.addEventListener('change', syncInbox);
document.getElementById('inbox-all').addEventListener('change', (e) => {
  inbox.querySelectorAll('[data-inbox]').forEach((c) => { c.checked = e.target.checked; });
  syncInbox();
});
inboxForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const candidateIds = [...inbox.querySelectorAll('[data-inbox]:checked')].map((c) => Number(c.value));
  const reason = inboxForm.reason.value.trim();
  if (!showFieldErrors(inboxForm, reason.length >= 3 ? {} : { reason: t('A shared note is required') })) return;
  setBusy(approveBtn, true, 'Approving…');
  try {
    const out = await api('/stages/batch', { method: 'POST', body: { candidateIds, reason } });
    toast(t('{ok} approved{failed}', { ok: out.approved, failed: out.failed ? `, ${out.failed} could not be approved` : '' }), out.failed ? 'error' : 'success');
    for (const r of out.results.filter((x) => !x.ok)) toast(`${candidates.find((c) => c.id === r.candidateId)?.fullName || r.candidateId}: ${r.error}`, 'error');
    inboxForm.reset();
    document.getElementById('inbox-all').checked = false;
    await Promise.all([loadCandidates(), loadTrail()]);
  } catch (err) { toast(err.message, 'error'); showFieldErrors(inboxForm, err.details?.fields); }
  setBusy(approveBtn, false);
  syncInbox();
});

// ---- Placements (recorded by a Placement Specialist) ----------------------------------
const plForm = document.getElementById('pl-form');
function renderPlacementForm() {
  const ready = candidates.filter((c) => c.stage === 'work_ready');
  plForm.classList.toggle('hidden', !recordsPlacements);
  if (!recordsPlacements) return;
  const keep = plForm.candidate.value;
  plForm.candidate.innerHTML = ready.length
    ? ready.map((c) => `<option value="${c.id}">${esc(c.fullName)}${c.stream ? ` · ${esc(c.stream)}` : ''}</option>`).join('')
    : `<option value="">${t('No Work Ready candidates')}</option>`;
  if (keep && ready.some((c) => String(c.id) === keep)) plForm.candidate.value = keep;
  document.getElementById('pl-submit').disabled = !ready.length;
}
plForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = Number(plForm.candidate.value);
  const body = { company: plForm.company.value.trim(), roleTitle: plForm.roleTitle.value.trim(), startDate: plForm.startDate.value || undefined, note: plForm.note.value.trim() || undefined };
  const errs = {};
  if (body.company.length < 2) errs.company = t('Enter the company');
  if (body.roleTitle.length < 2) errs.roleTitle = t('Enter the role');
  if (!showFieldErrors(plForm, errs) || !id) return;
  const name = candidates.find((c) => c.id === id)?.fullName;
  if (!confirm(t('Record that {name} is placed as {role} at {company}? This moves them to Placed.', { name, role: body.roleTitle, company: body.company }))) return;
  const btn = document.getElementById('pl-submit');
  setBusy(btn, true, 'Saving…');
  try {
    await api(`/stages/candidates/${id}/placement`, { method: 'POST', body });
    toast(t('{name} is now Placed', { name }), 'success');
    plForm.reset();
    await Promise.all([loadCandidates(), loadTrail(), loadPlacements()]);
  } catch (err) { toast(err.message, 'error'); showFieldErrors(plForm, err.details?.fields); }
  setBusy(btn, false);
});

async function loadPlacements() {
  const { placements } = await api('/stages/placements');
  const list = document.getElementById('pl-list');
  list.innerHTML = placements.length ? placements.map((p) => `
    <li class="flex flex-wrap items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-3">
      <span class="min-w-0 flex-1"><span class="block font-medium">${esc(p.candidateName)} · ${esc(p.roleTitle)} ${t('at')} ${esc(p.company)}</span>
        <span class="block text-xs text-white/55">${t('Recorded by {name}', { name: esc(p.recordedBy || t('a Placement Specialist')) })} · ${fmtDate(p.createdAt)}${p.startDate ? ` · ${t('starts {date}', { date: fmtDate(p.startDate) })}` : ''} · ${t('current stage')}: ${esc(t(stages.find((s) => s.key === p.stage)?.label || p.stage))}</span>
        ${p.note ? `<span class="block text-xs text-white/60" translate="no">${esc(p.note)}</span>` : ''}</span>
      <span class="badge ${p.status === 'confirmed' ? 'bg-ok/15 text-ok' : 'bg-white/10 text-white/60'}">${esc(t(p.status === 'confirmed' ? 'Placed' : p.status))}</span>
    </li>`).join('') : `<li class="text-sm text-white/55">${t('No placements recorded yet.')}</li>`;
}

// ---- Audit trail --------------------------------------------------------------
async function loadTrail() {
  ({ decisions } = await api('/stages/decisions', { query: { limit: 300 } }));
  renderTrail();
}

function renderTrail() {
  const q = document.getElementById('trail-search').value.trim().toLowerCase();
  const rows = decisions.filter((d) => (!focus || d.candidateId === focus)
    && (!q || [d.candidateName, d.reason, d.decidedBy, d.decidedByTitle, d.stream].some((v) => (v || '').toLowerCase().includes(q))));
  document.getElementById('trail-all').classList.toggle('hidden', !focus);
  document.getElementById('trail').innerHTML = rows.length
    ? rows.map((d) => decisionItem(d)).join('')
    : `<li class="rounded-2xl border border-dashed border-white/15 p-6 text-center text-sm text-white/55">${t('No stage decisions yet.')}</li>`;
}
document.getElementById('trail-search').addEventListener('input', renderTrail);
document.getElementById('trail-all').addEventListener('click', () => { focus = null; history.replaceState(null, '', location.pathname); renderTrail(); });

await Promise.all([loadCandidates(), loadTrail(), loadPlacements()]);
onLive('people', () => Promise.all([loadCandidates(), loadTrail(), loadPlacements()]));
if (location.hash === '#placements') setTimeout(() => document.getElementById('placements')?.scrollIntoView({ behavior: 'smooth' }), 400);
