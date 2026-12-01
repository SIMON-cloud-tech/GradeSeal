// server/test/integration/e2e-workflow.test.js
// The whole current system, start to finish:
//   signatures -> specs -> batch + lots -> sample -> approve (v3 signed COA) -> staff PDF built on demand
//   -> QR manifest / labels (bags count DOWN) -> print -> public scan -> tamper -> recall
const crypto = require('node:crypto');

// 1. Signing keys must exist before any server module loads
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
process.env.ED25519_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });
process.env.ED25519_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' });

// 2. REAL pdfkit, wrapped so the test can see every image and every text string drawn onto a PDF.
//    (The real file is required by path because jest.config maps the name 'pdfkit' to a mock.)
const mockImageCalls = [];
const mockTextCalls = [];
jest.mock('pdfkit', () => {
  const Real = jest.requireActual('../../node_modules/pdfkit');
  return function SpyDoc(...args) {
    const doc = new Real(...args);
    const image = doc.image.bind(doc);
    const text = doc.text.bind(doc);
    doc.image = (...a) => { mockImageCalls.push(a); return image(...a); };
    doc.text = (...a) => { mockTextCalls.push(String(a[0])); return text(...a); };
    return doc;
  };
});

// 3. Cloudinary is only used for the optional sample photo; nothing here uploads one
jest.mock('../../utils/uploadToCloudinary', () => {
  const fn = jest.fn(async () => 'https://cloudinary.test/photo.jpg');
  fn.uploadToCloudinary = fn;
  return fn;
});

const request = require('supertest');
const app = require('../../server');
const Batch = require('../../models/Batch');
const User = require('../../models/User');
const ScanLog = require('../../models/ScanLogs');
const { verifyCoaSignature } = require('../../utils/coaSigner');
const { createUserAndLogin } = require('../helpers/authHelper');

jest.setTimeout(600000); // many requests in one test; remote databases are slow

// A real 1x1 PNG: valid for the signature endpoint and for pdfkit
const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const api = (method, url, cookie) => {
  const r = request(app)[method](url);
  return cookie ? r.set('Cookie', cookie) : r;
};

