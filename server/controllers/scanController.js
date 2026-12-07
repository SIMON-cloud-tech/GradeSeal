// controllers/scanController.js
const ScanLog = require('../models/ScanLogs');
const Batch = require('../models/Batch');
const { listBagIds } = require('../utils/bagId');
const { asyncHandler, throwError } = require('../utils/errorHandler');

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clean = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Catch bots, link previewers (WhatsApp/Facebook/LinkedIn), and Google's Read-Aloud fetcher
const BOT_REGEX = /google-read-aloud|googlebot|bingbot|bot|crawler|spider|preview|whatsapp|facebookexternalhit|headlesschrome|slurp|yandex|baiduspider|duckduckbot|semrush|ahrefs/i;

// Parse raw User-Agent into "OS • Browser"
const parseDevice = (ua) => {
  if (!ua) return 'Unknown Device';

  // 1. Determine OS
  let os = 'Unknown OS';
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  // 2. Determine Browser
  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/CriOS/i.test(ua)) browser = 'Chrome';  // iOS Chrome
  else if (/FxiOS/i.test(ua)) browser = 'Firefox'; // iOS Firefox
  else if (/Chrome\//i.test(ua) && !/Edg|OPR/i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua) && !/FxiOS/i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome|CriOS/i.test(ua)) browser = 'Safari';

  return `${os} • ${browser}`;
};

// Resolve IP to City & Country via HTTPS
const lookupIp = async (ip) => {
  try {
    const cleanIp = String(ip || '').replace(/^::ffff:/, '').split(',')[0].trim();

    // Skip private / loopback IPs — they never geolocate
    if (
      !cleanIp ||
      cleanIp === '127.0.0.1' ||
      cleanIp === '::1' ||
      cleanIp.startsWith('10.') ||
      cleanIp.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(cleanIp)
    ) {
      return null;
    }

    // Fetch from ipwho.is (fixed missing slash)
    const res = await fetch(`https://ipwho.is/${cleanIp}`);
    if (!res.ok) return null;

    const data = await res.json();
    if (!data || data.success !== true) return null;

    return {
      city: data.city || 'Unknown',
      country: data.country_code || 'Unknown',
    };
  } catch (err) {
    console.warn('IP lookup failed:', err.message);
    return null;
  }
};

// @desc    Get scan logs (admin dashboard)
// @route   GET /api/scanlogs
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

  const logs = await ScanLog.find(query).sort({ scannedAt: -1 }).limit(500).lean();
  res.status(200).json(logs);
});

// @desc    Log a scan (Public: called by the verify page when a QR is opened)
// @route   POST /api/scanlogs
exports.createScanLog = asyncHandler(async (req, res) => {
  const rawUA = req.get('user-agent') || '';

  // 1. Reject bots, link previewers, and custom UAs (like curl or python scripts) immediately.
  // Almost all real browsers contain "Mozilla" in their UA.
  if (!rawUA.includes('Mozilla') || BOT_REGEX.test(rawUA)) {
    console.log('🤖 Ignored bot:', rawUA.slice(0, 80));
    return res.status(200).json({ message: 'Bot ignored', ignored: true });
  }

  const coaId = clean(req.body.coaId, 100);
  const bagId = clean(req.body.bagId, 100);
  if (!coaId) throwError('COA ID is required', 400);

  // 2. Dedup: identical (coaId, bagId, ip) within 10s → drop
  const tenSecondsAgo = new Date(Date.now() - 10000);
  const recent = await ScanLog.findOne({
    coaId,
    bagId,
    'location.ip': req.ip,
    scannedAt: { $gte: tenSecondsAgo },
  }).lean();

  if (recent) {
    return res.status(200).json({ message: 'Duplicate ignored', ignored: true });
  }

  // 3. Determine the result (Valid, Recalled, Invalid Bag, Unknown COA)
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

  // 4. Resolve Location & Clean Device Name
  const geo = await lookupIp(req.ip);
  const device = parseDevice(rawUA);

  // Log for debugging in Render Live Logs
  console.log('📍 Scan:', { coaId, bagId, result, ip: req.ip, geo, device });

  await ScanLog.create({
    coaId,
    bagId,
    result,
    location: {
      city: geo?.city || clean(req.body.city) || 'Unknown',
      country: geo?.country || clean(req.body.country) || 'Unknown',
      ip: req.ip,
    },
    device,
  });

  res.status(201).json({ message: 'Scan logged successfully', result });
});
