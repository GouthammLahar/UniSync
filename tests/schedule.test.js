import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normaliseTime,
  timeToMinutes,
  formatTime12,
  formatDuration,
  checkStudentBusy,
  findCommonFreeSlots
} from '../schedule-utils.js';

test('time normalisation and formatting', () => {
  assert.equal(normaliseTime('9:05'), '09:05');
  assert.equal(normaliseTime('1:40 PM'), '13:40');
  assert.equal(timeToMinutes('09:30'), 570);
  assert.equal(formatTime12('13:05'), '1:05 PM');
  assert.equal(formatDuration(90), '1 hr 30 mins');
});

test('checkStudentBusy accurately detects active class and free window', () => {
  const schedule = {
    Monday: {
      '09:00 - 10:00': { status: 'busy', subject: 'DSA', room: '34-101' },
      '10:00 - 11:00': { status: 'free' }
    }
  };

  const busy = checkStudentBusy(schedule, 'Monday', timeToMinutes('09:30'));
  assert.equal(busy.isBusy, true);
  assert.equal(busy.class.subject, 'DSA');

  const free = checkStudentBusy(schedule, 'Monday', timeToMinutes('10:15'));
  assert.equal(free.isBusy, false);
});

test('findCommonFreeSlots computes intersection across multiple students', () => {
  const students = [
    {
      name: 'Alice',
      schedule: {
        Monday: {
          '09:00 - 10:00': { status: 'busy', subject: 'Math' }
        }
      }
    },
    {
      name: 'Bob',
      schedule: {
        Monday: {
          '11:00 - 12:00': { status: 'busy', subject: 'OS' }
        }
      }
    }
  ];

  const slots = findCommonFreeSlots(students, 'Monday', {
    dayStartMins: 9 * 60,
    dayEndMins: 13 * 60,
    minDuration: 30
  });

  assert.deepEqual(
    slots.map(s => ({ startTime: s.startTime, endTime: s.endTime, durationMins: s.durationMins })),
    [
      { startTime: '10:00', endTime: '11:00', durationMins: 60 },
      { startTime: '12:00', endTime: '13:00', durationMins: 60 }
    ]
  );
});
