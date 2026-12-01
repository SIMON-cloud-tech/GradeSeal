// utils/coaSigner.js
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Load the private key once at startup.
// Production (Render etc.): set ED25519_PRIVATE_KEY to the PEM text, with real newlines or "\n".
// Local: falls back to ed25519-private.pem in the project root (keep it in .gitignore).
const privateKeyPath = path.join(__dirname, '..', 'ed25519-private.pem');
let privateKey = null;
let publicKey = null;

try {
  const pem = process.env.ED25519_PRIVATE_KEY
    ? process.env.ED25519_PRIVATE_KEY.replace(/\\n/g, '\n')
    : fs.readFileSync(privateKeyPath, 'utf8');
  privateKey = crypto.createPrivateKey(pem);
  publicKey = crypto.createPublicKey(privateKey);
} catch (err) {
  console.error('WARNING: Ed25519 private key not found or invalid. Approve will fail until it is set.');
}

// ── Version 1 (oldest COAs): only six fields were signed ──
const legacyPayload = (c) => JSON.stringify({
  coaId: c.coaId,
  batchNo: c.batchNo,
  sampledBagId: c.sampledBagId,
  verdict: c.verdict,
  measurements: c.measurements,
  issuedAt: c.issuedAt,
});

// ── Version 2: batch details + client and standard limits ──
const V2_FIELDS = [
  'signatureVersion', 'coaId', 'batchNo', 'lotNo', 'product', 'origin', 'palletNumber',
  'startingBagId', 'numberOfBags', 'sampledBagId', 'verdict', 'measurements', 'issuedAt',
  'clientName', 'clientLimits', 'standardAuthority', 'standardRegion', 'standardLimits',
];

// ── Version 3: version 2 + everything else the Acacia template prints ──
const V3_FIELDS = [
  ...V2_FIELDS.filter((k) => k !== 'palletNumber'), // pallet no longer exists
  'grade', 'sampleSize', 'remarks', 'resultsEnteredAt',
  'sampledBy', 'analyzedBy', 'approvedBy',
  'analystSignature', 'approverSignature',
];

const FIELDS_BY_VERSION = { 2: V2_FIELDS, 3: V3_FIELDS };

// JSON text with keys sorted at every level, so the same data always gives the same string
const canonical = (v) => {
  if (v === null) return 'null';
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : canonical(x))).join(',')}]`;
  if (typeof v === 'object') {
    if (typeof v.toJSON === 'function') return canonical(v.toJSON()); // ObjectId, Date
    const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
};

// The exact string that gets signed. Signing and verifying MUST use the same recipe.
const buildPayload = (c) => {
  const fields = FIELDS_BY_VERSION[c.signatureVersion];
  if (fields) return canonical(Object.fromEntries(fields.map((k) => [k, c[k]])));
  return legacyPayload(c);
};

/** @returns {string|null} Base64url encoded signature */
const signCoa = (coaData) => {
  if (!privateKey) return null;
  return crypto.sign(null, Buffer.from(buildPayload(coaData)), privateKey).toString('base64url');
};

/** @returns {boolean|null} true = genuine, false = altered, null = could not be checked */
const verifyCoaSignature = (coaData) => {
  if (!publicKey || !coaData || !coaData.signature) return null;
  try {
    return crypto.verify(null, Buffer.from(buildPayload(coaData)), publicKey, Buffer.from(coaData.signature, 'base64url'));
  } catch {
    return false;
  }
};

module.exports = { signCoa, verifyCoaSignature };