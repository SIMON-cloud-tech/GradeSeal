// models/User.js
const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 100,
  },
  email: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    lowercase: true,
  },
  password: {
    type: String,
    required: true, // bcrypt hash, never plain text
  },
  role: {
    type: String,
    enum: ['ceo', 'qa', 'operator', 'buyer'],
    default: 'operator',
    required: true,
  },
  status: {
    type: String,
    enum: ['active', 'suspended'],
    default: 'active',
    required: true,
  },
  // PNG data URL drawn on the signature pad. select:false = never returned unless asked for by name
  signature: { type: String, select: false },
}, { timestamps: true });

module.exports = mongoose.model('User', userSchema);