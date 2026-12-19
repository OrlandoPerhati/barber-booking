require('dotenv').config({ quiet: true });
process.env.TZ = process.env.TZ || 'Europe/Tirane';

const express = require('express');
const mongoose = require('mongoose');
const path = require('path');
const crypto = require('crypto');
const {
  BARBERS,
  SLOT_LENGTH_MINUTES,
  Appointment,
  addMinutes,
  buildRange,
  ensureSlots,
  validateSlot,
  normalizeCustomerName
} = require('./lib/appointments');
const { rateLimit } = require('./lib/rate-limit');

const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const ADMIN_COOKIE = 'barber_admin';
const ADMIN_PASSWORD_KEY = 'adminPasswordHash';
const ADMIN_SESSION_HOURS = 12;
const MIN_PASSWORD_LENGTH = 8;
const SLOT_REFRESH_MS = 10 * 60 * 1000;
const { ADMIN_PASSWORD, COOKIE_SECRET, MONGODB_URI } = process.env;

if (!MONGODB_URI) {
  throw new Error('Missing MONGODB_URI in environment (see .env.example)');
}

if (!ADMIN_PASSWORD || !COOKIE_SECRET) {
  throw new Error('Missing ADMIN_PASSWORD or COOKIE_SECRET in environment (see .env.example)');
}

const settingSchema = new mongoose.Schema({
  key: { type: String, unique: true },
  value: String,
  updatedAt: Date
});
const Setting = mongoose.model('Setting', settingSchema);

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: false, limit: '10kb' }));
app.use((req, res, next) => {
  req.body = req.body || {}; // Express 5 leaves body undefined when nothing was parsed
  next();
});

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: 'Too many login attempts. Try again later.' });
const bookingLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: 'Too many bookings from this device. Try again later.',
  skip: req => isAdmin(req)
});

/* ---------- Slot generation (throttled: at most once per SLOT_REFRESH_MS) ---------- */

let lastSlotRefresh = 0;
let lastSlotRefreshDay = '';
let slotRefreshPromise = null;

function refreshSlots() {
  const now = Date.now();
  const today = new Date().toDateString();

  if (now - lastSlotRefresh < SLOT_REFRESH_MS && today === lastSlotRefreshDay) {
    return Promise.resolve();
  }

  if (!slotRefreshPromise) {
    slotRefreshPromise = ensureSlots()
      .then(() => {
        lastSlotRefresh = Date.now();
        lastSlotRefreshDay = today;
      })
      .finally(() => {
        slotRefreshPromise = null;
      });
  }

  return slotRefreshPromise;
}

async function findAppointmentsInWindow(filter = {}) {
  await refreshSlots();
  const { rangeStart, rangeEnd } = buildRange();
  return Appointment.find({ ...filter, start: { $gte: rangeStart, $lt: rangeEnd } })
    .sort({ barber: 1, start: 1 });
}

/* ---------- Passwords ---------- */

function timingSafeStringEqual(a, b) {
  const left = crypto.createHash('sha256').update(String(a)).digest();
  const right = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(left, right);
}

function hashPassword(password) {
  const iterations = 310000;
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256').toString('hex');
  return `pbkdf2_sha256$${iterations}$${salt}$${hash}`;
}

function verifyPasswordHash(password, storedHash) {
  const [algorithm, iterationsText, salt, expectedHash] = String(storedHash).split('$');

  if (algorithm !== 'pbkdf2_sha256' || !iterationsText || !salt || !expectedHash) {
    return false;
  }

  const iterations = Number(iterationsText);
  if (!Number.isInteger(iterations) || iterations < 100000) {
    return false;
  }

  const actualHash = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256').toString('hex');
  return timingSafeStringEqual(actualHash, expectedHash);
}

async function verifyAdminPassword(password) {
  if (typeof password !== 'string' || !password) return false;

  const setting = await Setting.findOne({ key: ADMIN_PASSWORD_KEY });

  if (setting && setting.value) {
    return verifyPasswordHash(password, setting.value);
  }

  return timingSafeStringEqual(password, ADMIN_PASSWORD);
}

/* ---------- Admin session cookie (HMAC-signed, expiring) ---------- */

// Tokens issued before this moment are rejected (bumped when the password changes).
let sessionsValidAfter = 0;

function sign(value) {
  return crypto.createHmac('sha256', COOKIE_SECRET).update(value).digest('hex');
}

