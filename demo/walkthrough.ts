/** `npm run demo`: a few days of calls and texts at a made-up plumbing company. */
import { formatPhone } from '../src/numbers';
import { staffBrowser } from './browser';
import { Demo } from './environment';
import type { Pickup } from './fake-twilio';

const MARIA = '+13125550142';
const SAM = '+13125550143';
const SELLER = '+13125550144';
const LEE = '+13125550145';
const NIGHT_OWL = '+13125550146';
const DANA = '+13125550147';
const HOUR = 3_600_000;

const heading = (text: string) => console.log(`\n${text}\n${'-'.repeat(text.length)}`);
const say = (text: string) => console.log(`  ${text}`);

export async function run(): Promise<void> {
  let clock = Date.parse('2026-12-15T10:00:00-06:00');
  const demo = new Demo(undefined, { now: () => clock });
  const { twilio, inbox } = demo;
  const staff = await staffBrowser(demo);
  const realError = console.error;
  console.error = () => {}; // the Worker logs the failures this walkthrough causes on purpose

  let shown = 0;
  const textsOut = () => {
    const fresh = twilio.sent.slice(shown);
    shown = twilio.sent.length;
    if (!fresh.length) say('Texts sent: none');
    for (const text of fresh) say(`Text to ${formatPhone(text.to)}: "${text.body}"`);
  };
  const call = async (from: string, pickup: Pickup) => {
    const result = await twilio.call(from, pickup);
    await demo.settled();
    if (result.heard) say(`The caller hears: "${result.heard}"`);
    textsOut();
  };
  const text = async (from: string, body: string) => {
    say(`${formatPhone(from)} texts: "${body}"`);
    await twilio.text(from, body);
    await demo.settled();
  };
  const find = async (phone: string) => {
    const all = (await Promise.all((['answer', 'waiting', 'handled'] as const).map((s) => inbox.conversations(s, 100, clock)))).flat();
    return all.find((c) => c.phone === phone)!;
  };

  console.log('Example Plumbing. The names, numbers and messages are made up, and nothing leaves this computer.');

  heading('1. A call that is answered');
  say('The owner picks up, hears "Call for Example Plumbing. Press any key to answer", and presses a key.');
  await call(MARIA, 'answers');

  heading("2. A missed call: the owner's voicemail picks up");
  say('A voicemail cannot press a key, so the call counts as missed.');
  await call(MARIA, 'voicemail');

  heading('3. The same person calls again an hour later');
  clock += HOUR;
  await call(MARIA, 'no_answer');

  heading('4. An urgent reply');
  await text(MARIA, "Hi this is Maria Example, a pipe burst and water is coming through the kitchen ceiling! 12 Sample Street, can someone come today?");
  const urgent = await find(MARIA);
  say(`Claude sorts it: ${urgent.category}. "${urgent.summary}"`);
  say(`Name: ${urgent.name}. Address: ${urgent.address}. Wants: ${urgent.requestedTime}.`);
  say(`Suggested answer: "${urgent.suggestion}"`);
  say(`Alerts to staff: ${demo.alerts.length}`);
  textsOut();

  heading('5. A person edits the answer and presses Send, twice');
  const reply = { body: 'Maria, please turn off the main water valve now. I am calling you in two minutes. - Alex', then: 'wait' };
  const page = `/inbox/${urgent.id}`;
  const seen = /name="seen" value="(\d+)"/.exec(await staff.page(page))![1];
  await staff.submit(page, `${page}/reply`, { ...reply, seen });
  const second = await (await staff.submit(page, `${page}/reply`, { ...reply, seen })).text();
  await demo.settled();
  textsOut();
  say(`Second press: "${/role="status"><p>([^<]+)/.exec(second)![1]}"`);

  heading('6. A spam reply');
  await call(SELLER, 'busy');
  await text(SELLER, 'We can get your Google listing to number 1, guaranteed!');
  const spam = await find(SELLER);
  say(`Claude sorts it: ${spam.category}. Suggested answer: ${spam.suggestion ?? 'none'}`);
  await staff.submit(`/inbox/${spam.id}`, `/inbox/${spam.id}/block`, { blocked: 'yes' });
  say('Staff block the number.');
  textsOut();

  heading('7. STOP');
  await call(SAM, 'caller_hangs_up');
  await text(SAM, 'STOP');
  say(`Twilio answers by itself: "${twilio.keywordAnswers.at(-1)!.body}"`);
  clock += 48 * HOUR;
  say('Two days later, the same person calls again and nobody answers.');
  await call(SAM, 'no_answer');

  heading('8. Claude is unavailable');
  await call(LEE, 'no_answer');
  demo.claude.next = 'down';
  await text(LEE, 'How much to replace a water heater?');
  const unsorted = await find(LEE);
  say(`In the inbox: ${unsorted.state === 'answer' ? 'yes' : 'no'}. Sorted: ${unsorted.category ?? 'no'}. Alerts to staff: ${demo.alerts.length - 1}`);

  heading('9. The connection to Twilio drops while sending');
  twilio.nextSend = 'sent_but_no_answer';
  await call(DANA, 'no_answer');
  const dana = await find(DANA);
  say(`Shown to staff: "${(await inbox.messages(dana.id, clock)).at(-1)!.state === 'unknown' ? 'This may or may not have been sent' : 'sent'}". It is not sent again.`);

  heading('10. A missed call at night');
  clock = Date.parse('2026-12-17T23:30:00-06:00');
  await call(NIGHT_OWL, 'no_answer');
  say(`In the inbox for the morning: ${(await find(NIGHT_OWL)).state === 'answer' ? 'yes' : 'no'}`);

  heading('Result');
  say(`Texts sent: ${twilio.sent.length}. Automatic: ${twilio.sent.filter((t) => t.body === demo.env.FIRST_TEXT).length}. Sent by a person: 1. Sent by Claude: 0.`);
  console.log('\nTo click through the inbox yourself: npm run demo:web');
  console.error = realError;
}
