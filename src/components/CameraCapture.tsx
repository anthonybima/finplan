import { useEffect, useRef, useState } from 'react';
import { Camera, Check, Flashlight, Plus, RotateCcw, Upload } from 'lucide-react';
import { Modal, toast } from './ui';
import { Thumb } from './SmartScan';
import { downscale, toJpeg } from '../lib/smartScan';

const MAX = 1600, QUALITY = 0.8; // long side and JPEG quality; re-encoding also strips EXIF / location

/** Can this page open a live camera? (Not inside the Claude artifact frame, plain http, or old browsers: the file picker with capture is used there.) */
export const liveCameraPossible = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && (window.isSecureContext ?? true);

/**
 * Camera for receipts and invoices: live preview, Capture → Retake / Add page / Use photo (several pages for a long invoice).
 * Falls back to the phone's camera app (<input capture>) when a live camera is not available or not allowed.
 * Every track is stopped when this closes. Photos stay in memory only: they are handed to `onDone` and never stored.
 */
export default function CameraCapture({ onDone, onClose }: { onDone: (files: File[]) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null), stream = useRef<MediaStream | null>(null), pick = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<'starting' | 'live' | 'fallback'>(liveCameraPossible() ? 'starting' : 'fallback');
  const [why, setWhy] = useState('');
  const [pages, setPages] = useState<File[]>([]);
  const [review, setReview] = useState(false); // showing the photo just taken
  const [torch, setTorch] = useState<boolean | null>(null); // null = this camera has no torch
  const [busy, setBusy] = useState(false);

  const stop = () => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; if (video.current) video.current.srcObject = null; };
  useEffect(() => {
    if (!liveCameraPossible()) { setWhy('A live camera is not available here. Use your phone camera or choose a photo.'); return; }
    let dead = false;
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }).then((s) => {
      if (dead) return s.getTracks().forEach((t) => t.stop());
      stream.current = s;
      const caps = (s.getVideoTracks()[0]?.getCapabilities?.() ?? {}) as { torch?: boolean };
      setTorch(caps.torch ? false : null); setState('live');
    }).catch((e: any) => {
      if (dead) return;
      setWhy(e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'Camera access was not allowed. Allow it in the browser, or use your phone camera / choose a photo.' : 'No camera found. Choose a photo instead.');
      setState('fallback');
    });
    return () => { dead = true; stop(); };
  }, []);
  useEffect(() => { if (state === 'live' && video.current && stream.current) { video.current.srcObject = stream.current; video.current.play().catch(() => {}); } }, [state, review]);

  const add = (f: File) => { setPages((p) => [...p, f]); setReview(true); };
  const shoot = async () => {
    const v = video.current; if (!v || !v.videoWidth || busy) return;
    setBusy(true);
    try { add(new File([await toJpeg(v, v.videoWidth, v.videoHeight, MAX, QUALITY)], `receipt-${pages.length + 1}.jpg`, { type: 'image/jpeg' })); }
    catch { toast('Could not capture. Try again'); } finally { setBusy(false); }
  };
  const fromPicker = async (list: FileList | null) => {
    const f = list?.[0]; if (!f) return;
    setBusy(true);
    try { add(new File([await downscale(f, MAX, QUALITY, true)], `receipt-${pages.length + 1}.jpg`, { type: 'image/jpeg' })); }
    catch (e: any) { toast(e?.message || 'Could not read that photo'); } finally { setBusy(false); if (pick.current) pick.current.value = ''; }
  };
  const flash = async (on: boolean) => {
    try { await stream.current?.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on } as any] }); setTorch(on); } catch { toast('The flashlight is not available on this camera'); }
  };
  const finish = () => { stop(); onDone(pages); };
  const close = () => { stop(); onClose(); };
  const last = pages[pages.length - 1];
  const [url, setUrl] = useState('');
  useEffect(() => { if (!last) return setUrl(''); const u = URL.createObjectURL(last); setUrl(u); return () => URL.revokeObjectURL(u); }, [last]);

  return (
    <Modal title="Take a photo of the receipt" onClose={close} wide>
      {state === 'starting' && <div className="small muted" role="status">Starting the camera…</div>}
      {why && <div className="small mt-s" style={{ color: 'var(--warn)' }}>{why}</div>}
      {state === 'live' && <div style={{ background: '#000', borderRadius: 12, overflow: 'hidden', display: review ? 'none' : 'block' }}>
        <video ref={video} playsInline muted autoPlay aria-label="Camera preview" style={{ width: '100%', maxHeight: '58vh', display: 'block', objectFit: 'contain' }} />
      </div>}
      {review && url && <div style={{ background: '#000', borderRadius: 12, overflow: 'hidden', textAlign: 'center' }}><img src={url} alt="Captured page" style={{ maxWidth: '100%', maxHeight: '58vh' }} /></div>}
      {state === 'live' && !review && <div className="small muted mt-s">Lay the receipt flat in good light and fill the frame. Long invoice: take one photo per page.</div>}
      {state === 'fallback' && !review && <div className="card mt" style={{ textAlign: 'center', padding: 22 }}>
        <Camera size={30} color="var(--brand)" />
        <div className="mt-s"><button className="btn primary" disabled={busy} onClick={() => pick.current?.click()}><Camera size={16} /> Open camera</button></div>
        <div className="small muted mt-s">On a phone this opens the camera app. On a computer it lets you choose a photo.</div>
      </div>}
      <input ref={pick} type="file" accept="image/*" capture="environment" hidden aria-label="Take or choose a photo" onChange={(e) => fromPicker(e.target.files)} />

      {pages.length > 0 && <div className="thumbs">{pages.map((f, i) => <Thumb key={f.name + i} f={f} onRemove={() => { setPages((p) => p.filter((_, j) => j !== i)); setReview(false); }} />)}</div>}
      <div className="row between mt">
        <div className="row">
          {state === 'live' && !review && torch !== null && <button className={`btn ${torch ? 'primary' : ''}`} onClick={() => flash(!torch)} aria-pressed={torch} aria-label="Flashlight"><Flashlight size={16} /> Light</button>}
          {state === 'live' && !review && <button className="btn" onClick={() => pick.current?.click()}><Upload size={16} /> Camera app</button>}
          {review && <button className="btn" onClick={() => { setPages((p) => p.slice(0, -1)); setReview(false); }}><RotateCcw size={16} /> Retake</button>}
          {review && <button className="btn" onClick={() => (state === 'fallback' ? pick.current?.click() : setReview(false))}><Plus size={16} /> Add page</button>}
        </div>
        <div className="row">
          <button className="btn" onClick={close}>Cancel</button>
          {state === 'live' && !review && <button className="btn primary" disabled={busy} onClick={shoot}><Camera size={16} /> Capture</button>}
          {pages.length > 0 && <button className="btn primary" onClick={finish}><Check size={16} /> Use {pages.length > 1 ? `${pages.length} photos` : 'photo'}</button>}
        </div>
      </div>
      <div className="small muted mt-s">The photo is read and then discarded. FinPlan never saves it.</div>
    </Modal>
  );
}
