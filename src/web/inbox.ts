/**
 * Routes for the inbox. Every request needs a session whose email is on the staff list
 * right now. Every change also needs the session's form token and must come from this site.
 */
import { sameSecret, sha256 } from '../crypto';
import { isQuiet } from '../quiet-hours';
import type { Settings } from '../settings';
import type { Inbox } from '../store/store';
import type { ReplyOutcome, TextBack } from '../text-back';
import { clearCookie, readCookie, redirect } from './cookies';
import { htmlResponse, messagePage } from './html';
import { conversationPage, listPage } from './inbox-pages';
import { isStaff, SESSION_COOKIE } from './sign-in';

const MAX_FORM_BYTES = 32_768;
const LIST_LIMIT = 200;

const REPLY: Record<Exclude<ReplyOutcome, 'sent' | 'failed' | 'unknown'>, string> = {
  empty: 'Write something first.',
  too_long: 'That is too long for one text. The limit is 1,600 characters.',
  changed: 'Nothing was sent. Something new came in, or this answer was already sent. Check the conversation, then send.',
  opted_out: 'Nothing was sent. They replied STOP.',
  blocked: 'Nothing was sent. This number is blocked.',
  unsettled: 'Nothing was sent. First settle the text that may or may not have been sent.',
  gone: 'This conversation does not exist.',
};
const MESSAGES: Record<string, string> = {
  sent: 'Sent.',
  failed: 'Twilio refused the text, so nothing was sent.',
  unknown: 'Twilio did not answer, so the text may or may not have been sent.',
  handled: 'Marked handled.',
  blocked: 'Blocked.',
  unblocked: 'Unblocked.',
};

interface Session {
  idHash: string;
  email: string;
  csrf: string;
}

export interface InboxContext {
  settings: Settings;
  inbox: Inbox;
  textBack: TextBack;
  now: () => number;
}

async function currentSession(request: Request, { settings, inbox, now }: InboxContext): Promise<Session | null> {
  const id = readCookie(request, SESSION_COOKIE);
  if (!id) return null;
  const idHash = await sha256(id);
  const session = await inbox.session(idHash, now());
  return session && isStaff(session.email, settings) ? { ...session, idHash } : null;
}

async function checkedForm(request: Request, session: Session): Promise<URLSearchParams | null> {
  if (request.headers.get('Origin') !== new URL(request.url).origin) return null;
  if (!(Number(request.headers.get('Content-Length') ?? Number.NaN) <= MAX_FORM_BYTES)) return null;
  const form = new URLSearchParams(await request.text());
  return (await sameSecret(form.get('csrf') ?? '', session.csrf)) ? form : null;
}

export async function handleInbox(request: Request, context: InboxContext): Promise<Response> {
  const { inbox, textBack, now } = context;
  const url = new URL(request.url);
  const session = await currentSession(request, context);
  if (!session) {
    if (request.method === 'GET') return redirect('/login');
    // Browsers silently refuse to follow a form to Google's sign-in page, so say what happened.
    return messagePage('You were signed out', 'Nothing was sent or changed. Sign in and try again.', 403, { href: '/login', label: 'Sign in' });
  }
  const match = /^\/inbox\/(\d{1,15})(?:\/(reply|settle|state|block))?$/.exec(url.pathname);
  const id = Number(match?.[1]);
  const action = match?.[2];
  const message = MESSAGES[url.searchParams.get('m') ?? ''];

  if (request.method === 'GET') {
    if (url.pathname === '/inbox') return showList(context, session, message);
    if (match && !action) return showConversation(context, session, id, { message });
    return redirect('/inbox');
  }
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const form = await checkedForm(request, session);
  if (!form) {
    return messagePage('Please try again', 'This form has expired. Nothing was sent or changed.', 403, { href: '/inbox', label: 'Back to the inbox' });
  }
  if (url.pathname === '/logout') {
    await inbox.endSession(session.idHash);
    return messagePage('Signed out', 'You are signed out of the inbox.', 200, { href: '/login', label: 'Sign in' });
  }
  if (!action || !(await inbox.conversation(id))) return redirect('/inbox');
  const back = (m: string) => redirect(`/inbox/${id}?m=${m}`);

  switch (action) {
    case 'reply': {
      const body = form.get('body') ?? '';
      const handled = form.get('then') === 'handled';
      const outcome = await textBack.sendReply({ conversation: id, seen: Number(form.get('seen')), body, who: session.email, handled });
      if (outcome === 'sent') return handled ? redirect('/inbox?m=sent') : back('sent');
      if (outcome === 'failed' || outcome === 'unknown') return back(outcome);
      return showConversation(context, session, id, { message: REPLY[outcome], draft: body }); // keep what they wrote
    }
    case 'settle': {
      const sent = form.get('sent');
      if (sent !== 'yes' && sent !== 'no') return redirect(`/inbox/${id}`);
      if (await inbox.settleText(id, Number(form.get('text')), sent === 'yes')) {
        await inbox.addActivity(session.email, `settled an unclear text in conversation ${id}: ${sent === 'yes' ? 'sent' : 'not sent'}`, now());
      }
      return redirect(`/inbox/${id}`);
    }
    case 'state': {
      const state = form.get('state') === 'handled' ? 'handled' : 'answer';
      await inbox.setState(id, state, now());
      await inbox.addActivity(session.email, `${state === 'handled' ? 'marked handled' : 'reopened'} conversation ${id}`, now());
      return state === 'handled' ? redirect('/inbox?m=handled') : redirect(`/inbox/${id}`);
    }
    default: {
      const blocked = form.get('blocked') === 'yes';
      await inbox.setBlocked(id, blocked, now());
      await inbox.addActivity(session.email, `${blocked ? 'blocked' : 'unblocked'} the number in conversation ${id}`, now());
      return blocked ? redirect('/inbox?m=blocked') : back('unblocked');
    }
  }
}

async function showList({ settings, inbox, now }: InboxContext, session: Session, message?: string): Promise<Response> {
  const [answer, waiting, handled, activity] = await Promise.all([
    inbox.conversations('answer', LIST_LIMIT, now()),
    inbox.conversations('waiting', LIST_LIMIT, now()),
    inbox.conversations('handled', 30, now()),
    inbox.activity(30),
  ]);
  return htmlResponse(
    listPage({ businessName: settings.businessName, email: session.email, csrf: session.csrf, timeZone: settings.timeZone, answer, waiting, handled, activity, message }),
  );
}

async function showConversation(
  { settings, inbox, now }: InboxContext,
  session: Session,
  id: number,
  options: { message?: string; draft?: string },
): Promise<Response> {
  const messages = await inbox.messages(id, now());
  const conversation = await inbox.conversation(id);
  if (!conversation) return redirect('/inbox');
  // A caller who never got the first text can get it from here with one press.
  const neverTexted = messages.every((m) => m.kind === 'call');
  const draft = options.draft ?? conversation.suggestion ?? (neverTexted ? settings.firstText : '');
  return htmlResponse(
    conversationPage({
      csrf: session.csrf,
      timeZone: settings.timeZone,
      conversation,
      messages,
      draft,
      isSuggestion: options.draft === undefined && conversation.suggestion !== null,
      quietNow: isQuiet(now(), settings.quietHours, settings.timeZone),
      message: options.message,
    }),
  );
}
