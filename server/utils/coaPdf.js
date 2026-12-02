// utils/coaPdf.js
// Draws the Acacia EPZ Certificate of Analysis. Layout, colours and sizes mirror the Word template.
// DATA lines are marked "DATA" and are unchanged from your version; this file only changes the design.
const fs = require('node:fs');
const path = require('node:path');
const PDFDocument = require('pdfkit');
const { generateQR } = require('./qrGenerator');

const ASSETS = path.join(__dirname, '..', 'assets');
const LOGO = path.join(ASSETS, 'acacia-logo.png');
const FONTS = {
  regular: path.join(ASSETS, 'fonts', 'Carlito-Regular.ttf'), // Carlito = Calibri-compatible, has ≤ α ° — –
  bold: path.join(ASSETS, 'fonts', 'Carlito-Bold.ttf'),
  italic: path.join(ASSETS, 'fonts', 'Carlito-Italic.ttf'),
};

// Template colours
const GREEN = '#1B5E20';
const INK = '#231F20';
const GREY = '#6E6E6E';
const BORDER = '#BFBFBF';
const STRIPE = '#F2F2F2';

// Company details printed in the header
const COMPANY = { name1: 'ACACIA EPZ', name2: 'LIMITED', phone: '+254 794 711 190', email: 'info@acacia-epz.com' };
const FOOTER = 'This Certificate of Analysis is issued for internal quality-control purposes and applies only to the sample tested';

// Rotation is stored as a number (e.g. -32 or "-32"): print it with the degree sign, and "+" for positive values
const fmtRotation = (v) => {
  if (v === undefined || v === null || v === '') return '—';
  const s = String(v).trim();
  if (s.includes('°')) return s;
  const n = Number(s);
  if (Number.isNaN(n)) return s;
  return `${n > 0 ? '+' : ''}${n}°`;
};

// dd/mm/yyyy in Nairobi time, from a stored ISO date
const fmtDate = (v) => {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-GB', { timeZone: 'Africa/Nairobi' });
};
// "Name - Title" for the Sampled By / Analyzed By cells
const person = (p) => (p && p.name ? `${p.name}${p.title ? ` - ${p.title}` : ''}` : '—');
// Signature images are stored as PNG data URLs
const sigBuffer = (v) => {
  try { return typeof v === 'string' && v.startsWith('data:image') ? Buffer.from(v.split(',')[1], 'base64') : null; }
  catch { return null; }
};

const stripSlash = (u) => String(u).replace(/\/+$/, '');

// NEW: gel thickness wording for each grade
const GEL_TEXT = { '+': '(+) Thin', '++': '(++) Medium', '+++': '(+++) Thick' };

// NEW: diameter result. Stored as "1-40" (a size range) and printed as "1–40 mm"; a single number prints as "40 mm"
const fmtDiameter = (v) => {
  if (!v) return '—';
  const n = String(v).match(/\d+(?:\.\d+)?/g);
  if (!n) return String(v);
  return n.length === 1 || n[0] === n[n.length - 1] ? `${n[0]} mm` : `${n[0]}–${n[n.length - 1]} mm`;
};

// DATA: Format a limit to match your template style
const fmtLimit = (l, paramKey) => {
  if (l === undefined || l === null || l === '') return '—';
  if (paramKey === 'colour') return 'Glassy, Light Brown, or Amber';
  // UPDATED: built from the accepted grades saved on the spec (e.g. ['++','+++'] -> "(++) Medium or (+++) Thick")
  if (paramKey === 'gelThickness') {
    const list = (Array.isArray(l) ? l : [l]).filter(Boolean).map((g) => GEL_TEXT[g] || g);
    return list.length ? list.join(' or ') : '—';
  }
  if (typeof l === 'object') {
    const min = l.min !== undefined && l.min !== null && l.min !== '' ? l.min : null;
    const max = l.max !== undefined && l.max !== null && l.max !== '' ? l.max : null;
    const deg = paramKey === 'rotation' ? '°' : '';
    const u = paramKey === 'diameter' ? ' mm' : ''; // NEW: unit on the diameter limits
    if (min !== null && max !== null) return `${min}${deg} to ${max}${deg}${u}`;
    if (max !== null) return `≤ ${max}${deg}${u}`;
    if (min !== null) return `≥ ${min}${deg}${u}`;
    return '—';
  }
  return String(l);
};

