process.env.TZ = 'Europe/Tirane';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BARBERS,
  BOOKING_WINDOW_DAYS,
  buildRange,
  listSlotStarts,
  validateSlot,
  normalizeCustomerName
} = require('../lib/appointments');

const NOW = new Date(2026, 0, 10, 12, 15); // 10 Jan 2026, 12:15 local time

function at(day, hour, minute = 0) {
  return new Date(2026, 0, day, hour, minute, 0, 0);
}

test('buildRange covers the booking window starting at midnight today', () => {
  const { rangeStart, rangeEnd } = buildRange(NOW);
  assert.deepEqual(rangeStart, at(10, 0));
  assert.deepEqual(rangeEnd, at(10 + BOOKING_WINDOW_DAYS, 0));
});

test('listSlotStarts yields 24 half-hour slots per day from 09:00 to 20:30', () => {
  const starts = listSlotStarts(NOW);
  assert.equal(starts.length, BOOKING_WINDOW_DAYS * 24);
  assert.deepEqual(starts[0], at(10, 9, 0));
  assert.deepEqual(starts[23], at(10, 20, 30));
  assert.deepEqual(starts.at(-1), at(16, 20, 30));
});

test('validateSlot accepts a future business-hours slot', () => {
  assert.equal(validateSlot(BARBERS[0], at(11, 9, 30), NOW), null);
});

test('validateSlot rejects unknown barbers, bad dates and past times', () => {
  assert.equal(validateSlot('nobody', at(11, 10), NOW), 'Unknown barber.');
  assert.equal(validateSlot(BARBERS[0], new Date('nope'), NOW), 'Invalid appointment time.');
  assert.equal(validateSlot(BARBERS[0], null, NOW), 'Invalid appointment time.');
  assert.match(validateSlot(BARBERS[0], at(10, 10), NOW), /past/);
});

test('validateSlot rejects times outside business hours or off the 30-minute grid', () => {
  assert.match(validateSlot(BARBERS[0], at(11, 8, 30), NOW), /business hours/);
  assert.match(validateSlot(BARBERS[0], at(11, 21, 0), NOW), /business hours/);
  assert.match(validateSlot(BARBERS[0], at(11, 10, 15), NOW), /business hours/);
  assert.match(validateSlot(BARBERS[0], new Date(2026, 0, 11, 10, 0, 5), NOW), /exact slot/);
});

test('normalizeCustomerName trims, collapses spaces and enforces length', () => {
  assert.equal(normalizeCustomerName('  Ana   Hoxha '), 'Ana Hoxha');
  assert.equal(normalizeCustomerName('A'), null);
  assert.equal(normalizeCustomerName('x'.repeat(61)), null);
  assert.equal(normalizeCustomerName(42), null);
  assert.equal(normalizeCustomerName({ $ne: null }), null);
});
