/**
 * Everything Twilio calls. Each request must carry Twilio's signature, and each one
 * may arrive twice, so the store acts on every call and text only once.
 */
import { numberProblem } from '../numbers';
import type { Settings } from '../settings';
import type { Inbox, NoTextReason } from '../store/store';
import type { TextBack } from '../text-back';
import { readWebhook } from './signature';
import { nothing, ring, sayAndHangUp, screen } from './twiml';

export interface WebhookContext {
  settings: Settings;
  /** Names of settings that are missing or wrong. */
  problems: string[];
  inbox: Inbox;
  textBack: TextBack;
  now: () => number;
  /** Keep working after Twilio has its answer. */
  later: (work: Promise<void>) => void;
}

const SORRY = 'Sorry we missed your call.';
const spoken = (reason: NoTextReason | null): string => {
  if (reason === null) return `${SORRY} We are sending a text to this number now. If you get it, just reply and we will get back to you. Goodbye.`;
  if (reason === 'recent') return `${SORRY} If you got a text from us, please reply to it, or call again later. Goodbye.`;
  return `${SORRY} Please call again later. Goodbye.`;
};

export async function handleTwilio(request: Request, context: WebhookContext): Promise<Response> {
  const { settings, problems, inbox, textBack, now, later } = context;
  const url = new URL(request.url);
  const form = await readWebhook(request, settings.authToken);
  if (!form) return new Response('Not signed by Twilio', { status: 403 });
  const field = (name: string) => form.get(name) ?? '';

  const missed = async (): Promise<Response> => {
    const { reason, send } = await textBack.missedCall(field('CallSid'), field('From'));
    later(send());
    return sayAndHangUp(spoken(reason));
  };

  // With a setting missing or wrong, the phone still rings, and calls and texts are still
  // recorded. Only the automatic text is held back.
  switch (url.pathname) {
    case '/twilio/voice':
      if (!settings.ringPhone) break;
      return ring({
        phone: settings.ringPhone,
        seconds: settings.ringSeconds,
        resultUrl: `${url.origin}/twilio/result`,
        screenUrl: `${url.origin}/twilio/screen`,
        // Carriers may refuse a call without caller ID, so a hidden one shows the business's number.
        callerId: numberProblem(field('From'), []) === 'hidden' ? field('To') : undefined,
      });
    case '/twilio/screen':
      return screen(settings.businessName, `${url.origin}/twilio/accept`);
    case '/twilio/accept':
      return nothing(); // ends the screen, and Twilio connects the two
    case '/twilio/result':
      // DialCallStatus is "completed" even when only a voicemail picked up. DialBridged says
      // whether the two were really connected: https://www.twilio.com/docs/voice/twiml/changelog
      if (field('DialBridged') === 'true') return nothing();
  }
  if (problems.length) console.error(JSON.stringify({ event: 'setup_not_finished', settings: problems }));

  switch (url.pathname) {
    case '/twilio/voice':
      // A mistyped phone: Twilio then uses the fallback from SETUP.md, which rings it.
      if (problems.includes('RING_PHONE')) return new Response('Setup is not finished', { status: 503 });
      return missed(); // no phone to ring: the call was forwarded here because nobody answered
    case '/twilio/result':
      return missed();

    case '/twilio/ended':
      // The caller gave up while it was still ringing.
      if (['no-answer', 'busy', 'failed', 'canceled'].includes(field('CallStatus'))) await missed();
      return new Response(null, { status: 204 });

    case '/twilio/message': {
      const { sort } = await textBack.receiveText({
        sid: field('MessageSid'),
        from: field('From'),
        body: field('Body'),
        media: Number(field('NumMedia')) || 0,
        optOutType: form.get('OptOutType'),
      });
      later(sort());
      return nothing(); // no automatic answer; Twilio itself answers STOP, START and HELP
    }

    case '/twilio/message-status': {
      const text = Number(url.searchParams.get('text'));
      if (Number.isSafeInteger(text) && text > 0) {
        await inbox.textReport(text, field('MessageSid'), field('MessageStatus'), Number(field('ErrorCode')) || null, now());
      }
      return new Response(null, { status: 204 });
    }
  }
  return new Response('Not found', { status: 404 });
}
