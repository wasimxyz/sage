import { addDays } from "date-fns/addDays";
import { secondsInMonth } from "date-fns/constants";
import { differenceInCalendarDays } from "date-fns/differenceInCalendarDays";
import { differenceInCalendarMonths } from "date-fns/differenceInCalendarMonths";
import { differenceInCalendarWeeks } from "date-fns/differenceInCalendarWeeks";
import { differenceInMonths } from "date-fns/differenceInMonths";
import { differenceInSeconds } from "date-fns/differenceInSeconds";
import { differenceInYears } from "date-fns/differenceInYears";
import { format } from "date-fns/format";
import { intlFormat } from "date-fns/intlFormat";
import { intlFormatDistance } from "date-fns/intlFormatDistance";
import { isSameYear } from "date-fns/isSameYear";
import { isValid } from "date-fns/isValid";
import { parse } from "date-fns/parse";
import { startOfDay } from "date-fns/startOfDay";
import { startOfMonth } from "date-fns/startOfMonth";
import { startOfWeek } from "date-fns/startOfWeek";
import { startOfYear } from "date-fns/startOfYear";

const sunday = { weekStartsOn: 0 as const };

type EventAgeUnit = "month" | "week" | "year";

export function parseCalendarDate(value: string): Date | null {
  const date = parse(value.trim().slice(0, 10), "yyyy-MM-dd", new Date());
  return isValid(date) ? date : null;
}

export function calendarDateKey(date: Date): string {
  return format(date, "yyyy-MM-dd");
}

/** How long until the next local midnight, when "Today" turns into "Yesterday". */
export function msUntilNextDay(now: Date): number {
  return startOfDay(addDays(now, 1)).getTime() - now.getTime();
}

/**
 * The local calendar day of a UTC instant such as a chat's `updatedAt`, as
 * `yyyy-MM-dd`. A chat saved at 11pm belongs to that evening, not to the next
 * day in UTC. A value that is not a date comes back unchanged.
 */
export function localDateKey(instant: string): string {
  const date = new Date(instant);
  return Number.isNaN(date.getTime()) ? instant : calendarDateKey(date);
}

function eventAgeUnit(date: Date, now: Date): EventAgeUnit {
  if (Math.abs(differenceInSeconds(date, now)) < secondsInMonth) {
    return "week";
  }
  if (Math.abs(differenceInCalendarMonths(date, now)) < 12) {
    return "month";
  }
  return "year";
}

function eventAgeStart(date: Date, unit: EventAgeUnit): Date {
  if (unit === "week") {
    return startOfWeek(date, sunday);
  }
  if (unit === "month") {
    return startOfMonth(date);
  }
  return startOfYear(date);
}

function formatEventAgeTitle(
  start: Date,
  now: Date,
  unit: EventAgeUnit
): string {
  if (unit === "week" && differenceInCalendarWeeks(now, start, sunday) === 0) {
    return "This week";
  }
  const label = intlFormatDistance(start, now, {
    locale: "en",
    numeric: "always",
    unit,
  });
  return `${label.slice(0, 1).toUpperCase()}${label.slice(1)}`;
}

export function eventAgeGroup(
  value: string,
  now = new Date()
): { key: string; title: string } | null {
  const date = parseCalendarDate(value);
  if (!date) {
    return null;
  }
  const unit = eventAgeUnit(date, now);
  const start = eventAgeStart(date, unit);
  return {
    key: format(start, "yyyy-MM-dd"),
    title: formatEventAgeTitle(start, now, unit),
  };
}

export function formatEventAge(value: string, now = new Date()): string {
  return eventAgeGroup(value, now)?.title ?? value;
}

/**
 * A full date such as "Monday, November 30, 2026". A place too narrow for the
 * weekday passes `{ weekday: false }`.
 */
export function formatEntryDate(
  value: string,
  { weekday = true }: { weekday?: boolean } = {}
): string {
  const date = parseCalendarDate(value);
  if (!date) {
    return value;
  }
  return intlFormat(date, {
    day: "numeric",
    month: "long",
    weekday: weekday ? "long" : undefined,
    year: "numeric",
  });
}

/** Today's date over the new chat's greeting, such as "Monday, November 23". */
export function formatTodayHeading(now = new Date()): string {
  return intlFormat(
    now,
    {
      day: "numeric",
      month: "long",
      weekday: "long",
    },
    { locale: "en" }
  );
}

function ago(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

/**
 * The heading over a group of sidebar rows. The last week reads by day: Today,
 * Yesterday, or 3 days ago. Older days read by week up to a month, such as
 * 2 weeks ago, then by month up to a year, such as 3 months ago, then by
 * year, such as 2 years ago. Weeks, months, and years count back from today.
 * A day after today reads short, such as "Nov 8", with the year when it is
 * not the year of `now`.
 */
export function formatSidebarAge(value: string, now = new Date()): string {
  const date = parseCalendarDate(value);
  if (!date) {
    return value;
  }
  const days = differenceInCalendarDays(now, date);
  if (days < 0) {
    return intlFormat(date, {
      day: "numeric",
      month: "short",
      year: isSameYear(date, now) ? undefined : "numeric",
    });
  }
  if (days === 0) {
    return "Today";
  }
  if (days === 1) {
    return "Yesterday";
  }
  if (days < 7) {
    return `${days} days ago`;
  }
  const today = startOfDay(now);
  const months = differenceInMonths(today, date);
  if (months < 1) {
    return ago(Math.floor(days / 7), "week");
  }
  if (months < 12) {
    return ago(months, "month");
  }
  return ago(differenceInYears(today, date), "year");
}

/**
 * A date for a row that has little room, such as "Sun, Sep 27". The year
 * follows when the date is not in the year of `now`.
 */
export function formatShortEntryDate(value: string, now = new Date()): string {
  const date = parseCalendarDate(value);
  if (!date) {
    return value;
  }
  return intlFormat(date, {
    day: "numeric",
    month: "short",
    weekday: "short",
    year: isSameYear(date, now) ? undefined : "numeric",
  });
}
