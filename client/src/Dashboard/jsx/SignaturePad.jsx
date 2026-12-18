// src/Components/Dashboard/jsx/SignaturePad.jsx
// Draw a signature with a finger, stylus or mouse, then save it to the logged-in user's account.
// Put <SignaturePad /> anywhere on the Users & Keys page (e.g. in a "My signature" card).
//
// API contract is unchanged:  PUT /api/profile/signature  { signature: <PNG data URL> }
//
// What's new vs the old version:
//  - sharp on retina/phone screens (canvas is sized to devicePixelRatio)
//  - smooth curves + pen-like line width (thinner when you move fast, pressure for stylus)
//  - taps make a dot (dots on "i", full stops)
//  - strokes are stored as points: Undo, redraw on resize, crisp export
//  - full-screen mode for a bigger drawing area on phones
//  - "Sign here" baseline guide (not included in the saved image)
//  - saved PNG is trimmed to the ink, transparent background, so it sits neatly on certificates
import { useRef, useState, useEffect } from 'react';

/* ---------- drawing space & tuning ---------- */
// Strokes live in a fixed virtual space (800 x 300) and are scaled to whatever size
// the canvas is on screen. That is what lets resize / full-screen / export stay crisp.
const VW = 800;
const VH = 300;
const INK = '#14213d'; // blue-black ink
const MAX_W = 5.5; // slowest / lightest-touch width (virtual px)
const MIN_W = 1.8; // fastest stroke width
const MIN_DIST = 0.6; // ignore jitter smaller than this
const EXPORT_SCALE = 1.5; // saved PNG resolution multiplier (vs virtual space)
const EXPORT_PAD = 14; // padding around the ink in the saved PNG

/* ---------- small drawing helpers ---------- */
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

const prep = (ctx) => {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
};

const line = (ctx, a, b, w, s, ox, oy) => {
  ctx.beginPath();
  ctx.moveTo(a.x * s + ox, a.y * s + oy);
  ctx.lineTo(b.x * s + ox, b.y * s + oy);
  ctx.lineWidth = Math.max(w * s, 0.5);
  ctx.stroke();
};

const quad = (ctx, a, c, b, w, s, ox, oy) => {
  ctx.beginPath();
  ctx.moveTo(a.x * s + ox, a.y * s + oy);
  ctx.quadraticCurveTo(c.x * s + ox, c.y * s + oy, b.x * s + ox, b.y * s + oy);
  ctx.lineWidth = Math.max(w * s, 0.5);
  ctx.stroke();
};

const dot = (ctx, p, s, ox, oy) => {
  ctx.beginPath();
  ctx.arc(p.x * s + ox, p.y * s + oy, Math.max((p.w * s) / 2, 0.5), 0, Math.PI * 2);
  ctx.fill();
};

// Draws one full stroke. Must produce the same shapes as the live (incremental) drawing below.
const drawStroke = (ctx, pts, s, ox, oy) => {
  prep(ctx);
  const n = pts.length;
  if (n === 1) {
    dot(ctx, pts[0], s, ox, oy);
    return;
  }
  line(ctx, pts[0], mid(pts[0], pts[1]), pts[0].w, s, ox, oy);
  for (let i = 1; i < n - 1; i += 1) {
    quad(ctx, mid(pts[i - 1], pts[i]), pts[i], mid(pts[i], pts[i + 1]), pts[i].w, s, ox, oy);
  }
  line(ctx, mid(pts[n - 2], pts[n - 1]), pts[n - 1], pts[n - 1].w, s, ox, oy);
};

