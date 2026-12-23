"use extension";
/**
 * Date Extension Methods
 *
 * All exported functions take `Date` as their first argument,
 * enabling method-call syntax: `d.addDays(7)`, `d.isWeekend()`, etc.
 *
 * Inspired by:
 * - date-fns (addDays, subDays, differenceInDays, format, isAfter, isBefore, startOfDay, etc.)
 * - Moment/Luxon (add, subtract, diff, startOf, endOf, isSame, isBetween)
 * - Kotlin (java.time: plusDays, minusDays, atStartOfDay, until, isAfter, isBefore)
 * - Scala (java.time wrappers)
 * - Ruby (beginning_of_day, end_of_day, ago, since, strftime)
 * - Most-requested JS/TS: relative time, format, add/subtract, diff, start/end of period
 */

/** `new Date(...)` with local fields, which reads the years 0-99 as 1900-1999. This doesn't. */
function localDate(year: number, month: number, day: number): Date {
  const result = new Date(2000, 0, 1);
  result.setFullYear(year, month, day);
  return result;
}

// ============================================================================
// Arithmetic
// ============================================================================

export function addMilliseconds(date: Date, ms: number): Date {
  return new Date(date.getTime() + ms);
}

export function addSeconds(date: Date, seconds: number): Date {
  return addMilliseconds(date, seconds * 1000);
}

export function addMinutes(date: Date, minutes: number): Date {
  return addMilliseconds(date, minutes * 60_000);
}

export function addHours(date: Date, hours: number): Date {
  return addMilliseconds(date, hours * 3_600_000);
}

export function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

export function addWeeks(date: Date, weeks: number): Date {
  return addDays(date, weeks * 7);
}

export function addMonths(date: Date, months: number): Date {
  const result = new Date(date);
  const day = result.getDate();
  result.setMonth(result.getMonth() + months);
  if (result.getDate() !== day) result.setDate(0);
  return result;
}

export function addYears(date: Date, years: number): Date {
  return addMonths(date, years * 12);
}

// ============================================================================
// Difference
// ============================================================================

// Two rules. Milliseconds to weeks are elapsed time, `a - b`, with a fraction: a
// day is always 24 hours, so two midnights around a clock change are not a whole
// number of days apart. Months and years count the calendar months and years
// between the two local dates and ignore the rest: 31 Jan to 1 Feb is 1 month.

export function diffInMilliseconds(a: Date, b: Date): number {
  return a.getTime() - b.getTime();
}

export function diffInSeconds(a: Date, b: Date): number {
  return diffInMilliseconds(a, b) / 1000;
}

export function diffInMinutes(a: Date, b: Date): number {
  return diffInMilliseconds(a, b) / 60_000;
}

export function diffInHours(a: Date, b: Date): number {
  return diffInMilliseconds(a, b) / 3_600_000;
}

export function diffInDays(a: Date, b: Date): number {
  return diffInMilliseconds(a, b) / 86_400_000;
}

export function diffInWeeks(a: Date, b: Date): number {
  return diffInDays(a, b) / 7;
}

export function diffInMonths(a: Date, b: Date): number {
  return (a.getFullYear() - b.getFullYear()) * 12 + (a.getMonth() - b.getMonth());
}

export function diffInYears(a: Date, b: Date): number {
  return a.getFullYear() - b.getFullYear();
}

// ============================================================================
// Start/End of Period (date-fns/Moment startOf/endOf)
// ============================================================================

export function startOfDay(date: Date): Date {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
}

export function endOfDay(date: Date): Date {
  const result = new Date(date);
  result.setHours(23, 59, 59, 999);
  return result;
}

export function startOfWeek(date: Date, weekStartsOn: number = 0): Date {
  const result = new Date(date);
  const day = result.getDay();
  const diff = (day < weekStartsOn ? 7 : 0) + day - weekStartsOn;
  result.setDate(result.getDate() - diff);
  result.setHours(0, 0, 0, 0);
  return result;
}

export function startOfMonth(date: Date): Date {
  return localDate(date.getFullYear(), date.getMonth(), 1);
}

export function endOfMonth(date: Date): Date {
  return endOfDay(localDate(date.getFullYear(), date.getMonth() + 1, 0));
}

export function startOfYear(date: Date): Date {
  return localDate(date.getFullYear(), 0, 1);
}

export function endOfYear(date: Date): Date {
  return endOfDay(localDate(date.getFullYear(), 11, 31));
}

// ============================================================================
// Comparison & Predicates
// ============================================================================

export function isAfter(date: Date, other: Date): boolean {
  return date.getTime() > other.getTime();
}

