/**
 * A stand-in for the Claude API. It answers the real request with the real response
 * shape, but the sorting itself is a few fixed rules, so this shows the plumbing and
 * not how well Claude sorts.
 */
import type { Fetcher } from '../src/http';

interface Form {
  category: string;
  summary: string;
  name: string | null;
  address: string | null;
  requested_time: string | null;
  suggested_answer: string;
}

const RULES: [RegExp, Omit<Form, 'name' | 'address' | 'requested_time'>][] = [
  [/burst|flood|water is|gas/i, {
    category: 'urgent',
    summary: 'Water is coming through the kitchen ceiling',
    suggested_answer: 'Thanks for telling us. If you can, turn off the main water valve now; it is usually where the pipe enters the house. Can we call you on this number right now?',
  }],
  [/google listing|rank|marketing|loan/i, { category: 'spam', summary: 'Sales message about a Google listing', suggested_answer: '' }],
  [/invoice|last week|you (fixed|installed)/i, {
    category: 'existing_customer',
    summary: 'Faucet installed last week is dripping',
    suggested_answer: 'Sorry about that. We will look into it. Which day this week works for a quick visit?',
  }],
  [/quote|price|how much|install|replace/i, {
    category: 'new_job',
    summary: 'Wants a price to replace a water heater',
    suggested_answer: 'Thanks for reaching out. Is your current water heater gas or electric, and how many gallons is it? A photo of the label helps.',
  }],
];

export class FakeClaude {
  /** Every request that arrived, as sent. */
  readonly requests: { model: string; system: string; messages: { content: string }[]; tools?: unknown }[] = [];
  /** How to treat the next request. */
  next: 'down' | 'refuses' | 'cut_off' | Partial<Form> | null = null;

  readonly fetch: Fetcher = async (input, init = {}) => {
    if (input !== 'https://api.anthropic.com/v1/messages') throw new Error(`Unexpected request in the demo: ${input}`);
    const headers = new Headers(init.headers);
    if (!headers.get('authorization')?.startsWith('Bearer ') || !headers.get('anthropic-version')) return this.error(401, 'authentication_error', 'invalid API key');
    const request = JSON.parse(String(init.body));
    this.requests.push(request);
    const behavior = this.next;
    this.next = null;
    if (behavior === 'down') return this.error(529, 'overloaded_error', 'Overloaded');

    const { conversation } = JSON.parse(request.messages[0].content) as { conversation: { from: string; text: string }[] };
    const said = conversation.filter((line) => line.from === 'caller').map((line) => line.text).join(' ');
    const rule = RULES.find(([pattern]) => pattern.test(said))?.[1] ?? {
      category: 'other',
      summary: said.slice(0, 80),
      suggested_answer: 'Thanks for your message. How can we help?',
    };
    const form: Form = {
      ...rule,
      name: /(?:this is|i'm|my name is) ([A-Z][a-z]+(?: [A-Z][a-z]+)?)/i.exec(said)?.[1] ?? null,
      address: /\d+ [A-Z][a-z]+ (?:Street|St|Ave|Avenue|Road|Rd|Lane)\b/.exec(said)?.[0] ?? null,
      requested_time: /\b(today|tomorrow(?: morning| afternoon)?|(?:mon|tues|wednes|thurs|fri)day(?: morning| afternoon)?)\b/i.exec(said)?.[0] ?? null,
      ...(typeof behavior === 'object' ? behavior : {}),
    };
    const text = JSON.stringify(form);
    return Response.json({
      id: `msg_demo_${this.requests.length}`,
      type: 'message',
      role: 'assistant',
      model: request.model,
      content: behavior === 'refuses' ? [] : [{ type: 'text', text: behavior === 'cut_off' ? text.slice(0, 40) : text }],
      stop_reason: behavior === 'refuses' ? 'refusal' : behavior === 'cut_off' ? 'max_tokens' : 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 900, output_tokens: 150 },
    });
  };

  private error(status: number, type: string, message: string): Response {
    return Response.json({ type: 'error', error: { type, message }, request_id: 'req_demo' }, { status });
  }
}
