/**
 * Send one text through Twilio's Messages API.
 * https://www.twilio.com/docs/messaging/api/message-resource#create-a-message-resource
 *
 * The API documents no way to repeat a request safely, so this never retries. When
 * the answer is lost, the text may or may not have gone out, and the result says so.
 */
import { type Fetcher, limitedJson } from '../http';

export type SendResult =
  | { outcome: 'sent'; sid: string }
  /** Twilio said no. Nothing was sent. */
  | { outcome: 'refused'; code: number }
  | { outcome: 'unknown' };

/** Twilio's code for "this person replied STOP". */
export const OPTED_OUT_CODE = 21610;

export class TwilioClient {
  constructor(
    private readonly account: { accountSid: string; authToken: string; twilioNumber: string },
    private readonly fetcher: Fetcher,
  ) {}

  async send(to: string, body: string, statusCallback?: string): Promise<SendResult> {
    const { accountSid, authToken, twilioNumber } = this.account;
    const form = new URLSearchParams({
      To: to,
      From: twilioNumber,
      Body: body,
      ValidityPeriod: '3600', // give up after an hour, so a delayed text can't arrive in the middle of the night
      ...(statusCallback ? { StatusCallback: statusCallback } : {}),
    });
    try {
      const response = await this.fetcher(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${btoa(`${accountSid}:${authToken}`)}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) {
        const { sid } = await limitedJson<{ sid?: unknown }>(response);
        return typeof sid === 'string' ? { outcome: 'sent', sid } : { outcome: 'unknown' };
      }
      if (response.status < 400 || response.status >= 500) return { outcome: 'unknown' };
      const error = await limitedJson<{ code?: unknown }>(response).catch(() => ({ code: undefined }));
      return { outcome: 'refused', code: typeof error.code === 'number' ? error.code : response.status };
    } catch {
      return { outcome: 'unknown' };
    }
  }
}