function createAdminToken() {
  const payload = `admin:${Date.now()}`;
  return `${payload}.${sign(payload)}`;
}

function isValidAdminToken(token) {
  if (!token) return false;

  const [payload, signature] = token.split('.');
  if (!payload || !signature) return false;

  const expected = sign(payload);
  if (signature.length !== expected.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return false;

  const issuedAt = Number(payload.split(':')[1]);
  const maxAgeMs = ADMIN_SESSION_HOURS * 60 * 60 * 1000;
  return Number.isFinite(issuedAt) && issuedAt >= sessionsValidAfter && Date.now() - issuedAt < maxAgeMs;
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};

  for (const part of header.split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(value.join('='));
    } catch {
      cookies[name] = value.join('=');
    }
  }

  return cookies;
}

function setAdminCookie(req, res, value, maxAgeSeconds) {
  const secure = isProduction || req.secure ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${ADMIN_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`
  );
}

function isAdmin(req) {
  return isValidAdminToken(parseCookies(req)[ADMIN_COOKIE]);
}

function requireAdminApi(req, res, next) {
  if (!isAdmin(req)) {
    return res.status(401).json({ success: false, message: 'Admin login required' });
  }
  next();
}

function requireAdminPage(req, res, next) {
  if (!isAdmin(req)) {
    return res.redirect('/login.html');
  }
  next();
}

/* ---------- Real-time updates (Server-Sent Events) ---------- */

const MAX_EVENT_CLIENTS = 500;
const eventClients = new Set();

function sendCalendarEvent(res, eventName, data) {
  res.write(`event: ${eventName}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function broadcastCalendarChange(reason) {
  const payload = { reason, at: new Date().toISOString() };

  for (const client of eventClients) {
    if (client.writableEnded) {
      eventClients.delete(client);
      continue;
    }

    try {
      sendCalendarEvent(client, 'appointments-changed', payload);
    } catch {
      eventClients.delete(client);
    }
  }
}

/* ---------- Helpers ---------- */

function parseDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toPublicAppointment(appointment) {
  return {
    _id: appointment._id,
    barber: appointment.barber,
    start: appointment.start,
    end: appointment.end,
    reserved: Boolean(appointment.customer)
  };
}

async function bookAppointmentSlot(barber, startDate, customer) {
  const booked = await Appointment.findOneAndUpdate(
    { barber, start: startDate, customer: null },
    { customer },
    { returnDocument: 'after' }
  );

  if (booked) return booked;

  // No empty slot document: create one only if nothing exists at that time.
  try {
    return await Appointment.create({
      barber,
      start: startDate,
      end: addMinutes(startDate, SLOT_LENGTH_MINUTES),
      customer
    });
  } catch (err) {
    if (err && err.code === 11000) return null; // already booked
    throw err;
  }
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

/* ---------- Public routes ---------- */

app.get('/healthz', (req, res) => {
  res.json({ ok: true, db: mongoose.connection.readyState === 1 });
});

app.get('/appointments/:barber', asyncRoute(async (req, res) => {
  const { barber } = req.params;

  if (!BARBERS.includes(barber)) {
    return res.status(404).json({ success: false, message: 'Unknown barber' });
  }

  const appointments = await findAppointmentsInWindow({ barber });
  res.json(appointments.map(toPublicAppointment));
}));

app.get('/api/events', (req, res) => {
  if (eventClients.size >= MAX_EVENT_CLIENTS) {
    return res.status(503).end();
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  eventClients.add(res);
  sendCalendarEvent(res, 'connected', { at: new Date().toISOString() });

  const keepAlive = setInterval(() => {
    sendCalendarEvent(res, 'heartbeat', { at: new Date().toISOString() });
  }, 25000);

  req.on('close', () => {
    clearInterval(keepAlive);
    eventClients.delete(res);
  });
});

app.post('/api/book', bookingLimiter, asyncRoute(async (req, res) => {
  const { barber, start } = req.body;
  const customer = normalizeCustomerName(req.body.customer);

  if (!barber || !start || !req.body.customer) {
    return res.status(400).json({ success: false, message: 'barber, start, and customer are required' });
  }

  if (!customer) {
    return res.status(400).json({ success: false, message: 'Customer name must be 2-60 characters.' });
  }

  const startDate = parseDate(start);
  const slotError = validateSlot(barber, startDate);

  if (slotError) {
    return res.status(400).json({ success: false, message: slotError });
  }

  await refreshSlots();
  const appointment = await bookAppointmentSlot(barber, startDate, customer);

  if (!appointment) {
    return res.status(400).json({ success: false, message: 'Slot is not available or already booked.' });
  }

  broadcastCalendarChange('booked');
  res.json({ success: true, message: 'Appointment booked!', appointment: toPublicAppointment(appointment) });
}));

/* ---------- Admin routes ---------- */

app.post('/api/admin/login', loginLimiter, asyncRoute(async (req, res) => {
  if (!(await verifyAdminPassword(req.body.password))) {
    return res.status(401).json({ success: false, message: 'Incorrect password' });
  }

  setAdminCookie(req, res, createAdminToken(), ADMIN_SESSION_HOURS * 60 * 60);
  res.json({ success: true });
}));

app.post('/api/admin/logout', (req, res) => {
  setAdminCookie(req, res, '', 0);
  res.json({ success: true });
});

app.post('/api/admin/password', requireAdminApi, loginLimiter, asyncRoute(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ success: false, message: 'Current password and new password are required' });
  }

  if (String(newPassword).length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({ success: false, message: `New password must be at least ${MIN_PASSWORD_LENGTH} characters` });
  }

  if (!(await verifyAdminPassword(currentPassword))) {
    return res.status(401).json({ success: false, message: 'Current password is incorrect' });
  }

  const changedAt = new Date();
  await Setting.findOneAndUpdate(
    { key: ADMIN_PASSWORD_KEY },
    { value: hashPassword(String(newPassword)), updatedAt: changedAt },
    { upsert: true, returnDocument: 'after' }
  );

  // Log out every other session, keep this one signed in.
  sessionsValidAfter = changedAt.getTime();
  setAdminCookie(req, res, createAdminToken(), ADMIN_SESSION_HOURS * 60 * 60);
  res.json({ success: true, message: 'Password changed' });
}));

