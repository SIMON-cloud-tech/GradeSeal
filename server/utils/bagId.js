// utils/bagIds.js
// Single source of truth for bag IDs: sampling, QR generation and validation all use this.
const crypto = require('crypto');

const listBagIds = (startingBagId, numberOfBags) => {
  const prefix = startingBagId.replace(/\d+$/, '');
  const digits = startingBagId.slice(prefix.length);
  const start = parseInt(digits, 10);
  if (!digits || Number.isNaN(start)) throw new Error('startingBagId must end in a number');
  if (start - numberOfBags + 1 < 1) throw new Error('startingBagId is too small for this many bags');
  // Bags count DOWN from the top bag: start, start-1, start-2, ...
  return Array.from({ length: numberOfBags }, (_, i) =>
    `${prefix}${String(start - i).padStart(digits.length, '0')}`
  );
};

// Cryptographically secure, unbiased pick
const pickRandomBag = (ids) => ids[crypto.randomInt(ids.length)];

module.exports = { listBagIds, pickRandomBag };