// Renders the strokes to a transparent PNG, trimmed to the ink with a little padding.
const exportPng = (strokes) => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  strokes.forEach((st) =>
    st.forEach((p) => {
      const r = p.w / 2;
      minX = Math.min(minX, p.x - r);
      minY = Math.min(minY, p.y - r);
      maxX = Math.max(maxX, p.x + r);
      maxY = Math.max(maxY, p.y + r);
    })
  );
  const s = EXPORT_SCALE;
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil((maxX - minX + EXPORT_PAD * 2) * s));
  c.height = Math.max(1, Math.ceil((maxY - minY + EXPORT_PAD * 2) * s));
  const ctx = c.getContext('2d');
  const ox = (EXPORT_PAD - minX) * s;
  const oy = (EXPORT_PAD - minY) * s;
  strokes.forEach((st) => drawStroke(ctx, st, s, ox, oy));
  return c.toDataURL('image/png');
};

/* ---------- styles ---------- */
const CSS = `
.sp-paper{position:relative;border:1px solid #e3ded2;border-radius:12px;overflow:hidden;
  background:linear-gradient(180deg,#fffefb 0%,#faf8f2 100%);
  box-shadow:inset 0 1px 3px rgba(20,33,61,.06),0 1px 2px rgba(20,33,61,.04);
  transition:box-shadow .15s ease,border-color .15s ease}
.sp-paper.sp-active{border-color:#8fa0cf;
  box-shadow:inset 0 1px 3px rgba(20,33,61,.06),0 0 0 3px rgba(79,109,196,.18)}
.sp-canvas{display:block;width:100%;aspect-ratio:8 / 3;touch-action:none;cursor:crosshair;
  -webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}
.sp-fs{width:min(100%,calc((100vh - 140px) * 2.6667));width:min(100%,calc((100dvh - 140px) * 2.6667))}
.sp-line{position:absolute;left:6%;right:6%;bottom:26%;border-bottom:1px solid rgba(20,33,61,.2);pointer-events:none}
.sp-x{position:absolute;left:0;bottom:4px;font-size:18px;line-height:1;color:rgba(20,33,61,.38);transition:opacity .2s ease}
.sp-hint{position:absolute;left:0;right:0;top:100%;margin-top:8px;text-align:center;font-size:11px;
  letter-spacing:.14em;text-transform:uppercase;color:#9aa3b2;transition:opacity .2s ease}
.sp-btn{min-height:44px;padding:0 16px;border-radius:10px;border:1px solid #d6d3cb;background:#fff;color:#14213d;
  font:inherit;font-size:14px;cursor:pointer;transition:background .15s ease,transform .05s ease}
.sp-btn:active:not(:disabled){transform:translateY(1px)}
.sp-btn:disabled{opacity:.45;cursor:not-allowed}
.sp-btn:focus-visible{outline:2px solid #4f6dc4;outline-offset:2px}
.sp-primary{background:#14213d;border-color:#14213d;color:#fff}
@media (hover:hover){
  .sp-btn:hover:not(:disabled){background:#f4f1ea}
  .sp-primary:hover:not(:disabled){background:#0d172c}
}
@media (prefers-reduced-motion:reduce){
  .sp-paper,.sp-x,.sp-hint,.sp-btn{transition:none}
}
`;

