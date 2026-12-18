/**
 * Everything the Worker remembers, in SQLite inside one Durable Object.
 *
 * Every method is synchronous SQL with no outside calls in between, so each one
 * happens all at once: two webhooks can never both claim the same missed call.
 */
import type { NumberProblem } from '../numbers';
import type { Category, Sorting } from '../sorting';
import { OPTED_OUT_CODE, type SendResult } from '../twilio/client';

/** The part of Durable Object SQL storage we use. Lets tests run it on Node's SQLite. */
export interface Sql {
  exec(query: string, ...values: (string | number | null)[]): { toArray(): Record<string, any>[] };
}

/** answer: someone should look. waiting: we wrote last. handled: done, until the caller writes or calls again. */
export type ConversationState = 'answer' | 'waiting' | 'handled';

/**
 * sending      claimed, being handed to Twilio right now
 * sent         Twilio accepted it
 * delivered    the carrier confirmed it
 * undelivered  Twilio accepted it, but it did not arrive
 * failed       Twilio refused it; nothing was sent
 * unknown      it may or may not have been sent; a person has to look
 */
export type TextState = 'sending' | 'sent' | 'delivered' | 'undelivered' | 'failed' | 'unknown';

/** Why a missed call got no text. */
export type NoTextReason = NumberProblem | 'blocked' | 'opted_out' | 'switched_off' | 'recent' | 'quiet_hours';

export interface Conversation {
  id: number;
  phone: string;
  state: ConversationState;
  /** Null until Claude has sorted the latest message. */
  category: Category | null;
  summary: string | null;
  name: string | null;
  address: string | null;
  requestedTime: string | null;
  suggestion: string | null;
  optedOut: number;
  blocked: number;
  updated: number;
}

export interface ConversationRow extends Conversation {
  lastKind: Message['kind'];
  lastBody: string;
  lastState: TextState | null;
  hasIn: number;
}

export interface Message {
  id: number;
  /** A text in, a text out, or a missed call. */
  kind: 'in' | 'out' | 'call';
  /** For a call: why no text was sent, or empty if one was. */
  body: string;
  media: number;
  at: number;
  /** Who sent a text out: 'automatic' or a staff email. */
  who: string | null;
  state: TextState | null;
  code: number | null;
}

export interface MissedCall {
  sid: string;
  /** Null when the number can't be texted; then `problem` says why. */
  phone: string | null;
  problem: NumberProblem | null;
  now: number;
  firstText: string;
  textingEnabled: boolean;
  quiet: boolean;
  textAgainAfterMs: number;
}

export interface MissedCallResult {
  /** False when Twilio repeated itself about a call we already know. */
  isNew: boolean;
  reason: NoTextReason | null;
  /** The text to send now, if this call earned one. */
  textId: number | null;
}

export type Keyword = 'STOP' | 'START' | 'HELP';

export type ReplyClaim =
  | { ok: true; textId: number; phone: string }
  | { ok: false; reason: 'changed' | 'opted_out' | 'blocked' | 'unsettled' | 'gone' };

export interface ActivityRow {
  at: number;
  who: string;
  action: string;
}

/** Handing a text to Twilio takes seconds. After this long, the request that did it is gone. */
const SENDING_STUCK_MS = 120_000;
const CONVERSATION = `c.id, c.phone, c.state, c.category, c.summary, c.name, c.address, c.requested_time AS requestedTime,
  c.suggestion, c.opted_out AS optedOut, c.blocked, c.updated`;

