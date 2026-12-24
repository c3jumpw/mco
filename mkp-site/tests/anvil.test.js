// node --test mkp-site/tests/anvil.test.js
// Core, ClickUp, Supabase and Resend are all stand-ins: nothing leaves this machine.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', MKC_CORE_FORMS_KEY: 'forms-key',
  CLICKUP_TOKEN: 'cu', CLICKUP_LEADS_LIST_ID: 'leads', CLICKUP_CONTACTS_LIST_ID: 'contacts', RESEND_API_KEY: 're'
});

const subscribe = require('../api/subscribe.js');
const retry = require('../api/anvil-retry.js');
const { choppedGmail, mailbox, network, deliverUnstored } = require('../api/_anvil.js');

const CLICKUP = { ok: false, code: 'clickup', error: 'The CRM lists still live in ClickUp' };
const TAGGED = { ok: true, contactId: 1 };
let world;

const reply = (status, body) => new Response(body === undefined ? '' : JSON.stringify(body), { status });

function fresh(core) {
  world = { core, asked: [], rows: new Map(), tasks: [], comments: 0, leads: new Map(), mails: [], dbDown: false, clickupDown: false, clock: 0 };
}

global.fetch = async (url, init = {}) => {
  const u = String(url), body = init.body ? JSON.parse(init.body) : null;
  if (u.startsWith('https://core.mkcworkspace.com')) {
    world.asked.push({ url: u, headers: init.headers, body });
    // One answer is [status, body]; a list of them is used up in order, the last one repeating.
    const many = typeof world.core[0] !== 'number';
    const next = many ? (world.core.length > 1 ? world.core.shift() : world.core[0]) : world.core;
    if (next instanceof Error) throw next;
    return reply(next[0], next[1]);
  }
  if (u.startsWith('https://api.resend.com')) { world.mails.push({ url: u, body }); return reply(200, {}); }
  if (u.startsWith('https://api.clickup.com')) {
    if (world.clickupDown) return reply(500, {});
    if (u.endsWith('/comment')) { world.comments++; return reply(200, {}); }
    if (init.method === 'POST') { world.tasks.push(body.name); return reply(200, { id: 't' + world.tasks.length }); }
    return reply(200, { tasks: [], last_page: true });
  }
  if (world.dbDown) throw new TypeError('fetch failed');
  const now = Date.now() + world.clock;
  if (u.endsWith('rpc/anvil_begin')) {
    const hour = [...world.rows.values()].filter(r => now - r.created < 3600e3);
    if (hour.filter(r => r.ip === body.p_ip).length >= 5 || hour.filter(r => r.box === body.p_mailbox).length >= 5) return reply(200, false);
    world.rows.set(body.p_ref, { ref: body.p_ref, email: body.p_email, page: body.p_page, ip: body.p_ip, box: body.p_mailbox, created: now, status: 'pending', attempts: 1, clickup_done: false, next_try_at: new Date(now + 3e5).toISOString() });
    return reply(200, true);
  }
  if (u.endsWith('rpc/anvil_due')) {
    const out = [...world.rows.values()].filter(r => r.status === 'pending' && Date.parse(r.next_try_at) <= now).slice(0, body.p_limit);
    out.forEach(r => { r.attempts++; });
    return reply(200, out.map(r => ({ ...r })));
  }
  if (u.includes('/anvil_signups?ref=eq.')) { Object.assign(world.rows.get(decodeURIComponent(u.split('eq.')[1])), body); return reply(200); }
  if (u.includes('/crm_leads')) {
    const email = /email=ilike\.([^&]+)/.exec(u);
    if (email) { const l = world.leads.get(decodeURIComponent(email[1])); return reply(200, l ? [l] : []); }
    if (init.method === 'POST') { const l = { id: 'L' + world.leads.size, ...body }; world.leads.set(body.email, l); return reply(200, [{ ...l }]); }
    const l = [...world.leads.values()].find(x => u.includes(`id=eq.${x.id}`)); Object.assign(l, body); return reply(200, [{ ...l }]);
  }
  throw new Error('unexpected call: ' + u);
};
for (const k of ['log', 'warn', 'error']) console[k] = () => {};

async function call(handler, { method = 'POST', body, headers = {} } = {}) {
  const out = { headers: {} };
  const res = {
    setHeader(k, v) { out.headers[k] = v; }, status(s) { out.status = s; return res; }, json(b) { out.body = b; return res; }
  };
  await handler({ method, body, headers: { 'x-forwarded-for': '203.0.113.9', ...headers } }, res);
  return out;
}
const person = (over = {}) => ({ email: 'jane@acme.com', website: '', elapsed: 9000, page: '/', ...over });
const join = (over, headers) => call(subscribe, { body: person(over), headers });
const later = async minutes => { world.clock += minutes * 60000; return call(retry, { method: 'GET' }); };
const only = () => [...world.rows.values()][0];
const THANKS = { status: 200, headers: {}, body: { ok: true } };

