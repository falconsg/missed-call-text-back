/**
 * `npm run demo:web`: the real inbox page on this computer, with a made-up plumbing
 * company. Google sign-in is skipped here, in the demo only.
 */
import { createServer, type IncomingMessage } from 'node:http';
import { formatPhone } from '../src/numbers';
import { redirect } from '../src/web/cookies';
import { staffBrowser } from './browser';
import { Demo } from './environment';

const PORT = Number(process.env.PORT ?? 8789);
const ORIGIN = `http://localhost:${PORT}`;
const MINUTE = 60_000;

async function toRequest(message: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of message) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) if (value) headers.set(name, String(value));
  const hasBody = message.method !== 'GET' && message.method !== 'HEAD';
  return new Request(ORIGIN + message.url, { method: message.method, headers, ...(hasBody ? { body: Buffer.concat(chunks) } : {}) });
}

export async function run(): Promise<void> {
  // No quiet hours, so the demo looks the same at any time of day.
  const demo = new Demo(ORIGIN, { env: { QUIET_HOURS: '' } });
  await seed(demo);
  let printed = demo.twilio.sent.length;

  const server = createServer(async (message, reply) => {
    try {
      const request = await toRequest(message);
      const { pathname } = new URL(request.url);
      let response: Response;
      if (message.headers.host !== `localhost:${PORT}`) {
        response = new Response(`This demo only answers on ${ORIGIN}`, { status: 421 });
      } else if (pathname === '/login') {
        response = redirect('/inbox', [await demo.signIn()]);
      } else {
        response = await demo.request(request);
        await demo.settled();
      }
      for (; printed < demo.twilio.sent.length; printed++) {
        const text = demo.twilio.sent[printed];
        console.log(`Pretend text to ${formatPhone(text.to)}: "${text.body}"`);
      }
      for (const [name, value] of response.headers) if (name !== 'set-cookie') reply.setHeader(name, value);
      reply.setHeader('set-cookie', response.headers.getSetCookie());
      reply.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error(error);
      reply.writeHead(500).end('Demo error');
    }
  });
  server.listen(PORT, 'localhost', () => {
    console.log(`Inbox: ${ORIGIN}/inbox`);
    console.log('Everything is made up and forgotten when you stop it (Ctrl+C). Texts you send are only printed here.');
  });
}

/** The last hour at Example Plumbing. */
async function seed(demo: Demo): Promise<void> {
  const { twilio } = demo;
  const start = Date.now();
  const at = async (minutesAgo: number, event: () => Promise<unknown>) => {
    demo.now = () => start - minutesAgo * MINUTE;
    await event();
    await demo.settled();
  };
  const realError = console.error;
  console.error = () => {}; // one text goes missing on purpose

  await at(95, () => twilio.call('+13125550143', 'no_answer'));
  await at(94, () => twilio.text('+13125550143', 'STOP'));
  await at(71, () => twilio.call('+13125550148', 'voicemail'));
  await at(69, () => twilio.text('+13125550148', 'Hello, this is Priya Example. The faucet you installed last week is dripping. Thursday morning works for me'));
  await at(64, async () => {
    const staff = await staffBrowser(demo);
    const body = 'Sorry about that, Priya. We will come by Thursday between 9 and 10 and fix it at no charge. - Alex';
    const [{ id }] = await demo.inbox.conversations('answer', 1, demo.now());
    await staff.submit(`/inbox/${id}`, `/inbox/${id}/reply`, { body, then: 'wait' });
  });
  await at(52, () => twilio.call('+13125550144', 'busy'));
  await at(51, () => twilio.text('+13125550144', 'We can get your Google listing to number 1, guaranteed!'));
  await at(38, () => twilio.call('+13125550145', 'caller_hangs_up'));
  await at(36, () => twilio.text('+13125550145', "Hi, I'm Lee Sample. How much to replace a water heater? 340 Example Avenue, tomorrow afternoon is best"));
  await at(22, async () => {
    twilio.nextSend = 'sent_but_no_answer';
    await twilio.call('+13125550147', 'no_answer');
  });
  await at(9, () => twilio.call('+13125550142', 'voicemail'));
  await at(7, () =>
    twilio.text('+13125550142', 'Hi this is Maria Example, a pipe burst and water is coming through the kitchen ceiling! 12 Sample Street, can someone come today?'),
  );
  console.error = realError;
  demo.now = Date.now;
}
