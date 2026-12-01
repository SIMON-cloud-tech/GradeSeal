// scripts/migrateLots.js
// One-time upgrade for "batch + lot" uniqueness. Safe to run more than once.
//   cd server && node scripts/migrateLots.js
// 1. drops the old unique index on batchNo (a batch may now have many lots)
// 2. drops the old non-unique coaDetails.coaId index (it is recreated as unique by the model)
// 3. fills in lotKey for batches created before this change
// 4. reports duplicates (same batch + lot twice) instead of hiding them, then builds the new indexes
const path = require('path');
// Load server/.env no matter where you run the command from
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const Batch = require('./models/Batch');

// Use whichever variable name your .env uses (check config/db.js if unsure)
const URI = process.env.MONGO_URI || process.env.MONGODB_URI || process.env.DATABASE_URL;
if (!URI) {
  console.error('No Mongo connection string found in server/.env (looked for MONGO_URI, MONGODB_URI, DATABASE_URL).');
  console.error('Open config/db.js, see which process.env name it uses, and use that name here.');
  process.exit(1);
}

const makeKey = (b) => `${String(b.batchNo).trim()}|${String(b.lotNo).trim()}`.toLowerCase();

(async () => {
  await mongoose.connect(URI);
  const col = Batch.collection;

  for (const name of ['batchNo_1', 'coaDetails.coaId_1']) {
    try { await col.dropIndex(name); console.log(`dropped index ${name}`); }
    catch (e) { console.log(`index ${name}: nothing to drop (${e.codeName || e.message})`); }
  }

  const all = await Batch.find({}).select('batchNo lotNo lotKey').lean();
  const seen = new Map();
  const dupes = [];
  for (const b of all) {
    const key = makeKey(b);
    if (seen.has(key)) dupes.push({ key, ids: [seen.get(key), String(b._id)] });
    else seen.set(key, String(b._id));
  }
  if (dupes.length) {
    console.log('\nDUPLICATE batch + lot pairs found. Fix these (rename or delete one) and run again:');
    dupes.forEach((d) => console.log(`  ${d.key}  ->  ${d.ids.join('  and  ')}`));
    await mongoose.disconnect();
    process.exit(1);
  }

  let filled = 0;
  for (const b of all) {
    if (b.lotKey !== makeKey(b)) {
      await Batch.updateOne({ _id: b._id }, { $set: { lotKey: makeKey(b) } });
      filled++;
    }
  }
  console.log(`lotKey set on ${filled} batch(es)`);

  await Batch.createIndexes();
  console.log('indexes built. Done.');
  await mongoose.disconnect();
})().catch((e) => { console.error(e); process.exit(1); });