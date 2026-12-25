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

  // 1 UTC event (Monday 09:30-10:30 IST) + 2 RRULE occurrences (TU, TH 19:30-21:00 IST)
  assert.equal(result.classes.length, 3);
  assert.equal(result.stats.duplicateCount, 1);
  assert.equal(result.stats.skippedAllDayCount, 1);

  const algo = result.classes.find(c => c.subject === 'Algorithms, Section A');
  assert.ok(algo);
  assert.equal(algo.day, 'Monday');
  assert.equal(algo.startTime, '09:30');
  assert.equal(algo.endTime, '10:30');
  assert.equal(algo.room, 'Hall 204');

  const physTue = result.classes.find(c => c.subject === 'Physics Lab' && c.day === 'Tuesday');
  assert.ok(physTue);
  assert.equal(physTue.startTime, '19:30');
  assert.equal(physTue.endTime, '21:00');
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
