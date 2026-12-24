/**
 * GET /api/anvil-retry, called by Vercel every 15 minutes (vercel.json, crons).
 *
 * Sends the sign-ups MKC Core could not take the first time, each with the ref
 * it was born with. It takes no input and only does what is already due, so an
 * extra call changes nothing. Set CRON_SECRET to have it answer Vercel alone.
 */

'use strict';

const { due, deliver } = require('./_anvil');

module.exports = async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized.' });
  }
  res.setHeader('Cache-Control', 'no-store');

  let rows;
  try {
    rows = await due(5) || [];
  } catch (err) {
    console.error('Anvil retry: could not read what is due -', err.message);
    return res.status(503).json({ ok: false });
  }
  // One at a time: two sign-ups from one person must not race each other.
  for (const row of rows) await deliver(row);
  return res.status(200).json({ ok: true });
};
