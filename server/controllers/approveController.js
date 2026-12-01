// controllers/approveController.js
const Batch = require('../models/Batch');
const User = require('../models/User');
const { signCoa } = require('../utils/coaSigner');
const { actor } = require('../utils/roleTitles');
const { asyncHandler, throwError } = require('../utils/errorHandler');

exports.approveBatch = asyncHandler(async (req, res) => {
  const doc = await Batch.findById(req.params.id)
    .populate('clientSpecId', 'client product limits grade')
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

const batch = doc.toObject();
const coaId = `COA-${batch.batchNo}-${batch.lotNo}`;

  // Signature images live on the user (select:false, so they are never sent around by accident).
  // They are copied into the COA now, so changing a signature later never alters an issued certificate.
  const approver = actor(req.user);
  const analystId = batch.analyzedBy && batch.analyzedBy.userId;
  const [analystUser, approverUser] = await Promise.all([
    analystId ? User.findById(analystId).select('+signature').lean() : null,
    User.findById(req.user.id).select('+signature').lean(),
  ]);

  // 1. Complete snapshot of everything the certificate prints. Every field is signed.
  const coaData = {
    signatureVersion: 3,
    coaId,
    issuedAt: new Date().toISOString(),               // approval date
    product: batch.productName,
    origin: batch.origin,
    batchNo: batch.batchNo,
    lotNo: batch.lotNo,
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

    // new in version 3
    grade: batch.clientSpecId.grade || '',
    sampleSize: batch.sampleSize || '100g',
    remarks: batch.sampleComments || '',
    resultsEnteredAt: batch.resultsEnteredAt ? new Date(batch.resultsEnteredAt).toISOString() : null,
    sampledBy: batch.sampledBy ? { name: batch.sampledBy.name, title: batch.sampledBy.title } : null,
    analyzedBy: batch.analyzedBy ? { name: batch.analyzedBy.name, title: batch.analyzedBy.title } : null,
    approvedBy: { name: approver.name, title: approver.title },
    analystSignature: (analystUser && analystUser.signature) || null,
    approverSignature: (approverUser && approverUser.signature) || null,
  };

  // 2. Sign (never issue an unsigned COA)
  coaData.signature = signCoa(coaData);
  if (!coaData.signature) throwError('Signing key not configured', 500);

  // 3. Atomic save: only succeeds if still Pending Approval (blocks double-click races)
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

  // Never send the signature images back to the browser in the approve response
  const out = updated.toObject();
  if (out.coaDetails && out.coaDetails.coaData) {
    out.coaDetails.coaData.analystSignature = undefined;
    out.coaDetails.coaData.approverSignature = undefined;
  }
  res.status(200).json(out);
});