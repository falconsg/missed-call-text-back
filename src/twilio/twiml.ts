/** The instructions Twilio follows during a call. https://www.twilio.com/docs/voice/twiml */

const escapeXml = (value: string): string => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const twiml = (body: string): Response =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`, { headers: { 'Content-Type': 'text/xml; charset=utf-8' } });

export const nothing = (): Response => twiml('');

export const sayAndHangUp = (text: string): Response => twiml(`<Say>${escapeXml(text)}</Say><Hangup/>`);

/**
 * Ring the business's phone while the caller hears it ringing. Whoever picks up hears
 * the screen first, and the two are connected only after a key press.
 */
export function ring(options: { phone: string; seconds: number; resultUrl: string; screenUrl: string; callerId?: string }): Response {
  const callerId = options.callerId ? ` callerId="${escapeXml(options.callerId)}"` : '';
  return twiml(
    `<Dial answerOnBridge="true" timeout="${options.seconds}" action="${escapeXml(options.resultUrl)}"${callerId}>` +
      `<Number url="${escapeXml(options.screenUrl)}">${escapeXml(options.phone)}</Number></Dial>`,
  );
}

/** Played to whoever picked up. A voicemail can't press a key, so it is hung up on and the call counts as missed. */
export const screen = (businessName: string, acceptUrl: string): Response =>
  twiml(
    `<Gather numDigits="1" finishOnKey="" timeout="6" action="${escapeXml(acceptUrl)}">` +
      `<Say>Call for ${escapeXml(businessName)}. Press any key to answer.</Say></Gather><Hangup/>`,
  );
