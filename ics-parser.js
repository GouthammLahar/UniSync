/**
 * ics-parser.js — Universal iCalendar (.ics) Timetable Adapter
 * Pure client-side RFC 5545 VEVENT parser with zero external dependencies.
 * Lazy-loaded via institution-config.js only when a .ics file is imported.
 *
 * Recurrence expansion limits (documented & bounded):
 *  - Horizon: 16 weeks (112 days) from DTSTART
 *  - Max occurrences per VEVENT: 200
 *  - Max total expanded occurrences per file: 500
 */

export const MAX_EXPANSION_WEEKS = 16;
export const MAX_OCCURRENCES_PER_EVENT = 200;
export const MAX_TOTAL_OCCURRENCES = 500;

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const RRULE_DAY_TO_JS = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6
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
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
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
    minutes: hourNum * 60 + Number(parts.minute),
    dateKey: `${parts.year}${parts.month}${parts.day}`
  };
}

/**
 * Parses DTSTART / DTEND / UNTIL / EXDATE property value + params into:
 * { isAllDay, utcMs, year, month, day, hour, minute, second, sourceTz, isUtc, localDay, localTime, localMinutes, dateKey }
 * or null if invalid.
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
      utcMs: dt.getTime(),
      year: y,
      month: m,
      day: d,
      hour: 0,
      minute: 0,
      second: 0,
      sourceTz: '',
      isUtc: true,
      localDay: DAY_NAMES[dt.getUTCDay()],
      localTime: '00:00',
      localMinutes: 0,
      dateKey: `${dateOnlyMatch[1]}${dateOnlyMatch[2]}${dateOnlyMatch[3]}`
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
      year,
      month,
      day,
      hour,
      minute,
      second,
      sourceTz: 'UTC',
      isUtc: true,
      localDay: local.day,
      localTime: local.time,
      localMinutes: local.minutes,
      dateKey: local.dateKey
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
      year,
      month,
      day,
      hour,
      minute,
      second,
      sourceTz,
      isUtc: false,
      localDay: local.day,
      localTime: local.time,
      localMinutes: local.minutes,
      dateKey: local.dateKey
    };
  }

  // Floating local time (no Z, no recognized TZID) — treat wall-clock as targetTimeZone
  const dt = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return {
    isAllDay: false,
    utcMs: dt.getTime(),
    year,
    month,
    day,
    hour,
    minute,
    second,
    sourceTz: '',
    isUtc: false,
    localDay: DAY_NAMES[dt.getUTCDay()],
    localTime: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    localMinutes: hour * 60 + minute,
    dateKey: `${dtMatch[1]}${dtMatch[2]}${dtMatch[3]}`
  };
}

function parseRrule(rruleStr) {
  const parts = String(rruleStr || '').split(';');
  const rule = {};
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const k = part.slice(0, eqIdx).trim().toUpperCase();
    const v = part.slice(eqIdx + 1).trim();
    rule[k] = v;
  }
  return rule;
}

function buildExdateSet(exdateEntries, targetTimeZone) {
  const excludedUtcMs = new Set();
  const excludedDateKeys = new Set();

  for (const item of exdateEntries || []) {
    const rawValues = String(item.value || '').split(',');
    for (const raw of rawValues) {
      const parsed = parseIcsDateTime(raw.trim(), item.params || '', targetTimeZone);
      if (!parsed) continue;
      if (parsed.isAllDay) {
        excludedDateKeys.add(parsed.dateKey);
      } else {
        excludedUtcMs.add(parsed.utcMs);
        excludedDateKeys.add(parsed.dateKey);
      }
    }
  }

  return { excludedUtcMs, excludedDateKeys };
}

function computeOccurrenceSlot(occYear, occMonth, occDay, start, durationMins, targetTimeZone) {
  let occUtcMs;
  if (start.isUtc) {
    occUtcMs = Date.UTC(occYear, occMonth - 1, occDay, start.hour, start.minute, start.second);
  } else if (start.sourceTz) {
    occUtcMs = zonedPartsToUtcMs(occYear, occMonth, occDay, start.hour, start.minute, start.second, start.sourceTz);
  } else {
    occUtcMs = Date.UTC(occYear, occMonth - 1, occDay, start.hour, start.minute, start.second);
  }

  if (start.sourceTz || start.isUtc) {
    const localStart = formatUtcMsInTimeZone(occUtcMs, targetTimeZone);
    const localEnd = formatUtcMsInTimeZone(occUtcMs + durationMins * 60000, targetTimeZone);
    return {
      utcMs: occUtcMs,
      dateKey: localStart.dateKey,
      day: localStart.day,
      startTime: localStart.time,
      endTime: localEnd.minutes > localStart.minutes ? localEnd.time : '23:59'
    };
  }

  const dt = new Date(occUtcMs);
  const endMins = Math.min(23 * 60 + 59, start.localMinutes + durationMins);
  const eh = String(Math.floor(endMins / 60)).padStart(2, '0');
  const em = String(endMins % 60).padStart(2, '0');
  return {
    utcMs: occUtcMs,
    dateKey: `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, '0')}${String(dt.getUTCDate()).padStart(2, '0')}`,
    day: DAY_NAMES[dt.getUTCDay()],
    startTime: start.localTime,
    endTime: `${eh}:${em}`
  };
}

function expandEventOccurrences(ev, start, durationMins, targetTimeZone, warnings) {
  const { excludedUtcMs, excludedDateKeys } = buildExdateSet(ev.EXDATE, targetTimeZone);
  const subject = unescapeIcsText(ev.SUMMARY?.value || 'Calendar Event').slice(0, 120) || 'Calendar Event';

  if (!ev.RRULE) {
    if (excludedUtcMs.has(start.utcMs) || excludedDateKeys.has(start.dateKey)) {
      return { slots: [], excludedCount: 1 };
    }
    const slot = computeOccurrenceSlot(start.year, start.month, start.day, start, durationMins, targetTimeZone);
    return { slots: [slot], excludedCount: 0 };
  }

  const rule = parseRrule(ev.RRULE.value);
  const freq = (rule.FREQ || '').toUpperCase();
  if (freq !== 'WEEKLY') {
    warnings.push(`"${subject}": Recurrence FREQ=${freq || 'UNKNOWN'} is not supported for multi-week expansion; imported initial occurrence only.`);
    if (excludedUtcMs.has(start.utcMs) || excludedDateKeys.has(start.dateKey)) {
      return { slots: [], excludedCount: 1 };
    }
    const slot = computeOccurrenceSlot(start.year, start.month, start.day, start, durationMins, targetTimeZone);
    return { slots: [slot], excludedCount: 0 };
  }

  const interval = Math.max(1, parseInt(rule.INTERVAL || '1', 10) || 1);
  const maxCount = rule.COUNT
    ? Math.min(MAX_OCCURRENCES_PER_EVENT, Math.max(1, parseInt(rule.COUNT, 10) || 1))
    : MAX_OCCURRENCES_PER_EVENT;

  const horizonMs = start.utcMs + MAX_EXPANSION_WEEKS * 7 * 24 * 60 * 60 * 1000;
  let untilMs = horizonMs;
  if (rule.UNTIL) {
    const parsedUntil = parseIcsDateTime(rule.UNTIL, '', targetTimeZone);
    if (parsedUntil) {
      // Include the full UNTIL date if DATE-only
      const endOfUntil = parsedUntil.isAllDay ? parsedUntil.utcMs + (24 * 60 * 60 * 1000 - 1) : parsedUntil.utcMs;
      untilMs = Math.min(horizonMs, endOfUntil);
    } else {
      warnings.push(`"${subject}": Invalid RRULE UNTIL value "${rule.UNTIL}"; bounded to ${MAX_EXPANSION_WEEKS} weeks.`);
    }
  }

  const byDayTokens = rule.BYDAY
    ? rule.BYDAY.split(',').map(t => t.replace(/[^A-Z]/gi, '').toUpperCase()).filter(t => RRULE_DAY_TO_JS[t] !== undefined)
    : [];

  const startWallDate = new Date(Date.UTC(start.year, start.month - 1, start.day));
  const startDow = startWallDate.getUTCDay();
  const targetDows = byDayTokens.length > 0
    ? Array.from(new Set(byDayTokens.map(t => RRULE_DAY_TO_JS[t]))).sort((a, b) => a - b)
    : [startDow];

  // Anchor to Sunday of DTSTART's week so BYDAY sets crossing week boundaries iterate cleanly
  const weekStartDate = new Date(Date.UTC(start.year, start.month - 1, start.day - startDow));

  const slots = [];
  let generated = 0;
  let excludedCount = 0;
  const maxWeekIterations = Math.ceil(MAX_EXPANSION_WEEKS / interval) + 2;

  for (let w = 0; w < maxWeekIterations && generated < maxCount; w++) {
    for (const dow of targetDows) {
      const occDate = new Date(weekStartDate.getTime());
      occDate.setUTCDate(weekStartDate.getUTCDate() + w * interval * 7 + dow);

      const slot = computeOccurrenceSlot(
        occDate.getUTCFullYear(),
        occDate.getUTCMonth() + 1,
        occDate.getUTCDate(),
        start,
        durationMins,
        targetTimeZone
      );

      if (slot.utcMs < start.utcMs) continue;
      if (slot.utcMs > untilMs) {
        return { slots, excludedCount };
      }

      generated++;
      if (excludedUtcMs.has(slot.utcMs) || excludedDateKeys.has(slot.dateKey)) {
        excludedCount++;
      } else {
        slots.push(slot);
      }

      if (generated >= maxCount) break;
    }
  }

  return { slots, excludedCount };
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
      current = { EXDATE: [] };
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

    if (propName === 'EXDATE') {
      current.EXDATE.push({ value: val, params: paramsStr });
    } else if (propName === 'DTSTART' || propName === 'DTEND' || propName === 'SUMMARY' || propName === 'LOCATION' || propName === 'RRULE' || propName === 'STATUS') {
      current[propName] = { value: val, params: paramsStr };
    }
  }

  if (events.length === 0) {
    throw new Error('No calendar events found in this .ics file.');
  }

  const classes = [];
  const schedule = {};
  const seen = new Set();
  const warnings = [];

  let duplicateCount = 0;
  let skippedAllDayCount = 0;
  let invalidCount = 0;
  let excludedCount = 0;
  let expandedOccurrences = 0;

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
    let durationMins = 60;
    if (end && !end.isAllDay && end.utcMs > start.utcMs) {
      const diff = Math.round((end.utcMs - start.utcMs) / 60000);
      if (diff > 0 && diff <= 12 * 60) {
        durationMins = diff;
      }
    }

    const subject = unescapeIcsText(ev.SUMMARY?.value || 'Calendar Event').slice(0, 120) || 'Calendar Event';
    const room = unescapeIcsText(ev.LOCATION?.value || '').slice(0, 120);

    const expanded = expandEventOccurrences(ev, start, durationMins, targetTimeZone, warnings);
    excludedCount += expanded.excludedCount;

    for (const occ of expanded.slots) {
      if (expandedOccurrences >= MAX_TOTAL_OCCURRENCES) {
        warnings.push(`Expansion capped at ${MAX_TOTAL_OCCURRENCES} occurrences to keep your timetable fast.`);
        break;
      }
      expandedOccurrences++;

      const dedupKey = `${occ.day}|${occ.startTime}|${occ.endTime}|${subject.toLowerCase()}`;
      if (seen.has(dedupKey)) {
        duplicateCount++;
        continue;
      }
      seen.add(dedupKey);

      const slotKey = `${occ.startTime} - ${occ.endTime}`;
      classes.push({
        day: occ.day,
        startTime: occ.startTime,
        endTime: occ.endTime,
        room,
        type: 'L',
        typeLabel: 'Lecture',
        subject,
        batch: '',
        isMakeup: false
      });

      if (!schedule[occ.day]) schedule[occ.day] = {};
      const finalSlotKey = schedule[occ.day][slotKey] ? `${slotKey}|${classes.length}` : slotKey;
      schedule[occ.day][finalSlotKey] = {
        status: 'busy',
        subject,
        room,
        type: 'L',
        typeLabel: 'Lecture',
        batch: '',
        startTime: occ.startTime,
        endTime: occ.endTime,
        isMakeup: false
      };
    }

    if (expandedOccurrences >= MAX_TOTAL_OCCURRENCES) break;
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
      expandedOccurrences,
      duplicateCount,
      skippedAllDayCount,
      excludedCount,
      invalidCount,
      warnings: Array.from(new Set(warnings))
    }
  };
}

export async function parseIcsFile(file, options = {}) {
  const text = await file.text();
  return parseIcsContent(text, options);
}
