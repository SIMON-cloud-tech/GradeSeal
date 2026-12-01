// server/test/integration/speed.test.js
// SPEED + CONCURRENCY test. Builds its own data (200-bag approved lot), then hammers the endpoints that matter
// and prints requests/sec and latency percentiles. It also fires simultaneous requests to prove the
// double-approve and duplicate-lot protections hold under pressure.
//
//   npx jest test/integration/speed.test.js --runInBand
//
// Limits can be changed without editing the file, e.g.  P95_PDF_MS=8000 CONC=20 npx jest ...
// NOTE: it runs inside the process (no network hop) against your TEST database, so the numbers include
// Mongo (Atlas) latency but not browser/HTTP overhead. Run it again from a server near the database for fair numbers.
const crypto = require('node:crypto');

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
process.env.ED25519_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });
process.env.ED25519_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' });

// Find the REAL pdfkit wherever npm installed it (jest.config maps the name 'pdfkit' to a mock, so we ask plain Node)
const mockRealPdfkit = (() => {
  try {
    return require('node:child_process')
      .execSync('node -p "require.resolve(\'pdfkit\')"', { cwd: require('node:path').join(__dirname, '..', '..'), stdio: ['ignore', 'pipe', 'pipe'] })
      .toString().trim();
  } catch {
    throw new Error('The real pdfkit package is not installed. Run:  npm install pdfkit   (in server/)');
  }
})();

// REAL pdfkit (jest.config maps the name to a mock, so load the real file by path): we want real render times
jest.mock('pdfkit', () => jest.requireActual(mockRealPdfkit));
jest.mock('../../utils/uploadToCloudinary', () => {
  const fn = jest.fn(async () => 'https://cloudinary.test/photo.jpg');
  fn.uploadToCloudinary = fn;
  return fn;
});

const request = require('supertest');
const app = require('../../server');
const User = require('../../models/User');
const ScanLog = require('../../models/ScanLogs');
const { createUserAndLogin } = require('../helpers/authHelper');

jest.setTimeout(900000);

const CONC = Number(process.env.CONC || 10);          // simultaneous requests
const N_SCAN = Number(process.env.N_SCAN || 200);
const N_LIST = Number(process.env.N_LIST || 60);
const N_PDF = Number(process.env.N_PDF || 20);
const LIMIT = {                                       // p95 limits in milliseconds (generous defaults)
  scan: Number(process.env.P95_SCAN_MS || 1500),
  list: Number(process.env.P95_LIST_MS || 2500),
  pdf: Number(process.env.P95_PDF_MS || 6000),
  labels: Number(process.env.P95_LABELS_MS || 8000),
  create: Number(process.env.P95_CREATE_MS || 3000),
};

const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const binary = (res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); };
const api = (m, u, cookie) => { const r = request(app)[m](u); return cookie ? r.set('Cookie', cookie) : r; };

// Run `total` calls, `conc` at a time, and collect timings + status codes
const measure = async (name, total, conc, fn) => {
  const times = [];
  const codes = {};
  let next = 0;
  const t0 = process.hrtime.bigint();
  const worker = async () => {
    while (next < total) {
      const i = next++;
      const s = process.hrtime.bigint();
      const res = await fn(i);
      times.push(Number(process.hrtime.bigint() - s) / 1e6);
      codes[res.status] = (codes[res.status] || 0) + 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(conc, total) }, worker));
  const secs = Number(process.hrtime.bigint() - t0) / 1e9;
  times.sort((a, b) => a - b);
  const pct = (p) => times[Math.min(times.length - 1, Math.floor((p / 100) * times.length))];
  const r = { name, total, conc, rps: total / secs, avg: times.reduce((a, b) => a + b, 0) / times.length, p50: pct(50), p95: pct(95), p99: pct(99), max: times[times.length - 1], codes };
  console.log(
    `${name.padEnd(34)} n=${String(total).padEnd(4)} conc=${String(conc).padEnd(3)} ` +
    `${r.rps.toFixed(1).padStart(7)} req/s | avg ${r.avg.toFixed(0)}ms  p50 ${r.p50.toFixed(0)}ms  p95 ${r.p95.toFixed(0)}ms  p99 ${r.p99.toFixed(0)}ms  max ${r.max.toFixed(0)}ms | ${JSON.stringify(codes)}`
  );
  return r;
};
const only2xx = (r) => Object.keys(r.codes).every((c) => c.startsWith('2'));

const makeUser = async (role, name) => {
  const email = `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`;
  const { cookie } = await createUserAndLogin(app, { email, password: 'password123', role });
  await User.updateOne({ email }, { $set: { name } });
  return cookie;
};

