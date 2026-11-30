// controllers/approveController.js
const Batch = require('../models/Batch');
const { signCoa } = require('../utils/coaSigner');
const { asyncHandler, throwError } = require('../utils/errorHandler');

exports.approveBatch = asyncHandler(async (req, res) => {
  const doc = await Batch.findById(req.params.id)
    .populate('clientSpecId', 'client product limits')
    .populate('standardId', 'authority region limits');

  if (!doc) throwError('Batch not found', 404);
  if (doc.qcStatus !== 'Pending Approval') throwError(`Cannot approve. Status: ${doc.qcStatus}`, 400);
  if (doc.verdict !== 'Pass') throwError('Cannot approve a failed sample', 400);
  if (!doc.sampledBagId) throwError('No sampled bag recorded for this batch', 400);
  if (!doc.clientSpecId || !doc.standardId) {
    throwError('The client specification or government standard for this batch no longer exists', 400);
  }

  const baseUrl = process.env.PUBLIC_URL || (process.env.NODE_ENV === 'production' ? null : 'http://localhost:5173');
  if (!baseUrl) throwError('PUBLIC_URL is not configured', 500);

  const batch = doc.toObject(); // plain object: safe to sign and store
  const coaId = `COA-${batch.batchNo}`;

  // 1. Complete snapshot of everything the certificate states. Every field here is signed, and the
  //    PDF is later rebuilt from exactly this, so editing a specification afterwards cannot change it.
  const coaData = {
    signatureVersion: 2,
    coaId,
    issuedAt: new Date().toISOString(),
    product: batch.productName,
    origin: batch.origin,
    batchNo: batch.batchNo,
    lotNo: batch.lotNo,
    palletNumber: batch.palletNumber,
    startingBagId: batch.startingBagId,
    numberOfBags: batch.numberOfBags,
    sampledBagId: batch.sampledBagId,
    measurements: batch.measurements || {},
    verdict: batch.verdict,
    clientName: batch.clientSpecId.client,
    clientLimits: batch.clientSpecId.limits || {},
    standardAuthority: batch.standardId.authority,
    standardRegion: batch.standardId.region,
    standardLimits: batch.standardId.limits || {},
  };

  // 2. Sign (never issue an unsigned COA)
  coaData.signature = signCoa(coaData);
  if (!coaData.signature) throwError('Signing key not configured', 500);

  // 3. Atomic save: only succeeds if still Pending Approval (blocks double-click races).
  //    No PDF is built or uploaded here: it is generated on demand from coaData.
  const updated = await Batch.findOneAndUpdate(
    { _id: doc._id, qcStatus: 'Pending Approval' },
    {
      $set: {
        qcStatus: 'Approved',
        coaDetails: {
          coaId,
          verifyBaseUrl: baseUrl,
          coaData,
          qrCount: batch.numberOfBags,
          status: 'Approved',
          generatedAt: new Date(),
        },
      },
    },
    { returnDocument: 'after' }
  );

  if (!updated) throwError('Batch was already approved', 409);

  res.status(200).json(updated);
});