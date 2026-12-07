// controllers/scanLogController.js
const ScanLog = require('../models/ScanLogs');
const Batch = require('../models/Batch');
const { listBagIds } = require('../utils/bagId');
const { asyncHandler, throwError } = require('../utils/errorHandler');

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clean = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Catch Google Read Aloud, link previewers (WhatsApp/Facebook), and crawlers
const BOT_REGEX = /Google-Read-Aloud|Googlebot|bingbot|bot|crawler|spider|preview|WhatsApp|facebookexternalhit|HeadlessChrome/i;

// Lightweight built-in User-Agent cleaner (No npm install needed)
const parseDevice = (ua) => {
  if (!ua) return 'Unknown Device';
  let os = 'Unknown OS';
  if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';

  return `${os} • ${browser}`;
};

// Resolve IP to City & Country (Free, zero-dependency)
const lookupIp = async (ip) => {
  try {
    const cleanIp = (ip || '').replace(/^::ffff:/, '');
    if (!cleanIp || cleanIp === '127.0.0.1' || cleanIp === '::1') return null;

    const res = await fetch(`http://ip-api.com{cleanIp}?fields=status,countryCode,city`, {
      signal: AbortSignal.timeout(2000),
    });
    const data = await res.json();
    if (data.status === 'success') {
      return {
        city: data.city || 'Unknown',
        country: data.countryCode || 'Unknown',
      };
    }
  } catch { /* Fallback silently if lookup times out */ }
  return null;
};

// @desc    Get scan logs (admin dashboard)
// @route   GET /api/scanlogs?search=
exports.getScanLogs = asyncHandler(async (req, res) => {
  // Automatically cleans out existing Google-Read-Aloud / bot rows from MongoDB
  await ScanLog.deleteMany({
    device: { $regex: BOT_REGEX },
  });

  const search = clean(req.query.search);
  let query = {};

  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    query = {
      $or: [
        { coaId: rx },
        { bagId: rx },
        { result: rx },
        { 'location.country': rx },
        { 'location.city': rx },
      ],
    };
  }

  const logs = await ScanLog.find(query)
    .sort({ scannedAt: -1 })
    .limit(500)
    .lean();

  res.status(200).json(logs);
});

// @desc    Log a scan (Public: called by the verify page when a QR is opened)
// @route   POST /api/scanlogs
exports.createScanLog = asyncHandler(async (req, res) => {
  const coaId = clean(req.body.coaId, 100);
  const bagId = clean(req.body.bagId, 100);
  const rawUA = clean(req.get('user-agent'), 500);

  if (!coaId) throwError('COA ID is required', 400);

  // 1. Ignore Google-Read-Aloud and link previewers silently
  if (BOT_REGEX.test(rawUA)) {
    return res.status(200).json({ message: 'Bot request ignored', ignored: true });
  }

  // 2. Validate Batch & Bag ID
  let result = 'Unknown COA';
  const batch = await Batch.findOne({ 'coaDetails.coaId': coaId })
    .select('qcStatus startingBagId numberOfBags sampledBagId');

  if (batch) {
    if (batch.qcStatus === 'Recalled') {
      result = 'Recalled';
    } else {
      result = 'Valid';
      if (bagId) {
        let inRange = false;
        try {
          inRange = listBagIds(batch.startingBagId, batch.numberOfBags).includes(bagId);
        } catch { /* malformed startingBagId */ }
        if (!inRange || bagId === batch.sampledBagId) result = 'Invalid Bag';
      }
    }
  }

  // 3. Resolve Location & Clean Device Name
  const ipData = await lookupIp(req.ip);
  const city = ipData?.city || clean(req.body.city) || 'Unknown';
  const country = ipData?.country || clean(req.body.country) || 'Unknown';
  const cleanDevice = parseDevice(rawUA);

  // 4. Track Repeat Scans for the same Bag ID
  let scanCount = 1;
  if (bagId && result === 'Valid') {
    const previousScans = await ScanLog.countDocuments({ coaId, bagId });
    scanCount = previousScans + 1;
    if (scanCount > 1) {
      result = `Valid (Scan #${scanCount})`;
    }
  }

  await ScanLog.create({
    coaId,
    bagId,
    result,
    location: {
      city,
      country,
      ip: req.ip,
    },
    device: cleanDevice,
  });

  res.status(201).json({ message: 'Scan logged successfully', result, scanCount });
});
