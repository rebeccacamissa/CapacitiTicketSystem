// Recruitment / host company sign-up: company work email -> confirm by email -> approval.
import { api } from '../api.js';
import { showFieldErrors, setBusy, esc, toast } from '../ui.js';
import { brandHtml, backgroundHtml } from '../layout.js';

document.getElementById('bg').outerHTML = backgroundHtml();
document.getElementById('brand').innerHTML = brandHtml({ size: 'h-8' });

const PASSWORD_RE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,72}$/;
// A first, friendly check; the server has the full list and also checks the domain exists.
const PERSONAL = /@(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|icloud|me|aol|proton|protonmail|gmx|mail|yandex|zoho|mweb|telkomsa|webmail|vodamail|mailinator|yopmail)\./i;
const form = document.getElementById('company-form');
const alertBox = document.getElementById('form-alert');
let sentTo = '';

function showDevLink(url) {
  const box = document.getElementById('dev-link');
  box.classList.toggle('hidden', !url);
  if (url) box.innerHTML = `<strong>Demo mode:</strong> email sending isn't set up on this server, so here is your link: <a class="font-semibold text-salmon-50 underline" href="${esc(url)}">Confirm my email</a>`;
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  alertBox.classList.add('hidden');
  const v = (n) => form[n].value.trim();
  const errs = {};
  if (!v('firstName')) errs.firstName = 'First name is required';
  if (!v('surname')) errs.surname = 'Surname is required';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v('email'))) errs.email = 'Enter a valid email address';
  else if (/@capaciti\.org\.za$/i.test(v('email'))) errs.email = 'CAPACITI staff and candidates use their own sign-in. Use your company email address.';
  else if (PERSONAL.test(v('email'))) errs.email = 'Use your company work email, not a personal address';
  if (v('company').length < 2) errs.company = 'Company name is required';
  if (!PASSWORD_RE.test(form.password.value)) errs.password = 'Password needs 8+ characters with upper-case, lower-case and a number';
  if (form.confirm.value !== form.password.value) errs.confirm = 'Passwords do not match';
  if (!form.agree.checked) errs.agree = 'Please confirm to continue';
  if (!showFieldErrors(form, errs)) return;

  const btn = form.querySelector('button.btn-primary');
  setBusy(btn, true, 'Sending…');
  try {
    const out = await api('/auth/register-company', { method: 'POST', body: {
      firstName: v('firstName'), surname: v('surname'), email: v('email'), company: v('company'), position: v('position') || undefined,
      password: form.password.value, agree: true,
    } });
    sentTo = out.email;
    document.getElementById('sent-to').textContent = out.email;
    showDevLink(out.devVerifyUrl);
    form.classList.add('hidden');
    document.getElementById('sent').classList.remove('hidden');
    document.querySelector('#sent h1').focus();
  } catch (err) {
    setBusy(btn, false);
    alertBox.textContent = err.message;
    alertBox.classList.remove('hidden');
    showFieldErrors(form, err.details?.fields || (err.code === 'EMAIL_TAKEN' ? { email: err.message } : {}));
  }
});

document.getElementById('resend').addEventListener('click', async (e) => {
  setBusy(e.currentTarget, true, 'Sending…');
  try {
    const out = await api('/auth/resend-verification', { method: 'POST', body: { email: sentTo } });
    toast(out.message, 'success');
    showDevLink(out.devVerifyUrl);
  } catch (err) { toast(err.message, 'error'); }
  setBusy(e.currentTarget, false);
});
