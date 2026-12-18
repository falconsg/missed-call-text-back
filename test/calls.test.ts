/** Calls: what counts as missed, and who gets the first text. */
import { describe, expect, test } from 'vitest';
import { CALLER, HOUR, setUp } from './helpers';

const FIRST = /^Hi, this is Example Plumbing/;

describe('what counts as missed', () => {
  test('an answered call is not', async () => {
    const t = setUp();
    const { connected, heard } = await t.call('answers');
    expect([connected, heard, t.twilio.sent.length]).toEqual([true, '', 0]);
    expect(await t.find()).toBeUndefined();
  });

  test.each(['no_answer', 'busy', 'voicemail', 'caller_hangs_up'] as const)('%s is, and gets one text', async (pickup) => {
    const t = setUp();
    const { connected } = await t.call(pickup);
    expect(connected).toBe(false);
    expect(t.twilio.sent.map((s) => s.to)).toEqual([CALLER]);
    expect(t.twilio.sent[0].body).toMatch(FIRST);
    expect((await t.find())?.state).toBe('waiting');
    expect((await t.messages()).map((m) => [m.kind, m.state])).toEqual([['call', null], ['out', 'delivered']]);
  });

  test('every webhook arriving twice changes nothing', async () => {
    const t = setUp();
    t.twilio.repeatWebhooks = true;
    await t.call('voicemail');
    await t.text('How much to replace a water heater?');
    expect(t.twilio.sent).toHaveLength(1);
    expect((await t.messages()).map((m) => m.kind)).toEqual(['call', 'out', 'in']);
    expect(t.claude.requests).toHaveLength(1);
  });

  test('a result and a hang-up at the same moment send one text', async () => {
    const t = setUp();
    const fields = { CallSid: 'CA1', From: CALLER, To: '+13125550100', CallStatus: 'no-answer', DialCallStatus: 'no-answer', DialBridged: 'false' };
    await Promise.all(['result', 'ended', 'result'].map((path) => t.twilio.webhook(`${t.demo.origin}/twilio/${path}`, fields)));
    await t.demo.settled();
    expect(t.twilio.sent).toHaveLength(1);
  });

  test('with no phone to ring, every call that arrives was already missed', async () => {
    const t = setUp({ RING_PHONE: '' });
    expect((await t.call('answers')).heard).toMatch(/We are sending a text/);
    expect(t.twilio.sent).toHaveLength(1);
  });
});

describe('who gets no text', () => {
  test.each([
    ['a hidden number', 'anonymous', /the number was hidden/],
    ['a toll-free number', '+18005550199', /toll-free/],
    ['a number abroad', '+442079460000', /from \+442079460000, no text: not a \+1 number/],
    ["the owner's own phone", '+13125550101', /own phones/],
  ])('%s', async (_, from, logged) => {
    const t = setUp();
    expect((await t.call('no_answer', from)).heard).not.toMatch(/sending a text/);
    expect(t.twilio.sent).toEqual([]);
    expect(await t.find(from)).toBeUndefined();
    expect((await t.demo.inbox.activity(5))[0].action).toMatch(logged);
  });

  test("a hidden number rings with the business's number as caller ID, an ordinary one with its own", async () => {
    const t = setUp();
    expect((await t.call('answers', 'anonymous')).shownCallerId).toBe('+13125550100');
    expect((await t.call('answers')).shownCallerId).toBe(CALLER);
  });

  test('someone who got one within the window, until it has passed', async () => {
    const t = setUp();
    await t.call('no_answer');
    t.clock.now += 23 * HOUR;
    expect((await t.call('no_answer')).heard).toMatch(/If you got a text from us/);
    expect(t.twilio.sent).toHaveLength(1);
    expect((await t.find())?.state).toBe('answer'); // a person should see the second call
    t.clock.now += 2 * HOUR;
    await t.call('no_answer');
    expect(t.twilio.sent).toHaveLength(2);
  });

  test('the window can be changed', async () => {
    const t = setUp({ TEXT_AGAIN_AFTER_HOURS: '1' });
    await t.call('no_answer');
    t.clock.now += 1.5 * HOUR;
    await t.call('no_answer');
    expect(t.twilio.sent).toHaveLength(2);
  });

  test('a blocked number, which also stays out of sight', async () => {
    const t = setUp();
    await t.text('Buy my list');
    await t.demo.inbox.setBlocked((await t.find())!.id, true, t.clock.now);
    await t.call('no_answer');
    await t.text('Hello?');
    expect(t.twilio.sent).toEqual([]);
    expect((await t.find())?.state).toBe('handled');
    expect((await t.messages()).map((m) => m.body)).toEqual(['Buy my list', 'Hello?']);
    expect(t.claude.requests).toHaveLength(1);
  });

  test('anyone during quiet hours, but staff can send it themselves', async () => {
    const t = setUp();
    t.clock.now = Date.parse('2026-12-15T23:00:00-06:00');
    await t.call('no_answer');
    expect(t.twilio.sent).toEqual([]);
    expect((await t.find())?.state).toBe('answer');
    expect((await t.messages())[0].body).toBe('quiet_hours');
  });

  test('anyone while texting is switched off', async () => {
    const t = setUp({ TEXTING_ENABLED: 'false' });
    await t.call('no_answer');
    expect(t.twilio.sent).toEqual([]);
    expect((await t.messages())[0].body).toBe('switched_off');
  });
});