const renderCoaPdf = async (coaData, verifyBaseUrl, signatureBase64 = null) => {
  const c = coaData || {};
  const measurements = c.measurements || {};
  const clientLimits = c.clientLimits ?? {};

  const verifyUrl = `${stripSlash(verifyBaseUrl || '')}/verify/${c.coaId}`;
  const qrBuf = Buffer.from((await generateQR(verifyUrl)).split(',')[1], 'base64');

  // DATA: rows (unchanged)
  const ROWS = [
    { label: 'Specific Rotation [α]D', result: fmtRotation(measurements.rotation), spec: fmtLimit(clientLimits.rotation, 'rotation'), conforms: c.verdict === 'Pass' ? 'Y' : 'N' },
    { label: 'Gel Thickness', result: measurements.gelThickness || '—', spec: fmtLimit(clientLimits.gelThickness, 'gelThickness'), conforms: c.verdict === 'Pass' ? 'Y' : 'N' },
    { label: 'Colour', result: measurements.colour ? (Array.isArray(measurements.colour) ? measurements.colour : [measurements.colour]).map((v) => String(v).replace(/\b\w/g, (ch) => ch.toUpperCase())).join(', ') : '—', spec: fmtLimit(clientLimits.colour, 'colour'), conforms: c.verdict === 'Pass' ? 'Y' : 'N' },
    { label: 'Moisture Content', result: measurements.moisture || '—', spec: fmtLimit(clientLimits.moisture, 'moisture'), conforms: c.verdict === 'Pass' ? 'Y' : 'N' },
    { label: '% Impurity', result: measurements.impurity || '—', spec: fmtLimit(clientLimits.impurity, 'impurity'), conforms: c.verdict === 'Pass' ? 'Y' : 'N' },
    // UPDATED: diameter prints as a range, e.g. "1–40 mm"
    { label: 'Diameter (Size Uniformity)', result: fmtDiameter(measurements.diameter), spec: fmtLimit(clientLimits.diameter, 'diameter'), conforms: c.verdict === 'Pass' ? 'Y' : 'N' },
    { label: 'Stability', result: measurements.stability || 'Stable', spec: 'Stable — no visible degradation', conforms: 'Y' },
  ];

  return new Promise((resolve, reject) => {
    // bottom margin 0 so the footer can sit at the very bottom without PDFKit starting a new page
    const pdf = new PDFDocument({ size: 'A4', margins: { top: 35, left: 35, right: 35, bottom: 0 } });
    const chunks = [];
    pdf.on('data', (d) => chunks.push(d));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);

    // Fonts: Carlito if all three files load, otherwise the built-in Helvetica (the layout is identical).
    // A missing or corrupt font file never breaks the certificate.
    let fontsOk = false;
    try {
      if (Object.values(FONTS).every((f) => fs.existsSync(f))) {
        pdf.registerFont('R', FONTS.regular);
        pdf.registerFont('B', FONTS.bold);
        pdf.registerFont('I', FONTS.italic);
        pdf.font('R'); pdf.font('B'); pdf.font('I'); // forces the files to load now, so a bad file throws here
        fontsOk = true;
      }
    } catch (err) {
      console.error('COA fonts could not be loaded, using Helvetica:', err.message);
    }
    if (!fontsOk) {
      pdf.registerFont('R', 'Helvetica');
      pdf.registerFont('B', 'Helvetica-Bold');
      pdf.registerFont('I', 'Helvetica-Oblique');
    }
    // Helvetica cannot draw these symbols, so swap them for plain text when it is in use
    const safe = (v) => {
      const t = String(v);
      return fontsOk ? t : t.replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/α/g, 'a');
    };

    const L = 35;
    const W = pdf.page.width - 70; // 525pt, same as the template's 10500 twips
    const R = L + W;
    const BODY = 9;
    const PAD = 6;

    const txt = (s, x, y, o = {}) => {
      pdf.font(o.font || 'R').fontSize(o.size || BODY).fillColor(o.color || INK);
      pdf.text(safe(s), x, y, { lineBreak: o.width !== undefined, ...o });
    };

    // A bordered table cell. Text is centred vertically.
    const cell = (x, y, w, h, s, o = {}) => {
      pdf.rect(x, y, w, h).fillColor(o.fill || '#ffffff').fill();
      pdf.rect(x, y, w, h).lineWidth(0.5).strokeColor(o.border || BORDER).stroke();
      if (s === undefined || s === null || s === '') return;
      pdf.font(o.font || 'R').fontSize(o.size || BODY);
      const th = pdf.heightOfString(safe(s), { width: w - PAD * 2 });
      pdf.fillColor(o.color || INK).text(safe(s), x + PAD, y + (h - th) / 2, { width: w - PAD * 2, align: o.align || 'left' });
    };

    // Height a row needs for its tallest cell
    const rowH = (cells, min) => {
      let h = min;
      cells.forEach(({ s, w, font }) => {
        pdf.font(font || 'R').fontSize(BODY);
        h = Math.max(h, pdf.heightOfString(safe(s ?? ''), { width: w - PAD * 2 }) + 10);
      });
      return h;
    };

    // Section heading: green bold text with a thin grey rule under it
    const heading = (s, y) => {
      txt(s, L, y, { font: 'B', size: 10, color: GREEN });
      pdf.moveTo(L, y + 15).lineTo(R, y + 15).lineWidth(0.5).strokeColor(BORDER).stroke();
      return y + 22;
    };

    // Green tick drawn as a vector (no font needed). `ticked` false draws an empty box.
    const checkbox = (x, y, ticked) => {
      pdf.rect(x, y, 10, 10).lineWidth(0.8).strokeColor(INK).stroke();
      if (ticked) {
        pdf.save().lineWidth(1.8).lineCap('round').lineJoin('round').strokeColor('#16A34A')
          .moveTo(x + 2, y + 5.5).lineTo(x + 4.2, y + 8).lineTo(x + 8.4, y + 2.2).stroke().restore();
      }
    };

    // ── 1. HEADER: logo, company name, contact ──
    if (fs.existsSync(LOGO)) pdf.image(LOGO, L, 38, { fit: [97.5, 46] });
    txt(COMPANY.name1, L + 145, 53, { font: 'B', size: 11 });
    txt(COMPANY.name2, L + 145, 66, { font: 'B', size: 11 });
    txt(COMPANY.phone, R - 150, 55, { size: 8, color: GREY, width: 150, align: 'right' });
    txt(COMPANY.email, R - 150, 66, { size: 8, color: GREY, width: 150, align: 'right' });

    // ── 2. TITLE BAR ──
    pdf.rect(L, 100, W, 26).fillColor(INK).fill();
    pdf.font('B').fontSize(12).fillColor('#ffffff')
      .text('CERTIFICATE OF ANALYSIS', L, 107, { width: W, align: 'center', characterSpacing: 3 });

    // ── 3. SAMPLE INFORMATION ──
    let y = heading('SAMPLE INFORMATION', 142);
    const iw = [77.5, 185, 77.5, 185];
    const info = [
      ['COA No:', c.coaId, 'Date Issued:', fmtDate(c.issuedAt)],
      ['Sample / Batch No:', c.batchNo, 'Date Sampled:', fmtDate(c.resultsEnteredAt)],
      ['Product Name:', c.product, 'Origin:', c.origin],
      ['Grade:', c.grade || '—', 'Sample Size:', c.sampleSize || '—'],
      ['Sampled By:', person(c.sampledBy), 'Analyzed By:', person(c.analyzedBy)],
    ];
    info.forEach((r) => {
      const h = rowH(r.map((s, i) => ({ s, w: iw[i], font: i % 2 === 0 ? 'B' : 'R' })), 22);
      let x = L;
      r.forEach((s, i) => {
        cell(x, y, iw[i], h, s, { font: i % 2 === 0 ? 'B' : 'R', fill: i % 2 === 0 ? STRIPE : '#ffffff' });
        x += iw[i];
      });
      y += h;
    });

    // ── 4. TEST RESULTS ──
    y = heading('TEST RESULTS', y + 14);
    const rw = [130, 190, 100, 105];
    const heads = ['PARAMETER', 'SPECIFICATION', 'RESULT', 'CONFORMS(Y/N)'];
    let x = L;
    heads.forEach((h, i) => {
      cell(x, y, rw[i], 22, h, { font: 'B', color: '#ffffff', fill: GREEN, border: GREEN, align: i >= 2 ? 'center' : 'left' });
      x += rw[i];
    });
    y += 22;
    ROWS.forEach((row, idx) => {
      const vals = [row.label, row.spec, row.result, row.conforms];
      const h = rowH(vals.map((s, i) => ({ s, w: rw[i], font: i === 0 ? 'B' : 'R' })), 22);
      const fill = idx % 2 === 1 ? STRIPE : '#ffffff';
      let cx = L;
      vals.forEach((s, i) => {
        cell(cx, y, rw[i], h, s, { font: i === 0 ? 'B' : 'R', fill, align: i >= 2 ? 'center' : 'left' });
        cx += rw[i];
      });
      y += h;
    });

    // ── 5. OVERALL RESULT (always ticked green: only passing samples get a certificate) ──
    y += 14;
    cell(L, y, 130, 24, 'OVERALL RESULT:', { font: 'B', fill: STRIPE });
    cell(L + 130, y, W - 130, 24, '');
    checkbox(L + 142, y + 7, true);
    txt('CONFORMS', L + 158, y + 7);
    checkbox(L + 262, y + 7, false);
    txt('DOES NOT CONFORM', L + 278, y + 7);
    y += 24;

    // ── 6. REMARKS ──
    y += 10;
    const remarks = c.remarks || 'Sample analyzed successfully.';
    pdf.font('B').fontSize(BODY);
    const rLabel = pdf.widthOfString('Remarks: ');
    txt('Remarks:', L, y, { font: 'B' });
    pdf.font('R').fontSize(BODY).fillColor(INK).text(safe(remarks), L + rLabel, y, { width: W - rLabel });
    y = pdf.y + 12;

    // ── 7. AUTHORIZATION ──
    y = heading('AUTHORIZATION', y);
    y += 6;
    const mid = L + W / 2;
    const analyst = c.analyzedBy || {};
    const approver = c.approvedBy || {};
    const analystSig = sigBuffer(c.analystSignature);
    const approverSig = sigBuffer(signatureBase64 || c.approverSignature);

    // Left: analyst
    txt(`Analyzed by: ${analyst.title || ''}`, L, y);
    if (analystSig) pdf.image(analystSig, L, y + 14, { fit: [100, 30] });
    txt(`Name: ${analyst.name || '—'}`, L, y + 50);
    txt(`Date: ${fmtDate(c.resultsEnteredAt)}`, L, y + 66);

    // Right: approver
    txt(`Approved by: ${approver.title || ''}`, mid + 10, y);
    if (approverSig) pdf.image(approverSig, mid + 10, y + 14, { fit: [100, 30] });
    txt(`Name: ${approver.name || '—'}`, mid + 10, y + 50);
    txt(`Date: ${fmtDate(c.issuedAt)}`, mid + 10, y + 66);

    // ── 8. QR (centre, bottom) and FOOTER ──
    pdf.image(qrBuf, L + W / 2 - 25, pdf.page.height - 98, { fit: [50, 50] });
    pdf.moveTo(L, pdf.page.height - 36).lineTo(R, pdf.page.height - 36).lineWidth(0.5).strokeColor(BORDER).stroke();
    txt(FOOTER, L, pdf.page.height - 28, { font: 'I', size: 7, color: GREY, width: W, align: 'center' });

    pdf.end();
  });
};

const sendPdf = (res, coaId, buffer) => {
  const safeName = String(coaId || 'certificate').replace(/[^\w.-]/g, '_');
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="${safeName}.pdf"`,
    'Content-Length': buffer.length,
    'Cache-Control': 'no-store',
  });
  res.status(200).end(buffer);
};

module.exports = { renderCoaPdf, sendPdf };
