/**
 * POST /api/subscribe
 *
 * Takes a sign-up for The Anvil and hands it to MKC Core (see _anvil.js, which
 * also lists the environment variables). Body: { email, website, elapsed, page }.
 *
 * A bot gets exactly the answer a person gets, so it learns nothing. The only
 * different answer is for an address that is not an email address.
 */

'use strict';

const { randomUUID } = require('crypto');
const { choppedGmail, begin, deliver, deliverUnstored } = require('./_anvil');

const SITE = 'https://mambaykanu.com';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_MS = 3000;

function readBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch (err) { return null; }
  }
  return req.body;
}

/* Thank the visitor now and finish the work after. Vercel keeps the function
   alive for it; anywhere that cannot, the visitor waits instead. */
function afterwards(work) {
  const store = globalThis[Symbol.for('@vercel/request-context')];
  const ctx = store && store.get && store.get();
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(work);
    return Promise.resolve();
  }
  return work;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const body = readBody(req);
  if (!body || typeof body !== 'object') return res.status(400).json({ error: 'Could not read that submission.' });

  const thanks = () => res.status(200).json({ ok: true });
  const ignore = why => { console.log('Anvil: ignored,', why); return thanks(); };

  // A person never sees this field.
  if (body.website !== undefined && String(body.website).trim()) return ignore('hidden field filled in');

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || email.length > 200 || !EMAIL_RE.test(email)) {
    return res.status(400).json({ field: 'email', error: 'Enter a valid email address.' });
  }

  // The page sends how long it had been open. No number means no page.
  if (typeof body.elapsed !== 'number' || !(body.elapsed >= MIN_MS)) return ignore('sent within 3 seconds');
  if (choppedGmail(email)) return ignore('Gmail address broken up by dots');

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const path = typeof body.page === 'string' && /^\/[\w\-./]{0,200}$/.test(body.page) ? body.page : '/';
  const signup = { ref: 'anvil-' + randomUUID(), email, page: SITE + path };

  const booked = await begin({ ...signup, ip });
  if (booked === 'over') return ignore('more than 5 in an hour');

  await afterwards(booked === 'taken' ? deliver({ ...signup, attempts: 1 }) : deliverUnstored(signup));
  return thanks();
};
