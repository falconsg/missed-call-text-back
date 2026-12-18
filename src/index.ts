/**
 * Worker entry point.
 *
 *   /twilio/*           webhooks, each signed by Twilio
 *   /login, /inbox      the page where staff read and answer
 */
import type { Env } from './env';
import { defaultFetcher, type Fetcher } from './http';
import { readSettings } from './settings';
import { inboxFor } from './store/durable-object';
import type { Inbox } from './store/store';
import { TextBack } from './text-back';
import { handleTwilio } from './twilio/webhooks';
import { redirect } from './web/cookies';
import { messagePage } from './web/html';
import { handleInbox } from './web/inbox';
import { handleSignIn } from './web/sign-in';

export { InboxObject } from './store/durable-object';

/** The outside world. The demo and the tests bring their own. */
export interface World {
  inbox: Inbox;
  fetcher: Fetcher;
  now: () => number;
}

export async function handle(request: Request, env: Env, ctx: Pick<ExecutionContext, 'waitUntil'>, world: World): Promise<Response> {
  const { pathname, origin } = new URL(request.url);
  const { settings, problems } = readSettings(env);
  const textBack = new TextBack({ settings, origin, ...world });
  try {
    if (pathname.startsWith('/twilio/')) {
      const later = (work: Promise<void>) => ctx.waitUntil(work.catch((error) => logError(pathname, error)));
      return await handleTwilio(request, { settings, problems, textBack, later, ...world });
    }
    if (pathname === '/' && request.method === 'GET') return redirect('/inbox');
    const signIn = pathname === '/login' || pathname === '/login/callback';
    if (!signIn && pathname !== '/logout' && pathname !== '/inbox' && !pathname.startsWith('/inbox/')) return new Response('Not found', { status: 404 });
    if (problems.length) {
      return messagePage('Setup is not finished', `These settings are missing or not valid: ${problems.join(', ')}.`, 503);
    }
    if (signIn) {
      return request.method === 'GET' ? await handleSignIn(request, env, { settings, ...world }) : new Response('Method not allowed', { status: 405 });
    }
    return await handleInbox(request, { settings, textBack, ...world });
  } catch (error) {
    logError(pathname, error);
    // Twilio then uses the fallback address from SETUP.md, so the phone still rings.
    if (pathname.startsWith('/twilio/')) return new Response('Error', { status: 500 });
    return messagePage('Something went wrong', 'The page could not be loaded. The server log has details.', 500, { href: '/inbox', label: 'Back to the inbox' });
  }
}

function logError(path: string, error: unknown): void {
  console.error(JSON.stringify({ event: 'error', path: path.replace(/\d+/g, 'N'), message: error instanceof Error ? error.message : 'unknown' }));
}

export default {
  fetch: (request, env, ctx) => handle(request, env, ctx, { inbox: inboxFor(env), fetcher: defaultFetcher, now: Date.now }),
} satisfies ExportedHandler<Env>;
