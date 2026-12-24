/**
 * The Anvil: getting a sign-up from this site into MKC Core.
 *
 * Core (core.mkcworkspace.com) adds or updates the lead, tags the person
 * "Anvil · Updates sign-up" in Mambay Co's Systeme.io and screens for spam.
 * Nothing else here may do any of that, or people get added twice.
 *
 * Every sign-up has one ref for life. Core makes nothing twice for the same
 * ref, so trying again is always safe.
 *
 * UNTIL THE CRM MOVES: Core answers crm.code "clickup" while the CRM lists
 * still live in ClickUp. Only then does the old ClickUp step run, once per
 * sign-up. When Core stops saying it, the step stops by itself, and the part
 * marked CLICKUP STEP below can be deleted.
 *
 * Environment variables:
 *   MKC_CORE_FORMS_KEY          (required) made in Core: Admin Console, MKC Core,
 *                                          Connections, "Forms and booking pages"
 *   SUPABASE_URL                (required) holds sign-ups until Core has them,
 *   SUPABASE_SERVICE_ROLE_KEY   (required) and the hourly count
 *                                          (table: supabase/anvil_signups.sql)
 *   RESEND_API_KEY              (optional) mails CONTACT_TO if one never gets through
 *   CONTACT_TO, CONTACT_FROM    (optional) as in contact.js
 */

'use strict';

const { createHmac } = require('crypto');
const { recordLead } = require('./_crm');

const CORE_URL = 'https://core.mkcworkspace.com/api/lead-activity';
const CORE_TIMEOUT_MS = 25000;
const DB_TIMEOUT_MS = 6000;

// Minutes to wait after each failed try. About three days in all.
const WAITS = [5, 15, 60, 180, 360, 720, 1440, 1440];

const MAX_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

/* ------------------------------------------------------------- bot checks */

/** a.bc.d.e.12@gmail.com: one mailbox dressed up as many. Five or more pieces. */
function choppedGmail(email) {
  const m = /^([^@]+)@(?:gmail|googlemail)\.com$/i.exec(email);
  return Boolean(m) && m[1].split('+')[0].split('.').filter(Boolean).length >= 5;
}

/** The mailbox an address really lands in: Gmail ignores dots and anything after a plus. */
function mailbox(email) {
  const [local, domain] = email.toLowerCase().split('@');
  if (!/^(gmail|googlemail)\.com$/.test(domain)) return `${local}@${domain}`;
  return `${local.split('+')[0].replace(/\./g, '')}@gmail.com`;
}

/** One connection. An IPv6 line has a whole /64 to pick from, so only that part counts. */
function network(ip) {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.split('::');
  const a = head ? head.split(':') : [];
  const b = tail ? tail.split(':') : [];
  const full = tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return full.slice(0, 4).map(h => h.replace(/^0+(?=.)/, '')).join(':');
}

/* The count kept in memory, for when the database cannot be reached. */
const recent = new Map();
function overHourlyInMemory(key) {
  const now = Date.now();
  if (recent.size > 5000) recent.clear();
  const times = (recent.get(key) || []).filter(t => now - t < HOUR_MS);
  if (times.length >= MAX_PER_HOUR) return true;
  recent.set(key, [...times, now]);
  return false;
}

/* --------------------------------------------------------------- database */

const db = () => ({ url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY });

