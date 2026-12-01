// models/Batch.js
const mongoose = require('mongoose');

const batchSchema = new mongoose.Schema({
  // ── Core Batch Info ──
  batchNo: { type: String, required: true, trim: true },   // no longer unique on its own
  lotNo: { type: String, required: true, trim: true },
  lotKey: { type: String },                                // "batch|lot" in lower case: the uniqueness key
  productName: { type: String, required: true, trim: true },
  origin: { type: String, required: true, trim: true },
  startingBagId: { type: String, required: true, trim: true },
  numberOfBags: { type: Number, required: true, min: 1 },
  comments: { type: String, default: '' },

  // ── Lifecycle Status ──
  qcStatus: {
    type: String,
    enum: ['Awaiting Sample', 'Pending Approval', 'Approved', 'Recalled'],
    default: 'Awaiting Sample'
  },

  // ── References to specs (chosen when the batch is created) ──
  clientSpecId: { type: mongoose.Schema.Types.ObjectId, ref: 'Specification', required: true },
  standardId:   { type: mongoose.Schema.Types.ObjectId, ref: 'Specification', required: true },

  // ── Sampling & Wet-Chem Results ──
  sampledBagId: { type: String },   // drawn at random by the server when "Sample" is clicked
  sampleImageUrl: { type: String },
  sampleComments: { type: String },
  discrepancyNote: { type: String },   // set when a sample passes only one of the two specs
  measurements: {
    gelThickness: { type: String },
    impurity: { type: String },
    rotation: { type: String },
    colour: { type: [String] },
    moisture: { type: String },
    diameter: { type: String },
    ringTest: { type: String }
  },
  verdict: { type: String, enum: ['Pass', 'Fail'] },
  sampleSize: { type: String, default: '100g' },
  resultsEnteredAt: { type: Date },
  sampledBy:  { userId: mongoose.Schema.Types.ObjectId, name: String, title: String },
  analyzedBy: { userId: mongoose.Schema.Types.ObjectId, name: String, title: String },

  // ── COA & Print Assets (filled on Approve) ──
  // QR images are NOT stored. They are regenerated on demand from
  // coaId + verifyBaseUrl + startingBagId/numberOfBags/sampledBagId.
  coaDetails: {
    coaId: { type: String },
    qrCount: { type: Number },
    verifyBaseUrl: { type: String },                  // domain printed into the QRs at approval time
    coaData: { type: mongoose.Schema.Types.Mixed },   // signed COA object: signature + exact issuedAt
    status: { type: String, enum: ['Pending Signature', 'Approved', 'Printed'] },
    generatedAt: { type: Date },
    lastPrintedAt: { type: Date }                     // set by PATCH /api/batches/:id/printed
  }
}, { timestamps: true });

batchSchema.index({ lotKey: 1 }, { unique: true, partialFilterExpression: { lotKey: { $type: 'string' } } });
batchSchema.index({ batchNo: 1 });
batchSchema.index({ 'coaDetails.coaId': 1 }, { unique: true, partialFilterExpression: { 'coaDetails.coaId': { $type: 'string' } } });

module.exports = mongoose.model('Batch', batchSchema);