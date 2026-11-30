// utils/coaPdf.js
const PDFDocument = require('pdfkit');
const { generateQR } = require('./qrGenerator');

const stripSlash = (u) => String(u).replace(/\/+$/, '');

// Format a limit to match your template style
const fmtLimit = (l, paramKey) => {
  if (l === undefined || l === null || l === '') return '—';
  if (paramKey === 'colour') return 'Glassy, Light Brown, or Amber';
  if (paramKey === 'gelThickness') return '(++) Medium or (+++) Thick';
  if (typeof l === 'object') {
    const min = l.min !== undefined && l.min !== null && l.min !== '' ? l.min : null;
    const max = l.max !== undefined && l.max !== null && l.max !== '' ? l.max : null;
    if (min !== null && max !== null) return `${min} to ${max}`;
    if (max !== null) return `≤ ${max}`;
    if (min !== null) return `≥ ${min}`;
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

  const ROWS = [
    { label: 'Specific Rotation [α]D', result: measurements.rotation || '—', spec: fmtLimit(clientLimits.rotation, 'rotation'), conforms: c.verdict === 'Pass' ? 'Y' : 'N' },
    { label: 'Gel Thickness', result: measurements.gelThickness || '—', spec: fmtLimit(clientLimits.gelThickness, 'gelThickness'), conforms: c.verdict === 'Pass' ? 'Y' : 'N' },
    { label: 'Colour', result: Array.isArray(measurements.colour) ? measurements.colour.join(', ') : (measurements.colour || '—'), spec: fmtLimit(clientLimits.colour, 'colour'), conforms: c.verdict === 'Pass' ? 'Y' : 'N' },
    { label: 'Moisture Content', result: measurements.moisture || '—', spec: fmtLimit(clientLimits.moisture, 'moisture'), conforms: c.verdict === 'Pass' ? 'Y' : 'N' },
    { label: '% Impurity', result: measurements.impurity || '—', spec: fmtLimit(clientLimits.impurity, 'impurity'), conforms: c.verdict === 'Pass' ? 'Y' : 'N' },
    { label: 'Diameter (Size Uniformity)', result: measurements.diameter || '—', spec: fmtLimit(clientLimits.diameter, 'diameter'), conforms: c.verdict === 'Pass' ? 'Y' : 'N' },
    { label: 'Stability', result: measurements.stability || 'Stable', spec: 'Stable — no visible degradation', conforms: 'Y' },
  ];

  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks = [];
    pdf.on('data', (d) => chunks.push(d));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);

    const left = pdf.page.margins.left;
    const width = pdf.page.width - left - pdf.page.margins.right;

    // ── 1. HEADER ──
    pdf.rect(0, 0, pdf.page.width, 60).fill('#15803d');
    pdf.fillColor('#ffffff').fontSize(18).font('Helvetica-Bold').text('GRADESEAL', left, 15);
    pdf.fontSize(10).font('Helvetica').text('Certificate of Analysis', left, 38);
    
    pdf.fillColor('#000000');
    pdf.y = 80;

    // ── 2. SAMPLE INFORMATION TABLE ──
    pdf.fontSize(11).font('Helvetica-Bold').text('SAMPLE INFORMATION', left, pdf.y);
    pdf.moveDown(0.3);

    let y = pdf.y;
    
    // Draw a subtle box around the sample info table
    pdf.rect(left, y - 5, width, 90).lineWidth(0.5).strokeColor('#e5e7eb').stroke();

    const drawRow = (col1Label, col1Val, col2Label, col2Val) => {
      pdf.font('Helvetica-Bold').fontSize(9).fillColor('#6b7280').text(col1Label, left + 5, y);
      pdf.font('Helvetica').fillColor('#1f2937').text(col1Val, left + 95, y);
      
      if (col2Label) {
        pdf.font('Helvetica-Bold').fillColor('#6b7280').text(col2Label, left + 285, y);
        pdf.font('Helvetica').fillColor('#1f2937').text(col2Val, left + 365, y);
      }
      y += 16;
    };

    drawRow('COA No:', c.coaId, 'Date Issued:', new Date().toLocaleDateString());
    drawRow('Sample / Batch No:', c.batchNo, 'Date Sampled:', new Date(c.issuedAt).toLocaleDateString());
    drawRow('Product Name:', c.product, 'Origin:', c.origin);
    drawRow('Grade:', 'A', 'Sample Size:', '2KG');
    drawRow('Sampled By:', 'QC Intern', 'Analyzed By:', 'QC Intern');

    pdf.y = y + 15;

    // ── 3. TEST RESULTS TABLE ──
    pdf.font('Helvetica-Bold').fontSize(11).fillColor('#000000').text('TEST RESULTS', left, pdf.y);
    pdf.moveDown(0.3);

    const tableTop = pdf.y;
    const colWidths = [150, 150, 120, 80];
    const rowHeight = 20;
    const headers = ['PARAMETER', 'SPECIFICATION', 'RESULT', 'CONFORMS(Y/N)'];

    // Draw Header Row (Green Background)
    pdf.rect(left, tableTop, width, rowHeight).fill('#15803d');
    
    // Draw Header Text (White)
    pdf.fillColor('#ffffff').fontSize(8).font('Helvetica-Bold');
    headers.forEach((h, i) => {
      const xPos = left + colWidths.slice(0, i).reduce((a, b) => a + b, 0);
      pdf.text(h, xPos + 5, tableTop + 6, { width: colWidths[i] - 10, align: 'center' });
    });

    let currentY = tableTop + rowHeight;
    pdf.font('Helvetica').fontSize(8);

    ROWS.forEach((row, index) => {
      // Alternating row colors
      pdf.rect(left, currentY, width, rowHeight).fill(index % 2 === 0 ? '#f9fafb' : '#ffffff');
      pdf.fillColor('#1f2937');
      
      const rowData = [row.label, row.spec, row.result, row.conforms];
      rowData.forEach((cell, i) => {
        const xPos = left + colWidths.slice(0, i).reduce((a, b) => a + b, 0);
        pdf.text(String(cell), xPos + 5, currentY + 6, { width: colWidths[i] - 10, align: i === 0 ? 'left' : 'center' });
      });
      
      // Draw bottom border for each row
      pdf.moveTo(left, currentY + rowHeight).lineTo(left + width, currentY + rowHeight).lineWidth(0.5).strokeColor('#e5e7eb').stroke();
      
      currentY += rowHeight;
    });

    // ── 4. OVERALL RESULT ──
    pdf.y = currentY + 15;
    pdf.font('Helvetica-Bold').fontSize(10).fillColor('#000000').text('OVERALL RESULT:', left, pdf.y);
    pdf.font('Helvetica').text(c.verdict === 'Pass' ? '☑ CONFORMS' : '☐ CONFORMS', left + 120, pdf.y);
    pdf.text(c.verdict !== 'Pass' ? '☑ DOES NOT CONFORM' : '☐ DOES NOT CONFORM', left + 230, pdf.y);

    // ── 5. REMARKS ──
    pdf.y += 20;
    pdf.font('Helvetica-Bold').text('Remarks:', left, pdf.y);
    pdf.font('Helvetica').fillColor('#6b7280').text(c.discrepancyNote || 'Sample analyzed successfully.', left + 60, pdf.y, { width: width - 60 });
    pdf.fillColor('#000000');

    // ── 6. AUTHORIZATION & SIGNATURE ──
    pdf.y += 40;
    const sigTop = pdf.y;

    // Left signature block (Analyzed By)
    pdf.font('Helvetica-Bold').text('Analyzed by (Signature):', left, sigTop);
    pdf.font('Helvetica').text('QC Intern', left, sigTop + 15);
    pdf.text(`Name: Simon Mwangangi`, left, sigTop + 40);
    pdf.text(`Date: ${new Date().toLocaleDateString()}`, left, sigTop + 55);

    // Right signature block (Approved By)
    const rightCol = left + 300;
    pdf.font('Helvetica-Bold').text('Approved by (QA/Lab Manager):', rightCol, sigTop);
    
    if (signatureBase64) {
      try {
        const sigBuf = Buffer.from(signatureBase64.split(',')[1], 'base64');
        pdf.image(sigBuf, rightCol, sigTop + 12, { fit: [100, 30] });
      } catch (err) {
        console.error('Failed to draw signature:', err);
      }
    } else {
      pdf.moveTo(rightCol, sigTop + 30).lineTo(rightCol + 100, sigTop + 30).lineWidth(0.5).strokeColor('#000').stroke();
    }

    pdf.font('Helvetica').text('Name: Sylvia Nambaso Lemomo', rightCol, sigTop + 45);
    pdf.text(`Date: ${new Date().toLocaleDateString()}`, rightCol, sigTop + 60);

    // ── 7. QR CODE ──
    pdf.image(qrBuf, left + (width / 2) - 25, pdf.page.height - 90, { fit: [50, 50] });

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