test('Core gets exactly what it asked for, with the key in the header', async () => {
  fresh([200, { ok: true, crm: { ok: true }, systeme: TAGGED }]);
  assert.deepEqual(await join({ email: ' Jane@Acme.com ' }), THANKS);
  const [a] = world.asked;
  assert.equal(a.url, 'https://core.mkcworkspace.com/api/lead-activity');
  assert.equal(a.headers['X-Form-Secret'], 'forms-key');
  assert.match(a.body.ref, /^anvil-[0-9a-f-]{36}$/);
  assert.deepEqual({ ...a.body, ref: 0 }, { ref: 0, brand: 'ANVIL', action: 'updates_signup', person: { email: 'jane@acme.com' }, page: 'https://mambaykanu.com/' });
});

test('200 ok: done, nothing in ClickUp or crm_leads, address wiped, no email', async () => {
  fresh([200, { ok: true, crm: { ok: true }, systeme: TAGGED }]);
  await join();
  assert.equal(only().status, 'done'); assert.equal(only().email, null);
  assert.deepEqual([world.tasks.length, world.leads.size, world.mails.length], [0, 0, 0]);
  await later(600); assert.equal(world.asked.length, 1);
});

test('"clickup" with a 200 and ok false: the old step runs once and it is done', async () => {
  fresh([200, { ok: false, crm: CLICKUP, systeme: TAGGED }]);
  assert.deepEqual(await join(), THANKS);
  assert.deepEqual(world.tasks, ['jane@acme.com: The Anvil signup']);
  assert.equal(only().status, 'done');
  await later(600); assert.equal(world.tasks.length, 1); assert.equal(world.asked.length, 1);
});

test('"clickup" while Systeme.io fails (502): ClickUp once, Core again with the same ref', async () => {
  fresh([[502, { ok: false, crm: CLICKUP, systeme: { ok: false, error: 'down' } }], [502, { ok: false, crm: CLICKUP, systeme: { ok: false, error: 'down' } }], [200, { ok: false, crm: CLICKUP, systeme: TAGGED }]]);
  assert.deepEqual(await join(), THANKS);
  await later(6); await later(16);
  assert.equal(world.asked.length, 3); assert.equal(new Set(world.asked.map(a => a.body.ref)).size, 1);
  assert.equal(world.tasks.length, 1); assert.equal(world.comments, 0); assert.equal(only().status, 'done');
});

test('ClickUp itself down: kept and tried again', async () => {
  fresh([200, { ok: false, crm: CLICKUP, systeme: TAGGED }]);
  world.clickupDown = true; await join(); assert.equal(only().status, 'pending');
  world.clickupDown = false; await later(6);
  assert.equal(world.tasks.length, 1); assert.equal(only().status, 'done');
});

for (const [name, answer] of [['429', [429, { error: 'Too many' }]], ['500', [500, {}]], ['503', [503]], ['no answer', new TypeError('fetch failed')], ['half done', [200, { ok: false, crm: { ok: true }, systeme: { ok: false, error: 'x' } }]]]) {
  test(`${name}: same thank-you, then again with the same ref`, async () => {
    fresh([answer, [200, { ok: true, crm: { ok: true, replay: true }, systeme: TAGGED }]]);
    assert.deepEqual(await join(), THANKS);
    assert.equal(only().status, 'pending');
    await later(2); assert.equal(world.asked.length, 1, 'too early');
    await later(4); assert.equal(world.asked.length, 2);
    assert.equal(world.asked[0].body.ref, world.asked[1].body.ref);
    assert.deepEqual([only().status, world.tasks.length, world.mails.length], ['done', 0, 0]);
  });
}

test('401: same thank-you, one warning, sent once the key is right', async () => {
  fresh([[401, { error: 'Unauthorized.' }], [401, { error: 'Unauthorized.' }], [200, { ok: true, crm: { ok: true }, systeme: TAGGED }]]);
  assert.deepEqual(await join(), THANKS);
  await later(6); assert.equal(world.mails.length, 1); assert.match(world.mails[0].body.text, /MKC_CORE_FORMS_KEY/);
  await later(16); assert.equal(only().status, 'done');
});

test('no key set at all: nothing is sent to Core, the sign-up is kept', async () => {
  fresh([200, {}]); const k = process.env.MKC_CORE_FORMS_KEY; delete process.env.MKC_CORE_FORMS_KEY;
  assert.deepEqual(await join(), THANKS); process.env.MKC_CORE_FORMS_KEY = k;
  assert.equal(world.asked.length, 0); assert.equal(only().status, 'pending');
});

test('400 is final: no retry, one email so nobody is lost', async () => {
  fresh([400, { error: 'Unknown brand' }]);
  assert.deepEqual(await join(), THANKS); await later(9999);
  assert.deepEqual([only().status, world.asked.length, world.mails.length], ['failed', 1, 1]);
});

test('Core down for days: nine tries, then one email with the address', async () => {
  fresh([500, {}]); await join();
  for (let i = 0; i < 20; i++) await later(1441);
  assert.deepEqual([world.asked.length, world.mails.length, only().status], [9, 1, 'failed']);
  assert.match(world.mails[0].body.text, /jane@acme\.com/);
});

