// scripts/dropDatabase.js
// DELETES THE ENTIRE DATABASE (every collection, every document, every index).
//   cd server && node scripts/dropDatabase.js
// It shows which database it is about to wipe and makes you type that name to confirm.
// To skip the prompt (e.g. in a script): node scripts/dropDatabase.js --yes
const path = require('path');
const readline = require('readline');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const mongoose = require('mongoose');

const URI = process.env.MONGO_URI || process.env.MONGODB_URI || process.env.DATABASE_URL;
if (!URI) {
  console.error('No Mongo connection string found in server/.env (MONGO_URI, MONGODB_URI or DATABASE_URL).');
  process.exit(1);
}

const ask = (q) => new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question(q, (a) => { rl.close(); resolve(a.trim()); });
});

(async () => {
  await mongoose.connect(URI);
  const dbName = mongoose.connection.name;
  const host = mongoose.connection.host;

  console.log(`\nAbout to DROP the database "${dbName}" on ${host}.`);
  console.log('Every user, spec, batch, certificate, scan log and index will be permanently deleted.\n');

  if (!process.argv.includes('--yes')) {
    const typed = await ask(`Type the database name (${dbName}) to confirm: `);
    if (typed !== dbName) {
      console.log('Name did not match. Nothing was deleted.');
      await mongoose.disconnect();
      process.exit(0);
    }
  }

  await mongoose.connection.dropDatabase();
  console.log(`Database "${dbName}" dropped.`);
  console.log('Restart the server to rebuild indexes, then re-run your admin seed script to create the first user.');
  await mongoose.disconnect();
})().catch((e) => { console.error(e); process.exit(1); });