describe('when something is wrong', () => {
  test('webhooks without a valid signature are refused', async () => {
    const t = setUp();
    for (const path of ['voice', 'screen', 'accept', 'result', 'ended', 'message', 'message-status?text=1', 'nothing']) {
      const response = await t.demo.request(new Request(`${t.demo.origin}/twilio/${path}`, { method: 'POST', body: new URLSearchParams({ From: CALLER }) }));
      expect(response.status).toBe(403);
    }
  });

  test('with a wrong setting the phone still rings, and calls and texts are kept', async () => {
    const t = setUp({ QUIET_HOURS: '9pm-8am', TIME_ZONE: 'Chicago', ANTHROPIC_API_KEY: '' });
    expect((await t.call('answers')).connected).toBe(true);
    await t.call('no_answer');
    await t.text('a pipe burst');
    expect(t.twilio.sent).toEqual([]);
    expect((await t.messages()).map((m) => m.body)).toEqual(['switched_off', 'a pipe burst']);
    expect(t.demo.alerts).toHaveLength(1);
  });

  test('with a mistyped phone to ring, Twilio is told to use its fallback', async () => {
    const t = setUp({ RING_PHONE: '312-555-0101' });
    await expect(t.call('answers')).rejects.toThrow('/twilio/voice answered 503');
    expect(await t.find()).toBeUndefined();
  });

  test('a text is never sent twice when the answer from Twilio is lost', async () => {
    for (const behavior of ['sent_but_no_answer', 'server_error'] as const) {
      const t = setUp();
      t.twilio.nextSend = behavior;
      await t.call('no_answer');
      expect((await t.messages()).at(-1)?.state).toBe('unknown');
      expect((await t.find())?.state).toBe('answer');
      await t.call('no_answer');
      expect(t.twilio.sent).toHaveLength(behavior === 'server_error' ? 0 : 1);
    }
  });

  test('a text whose request died is marked unclear, not sent again', async () => {
    const t = setUp();
    // The text is claimed in the store, then nothing more happens.
    await t.demo.inbox.missedCall({ sid: 'CA1', phone: CALLER, problem: null, now: t.clock.now, firstText: 'Hi', textingEnabled: true, quiet: false, textAgainAfterMs: HOUR });
    expect((await t.messages())[1].state).toBe('sending');
    t.clock.now += 121_000;
    expect((await t.messages())[1].state).toBe('unknown');
    expect((await t.find())?.state).toBe('answer');
  });

  test('a refused text does not count as a text', async () => {
    const t = setUp();
    t.twilio.nextSend = 'too_busy';
    await t.call('no_answer');
    expect((await t.messages()).at(-1)).toMatchObject({ state: 'failed', code: 20429 });
    await t.call('no_answer');
    expect(t.twilio.sent).toHaveLength(1);
  });

  test('a text that Twilio took but could not deliver is shown to staff', async () => {
    const t = setUp();
    t.twilio.nextSend = 'not_registered';
    await t.call('no_answer');
    expect((await t.messages()).at(-1)).toMatchObject({ state: 'undelivered', code: 30034 });
    expect((await t.find())?.state).toBe('answer');
  });

  test('delivery reports can come late and twice', async () => {
    const t = setUp();
    await t.call('no_answer');
    const [, out] = await t.messages();
    const report = (status: string, sid: string) =>
      t.twilio.webhook(`${t.demo.origin}/twilio/message-status?text=${out.id}`, { MessageSid: sid, MessageStatus: status });
    const { sid } = t.twilio.sent[0];
    await report('sent', sid);
    await report('queued', sid);
    expect((await t.messages())[1].state).toBe('delivered');
  });

  test('a delivery report about another text changes nothing', async () => {
    const { demo, clock, messages } = setUp();
    const call = { sid: 'CA1', phone: CALLER, problem: null, now: clock.now, firstText: 'Hi', textingEnabled: true, quiet: false, textAgainAfterMs: HOUR };
    const { textId } = await demo.inbox.missedCall(call);
    await demo.inbox.finishText(textId!, { outcome: 'sent', sid: 'SM1' }, clock.now);
    await demo.inbox.textReport(textId!, 'SM2', 'undelivered', 30003, clock.now);
    expect((await messages())[1].state).toBe('sent');
    await demo.inbox.textReport(textId!, 'SM1', 'undelivered', 30003, clock.now);
    expect((await messages())[1].state).toBe('undelivered');
  });
});
