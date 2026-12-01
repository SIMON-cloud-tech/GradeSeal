// src/Components/Dashboard/jsx/SampleModal.jsx this serves the 
// batchmanage.jsx file and is used to record the results of a sampled bag. 
// It is a modal that pops up when the user clicks the "Sample" button on a batch. 
// The modal allows the user to enter the measured values for each parameter,
//  upload a photo, and add comments. It also shows ticks or crosses 
// based on whether the measured values are within the client and government specifications.
import { useState, useMemo } from 'react';
import { FiX, FiCheckCircle, FiAlertCircle, FiCamera } from 'react-icons/fi';
import '../css/Modal.css'; // Make sure this matches your CSS file name

// Define the API endpoint for batch operations. 
// This is a relative path to the server's API endpoint.
const BATCH_API = '/api/batches';

const PARAM_FIELDS = [
  { key: 'gelThickness', label: 'Gel Thickness',     kind: 'enum', options: ['', '+++', '++', '+'] },
  { key: 'impurity',     label: 'Impurity %',        kind: 'number' },
  { key: 'rotation',     label: 'Specific Rotation', kind: 'number' },
  { key: 'colour',       label: 'Colour',            kind: 'text' },
  { key: 'moisture',     label: 'Moisture %',        kind: 'number' },
  // UPDATED: diameter is a size RANGE (From - To in mm), so it gets its own kind: 'size'
  { key: 'diameter',     label: 'Diameter (mm)',     kind: 'size' },
  { key: 'ringTest',     label: 'Ring Test',         kind: 'enum', options: ['', 'Pass', 'Fail'] },
];

// UPDATED: the single `diameter` field is replaced by diameterFrom + diameterTo
const INITIAL_FORM = {
  gelThickness: '', impurity: '', rotation: '', colour: '', moisture: '',
  diameterFrom: '', diameterTo: '',
  ringTest: '', comments: '', photo: null
};

const hasValue = (v) => v !== undefined && v !== null && v !== '';

// NEW: joins the two diameter boxes into one value, e.g. "1-40".
// If only "From" is filled it is sent as a single number (treated as 40-40 by the server).
const diameterValue = (f) =>
  f.diameterFrom !== '' && f.diameterTo !== '' ? `${f.diameterFrom}-${f.diameterTo}` : f.diameterFrom;

// A spec only counts if it actually has something to compare against
function hasSpec(spec, kind) {
  if (!spec) return false;
  if (Array.isArray(spec)) return spec.length > 0;
  if (kind === 'enum' || kind === 'text') return hasValue(spec);
  return hasValue(spec.min) || hasValue(spec.max);
}

// Same rules as the backend (case-insensitive for enum/text). The backend is the real judge.
function checkLimit(val, spec, kind) {
  if (!hasSpec(spec, kind) || val === '' || val === null) return true;

  // UPDATED: the enum spec can now be a LIST of accepted values (gel thickness: ['++', '+++']).
  // The measured value passes if it matches any one of them. A single string still works.
  if (kind === 'enum') {
    const allowed = (Array.isArray(spec) ? spec : [spec]).map(s => s.toString().trim().toLowerCase());
    return allowed.includes(val.toString().trim().toLowerCase());
  }

  // NEW: diameter. The measured range ("1-40") must sit INSIDE the spec range (e.g. 1 to 60).
  if (kind === 'size') {
    const n = String(val).match(/\d+(?:\.\d+)?/g);
    if (!n) return false;
    const a = parseFloat(n[0]);
    const b = parseFloat(n[n.length - 1]);
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (hasValue(spec.min) && lo < parseFloat(spec.min)) return false;
    if (hasValue(spec.max) && hi > parseFloat(spec.max)) return false;
    return true;
  }

  if (kind === 'text') {
    // 1. Handle Array format (New multi-color specs)
    if (Array.isArray(spec)) {
      if (spec.length === 0) return true;
      
      // Split what the user typed (e.g. "Amber, Glassy") into ["amber", "glassy"]
      const userColors = val.toString().split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      const allowedColors = spec.map(s => s.trim().toLowerCase());
      
      // Pass if AT LEAST ONE of the user's colors matches the allowed list
      return userColors.some(color => allowedColors.includes(color));
    }
    
    // 2. Handle String format (Old single-color specs)
    return spec.toString().trim().toLowerCase() === val.toString().trim().toLowerCase();
  }
  
  // Numeric ranges
  const num = parseFloat(val);
  if (isNaN(num)) return false;
  
  const min = spec.min !== '' && spec.min != null ? parseFloat(spec.min) : null;
  const max = spec.max !== '' && spec.max != null ? parseFloat(spec.max) : null;
  
  if (min !== null && num < min) return false;
  if (max !== null && num > max) return false;
  
  return true;
}

