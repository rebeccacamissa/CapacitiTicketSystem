// Approve or decline recruitment / host company access (Placement Specialist, admin).
import { api } from '../api.js';
import { initPage } from '../layout.js';
import { esc, toast, fmtDate, fmtRelative, openModal, setBusy, showFieldErrors, t } from '../ui.js';
import { icon } from '../icons.js';
import { onLive } from '../live.js';

await initPage({ roles: ['placement_specialist', 'admin'] });
const statusSel = document.getElementById('cr-status');
const list = document.getElementById('cr-list');
let rows = [];

const STATUS = {
  pending: ['bg-warn/15 text-warn', 'Waiting for a decision'],
  approved: ['bg-ok/15 text-ok', 'Approved'],
  rejected: ['bg-white/10 text-white/65', 'Declined'],
};

async function load() {
  const { requests, counts } = await api('/companies/requests', { query: { status: statusSel.value } });
  rows = requests;
  document.getElementById('cr-counts').textContent = t('{n} ready for a decision · {m} still confirming their email', { n: counts.pendingVerified, m: counts.pendingUnverified });
  list.innerHTML = rows.length ? rows.map((r) => {
    const [cls, label] = STATUS[r.approvalStatus] || ['bg-white/10', r.approvalStatus || 'Created by an admin'];
    return `<li class="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <p class="font-semibold">${esc(r.company || t('Company not given'))}</p>
          <p class="text-sm text-white/75">${esc(r.fullName)}${r.position ? ` · ${esc(r.position)}` : ''}</p>
          <p class="mt-1 flex flex-wrap items-center gap-2 text-xs text-white/60">
            <span>${esc(r.email)}</span>
            ${r.emailVerified ? `<span class="badge bg-ok/15 text-ok">${icon('checkCircle', 'h-3 w-3')}${t('Email confirmed')}</span>` : `<span class="badge bg-white/10 text-white/60">${icon('clock', 'h-3 w-3')}${t('Email not confirmed yet')}</span>`}
            <span>${t('Domain')}: <strong>${esc(r.domain)}</strong></span>
            <span>${t('Requested {when}', { when: fmtRelative(r.createdAt) })}</span>
          </p>
          ${r.decidedAt && r.approvalStatus !== 'pending' ? `<p class="mt-1 text-xs text-white/55">${esc(t(label))} ${t('by {name}', { name: esc(r.decidedBy || t('an administrator')) })} · ${fmtDate(r.decidedAt)}${r.approvalNote ? ` · <span translate="no">${esc(r.approvalNote)}</span>` : ''}</p>` : ''}
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="badge ${cls}">${esc(t(label))}</span>
          ${r.approvalStatus !== 'approved' ? `<button type="button" class="btn btn-primary btn-sm" data-approve="${r.id}" ${r.emailVerified ? '' : `disabled title="${t('They need to confirm their email first')}"`}>${t('Approve')}</button>` : ''}
          ${r.approvalStatus !== 'rejected' ? `<button type="button" class="btn btn-ghost btn-sm" data-decline="${r.id}">${r.approvalStatus === 'approved' ? t('Revoke access') : t('Decline')}</button>` : ''}
        </div>
      </div>
    </li>`;
  }).join('') : `<li class="rounded-2xl border border-dashed border-white/15 p-6 text-center text-sm text-white/55">${t('No company requests here.')}</li>`;
}

async function decide(id, approve, note) {
  const out = await api(`/companies/requests/${id}`, { method: 'POST', body: { approve, note } });
  toast(approve ? t('{company} approved. They have been emailed.', { company: out.request.company }) : t('{company}: access declined. They have been emailed.', { company: out.request.company }), 'success');
  await load();
}

list.addEventListener('click', async (e) => {
  const a = e.target.closest('[data-approve]');
  if (a) {
    const r = rows.find((x) => x.id === Number(a.dataset.approve));
    if (!confirm(t('Approve {company} ({domain})? They will be able to see Work Ready candidates who chose to be visible.', { company: r.company, domain: r.domain }))) return;
    setBusy(a, true, '…');
    try { await decide(r.id, true); } catch (err) { toast(err.message, 'error'); setBusy(a, false); }
    return;
  }
  const d = e.target.closest('[data-decline]');
  if (!d) return;
  const r = rows.find((x) => x.id === Number(d.dataset.decline));
  const m = openModal(`<form class="p-6" novalidate>
      <h2 class="text-xl">${r.approvalStatus === 'approved' ? t('Revoke access for {company}', { company: esc(r.company) }) : t('Decline {company}', { company: esc(r.company) })}</h2>
      <p class="mt-1 text-sm text-white/60">${t('The reason is emailed to {email}. They will not be able to sign in.', { email: esc(r.email) })}</p>
      <div class="mt-4"><label for="cr-note" class="field-label">${t('Reason')}</label>
        <textarea id="cr-note" name="note" rows="3" maxlength="500" spellcheck="true" class="field" required placeholder="${t('e.g. We could not confirm this company as a hiring partner.')}"></textarea>
        <p class="field-error" data-error-for="note"></p></div>
      <div class="mt-5 flex justify-end gap-2"><button type="button" class="btn btn-ghost" data-close>${t('Cancel')}</button><button class="btn btn-primary">${t('Confirm')}</button></div>
    </form>`);
  const form = m.el.querySelector('form');
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const note = form.note.value.trim();
    if (!showFieldErrors(form, note.length >= 3 ? {} : { note: t('Give a short reason') })) return;
    const btn = form.querySelector('.btn-primary');
    setBusy(btn, true, '…');
    try { await decide(r.id, false, note); m.close(); } catch (err) { toast(err.message, 'error'); setBusy(btn, false); }
  });
});

statusSel.addEventListener('change', load);
await load();
onLive('people', load);
