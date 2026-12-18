import { vi } from 'vitest';
import { Demo } from '../demo/environment';
import type { Env } from '../src/env';
import type { Conversation, Message } from '../src/store/store';

export const CALLER = '+13125550142';
export const HOUR = 3_600_000;
/** A Tuesday morning in Chicago, outside quiet hours. */
export const MORNING = Date.parse('2026-12-15T10:00:00-06:00');

/** The whole Worker with simulated Twilio and Claude, and a clock the test can move. */
export function setUp(env: Partial<Env> = {}) {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const clock = { now: MORNING };
  const demo = new Demo(undefined, { now: () => clock.now, env });
  const find = async (phone = CALLER): Promise<Conversation | undefined> => {
    const lists = await Promise.all((['answer', 'waiting', 'handled'] as const).map((s) => demo.inbox.conversations(s, 100, clock.now)));
    return lists.flat().find((c) => c.phone === phone);
  };
  return {
    demo,
    clock,
    twilio: demo.twilio,
    claude: demo.claude,
    find,
    messages: async (phone = CALLER): Promise<Message[]> => {
      const conversation = await find(phone);
      return conversation ? demo.inbox.messages(conversation.id, clock.now) : [];
    },
    call: async (pickup: Parameters<typeof demo.twilio.call>[1], from = CALLER) => {
      const result = await demo.twilio.call(from, pickup);
      await demo.settled();
      return result;
    },
    text: async (body: string, from = CALLER, options: Parameters<typeof demo.twilio.text>[2] = {}) => {
      await demo.twilio.text(from, body, options);
      await demo.settled();
    },
  };
}
