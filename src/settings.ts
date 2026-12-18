/** Turn the Worker's settings into checked values, and name the ones that are missing or wrong. */
import type { Env } from './env';
import { isPhone } from './numbers';
import { isTimeZone, parseQuietHours, type QuietHours } from './quiet-hours';

export const DEFAULT_MODEL = 'claude-opus-5-5';
/** Twilio's limit for one message. */
export const MAX_TEXT = 1600;

export interface Settings {
  businessName: string;
  firstText: string;
  textingEnabled: boolean;
  accountSid: string;
  authToken: string;
  twilioNumber: string;
  ringPhone: string | null;
  ringSeconds: number;
  timeZone: string;
  quietHours: QuietHours | null;
  textAgainAfterMs: number;
  staffEmails: string[];
  alertPhone: string | null;
  alertWebhook: string | null;
  anthropicKey: string;
  model: string;
}

export function readSettings(env: Env): { settings: Settings; problems: string[] } {
  const problems: string[] = [];
  const read = (name: keyof Env, isValid: (value: string) => boolean, optional = false): string => {
    const value = String(env[name] ?? '').trim();
    if (value ? isValid(value) : optional) return value;
    problems.push(name);
    return '';
  };
  const number = (name: keyof Env, min: number, max: number, fallback: number): number => {
    const value = read(name, (v) => /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max, true);
    return value ? Number(value) : fallback;
  };
  const secret = (value: string) => !/\s/.test(value); // catches a pasted command

  const settings: Settings = {
    businessName: read('BUSINESS_NAME', (v) => v.length <= 80),
    firstText: read('FIRST_TEXT', (v) => v.length <= MAX_TEXT),
    textingEnabled: read('TEXTING_ENABLED', (v) => /^(true|false)$/i.test(v), true).toLowerCase() === 'true',
    accountSid: read('TWILIO_ACCOUNT_SID', (v) => /^AC[0-9a-f]{32}$/i.test(v)),
    authToken: read('TWILIO_AUTH_TOKEN', secret),
    twilioNumber: read('TWILIO_NUMBER', isPhone),
    ringPhone: read('RING_PHONE', (v) => isPhone(v) && v !== env.TWILIO_NUMBER?.trim(), true) || null,
    ringSeconds: number('RING_SECONDS', 5, 60, 20),
    timeZone: read('TIME_ZONE', isTimeZone),
    quietHours: parseQuietHours(read('QUIET_HOURS', (v) => parseQuietHours(v) !== null, true)),
    textAgainAfterMs: number('TEXT_AGAIN_AFTER_HOURS', 1, 720, 24) * 3_600_000,
    staffEmails: read('STAFF_EMAILS', (v) => v.split(',').every((email) => /^\s*[^\s@,]+@[^\s@,]+\s*$/.test(email)))
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
    alertPhone: read('ALERT_PHONE', isPhone, true) || null,
    alertWebhook: read('ALERT_WEBHOOK_URL', (v) => /^https:\/\/\S+$/.test(v), true) || null,
    anthropicKey: read('ANTHROPIC_API_KEY', secret),
    model: read('CLAUDE_MODEL', (v) => /^[\w.-]+$/.test(v), true) || DEFAULT_MODEL,
  };
  read('GOOGLE_CLIENT_ID', secret);
  read('GOOGLE_CLIENT_SECRET', secret);
  read('COOKIE_KEY', (v) => /^[\w-]{43}$/.test(v));
  if (problems.length) settings.textingEnabled = false; // calls and texts are still recorded
  return { settings, problems };
}

/** Phones that belong to the business. They are never treated as callers. */
export const ownNumbers = (s: Settings): string[] =>
  [s.twilioNumber, s.ringPhone, s.alertPhone].filter((phone): phone is string => phone !== null);
