/**
 * api/reminders/_tz.js — Timezone-aware UTC timestamp helper for meeting reminders.
 * Defaults to 'Asia/Kolkata' for backward compatibility with existing meetings.
 */

export const DEFAULT_MEETING_TIMEZONE = 'Asia/Kolkata';

export function getSafeMeetingTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return DEFAULT_MEETING_TIMEZONE;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }).format(new Date());
    return tz.trim();
  } catch {
    return DEFAULT_MEETING_TIMEZONE;
  }
}

/**
 * Converts a meeting's local date (YYYY-MM-DD) and startTime (HH:MM) in `timeZone`
 * into a UTC epoch millisecond timestamp, handling DST transitions accurately.
 */
export function computeMeetingStartUtcMs(dateStr, timeStr, timeZone = DEFAULT_MEETING_TIMEZONE) {
  const [y, mo, d] = String(dateStr || '').split('-').map(Number);
  const [h, m] = String(timeStr || '00:00').split(':').map(Number);
  if (!y || !mo || !d || Number.isNaN(h) || Number.isNaN(m)) return null;

  const safeTz = getSafeMeetingTimeZone(timeZone);
  const approxUtc = Date.UTC(y, mo - 1, d, h, m, 0);

  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });

  const parts = {};
  for (const p of fmt.formatToParts(new Date(approxUtc))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  const renderedHour = parts.hour === 24 ? 0 : parts.hour;
  const renderedUtc = Date.UTC(parts.year, parts.month - 1, parts.day, renderedHour, parts.minute, parts.second);
  const offsetMs = renderedUtc - approxUtc;

  return approxUtc - offsetMs;
}
