/** Quiet hours in the business's own time zone, daylight saving included. */

export interface QuietHours {
  /** Minutes after midnight. The end is the first minute that is no longer quiet. */
  start: number;
  end: number;
}

export function parseQuietHours(value: string): QuietHours | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(value.replaceAll(' ', ''));
  if (!match) return null;
  const [start, end] = [Number(match[1]) * 60 + Number(match[2]), Number(match[3]) * 60 + Number(match[4])];
  return start === end ? null : { start, end };
}

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value !== '';
  } catch {
    return false;
  }
}

export function isQuiet(now: number, quiet: QuietHours | null, timeZone: string): boolean {
  if (!quiet) return false;
  const clock = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  const [hour, minute] = clock.split(':').map(Number);
  const minutes = hour * 60 + minute;
  return quiet.start < quiet.end
    ? minutes >= quiet.start && minutes < quiet.end
    : minutes >= quiet.start || minutes < quiet.end;
}
