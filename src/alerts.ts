/** Tell staff about a message that should not wait, by text, webhook, or both. */
import type { Fetcher } from './http';
import { formatPhone } from './numbers';
import type { Settings } from './settings';
import type { TwilioClient } from './twilio/client';

export interface Alert {
  /** False when Claude could not sort the message, so nobody knows yet. */
  sorted: boolean;
  phone: string;
  summary: string | null;
  inboxUrl: string;
}

/** Returns the ways that failed, for the activity log. */
export async function sendAlert(alert: Alert, settings: Settings, twilio: TwilioClient, fetcher: Fetcher): Promise<string[]> {
  const from = formatPhone(alert.phone);
  // Angle brackets would become links in Slack.
  const summary = (alert.summary ?? '').replace(/[<>]/g, '');
  const what = alert.sorted ? `Urgent text from ${from}: ${summary}` : `New text from ${from}. It could not be sorted, so please look.`;
  const text = `${what}\nAnswer in the inbox, not here: ${alert.inboxUrl}`;
  const failed: string[] = [];

  const byText = async () => {
    if (!settings.alertPhone) return;
    if ((await twilio.send(settings.alertPhone, text)).outcome !== 'sent') failed.push('text');
  };
  const byWebhook = async () => {
    if (!settings.alertWebhook) return;
    try {
      const response = await fetcher(settings.alertWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, urgent: alert.sorted, from: alert.phone, summary, inbox_url: alert.inboxUrl }),
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) failed.push('webhook');
    } catch {
      failed.push('webhook');
    }
  };
  await Promise.all([byText(), byWebhook()]);
  return failed;
}