describe('GradeSeal speed and concurrency', () => {
  it('measures the busy endpoints and holds its integrity rules under simultaneous requests', async () => {
    const ceo = await makeUser('ceo', 'Chief Boss');
    const qa = await makeUser('qa', 'Sylvia Nambaso Lemomo');
    const op = await makeUser('operator', 'Simon Mwangangi');
    await api('put', '/api/profile/signature', op).send({ signature: SIG });
    await api('put', '/api/profile/signature', qa).send({ signature: SIG });

    // ── Fixture: specs + one 200-bag lot taken all the way to Approved ──
    const gov = await api('post', '/api/specifications', ceo).send({
      type: 'government', authority: 'KEBS', region: 'Kenya', product: 'Gum Arabic',
      limits: { impurity: { min: '', max: '1.5' }, moisture: { min: '', max: '14' }, diameter: { min: '1', max: '60' } },
    });
    const client = await api('post', '/api/specifications', ceo).send({
      type: 'client', client: 'Acme EU Foods', grade: 'A', product: 'Gum Arabic',
      limits: { impurity: { min: '', max: '1.0' }, moisture: { min: '', max: '13' }, diameter: { min: '1', max: '60' }, gelThickness: ['++', '+++'], colour: ['amber'] },
    });
    expect(gov.status).toBe(201);
    expect(client.status).toBe(201);
    const specs = { clientSpecId: client.body._id, standardId: gov.body._id };

    const newLot = (batchNo, lotNo, bags = 5) => api('post', '/api/batches', op).send({
      productName: 'Gum Arabic', startingBagId: `BAG-${String(bags).padStart(4, '0')}`, batchNo, lotNo,
      origin: 'Isiolo', numberOfBags: bags, ...specs,
    });
    const sampleLot = async (id) => {
      expect((await api('post', `/api/batches/${id}/assign-sample`, op)).status).toBe(200);
      const s = await api('post', `/api/batches/${id}/sample`, op).field('measurements', JSON.stringify({
        gelThickness: '++', impurity: '0.8', rotation: '-28', colour: 'amber', moisture: '12', diameter: '1-40', ringTest: 'Pass',
      }));
      expect(s.status).toBe(200);
    };

    const big = await newLot('SPEED-1', 'LOT-1', 200);
    expect(big.status).toBe(201);
    const bigId = big.body._id;
    await sampleLot(bigId);
    const approved = await api('post', `/api/batches/${bigId}/approve`, qa);
    expect(approved.status).toBe(200);
    const coaId = approved.body.coaDetails.coaId;
    const manifest = await api('get', `/api/batches/${bigId}/manifest`, qa);
    const bagIds = manifest.body.items.slice(1).map((i) => i.id); // first item is the certificate QR
    expect(bagIds).toHaveLength(199);

    console.log(`\n── SPEED RESULTS (concurrency ${CONC}) ──`);

    // ── 1. Public scan: the busiest real-world endpoint ──
    await api('get', `/api/verify/${coaId}/${bagIds[0]}`); // warm-up
    await ScanLog.deleteMany({});
    const scan = await measure('Public scan (valid bag)', N_SCAN, CONC, (i) => api('get', `/api/verify/${coaId}/${bagIds[i % bagIds.length]}`));
    expect(only2xx(scan)).toBe(true);
    expect(scan.p95).toBeLessThan(LIMIT.scan);
    // every scan must have been logged, even under concurrency
    expect(await ScanLog.countDocuments({ coaId })).toBe(N_SCAN);

    // ── 2. Creating lots (many at once) ──
    const create = await measure('Create lot', 40, CONC, (i) => newLot('SPEED-BULK', `LOT-${i + 1}`));
    expect(Object.keys(create.codes)).toEqual(['201']);
    expect(create.p95).toBeLessThan(LIMIT.create);

    // ── 3. Batch list (now 41 lots) ──
    const list = await measure('Batch list (staff table)', N_LIST, CONC, () => api('get', '/api/batches', qa));
    expect(only2xx(list)).toBe(true);
    expect(list.p95).toBeLessThan(LIMIT.list);

    // ── 4. Certificate PDF, built from scratch on every request ──
    const pdfCheck = await api('get', `/api/batches/${bigId}/coa.pdf`, qa).buffer(true).parse(binary);
    expect(pdfCheck.body.slice(0, 5).toString()).toBe('%PDF-');
    const pdf = await measure('COA PDF (on demand)', N_PDF, Math.min(CONC, 5), () => api('get', `/api/batches/${bigId}/coa.pdf`, qa).buffer(true).parse(binary));
    expect(only2xx(pdf)).toBe(true);
    expect(pdf.p95).toBeLessThan(LIMIT.pdf);

    // ── 5. Label sheet with 200 QR codes ──
    const labels = await measure('QR label sheet (199 bags)', 6, 2, () => api('get', `/api/batches/${bigId}/labels?cols=3&rows=8`, qa).buffer(true).parse(binary));
    expect(only2xx(labels)).toBe(true);
    expect(labels.p95).toBeLessThan(LIMIT.labels);

    // ── 6. RACE: 15 people click Approve on the same lot at the same moment ──
    const raceLot = await newLot('SPEED-RACE', 'LOT-1');
    await sampleLot(raceLot.body._id);
    const approvals = await Promise.all(Array.from({ length: 15 }, () => api('post', `/api/batches/${raceLot.body._id}/approve`, qa)));
    const won = approvals.filter((r) => r.status === 200).length;
    const lost = approvals.filter((r) => [400, 409].includes(r.status)).length;
    console.log(`Double-approve race (15 at once): ${won} approved, ${lost} refused`);
    expect(won).toBe(1);
    expect(won + lost).toBe(15);

    // ── 7. RACE: 12 simultaneous requests create the SAME batch + lot ──
    const dup = await Promise.all(Array.from({ length: 12 }, () => newLot('SPEED-DUP', 'LOT-1')));
    const created = dup.filter((r) => r.status === 201).length;
    const refused = dup.filter((r) => r.status === 409).length;
    console.log(`Duplicate-lot race (12 at once): ${created} created, ${refused} refused`);
    expect(created).toBe(1);
    expect(created + refused).toBe(12);

    // ── 8. RACE: 10 simultaneous "Sample" clicks must all return the SAME bag ──
    const raceBag = await newLot('SPEED-BAG', 'LOT-1', 50);
    const draws = await Promise.all(Array.from({ length: 10 }, () => api('post', `/api/batches/${raceBag.body._id}/assign-sample`, op)));
    const bags = new Set(draws.map((r) => r.body.sampledBagId));
    console.log(`Simultaneous bag draws (10 at once): ${bags.size} distinct bag(s) -> ${[...bags].join(', ')}`);
    expect(bags.size).toBe(1);
  });
});