test('bots get the same thank-you and nothing is sent or stored', async () => {
  fresh([200, { ok: true }]);
  for (const over of [{ website: 'http://x' }, { elapsed: 2999 }, { elapsed: undefined }, { elapsed: '9000' }, { elapsed: NaN }, { email: 'a.bc.d.e.12@gmail.com' }, { email: 'A.b.c.d.e+x@GoogleMail.com' }]) {
    assert.deepEqual(await join(over), THANKS, JSON.stringify(over));
  }
  assert.deepEqual([world.asked.length, world.rows.size, world.tasks.length, world.mails.length], [0, 0, 0, 0]);
});

test('the dots rule: Gmail only, five pieces or more', () => {
  assert.equal(choppedGmail('ete.yon.i.tim.o.7.3.2@gmail.com'), true);
  assert.equal(choppedGmail('ireda.yovu18.1@gmail.com'), false);
  assert.equal(choppedGmail('first.middle.last.jr@gmail.com'), false);
  assert.equal(choppedGmail('a.b.c.d.e@acme.com'), false);
});

test('five an hour from one internet address, then quiet, then open again', async () => {
  fresh([200, { ok: true, crm: { ok: true }, systeme: TAGGED }]);
  for (let i = 0; i < 7; i++) assert.deepEqual(await join({ email: `p${i}@acme.com` }), THANKS);
  assert.equal(world.asked.length, 5);
  await join({ email: 'other@acme.com' }, { 'x-forwarded-for': '198.51.100.7' }); assert.equal(world.asked.length, 6);
  world.clock += 61 * 60000; await join({ email: 'p9@acme.com' }); assert.equal(world.asked.length, 7);
});

test('five an hour to one mailbox, however its dots move', async () => {
  fresh([200, { ok: true, crm: { ok: true }, systeme: TAGGED }]);
  const same = ['jane.doe', 'janedoe', 'j.anedoe', 'ja.nedoe', 'jan.edoe', 'jane.d.oe', 'janedo.e+1'];
  for (let i = 0; i < same.length; i++) await join({ email: same[i] + '@gmail.com' }, { 'x-forwarded-for': `198.51.100.${i}` });
  assert.equal(world.asked.length, 5);
});

test('address helpers', () => {
  assert.equal(mailbox('J.Doe+x@googlemail.com'), 'jdoe@gmail.com'); assert.equal(mailbox('J.Doe@acme.com'), 'j.doe@acme.com');
  assert.equal(network('2001:db8:1:2:aaaa::1'), network('2001:0db8:1:2:bbbb:c:d:e'));
  assert.notEqual(network('2001:db8:1:2::1'), network('2001:db8:1:3::1')); assert.equal(network('203.0.113.9'), '203.0.113.9');
});

test('database down: still reaches Core, and the count holds in memory', async () => {
  fresh([200, { ok: true, crm: { ok: true }, systeme: TAGGED }]); world.dbDown = true;
  for (let i = 0; i < 7; i++) assert.deepEqual(await join({ email: `m${i}@acme.com` }, { 'x-forwarded-for': '192.0.2.44' }), THANKS);
  assert.equal(world.asked.length, 5);
});

test('database and Core both down: quick tries with one ref, then an email', async () => {
  fresh([500, {}]); world.dbDown = true;
  assert.equal(await deliverUnstored({ ref: 'anvil-x', email: 'jane@acme.com', page: 'p' }, [1, 1]), 'failed');
  assert.equal(world.asked.length, 3); assert.equal(world.mails.length, 1);
});

test('a bad address is the one thing the visitor is told about', async () => {
  fresh([200, { ok: true }]);
  for (const email of ['', 'nope', 'a@b', 'a b@c.com', 5]) assert.equal((await join({ email })).status, 400);
  assert.equal((await call(subscribe, { method: 'GET' })).status, 405);
  assert.equal((await call(subscribe, { body: '{bad' })).status, 400); assert.equal(world.asked.length, 0);
});

test('a page path cannot carry anything but a path', async () => {
  fresh([200, { ok: true, crm: { ok: true }, systeme: TAGGED }]);
  await join({ page: '/library' }); await join({ email: 'b@acme.com', page: 'https://evil.test/?x=1' });
  assert.deepEqual(world.asked.map(a => a.body.page), ['https://mambaykanu.com/library', 'https://mambaykanu.com/']);
});

test('on Vercel the visitor is thanked before the work is finished', async () => {
  fresh([200, { ok: true, crm: { ok: true }, systeme: TAGGED }]);
  const held = []; const K = Symbol.for('@vercel/request-context');
  globalThis[K] = { get: () => ({ waitUntil: p => held.push(p) }) };
  assert.deepEqual(await join(), THANKS); delete globalThis[K];
  assert.equal(held.length, 1); await Promise.all(held); assert.equal(only().status, 'done');
});

test('with CRON_SECRET set, the retry address answers only Vercel', async () => {
  fresh([200, { ok: true }]); process.env.CRON_SECRET = 's';
  assert.equal((await call(retry, { method: 'GET' })).status, 401);
  assert.equal((await call(retry, { method: 'GET', headers: { authorization: 'Bearer s' } })).status, 200); delete process.env.CRON_SECRET;
});
