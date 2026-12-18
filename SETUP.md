# Setup

Plan an hour or two of work, plus a wait of days for the texting registration.
Automatic texts stay off until the last step.

You need:

- a **paid** Twilio account
- a Cloudflare account with a domain on it
- a Google Cloud project, for staff sign-in
- a Claude API key
- Node 22.19 or newer

A Twilio trial account is not enough.
[Trial accounts](https://www.twilio.com/docs/usage/trials) can only send [Twilio's own template texts](https://www.twilio.com/docs/usage/trials/try-out-sms), can't ring another phone from a call, and can't register for business texting.
Twilio's trial limits and prices below were read in December 2026; check them again before you decide.

## 1. Choose how calls reach Twilio

| | How it works | `RING_PHONE` |
| --- | --- | --- |
| **A. The Twilio number is your business number** | You publish the Twilio number, or [move your existing number to Twilio](https://www.twilio.com/docs/phone-numbers/port-in). It rings your phone. | The phone to ring |
| **B. Forward all calls** | Your existing number forwards every call to Twilio, which rings a **different** phone. | That other phone |
| **C. Forward unanswered calls only** | Your phone rings as it does today. Your phone company forwards a call to Twilio only when you don't answer. | Leave empty |

- With B, never ring the number that forwards. The call would go around in circles.
- With C, your own voicemail must not pick up first, and nobody has to press a key. Every call that reaches Twilio counts as missed.
- For B and C, ask your phone company how to turn on forwarding and what it costs. Codes differ between companies. Also ask whether forwarded calls keep the **caller's own number**. If they don't, use A.
- With B and C, the text comes from the Twilio number, which the caller doesn't know. Name your business in the first text.

## 2. Buy a number and register it for texting

Buy a local number with Voice and SMS in the [Twilio Console](https://console.twilio.com).
US carriers block texts from numbers that aren't registered, so do one of these now.

**A local number: A2P 10DLC registration.**
This is how US carriers know which business is texting.
Follow [Twilio's steps](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/quickstart):

1. Create a customer profile and a "brand". You need the legal name exactly as on your IRS letter, your EIN, a website, a business email address and a contact person. A sole proprietor without an EIN can register too.
2. Create a "campaign", which describes your texts. You need two to five sample texts, how people agree to get them, and pages with your privacy policy and terms.
3. Add your number to the sender pool of the Messaging Service that belongs to the campaign. Without this step, texts fail with error 30034.

A brand is often approved within minutes.
Twilio says a campaign review can take up to five business days, and it can be rejected and need changes.
Describe what really happens: someone calls you, you miss the call, and they get one text about it.

**A toll-free number instead: toll-free verification.**
It is one form instead of a brand and a campaign, and Twilio says the review takes up to three business days.
You can't text the US or Canada from it until it is [verified](https://www.twilio.com/docs/messaging/compliance/toll-free/console-onboarding).
Calls to it cost you more, and START but not YES undoes a STOP.

## 3. Put the server online

```bash
npm ci
npx wrangler login
```

In `wrangler.jsonc`, uncomment the `routes` line and replace `texts.example.com` with an address on your own domain.
Below, `https://YOUR-SERVER` stands for that address.

```bash
npx wrangler deploy
```

Opening `https://YOUR-SERVER/inbox` now shows "Setup is not finished" and the settings that are missing.

## 4. Google sign-in for staff

In [Google Cloud](https://console.cloud.google.com), set up the OAuth consent screen and create an OAuth client of type **Web application**.
Add this redirect address: `https://YOUR-SERVER/login/callback`.

The server asks Google only for `openid` and `email`, to learn who is signing in.
It gets no access to anyone's mail, files or calendar.

## 5. Claude

Create an API key in the [Claude Console](https://platform.claude.com), in a workspace of its own with a spending limit.
The key lets the server send conversations to Claude to be sorted, and nothing else here uses it.

The default model is `claude-opus-5-5`.
To pay less, set `CLAUDE_MODEL` to `claude-haiku-5-5`; compare both on a few of your own messages first.
Any model you choose must support [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) and [effort](https://platform.claude.com/docs/en/build-with-claude/effort).

## 6. Settings

In `wrangler.jsonc`, with phone numbers written like `+13125550100`:

| Setting | Value |
| --- | --- |
| `BUSINESS_NAME` | Said to whoever picks up, and shown in the inbox |
| `FIRST_TEXT` | The one automatic text. Name your business and say how to stop. Up to 160 plain characters count as one text |
| `TEXTING_ENABLED` | Leave at `false` until step 8 |
| `TWILIO_ACCOUNT_SID` | From the Twilio Console; starts with `AC` |
| `TWILIO_NUMBER` | The Twilio number |
| `RING_PHONE` | The phone to ring, or empty. See step 1 |
| `RING_SECONDS` | How long it rings, in seconds, 5 to 60 |
| `TIME_ZONE` | Such as `America/Chicago`, from [this list](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones) |
| `QUIET_HOURS` | Such as `21:00-08:00`, or empty for none |
| `TEXT_AGAIN_AFTER_HOURS` | How long before the same caller can get another first text, 1 to 720 |
| `STAFF_EMAILS` | Google accounts that may open the inbox, separated by commas |
| `ALERT_PHONE` | Gets a text about urgent messages, or empty |
| `CLAUDE_MODEL` | See step 5 |

Set the secrets one at a time; each command asks for the value:

```bash
npx wrangler secret put TWILIO_AUTH_TOKEN
```

```bash
npx wrangler secret put ANTHROPIC_API_KEY
```

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
```

```bash
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

```bash
npx wrangler secret put COOKIE_KEY
```

Make the value for `COOKIE_KEY` with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

The auth token gives full control of your Twilio account.
The server needs it because Twilio signs its requests with it.
Keep it out of files and chats.

To get alerts in a chat tool as well, create an incoming webhook for one channel, such as [Slack's](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks), and store its address with `npx wrangler secret put ALERT_WEBHOOK_URL`.
It can post to that channel and nothing more.
Alerts contain the caller's number and a short summary.

Then run `npx wrangler deploy` again.

## 7. Connect the Twilio number

First make a safety net, so your phone still rings if this server is down.
In the Twilio Console, create a [TwiML Bin](https://www.twilio.com/docs/serverless/twiml-bins/getting-started) with your own phone in it (skip this with option C):

```xml
<Response><Dial>+13125550101</Dial></Response>
```

Then open your number's configuration and set these, all with method **HTTP POST**.
The Console is changing, so the field names may differ a little.

| Field | Value |
| --- | --- |
| Voice: A call comes in | Webhook, `https://YOUR-SERVER/twilio/voice` |
| Voice: Primary handler fails | The TwiML Bin |
| Voice: Call status changes | `https://YOUR-SERVER/twilio/ended` |
| Messaging: A message comes in | Webhook, `https://YOUR-SERVER/twilio/message` |
| Messaging: Primary handler fails | The same address again, as a second try. A text that arrives twice is stored once |

If the number is in a Messaging Service, open that service's **Integration** settings and keep **Defer to sender's webhook**, which is the default.
Delivery reports need no setting.

## 8. Test, then switch on

Use a phone that is **not** `RING_PHONE` or `ALERT_PHONE`, because your own phones are never texted.
With `TEXTING_ENABLED` still `false`, and options A or B:

- [ ] Call and answer, then press a key. You can talk, and nothing shows up in the inbox.
- [ ] Call and let your voicemail pick up. You hear "Sorry we missed your call", and the call shows up in the inbox without a text.
- [ ] Call and hang up while it rings. The call shows up in the inbox.

With option C instead:

- [ ] Call your business number and answer. You can talk, and nothing shows up in the inbox.
- [ ] Call it and don't answer. You hear "Sorry we missed your call", and the call shows up in the inbox **with the number you called from**.

Set `TEXTING_ENABLED` to `true`, run `npx wrangler deploy`, and during your business hours:

- [ ] Miss a call from the test phone. One text arrives, and the inbox says "delivered".
- [ ] Miss another one. No second text arrives.
- [ ] Reply "a pipe burst, water everywhere". It shows up as urgent, and the alert arrives.
- [ ] Edit the suggested answer and send it. It arrives as you wrote it.
- [ ] Reply STOP. Twilio confirms, and the inbox no longer offers an answer box. Reply START to undo it.
- [ ] Sign in with a Google account that isn't on the list. It is refused.

If a setting is missing or wrong, the inbox page names it.
Until it is fixed, calls still ring, and calls and texts are still recorded, but no automatic text goes out.

If something else doesn't work, look at `npx wrangler tail` and at the error log in the Twilio Console.
To stop all automatic texts, set `TEXTING_ENABLED` to `false` and deploy.

## What it costs to run

US prices, before taxes and phone company surcharges that change over time:

| | Price |
| --- | --- |
| [Local number](https://www.twilio.com/en-us/voice/pricing/us) | $1.15 a month (toll-free: $2.15) |
| Incoming call | $0.0085 a minute (toll-free: $0.022) |
| Ringing and talking on your phone | $0.014 a minute, once it is picked up |
| [Each text, in or out](https://www.twilio.com/en-us/sms/pricing/us) | $0.0083, plus a carrier fee of about half a cent or less |
| [Registering a business](https://help.twilio.com/articles/1260803965530) | $4.50 once for the low-volume or sole proprietor kind ($46 for the standard kind), plus $15 per campaign review |
| Registered campaign | $1.50 to $10 a month |
| Claude, per reply sorted | About a cent with the default model, by our estimate |
| [Cloudflare](https://developers.cloudflare.com/workers/platform/pricing/) | $5 a month for the paid plan. The free plan allows only 10 ms of computing per request, and we haven't measured whether that is enough |

For a business with 100 missed calls a month and a few texts each, that is roughly $15 to $25 a month after registration, plus the minutes of the calls you answer.
A text longer than 160 characters, or with an emoji, is billed as several.