/* ---------- component ---------- */
const SignaturePad = ({ onSaved }) => {
  const canvasRef = useRef(null);
  const strokesRef = useRef([]); // all finished + current strokes (arrays of points)
  const currentRef = useRef(null); // stroke being drawn right now
  const [hasInk, setHasInk] = useState(false);
  const [isDrawing, setIsDrawing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [portrait, setPortrait] = useState(false);
  const [status, setStatus] = useState(null); // { type: 'ok' | 'error', text }
  const [saving, setSaving] = useState(false);

  const redraw = () => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    const s = c.width / VW;
    strokesRef.current.forEach((st) => drawStroke(ctx, st, s, 0, 0));
  };

  // Keep the canvas sharp: size its pixel buffer to its on-screen size * devicePixelRatio.
  useEffect(() => {
    const c = canvasRef.current;
    const fit = () => {
      const cssW = c.clientWidth;
      if (!cssW) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const w = Math.round(cssW * dpr);
      const h = Math.round((w * VH) / VW);
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      redraw();
    };
    fit();
    let ro;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(fit);
      ro.observe(c);
    } else {
      window.addEventListener('resize', fit);
    }
    return () => {
      if (ro) ro.disconnect();
      else window.removeEventListener('resize', fit);
    };
  }, []);

  // Full-screen mode: lock page scroll, Esc closes.
  useEffect(() => {
    if (!expanded) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [expanded]);

  // Used to suggest rotating the phone in full-screen mode.
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia('(orientation: portrait) and (max-width: 700px)');
    const update = () => setPortrait(mq.matches);
    update();
    if (mq.addEventListener) mq.addEventListener('change', update);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', update);
    };
  }, []);

  // Turn a pointer event into a point in the 800x300 virtual space, with a pen-like width.
  const makePoint = (ev, prev) => {
    const r = canvasRef.current.getBoundingClientRect();
    const x = ((ev.clientX - r.left) * VW) / r.width;
    const y = ((ev.clientY - r.top) * VH) / r.height;
    const t = ev.timeStamp;
    let w;
    if (!prev) {
      w = MAX_W * 0.8;
    } else {
      const v = Math.hypot(x - prev.x, y - prev.y) / Math.max(t - prev.t, 1);
      const target =
        ev.pointerType === 'pen' && ev.pressure > 0
          ? MIN_W + (MAX_W - MIN_W) * ev.pressure
          : MAX_W - (MAX_W - MIN_W) * Math.min(v / 4, 1);
      w = prev.w * 0.7 + target * 0.3; // smooth the width so it doesn't flicker
    }
    return { x, y, t, w };
  };

  const down = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!e.isPrimary) return;
    e.preventDefault();
    const c = canvasRef.current;
    try {
      c.setPointerCapture(e.pointerId);
    } catch {
      /* capture can fail on some browsers; drawing still works */
    }
    const p = makePoint(e.nativeEvent, null);
    const stroke = [p];
    strokesRef.current.push(stroke);
    currentRef.current = stroke;
    const ctx = c.getContext('2d');
    prep(ctx);
    dot(ctx, p, c.width / VW, 0, 0); // a tap leaves a dot
    setIsDrawing(true);
    setHasInk(true);
    setStatus(null);
  };

  const move = (e) => {
    const stroke = currentRef.current;
    if (!stroke) return;
    const native = e.nativeEvent;
    const coalesced = native.getCoalescedEvents ? native.getCoalescedEvents() : [];
    const list = coalesced.length ? coalesced : [native];
    const c = canvasRef.current;
    const ctx = c.getContext('2d');
    const s = c.width / VW;
    prep(ctx);
    list.forEach((ev) => {
      const prev = stroke[stroke.length - 1];
      const p = makePoint(ev, prev);
      if (Math.hypot(p.x - prev.x, p.y - prev.y) < MIN_DIST) return;
      stroke.push(p);
      const k = stroke.length - 1;
      if (k === 1) {
        line(ctx, stroke[0], mid(stroke[0], stroke[1]), stroke[0].w, s, 0, 0);
      } else {
        quad(ctx, mid(stroke[k - 2], stroke[k - 1]), stroke[k - 1], mid(stroke[k - 1], stroke[k]), stroke[k - 1].w, s, 0, 0);
      }
    });
  };

  const end = () => {
    const stroke = currentRef.current;
    if (!stroke) return;
    currentRef.current = null;
    setIsDrawing(false);
    const n = stroke.length;
    if (n >= 2) {
      const c = canvasRef.current;
      const ctx = c.getContext('2d');
      prep(ctx);
      line(ctx, mid(stroke[n - 2], stroke[n - 1]), stroke[n - 1], stroke[n - 1].w, c.width / VW, 0, 0);
    }
  };

  const undo = () => {
    end();
    strokesRef.current.pop();
    redraw();
    setHasInk(strokesRef.current.length > 0);
    setStatus(null);
  };

  const clear = () => {
    currentRef.current = null;
    setIsDrawing(false);
    strokesRef.current = [];
    redraw();
    setHasInk(false);
    setStatus(null);
  };

  const save = async () => {
    if (!strokesRef.current.length) {
      setStatus({ type: 'error', text: 'Draw your signature first.' });
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      const res = await fetch('/api/profile/signature', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signature: exportPng(strokesRef.current) }),
      });
      if (!res.ok) {
        let msg = 'Could not save signature';
        try { msg = (await res.json()).message || msg; } catch { /* non-JSON body */ }
        throw new Error(msg);
      }
      setStatus({ type: 'ok', text: 'Signature saved.' });
      try {
        if (navigator.vibrate) navigator.vibrate(15);
      } catch {
        /* vibration not supported */
      }
      setExpanded(false);
      if (onSaved) onSaved();
    } catch (err) {
      setStatus({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  const rootStyle = expanded
    ? {
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 1000,
        background: 'rgba(15,23,42,.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 8,
        boxSizing: 'border-box',
      }
    : { maxWidth: 420 };

  const panelStyle = expanded
    ? {
        background: '#fff',
        borderRadius: 14,
        padding: 10,
        width: '100%',
        maxWidth: 960,
        maxHeight: '100%',
        overflow: 'auto',
        boxSizing: 'border-box',
        boxShadow: '0 20px 60px rgba(0,0,0,.35)',
      }
    : {};

  return (
    <div style={rootStyle}>
      <style>{CSS}</style>
      <div style={panelStyle}>
        {expanded && portrait && (
          <div
            style={{
              fontSize: 13,
              color: '#3730a3',
              background: '#eef2ff',
              borderRadius: 8,
              padding: '8px 12px',
              marginBottom: 10,
            }}
          >
            Turn your phone sideways for a much bigger signing area.
          </div>
        )}

        <div
          className={expanded ? 'sp-fs' : undefined}
          style={{
            width: expanded ? undefined : '100%',
            margin: '0 auto',
            paddingBottom: 22, // room for the "Sign here" caption
          }}
        >
          <div className={`sp-paper${isDrawing ? ' sp-active' : ''}`} style={{ overflow: 'visible' }}>
            <div style={{ borderRadius: 12, overflow: 'hidden', position: 'relative' }}>
              <canvas
                ref={canvasRef}
                className="sp-canvas"
                width={VW}
                height={VH}
                role="img"
                aria-label="Signature drawing area"
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={end}
                onPointerCancel={end}
                onLostPointerCapture={end}
                onContextMenu={(e) => e.preventDefault()}
              />
              <div className="sp-line" aria-hidden="true">
                <span className="sp-x" style={{ opacity: hasInk ? 0 : 1 }}>✕</span>
              </div>
            </div>
            <span className="sp-hint" style={{ opacity: hasInk ? 0 : 1 }} aria-hidden="true">Sign here</span>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <button type="button" className="sp-btn" onClick={undo} disabled={!hasInk || saving}>Undo</button>
          <button type="button" className="sp-btn" onClick={clear} disabled={!hasInk || saving}>Clear</button>
          {expanded ? (
            <button type="button" className="sp-btn" onClick={() => setExpanded(false)}>Close</button>
          ) : (
            <button type="button" className="sp-btn" onClick={() => setExpanded(true)}>Full screen</button>
          )}
          <button type="button" className="sp-btn sp-primary" onClick={save} disabled={!hasInk || saving}>
            {saving ? 'Saving...' : 'Save signature'}
          </button>
        </div>

        <div
          aria-live="polite"
          style={{
            minHeight: 20,
            marginTop: 8,
            fontSize: 13,
            color: status && status.type === 'ok' ? '#15803d' : '#b91c1c',
          }}
        >
          {status ? `${status.type === 'ok' ? '✓ ' : ''}${status.text}` : ''}
        </div>
      </div>
    </div>
  );
};

export default SignaturePad;
