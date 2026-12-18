/** The inbox: a list of conversations, and one page per conversation. */
import { formatPhone } from '../numbers';
import type { Category } from '../sorting';
import type { ActivityRow, Conversation, ConversationRow, Message, NoTextReason, TextState } from '../store/store';
import { escapeHtml as e, page } from './html';

const LABEL: Record<Category, string> = {
  urgent: 'Urgent',
  new_job: 'New job',
  existing_customer: 'Existing customer',
  other: 'Other',
  spam: 'Probably spam',
};

const NO_TEXT: Partial<Record<NoTextReason, string>> = {
  recent: 'No new text, because one was already sent recently.',
  quiet_hours: 'No text, because it was quiet hours.',
  opted_out: 'No text, because they replied STOP.',
  switched_off: 'No text, because automatic texts were switched off or a setting was wrong.',
};

/** https://www.twilio.com/docs/api/errors */
const TWILIO_CODE: Record<number, string> = {
  21610: 'they replied STOP',
  21211: 'the number is not valid',
  21408: 'texting this country is not allowed in the Twilio account',
  30003: 'the phone is off or out of reach',
  30004: 'the carrier blocked it',
  30005: 'the number is not in use',
  30006: 'the number is a landline or cannot get texts',
  30007: 'the carrier filtered it as spam',
  30032: 'the toll-free number is not verified yet',
  30034: 'the Twilio number is not registered for texting yet (A2P 10DLC)',
};
const why = (code: number | null) => (code ? `: ${TWILIO_CODE[code] ?? `Twilio error ${code}`}` : '');

const TROUBLE: Partial<Record<TextState, string>> = {
  unknown: 'A text to them may or may not have been sent.',
  failed: 'A text to them was not sent.',
  undelivered: 'A text to them was not delivered.',
};

type Clock = (at: number) => string;
const clock =
  (timeZone: string): Clock =>
  (at) =>
    new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at);

const notice = (message?: string) => (message ? `<div class="done" role="status"><p>${e(message)}</p></div>` : '');
const form = (action: string, csrf: string, fields: string, className = 'actions') =>
  `<form method="post" action="${action}" class="${className}"><input type="hidden" name="csrf" value="${e(csrf)}">${fields}</form>`;

function tag(c: Conversation, hasIn: boolean): string {
  if (c.blocked) return '<span class="tag">Blocked</span>';
  if (c.optedOut) return '<span class="tag">Replied STOP</span>';
  if (c.category) return `<span class="tag ${c.category}">${LABEL[c.category]}</span>`;
  return `<span class="tag">${hasIn ? 'Not sorted' : 'Missed call'}</span>`;
}

export interface ListView {
  businessName: string;
  email: string;
  csrf: string;
  timeZone: string;
  answer: ConversationRow[];
  waiting: ConversationRow[];
  handled: ConversationRow[];
  activity: ActivityRow[];
  message?: string;
}

export function listPage(view: ListView): string {
  const time = clock(view.timeZone);
  const row = (c: ConversationRow) => {
    const last = c.lastKind === 'call' ? 'Missed call' : `${c.lastKind === 'out' ? 'You: ' : ''}${c.lastBody || 'Picture'}`;
    const line = (c.lastState && TROUBLE[c.lastState]) || (c.summary ?? last).slice(0, 160);
    return `<a href="/inbox/${c.id}"><span class="row"><span class="who">${e(c.name ?? formatPhone(c.phone))}</span>${tag(c, c.hasIn === 1)}<span class="when">${time(c.updated)}</span></span>
<p class="soft">${e(line)}</p></a>`;
  };
  const section = (title: string, rows: ConversationRow[], empty?: string) =>
    rows.length ? `<h2>${title}</h2><div class="card rows">${rows.map(row).join('')}</div>` : empty ? `<h2>${title}</h2><div class="card"><p>${empty}</p></div>` : '';
  const rank = (c: ConversationRow) => (c.category === 'urgent' ? 0 : c.category === 'spam' ? 2 : 1);
  const log = view.activity.map((a) => `<p class="small"><span class="soft">${time(a.at)}</span> ${e(a.who)}: ${e(a.action)}</p>`).join('');
  return page(
    `Inbox (${view.answer.length})`,
    `<div class="top"><div><h1>${e(view.businessName)} inbox</h1><p class="soft small">Signed in as ${e(view.email)}</p></div>
${form('/logout', view.csrf, '<button>Sign out</button>', '')}</div>
${notice(view.message)}
${section('Needs an answer', [...view.answer].sort((a, b) => rank(a) - rank(b)), 'Nothing is waiting. Missed calls and replies show up here.')}
${section('Waiting for the caller', view.waiting)}
${section('Handled', view.handled)}
${log ? `<details><summary>Activity</summary><div class="card log">${log}</div></details>` : ''}`,
    { refresh: '/inbox' },
  );
}

