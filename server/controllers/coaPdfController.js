// controllers/coaPdfController.js
const mongoose = require('mongoose');
const Batch = require('../models/Batch');
const { renderCoaPdf, sendPdf } = require('../utils/coaPdf');
const { asyncHandler, throwError } = require('../utils/errorHandler');

// @desc    Build the COA PDF on demand from the signed data stored on the batch (staff)
// @route   GET /api/batches/:id/coa.pdf
exports.getCoaPdf = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throwError('COA not found', 404);

  const batch = await Batch.findById(req.params.id).select('coaDetails').lean();
  const details = batch && batch.coaDetails;
  if (!details || !details.coaData) throwError('This batch has no COA yet', 404);

  // Pass the data to the renderer
    // Everything on the certificate (including both signatures) comes from the signed coaData
  const pdf = await renderCoaPdf(details.coaData, details.verifyBaseUrl);
  sendPdf(res, details.coaId, pdf);
});