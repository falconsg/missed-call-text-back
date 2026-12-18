/**
 * Twilio signs every webhook with the account's auth token.
 * https://www.twilio.com/docs/usage/security#validating-requests
 */
import { sameSecret } from '../crypto';

const encoder = new TextEncoder();

/** The full URL, then every form field in name order, as name and value with nothing in between. */
export async function signatureFor(authToken: string, url: string, form: URLSearchParams): Promise<string> {
  let text = url;
  for (const name of [...new Set(form.keys())].sort()) {
    for (const value of [...new Set(form.getAll(name))].sort()) text += name + value;
  }
  const key = await crypto.subtle.importKey('raw', encoder.encode(authToken), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
}

const MAX_BYTES = 65_536;

/** The form fields of a webhook, or null if Twilio did not send it. */
export async function readWebhook(request: Request, authToken: string): Promise<URLSearchParams | null> {
  const given = request.headers.get('X-Twilio-Signature');
  if (!authToken || !given || request.method !== 'POST') return null;
  if (!(Number(request.headers.get('Content-Length') ?? 0) <= MAX_BYTES)) return null;
  const body = await request.text();
  if (body.length > MAX_BYTES) return null;
  const form = new URLSearchParams(body);
  return (await sameSecret(given, await signatureFor(authToken, request.url, form))) ? form : null;
}
