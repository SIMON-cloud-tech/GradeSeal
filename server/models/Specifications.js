// models/Specification.js
const mongoose = require('mongoose');

// Sub-schema for the 8 parameter limits
const limitsSchema = new mongoose.Schema({
  gelThickness: { type: String, default: '' }, // '+++', '++', '+'
  
  // Changed from String to Number for correct math comparisons
  impurity:  { min: Number, max: Number }, 
  rotation:  { min: Number, max: Number }, 
  moisture:  { min: Number, max: Number }, 
  diameter:  { min: Number, max: Number }, 
  
  colour: { type: [String], default: [] },
  ringTest:  { type: String, default: '' } // 'Pass', 'Fail'
}, { _id: false });

// Auto-swap Min and Max if they are entered backwards
limitsSchema.pre('save', function(next) {
  const numericFields = ['impurity', 'rotation', 'moisture', 'diameter'];
  
  numericFields.forEach(field => {
    if (this[field] && this[field].min != null && this[field].max != null) {
      if (this[field].min > this[field].max) {
        // Swap them
        const temp = this[field].min;
        this[field].min = this[field].max;
        this[field].max = temp;
      }
    }
  });
});

const specSchema = new mongoose.Schema({
  type: {
    type: String,
    enum: ['client', 'government'],
    required: true
  },
  
  // ── Client Spec Fields ──
  client: { type: String, trim: true }, // e.g. "Acme EU"
  
  // ── Government Standard Fields ──
  authority: { type: String, trim: true }, // e.g. "KEBS"
  region: { type: String, trim: true },    // e.g. "Kenya"
  
  // ── Shared Fields ──
  product: { type: String, required: true, trim: true }, // e.g. "Gum Arabic"
  
  limits: { type: limitsSchema, required: true }
  
}, { timestamps: true });

// Index for faster lookups
specSchema.index({ type: 1, product: 1 });

module.exports = mongoose.model('Specification', specSchema);