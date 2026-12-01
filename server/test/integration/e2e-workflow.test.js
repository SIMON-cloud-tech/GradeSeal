// server/test/integration/e2e-workflow.test.js
const crypto = require('node:crypto');

// 1. Ensure Ed25519 signing keys exist before loading server modules
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
process.env.ED25519_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });
process.env.ED25519_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' });

// 2. Spy-enabled PDFKit mock so we can count exact QR images drawn onto the PDF
const mockImageCalls = [];
jest.mock('pdfkit', () => {
  const { EventEmitter } = require('node:events');
  return jest.fn().mockImplementation(() => {
    const doc = new EventEmitter();
    let pipedDest = null;
    const chain = () => doc;

    Object.assign(doc, {
      x: 50,
      y: 50,
      pipe(dest) { pipedDest = dest; return dest; },
      addPage: chain,
      save: chain,
      restore: chain,
      lineWidth: chain,
      strokeColor: chain,
      dash: chain,
      undash: chain,
      rect: chain,
      stroke: chain,
      image: jest.fn((...args) => { mockImageCalls.push(args); return doc; }),
      fillColor: chain,
      font: chain,
      fontSize: chain,
      text: chain,
      moveDown: chain,
      end() {
        const buf = Buffer.from('%PDF-1.4 mock-label-sheet');
        doc.emit('data', buf);
        doc.emit('end');
        if (pipedDest) {
          if (typeof pipedDest.write === 'function') pipedDest.write(buf);
          if (typeof pipedDest.end === 'function') pipedDest.end();
        }
        return doc;
      },
    });
    return doc;
  });
});

// 3. Mock Cloudinary upload
jest.mock('../../utils/uploadToCloudinary', () => ({
  uploadToCloudinary: jest.fn(async () => 'https://cloudinary.com'),
  uploadPdfToCloudinary: jest.fn(async (_buf, coaId) => `https://cloudinary.com{coaId}.pdf`),
}));

const request = require('supertest');
const app = require('../../server');
const User = require('../../models/User');
const { createUserAndLogin } = require('../helpers/authHelper');