async function dbCall(method, path, body) {
  const { url, key } = db();
  if (!url || !key) throw new Error('Supabase is not configured');
  const r = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(DB_TIMEOUT_MS)
  });
  if (!r.ok) throw new Error(`Supabase answered ${r.status}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

const keyed = value => createHmac('sha256', db().key || '').update(`anvil:${value}`).digest('hex');

/**
 * Books a sign-up in. 'taken' (stored, will be retried), 'over' (too many this
 * hour), or 'unstored' (the database is out of reach, so memory did the count).
 */
async function begin({ ref, email, page, ip }) {
  try {
    const ok = await dbCall('POST', 'rpc/anvil_begin', {
      p_ref: ref, p_email: email, p_page: page,
      p_ip: keyed(network(ip)), p_mailbox: keyed(mailbox(email))
    });
    return ok ? 'taken' : 'over';
  } catch (err) {
    console.error('Anvil: could not store', ref, '-', err.message);
    const over = [`ip:${network(ip)}`, `box:${mailbox(email)}`].some(overHourlyInMemory);
    return over ? 'over' : 'unstored';
  }
}

const due = limit => dbCall('POST', 'rpc/anvil_due', { p_limit: limit });
const save = (ref, patch) => dbCall('PATCH', `anvil_signups?ref=eq.${encodeURIComponent(ref)}`, patch);

/* --------------------------------------------------------------- MKC Core */

/**
 * One try at Core.
 * outcome  'done'     Core has the person, nothing left to do
 *          'again'    try later with the same ref
 *          'key'      the key is missing or wrong: try later, and tell someone
 *          'refused'  Core will never take this one as it is
 * clickup  true when Core says the CRM still lives in ClickUp
 */
async function askCore({ ref, email, page }) {
  const key = (process.env.MKC_CORE_FORMS_KEY || '').trim();
  if (!key) return { outcome: 'key', clickup: false, said: 'MKC_CORE_FORMS_KEY is not set' };

  let status, body;
  try {
    const r = await fetch(CORE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Form-Secret': key },
      body: JSON.stringify({ ref, brand: 'ANVIL', action: 'updates_signup', person: { email }, page }),
      signal: AbortSignal.timeout(CORE_TIMEOUT_MS)
    });
    status = r.status;
    body = await r.json().catch(() => null) || {};
  } catch (err) {
    return { outcome: 'again', clickup: false, said: `no answer (${err.name})` };
  }

  const crm = body.crm || {};
  const systeme = body.systeme || {};
  const clickup = crm.code === 'clickup';
  // Core's own words, for the log. Never the address.
  const said = [status, body.error, clickup ? 'crm: clickup' : crm.error && `crm: ${crm.error}`, systeme.error && `systeme: ${systeme.error}`]
    .filter(Boolean).join(' | ').split(email).join('[email]').slice(0, 300);

  if (status === 401 || status === 403) return { outcome: 'key', clickup, said };
  if (status === 400 || status === 413) return { outcome: 'refused', clickup, said };
  if (status === 200 && body.ok === true) return { outcome: 'done', clickup, said };
  // "clickup" makes the whole answer ok: false even when Systeme.io went fine.
  if (status === 200 && clickup && (systeme.ok || systeme.skipped)) return { outcome: 'done', clickup, said };
  return { outcome: 'again', clickup, said };
}

/* ---------------------------------------------------------------- telling */

async function tellMe(row, why) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.CONTACT_FROM || 'Mambay Kanu <onboarding@resend.dev>',
        to: [process.env.CONTACT_TO || 'contact@mambaykanu.com'],
        subject: '[The Anvil] A sign-up has not reached MKC Core',
        text: `${row.email} signed up for The Anvil.\n\n${why}\n\nReference: ${row.ref}\nLast answer: ${row.said}`
      }),
      signal: AbortSignal.timeout(10000)
    });
    if (!r.ok) console.error('Anvil: the warning email was refused:', r.status);
  } catch (err) {
    console.error('Anvil: the warning email did not send:', err.name);
  }
}

/* ------------------------------------------------------------- delivering */

/** One try at the whole job. Returns { finished, refused, key, clickupDone, said }. */
async function attempt(row) {
  const core = await askCore(row);
  let clickupDone = Boolean(row.clickup_done);

  // CLICKUP STEP: delete from here...
  if (core.clickup && !clickupDone) {
    const old = await recordLead(
      { email: row.email, source: 'anvil', sourceDetail: 'The Anvil signup' },
      { message: 'Joined The Anvil from the site.' }
    );
    clickupDone = old.clickup === 'synced';
    if (!clickupDone) core.said += ' | the ClickUp step did not finish';
  }
  // ...to here, once Core no longer answers "clickup".

  const crmSettled = !core.clickup || clickupDone;
  return {
    finished: core.outcome === 'done' && crmSettled,
    refused: core.outcome === 'refused',
    key: core.outcome === 'key',
    clickupDone,
    said: core.said
  };
}

/** One try at a stored sign-up, and what happens to it next. Never throws. */
async function deliver(row) {
  const tries = row.attempts || 1;
  try {
    const r = await attempt(row);
    const base = { clickup_done: r.clickupDone, last_answer: r.said };
    console.log('Anvil', row.ref, 'try', tries, r.finished ? 'done' : 'not yet', '-', r.said);

    if (r.finished) {
      await save(row.ref, { ...base, status: 'done', email: null, next_try_at: null });
      return 'done';
    }
    const wait = WAITS[tries - 1];
    if (r.refused || !wait) {
      await tellMe({ ...row, said: r.said }, 'I have stopped trying, so please add this one in MKC Core by hand.');
      await save(row.ref, { ...base, status: 'failed', next_try_at: null });
      return 'failed';
    }
    if (r.key && tries === 1) {
      await tellMe({ ...row, said: r.said }, 'MKC Core did not accept the key. Check MKC_CORE_FORMS_KEY in Vercel (project mco-mkp-site) and redeploy. This sign-up is saved and will be sent again by itself for about three days.');
    }
    await save(row.ref, { ...base, next_try_at: new Date(Date.now() + wait * 60000).toISOString() });
    return 'waiting';
  } catch (err) {
    // Still stored as pending, so it comes due again by itself.
    console.error('Anvil: trouble with', row.ref, '-', err.message);
    return 'waiting';
  }
}

/** For when the database is out of reach: a few quick tries, then an email. Never throws. */
async function deliverUnstored(row, pauses = [5000, 20000]) {
  let last = { clickupDone: false, said: '' };
  for (let i = 0; i <= pauses.length; i++) {
    if (i) await new Promise(resolve => setTimeout(resolve, pauses[i - 1]));
    try {
      last = await attempt({ ...row, clickup_done: last.clickupDone });
    } catch (err) {
      last = { ...last, said: err.message };
    }
    console.log('Anvil', row.ref, 'unstored try', i + 1, last.finished ? 'done' : 'not yet', '-', last.said);
    if (last.finished) return 'done';
    if (last.refused || last.key) break;
  }
  await tellMe({ ...row, said: last.said }, 'It could not be saved for later either, so please add this one in MKC Core by hand.');
  return 'failed';
}

module.exports = { choppedGmail, mailbox, network, begin, due, deliver, deliverUnstored };
