const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDateOnlyString(value: string): boolean {
  if (!DATE_ONLY_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Parse a YYYY-MM-DD string into a UTC-midnight Date (safe for @db.Date columns). */
export function parseDateOnly(value: string): Date {
  if (!isDateOnlyString(value)) {
    throw new Error(`Invalid date "${value}" — expected YYYY-MM-DD`);
  }
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

export function startOfDayUtc(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function startOfMonthUtc(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

export function endOfMonthUtc(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
}

export function differenceInDays(later: Date, earlier: Date): number {
  const ms = startOfDayUtc(later).getTime() - startOfDayUtc(earlier).getTime();
  return Math.floor(ms / 86_400_000);
}

export function isBefore(a: Date, b: Date): boolean {
  return a.getTime() < b.getTime();
}

/** Build calendar-month periods for a fiscal year. */
export function monthPeriods(startYear: number, startMonth: number, count = 12): Array<{
  name: string;
  startDate: Date;
  endDate: Date;
}> {
  const periods: Array<{ name: string; startDate: Date; endDate: Date }> = [];
  for (let i = 0; i < count; i += 1) {
    const monthIndex = startMonth - 1 + i;
    const year = startYear + Math.floor(monthIndex / 12);
    const month = monthIndex % 12;
    const start = new Date(Date.UTC(year, month, 1));
    const end = new Date(Date.UTC(year, month + 1, 0));
    const name = `${start.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${year}`;
    periods.push({ name, startDate: start, endDate: end });
  }
  return periods;
}