// Collect a binary response (a PDF) into a Buffer
const binary = (res, cb) => {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

const makeUser = async (role, name) => {
  const email = `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`;
  const { cookie } = await createUserAndLogin(app, { email, password: 'password123', role });
  await User.updateOne({ email }, { $set: { name } }); // the certificate prints this name
  return { cookie, email };
};

describe('GradeSeal full end-to-end lifecycle (batch + lots, v3 signed COA)', () => {
  it('runs signatures -> specs -> lots -> sample -> approve -> PDF -> labels -> print -> scan -> tamper -> recall', async () => {
    // ───────────── STEP 0: people ─────────────
    const ceo = await makeUser('ceo', 'Chief Boss');
    const qa = await makeUser('qa', 'Sylvia Nambaso Lemomo');
    const op = await makeUser('operator', 'Simon Mwangangi');

    // ───────────── STEP 1: signatures (saved once, reused forever) ─────────────
    expect((await api('put', '/api/profile/signature', op.cookie).send({ signature: SIG })).status).toBe(200);
    expect((await api('put', '/api/profile/signature', qa.cookie).send({ signature: SIG })).status).toBe(200);
    expect((await api('put', '/api/profile/signature').send({ signature: SIG })).status).toBe(401);
    expect((await api('put', '/api/profile/signature', op.cookie).send({ signature: 'data:image/svg+xml;base64,AAAA' })).status).toBe(400);
    expect((await api('put', '/api/profile/signature', op.cookie).send({ signature: '<script>alert(1)</script>' })).status).toBe(400);
    expect((await api('put', '/api/profile/signature', op.cookie).send({ signature: { $gt: '' } })).status).toBe(400);

    // The signature image is never sent back by normal endpoints
    const profile = await api('get', '/api/profile', op.cookie);
    expect(profile.status).toBe(200);
    expect(JSON.stringify(profile.body)).not.toContain('data:image');

    // ───────────── STEP 2: specifications ─────────────
    // Government standard has NO colour limit (an empty list must mean "not specified", not "fail everything")
    const gov = await api('post', '/api/specifications', ceo.cookie).send({
      type: 'government', authority: 'KEBS', region: 'Kenya', product: 'Gum Arabic',
      limits: {
        gelThickness: '+++',
        impurity: { min: '', max: '1.5' },
        moisture: { min: '', max: '14.0' },
        rotation: { min: '-35', max: '-20' },
        ringTest: 'Pass',
      },
    });
    expect(gov.status).toBe(201);
    const standardId = gov.body._id;

    const client = await api('post', '/api/specifications', ceo.cookie).send({
      type: 'client', client: 'Acme EU Foods', grade: 'A', product: 'Gum Arabic',
      limits: {
        gelThickness: '+++',
        impurity: { min: '', max: '1.0' },
        moisture: { min: '', max: '13.0' },
        rotation: { min: '-34', max: '-20' },
        colour: ['pale amber', 'amber'],
        ringTest: 'Pass',
      },
    });
    expect(client.status).toBe(201);
    expect(client.body.grade).toBe('A');
    const clientSpecId = client.body._id;

    // ───────────── STEP 3: batch + lots ─────────────
    const lotBody = (batchNo, lotNo, extra = {}) => ({
      productName: 'Gum Arabic', startingBagId: 'BAG-0005', batchNo, lotNo, origin: 'Isiolo',
      numberOfBags: 5, clientSpecId, standardId, comments: 'Clean amber tears', ...extra,
    });
    const createLot = (batchNo, lotNo, extra) => api('post', '/api/batches', op.cookie).send(lotBody(batchNo, lotNo, extra));

    const lot1 = await createLot('B-E2E-001', 'LOT-1');
    expect(lot1.status).toBe(201);
    expect(lot1.body.qcStatus).toBe('Awaiting Sample');
    expect(lot1.body.palletNumber).toBeUndefined();
    const batchId = lot1.body._id;

    // A second lot in the same batch is fine
    const lot2 = await createLot('B-E2E-001', 'LOT-2');
    expect(lot2.status).toBe(201);

    // The same lot number in ANOTHER batch is fine
    expect((await createLot('B-E2E-002', 'LOT-1')).status).toBe(201);

    // The same batch + lot twice is not, even with different capitals or spaces around it
    const dup = await createLot(' b-e2e-001 ', 'lot-1');
    expect(dup.status).toBe(409);
    expect(dup.body.message).toMatch(/already exists/i);

    // Characters that would break the QR link are refused
    expect((await createLot('B/1', 'LOT-1')).status).toBe(400);
    expect((await createLot('B-E2E-003', 'LOT 1')).status).toBe(400);

    // Bags count DOWN, so the top bag number must be at least the number of bags
    expect((await createLot('B-E2E-004', 'LOT-1', { startingBagId: 'BAG-0003' })).status).toBe(400);

    // ───────────── STEP 4: sampling ─────────────
    const assign = await api('post', `/api/batches/${batchId}/assign-sample`, op.cookie);
    expect(assign.status).toBe(200);
    const sampledBagId = assign.body.sampledBagId;
    expect(sampledBagId).toMatch(/^BAG-000[1-5]$/);
    expect(assign.body.sampledBy.name).toBe('Simon Mwangangi');
    expect(assign.body.sampledBy.title).toBe('QC Intern');

    // Drawing again never re-rolls the bag
    const again = await api('post', `/api/batches/${batchId}/assign-sample`, op.cookie);
    expect(again.body.sampledBagId).toBe(sampledBagId);

    // ───────────── STEP 5: wet-chem results ─────────────
    const sample = await api('post', `/api/batches/${batchId}/sample`, op.cookie)
      .field('comments', 'Lab verified, within both KEBS and Acme EU limits')
      .field('measurements', JSON.stringify({
        gelThickness: '+++', impurity: '0.8', rotation: '-28', colour: 'Pale amber',
        moisture: '12.2', diameter: '15', ringTest: 'Pass',
      }));
    expect(sample.status).toBe(200);
    expect(sample.body.qcStatus).toBe('Pending Approval');
    expect(sample.body.verdict).toBe('Pass');
    expect(sample.body.analyzedBy.name).toBe('Simon Mwangangi');
    expect(sample.body.resultsEnteredAt).toBeTruthy();
    expect(sample.body.sampleSize).toBe('100g');
    // Passed BOTH specs, so there is no review note (this also proves an empty government colour list is "not specified")
    expect(sample.body.discrepancyNote).toBeFalsy();

    // ───────────── STEP 6: approval ─────────────
    // An operator may not approve
    expect((await api('post', `/api/batches/${batchId}/approve`, op.cookie)).status).toBe(403);

    const approve = await api('post', `/api/batches/${batchId}/approve`, qa.cookie);
    expect(approve.status).toBe(200);
    expect(approve.body.qcStatus).toBe('Approved');
    const coaId = approve.body.coaDetails.coaId;
    expect(coaId).toBe('COA-B-E2E-001-LOT-1');
    expect(approve.body.coaDetails.qrCount).toBe(5);
    expect(approve.body.coaDetails.pdfUrl).toBeUndefined(); // no PDF is stored anywhere
    expect(JSON.stringify(approve.body)).not.toContain('data:image'); // signature images are not sent back

    // Approving twice is refused
    expect((await api('post', `/api/batches/${batchId}/approve`, qa.cookie)).status).toBe(400);

    // What was stored: a complete v3 snapshot, signed
    const stored = (await Batch.findById(batchId).lean()).coaDetails.coaData;
    expect(stored.signatureVersion).toBe(3);
    expect(stored.grade).toBe('A');
    expect(stored.sampleSize).toBe('100g');
    expect(stored.lotNo).toBe('LOT-1');
    expect(stored.palletNumber).toBeUndefined();
    expect(stored.clientName).toBe('Acme EU Foods');
    expect(stored.analyzedBy).toEqual({ name: 'Simon Mwangangi', title: 'QC Intern' });
    expect(stored.approvedBy).toEqual({ name: 'Sylvia Nambaso Lemomo', title: 'Quality Assurance Manager' });
    expect(stored.analystSignature).toBe(SIG);
    expect(stored.approverSignature).toBe(SIG);
    expect(stored.resultsEnteredAt).toBeTruthy();
    expect(verifyCoaSignature(stored)).toBe(true);

    // Lot 2 is untouched by lot 1's approval
    const other = await Batch.findById(lot2.body._id).lean();
    expect(other.qcStatus).toBe('Awaiting Sample');
    expect(other.coaDetails && other.coaDetails.coaId).toBeFalsy();

    // The batch list never carries signature images
    const list = await api('get', '/api/batches', qa.cookie);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain('data:image');

    // ───────────── STEP 7: the certificate PDF, built on demand (staff only) ─────────────
    expect((await api('get', `/api/batches/${batchId}/coa.pdf`)).status).toBe(401);
    expect((await api('get', '/api/batches/not-an-id/coa.pdf', qa.cookie)).status).toBe(404);
    expect((await api('get', `/api/batches/${lot2.body._id}/coa.pdf`, qa.cookie)).status).toBe(404); // lot 2 has no COA yet

    mockImageCalls.length = 0;
    mockTextCalls.length = 0;
    const pdf = await api('get', `/api/batches/${batchId}/coa.pdf`, qa.cookie).buffer(true).parse(binary);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/application\/pdf/);
    expect(pdf.headers['cache-control']).toMatch(/no-store/);
    expect(pdf.body.slice(0, 5).toString()).toBe('%PDF-');

    // The certificate shows the real stored data, not placeholders
    const drawn = mockTextCalls.join('\n');
    expect(drawn).toContain(coaId);
    expect(drawn).toContain('Name: Simon Mwangangi');
    expect(drawn).toContain('Name: Sylvia Nambaso Lemomo');
    expect(drawn).toContain('Analyzed by (Signature): QC Intern');
    expect(drawn).toContain('Approved by (QA/Lab Manager): Quality Assurance Manager');
    expect(drawn).toContain('-28°');            // rotation with the degree sign
    expect(drawn).toContain('-34° to -20°');    // the CLIENT limit, not the government one
    expect(drawn).toContain('100g');
    expect(mockTextCalls).toContain('A');       // grade
    expect(mockImageCalls.length).toBeGreaterThanOrEqual(3); // QR + analyst signature + approver signature

    // An operator may open it too; a failing id never leaks anything
    expect((await api('get', `/api/batches/${batchId}/coa.pdf`, op.cookie)).status).toBe(200);

    // ───────────── STEP 8: print manifest (bags count DOWN, sampled bag gets no sticker) ─────────────
    const manifest = await api('get', `/api/batches/${batchId}/manifest`, qa.cookie);
    expect(manifest.status).toBe(200);
    expect(manifest.body.total).toBe(5);
    expect(manifest.body.pdfUrl).toBeUndefined();
    const ids = manifest.body.items.map((i) => i.id);
    expect(ids[0]).toBe(coaId);
    expect(ids.slice(1)).toEqual(
      ['BAG-0005', 'BAG-0004', 'BAG-0003', 'BAG-0002', 'BAG-0001'].filter((b) => b !== sampledBagId)
    );
    expect(ids).not.toContain(sampledBagId);

    // ───────────── STEP 9: QR data URLs ─────────────
    const qr = await api('get', `/api/batches/${batchId}/qr-labels`, qa.cookie);
    expect(qr.status).toBe(200);
    expect(qr.body.coaQr.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(qr.body.bagQrs).toHaveLength(4);
    qr.body.bagQrs.forEach((b) => {
      expect(b.dataUrl).toMatch(/^data:image\/png;base64,/);
      expect(b.qrUrl).toContain(`/verify/${coaId}/${b.bagId}`);
      expect(b.bagId).not.toBe(sampledBagId);
    });

    // ───────────── STEP 10: label sheet PDF draws every QR ─────────────
    mockImageCalls.length = 0;
    const sheet = await api('get', `/api/batches/${batchId}/labels?cols=3&rows=8`, qa.cookie).buffer(true).parse(binary);
    expect(sheet.status).toBe(200);
    expect(sheet.headers['content-type']).toMatch(/application\/pdf/);
    expect(mockImageCalls).toHaveLength(5); // 1 certificate QR + 4 bag QRs

    // ───────────── STEP 11: mark printed ─────────────
    const printed = await api('patch', `/api/batches/${batchId}/printed`, qa.cookie);
    expect(printed.status).toBe(200);
    expect(printed.body.coaDetails.status).toBe('Printed');

    // ───────────── STEP 12: public scans (no login) ─────────────
    const goodBag = qr.body.bagQrs[0].bagId;
    const scanOk = await api('get', `/api/verify/${coaId}/${goodBag}`);
    expect(scanOk.status).toBe(200);
    expect(scanOk.body.result).toBe('Valid');
    expect(scanOk.body.signatureValid).toBe(true);
    expect(scanOk.body.lotNo).toBe('LOT-1');
    expect(scanOk.body.product).toBe('Gum Arabic');
    expect(scanOk.body.pdfUrl).toBeUndefined();
    expect(scanOk.body.pdfAvailable).toBeUndefined(); // the certificate is NOT public

    const scanSampled = await api('get', `/api/verify/${coaId}/${sampledBagId}`);
    expect(scanSampled.body.result).toBe('Invalid Bag'); // opened in the lab, never labelled
    expect(scanSampled.body.product).toBeUndefined();   // nothing leaks on a bad scan

    expect((await api('get', `/api/verify/${coaId}/BAG-0006`)).body.result).toBe('Invalid Bag'); // outside the lot
    expect((await api('get', `/api/verify/${coaId}`)).body.result).toBe('Valid');                // certificate QR
    expect((await api('get', '/api/verify/COA-DOES-NOT-EXIST')).body.result).toBe('Unknown COA');

    // There is no public PDF: that path is just "a bag called pdf", and it is not a bag of this lot
    const fakePdf = await api('get', `/api/verify/${coaId}/pdf`);
    expect(fakePdf.status).toBe(200);
    expect(fakePdf.headers['content-type']).toMatch(/json/);
    expect(fakePdf.body.result).toBe('Invalid Bag');

    // Every scan was logged: 5 scans of this COA above
    expect(await ScanLog.countDocuments({ coaId })).toBe(5);

    // ───────────── STEP 13: tampering is caught ─────────────
    await Batch.updateOne({ _id: batchId }, { $set: { 'coaDetails.coaData.approvedBy.name': 'Someone Else' } });
    const tampered = await api('get', `/api/verify/${coaId}/${goodBag}`);
    expect(tampered.body.signatureValid).toBe(false);

    // ───────────── STEP 14: recall ─────────────
    expect((await api('put', `/api/batches/${batchId}/status`, op.cookie).send({ qcStatus: 'Recalled' })).status).toBe(403);
    const recall = await api('put', `/api/batches/${batchId}/status`, qa.cookie).send({ qcStatus: 'Recalled' });
    expect(recall.status).toBe(200);
    expect(recall.body.qcStatus).toBe('Recalled');
    expect((await api('get', `/api/verify/${coaId}/${goodBag}`)).body.result).toBe('Recalled');
  });

  it('applies the either-spec rule: passing one spec is enough, failing both is rejected', async () => {
    const ceo = await makeUser('ceo', 'Chief Boss');
    const op = await makeUser('operator', 'Simon Mwangangi');

    const gov = await api('post', '/api/specifications', ceo.cookie).send({
      type: 'government', authority: 'KEBS', region: 'Kenya', product: 'Gum Arabic',
      limits: { impurity: { min: '', max: '1.5' } },
    });
    const client = await api('post', '/api/specifications', ceo.cookie).send({
      type: 'client', client: 'Acme EU Foods', grade: 'A', product: 'Gum Arabic',
      limits: { impurity: { min: '', max: '1.0' } },
    });
    expect(gov.status).toBe(201);
    expect(client.status).toBe(201);

    const newLot = async (lotNo) => {
      const r = await api('post', '/api/batches', op.cookie).send({
        productName: 'Gum Arabic', startingBagId: 'BAG-0010', batchNo: 'B-RULE-1', lotNo, origin: 'Isiolo',
        numberOfBags: 3, clientSpecId: client.body._id, standardId: gov.body._id,
      });
      expect(r.status).toBe(201);
      expect((await api('post', `/api/batches/${r.body._id}/assign-sample`, op.cookie)).status).toBe(200);
      return r.body._id;
    };
    const submit = (id, impurity) => api('post', `/api/batches/${id}/sample`, op.cookie)
      .field('measurements', JSON.stringify({ impurity }));

    // 1.2 fails the client (max 1.0) but passes the government standard (max 1.5): accepted, with a note
    const partial = await submit(await newLot('LOT-A'), '1.2');
    expect(partial.status).toBe(200);
    expect(partial.body.verdict).toBe('Pass');
    expect(partial.body.discrepancyNote).toMatch(/Government standard but failed Client/);

    // 9 fails both: rejected, and the lot stays "Awaiting Sample"
    const lotB = await newLot('LOT-B');
    const both = await submit(lotB, '9');
    expect(both.status).toBe(400);
    expect(both.body.message).toMatch(/failed both/i);
    expect((await Batch.findById(lotB).lean()).qcStatus).toBe('Awaiting Sample');
  });

  it('keeps the public scan page open to everyone and the staff routes closed', async () => {
    // No login needed to scan (an unknown COA is still a clean 200 answer)
    const scan = await api('get', '/api/verify/COA-NOPE/BAG-0001');
    expect(scan.status).toBe(200);
    expect(scan.body.result).toBe('Unknown COA');

    // Staff routes need a login
    expect((await api('get', '/api/batches')).status).toBe(401);
    expect((await api('post', '/api/batches')).status).toBe(401);
    expect((await api('get', '/api/batches/507f1f77bcf86cd799439011/coa.pdf')).status).toBe(401);

    // A buyer account cannot open a certificate PDF or create anything
    const buyer = await makeUser('buyer', 'Some Buyer');
    expect((await api('get', '/api/batches/507f1f77bcf86cd799439011/coa.pdf', buyer.cookie)).status).toBe(403);
    expect((await api('post', '/api/batches', buyer.cookie).send({})).status).toBe(403);
  });
});