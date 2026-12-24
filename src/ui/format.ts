import type { ResultState } from "../api/contract";

/** "pending" means Shipshape has not evaluated this pair yet. */
export type CellState = ResultState | "pending";

export const STATE_WORDS: Record<CellState, string> = {
  fail: "Behind",
  accepted: "Accepted",
  unknown: "Couldn't check",
  pass: "Following",
  not_applicable: "Doesn't apply",
  pending: "Not checked yet",
};

type TimeUnit = [unit: Intl.RelativeTimeFormatUnit, milliseconds: number];

const UNITS: TimeUnit[] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export function timeAgo(iso: string | null, now = Date.now()): string {
  if (!iso) {
    return "never";
  }

  const elapsed = new Date(iso).getTime() - now;

  for (const [unit, size] of UNITS) {
    if (Math.abs(elapsed) >= size) {
      return relative.format(Math.round(elapsed / size), unit);
    }
  }

  return "just now";
}

const day = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

/** Writes a YYYY-MM-DD day in words; days are UTC, so it never shifts by time zone. */
export function calendarDay(date: string): string {
  return day.format(new Date(`${date}T00:00:00Z`));
}

/** Today in UTC as YYYY-MM-DD, the day end dates are compared with. */
export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