export class InboxStore {
  constructor(private readonly sql: Sql) {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS missed_calls(sid TEXT PRIMARY KEY, reason TEXT, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS conversations(
        id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL UNIQUE, state TEXT NOT NULL,
        category TEXT, summary TEXT, name TEXT, address TEXT, requested_time TEXT, suggestion TEXT,
        opted_out INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0,
        alerted INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS messages(
        id INTEGER PRIMARY KEY AUTOINCREMENT, conversation INTEGER NOT NULL REFERENCES conversations(id),
        kind TEXT NOT NULL, body TEXT NOT NULL, media INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL,
        who TEXT, sid TEXT UNIQUE, state TEXT, code INTEGER);
      CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages(conversation, id);
      CREATE TABLE IF NOT EXISTS sessions(
        id TEXT PRIMARY KEY, email TEXT NOT NULL, csrf TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS activity(
        id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, who TEXT NOT NULL, action TEXT NOT NULL);`);
  }

  private rows<T>(query: string, ...values: (string | number | null)[]): T[] {
    return this.sql.exec(query, ...values).toArray() as T[];
  }

  private changed(query: string, ...values: (string | number | null)[]): boolean {
    return this.rows(`${query} RETURNING 1`, ...values).length > 0;
  }

  // Missed calls

  /** Record a missed call once, and decide once whether it gets the first text. */
  missedCall(call: MissedCall): MissedCallResult {
    if (!this.changed('INSERT OR IGNORE INTO missed_calls(sid, at) VALUES(?, ?)', call.sid, call.now)) {
      const known = this.rows<{ reason: NoTextReason | null }>('SELECT reason FROM missed_calls WHERE sid = ?', call.sid)[0];
      return { isNew: false, reason: known?.reason ?? null, textId: null };
    }
    const conversation = call.phone === null ? null : this.conversationFor(call.phone, call.now);
    const reason = conversation ? this.reasonNotToText(call, conversation) : call.problem;
    this.sql.exec('UPDATE missed_calls SET reason = ? WHERE sid = ?', reason, call.sid);
    if (!conversation || reason === 'blocked') return { isNew: true, reason, textId: null };

    this.sql.exec("INSERT INTO messages(conversation, kind, body, at) VALUES(?, 'call', ?, ?)", conversation.id, reason ?? '', call.now);
    if (reason) {
      this.setState(conversation.id, 'answer', call.now);
      return { isNew: true, reason, textId: null };
    }
    const textId = this.startText(conversation.id, call.firstText, 'automatic', call.now);
    // Keep an older message that nobody answered yet where staff will see it.
    if (conversation.state !== 'answer') this.setState(conversation.id, 'waiting', call.now);
    return { isNew: true, reason: null, textId };
  }

  private reasonNotToText(call: MissedCall, conversation: Conversation): NoTextReason | null {
    if (conversation.blocked) return 'blocked';
    if (conversation.optedOut) return 'opted_out';
    const recent = this.rows(
      "SELECT id FROM messages WHERE conversation = ? AND kind = 'out' AND state <> 'failed' AND at > ? LIMIT 1",
      conversation.id,
      call.now - call.textAgainAfterMs,
    );
    if (recent.length) return 'recent';
    if (!call.textingEnabled) return 'switched_off';
    return call.quiet ? 'quiet_hours' : null;
  }

  private conversationFor(phone: string, now: number): Conversation {
    this.sql.exec("INSERT OR IGNORE INTO conversations(phone, state, updated) VALUES(?, 'handled', ?)", phone, now);
    return this.rows<Conversation>(`SELECT ${CONVERSATION} FROM conversations c WHERE phone = ?`, phone)[0];
  }

  // Texts out

  private startText(conversation: number, body: string, who: string, now: number): number {
    return this.rows<{ id: number }>(
      "INSERT INTO messages(conversation, kind, body, at, who, state) VALUES(?, 'out', ?, ?, ?, 'sending') RETURNING id",
      conversation,
      body,
      now,
      who,
    )[0].id;
  }

  /**
   * Claim the right to send one reply. `seen` is the newest message the person had on
   * screen, so a double click or a message they have not read yet stops it.
   */
  claimReply(reply: { conversation: number; seen: number; body: string; who: string; handled: boolean; now: number }): ReplyClaim {
    const conversation = this.conversation(reply.conversation);
    if (!conversation) return { ok: false, reason: 'gone' };
    if (conversation.blocked) return { ok: false, reason: 'blocked' };
    if (conversation.optedOut) return { ok: false, reason: 'opted_out' };
    const messages = this.messages(conversation.id, reply.now);
    if (messages.some((m) => m.state === 'unknown')) return { ok: false, reason: 'unsettled' };
    if (messages.at(-1)?.id !== reply.seen) return { ok: false, reason: 'changed' };

    const textId = this.startText(conversation.id, reply.body, reply.who, reply.now);
    this.sql.exec('UPDATE conversations SET suggestion = NULL WHERE id = ?', conversation.id);
    this.setState(conversation.id, reply.handled ? 'handled' : 'waiting', reply.now);
    return { ok: true, textId, phone: conversation.phone };
  }

  finishText(textId: number, result: SendResult, now: number): void {
    const state = { sent: 'sent', refused: 'failed', unknown: 'unknown' }[result.outcome];
    // A delivery report can arrive before this does. Then it already knows better.
    this.sql.exec("UPDATE messages SET state = ? WHERE id = ? AND state = 'sending'", state, textId);
    if (result.outcome === 'sent') this.sql.exec('UPDATE messages SET sid = ? WHERE id = ? AND sid IS NULL', result.sid, textId);
    if (result.outcome === 'refused') this.sql.exec('UPDATE messages SET code = ? WHERE id = ?', result.code, textId);
    if (result.outcome !== 'sent') this.needsLook(textId, result.outcome === 'refused' ? result.code : null, now);
  }

  /** A delivery report from Twilio. Reports can repeat and arrive out of order, so only a final one is kept for good. */
  textReport(textId: number, sid: string, status: string, code: number | null, now: number): void {
    const final = { delivered: 'delivered', read: 'delivered', undelivered: 'undelivered', failed: 'undelivered', canceled: 'undelivered' }[status];
    const from = final ? "'sending', 'sent', 'unknown', 'failed'" : "'sending', 'unknown', 'failed'";
    const updated = this.changed(
      `UPDATE messages SET state = ?, sid = ?, code = ? WHERE id = ? AND kind = 'out' AND (sid IS NULL OR sid = ?) AND state IN (${from})`,
      final ?? 'sent',
      sid,
      code,
      textId,
      sid,
    );
    if (updated && final === 'undelivered') this.needsLook(textId, code, now);
  }

  private needsLook(textId: number, code: number | null, now: number): void {
    const { conversation } = this.rows<{ conversation: number }>('SELECT conversation FROM messages WHERE id = ?', textId)[0];
    if (code === OPTED_OUT_CODE) this.sql.exec('UPDATE conversations SET opted_out = 1 WHERE id = ?', conversation);
    this.setState(conversation, 'answer', now);
  }

  /** If the request that was sending a text died, nobody knows whether it went out. */
  private giveUpOnStuckTexts(now: number): void {
    const stuck = this.rows<{ conversation: number }>(
      "UPDATE messages SET state = 'unknown' WHERE state = 'sending' AND at <= ? RETURNING conversation",
      now - SENDING_STUCK_MS,
    );
    for (const { conversation } of stuck) this.setState(conversation, 'answer', now);
  }

  /** A person looked in Twilio and says whether an unclear text went out. */
  settleText(conversation: number, textId: number, sent: boolean): boolean {
    return this.changed(
      "UPDATE messages SET state = ? WHERE id = ? AND conversation = ? AND state = 'unknown'",
      sent ? 'sent' : 'failed',
      textId,
      conversation,
    );
  }

  // Texts in

  /** Store a text once. `sort` says whether Claude should look at it. */
  receiveText(text: { sid: string; phone: string; body: string; media: number; keyword: Keyword | null; now: number }): {
    isNew: boolean;
    sort: boolean;
    conversation: number;
    messageId: number;
  } {
    const conversation = this.conversationFor(text.phone, text.now);
    const { id } = conversation;
    const added = this.rows<{ id: number }>(
      "INSERT OR IGNORE INTO messages(conversation, kind, body, media, at, sid) VALUES(?, 'in', ?, ?, ?, ?) RETURNING id",
      id,
      text.body,
      text.media,
      text.now,
      text.sid,
    )[0];
    if (!added) return { isNew: false, sort: false, conversation: id, messageId: 0 };

    const result = { isNew: true, conversation: id, messageId: added.id };
    // Twilio brings people back on START and UNSTOP. On ordinary numbers YES works too, but only to undo a STOP.
    const keyword = text.keyword === 'START' && !conversation.optedOut && text.body.trim().toUpperCase() === 'YES' ? null : text.keyword;
    if (keyword === 'STOP') this.sql.exec('UPDATE conversations SET opted_out = 1, suggestion = NULL WHERE id = ?', id);
    if (keyword === 'START') this.sql.exec('UPDATE conversations SET opted_out = 0 WHERE id = ?', id);
    if (conversation.blocked || keyword === 'START') return { ...result, sort: false };
    if (keyword === 'STOP') {
      // CANCEL counts as STOP too, so a question that still waits for an answer stays in sight.
      this.setState(id, conversation.state === 'answer' ? 'answer' : 'handled', text.now);
      return { ...result, sort: false };
    }
    if (keyword === null) this.sql.exec('UPDATE conversations SET category = NULL, summary = NULL, suggestion = NULL WHERE id = ?', id);
    this.setState(id, 'answer', text.now);
    return { ...result, sort: keyword === null };
  }

  /** Keep Claude's work only if it is about the newest text and nobody has replied since. */
  saveSorting(conversation: number, messageId: number, s: Sorting): boolean {
    return this.changed(
      `UPDATE conversations SET category = ?, summary = ?, name = COALESCE(?, name), address = COALESCE(?, address),
       requested_time = ?, suggestion = ? WHERE id = ?
       AND ? = (SELECT MAX(id) FROM messages WHERE conversation = conversations.id AND kind <> 'call')`,
      s.category,
      s.summary,
      s.name,
      s.address,
      s.requestedTime,
      s.suggestion,
      conversation,
      messageId,
    );
  }

  /** At most one alert per conversation in `gapMs`, however many texts arrive. */
  claimAlert(conversation: number, gapMs: number, now: number): boolean {
    return this.changed('UPDATE conversations SET alerted = ? WHERE id = ? AND alerted <= ?', now, conversation, now - gapMs);
  }

  /** The alert did not go out, so the next urgent text may try again at once. */
  releaseAlert(conversation: number): void {
    this.sql.exec('UPDATE conversations SET alerted = 0 WHERE id = ?', conversation);
  }

  // The inbox

  conversation(id: number): Conversation | null {
    return this.rows<Conversation>(`SELECT ${CONVERSATION} FROM conversations c WHERE id = ?`, id)[0] ?? null;
  }

  messages(conversation: number, now: number): Message[] {
    this.giveUpOnStuckTexts(now);
    return this.rows<Message>(
      'SELECT id, kind, body, media, at, who, state, code FROM messages WHERE conversation = ? ORDER BY id',
      conversation,
    );
  }

  /** Conversations in one state, newest first. */
  conversations(state: ConversationState, limit: number, now: number): ConversationRow[] {
    this.giveUpOnStuckTexts(now);
    return this.rows<ConversationRow>(
      `SELECT ${CONVERSATION}, m.kind AS lastKind, m.body AS lastBody, m.state AS lastState,
       EXISTS(SELECT 1 FROM messages i WHERE i.conversation = c.id AND i.kind = 'in') AS hasIn
       FROM conversations c JOIN messages m ON m.id = (SELECT MAX(id) FROM messages WHERE conversation = c.id)
       WHERE c.state = ? ORDER BY c.updated DESC LIMIT ?`,
      state,
      limit,
    );
  }

  setState(conversation: number, state: ConversationState, now: number): void {
    this.sql.exec('UPDATE conversations SET state = ?, updated = ? WHERE id = ?', state, now, conversation);
  }

  setBlocked(conversation: number, blocked: boolean, now: number): void {
    this.sql.exec("UPDATE conversations SET blocked = ?, state = 'handled', updated = ? WHERE id = ?", Number(blocked), now, conversation);
  }

  // Staff sessions (ids are stored as hashes) and the activity log

  createSession(idHash: string, email: string, csrf: string, expires: number, now: number): void {
    this.sql.exec('DELETE FROM sessions WHERE expires <= ?', now);
    this.sql.exec('INSERT INTO sessions(id, email, csrf, expires) VALUES(?, ?, ?, ?)', idHash, email, csrf, expires);
  }

  session(idHash: string, now: number): { email: string; csrf: string } | null {
    return this.rows<{ email: string; csrf: string }>('SELECT email, csrf FROM sessions WHERE id = ? AND expires > ?', idHash, now)[0] ?? null;
  }

  endSession(idHash: string): void {
    this.sql.exec('DELETE FROM sessions WHERE id = ?', idHash);
  }

  addActivity(who: string, action: string, now: number): void {
    this.sql.exec('INSERT INTO activity(at, who, action) VALUES(?, ?, ?)', now, who, action);
  }

  activity(limit: number): ActivityRow[] {
    return this.rows<ActivityRow>('SELECT at, who, action FROM activity ORDER BY id DESC LIMIT ?', limit);
  }
}

/** The store as seen from the Worker: each call crosses into the Durable Object. */
export type Inbox = {
  [K in keyof InboxStore]: InboxStore[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<R> : never;
};