export function isBefore(date: Date, other: Date): boolean {
  return date.getTime() < other.getTime();
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function isSameMonth(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

export function isSameYear(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear();
}

export function isBetweenDates(date: Date, start: Date, end: Date): boolean {
  const t = date.getTime();
  return t >= start.getTime() && t <= end.getTime();
}

export function isToday(date: Date): boolean {
  return isSameDay(date, new Date());
}

export function isYesterday(date: Date): boolean {
  return isSameDay(date, addDays(new Date(), -1));
}

export function isTomorrow(date: Date): boolean {
  return isSameDay(date, addDays(new Date(), 1));
}

export function isWeekend(date: Date): boolean {
  const day = date.getDay();
  return day === 0 || day === 6;
}

export function isWeekday(date: Date): boolean {
  const day = date.getDay();
  return day >= 1 && day <= 5;
}

export function isLeapYear(date: Date): boolean {
  const year = date.getFullYear();
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

// ============================================================================
// Formatting
// ============================================================================

const isInvalid = (date: Date): boolean => Number.isNaN(date.getTime());

/** What `String(date)` gives for one. The formatters below return it too. */
const INVALID = "Invalid Date";

/** `3 hours ago`, `1 day from now`. */
export function formatRelative(date: Date, now: Date = new Date()): string {
  if (isInvalid(date) || isInvalid(now)) return INVALID;
  const diffMs = now.getTime() - date.getTime();
  const absDiff = Math.abs(diffMs);
  const future = diffMs < 0;
  const suffix = future ? "from now" : "ago";
  const count = (unit: string, ms: number): string => {
    const n = Math.floor(absDiff / ms);
    return `${n} ${unit}${n === 1 ? "" : "s"} ${suffix}`;
  };

  if (absDiff < 1000) return "just now";
  if (absDiff < 60_000) return count("second", 1000);
  if (absDiff < 3_600_000) return count("minute", 60_000);
  if (absDiff < 86_400_000) return count("hour", 3_600_000);
  if (absDiff < 2_592_000_000) return count("day", 86_400_000);
  if (absDiff < 31_536_000_000) return count("month", 2_592_000_000);
  return count("year", 31_536_000_000);
}

export function formatISO(date: Date): string {
  if (isInvalid(date)) return INVALID;
  return date.toISOString();
}

// Formatting and calendar queries below use LOCAL time throughout, like the
// rest of this module (startOfDay, startOfYear, daysInMonth, ...). Use
// `date.toISOString()` for a UTC timestamp.

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** Local calendar date as `YYYY-MM-DD`. */
export function formatDate(date: Date): string {
  if (isInvalid(date)) return INVALID;
  const y = date.getFullYear();
  const year = y < 0 ? "-" + String(-y).padStart(4, "0") : String(y).padStart(4, "0");
  return `${year}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Local time of day as `HH:MM:SS`. */
export function formatTime(date: Date): string {
  if (isInvalid(date)) return INVALID;
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** Local date and time as `YYYY-MM-DD HH:MM:SS`. */
export function formatDateTime(date: Date): string {
  if (isInvalid(date)) return INVALID;
  return `${formatDate(date)} ${formatTime(date)}`;
}

/** Whole local calendar days since 1 Jan of the same year (DST-safe: counts dates, not milliseconds). */
function calendarDaysIntoYear(date: Date): number {
  // setUTCFullYear, not Date.UTC: Date.UTC maps years 0-99 to 1900-1999.
  const utc = (y: number, m: number, d: number): number => {
    const t = new Date(0);
    t.setUTCFullYear(y, m, d);
    return t.getTime();
  };
  const y = date.getFullYear();
  return Math.round((utc(y, date.getMonth(), date.getDate()) - utc(y, 0, 1)) / 86_400_000);
}

/** 1-based day of the year in local time (1 Jan = 1). */
export function dayOfYear(date: Date): number {
  return calendarDaysIntoYear(date) + 1;
}

/** Week of the year in local time; weeks start on Sunday and week 1 contains 1 Jan. */
export function weekOfYear(date: Date): number {
  const start = startOfYear(date);
  return Math.floor((calendarDaysIntoYear(date) + start.getDay()) / 7) + 1;
}

export function daysInMonth(date: Date): number {
  return localDate(date.getFullYear(), date.getMonth() + 1, 0).getDate();
}

export function daysInYear(date: Date): number {
  return isLeapYear(date) ? 366 : 365;
}

export function quarter(date: Date): number {
  return Math.floor(date.getMonth() / 3) + 1;
}

// ============================================================================
// Clamp & Range
// ============================================================================

export function clampDate(date: Date, min: Date, max: Date): Date {
  const t = date.getTime();
  if (t < min.getTime()) return new Date(min);
  if (t > max.getTime()) return new Date(max);
  return new Date(date);
}

export function minDate(...dates: Date[]): Date {
  return new Date(Math.min(...dates.map((d) => d.getTime())));
}

export function maxDate(...dates: Date[]): Date {
  return new Date(Math.max(...dates.map((d) => d.getTime())));
}

export function eachDay(start: Date, end: Date): Date[] {
  const result: Date[] = [];
  let current = startOfDay(start);
  const last = startOfDay(end);
  while (current <= last) {
    result.push(new Date(current));
    // Where a clock change skips midnight the day starts at 01:00, and addDays
    // would keep that time for the days after it.
    current = startOfDay(addDays(current, 1));
  }
  return result;
}

// ============================================================================
// Aggregate
// ============================================================================

export const DateExt = {
  addMilliseconds,
  addSeconds,
  addMinutes,
  addHours,
  addDays,
  addWeeks,
  addMonths,
  addYears,
  diffInMilliseconds,
  diffInSeconds,
  diffInMinutes,
  diffInHours,
  diffInDays,
  diffInWeeks,
  diffInMonths,
  diffInYears,
  startOfDay,
  endOfDay,
  startOfWeek,
  startOfMonth,
  endOfMonth,
  startOfYear,
  endOfYear,
  isAfter,
  isBefore,
  isSameDay,
  isSameMonth,
  isSameYear,
  isBetweenDates,
  isToday,
  isYesterday,
  isTomorrow,
  isWeekend,
  isWeekday,
  isLeapYear,
  formatRelative,
  formatISO,
  formatDate,
  formatTime,
  formatDateTime,
  dayOfYear,
  weekOfYear,
  daysInMonth,
  daysInYear,
  quarter,
  clampDate,
  min: minDate,
  max: maxDate,
  eachDay,
} as const;
