'use strict';
/**
 * Who may use which email address (CAPACITI Journey Tracker).
 *
 *   Candidates and CAPACITI staff (TDC, Tech Champ, Support / Manager, Administrator,
 *   Placement Specialist) must use a CAPACITI address: @capaciti.org.za
 *   (override with CAPACITI_EMAIL_DOMAINS, a comma-separated list).
 *
 *   External recruitment / host companies must use a WORK address on their own
 *   company domain: not a free personal provider (Gmail, Yahoo, Outlook, ...), not a
 *   throwaway inbox, not a CAPACITI address, and (at sign-up) a domain that exists and
 *   accepts email (DNS MX lookup; set EMAIL_DOMAIN_CHECK=off to skip, e.g. offline).
 *
 * The checks run on sign-up, on admin-created accounts, on role changes, and on every
 * sign-in (without the DNS lookup), so an account can't keep a non-compliant address.
 */
const dns = require('node:dns').promises;
const { AppError } = require('./AppError');

const CAPACITI_ROLES = ['candidate', 'tdc', 'tech_champ', 'support', 'admin', 'placement_specialist'];
const EXTERNAL_ROLES = ['host_company'];

const capacitiDomains = () => (process.env.CAPACITI_EMAIL_DOMAINS || 'capaciti.org.za')
  .split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);

/** Free / personal email providers (including common South African ISP mailboxes). */
const FREE_PROVIDERS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.za', 'yahoo.co.uk', 'ymail.com', 'rocketmail.com',
  'outlook.com', 'outlook.co.za', 'hotmail.com', 'hotmail.co.za', 'hotmail.co.uk', 'live.com', 'live.co.za', 'msn.com',
  'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.net', 'gmx.de',
  'mail.com', 'email.com', 'yandex.com', 'yandex.ru', 'zoho.com', 'zohomail.com', 'tutanota.com', 'tuta.io', 'hey.com',
  'fastmail.com', 'inbox.com', 'mail.ru', 'qq.com', '163.com', '126.com',
  // South African consumer mailboxes
  'mweb.co.za', 'telkomsa.net', 'webmail.co.za', 'vodamail.co.za', 'lantic.net', 'iafrica.com', 'absamail.co.za',
  'afrihost.co.za', 'cybersmart.co.za', 'polka.co.za', 'axxess.co.za', 'workmail.co.za', 'mtnloaded.co.za',
]);

/** Disposable / throwaway inbox services. */
const DISPOSABLE = new Set([
  'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', 'sharklasers.com', '10minutemail.com', 'tempmail.com',
  'temp-mail.org', 'tempmail.net', 'yopmail.com', 'trashmail.com', 'getnada.com', 'dispostable.com', 'maildrop.cc',
  'throwawaymail.com', 'fakeinbox.com', 'mintemail.com', 'mohmal.com', 'emailondeck.com', 'mailnesia.com', 'tempr.email',
]);

const EMAIL_RE = /^[^\s@]+@([a-z0-9-]+\.)+[a-z]{2,}$/i;
const domainOf = (email) => String(email || '').trim().toLowerCase().split('@')[1] || '';
/** example.co.za -> also matches sub.example.co.za for provider lists. */
const inSet = (set, domain) => [...set].some((d) => domain === d || domain.endsWith(`.${d}`));

const isCapacitiEmail = (email) => capacitiDomains().includes(domainOf(email));
const isFreeProvider = (email) => inSet(FREE_PROVIDERS, domainOf(email));
const isDisposable = (email) => inSet(DISPOSABLE, domainOf(email));

const fieldError = (status, code, message, field = 'email') => new AppError(status, code, message, { fields: { [field]: message } });

/**
 * Throws if this address isn't allowed for this role. Formats only (no network), so it
 * is cheap enough for every sign-in. Use checkWorkEmailDomain() too when signing up.
 */
function assertEmailAllowed(role, email, { field = 'email', atSignIn = false } = {}) {
  const addr = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(addr)) throw fieldError(400, 'VALIDATION_ERROR', 'Enter a valid email address', field);
  if (CAPACITI_ROLES.includes(role)) {
    if (!isCapacitiEmail(addr)) {
      throw fieldError(400, 'EMAIL_DOMAIN_NOT_ALLOWED', `CAPACITI candidates and staff must use their CAPACITI email address (for example name.surname@${capacitiDomains()[0]})`, field);
    }
    return;
  }
  if (EXTERNAL_ROLES.includes(role)) {
    // Account creation only: a company can't register with a CAPACITI address.
    if (!atSignIn && isCapacitiEmail(addr)) throw fieldError(400, 'EMAIL_DOMAIN_NOT_ALLOWED', 'CAPACITI staff and candidates sign in with their own CAPACITI account. Recruitment companies use their company email address.', field);
    if (isDisposable(addr)) throw fieldError(400, 'EMAIL_DOMAIN_NOT_ALLOWED', 'Temporary or throwaway email addresses are not accepted. Use your company email address.', field);
    if (isFreeProvider(addr)) throw fieldError(400, 'EMAIL_DOMAIN_NOT_ALLOWED', `Use your company work email, not a personal address (${domainOf(addr)} is a personal email provider).`, field);
  }
}

/**
 * Sign-up only: the company domain must exist and accept email (has MX records, or at
 * least an address record as the email standard allows). Clear "doesn't exist" answers
 * are rejected; DNS outages don't block sign-up (verification by email follows anyway).
 */
async function checkWorkEmailDomain(email, { resolver = dns } = {}) {
  if ((process.env.EMAIL_DOMAIN_CHECK || 'dns') === 'off') return { checked: false };
  const domain = domainOf(email);
  const timeout = (ms) => new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), ms));
  try {
    const mx = await Promise.race([resolver.resolveMx(domain), timeout(5000)]);
    if (mx?.length) return { checked: true, mx: true };
  } catch (err) {
    if (!['ENOTFOUND', 'ENODATA'].includes(err.code)) return { checked: false, error: err.code };
  }
  try {
    const a = await Promise.race([resolver.resolve4(domain), timeout(5000)]);
    if (a?.length) return { checked: true, mx: false };
  } catch (err) {
    if (!['ENOTFOUND', 'ENODATA'].includes(err.code)) return { checked: false, error: err.code };
  }
  throw fieldError(400, 'EMAIL_DOMAIN_INVALID', `We couldn't find a mail server for ${domain}. Check the spelling of your company email address.`);
}

module.exports = {
  CAPACITI_ROLES, EXTERNAL_ROLES, capacitiDomains, domainOf, isCapacitiEmail, isFreeProvider, isDisposable,
  assertEmailAllowed, checkWorkEmailDomain,
};
