const mongoose = require('mongoose');

const BARBERS = ['deni', 'cerri'];
const BUSINESS_START_HOUR = 9;
const BUSINESS_END_HOUR = 21;
const SLOT_MINUTES = [0, 30];
const SLOT_LENGTH_MINUTES = 30;
const BOOKING_WINDOW_DAYS = 7;

const appointmentSchema = new mongoose.Schema({
  barber: { type: String, required: true, enum: BARBERS },
  start: { type: Date, required: true },
  end: { type: Date, required: true },
  customer: { type: String, default: null, maxlength: 60 }
});

appointmentSchema.index({ barber: 1, start: 1 }, { unique: true });

const Appointment = mongoose.models.Appointment || mongoose.model('Appointment', appointmentSchema);

function startOfDay(date) {
  const day = new Date(date);
  day.setHours(0, 0, 0, 0);
  return day;
}

function addMinutes(date, minutes) {
  const result = new Date(date);
  result.setMinutes(result.getMinutes() + minutes);
  return result;
}

function buildRange(now = new Date()) {
  const rangeStart = startOfDay(now);
  const rangeEnd = new Date(rangeStart);
  rangeEnd.setDate(rangeEnd.getDate() + BOOKING_WINDOW_DAYS);
  return { rangeStart, rangeEnd };
}

/** Every bookable slot start time for every barber inside the booking window. */
function listSlotStarts(now = new Date()) {
  const { rangeStart } = buildRange(now);
  const starts = [];

  for (let dayOffset = 0; dayOffset < BOOKING_WINDOW_DAYS; dayOffset++) {
    for (let hour = BUSINESS_START_HOUR; hour < BUSINESS_END_HOUR; hour++) {
      for (const minute of SLOT_MINUTES) {
        const start = new Date(rangeStart);
        start.setDate(rangeStart.getDate() + dayOffset);
        start.setHours(hour, minute, 0, 0);
        starts.push(start);
      }
    }
  }

  return starts;
}

/** Idempotently create empty slots for the booking window (never overwrites bookings). */
async function ensureSlots(now = new Date()) {
  const operations = [];

  for (const start of listSlotStarts(now)) {
    const end = addMinutes(start, SLOT_LENGTH_MINUTES);

    for (const barber of BARBERS) {
      operations.push({
        updateOne: {
          filter: { barber, start },
          update: { $setOnInsert: { barber, start, end, customer: null } },
          upsert: true
        }
      });
    }
  }

  if (operations.length > 0) {
    await Appointment.bulkWrite(operations, { ordered: false });
  }
}

/** Returns an error message, or null when the slot is a valid future business-hours slot. */
function validateSlot(barber, startDate, now = new Date()) {
  if (!BARBERS.includes(barber)) {
    return 'Unknown barber.';
  }

  if (!(startDate instanceof Date) || Number.isNaN(startDate.getTime())) {
    return 'Invalid appointment time.';
  }

  if (startDate < now) {
    return 'Cannot book an appointment in the past.';
  }

  const hour = startDate.getHours();
  const minute = startDate.getMinutes();

  if (hour < BUSINESS_START_HOUR || hour >= BUSINESS_END_HOUR || !SLOT_MINUTES.includes(minute)) {
    return 'Appointment must be during business hours on a 30-minute slot.';
  }

  if (startDate.getSeconds() !== 0 || startDate.getMilliseconds() !== 0) {
    return 'Appointment time must be an exact slot.';
  }

  return null;
}

/** Trims and validates a customer name; returns the clean name or null. */
function normalizeCustomerName(value) {
  if (typeof value !== 'string') return null;
  const name = value.replace(/\s+/g, ' ').trim();
  return name.length >= 2 && name.length <= 60 ? name : null;
}

module.exports = {
  BARBERS,
  BUSINESS_START_HOUR,
  BUSINESS_END_HOUR,
  SLOT_MINUTES,
  SLOT_LENGTH_MINUTES,
  BOOKING_WINDOW_DAYS,
  Appointment,
  startOfDay,
  addMinutes,
  buildRange,
  listSlotStarts,
  ensureSlots,
  validateSlot,
  normalizeCustomerName
};