app.get('/api/admin/appointments/:barber', requireAdminApi, asyncRoute(async (req, res) => {
  const { barber } = req.params;

  if (!BARBERS.includes(barber)) {
    return res.status(404).json({ success: false, message: 'Unknown barber' });
  }

  res.json(await findAppointmentsInWindow({ barber }));
}));

app.get('/api/appointments', requireAdminApi, asyncRoute(async (req, res) => {
  res.json(await findAppointmentsInWindow());
}));

app.post('/api/appointments', requireAdminApi, asyncRoute(async (req, res) => {
  const { barber, start, end } = req.body;

  if (!barber || !start || !end) {
    return res.status(400).json({ success: false, message: 'barber, start, and end are required' });
  }

  const startDate = parseDate(start);
  const endDate = parseDate(end);
  const slotError = validateSlot(barber, startDate);

  if (slotError || !endDate || endDate <= startDate) {
    return res.status(400).json({ success: false, message: slotError || 'Invalid appointment end time.' });
  }

  try {
    const appointment = await Appointment.create({ barber, start: startDate, end: endDate, customer: null });
    broadcastCalendarChange('slot-created');
    res.status(201).json({ success: true, message: 'Appointment slot created', appointment });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(400).json({ success: false, message: 'Appointment slot already exists' });
    }
    throw err;
  }
}));

app.delete('/api/cancel/:id', requireAdminApi, asyncRoute(async (req, res) => {
  const { id } = req.params;

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, message: 'Invalid appointment id.' });
  }

  const result = await Appointment.findByIdAndUpdate(id, { customer: null });

  if (!result) {
    return res.status(404).json({ success: false, message: 'Appointment not found.' });
  }

  broadcastCalendarChange('cancelled');
  res.json({ success: true, message: 'Booking cancelled.' });
}));

app.get('/admin.html', requireAdminPage, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.use(express.static(path.join(__dirname, 'public')));

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ success: false, message: 'Server error' });
});

/* ---------- Startup ---------- */

async function start() {
  await mongoose.connect(MONGODB_URI);
  console.log('Connected to MongoDB');

  const passwordSetting = await Setting.findOne({ key: ADMIN_PASSWORD_KEY });
  if (passwordSetting && passwordSetting.updatedAt) {
    sessionsValidAfter = passwordSetting.updatedAt.getTime();
  }

  try {
    await refreshSlots();
  } catch (err) {
    console.error('Failed to prepare appointment slots:', err);
  }

  app.listen(port, () => {
    console.log(`Server running on http://localhost:${port}`);
  });
}

start().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