export interface ConversationView {
  csrf: string;
  timeZone: string;
  conversation: Conversation;
  messages: Message[];
  /** What the answer box starts with. */
  draft: string;
  isSuggestion: boolean;
  quietNow: boolean;
  message?: string;
}

function bubble(m: Message, time: Clock, settle: (id: number) => string): string {
  if (m.kind === 'call') {
    const note = m.body ? ` ${NO_TEXT[m.body as NoTextReason] ?? ''}` : '';
    return `<li class="call meta">Missed call, ${time(m.at)}.${note}</li>`;
  }
  const media = m.media ? `<em>${m.media === 1 ? '1 picture or file' : `${m.media} pictures or files`}. Open it in the Twilio Console.</em>` : '';
  const text = `<div class="bubble">${e(m.body)}${m.body && media ? '\n' : ''}${media}</div>`;
  if (m.kind === 'in') return `<li>${text}<p class="meta">${time(m.at)}</p></li>`;
  const who = m.who === 'automatic' ? 'Sent automatically' : `Sent by ${e(m.who ?? '')}`;
  const result = {
    sending: [`${who}, ${time(m.at)}, on its way`],
    sent: [`${who}, ${time(m.at)}`],
    delivered: [`${who}, ${time(m.at)}, delivered`],
    undelivered: [`Not delivered${why(m.code)}`, 'bad'],
    failed: [`Not sent${why(m.code)}`, 'bad'],
    unknown: ['This may or may not have been sent', 'bad'],
  }[m.state ?? 'sent'];
  return `<li class="out">${text}<p class="meta ${result[1] ?? ''}">${result[0]}</p>${m.state === 'unknown' ? settle(m.id) : ''}</li>`;
}

export function conversationPage(view: ConversationView): string {
  const { conversation: c, messages, csrf } = view;
  const at = `/inbox/${c.id}`;
  const time = clock(view.timeZone);
  const fact = (label: string, value: string | null) => (value ? `<dt>${label}</dt><dd>${e(value)}</dd>` : '');
  const facts = fact('Summary', c.summary) + fact('Address', c.address) + fact('Wants', c.requestedTime);
  const settle = (id: number) =>
    `<div class="note"><p>Twilio did not answer. Look in the Twilio Console, under Monitor, Logs, Messaging, before you send anything else.</p>${form(
      `${at}/settle`,
      csrf,
      `<input type="hidden" name="text" value="${id}"><button name="sent" value="yes">It was sent</button><button name="sent" value="no">It was not sent</button>`,
    )}</div>`;

  const unclear = messages.some((m) => m.state === 'unknown');
  let reply: string;
  if (c.blocked) reply = '<div class="note"><p>This number is blocked. It gets no texts, and new messages from it stay out of the inbox.</p></div>';
  else if (c.optedOut) reply = '<div class="note"><p>They replied STOP, so nobody can text them. They can undo it by texting START. You can still call.</p></div>';
  else if (unclear) reply = '';
  else {
    reply = `<div class="card reply">${view.quietNow ? '<div class="note"><p>It is quiet hours now. Your text goes out right away if you send it.</p></div>' : ''}
${form(
  `${at}/reply`,
  csrf,
  `<input type="hidden" name="seen" value="${messages.at(-1)?.id ?? 0}"><label for="body">${view.isSuggestion ? "Claude's suggestion. Check and edit it before you send." : 'Your answer'}</label>
<textarea id="body" name="body" maxlength="1600" required>${e(view.draft)}</textarea>
<div class="actions"><button class="primary" name="then" value="wait">Send</button><button name="then" value="handled">Send and mark handled</button></div>`,
  '',
)}</div>`;
  }
  const state = c.blocked
    ? ''
    : form(`${at}/state`, csrf, c.state === 'handled' ? '<button name="state" value="answer">Move back to the inbox</button>' : '<button name="state" value="handled">Mark handled</button>', '');
  const block = form(`${at}/block`, csrf, c.blocked ? '<button name="blocked" value="no">Unblock this number</button>' : '<button name="blocked" value="yes">Block this number</button>', '');

  return page(
    c.name ?? formatPhone(c.phone),
    `<p class="small"><a href="/inbox">Back to the inbox</a></p>
<div class="row"><h1>${e(c.name ?? formatPhone(c.phone))}</h1>${tag(c, messages.some((m) => m.kind === 'in'))}</div>
<p class="call-back"><a href="tel:${e(c.phone)}">Call ${e(formatPhone(c.phone))}</a></p>
${notice(view.message)}
${facts ? `<div class="card"><dl>${facts}</dl><p class="soft small">Filled in by Claude from the messages below.</p></div>` : ''}
<ul class="thread">${messages.map((m) => bubble(m, time, settle)).join('')}</ul>
${reply}<div class="actions">${state}${block}</div>`,
  );
}
