// models/Specification.js
const mongoose = require('mongoose');

// Sub-schema for the 8 parameter limits
const limitsSchema = new mongoose.Schema({
  gelThickness: { type: [String], default: [] },
  impurity:  { min: Number, max: Number },
  rotation:  { min: Number, max: Number },
  moisture:  { min: Number, max: Number },
  diameter:  { min: Number, max: Number },
  colour: { type: [String], default: [] },
  ringTest:  { type: String, default: '' } // 'Pass', 'Fail'
}, { _id: false });

const specSchema = new mongoose.Schema({
  type: {
    type: String,
    enum: ['client', 'government'],
    required: true
  },
  // ── Client Spec Fields ──
  client: { type: String, trim: true },
  grade: { type: String, trim: true },
  // ── Government Standard Fields ──
  authority: { type: String, trim: true },
  region: { type: String, trim: true },
  // ── Shared Fields ──
  product: { type: String, required: true, trim: true },
  limits: { type: limitsSchema, required: true }
}, { timestamps: true });

// Auto-swap Min and Max if they are entered backwards (no `next` needed)
specSchema.pre('save', function() {
  if (!this.limits) return;

  const numericFields = ['impurity', 'rotation', 'moisture', 'diameter'];
  numericFields.forEach(field => {
    const range = this.limits[field];
    if (range && range.min != null && range.max != null && range.min > range.max) {
      const temp = range.min;
      range.min = range.max;
      range.max = temp;
    }
  });
});

// Index for faster lookups
specSchema.index({ type: 1, product: 1 });

module.exports = mongoose.model('Specification', specSchema);
