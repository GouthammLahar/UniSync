import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIcsContent, unfoldIcsLines, unescapeIcsText } from '../ics-parser.js';
import { computeMeetingStartUtcMs, getSafeMeetingTimeZone } from '../api/reminders/_tz.js';

test('unfoldIcsLines and unescapeIcsText handle RFC 5545 folded lines and escapes', () => {
  const raw = 'SUMMARY:CS101\\, Intro to \r\n Programming\\nLab\r\nLOCATION:Room 101\\; Block A';
  const unfolded = unfoldIcsLines(raw);
  assert.ok(unfolded.includes('SUMMARY:CS101\\, Intro to Programming\\nLab'));
  assert.equal(unescapeIcsText('CS101\\, Lab\\; A\\nSection 1'), 'CS101, Lab; A Section 1');
});

test('parseIcsContent parses UTC, TZID, RRULE, skips all-day events, and detects duplicates', () => {
  const sampleIcs = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'SUMMARY:Algorithms\\, Section A',
    'LOCATION:Hall 204',
    'DTSTART:20260105T040000Z',
    'DTEND:20260105T050000Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'SUMMARY:Algorithms\\, Section A',
    'LOCATION:Hall 204',
    'DTSTART:20260105T040000Z',
    'DTEND:20260105T050000Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'SUMMARY:Physics Lab',
    'DTSTART;TZID=America/New_York:20260106T090000',
    'DTEND;TZID=America/New_York:20260106T103000',
    'RRULE:FREQ=WEEKLY;BYDAY=TU,TH',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'SUMMARY:University Holiday',
    'DTSTART;VALUE=DATE:20260126',
    'DTEND;VALUE=DATE:20260127',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');

  const result = parseIcsContent(sampleIcs, { targetTimeZone: 'Asia/Kolkata' });

  // 1 UTC event (Monday 09:30-10:30 IST) + Physics Lab TU/TH in EST (19:30-21:00 IST)
  // and in EDT after US DST starts in March (18:30-20:00 IST) = 5 distinct weekly slots
  assert.equal(result.classes.length, 5);
  assert.ok(result.stats.duplicateCount >= 1);
  assert.equal(result.stats.skippedAllDayCount, 1);

  const algo = result.classes.find(c => c.subject === 'Algorithms, Section A');
  assert.ok(algo);
  assert.equal(algo.day, 'Monday');
  assert.equal(algo.startTime, '09:30');
  assert.equal(algo.endTime, '10:30');
  assert.equal(algo.room, 'Hall 204');

  const physTueWinter = result.classes.find(c => c.subject === 'Physics Lab' && c.day === 'Tuesday' && c.startTime === '19:30');
  const physTueSummer = result.classes.find(c => c.subject === 'Physics Lab' && c.day === 'Tuesday' && c.startTime === '18:30');
  assert.ok(physTueWinter);
  assert.equal(physTueWinter.endTime, '21:00');
  assert.ok(physTueSummer);
  assert.equal(physTueSummer.endTime, '20:00');
});

test('parseIcsContent rejects malformed or all-day-only .ics files with actionable errors', () => {
  assert.throws(() => parseIcsContent('NOT A CALENDAR'), /Invalid or empty iCalendar/);

  const allDayOnly = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'SUMMARY:All Day',
    'DTSTART;VALUE=DATE:20260126',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\n');
  assert.throws(() => parseIcsContent(allDayOnly), /Only all-day events/);
});

test('computeMeetingStartUtcMs handles IST default, DST transitions, and invalid timezones', () => {
  assert.equal(getSafeMeetingTimeZone('Invalid/Zone'), 'Asia/Kolkata');

  // 2026-01-10 10:00 IST == 04:30 UTC
  const istMs = computeMeetingStartUtcMs('2026-01-10', '10:00');
  assert.equal(new Date(istMs).toISOString(), '2026-01-10T04:30:00.000Z');

  // America/New_York winter (EST = UTC-5): 2026-01-10 10:00 == 15:00 UTC
  const estMs = computeMeetingStartUtcMs('2026-01-10', '10:00', 'America/New_York');
  assert.equal(new Date(estMs).toISOString(), '2026-01-10T15:00:00.000Z');

  // America/New_York summer (EDT = UTC-4): 2026-07-10 10:00 == 14:00 UTC
  const edtMs = computeMeetingStartUtcMs('2026-07-10', '10:00', 'America/New_York');
  assert.equal(new Date(edtMs).toISOString(), '2026-07-10T14:00:00.000Z');
});

test('parseIcsContent expands RRULE COUNT, UNTIL, INTERVAL, EXDATE, week-crossing BYDAY, and DST transitions', () => {
  // 2026-03-06 is Friday in America/New_York (EST UTC-5); DST starts 2026-03-08 (EDT UTC-4)
  // FR,MO crosses week boundary; INTERVAL=2 skips a week; EXDATE excludes 2026-03-09
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'SUMMARY:Distributed Systems',
    'LOCATION:Room 301',
    'DTSTART;TZID=America/New_York:20260306T100000',
    'DTEND;TZID=America/New_York:20260306T110000',
    'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=FR,MO;COUNT=4',
    'EXDATE;TZID=America/New_York:20260316T100000',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'SUMMARY:Monthly Seminar',
    'DTSTART:20260115T090000Z',
    'DTEND:20260115T100000Z',
    'RRULE:FREQ=MONTHLY;COUNT=3',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');

  const res = parseIcsContent(ics, { targetTimeZone: 'America/New_York' });
  assert.equal(res.stats.excludedCount, 1);
  assert.ok(res.stats.warnings.some(w => w.includes('FREQ=MONTHLY')));

  const dsClasses = res.classes.filter(c => c.subject === 'Distributed Systems');
  // Friday 10:00-11:00 and Monday 10:00-11:00 (after DST still 10:00-11:00 local)
  assert.ok(dsClasses.some(c => c.day === 'Friday' && c.startTime === '10:00' && c.endTime === '11:00'));
  assert.ok(dsClasses.some(c => c.day === 'Monday' && c.startTime === '10:00' && c.endTime === '11:00'));
});

test('parseIcsContent bounds unbounded RRULE expansion via UNTIL and max horizon', () => {
  const unbounded = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'SUMMARY:Forever Class',
    'DTSTART:20260105T090000Z',
    'DTEND:20260105T100000Z',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\n');

  const res = parseIcsContent(unbounded, { targetTimeZone: 'UTC' });
  assert.ok(res.stats.expandedOccurrences > 5 && res.stats.expandedOccurrences <= 200);
  assert.equal(res.classes.length, 5);
});
