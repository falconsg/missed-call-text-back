/** The inbox page: signing in, answering, and what it refuses. */
import { describe, expect, test } from 'vitest';
import { Browser, staffBrowser } from '../demo/browser';
import { readSettings } from '../src/settings';
import { CALLER, setUp } from './helpers';

async function withText(body = 'How much to replace a water heater?', env = {}) {
  const t = setUp(env);
  await t.text(body);
  const staff = await staffBrowser(t.demo);
  const { id } = (await t.find())!;
  const at = `/inbox/${id}`;
  return { ...t, staff, id, at, reply: (fields: Record<string, string>) => staff.submit(at, `${at}/reply`, { then: 'wait', ...fields }) };
}
const notice = async (response: Response) => /role="status"><p>([^<]*)/.exec(await response.text())?.[1];

describe('signing in', () => {
  /** Google, as far as this Worker can see it. */
  const google = (email: string, verified = true) => async (input: string) =>
    Response.json(input === 'https://oauth2.googleapis.com/token' ? { access_token: 'g' } : { email, email_verified: verified });

  async function signIn(email: string, verified = true) {
    const t = setUp();
    t.demo.elsewhere = google(email, verified);
    const browser = new Browser(t.demo);
    const toGoogle = new URL((await browser.request('/login')).headers.get('Location')!);
    expect(toGoogle.origin).toBe('https://accounts.google.com');
    const back = await browser.request(`/login/callback?code=c&state=${toGoogle.searchParams.get('state')}`);
    return { t, browser, back };
  }

  test('staff get in, until they sign out', async () => {
    const { browser, back } = await signIn('Office@Example.com');
    expect(back.headers.get('Location')).toBe('/inbox');
    expect(await browser.page('/inbox')).toContain('Example Plumbing inbox');
    const old = new Map(browser.cookies);
    await browser.submit('/inbox', '/logout', {});
    old.forEach((value, name) => browser.cookies.set(name, value));
    expect((await browser.request('/inbox')).headers.get('Location')).toBe('/login');
  });

  test('others and unverified addresses do not', async () => {
    for (const [email, verified] of [['stranger@example.com', true], ['office@example.com', false]] as const) {
      const { browser, back } = await signIn(email, verified);
      expect(back.status).toBe(403);
      expect((await browser.request('/inbox')).headers.get('Location')).toBe('/login');
    }
  });

  test('a callback this browser did not start is refused', async () => {
    const { t } = await signIn('office@example.com');
    const response = await new Browser(t.demo).request('/login/callback?code=c&state=made-up');
    expect(response.status).toBe(400);
  });

  test('someone taken off the list is out at once', async () => {
    const t = await withText();
    t.demo.env.STAFF_EMAILS = 'someone.else@example.com';
    expect((await t.staff.request(t.at)).headers.get('Location')).toBe('/login');
  });

  test('a session ends after 12 hours', async () => {
    const t = await withText();
    t.clock.now += 12 * 3_600_000 + 1;
    expect((await t.staff.request('/inbox')).headers.get('Location')).toBe('/login');
  });

  test('without finished settings there is no page', async () => {
    const t = await withText();
    t.demo.env.COOKIE_KEY = '';
    const response = await t.staff.request('/inbox');
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('COOKIE_KEY');
  });
});