const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('GradeSeal Full End-to-End Lifecycle (Role Separation)', () => {
  it('allows Simon (Operator) to create & sample, blocks him from approving, and lets Zipporah (CEO) approve', async () => {
    mockImageCalls.length = 0;

    // ── STEP 0: Create Zipporah (CEO), Sylvia (QA), and Simon (Operator) ──
    const zipporahEmail = `zipporah-${Date.now()}@test.com`;
    const { cookie: ceoCookie } = await createUserAndLogin(app, {
      email: zipporahEmail,
      password: 'password123',
      role: 'ceo',
    });
    await User.updateOne({ email: zipporahEmail }, { $set: { name: 'Zipporah Sadler' } });

    const sylviaEmail = `sylvia-${Date.now()}@test.com`;
    await createUserAndLogin(app, {
      email: sylviaEmail,
      password: 'password123',
      role: 'qa',
    });
    await User.updateOne({ email: sylviaEmail }, { $set: { name: 'Sylvia Haryes' } });

    const simonEmail = `simon-${Date.now()}@test.com`;
    const { cookie: opCookie } = await createUserAndLogin(app, {
      email: simonEmail,
      password: 'password123',
      role: 'operator',
    });
    await User.updateOne({ email: simonEmail }, { $set: { name: 'Simon Mwangangi' } });

    // Save signatures for Simon and Zipporah
    await request(app).put('/api/profile/signature').set('Cookie', opCookie).send({ signature: SIG });
    await request(app).put('/api/profile/signature').set('Cookie', ceoCookie).send({ signature: SIG });

    // ── STEP 1: Zipporah creates Government Standard ──
    const govRes = await request(app)
      .post('/api/specifications')
      .set('Cookie', ceoCookie)
      .send({
        type: 'government',
        authority: 'KEBS',
        region: 'Kenya',
        product: 'Gum Arabic',
        limits: {
          gelThickness: '+++',
          impurity: { min: '', max: '1.5' },
          moisture: { min: '', max: '14.0' },
          colour: ['Pale amber'],
          ringTest: 'Pass',
        },
      });
    expect(govRes.status).toBe(201);
    const standardId = govRes.body._id;

    // ── STEP 2: Zipporah creates Client Specification ──
    const clientRes = await request(app)
      .post('/api/specifications')
      .set('Cookie', ceoCookie)
      .send({
        type: 'client',
        client: 'Acme EU Foods',
        product: 'Gum Arabic',
        limits: {
          gelThickness: '+++',
          impurity: { min: '', max: '1.0' },
          moisture: { min: '', max: '13.0' },
          colour: ['Pale amber'],
          ringTest: 'Pass',
        },
      });
    expect(clientRes.status).toBe(201);
    const clientSpecId = clientRes.body._id;

    // ── STEP 3: Simon (Operator) creates Batch & Lot ──
    const batchRes = await request(app)
      .post('/api/batches')
      .set('Cookie', opCookie)
      .send({
        productName: 'Gum Arabic',
        palletNumber: 'PLT-2026-01',
        startingBagId: 'BAG-0005',
        batchNo: 'B-E2E-001',
        lotNo: 'LOT-99',
        origin: 'Isiolo',
        numberOfBags: 5,
        clientSpecId,
        standardId,
        comments: 'Clean amber tears',
      });
    expect(batchRes.status).toBe(201);
    expect(batchRes.body.qcStatus).toBe('Awaiting Sample');
    const batchId = batchRes.body._id;

    // ── STEP 4: Simon draws random bag to sample ──
    const assignRes = await request(app)
      .post(`/api/batches/${batchId}/assign-sample`)
      .set('Cookie', opCookie);
    expect(assignRes.status).toBe(200);
    const sampledBagId = assignRes.body.sampledBagId;
    expect(sampledBagId).toMatch(/^BAG-000[1-5]$/);

    // ── STEP 5: Simon submits lab measurements ──
    const sampleRes = await request(app)
      .post(`/api/batches/${batchId}/sample`)
      .set('Cookie', opCookie)
      .field('comments', 'Lab verified by Simon, within both KEBS and Acme EU limits')
      .field('measurements', JSON.stringify({
        gelThickness: '+++',
        impurity: '0.8',
        rotation: '-28',
        colour: 'Pale amber',
        moisture: '12.2',
        diameter: '15',
        ringTest: 'Pass',
      }));
    expect(sampleRes.status).toBe(200);
    expect(sampleRes.body.qcStatus).toBe('Pending Approval');
    expect(sampleRes.body.verdict).toBe('Pass');

    // ── STEP 5B: Verify Simon (Operator) CANNOT approve his own batch ──
    const blockedApproveRes = await request(app)
      .post(`/api/batches/${batchId}/approve`)
      .set('Cookie', opCookie);
    expect(blockedApproveRes.status).toBe(403);

    // ── STEP 6: Zipporah (CEO) approves batch & generates signed COA ──
    const approveRes = await request(app)
      .post(`/api/batches/${batchId}/approve`)
      .set('Cookie', ceoCookie);
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.qcStatus).toBe('Approved');

    const coaId = approveRes.body.coaDetails.coaId;
    const coaData = approveRes.body.coaDetails.coaData;
    expect(coaId).toBe('COA-B-E2E-001-LOT-99');
    expect(approveRes.body.coaDetails.qrCount).toBe(5);

    // Verify Simon is recorded as analyst and Zipporah is recorded as approver
    expect(coaData.sampledBy.name).toBe('Simon Mwangangi');
    expect(coaData.analyzedBy.name).toBe('Simon Mwangangi');
    expect(coaData.approvedBy.name).toBe('Zipporah Sadler');

    // ── STEP 7: Inspect Print Manifest & Verify Sampled Bag Is Excluded ──
    const manifestRes = await request(app)
      .get(`/api/batches/${batchId}/manifest`)
      .set('Cookie', ceoCookie);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.body.total).toBe(5);

    const printedIds = manifestRes.body.items.map((item) => item.id);
    expect(printedIds).toContain(coaId);
    expect(printedIds).not.toContain(sampledBagId);

    // ── STEP 8: Generate QR Data URLs & Verify Every Bag Payload ──
    const qrJsonRes = await request(app)
      .get(`/api/batches/${batchId}/qr-labels`)
      .set('Cookie', ceoCookie);
    expect(qrJsonRes.status).toBe(200);
    expect(qrJsonRes.body.coaQr.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(qrJsonRes.body.bagQrs).toHaveLength(4);
    qrJsonRes.body.bagQrs.forEach((bag) => {
      expect(bag.dataUrl).toMatch(/^data:image\/png;base64,/);
      expect(bag.id).not.toBe(sampledBagId);
    });

    // ── STEP 9: Generate Printable PDF Sheet & Prove All 5 QRs Were Drawn ──
    mockImageCalls.length = 0;
    const pdfRes = await request(app)
      .get(`/api/batches/${batchId}/labels?cols=3&rows=8`)
      .set('Cookie', ceoCookie);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toMatch(/application\/pdf/);
    expect(mockImageCalls).toHaveLength(5);

    // ── STEP 10: Mark Labels as Printed ──
    const printRes = await request(app)
      .patch(`/api/batches/${batchId}/printed`)
      .set('Cookie', ceoCookie);
    expect(printRes.status).toBe(200);
    expect(printRes.body.coaDetails.status).toBe('Printed');

    // ── STEP 11: Simulate Public Buyer Scanning a Printed Bag QR ──
    const validBagId = qrJsonRes.body.bagQrs[0].bagId;
    expect(validBagId).toBeTruthy();
    const scanValidRes = await request(app).get(`/api/verify/${coaId}/${validBagId}`);
    expect(scanValidRes.status).toBe(200);
  });
});
