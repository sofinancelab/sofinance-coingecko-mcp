import { NY_TIMEZONE } from "../constants.js";
import type { SessionId } from "../types.js";

export const SESSION_SCHEDULE = {
  timezone: NY_TIMEZONE,
  regular: "Mon–Fri 09:30–16:00 America/New_York",
  extended: "Mon–Fri 04:00–09:30 and 16:00–20:00 America/New_York",
  overnight_closed: "Weekday overnight 20:00–04:00 America/New_York",
  weekend_closed: "Sat–Sun America/New_York",
} as const;

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 Sunday … 6 Saturday */
  weekday: number;
}

const WEEKDAY: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function sessionLabel(session: SessionId): string {
  switch (session) {
    case "regular":
      return "NYSE regular session";
    case "extended":
      return "NYSE extended session";
    case "overnight_closed":
      return "NYSE weekday overnight close";
    case "weekend_closed":
      return "NYSE weekend close";
  }
}

export function zonedParts(date: Date, timeZone = NY_TIMEZONE): ZonedParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  let hour = Number(map.hour ?? "0");
  if (hour === 24) hour = 0;
  const weekdayName = map.weekday ?? "Sun";
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour,
    minute: Number(map.minute ?? "0"),
    second: Number(map.second ?? "0"),
    weekday: WEEKDAY[weekdayName] ?? 0,
  };
}

function tzOffsetMs(date: Date, timeZone: string): number {
  const z = zonedParts(date, timeZone);
  const asUtc = Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute, z.second);
  return asUtc - date.getTime();
}

/** Convert a New York wall-clock time to a UTC Date. */
export function nyLocalToUtc(year: number, month: number, day: number, hour: number, minute: number): Date {
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0);
  const first = wall - tzOffsetMs(new Date(wall), NY_TIMEZONE);
  const second = wall - tzOffsetMs(new Date(first), NY_TIMEZONE);
  return new Date(second);
}

export function classifySession(date: Date): SessionId {
  const z = zonedParts(date);
  if (z.weekday === 0 || z.weekday === 6) return "weekend_closed";
  const minutes = z.hour * 60 + z.minute;
  if (minutes >= 9 * 60 + 30 && minutes < 16 * 60) return "regular";
  if (minutes >= 4 * 60 && minutes < 20 * 60) return "extended";
  return "overnight_closed";
}

interface CalendarDay {
  year: number;
  month: number;
  day: number;
  weekday: number;
}

function addCalendarDays(day: CalendarDay, amount: number): CalendarDay {
  const shifted = new Date(Date.UTC(day.year, day.month - 1, day.day + amount));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
  };
}

const BOUNDARIES = [
  { hour: 4, minute: 0 },
  { hour: 9, minute: 30 },
  { hour: 16, minute: 0 },
  { hour: 20, minute: 0 },
] as const;

export interface SessionTransition {
  at: string;
  session: SessionId;
  label: string;
}

export function nextTransition(date: Date): SessionTransition {
  const current = classifySession(date);
  const startParts = zonedParts(date);
  const start: CalendarDay = {
    year: startParts.year,
    month: startParts.month,
    day: startParts.day,
    weekday: startParts.weekday,
  };
  for (let offset = 0; offset <= 4; offset += 1) {
    const day = addCalendarDays(start, offset);
    if (day.weekday === 0 || day.weekday === 6) continue;
    for (const boundary of BOUNDARIES) {
      const at = nyLocalToUtc(day.year, day.month, day.day, boundary.hour, boundary.minute);
      if (at.getTime() <= date.getTime()) continue;
      const session = classifySession(at);
      if (session === current) continue;
      return { at: at.toISOString(), session, label: sessionLabel(session) };
    }
  }
  throw new Error("No upcoming session boundary");
}

export interface SessionSnapshot {
  timezone: typeof NY_TIMEZONE;
  at: string;
  session: SessionId;
  label: string;
  schedule: typeof SESSION_SCHEDULE;
  nextTransition: SessionTransition;
  holidayNote: string;
}

export function sessionSnapshot(date: Date): SessionSnapshot {
  const session = classifySession(date);
  return {
    timezone: NY_TIMEZONE,
    at: date.toISOString(),
    session,
    label: sessionLabel(session),
    schedule: SESSION_SCHEDULE,
    nextTransition: nextTransition(date),
    holidayNote: "Exchange holidays are not split out; a weekday follows this clock.",
  };
}