describe('answering', () => {
  test("the box starts with Claude's suggestion, and what the person wrote is sent", async () => {
    const t = await withText();
    expect(await t.staff.page(t.at)).toMatch(/<textarea[^>]*>Thanks for reaching out/);
    const response = await t.reply({ body: '  We can come Friday.\r\nOK? ' });
    expect(response.headers.get('Location')).toBe(`${t.at}?m=sent`);
    await t.demo.settled();
    expect(t.twilio.sent).toMatchObject([{ to: CALLER, body: 'We can come Friday.\nOK?' }]);
    expect((await t.messages()).at(-1)).toMatchObject({ who: 'office@example.com', state: 'delivered' });
    expect(await t.find()).toMatchObject({ state: 'waiting', suggestion: null });
  });

  test('two clicks at once send one text', async () => {
    const t = await withText();
    const responses = await Promise.all([t.reply({ body: 'Friday?' }), t.reply({ body: 'Friday?' })]);
    expect(t.twilio.sent).toHaveLength(1);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 303]);
  });

  test('a text that came in meanwhile stops the answer, and keeps what was written', async () => {
    const t = await withText();
    const seen = String((await t.messages()).at(-1)!.id);
    await t.text('Actually, please do not come');
    const html = await (await t.reply({ seen, body: 'See you <Friday>' })).text();
    expect(html).toContain('Nothing was sent');
    expect(html).toContain('See you &#60;Friday&#62;</textarea>');
    expect(t.twilio.sent).toEqual([]);
  });

  test('an unclear text has to be settled by a person first', async () => {
    const t = await withText();
    t.twilio.nextSend = 'not_sent_no_answer';
    expect((await t.reply({ body: 'Friday?' })).headers.get('Location')).toBe(`${t.at}?m=unknown`);
    expect(await t.staff.page(t.at)).not.toContain('<textarea');
    const seen = String((await t.messages()).at(-1)!.id);
    expect(await notice(await t.reply({ seen, body: 'Friday?' }))).toMatch(/First settle/);
    expect(t.twilio.sent).toEqual([]);

    await t.staff.submit(t.at, `${t.at}/settle`, { text: seen, sent: 'no' });
    expect((await t.messages()).at(-1)?.state).toBe('failed');
    await t.reply({ body: 'Friday?' });
    expect(t.twilio.sent).toHaveLength(1);
  });

  test('a delivery report settles it without a person', async () => {
    const t = await withText();
    t.twilio.nextSend = 'sent_but_no_answer';
    await t.reply({ body: 'Friday?' });
    const { id } = (await t.messages()).at(-1)!;
    await t.twilio.webhook(`${t.demo.origin}/twilio/message-status?text=${id}`, { MessageSid: t.twilio.sent[0].sid, MessageStatus: 'delivered' });
    expect((await t.messages()).at(-1)?.state).toBe('delivered');
  });

  test('nothing goes to someone who replied STOP or is blocked', async () => {
    const t = await withText();
    const seen = async () => String((await t.messages()).at(-1)!.id);
    await t.text('STOP');
    expect(await t.staff.page(t.at)).not.toContain('<textarea');
    expect(await notice(await t.reply({ seen: await seen(), body: 'Hi' }))).toMatch(/replied STOP/);
    await t.text('START');
    await t.staff.submit(t.at, `${t.at}/block`, { blocked: 'yes' });
    expect(await notice(await t.reply({ seen: await seen(), body: 'Hi' }))).toMatch(/blocked/);
    expect(t.twilio.sent).toEqual([]);
  });

  test('empty and very long answers are not sent', async () => {
    const t = await withText();
    expect(await notice(await t.reply({ body: '  ' }))).toMatch(/Write something/);
    expect(await notice(await t.reply({ body: 'a'.repeat(1601) }))).toMatch(/too long/);
    expect(t.twilio.sent).toEqual([]);
  });

  test('a caller who got no text at night can get the first text by hand', async () => {
    const t = setUp();
    t.clock.now = Date.parse('2026-12-15T23:00:00-06:00');
    await t.call('no_answer');
    const html = await (await staffBrowser(t.demo)).page(`/inbox/${(await t.find())!.id}`);
    expect(html).toMatch(/<textarea[^>]*>Hi, this is Example Plumbing/);
    expect(html).toContain('It is quiet hours now');
  });

  test('handled, reopened, blocked, unblocked', async () => {
    const t = await withText();
    const press = (action: string, fields: Record<string, string>) => t.staff.submit(t.at, `${t.at}/${action}`, fields);
    await press('state', { state: 'handled' });
    expect((await t.find())?.state).toBe('handled');
    await press('state', { state: 'answer' });
    expect((await t.find())?.state).toBe('answer');
    await press('block', { blocked: 'yes' });
    expect(await t.find()).toMatchObject({ state: 'handled', blocked: 1 });
    await press('block', { blocked: 'no' });
    expect((await t.find())?.blocked).toBe(0);
    expect((await t.demo.inbox.activity(4)).map((a) => a.action.split(' ')[0])).toEqual(['unblocked', 'blocked', 'reopened', 'marked']);
  });
});

describe('what the page refuses', () => {
  test('forms from another site, or without the right token', async () => {
    const t = await withText();
    const seen = String((await t.messages()).at(-1)!.id);
    const tries = [
      () => t.staff.submit(t.at, `${t.at}/reply`, { body: 'Hi', seen }, 'https://evil.example'),
      () => t.staff.submit(t.at, `${t.at}/reply`, { body: 'Hi', seen, csrf: 'wrong' }),
      () => t.staff.submit(t.at, `${t.at}/block`, { blocked: 'yes', csrf: '' }),
    ];
    for (const attempt of tries) expect((await attempt()).status).toBe(403);
    expect(t.twilio.sent).toEqual([]);
    expect((await t.find())?.blocked).toBe(0);
  });

  test('anyone not signed in', async () => {
    const t = await withText();
    const visitor = new Browser(t.demo);
    for (const path of ['/inbox', t.at]) expect((await visitor.request(path)).headers.get('Location')).toBe('/login');
    const post = await visitor.request(`${t.at}/reply`, { method: 'POST', headers: { Origin: t.demo.origin }, body: 'body=Hi' });
    expect(post.status).toBe(403);
    expect(await post.text()).toContain('Nothing was sent or changed');
    expect(t.twilio.sent).toEqual([]);
  });

  test('text from callers can not become part of the page', async () => {
    const nasty = '<script>alert(1)</script>"><img src=x onerror=alert(1)>';
    const t = await withText(nasty);
    for (const path of ['/inbox', t.at]) {
      const response = await t.staff.request(path);
      const html = await response.text();
      expect(html).not.toMatch(/<script|<img/);
      expect(html).toContain('&#60;script&#62;');
      expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    }
  });

  test('pages that do not exist', async () => {
    const t = await withText();
    expect((await t.staff.request('/inbox/999')).headers.get('Location')).toBe('/inbox');
    expect((await t.staff.request('/admin')).status).toBe(404);
    expect((await t.staff.request('/')).headers.get('Location')).toBe('/inbox');
  });
});

test('the example settings in wrangler.jsonc only miss what the owner has to fill in', async () => {
  const { readFileSync } = await import('node:fs');
  const json = readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, '');
  expect(readSettings(JSON.parse(json).vars).problems).toEqual([
    'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_NUMBER', 'STAFF_EMAILS', 'ANTHROPIC_API_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'COOKIE_KEY',
  ]);
});
