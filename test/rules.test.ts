/** The small rules: numbers, quiet hours, settings, keywords, signatures. */
import { describe, expect, test } from 'vitest';
import type { Env } from '../src/env';
import { formatPhone, numberProblem } from '../src/numbers';
import { isQuiet, parseQuietHours } from '../src/quiet-hours';
import { readSettings } from '../src/settings';
import { keywordIn } from '../src/text-back';
import { readWebhook, signatureFor } from '../src/twilio/signature';
import { setUp } from './helpers';

describe('which numbers can get a text', () => {
  test.each([
    ['+13125550142', null],
    ['anonymous', 'hidden'],
    ['', 'hidden'],
    ['sip:someone@example.com', 'hidden'],
    ['+18005550142', 'toll_free'],
    ['+18885550142', 'toll_free'],
    ['+19005550142', 'invalid'],
    ['+10005550142', 'invalid'],
    ['+1312555', 'invalid'],
    ['+442079460000', 'invalid'],
    ['+13125550101', 'staff'],
  ])('%s: %s', (from, problem) => expect(numberProblem(from, ['+13125550101'])).toBe(problem));

  test('numbers are easy to read', () => {
    expect(formatPhone('+13125550142')).toBe('(312) 555-0142');
    expect(formatPhone('+442079460000')).toBe('+442079460000');
  });
});

describe('quiet hours', () => {
  const at = (iso: string, hours = '21:00-08:00', zone = 'America/Chicago') => isQuiet(Date.parse(iso), parseQuietHours(hours), zone);

  test('run past midnight, and end on the minute', () => {
    expect(at('2026-12-15T20:59:00-06:00')).toBe(false);
    expect(at('2026-12-15T21:00:00-06:00')).toBe(true);
    expect(at('2026-12-16T00:00:00-06:00')).toBe(true);
    expect(at('2026-12-16T07:59:00-06:00')).toBe(true);
    expect(at('2026-12-16T08:00:00-06:00')).toBe(false);
  });

  test('can be within one day', () => {
    expect(at('2026-12-15T12:30:00-06:00', '12:00-13:00')).toBe(true);
    expect(at('2026-12-15T13:00:00-06:00', '12:00-13:00')).toBe(false);
  });

  test("follow the business's clock through daylight saving", () => {
    // 13:30 UTC is 7:30 in Chicago in winter and 8:30 in summer.
    expect(at('2026-12-15T13:30:00Z')).toBe(true);
    expect(at('2026-07-15T13:30:00Z')).toBe(false);
  });

  test('reject anything unclear', () => {
    for (const value of ['9pm-8am', '21-08', '25:00-08:00', '08:00-08:00']) expect(parseQuietHours(value)).toBeNull();
  });
});

describe('settings', () => {
  const env = setUp().demo.env;
  const problems = (change: Partial<Env>) => readSettings({ ...env, ...change }).problems;

  test('the demo settings are complete', () => expect(problems({})).toEqual([]));

  test.each<[keyof Env, string]>([
    ['FIRST_TEXT', ''],
    ['TWILIO_ACCOUNT_SID', 'SK123'],
    ['TWILIO_NUMBER', '312-555-0100'],
    ['RING_PHONE', '+13125550100'], // the Twilio number itself: an endless loop
    ['RING_SECONDS', '600'],
    ['TIME_ZONE', 'Chicago'],
    ['QUIET_HOURS', '9pm to 8am'],
    ['TEXT_AGAIN_AFTER_HOURS', '0'],
    ['TEXTING_ENABLED', 'yes'],
    ['STAFF_EMAILS', ''],
    ['STAFF_EMAILS', 'office'],
    ['ALERT_WEBHOOK_URL', 'http://example.com'],
    ['COOKIE_KEY', 'short'],
  ])('%s = "%s" is named as a problem', (name, value) => expect(problems({ [name]: value })).toEqual([name]));

  test('automatic texts are off unless switched on', () => {
    expect(readSettings({ ...env, TEXTING_ENABLED: undefined }).settings.textingEnabled).toBe(false);
  });
});

describe('STOP, START and HELP', () => {
  test.each([
    ['STOP', 'STOP'],
    [' stop ', 'STOP'],
    ['Unsubscribe', 'STOP'],
    ['stop please', null], // Twilio does not count this one either
    ['start', 'START'],
    ['HELP', 'HELP'],
    ['Can you stop by today?', null],
  ])('"%s": %s', (body, keyword) => expect(keywordIn(body, null)).toBe(keyword));

  test("Twilio's own answer wins", () => {
    expect(keywordIn('arret', 'STOP')).toBe('STOP');
    expect(keywordIn('hello', 'something new')).toBeNull();
  });
});

describe('Twilio signatures', () => {
  // The worked example in https://www.twilio.com/docs/usage/security
  const url = 'https://example.com/myapp.php?foo=1&bar=2';
  const fields = { CallSid: 'CA1234567890ABCDE', Caller: '+14158675310', Digits: '1234', From: '+14158675310', To: '+18005551212' };
  const signature = 'L/OH5YylLD5NRKLltdqwSvS0BnU=';
  const request = (options: { body?: Record<string, string>; url?: string; signature?: string } = {}) =>
    new Request(options.url ?? url, {
      method: 'POST',
      headers: { 'X-Twilio-Signature': options.signature ?? signature },
      body: new URLSearchParams(options.body ?? fields),
    });

  test("matches Twilio's published example", async () => {
    expect(await signatureFor('12345', url, new URLSearchParams(fields))).toBe(signature);
    expect((await readWebhook(request(), '12345'))?.get('Digits')).toBe('1234');
  });

  test('refuses any change', async () => {
    expect(await readWebhook(request({ body: { ...fields, Digits: '9' } }), '12345')).toBeNull();
    expect(await readWebhook(request({ url: url.replace('foo=1', 'foo=2') }), '12345')).toBeNull();
    expect(await readWebhook(request({ signature: 'x' }), '12345')).toBeNull();
    expect(await readWebhook(request(), 'other token')).toBeNull();
    expect(await readWebhook(request(), '')).toBeNull();
    expect(await readWebhook(new Request(url, { headers: { 'X-Twilio-Signature': signature } }), '12345')).toBeNull();
  });
});
