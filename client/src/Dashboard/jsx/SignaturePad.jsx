// src/Components/Dashboard/jsx/SignaturePad.jsx
// Draw a signature with a finger or mouse, then save it to the logged-in user's account.
// Put <SignaturePad /> anywhere on the Users & Keys page (e.g. in a "My signature" card).
import { useRef, useState, useEffect } from 'react';

const SignaturePad = ({ onSaved }) => {
  const canvasRef = useRef(null);
  const drawing = useRef(false);
  const [hasInk, setHasInk] = useState(false);
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const ctx = canvasRef.current.getContext('2d');
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111827';
  }, []);

  const pos = (e) => {
    const r = canvasRef.current.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * (canvasRef.current.width / r.width),
      y: (e.clientY - r.top) * (canvasRef.current.height / r.height),
    };
  };

  const down = (e) => {
    e.preventDefault();
    canvasRef.current.setPointerCapture(e.pointerId);
    drawing.current = true;
    const { x, y } = pos(e);
    const ctx = canvasRef.current.getContext('2d');
    ctx.beginPath();
    ctx.moveTo(x, y);
  };

  const move = (e) => {
    if (!drawing.current) return;
    const { x, y } = pos(e);
    const ctx = canvasRef.current.getContext('2d');
    ctx.lineTo(x, y);
    ctx.stroke();
    setHasInk(true);
  };

  const up = () => { drawing.current = false; };

  const clear = () => {
    const c = canvasRef.current;
    c.getContext('2d').clearRect(0, 0, c.width, c.height);
    setHasInk(false);
    setStatus('');
  };

  const save = async () => {
    if (!hasInk) { setStatus('Draw your signature first.'); return; }
    setSaving(true);
    setStatus('');
    try {
      const res = await fetch('/api/profile/signature', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signature: canvasRef.current.toDataURL('image/png') }),
      });
      if (!res.ok) {
        let msg = 'Could not save signature';
        try { msg = (await res.json()).message || msg; } catch { /* non-JSON body */ }
        throw new Error(msg);
      }
      setStatus('Signature saved.');
      if (onSaved) onSaved();
    } catch (err) {
      setStatus(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ maxWidth: 420 }}>
      <canvas
        ref={canvasRef}
        width={400}
        height={150}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerLeave={up}
        style={{ width: '100%', height: 'auto', border: '1px solid #d1d5db', borderRadius: 8, background: '#fff', touchAction: 'none' }}
      />
      <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
        <button type="button" onClick={clear}>Clear</button>
        <button type="button" onClick={save} disabled={saving}>{saving ? 'Saving...' : 'Save signature'}</button>
        <span style={{ fontSize: 13, color: '#6b7280' }}>{status}</span>
      </div>
    </div>
  );
};

export default SignaturePad;