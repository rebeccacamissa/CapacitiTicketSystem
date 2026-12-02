// Confirms an email address from the link in the confirmation email (?token=...).
import { api } from '../api.js';
import { esc } from '../ui.js';
import { brandHtml, backgroundHtml } from '../layout.js';

document.getElementById('bg').outerHTML = backgroundHtml();
document.getElementById('brand').innerHTML = brandHtml({ size: 'h-8' });

const box = document.getElementById('result');
const show = (title, body, tone = '') => {
  box.innerHTML = `<h1 class="text-2xl ${tone}" tabindex="-1">${esc(title)}</h1><p class="text-sm text-white/70">${body}</p>`;
  box.querySelector('h1').focus();
};
const token = new URLSearchParams(location.search).get('token');
// Keep the token out of the address bar and browser history once read.
history.replaceState(null, '', location.pathname);

if (!token) {
  show('Link incomplete', 'This confirmation link is missing its code. Open the link from your email again, or sign in to ask for a new one.', 'text-warn');
} else {
  try {
    const out = await api('/auth/verify-email', { method: 'POST', body: { token } });
    if (out.role === 'host_company' && out.approvalStatus !== 'approved') {
      show('Email confirmed', 'Thank you. The CAPACITI placement team will now review your company access request and email you when it is approved. You can sign in after that.');
    } else {
      show('Email confirmed', 'Your account is active. <a class="font-semibold text-salmon-50 underline" href="/">Sign in</a> to get started.', 'text-ok');
    }
  } catch (err) {
    show('This link has expired', `${esc(err.message)}`, 'text-warn');
  }
}
