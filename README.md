# Haircut Time: Barber Booking App

[![CI](https://github.com/OrlandoPerhati/barber-booking/actions/workflows/ci.yml/badge.svg)](https://github.com/OrlandoPerhati/barber-booking/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-%3E%3D20.19-339933?logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express)
![MongoDB](https://img.shields.io/badge/MongoDB-Mongoose%209-47A248?logo=mongodb&logoColor=white)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

An online booking system for a two-barber shop in Tirana. Customers pick a barber, a day and a 30-minute slot. The shop manages everything from a password-protected admin dashboard. Availability updates in real time for every open browser.

**Live demo:** https://haircuttime.onrender.com
<sub>(Hosted on Render's free tier, so the first load can take ~30 seconds while the server wakes up.)</sub>

<p align="center">
  <img src="docs/screenshots/home.png" alt="Landing page" width="720" />
</p>

<p align="center">
  <img src="docs/screenshots/booking.png" alt="Booking calendar" width="560" />
  &nbsp;
  <img src="docs/screenshots/booking-mobile.png" alt="Mobile booking view" width="180" />
</p>

## Features

**For customers**
- Weekly calendar per barber with available, booked and past slots
- Book by clicking a slot, or with the date/time form
- **Real-time updates** via Server-Sent Events: a slot someone else just booked disappears without refreshing
- Bilingual UI: **Albanian / English** toggle, remembered across visits
- Responsive, mobile-first layout

**For the shop (admin)**
- Password-protected dashboard to see customer names, cancel bookings and add bookings manually
- Change the admin password from the dashboard (stored as a salted PBKDF2 hash)
- Signed, HttpOnly, expiring session cookies; changing the password signs out all other sessions

## Tech stack

| Layer      | Technology                                                    |
|------------|---------------------------------------------------------------|
| Backend    | Node.js, Express 5                                            |
| Database   | MongoDB Atlas with Mongoose 9                                 |
| Real-time  | Server-Sent Events (`/api/events`)                            |
| Frontend   | Vanilla HTML, CSS and JavaScript (no build step)              |
| Testing    | Node's built-in test runner (`node --test`)                   |
| CI / Deploy| GitHub Actions, Render (`render.yaml` blueprint)              |

## How it works

- **Slot generation:** the server keeps the next 7 days of 30-minute slots (09:00–21:00) for each barber, using idempotent `upsert` operations so existing bookings are never overwritten. Generation is throttled to run at most every 10 minutes.
- **No double booking:** a unique compound index on `{ barber, start }` plus an atomic `findOneAndUpdate({ customer: null })` means two people can't book the same slot, even at the same moment.
- **Privacy:** the public API only exposes whether a slot is reserved. Customer names are only returned to authenticated admins.
- **Hardening:** input validation, rate limiting on login and booking, body size limits, security headers, and timing-safe comparisons for secrets.

## Project structure

```
├── server.js              # Express app: routes, auth, SSE
├── seed.js                # One-off script to pre-generate slots
├── lib/
│   ├── appointments.js    # Schema, slot generation and validation (shared)
│   └── rate-limit.js      # Small in-memory rate limiter
├── public/                # Static frontend
│   ├── index.html         # Landing page
│   ├── booking.html       # Customer booking calendar
│   ├── login.html         # Admin login
│   └── admin.html         # Admin dashboard
├── test/                  # Unit tests
└── render.yaml            # Render deployment blueprint
```

## Getting started

**Prerequisites:** Node.js 20.19+ and a MongoDB database (a free [MongoDB Atlas](https://www.mongodb.com/atlas) cluster works).

```bash
git clone https://github.com/OrlandoPerhati/barber-booking.git
cd barber-booking
npm install
cp .env.example .env    # then fill in MONGODB_URI, ADMIN_PASSWORD, COOKIE_SECRET
npm run dev             # http://localhost:3000
```

| Script          | What it does                          |
|-----------------|---------------------------------------|
| `npm start`     | Start the server                      |
| `npm run dev`   | Start with auto-restart on changes    |
| `npm run seed`  | Pre-generate the next 7 days of slots |
| `npm test`      | Run the unit tests                    |

## API overview

| Method | Endpoint                          | Auth  | Description                       |
|--------|-----------------------------------|-------|-----------------------------------|
| GET    | `/appointments/:barber`           | –     | Next 7 days of slots (anonymised) |
| POST   | `/api/book`                       | –     | Book a slot `{ barber, start, customer }` |
| GET    | `/api/events`                     | –     | SSE stream of calendar changes    |
| POST   | `/api/admin/login` / `logout`     | –     | Start or end an admin session     |
| GET    | `/api/admin/appointments/:barber` | Admin | Slots including customer names    |
| DELETE | `/api/cancel/:id`                 | Admin | Cancel a booking                  |
| POST   | `/api/admin/password`             | Admin | Change the admin password         |
| GET    | `/healthz`                        | –     | Health check                      |

## Deployment

The repo includes a [Render blueprint](render.yaml). Connect the repository on Render, then set `MONGODB_URI`, `ADMIN_PASSWORD` and `COOKIE_SECRET` as environment variables.

## Roadmap

- Customer phone number and SMS/email confirmation
- Customers can cancel their own booking with a link
- Configurable barbers, opening hours and days off from the admin panel
- End-to-end tests (Playwright) and an in-memory MongoDB for API tests

## Author

**Orlando Perhati**: [GitHub](https://github.com/OrlandoPerhati)

## License

[MIT](LICENSE)
