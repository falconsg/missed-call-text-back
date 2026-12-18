/**
 * The built Worker in Cloudflare's own runtime (workerd, through Miniflare), with a
 * real Durable Object. Only Twilio, Claude and Google are replaced.
 *
 *   missed call -> first text -> reply -> sorted -> staff sign in -> answer once
 */
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

const ORIGIN = 'https://texts.example.com';
const STAFF = 'office@example.com';
const CALLER = '+13125550142';
const ACCOUNT = `AC${'0'.repeat(32)}`;
const AUTH_TOKEN = randomBytes(16).toString('hex');
const sent = [];
let mf;

async function outside(request) {
  const url = new URL(request.url);
  if (url.href === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'google' });
  if (url.href === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json({ email: STAFF, email_verified: true });
  if (url.href === `https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT}/Messages.json`) {
    const form = new URLSearchParams(await request.text());
    sent.push({ to: form.get('To'), body: form.get('Body'), callback: form.get('StatusCallback') });
    return Response.json({ sid: `SM${String(sent.length).padStart(32, '0')}`, status: 'queued' }, { status: 201 });
  }
  if (url.href === 'https://api.anthropic.com/v1/messages') {
    const { model } = await request.json();
    const form = { category: 'urgent', summary: 'Burst pipe', name: 'Maria', address: null, requested_time: 'now', suggested_answer: 'Please turn off the water.' };
    return Response.json({
      id: 'msg_1', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: JSON.stringify(form) }],
      stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
    });
  }
  return new Response('unexpected request in test', { status: 500 });
}

before(() => {
  assert.ok(readdirSync('dist').includes('index.js'), 'run npm run build:check first');
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: 'dist/index.js',
      compatibilityDate: '2026-12-01',
      durableObjects: { INBOX: { className: 'InboxObject', useSQLite: true } },
      bindings: {
        BUSINESS_NAME: 'Example Plumbing',
        FIRST_TEXT: 'Sorry we missed your call. How can we help? Reply STOP to opt out.',
        TEXTING_ENABLED: 'true',
        TWILIO_ACCOUNT_SID: ACCOUNT,
        TWILIO_AUTH_TOKEN: AUTH_TOKEN,
        TWILIO_NUMBER: '+13125550100',
        RING_PHONE: '+13125550101',
        TIME_ZONE: 'America/Chicago',
        STAFF_EMAILS: STAFF,
        ANTHROPIC_API_KEY: 'a',
        GOOGLE_CLIENT_ID: 'g',
        GOOGLE_CLIENT_SECRET: 'g',
        COOKIE_KEY: randomBytes(32).toString('base64url'),
      },
      outboundService: outside,
    }),
  );
});
after(() => mf.dispose());

/** A webhook as Twilio sends it, signed with Node's crypto and not the Worker's own code. */
async function webhook(path, fields, token = AUTH_TOKEN) {
  const url = ORIGIN + path;
  const text = Object.keys(fields).sort().reduce((all, name) => all + name + fields[name], url);
  return mf.dispatchFetch(url, {
    method: 'POST',
    headers: { 'X-Twilio-Signature': createHmac('sha1', token).update(text).digest('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
}

const jar = new Map();
async function browse(path, form) {
  const response = await mf.dispatchFetch(ORIGIN + path, {
    redirect: 'manual',
    method: form ? 'POST' : 'GET',
    headers: {
      Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
      ...(form ? { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    ...(form ? { body: new URLSearchParams(form).toString() } : {}),
  });
  for (const cookie of response.headers.getSetCookie()) {
    const [name, value] = cookie.split(';')[0].split(/=(.*)/s);
    if (value) jar.set(name, value);
    else jar.delete(name);
  }
  return response;
}

/** Work that goes on after the webhook was answered needs a moment. */
async function until(check) {
  for (let i = 0; i < 100; i++) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out');
}

test('from a missed call to one answer', async () => {
  const call = { CallSid: 'CA1', From: CALLER, To: '+13125550100' };
  assert.equal((await webhook('/twilio/voice', call, 'wrong token')).status, 403);
  assert.match(await (await webhook('/twilio/voice', call)).text(), /<Dial .*>\+13125550101<\/Number>/);

  // Nobody answers, and Twilio reports it twice at once.
  const missed = { ...call, DialCallStatus: 'no-answer', DialBridged: 'false' };
  await Promise.all([webhook('/twilio/result', missed), webhook('/twilio/result', missed)]);
  await until(() => sent.length);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, CALLER);
  const { pathname, search } = new URL(sent[0].callback);
  assert.equal((await webhook(pathname + search, { MessageSid: `SM${'1'.padStart(32, '0')}`, MessageStatus: 'delivered' })).status, 204);

  // The caller replies. Staff sign in and see it sorted.
  assert.equal((await webhook('/twilio/message', { MessageSid: 'SMin', From: CALLER, Body: 'A pipe burst!' })).status, 200);
  const state = new URL((await browse('/login')).headers.get('Location')).searchParams.get('state');
  assert.equal((await browse(`/login/callback?code=c&state=${encodeURIComponent(state)}`)).headers.get('Location'), '/inbox');
  const list = await until(async () => {
    const html = await (await browse('/inbox')).text();
    return html.includes('Burst pipe') && html;
  });
  const at = /href="(\/inbox\/\d+)"/.exec(list)[1];
  const page = await (await browse(at)).text();
  assert.match(page, /delivered/);
  assert.match(page, /Please turn off the water\.<\/textarea>/);

  // One person, two clicks, one text.
  const field = (name) => new RegExp(`name="${name}" value="([^"]+)"`).exec(page)[1];
  const reply = { csrf: field('csrf'), seen: field('seen'), body: 'On my way.', then: 'wait' };
  const answers = await Promise.all([browse(`${at}/reply`, reply), browse(`${at}/reply`, reply)]);
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 303]);
  assert.deepEqual(sent.map((s) => s.body).slice(1), ['On my way.']);
});
