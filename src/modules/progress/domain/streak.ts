/** Days are counted in central Mexico time, whatever the server or the student's device say. */
export const ACTIVITY_TIME_ZONE = 'America/Mexico_City';

const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: ACTIVITY_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

/** `AAAA-MM-DD` of the instant in the activity time zone. */
export function localDate(instant: Date): string {
  const part = Object.fromEntries(formatter.formatToParts(instant).map((p) => [p.type, p.value]));
  return `${part.year}-${part.month}-${part.day}`;
}

const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/**
 * A day counts when the student completed at least one lesson. The current streak stays alive while the last such
 * day is today or yesterday; the best streak is the longest run of consecutive days ever recorded.
 */
export function streak(days: readonly string[], today: string): { diasActuales: number; mejorRacha: number } {
  const sorted = [...new Set(days)].map(dayNumber).sort((a, b) => a - b);
  let run = 0, best = 0, previous: number | undefined;
  for (const day of sorted) {
    run = previous !== undefined && day - previous === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    previous = day;
  }
  const alive = previous !== undefined && dayNumber(today) - previous <= 1;
  return { diasActuales: alive ? run : 0, mejorRacha: best };
}
