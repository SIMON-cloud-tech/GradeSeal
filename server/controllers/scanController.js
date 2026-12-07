// controllers/scanLogController.js
const ScanLog = require('../models/ScanLogs');
const Batch = require('../models/Batch');
const { listBagIds } = require('../utils/bagId');
const { asyncHandler, throwError } = require('../utils/errorHandler');

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clean = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Catch Google Read Aloud, link previewers (WhatsApp/Facebook), and crawlers
const BOT_REGEX = /Google-Read-Aloud|Googlebot|bingbot|bot|crawler|spider|preview|WhatsApp|facebookexternalhit|HeadlessChrome/i;

// Lightweight built-in User-Agent cleaner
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

// Resolve IP to City & Country via HTTPS
const lookupIp = async (ip) => {
  try {
    const cleanIp = (ip || '').replace(/^::ffff:/, '').split(',')[0].trim();
    if (!cleanIp || cleanIp === '127.0.0.1' || cleanIp === '::1') return null;

    const res = await fetch('https://ipwho.is' + cleanIp);
    const data = await res.json();
    if (data && data.success) {
      return {
        city: data.city || 'Unknown',
        country: data.country_code || 'Unknown',
      };
    }
  } catch (err) {
    // Fallback silently if IP lookup fails
  }
  return null;
};

// @desc    Get scan logs (admin dashboard)
// @route   GET /api/scanlogs?search=
exports.getScanLogs = asyncHandler(async (req, res) => {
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

  // 1b. Prevent React double-mount / rapid refresh duplicate logs within 15 seconds
  const fifteenSecondsAgo = new Date(Date.now() - 15000);
  const recentDuplicate = await ScanLog.findOne({
    coaId,
    bagId,
    'location.ip': req.ip,
    scannedAt: { $gte: fifteenSecondsAgo },
  }).lean();

  if (recentDuplicate) {
    return res.status(200).json({ message: 'Duplicate scan ignored', ignored: true });
  }
  
  // 2. Validate Batch & Bag ID (Matches strict schema enum)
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

  res.status(201).json({ message: 'Scan logged successfully', result });
});
