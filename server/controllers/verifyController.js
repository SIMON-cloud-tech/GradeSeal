// controllers/verifyController.js
// PUBLIC endpoints hit by the verify page when someone scans a QR code.
// They decide the result on the server, log the scan, and return only what a buyer may see.
const Batch = require('../models/Batch');
const ScanLog = require('../models/ScanLogs');
const { listBagIds } = require('../utils/bagId');
const { verifyCoaSignature } = require('../utils/coaSigner');
const { renderCoaPdf, sendPdf } = require('../utils/coaPdf');
const { asyncHandler, throwError } = require('../utils/errorHandler');

const clean = (v, max = 100) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// @route GET /api/verify/:coaId            (certificate QR)
// @route GET /api/verify/:coaId/:bagId     (bag QR)
exports.verifyScan = asyncHandler(async (req, res) => {
  const coaId = clean(req.params.coaId);
  const bagId = clean(req.params.bagId);

  const batch = await Batch.findOne({ 'coaDetails.coaId': coaId }).lean();
  // What was signed at approval. Older COAs may lack some fields, so the live batch is the fallback.
  const snap = (batch && batch.coaDetails && batch.coaDetails.coaData) || {};

  let result = 'Unknown COA';
  if (batch) {
    if (batch.qcStatus === 'Recalled') {
      result = 'Recalled';
    } else {
      result = 'Valid';
      if (bagId) {
        let inRange = false;
        try {
          inRange = listBagIds(
            snap.startingBagId ?? batch.startingBagId,
            Number(snap.numberOfBags ?? batch.numberOfBags)
          ).includes(bagId);
        } catch { /* malformed startingBagId: treat as not in range */ }
        // The sampled bag never gets a label, so a scan of it is suspicious too
        if (!inRange || bagId === (snap.sampledBagId ?? batch.sampledBagId)) result = 'Invalid Bag';
      }
    }
  }

  // Log every scan (including fake ones). A logging failure must never break verification.
  try {
    await ScanLog.create({
      coaId,
      bagId,
      result,
      location: {
        city: 'Unknown',
        country: clean(req.get('cf-ipcountry'), 10) || 'Unknown', // only present behind Cloudflare
        ip: req.ip,
      },
      device: clean(req.get('user-agent'), 200) || 'Unknown Device',
    });
  } catch (err) {
    console.error('Scan log failed:', err.message);
  }

  res.set('Cache-Control', 'no-store');

  // Never reveal batch details for unknown or suspicious scans
  if (result !== 'Valid') {
    return res.status(200).json({ result, coaId, bagId: bagId || null });
  }

  res.status(200).json({
    result,
    coaId,
    bagId: bagId || null,
    product: snap.product ?? batch.productName,
    origin: snap.origin ?? batch.origin,
    batchNo: snap.batchNo ?? batch.batchNo,
    lotNo: snap.lotNo ?? batch.lotNo,
    verdict: snap.verdict ?? batch.verdict,
    issuedAt: snap.issuedAt || batch.coaDetails.generatedAt || null,
    measurements: snap.measurements ?? batch.measurements ?? {},
    pdfAvailable: Boolean(batch.coaDetails.coaData),
    signatureValid: verifyCoaSignature(snap), // true | false | null (could not be checked)
  });
});

// @desc    The certificate PDF for a buyer who scanned a valid QR. Built on demand, never stored.
// @route   GET /api/verify/:coaId/pdf
exports.verifyPdf = asyncHandler(async (req, res) => {
  const coaId = clean(req.params.coaId);
  const batch = await Batch.findOne({ 'coaDetails.coaId': coaId }).select('qcStatus coaDetails').lean();

  if (!batch || !batch.coaDetails || !batch.coaDetails.coaData) throwError('Certificate not found', 404);
  if (batch.qcStatus === 'Recalled') throwError('This batch has been recalled', 403);
  // Never print an official-looking certificate from data that fails its own signature
  if (verifyCoaSignature(batch.coaDetails.coaData) === false) throwError('This certificate failed verification', 409);

  const pdf = await renderCoaPdf(batch.coaDetails.coaData, batch.coaDetails.verifyBaseUrl);
  sendPdf(res, batch.coaDetails.coaId, pdf);
});