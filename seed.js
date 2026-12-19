require('dotenv').config({ quiet: true });
process.env.TZ = process.env.TZ || 'Europe/Tirane';

const mongoose = require('mongoose');
const { BARBERS, ensureSlots } = require('./lib/appointments');

const mongoURI = process.env.MONGODB_URI;

if (!mongoURI) {
  console.error('Missing MONGODB_URI in environment (see .env.example).');
  process.exit(1);
}

async function main() {
  await mongoose.connect(mongoURI);
  console.log('Connected to MongoDB');

  await ensureSlots();
  console.log(`Appointment slots generated for: ${BARBERS.join(', ')}.`);
}

main()
  .catch(err => {
    console.error('Error generating appointments:', err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
