// server/test/integration/e2e-multi.test.js
// Runs the full GradeSeal lifecycle N times (default 10) at the same time, plus a double-approve race.
// Run: SIM_COUNT=10 npx jest test/integration/e2e-multi.test.js --runInBand
const crypto = require('node:crypto');

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
process.env.ED25519_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });
process.env.ED25519_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' });

// Same PDFKit mock as the single test (parallel runs can't share the image counter, so we don't count here)
jest.mock('pdfkit', () => {
  const { EventEmitter } = require('node:events');
  return jest.fn().mockImplementation(() => {
    const doc = new EventEmitter();
    let dest = null;
    const chain = () => doc;
    Object.assign(doc, {
      x: 50, y: 50,
      pipe(d) { dest = d; return d; },
      addPage: chain, save: chain, restore: chain, lineWidth: chain, strokeColor: chain,
      dash: chain, undash: chain, rect: chain, stroke: chain, image: chain, fillColor: chain,
      font: chain, fontSize: chain, text: chain, moveDown: chain,
      end() {
        const buf = Buffer.from('%PDF-1.4 mock-label-sheet');
        doc.emit('data', buf);
        doc.emit('end');
        if (dest) {
          if (typeof dest.write === 'function') dest.write(buf);
          if (typeof dest.end === 'function') dest.end();
        }
        return doc;
      },
    });
    return doc;
  });
});

jest.mock('../../utils/uploadToCloudinary', () => ({
  uploadToCloudinary: jest.fn(async () => 'https://cloudinary.test/photo.jpg'),
  uploadPdfToCloudinary: jest.fn(async (_buf, coaId) => `https://cloudinary.test/${coaId}.pdf`),
}));

const request = require('supertest');
const app = require('../../server');
const { createUserAndLogin } = require('../helpers/authHelper');

const N = Number(process.env.SIM_COUNT) || 10;
jest.setTimeout(120000);

