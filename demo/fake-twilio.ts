/**
 * A stand-in for Twilio: the phone network, the webhooks and the Messages API. It follows
 * the instructions the Worker really returns, signs every webhook like Twilio does, and
 * answers STOP, START and HELP itself. All numbers are made up.
 *
 * Modeled on:
 *   https://www.twilio.com/docs/voice/twiml/dial and /number (call flow, DialCallStatus, DialBridged)
 *   https://www.twilio.com/docs/messaging/api/message-resource (sending)
 *   https://www.twilio.com/docs/messaging/guides/track-outbound-message-status (delivery reports)
 *   https://help.twilio.com/articles/223134027 (STOP, START, HELP)
 */
import type { Fetcher } from '../src/http';
import { signatureFor } from '../src/twilio/signature';

/** What the business's phone does when it rings. */
export type Pickup =
  | 'answers'
  | 'no_answer'
  | 'busy'
  /** Picks up like a person would, but never presses a key. */
  | 'voicemail'
  /** The caller gives up while it is still ringing. */
  | 'caller_hangs_up';

export type Misbehavior =
  /** Sends the text, then the connection drops before the answer arrives. */
  | 'sent_but_no_answer'
  /** The connection drops and nothing was sent. */
  | 'not_sent_no_answer'
  | 'too_busy'
  | 'server_error'
  /** Accepts the text, but the number was never registered for texting. */
  | 'not_registered';

export interface SentText {
  sid: string;
  to: string;
  body: string;
}

const STOP = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'REVOKE', 'OPTOUT', 'QUIT'];
const unescapeXml = (value: string) => value.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
const attribute = (xml: string, tag: string, name: string) => {
  const found = new RegExp(`<${tag}\\b[^>]*\\b${name}="([^"]*)"`).exec(xml)?.[1];
  return found === undefined ? undefined : unescapeXml(found);
};

export interface FakeTwilioOptions {
  accountSid: string;
  authToken: string;
  number: string;
  /** Where the Worker answers. */
  origin: string;
  deliver: (request: Request) => Promise<Response>;
}

export class FakeTwilio {
  /** Every text that really went out through the API. */
  readonly sent: SentText[] = [];
  /** What Twilio itself answered to STOP, START and HELP. */
  readonly keywordAnswers: { to: string; body: string }[] = [];
  /** How to treat the next request to send a text. */
  nextSend: Misbehavior | null = null;
  /** Deliver every webhook twice, like a retry would. */
  repeatWebhooks = false;
  private readonly stopped = new Set<string>();
  private reports: (() => Promise<unknown>)[] = [];
  private nextId = 1;

  constructor(private readonly options: FakeTwilioOptions) {}

  private sid = (prefix: string) => prefix + (this.nextId++).toString(16).padStart(32, '0');

  /** POST a signed webhook. Returns the Worker's answer as text. */
  async webhook(url: string, fields: Record<string, string>): Promise<string> {
    const send = async () => {
      const form = new URLSearchParams({ AccountSid: this.options.accountSid, ...fields });
      const response = await this.options.deliver(
        new Request(url, {
          method: 'POST',
          headers: { 'X-Twilio-Signature': await signatureFor(this.options.authToken, url, form) },
          body: form,
        }),
      );
      if (!response.ok) throw new Error(`Webhook ${new URL(url).pathname} answered ${response.status}`);
      return response.text();
    };
    const first = await send();
    if (this.repeatWebhooks) await send();
    return first;
  }

  /** Someone calls the business. Returns what the caller hears from the Worker, if anything. */
  async call(from: string, pickup: Pickup): Promise<{ connected: boolean; heard: string; shownCallerId?: string }> {
    const { origin, number } = this.options;
    const call = { CallSid: this.sid('CA'), From: from, To: number, Direction: 'inbound' };
    let twiml = await this.webhook(`${origin}/twilio/voice`, { ...call, CallStatus: 'ringing' });
    let connected = false;
    let shownCallerId: string | undefined;

    if (twiml.includes('<Dial')) {
      shownCallerId = attribute(twiml, 'Dial', 'callerId') ?? from;
      const child = { CallSid: this.sid('CA'), ParentCallSid: call.CallSid, From: from, To: /<Number[^>]*>([^<]+)</.exec(twiml)![1] };
      let status = pickup === 'busy' ? 'busy' : 'no-answer';
      if (pickup === 'answers' || pickup === 'voicemail') {
        status = 'completed'; // in both cases, says Twilio's changelog of 2020-12-09
        const screen = await this.webhook(attribute(twiml, 'Number', 'url')!, { ...child, CallStatus: 'in-progress' });
        if (pickup === 'answers') {
          const accepted = await this.webhook(attribute(screen, 'Gather', 'action')!, { ...child, CallStatus: 'in-progress', Digits: '1' });
          connected = !accepted.includes('<Hangup');
        }
      }
      if (pickup === 'caller_hangs_up') twiml = '';
      else {
        twiml = await this.webhook(attribute(twiml, 'Dial', 'action')!, {
          ...call,
          CallStatus: connected ? 'completed' : 'ringing',
          DialCallSid: child.CallSid,
          DialCallStatus: status,
          DialBridged: String(connected),
        });
      }
    }
    await this.webhook(`${origin}/twilio/ended`, { ...call, CallStatus: pickup === 'caller_hangs_up' ? 'no-answer' : 'completed' });
    return { connected, heard: unescapeXml(/<Say>([^<]*)</.exec(twiml)?.[1] ?? ''), shownCallerId };
  }

