/** Bindings, settings and secrets. Settings live in wrangler.jsonc, secrets are set with `wrangler secret put`. */
import type { InboxObject } from './store/durable-object';

export interface Env {
  INBOX: DurableObjectNamespace<InboxObject>;
  RATE_LIMITER?: RateLimit;

  BUSINESS_NAME?: string;
  /** The one automatic text, written by the business. */
  FIRST_TEXT?: string;
  /** Automatic texts go out only when this is "true". */
  TEXTING_ENABLED?: string;
  TWILIO_ACCOUNT_SID?: string;
  /** The Twilio number people call and get texts from, like +13125550100. */
  TWILIO_NUMBER?: string;
  /** The phone to ring. Empty: every call that reaches the Twilio number was already missed. */
  RING_PHONE?: string;
  RING_SECONDS?: string;
  TIME_ZONE?: string;
  /** Like "21:00-08:00", in TIME_ZONE. Empty: no quiet hours. */
  QUIET_HOURS?: string;
  TEXT_AGAIN_AFTER_HOURS?: string;
  /** Comma-separated Google accounts that may open the inbox. */
  STAFF_EMAILS?: string;
  ALERT_PHONE?: string;
  CLAUDE_MODEL?: string;

  /** Secrets. */
  TWILIO_AUTH_TOKEN?: string;
  ANTHROPIC_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** 32 random bytes, base64url. Encrypts the short-lived sign-in cookie. */
  COOKIE_KEY?: string;
  ALERT_WEBHOOK_URL?: string;
}

export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