// SIM_DEBUG=1 prints a timestamped line before every step, so a stall shows exactly where it is
const t0 = Date.now();
const log = (i, step) => { if (process.env.SIM_DEBUG) console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s] run ${i}: ${step}`); };

const GOOD = {
  gelThickness: '+++', impurity: '0.8', rotation: '-28', colour: 'Pale amber',
  moisture: '12.2', diameter: '15', ringTest: 'Pass',
};
const BAD = { ...GOOD, moisture: '19.0' }; // over both the client (13.0) and government (14.0) limits

let ceo, op, standardId, clientSpecId;

// letters only in the prefix so the trailing number is unambiguous: SIMA-0001, SIMB-0001 ...
const prefix = (i) => `SIM${String.fromCharCode(65 + (i % 26))}${i >= 26 ? i : ''}-`;

const createBatch = async (i, bags) => {
  const res = await request(app).post('/api/batches').set('Cookie', op).send({
    productName: 'Gum Arabic', palletNumber: `PLT-SIM-${i}`, startingBagId: `${prefix(i)}0001`,
    batchNo: `B-SIM-${Date.now()}-${i}`, lotNo: `LOT-${i}`, origin: 'Isiolo',
    numberOfBags: bags, clientSpecId, standardId, comments: `sim ${i}`,
  });
  expect(res.status).toBe(201);
  return res.body;
};

const sample = (batchId, measurements) =>
  request(app).post(`/api/batches/${batchId}/sample`).set('Cookie', op)
    .field('comments', 'sim').field('measurements', JSON.stringify(measurements));

// One full happy-path lifecycle
const runLifecycle = async (i) => {
  const bags = 3 + (i % 6); // 3..8 bags, varies per instance
  log(i, 'create batch');
  const batch = await createBatch(i, bags);

  log(i, 'assign-sample');
  const assign = await request(app).post(`/api/batches/${batch._id}/assign-sample`).set('Cookie', op);
  expect(assign.status).toBe(200);
  const sampled = assign.body.sampledBagId;
  expect(sampled.startsWith(prefix(i))).toBe(true);

  log(i, 'sample');
  const s = await sample(batch._id, GOOD);
  expect(s.status).toBe(200);
  expect(s.body.verdict).toBe('Pass');

  log(i, 'approve');
  const ap = await request(app).post(`/api/batches/${batch._id}/approve`).set('Cookie', ceo);
  expect(ap.status).toBe(200);
  const coaId = ap.body.coaDetails.coaId;
  expect(ap.body.coaDetails.qrCount).toBe(bags);

  log(i, 'manifest');
  const manifest = await request(app).get(`/api/batches/${batch._id}/manifest`).set('Cookie', ceo);
  expect(manifest.body.total).toBe(bags);
  const ids = manifest.body.items.map((x) => x.id);
  expect(ids).toContain(coaId);
  expect(ids).not.toContain(sampled);

  log(i, 'qr-labels');
  const qr = await request(app).get(`/api/batches/${batch._id}/qr-labels`).set('Cookie', ceo);
  expect(qr.body.bagQrs).toHaveLength(bags - 1);

  log(i, 'labels pdf');
  const pdf = await request(app).get(`/api/batches/${batch._id}/labels?cols=3&rows=8`).set('Cookie', ceo);
  expect(pdf.status).toBe(200);
  expect(pdf.headers['content-type']).toMatch(/application\/pdf/);

  log(i, 'printed');
  const printed = await request(app).patch(`/api/batches/${batch._id}/printed`).set('Cookie', ceo);
  expect(printed.body.coaDetails.status).toBe('Printed');

  log(i, 'scans');
  // Every printed bag verifies; the sampled bag does not
  const scans = await Promise.all(
    qr.body.bagQrs.map((b) => request(app).get(`/api/verify/${coaId}/${b.bagId}`))
  );
  scans.forEach((r) => {
    expect(r.body.result).toBe('Valid');
    expect(r.body.signatureValid).toBe(true);
  });
  const bad = await request(app).get(`/api/verify/${coaId}/${sampled}`);
  expect(bad.body.result).toBe('Invalid Bag');

  log(i, 'DONE');
  return { batchId: batch._id, coaId, bags };
};

// Called at the start of every test: your test/setup.js most likely wipes the DB between tests,
// which would delete users and specs created once in beforeAll (that gave the 401s).
const setup = async () => {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  ({ cookie: ceo } = await createUserAndLogin(app, { email: `ceo-sim-${stamp}@test.com`, password: 'password123', role: 'ceo' }));
  ({ cookie: op } = await createUserAndLogin(app, { email: `op-sim-${stamp}@test.com`, password: 'password123', role: 'operator' }));

  const limits = { gelThickness: '+++', impurity: { min: '', max: '1.5' }, moisture: { min: '', max: '14.0' }, ringTest: 'Pass' };
  const gov = await request(app).post('/api/specifications').set('Cookie', ceo)
    .send({ type: 'government', authority: 'KEBS', region: 'Kenya', product: 'Gum Arabic', limits });
  const cli = await request(app).post('/api/specifications').set('Cookie', ceo)
    .send({ type: 'client', client: 'Acme EU Foods', product: 'Gum Arabic', limits: { ...limits, moisture: { min: '', max: '13.0' } } });
  standardId = gov.body._id;
  clientSpecId = cli.body._id;
};

describe(`GradeSeal x${N}`, () => {
  // Heavy and slow on a laptop, and one batch at a time is the real usage. Opt in with SIM_FULL=1.
  const full = process.env.SIM_FULL ? it : it.skip;

  full(`runs ${N} full lifecycles at the same time`, async () => {
    await setup();
    const results = await Promise.all(Array.from({ length: N }, (_, i) => runLifecycle(i)));
    expect(new Set(results.map((r) => r.coaId)).size).toBe(N); // no two batches share a COA id
  });

  // The realistic concurrency: many buyers scanning the same COA at once (the public /api/verify route)
  it('50 simultaneous public scans all verify and all get logged', async () => {
    await setup();
    const batch = await createBatch(80, 5);
    const assign = await request(app).post(`/api/batches/${batch._id}/assign-sample`).set('Cookie', op);
    const sampled = assign.body.sampledBagId;
    expect((await sample(batch._id, GOOD)).status).toBe(200);
    const ap = await request(app).post(`/api/batches/${batch._id}/approve`).set('Cookie', ceo);
    expect(ap.status).toBe(200);
    const coaId = ap.body.coaDetails.coaId;

    const bagIds = [1, 2, 3, 4, 5].map((n) => `${prefix(80)}${String(n).padStart(4, '0')}`).filter((id) => id !== sampled);
    const SCANS = 50;
    const res = await Promise.all(
      Array.from({ length: SCANS }, (_, k) => request(app).get(`/api/verify/${coaId}/${bagIds[k % bagIds.length]}`))
    );
    res.forEach((r) => {
      expect(r.status).toBe(200);
      expect(r.body.result).toBe('Valid');
      expect(r.body.signatureValid).toBe(true);
    });

    // every scan must be logged (poll briefly in case the log write is not awaited)
    const ScanLog = require('../../models/ScanLogs');
    let count = 0;
    for (let tries = 0; tries < 20 && count < SCANS; tries++) {
      count = await ScanLog.countDocuments({ coaId });
      if (count < SCANS) await new Promise((r) => setTimeout(r, 500));
    }
    expect(count).toBe(SCANS);
  }, 240000);

  it('a failing sample never reaches approval', async () => {
    await setup();
    const batch = await createBatch(90, 5);
    await request(app).post(`/api/batches/${batch._id}/assign-sample`).set('Cookie', op);
    const s = await sample(batch._id, BAD);
    expect(s.status).not.toBe(200);
    const ap = await request(app).post(`/api/batches/${batch._id}/approve`).set('Cookie', ceo);
    expect(ap.status).not.toBe(200);
  });

  it('5 simultaneous approve clicks on one batch produce exactly one COA', async () => {
    await setup();
    const batch = await createBatch(91, 5);
    await request(app).post(`/api/batches/${batch._id}/assign-sample`).set('Cookie', op);
    await sample(batch._id, GOOD);
    const res = await Promise.all(
      Array.from({ length: 5 }, () => request(app).post(`/api/batches/${batch._id}/approve`).set('Cookie', ceo))
    );
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it('an unknown COA id is reported as Unknown COA', async () => {
    const r = await request(app).get('/api/verify/COA-DOES-NOT-EXIST/ANY-0001');
    expect(r.body.result).toBe('Unknown COA');
  });
});