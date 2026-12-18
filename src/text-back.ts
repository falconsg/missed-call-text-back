/**
 * The rules, in one place: which missed calls get the first text, what happens to a
 * reply, and how staff answer. Claude is called from `sort` only, and has no way to
 * reach `sendReply`.
 */
import { sendAlert } from './alerts';
import type { Fetcher } from './http';
import { formatPhone, numberProblem } from './numbers';
import { isQuiet } from './quiet-hours';
import { MAX_TEXT, ownNumbers, type Settings } from './settings';
import { Sorter } from './sorting';
import type { Inbox, Keyword, NoTextReason, ReplyClaim } from './store/store';
import { TwilioClient } from './twilio/client';

const ALERT_GAP_MS = 10 * 60_000;
/** How many of the latest texts Claude sees. */
const CONTEXT = 20;

export interface Deps {
  settings: Settings;
  inbox: Inbox;
  fetcher: Fetcher;
  now: () => number;
  /** Where this Worker answers, like https://texts.example.com. */
  origin: string;
}

export type ReplyOutcome = 'sent' | 'failed' | 'unknown' | 'empty' | 'too_long' | (ReplyClaim & { ok: false })['reason'];

/** Twilio's own single-word list: https://help.twilio.com/articles/223134027 */
const KEYWORDS: Record<Keyword, string[]> = {
  STOP: ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'REVOKE', 'OPTOUT', 'QUIT'],
  START: ['START', 'YES', 'UNSTOP'],
  HELP: ['HELP', 'INFO'],
};

/** Twilio names the keyword itself when Advanced Opt-Out is on. Otherwise we match the same words it does. */
export function keywordIn(body: string, optOutType: string | null): Keyword | null {
  if (optOutType && optOutType in KEYWORDS) return optOutType as Keyword;
  const word = body.trim().toUpperCase();
  return (Object.keys(KEYWORDS) as Keyword[]).find((k) => KEYWORDS[k].includes(word)) ?? null;
}

export class TextBack {
  private readonly twilio: TwilioClient;
  private readonly sorter: Sorter;

  constructor(private readonly deps: Deps) {
    const { settings, fetcher } = deps;
    this.twilio = new TwilioClient(settings, fetcher);
    this.sorter = new Sorter({ apiKey: settings.anthropicKey, model: settings.model, businessName: settings.businessName }, fetcher);
  }

  /** Decide at once, so the caller can be told. `send` does the slow part. */
  async missedCall(sid: string, from: string): Promise<{ reason: NoTextReason | null; send: () => Promise<void> }> {
    const { settings, inbox, now } = this.deps;
    const problem = numberProblem(from, ownNumbers(settings));
    const result = await inbox.missedCall({
      sid,
      phone: problem ? null : from,
      problem,
      now: now(),
      firstText: settings.firstText,
      textingEnabled: settings.textingEnabled,
      quiet: settings.textingEnabled && isQuiet(now(), settings.quietHours, settings.timeZone),
      textAgainAfterMs: settings.textAgainAfterMs,
    });
    const { textId } = result;
    if (result.isNew && problem) await inbox.addActivity('caller', `missed call${problem === 'hidden' ? '' : ` from ${formatPhone(from)}`}, no text: ${PROBLEM[problem]}`, now());
    return {
      reason: result.reason,
      send: async () => {
        if (textId !== null) await this.deliver(textId, from, settings.firstText);
      },
    };
  }

  /** Store a text at once. `sort` does the slow part. */
  async receiveText(text: { sid: string; from: string; body: string; media: number; optOutType: string | null }): Promise<{ sort: () => Promise<void> }> {
    const { settings, inbox, now } = this.deps;
    const nothing = { sort: async () => {} };
    if (ownNumbers(settings).includes(text.from)) {
      await inbox.addActivity('staff phone', 'texted this number; not shown in the inbox', now());
      return nothing;
    }
    const stored = await inbox.receiveText({
      sid: text.sid,
      phone: text.from,
      body: text.body,
      media: text.media,
      keyword: keywordIn(text.body, text.optOutType),
      now: now(),
    });
    return stored.sort ? { sort: () => this.sort(stored.conversation, stored.messageId, text.from) } : nothing;
  }

  private async sort(conversation: number, messageId: number, phone: string): Promise<void> {
    const { settings, inbox, fetcher, now, origin } = this.deps;
    let summary: string | null = null;
    let sorted = false;
    try {
      const messages = (await inbox.messages(conversation, now())).filter((m) => m.kind !== 'call' && m.id <= messageId);
      const sorting = await this.sorter.sort(
        messages.slice(-CONTEXT).map((m) => ({
          from: m.kind === 'in' ? 'caller' : 'business',
          text: m.body,
          ...(m.media ? { pictures: m.media } : {}),
        })),
      );
      await inbox.saveSorting(conversation, messageId, sorting);
      if (sorting.category !== 'urgent') return;
      summary = sorting.summary;
      sorted = true;
    } catch (error) {
      console.error(JSON.stringify({ event: 'not_sorted', error: error instanceof Error ? error.name : 'unknown' }));
      await inbox.addActivity('Claude', `could not sort a text in conversation ${conversation}`, now());
    }
    // An unsorted message might be urgent, so it raises the alarm too.
    if (!settings.alertPhone && !settings.alertWebhook) return;
    if (!(await inbox.claimAlert(conversation, ALERT_GAP_MS, now()))) return;
    const failed = await sendAlert({ sorted, phone, summary, inboxUrl: `${origin}/inbox/${conversation}` }, settings, this.twilio, fetcher);
    const ways = [settings.alertPhone, settings.alertWebhook].filter(Boolean).length;
    if (failed.length === ways) await inbox.releaseAlert(conversation);
    const result = failed.length ? `failed by ${failed.join(' and ')}` : 'handed over for delivery';
    await inbox.addActivity('alert', `${result}, conversation ${conversation}`, now());
  }

  /** Only the inbox page calls this, after a signed-in person presses Send. */
  async sendReply(reply: { conversation: number; seen: number; body: string; who: string; handled: boolean }): Promise<ReplyOutcome> {
    const { inbox, now } = this.deps;
    const body = reply.body.replaceAll('\r\n', '\n').trim();
    if (!body) return 'empty';
    if (body.length > MAX_TEXT) return 'too_long';
    const claim = await inbox.claimReply({ ...reply, body, now: now() });
    if (!claim.ok) return claim.reason;
    await inbox.addActivity(reply.who, `sent a reply in conversation ${reply.conversation}`, now());
    return this.deliver(claim.textId, claim.phone, body);
  }

  /** The text is already claimed in the store, so it goes to Twilio at most once. */
  private async deliver(textId: number, phone: string, body: string): Promise<'sent' | 'failed' | 'unknown'> {
    const { inbox, now, origin } = this.deps;
    const result = await this.twilio.send(phone, body, `${origin}/twilio/message-status?text=${textId}`);
    await inbox.finishText(textId, result, now());
    return result.outcome === 'refused' ? 'failed' : result.outcome;
  }
}

const PROBLEM = {
  hidden: 'the number was hidden',
  invalid: 'not a +1 number',
  toll_free: 'a toll-free number',
  staff: "one of the business's own phones",
};
