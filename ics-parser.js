/**
 * ics-parser.js — Universal iCalendar (.ics) Timetable Adapter
 * Pure client-side RFC 5545 VEVENT parser with zero external dependencies.
 * Lazy-loaded via institution-config.js only when a .ics file is imported.
 */

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const RRULE_DAY_MAP = {
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
  SU: 'Sunday'
};

export function unfoldIcsLines(rawText) {
  return String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '');
}

export function unescapeIcsText(str) {
  return String(str || '')
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function getSafeTargetTimeZone(targetTz) {
  try {
    const tz = targetTz || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return 'Asia/Kolkata';
  }
}

function isValidTimeZone(tz) {
  if (!tz) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * Computes UTC epoch ms for wall-clock components in a given IANA timezone,
 * handling DST transitions cleanly.
 */
function zonedPartsToUtcMs(year, month, day, hour, minute, second, timeZone) {
  const approxUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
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
  const h = parts.hour === 24 ? 0 : parts.hour;
  const renderedUtc = Date.UTC(parts.year, parts.month - 1, parts.day, h, parts.minute, parts.second);
  const offsetMs = renderedUtc - approxUtc;
  return approxUtc - offsetMs;
}

function formatUtcMsInTimeZone(utcMs, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const parts = {};
  for (const p of fmt.formatToParts(new Date(utcMs))) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const hourNum = Number(parts.hour) === 24 ? 0 : Number(parts.hour);
  const timeStr = `${String(hourNum).padStart(2, '0')}:${String(Number(parts.minute)).padStart(2, '0')}`;
  return {
    day: parts.weekday,
    time: timeStr,
    minutes: hourNum * 60 + Number(parts.minute)
  };
}

/**
 * Parses DTSTART / DTEND property value + params into:
 * { isAllDay, utcMs, localDay, localTime, localMinutes } or null if invalid.
 */
export function parseIcsDateTime(rawValue, paramsStr = '', targetTimeZone = 'Asia/Kolkata') {
  const val = String(rawValue || '').trim();
  const upperParams = String(paramsStr || '').toUpperCase();

  // All-day event: VALUE=DATE or 8-digit YYYYMMDD
  const dateOnlyMatch = val.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (upperParams.includes('VALUE=DATE') || dateOnlyMatch) {
    if (!dateOnlyMatch) return null;
    const y = Number(dateOnlyMatch[1]);
    const m = Number(dateOnlyMatch[2]);
    const d = Number(dateOnlyMatch[3]);
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return {
      isAllDay: true,
      localDay: DAY_NAMES[dt.getUTCDay()],
      localTime: '00:00',
      localMinutes: 0
    };
  }

  const dtMatch = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i);
  if (!dtMatch) return null;

  const year = Number(dtMatch[1]);
  const month = Number(dtMatch[2]);
  const day = Number(dtMatch[3]);
  const hour = Number(dtMatch[4]);
  const minute = Number(dtMatch[5]);
  const second = Number(dtMatch[6] || '0');
  const isUtc = Boolean(dtMatch[7]);

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  const safeTargetTz = getSafeTargetTimeZone(targetTimeZone);

  if (isUtc) {
    const utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
    const local = formatUtcMsInTimeZone(utcMs, safeTargetTz);
    return {
      isAllDay: false,
      utcMs,
      localDay: local.day,
      localTime: local.time,
      localMinutes: local.minutes
    };
  }

  const tzidMatch = String(paramsStr || '').match(/TZID=([^;:]+)/i);
  const sourceTz = tzidMatch ? tzidMatch[1].replace(/^"|"$/g, '').trim() : '';

  if (sourceTz && isValidTimeZone(sourceTz)) {
    const utcMs = zonedPartsToUtcMs(year, month, day, hour, minute, second, sourceTz);
    const local = formatUtcMsInTimeZone(utcMs, safeTargetTz);
    return {
      isAllDay: false,
      utcMs,
      localDay: local.day,
      localTime: local.time,
      localMinutes: local.minutes
    };
  }

  // Floating local time (no Z, no recognized TZID) — keep wall-clock day/time directly
  const dt = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return {
    isAllDay: false,
    utcMs: dt.getTime(),
    localDay: DAY_NAMES[dt.getUTCDay()],
    localTime: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    localMinutes: hour * 60 + minute
  };
}

function extractDaysFromRrule(rruleValue, fallbackDay) {
  const str = String(rruleValue || '').toUpperCase();
  const byDayMatch = str.match(/BYDAY=([^;]+)/);
  if (byDayMatch) {
    const days = byDayMatch[1]
      .split(',')
      .map(tok => RRULE_DAY_MAP[tok.replace(/[^A-Z]/g, '')])
      .filter(Boolean);
    if (days.length > 0) return Array.from(new Set(days)).slice(0, 7);
  }
  return [fallbackDay];
}

/**
 * Parses raw iCalendar (.ics) text into UniSync's { classes, schedule, stats } format.
 */
export function parseIcsContent(rawText, options = {}) {
  const text = unfoldIcsLines(rawText);
  if (!text.includes('BEGIN:VCALENDAR') || !text.includes('BEGIN:VEVENT')) {
    throw new Error('Invalid or empty iCalendar (.ics) file. No VEVENT entries were found.');
  }

  const targetTimeZone = getSafeTargetTimeZone(options.targetTimeZone);
  const lines = text.split('\n');

  const events = [];
  let current = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed === 'BEGIN:VEVENT') {
      current = {};
      continue;
    }
    if (trimmed === 'END:VEVENT') {
      if (current) events.push(current);
      current = null;
      continue;
    }
    if (!current) continue;

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;

    const left = trimmed.slice(0, colonIdx);
    const val = trimmed.slice(colonIdx + 1);
    const semiIdx = left.indexOf(';');
    const propName = (semiIdx >= 0 ? left.slice(0, semiIdx) : left).toUpperCase();
    const paramsStr = semiIdx >= 0 ? left.slice(semiIdx + 1) : '';

    if (propName === 'DTSTART' || propName === 'DTEND' || propName === 'SUMMARY' || propName === 'LOCATION' || propName === 'RRULE' || propName === 'STATUS') {
      current[propName] = { value: val, params: paramsStr };
    }
  }

  if (events.length === 0) {
    throw new Error('No calendar events found in this .ics file.');
  }

  const classes = [];
  const schedule = {};
  const seen = new Set();

  let duplicateCount = 0;
  let skippedAllDayCount = 0;
  let invalidCount = 0;

  for (const ev of events) {
    if (ev.STATUS?.value?.toUpperCase() === 'CANCELLED') continue;
    if (!ev.DTSTART) {
      invalidCount++;
      continue;
    }

    const start = parseIcsDateTime(ev.DTSTART.value, ev.DTSTART.params, targetTimeZone);
    if (!start) {
      invalidCount++;
      continue;
    }

    if (start.isAllDay) {
      skippedAllDayCount++;
      continue;
    }

    let end = ev.DTEND ? parseIcsDateTime(ev.DTEND.value, ev.DTEND.params, targetTimeZone) : null;
    if (!end || end.isAllDay || end.localMinutes <= start.localMinutes) {
      // Default 60-min duration if DTEND is missing or wraps past midnight
      const fallbackEndMins = Math.min(23 * 60 + 59, start.localMinutes + 60);
      if (fallbackEndMins <= start.localMinutes) {
        invalidCount++;
        continue;
      }
      const eh = String(Math.floor(fallbackEndMins / 60)).padStart(2, '0');
      const em = String(fallbackEndMins % 60).padStart(2, '0');
      end = { localTime: `${eh}:${em}`, localMinutes: fallbackEndMins };
    }

    const subject = unescapeIcsText(ev.SUMMARY?.value || 'Calendar Event').slice(0, 120) || 'Calendar Event';
    const room = unescapeIcsText(ev.LOCATION?.value || '').slice(0, 120);
    const days = ev.RRULE
      ? extractDaysFromRrule(ev.RRULE.value, start.localDay)
      : [start.localDay];

    for (const day of days) {
      const dedupKey = `${day}|${start.localTime}|${end.localTime}|${subject.toLowerCase()}`;
      if (seen.has(dedupKey)) {
        duplicateCount++;
        continue;
      }
      seen.add(dedupKey);

      const slotKey = `${start.localTime} - ${end.localTime}`;
      const entry = {
        day,
        startTime: start.localTime,
        endTime: end.localTime,
        room,
        type: 'L',
        typeLabel: 'Lecture',
        subject,
        batch: '',
        isMakeup: false
      };
      classes.push(entry);

      if (!schedule[day]) schedule[day] = {};
      const finalSlotKey = schedule[day][slotKey] ? `${slotKey}|${classes.length}` : slotKey;
      schedule[day][finalSlotKey] = {
        status: 'busy',
        subject,
        room,
        type: 'L',
        typeLabel: 'Lecture',
        batch: '',
        startTime: start.localTime,
        endTime: end.localTime,
        isMakeup: false
      };
    }
  }

  classes.sort((a, b) => {
    const dA = DAY_ORDER.indexOf(a.day);
    const dB = DAY_ORDER.indexOf(b.day);
    if (dA !== dB) return dA - dB;
    return a.startTime.localeCompare(b.startTime);
  });

  if (classes.length === 0) {
    if (skippedAllDayCount > 0) {
      throw new Error(`Only all-day events (${skippedAllDayCount}) were found. UniSync requires timed class/event slots.`);
    }
    throw new Error('No valid timed events could be parsed from this .ics file.');
  }

  return {
    studentId: '',
    classes,
    schedule,
    stats: {
      totalEvents: events.length,
      importedCount: classes.length,
      duplicateCount,
      skippedAllDayCount,
      invalidCount
    }
  };
}

export async function parseIcsFile(file, options = {}) {
  const text = await file.text();
  return parseIcsContent(text, options);
}
