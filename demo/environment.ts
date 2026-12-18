/** Run the real code on a laptop: SQLite in memory, a made-up plumbing company, no accounts and no keys. */
import { DatabaseSync } from 'node:sqlite';
import { randomToken } from '../src/crypto';
import type { Env } from '../src/env';
import type { Fetcher } from '../src/http';
import { handle } from '../src/index';
import { type Inbox, InboxStore, type Sql } from '../src/store/store';
import { createSession } from '../src/web/sign-in';
import { FakeClaude } from './fake-claude';
import { FakeTwilio } from './fake-twilio';

export const STAFF = 'office@example.com';
export const BUSINESS_NUMBER = '+13125550100';
export const OWNER_PHONE = '+13125550101';
const ALERT_WEBHOOK = 'https://alerts.example.com/hook';

/** Node's SQLite behind the small interface the store needs. */
function nodeSql(): Sql {
  const db = new DatabaseSync(':memory:');
  return {
    exec(query, ...values) {
      if (/^\s*CREATE TABLE/.test(query)) {
        db.exec(query);
        return { toArray: () => [] };
      }
      const rows = db.prepare(query).all(...values) as Record<string, any>[];
      return { toArray: () => rows };
    },
  };
}

/** In production these calls cross into a Durable Object, so here they return promises too. */
export function memoryInbox(): Inbox {
  const store = new InboxStore(nodeSql());
  return new Proxy({} as Inbox, {
    get: (_, method: keyof InboxStore) =>
      method in store ? async (...args: unknown[]) => (store[method] as (...a: unknown[]) => unknown)(...args) : undefined,
  });
}

export class Demo {
  readonly inbox = memoryInbox();
  readonly claude = new FakeClaude();
  readonly twilio: FakeTwilio;
  readonly env: Env;
  /** Alerts that reached the webhook. */
  readonly alerts: { text: string }[] = [];
  /** Extra answers for addresses outside Twilio and Claude, such as Google in the tests. */
  elsewhere: Fetcher = async (input) => {
    throw new Error(`Unexpected request in the demo: ${input}`);
  };
  now: () => number;
  private work: Promise<unknown>[] = [];

  constructor(
    readonly origin = 'https://texts.example.com',
    options: { now?: () => number; env?: Partial<Env> } = {},
  ) {
    this.now = options.now ?? Date.now;
    const account = { accountSid: `AC${'0'.repeat(32)}`, authToken: randomToken() };
    this.env = {
      INBOX: {} as Env['INBOX'],
      BUSINESS_NAME: 'Example Plumbing',
      FIRST_TEXT: "Hi, this is Example Plumbing. Sorry we missed your call. How can we help? Reply here and we'll get back to you. Reply STOP to opt out.",
      TEXTING_ENABLED: 'true',
      TWILIO_ACCOUNT_SID: account.accountSid,
      TWILIO_AUTH_TOKEN: account.authToken,
      TWILIO_NUMBER: BUSINESS_NUMBER,
      RING_PHONE: OWNER_PHONE,
      TIME_ZONE: 'America/Chicago',
      QUIET_HOURS: '21:00-08:00',
      STAFF_EMAILS: STAFF,
      ALERT_WEBHOOK_URL: ALERT_WEBHOOK,
      ANTHROPIC_API_KEY: 'not-used',
      GOOGLE_CLIENT_ID: 'not-used',
      GOOGLE_CLIENT_SECRET: 'not-used',
      COOKIE_KEY: randomToken(),
      ...options.env,
    };
    this.twilio = new FakeTwilio({ ...account, number: BUSINESS_NUMBER, origin, deliver: (request) => this.request(request) });
  }

  private readonly fetcher: Fetcher = async (input, init) => {
    if (input.startsWith('https://api.twilio.com/')) return this.twilio.fetch(input, init);
    if (input.startsWith('https://api.anthropic.com/')) return this.claude.fetch(input, init);
    if (input === ALERT_WEBHOOK) {
      this.alerts.push(JSON.parse(String(init?.body)));
      return new Response('ok');
    }
    return this.elsewhere(input, init);
  };

  /** One request to the Worker. */
  request(request: Request): Promise<Response> {
    const ctx = { waitUntil: (work: Promise<unknown>) => void this.work.push(work) };
    return handle(request, this.env, ctx, { inbox: this.inbox, fetcher: this.fetcher, now: () => this.now() });
  }

  /** Wait for everything that goes on after a webhook was answered. */
  async settled(): Promise<void> {
    while (this.work.length) await this.work.shift();
    await this.twilio.deliverReports();
  }

  signIn = (): Promise<string> => createSession(this.inbox, STAFF, this.now());
}
