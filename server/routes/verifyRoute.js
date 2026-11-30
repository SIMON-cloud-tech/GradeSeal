// routes/verifyRoute.js — KEEP PUBLIC
const rateLimit = require('express-rate-limit');
const express = require('express');
const router = express.Router();
const { verifyScan, verifyPdf } = require('../controllers/verifyController');

// PDF download is rate-limited to prevent abuse. 
// The QR scan endpoint is not rate-limited, 
// because it is expected to be hit by many buyers in a short time.
const pdfLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  skip: () => process.env.NODE_ENV === 'test',
});

// No authMiddleware. No requireRole. This is intentional.
router.get('/:coaId/pdf', pdfLimiter, verifyPdf);
router.get('/:coaId', verifyScan);
router.get('/:coaId/:bagId', verifyScan);

module.exports = router;