  /** Someone texts the business. */
  async text(from: string, body: string, options: { pictures?: number; sid?: string } = {}): Promise<void> {
    const word = body.trim().toUpperCase();
    const answer = (text: string) => this.keywordAnswers.push({ to: from, body: text });
    if (STOP.includes(word)) {
      this.stopped.add(from);
      answer('You have successfully been unsubscribed. You will not receive any more messages from this number. Reply START to resubscribe.');
    } else if (['START', 'UNSTOP', 'YES'].includes(word) && this.stopped.delete(from)) {
      answer('You have successfully been re-subscribed to messages from this number. Reply HELP for help. Reply STOP to unsubscribe. Msg&Data Rates May Apply.');
    } else if (['HELP', 'INFO'].includes(word)) {
      answer('Reply STOP to unsubscribe. Msg&Data Rates May Apply.');
      return; // by default, Twilio does not pass HELP on
    }
    await this.webhook(`${this.options.origin}/twilio/message`, {
      MessageSid: options.sid ?? this.sid('SM'),
      From: from,
      To: this.options.number,
      Body: body,
      NumMedia: String(options.pictures ?? 0),
      NumSegments: '1',
    });
  }

  /** Deliver the waiting delivery reports. */
  async deliverReports(): Promise<void> {
    while (this.reports.length) await this.reports.shift()!();
  }

  /** The Messages API. */
  readonly fetch: Fetcher = async (input, init = {}) => {
    const { accountSid, authToken, number } = this.options;
    if (input !== `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json` || init.method !== 'POST') {
      throw new Error(`Unexpected request in the demo: ${input}`);
    }
    const refuse = (status: number, code: number, message: string) =>
      Response.json({ code, message, more_info: `https://www.twilio.com/docs/errors/${code}`, status }, { status });
    if (new Headers(init.headers).get('Authorization') !== `Basic ${btoa(`${accountSid}:${authToken}`)}`) return refuse(401, 20003, 'Authenticate');
    const behavior = this.nextSend;
    this.nextSend = null;
    if (behavior === 'not_sent_no_answer') throw new Error('connection lost');
    if (behavior === 'too_busy') return refuse(429, 20429, 'Too Many Requests');
    if (behavior === 'server_error') return refuse(500, 20500, 'Internal Server Error');

    const form = new URLSearchParams(String(init.body));
    const [to, body] = [form.get('To') ?? '', form.get('Body') ?? ''];
    if (form.get('From') !== number) return refuse(400, 21606, "The 'From' phone number is not a valid message-capable number for this account");
    if (!/^\+[1-9]\d{7,14}$/.test(to)) return refuse(400, 21211, "Invalid 'To' Phone Number");
    if (!body || body.length > 1600) return refuse(400, body ? 21617 : 21602, 'The message body is missing or too long');
    if (this.stopped.has(to)) return refuse(400, 21610, 'Attempt to send to unsubscribed recipient');

    const sid = this.sid('SM');
    this.sent.push({ sid, to, body });
    const callback = form.get('StatusCallback');
    if (callback) {
      const report = (MessageStatus: string, ErrorCode?: string) =>
        this.reports.push(() =>
          this.webhook(callback, { MessageSid: sid, MessageStatus, From: number, To: to, ...(ErrorCode ? { ErrorCode } : {}) }),
        );
      report('sent');
      if (behavior === 'not_registered') report('undelivered', '30034');
      else if (behavior !== 'sent_but_no_answer') report('delivered');
      if (behavior === 'sent_but_no_answer') this.reports = []; // the demo shows the case where no report comes either
    }
    if (behavior === 'sent_but_no_answer') throw new Error('connection lost');
    return Response.json(
      { sid, account_sid: accountSid, status: 'queued', direction: 'outbound-api', from: number, to, body, num_segments: '1', error_code: null, error_message: null },
      { status: 201 },
    );
  };
}
