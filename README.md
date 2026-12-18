# Missed call text back

This is a small server that gives a service business a missed call text back on its own Twilio number.
Calls ring your phone as usual.
If nobody answers, the caller gets one text, written by you, within seconds.
When they reply, Claude sorts the message and drafts an answer, and your staff read, edit and send it from a simple inbox page.

Claude can't send anything.
Apart from that first text, every text to a caller is sent by a person who pressed Send.

Made by Falcon Software Group ([falconsg.com](https://falconsg.com)).
Not affiliated with Twilio or Anthropic.
All names, numbers and messages in this repository are made up.

## When you don't need this

- **You only want the automatic text.** [Twilio Studio](https://www.twilio.com/docs/studio) can ring a phone and send a text without any code or server. We found no ready-made Studio template for it, but the flow is short.
- **You want a finished product with support.** Many business phone services include an automatic reply to missed calls. Check what you already pay for first.

This project is for a business that also wants the replies sorted, urgent ones flagged, and a person in charge of every answer.

## Try it in one minute

You need no Twilio account, keys or cloud account.
It runs the real server code on your computer, against a simulated phone network and a simulated Claude.
It needs Node 22.19 or newer.

```bash
npm install
npm run demo        # ten short scenes in the terminal
npm run demo:web    # the inbox, at http://localhost:8789/inbox
```

Open the browser demo in Chrome or Edge.
Safari may refuse its sign-in cookie, because the demo runs without https.

![The inbox page with an urgent message and Claude's suggested answer](docs/inbox.png)

## What it does and doesn't do

| It does | It doesn't |
| --- | --- |
| Ring your phone, and notice when nobody answers | Answer calls or talk to callers |
| Send one fixed first text per caller, at most once a day by default | Send any text written by Claude on its own |
| Sort replies: new job, existing customer, urgent, spam or other | Promise that the sorting is always right |
| Pick out the name, address and time a caller gave | Book appointments or touch your calendar |
| Alert staff about urgent messages, by text or to a chat tool | Replace an emergency line |
| Let staff answer, mark as handled, or block a number | Show pictures; those stay in the Twilio Console |

## What happens step by step

```mermaid
flowchart TD
  A[Someone calls] --> B[Your phone rings]
  B -->|picked up, key pressed| C[You talk]
  B -->|no answer, busy, voicemail| D{May we text them?}
  D -->|yes| E[One fixed text]
  D -->|no| F[Missed call shows in the inbox]
  E --> G[They reply]
  G --> H[Claude sorts it and drafts an answer]
  H -->|urgent| I[Staff are alerted]
  H --> J[A person edits and presses Send]
```

**Is it really missed?**
If your mobile voicemail picks up, the phone network sees an answered call.
So whoever picks up first hears "Call for Example Plumbing. Press any key to answer."
A voicemail can't press a key, so the caller is never connected to it, and the call counts as missed.
Your staff press one key per call; that is the price of not losing callers to a voicemail.
A caller who hangs up while it is still ringing counts as missed too.

**Who gets the first text?**
Nobody gets one if any of these is true:

- The number is hidden, not valid, toll free, outside the +1 area, or one of your own phones. These calls are listed under Activity at the bottom of the inbox.
- They already got a text from you within the window you set (24 hours by default).
- They replied STOP, or your staff blocked them.
- It is quiet hours in your time zone (9 pm to 8 am by default). The call waits in the inbox, with the text ready for a person to send in the morning.

**What does Claude do?**
It reads the conversation and fills in a form: category, one-line summary, name, address, requested time, and a suggested answer.
It has no other abilities here, and it isn't given the caller's phone number.
If Claude is unavailable, the message still reaches the inbox, marked "Not sorted", and staff are alerted, because it might be urgent.

**What about STOP, START and HELP?**
Twilio answers these itself and blocks further texts after a STOP.
It doesn't pass HELP on by default, so staff won't see a message that says only "Help" or "Info".
The server also remembers a STOP, so it doesn't try, and the inbox shows it.

## How it avoids texting twice

- **Repeated messages from Twilio.** Each call and each text has an ID, and is acted on once.
- **Double clicks.** Pressing Send twice sends one text.
- **A new message while you type.** If the caller writes again before you press Send, nothing is sent. You see the new message first, and what you wrote is kept.
- **Lost connections.** If Twilio doesn't answer, the text may or may not have gone out. The server doesn't guess or retry: it says so in the inbox and asks a person to check, unless a delivery report arrives and settles it.

## Security

- Every request from Twilio must carry a valid [Twilio signature](https://www.twilio.com/docs/usage/security), or it is refused.
- Staff sign in with Google. Only the addresses on your list get in, and the list is checked on every request.
- Text from callers is treated as data. It goes to Claude as data, and is shown on the page as plain text.
- If a caller tricks Claude into writing something odd, it is still only a suggestion in front of a person. A suggestion that seems to contain a link is thrown away, and links are removed from the summary before it goes into an alert.
- The inbox page runs no scripts, can't be shown inside another site, and checks every form.
- Who sent, blocked or handled what is recorded.
- Automatic texts are off until you switch them on (`TEXTING_ENABLED`).

**One thing to know:** if you give an AI assistant control of a browser where staff are signed in, it could press Send itself.
Use the inbox from a browser your assistant doesn't control.

## Limits

**This has only been tested against the simulated Twilio and Claude in this repository, not with a live phone number, a real text or the real Claude.**
The simulations follow the vendors' documentation, linked below.
The tests cover the rules above, and one test runs the built server in Cloudflare's own runtime on a laptop.
The simulated Claude follows a few fixed rules, so the demo shows how messages move and not how well Claude sorts.
Follow the test list in [SETUP.md](SETUP.md) before you rely on it.

- **A Twilio trial account can't run this.** It needs a paid account and a number that is registered for texting. See [SETUP.md](SETUP.md).
- Only +1 numbers get texts: the US, Canada and much of the Caribbean. Landlines can't get texts; the inbox shows when one wasn't delivered.
- CANCEL, END and QUIT count as STOP too. If that follows a question nobody answered yet, the conversation stays in the inbox so someone can call.
- The activity log shows whether an alert was handed over, not whether it arrived.
- The voicemail that picks up may record a few seconds of the "press any key" message.
- Only single words such as STOP or UNSUBSCRIBE stop texts automatically, as Twilio defines them. If someone writes "please stop texting me", a person has to block the number.
- Claude can miss an urgent message. Don't present the number as an emergency line.
- Conversations are kept indefinitely. There is no button to delete one, and nothing is removed automatically.
- One business, one phone number, and one phone to ring.

What we couldn't confirm in Twilio's documentation:

- Whether Twilio always reports a caller who hangs up while your phone rings. The server listens in two places, and either one is enough.
- Whether your phone company passes on the caller's own number when you forward calls. Without it, the text can't reach the right person.
- Whether Twilio uses the safety net from [SETUP.md](SETUP.md), step 7, when the server fails in the middle of a call and not at its start.
- Whether the carriers will approve your registration for this kind of text. They review each business.

## Texting rules

Rules apply to business texts, such as the Telephone Consumer Protection Act in the US, the carriers' own rules, and state laws on quiet hours and consent.
Someone calling you isn't necessarily permission for every kind of text.
Keep the first text about the call they just made, name your business, include how to stop, and don't advertise.
This is not legal advice; ask a lawyer about your case.

## How it's built

TypeScript on Cloudflare Workers.
A Durable Object with SQLite holds the calls, conversations and activity log.

| Path | Purpose |
| --- | --- |
| `src/text-back.ts` | The rules: who gets a text, what happens to a reply, how staff answer |
| `src/twilio/` | Twilio's signed requests, the phone call, and sending |
| `src/sorting.ts` | What Claude is asked, and what is done with its answer |
| `src/alerts.ts` | Urgent messages to staff |
| `src/store/` | Storage, with the steps that must happen at once |
| `src/web/` | Sign-in and the inbox page |
| `demo/` | The simulated Twilio and Claude, the walkthrough and the local page |
| `test/` | The tests |

```bash
npm run check   # types, tests, and one full run in Cloudflare's runtime
```

The documentation it was built from:

- Twilio calls: [Dial](https://www.twilio.com/docs/voice/twiml/dial), [Number](https://www.twilio.com/docs/voice/twiml/number) and the [change log](https://www.twilio.com/docs/voice/twiml/changelog) that explains how screened calls are reported
- Twilio texts: [sending](https://www.twilio.com/docs/messaging/api/message-resource), [delivery reports](https://www.twilio.com/docs/messaging/guides/track-outbound-message-status), [STOP, START and HELP](https://help.twilio.com/articles/223134027)
- Claude: [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)

## Use it with a real number

[SETUP.md](SETUP.md) has the steps.
The registration for business texting can take a week or more, so start there.

Licensed under [Apache 2.0](LICENSE).
