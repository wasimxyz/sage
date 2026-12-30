/** A length of time in the largest unit that fits: "850 ms", "4.0 s", or "1m 5s". */
export function formatTime(seconds: number): string {
  if (seconds < 1) {
    return `${Math.round(seconds * 1000)} ms`;
  }
  if (seconds < 60) {
    return `${seconds.toFixed(1)} s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return `${minutes}m ${remainder}s`;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) {
    return formatTime(seconds);
  }
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes}m`;
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
    year: "numeric",
  });
}

/** The month and day, such as "Dec 1". The day is the UTC day, like `formatDate`. */
export function formatDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

/** The month, day, and time, such as "Dec 1, 8:37 AM UTC". */
export function formatDayTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${date.toLocaleString("en-US", {
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    timeZone: "UTC",
  })} UTC`;
}

/** The month, day, and time without a zone, such as "Dec 1, 8:37 AM". The time is UTC, like `formatDayTime`. */
export function formatStamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString("en-US", {
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    timeZone: "UTC",
  });
}

export function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${date.toLocaleString("en-US", {
    day: "numeric",
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
    month: "short",
    timeZone: "UTC",
  })} UTC`;
}

export function formatClockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${date.toLocaleString("en-US", {
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
    timeZone: "UTC",
  })} UTC`;
}

const dash = "—";

/** A share from 0 to 1 as a percent with one decimal. It can pass 100%. */
export function formatRate(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

/** Counted failures per graded item, such as "0.09". An item can fail more than one check, so it can pass 1. */
export function formatPerItem(value: number): string {
  return value.toFixed(2);
}

/** Two of them to set side by side, with more decimals when two would print the same. */
export function formatPerItemPair(a: number, b: number): [string, string] {
  for (const digits of [2, 3]) {
    if (a.toFixed(digits) !== b.toFixed(digits)) {
      return [a.toFixed(digits), b.toFixed(digits)];
    }
  }
  return a === b
    ? [formatPerItem(a), formatPerItem(b)]
    : [a.toFixed(4), b.toFixed(4)];
}

/** The gap between two values as they print, so it always matches the numbers beside it. */
export function printedGap(a: number, b: number, digits = 2): string {
  return Math.abs(
    Number(a.toFixed(digits)) - Number(b.toFixed(digits))
  ).toFixed(digits);
}

/** A rubric score on the 0 to 1 scale. */
export function formatScore(score: number | null): string {
  return score === null ? dash : score.toFixed(2);
}

export function formatSpread(spread: number | null): string {
  return spread === null ? dash : `±${spread.toFixed(2)}`;
}

/** Milliseconds as seconds. */
export function formatMs(ms: number | null): string {
  return ms === null ? dash : formatTime(ms / 1000);
}

export function formatUsd(value: number | null): string {
  return value === null ? dash : `$${value.toFixed(2)}`;
}

export function formatHours(value: number | null): string {
  return value === null ? dash : `${value.toFixed(1)} h`;
}

export function formatMegabytes(value: number | null): string {
  return value === null ? dash : `${Math.round(value)} MB`;
}

export function passRate(passed: number, total: number): number {
  if (total === 0) {
    return 0;
  }
  return Math.round((passed / total) * 100);
}

export const failureTypeLabel: Record<string, string> = {
  call_failed: "Call failed",
  other: "Error",
  timeout: "Timed out",
  wrong_hit: "Wrong top hit",
};
