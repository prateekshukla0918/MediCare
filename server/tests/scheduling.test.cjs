const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Temporal } = require('@js-temporal/polyfill');
const { slotsForDay } = require('../dist/modules/appointments/schedule');

test('clinic time conversion and buffered scheduling use stable UTC instants', () => {
  const schedule = { startTime: '09:00', endTime: '11:00', slotDuration: 30, bufferTime: 10 };
  const slots = slotsForDay(Temporal.PlainDate.from('2030-01-01'), 'Asia/Kolkata', schedule);
  assert.deepEqual(slots.map((slot) => slot.time), ['09:00', '09:40', '10:20']);
  assert.equal(slots[0].start.toISOString(), '2030-01-01T03:30:00.000Z');
  assert.equal(slots[0].end.toISOString(), '2030-01-01T04:00:00.000Z');
  assert.equal(slots[0].blockedUntil.toISOString(), slots[1].start.toISOString());
});

test('nonexistent and ambiguous clinic slots are omitted at daylight saving transitions', () => {
  const schedule = { startTime: '00:00', endTime: '05:00', slotDuration: 30, bufferTime: 0 };
  const zone = 'America/New_York';
  const spring = slotsForDay(Temporal.PlainDate.from('2030-03-10'), zone, schedule);
  const fall = slotsForDay(Temporal.PlainDate.from('2030-11-03'), zone, schedule);
  assert.ok(!spring.some((slot) => slot.time.startsWith('02:')));
  assert.ok(!fall.some((slot) => slot.time.startsWith('01:')));
  assert.ok(spring.some((slot) => slot.time === '03:00'));
  assert.ok(fall.some((slot) => slot.time === '02:00'));
});
