/** Which callers can get a text. */

/** hidden: no caller ID. invalid: not an ordinary +1 number (US, Canada and much of the Caribbean). staff: one of the business's own phones. */
export type NumberProblem = 'hidden' | 'invalid' | 'toll_free' | 'staff';

const TOLL_FREE = /^\+18(00|33|44|55|66|77|88)/;
/** +1, an area code, then seven digits. Area code 900 is pay-per-call. */
const ORDINARY = /^\+1(?!900)[2-9]\d\d[2-9]\d{6}$/;

export const isPhone = (value: string): boolean => /^\+[1-9]\d{7,14}$/.test(value);

/** Twilio sends "anonymous", or another word, when the caller hides their number. */
export function numberProblem(from: string, ownNumbers: string[]): NumberProblem | null {
  if (!/^\+\d+$/.test(from)) return 'hidden';
  if (ownNumbers.includes(from)) return 'staff';
  if (TOLL_FREE.test(from)) return 'toll_free';
  return ORDINARY.test(from) ? null : 'invalid';
}

export function formatPhone(phone: string): string {
  const match = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(phone);
  return match ? `(${match[1]}) ${match[2]}-${match[3]}` : phone;
}