const SampleModal = ({ batch, onClose, onSave }) => {
  const [formData, setFormData] = useState(INITIAL_FORM);
  const [photoPreview, setPhotoPreview] = useState(null);
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  // 1. Specs come from the populated batch (they were chosen when the batch was created)
  const { clientSpec, govStandard } = useMemo(() => ({
    clientSpec: batch.clientSpecId?.limits || {},
    govStandard: batch.standardId?.limits || {},
  }), [batch]);

  // 2. Live comparison against both specs (for the ticks only; the server re-checks on save)
    const comparisons = useMemo(() => {
    const results = {};
    let allClientPassed = true;
    let allGovPassed = true;

      PARAM_FIELDS.forEach(field => {
      // UPDATED: diameter is built from the From/To boxes; everything else reads its own field
      const val = field.key === 'diameter' ? diameterValue(formData) : formData[field.key];
      const clientPass = checkLimit(val, clientSpec[field.key], field.kind);
      const govPass = checkLimit(val, govStandard[field.key], field.kind);

      const hasClient = hasSpec(clientSpec[field.key], field.kind);
      const hasGov = hasSpec(govStandard[field.key], field.kind);

      results[field.key] = { 
        client: clientPass, 
        gov: govPass, 
        hasClientSpec: hasClient, 
        hasGovSpec: hasGov 
      };
      if (hasClient && !clientPass) allClientPassed = false;
      if (hasGov && !govPass) allGovPassed = false;
    });

    // ALLOW SAVE IF AT LEAST ONE PASSES
    const overallPass = allClientPassed || allGovPassed;
    
    // Check for discrepancy (passes one, fails the other)
    const hasDiscrepancy = (allClientPassed && !allGovPassed) || (!allClientPassed && allGovPassed);

    return { results, overallPass, hasDiscrepancy };
  }, [formData, clientSpec, govStandard]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    setError('');
  };

  const handlePhoto = (e) => {
    const file = e.target.files[0];
    if (file) {
      setFormData((prev) => ({ ...prev, photo: file }));
      const reader = new FileReader();
      reader.onloadend = () => setPhotoPreview(reader.result);
      reader.readAsDataURL(file);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!batch.sampledBagId) { setError('No bag has been drawn for this batch. Close this window and click Sample again.'); return; }
    if (!comparisons.overallPass) { setError('Cannot save:  The sample failed BOTH Client and Government specs.'); return; }

    setIsSaving(true);
    setError('');

    try {
      // The bag is NOT sent: the server already drew it and saved it on the batch.
      // The verdict is NOT sent either: the server works it out from the measurements and specs.
      const data = new FormData();
      data.append('comments', formData.comments);
      data.append('measurements', JSON.stringify({
        gelThickness: formData.gelThickness,
        impurity: formData.impurity,
        rotation: formData.rotation,
        colour: formData.colour,
        moisture: formData.moisture,
        // UPDATED: was formData.diameter (that field no longer exists). Sends e.g. "1-40".
        diameter: diameterValue(formData),
        ringTest: formData.ringTest,
      }));

      if (formData.photo) data.append('photo', formData.photo);

      const res = await fetch(`${BATCH_API}/${batch._id}/sample`, {
        method: 'POST',
        body: data, 
        credentials: 'include'
      });

      if (!res.ok) {
        let message = 'Failed to save sample';
        try { message = (await res.json()).message || message; } catch { /* non-JSON error body */ }
        throw new Error(message);
      }

      const updatedBatch = await res.json();
      onSave(updatedBatch); // Parent refetches and closes this modal
    } catch (err) {
      setError(err.message);
      setIsSaving(false);
    }
  };

  const renderTick = (ok, present) => {
    if (!present) return <span style={{ color: '#d1d5db' }}>—</span>;
    return ok ? <FiCheckCircle color="#10b981" /> : <FiAlertCircle color="#ef4444" />;
  };

  return (
    <div className="sm-overlay" onClick={onClose}>
      <div className="sm-content" onClick={(e) => e.stopPropagation()}>

        {/* Fixed Header */}
        <div className="sm-header">
          <h3>Record Results: Batch {batch.batchNo} · Lot {batch.lotNo}</h3>
          <button type="button" className="sm-close-btn" onClick={onClose}>
            <FiX size={20} />
          </button>
        </div>

        {/* Form wrapper */}
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>

          <div className="sm-body">
            {error && <div className="sm-error-banner">{error}</div>}

          {comparisons.hasDiscrepancy && (
           <div className="sm-error-banner" 
           style={{ 
            backgroundColor: '#fef3c7',
            color: '#92400e', 
            borderColor: '#f59e0b' 
            }}>
           Note: This sample passes one specification but fails the other. It will be flagged for review.
           </div>
           )}

            {/* Bag ID: drawn by the server when Sample was clicked, read-only here */}
            <div className="sm-group">
              <label>Sampled Bag ID (randomly assigned)</label>
              <input type="text" value={batch.sampledBagId || ''} readOnly />
            </div>

            {/* Measurements Grid */}
            <div className="sm-section-title">Wet-Chem Analysis</div>
            <div className="sm-grid">
              <div className="sm-grid-header">
                <div>Parameter</div>
                <div>Measured</div>
                <div>Client</div>
                <div>Gov</div>
              </div>

              {PARAM_FIELDS.map((field) => {
                const r = comparisons.results[field.key];
                return (
                  <div key={field.key} className="sm-grid-row">
                    <div className="sm-grid-label">{field.label}</div>
                    <div className="sm-grid-input">
                      {/* UPDATED: three-way switch. 'size' = two boxes (From - To), 'enum' = dropdown, else a plain input */}
                      {field.kind === 'size' ? (
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <input type="number" step="any" min="0" placeholder="From" name="diameterFrom"
                                 value={formData.diameterFrom} onChange={handleChange} required />
                          <span>–</span>
                          <input type="number" step="any" min="0" placeholder="To" name="diameterTo"
                                 value={formData.diameterTo} onChange={handleChange} required />
                          <span>mm</span>
                        </div>
                      ) : field.kind === 'enum' ? (
                        <select name={field.key} value={formData[field.key]} onChange={handleChange} required>
                          {field.options.map((o) => <option key={o} value={o}>{o || 'Select'}</option>)}
                        </select>
                      ) : (
                        <input type={field.kind} name={field.key} value={formData[field.key]} onChange={handleChange} step="any" required />
                      )}
                    </div>
                    <div className="sm-grid-status">{renderTick(r?.client, r?.hasClientSpec)}</div>
                    <div className="sm-grid-status">{renderTick(r?.gov, r?.hasGovSpec)}</div>
                  </div>
                );
              })}
            </div>

            {/* Visuals */}
            <div className="sm-section-title">Visual Inspection</div>

            <div className="sm-group">
              <label>Product Photo</label>
              <div className="sm-upload-row">
                <input type="file" accept="image/*" onChange={handlePhoto} id="photo-upload" hidden />
                <label htmlFor="photo-upload" className="sm-upload-btn">
                  <FiCamera size={18} /> {formData.photo ? 'Change Photo' : 'Upload Photo'}
                </label>
                {photoPreview && <img src={photoPreview} alt="Preview" className="sm-photo-preview" />}
              </div>
            </div>

            <div className="sm-group">
              <label>Visual Observations / Comments</label>
              <textarea
                name="comments"
                value={formData.comments}
                onChange={handleChange}
                rows={3}
                placeholder="e.g., Slight amber tint, no foreign matter..."
              />
            </div>
          </div>

          <div className="sm-footer">
            <button type="button" className="sm-btn-cancel" onClick={onClose}>Cancel</button>
            <button type="submit" className="sm-btn-save" disabled={isSaving}>
              {isSaving ? 'Saving...' : 'Save Results'}
            </button>
          </div>

        </form>
      </div>
    </div>
  );
};

export default SampleModal;