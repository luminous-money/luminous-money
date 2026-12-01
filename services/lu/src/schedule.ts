/**
 * When a routine's schedule runs next: daily, weekly or monthly at a local time in its time
 * zone (the book's, or the person's when they made it), as UTC. Daylight saving moves the UTC
 * time, not the local one.
 */
import type { Schedule } from "./db.js";

/** How far `zone` is ahead of UTC at `at`, in milliseconds. */
function offset(zone: string, at: number): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(at))
      .map((p) => [p.type, Number(p.value)])
  );
  const local = Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day!,
    parts.hour!,
    parts.minute!,
    parts.second!
  );
  return local - Math.floor(at / 1000) * 1000;
}

/** A local date and time in `zone`, as a moment. */
function moment(zone: string, y: number, m: number, d: number, h: number, mi: number): number {
  const guess = Date.UTC(y, m, d, h, mi);
  const first = guess - offset(zone, guess);
  return guess - offset(zone, first);
}

/** The local calendar day of `at` in `zone`. */
function localDay(zone: string, at: number): { y: number; m: number; d: number; weekday: number } {
  const local = new Date(at + offset(zone, at));
  return {
    y: local.getUTCFullYear(),
    m: local.getUTCMonth(),
    d: local.getUTCDate(),
    weekday: local.getUTCDay(),
  };
}

export const validZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/** Why a schedule can't be used, or null. */
export function scheduleProblem(s: unknown): string | null {
  const schedule = s as Partial<Schedule> | null;
  if (!schedule || typeof schedule !== "object") return "a schedule is { every, at }";
  if (!["day", "week", "month"].includes(schedule.every as string))
    return "a schedule runs every day, week or month";
  if (typeof schedule.at !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.at))
    return "a schedule's time is HH:MM, 24-hour";
  if (
    schedule.every === "week" &&
    !(Number.isInteger(schedule.weekday) && schedule.weekday! >= 0 && schedule.weekday! <= 6)
  )
    return "a weekly schedule says its weekday, 0 Sunday … 6 Saturday";
  if (
    schedule.every === "month" &&
    !(Number.isInteger(schedule.day) && schedule.day! >= 1 && schedule.day! <= 28)
  )
    return "a monthly schedule says its day, 1 to 28";
  if (schedule.zone !== undefined && !validZone(schedule.zone))
    return "a schedule's time zone is an IANA one, like America/Chicago";
  return null;
}

/** The first time after `from` the schedule says, as an ISO string (UTC). */
export function nextRun(schedule: Schedule, from: Date): string {
  const zone = schedule.zone ?? "UTC";
  const [h, mi] = schedule.at.split(":").map(Number) as [number, number];
  const start = localDay(zone, from.getTime());
  for (let i = 0; i < 400; i++) {
    const day = new Date(Date.UTC(start.y, start.m, start.d + i));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth();
    const d = day.getUTCDate();
    if (schedule.every === "week" && day.getUTCDay() !== schedule.weekday) continue;
    if (schedule.every === "month" && d !== schedule.day) continue;
    const at = moment(zone, y, m, d, h, mi);
    if (at > from.getTime()) return new Date(at).toISOString();
  }
  throw new Error("no next run within a year");
}

/** Today in `zone`, YYYY-MM-DD. */
export function today(zone: string | null | undefined, at = new Date()): string {
  const d = localDay(zone && validZone(zone) ? zone : "UTC", at.getTime());
  return `${d.y}-${String(d.m + 1).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;
}
