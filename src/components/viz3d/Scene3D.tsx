/**
 * The one 3D stage: renderer, camera, drag / zoom / touch controls, hover tooltips, theme colours and cleanup.
 * A view only supplies `build`, which adds meshes to the stage (inside a box of about 12 wide, 6 high, 8 deep).
 */
import { useEffect, useRef, useState } from 'react';
import type { Object3D } from 'three';

export type Three = typeof import('./three');
export interface Stage {
  T: Three;
  /** add an object; `tip` shows on hover */
  add: (o: Object3D, tip?: string) => void;
  label: (text: string, x: number, y: number, z: number) => void;
  box: (w: number, h: number, d: number, color: string, x: number, y: number, z: number, tip: string) => void;
  dot: (r: number, color: string, x: number, y: number, z: number, tip: string) => void;
  material: (color?: string) => InstanceType<Three['MeshLambertMaterial']>;
  ink: string; brand: string; line: string;
}

export function hasWebGL() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; }
}
const dark = () => window.matchMedia('(prefers-color-scheme: dark)');

/** `id` changes whenever the data does: the scene is then rebuilt. */
export default function Scene3D({ id, build, onFail }: { id: string; build: (s: Stage) => void; onFail: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [theme, setTheme] = useState(() => dark().matches);
  const buildRef = useRef(build); buildRef.current = build;
  useEffect(() => { const m = dark(), f = () => setTheme(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);

  useEffect(() => {
    let dead = false, stop = () => {};
    (async () => {
      const T = await import('./three');
      const el = host.current;
      if (dead || !el) return;
      let renderer: InstanceType<Three['WebGLRenderer']>;
      try { renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); } catch { onFail(); return; }
      const css = getComputedStyle(el), v = (n: string) => css.getPropertyValue(n).trim();
      const scene = new T.Scene(), group = new T.Group(), camera = new T.PerspectiveCamera(42, 1, 0.1, 200);
      const sun = new T.DirectionalLight(0xffffff, 1.6); sun.position.set(5, 10, 7);
      scene.add(new T.AmbientLight(0xffffff, 1.6), sun, group);
      const material = (color?: string) => new T.MeshLambertMaterial(color ? { color } : { vertexColors: true, side: T.DoubleSide });
      const add: Stage['add'] = (o, text) => { if (text) o.userData.tip = text; group.add(o); };
      const stage: Stage = {
        T, add, material, ink: v('--ink'), brand: v('--brand'), line: v('--line'),
        box: (w, h, d, color, x, y, z, text) => { const m = new T.Mesh(new T.BoxGeometry(w, h, d), material(color)); m.position.set(x, y, z); add(m, text); },
        dot: (r, color, x, y, z, text) => { const m = new T.Mesh(new T.SphereGeometry(r, 20, 14), material(color)); m.position.set(x, y, z); add(m, text); },
        label: (text, x, y, z) => {
          const c = document.createElement('canvas'), g = c.getContext('2d')!, font = '600 34px system-ui, sans-serif';
          g.font = font; c.width = Math.ceil(g.measureText(text).width) + 8; c.height = 44;
          g.font = font; g.fillStyle = v('--ink'); g.textBaseline = 'middle'; g.fillText(text, 4, 22);
          const s = new T.Sprite(new T.SpriteMaterial({ map: new T.CanvasTexture(c), depthTest: false }));
          s.scale.set(c.width / 110, c.height / 110, 1); s.position.set(x, y, z); group.add(s);
        },
      };
      scene.add(new T.GridHelper(14, 14, v('--line'), v('--line')));
      buildRef.current(stage);

      const canvas = renderer.domElement;
      el.appendChild(canvas);
      camera.position.set(9, 9, 14);
      const controls = new T.OrbitControls(camera, canvas);
      controls.target.set(0, 2, 0); controls.minDistance = 6; controls.maxDistance = 40;
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      controls.enableDamping = !still; controls.autoRotate = !still; controls.autoRotateSpeed = 0.6;
      controls.addEventListener('start', () => { controls.autoRotate = false; });

      const size = () => {
        const w = el.clientWidth || 600, h = el.clientHeight || 420;
        renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); renderer.setSize(w, h);
        camera.aspect = w / h; camera.zoom = Math.min(1, camera.aspect / 1.3); camera.updateProjectionMatrix();
      };
      const ro = new ResizeObserver(size); ro.observe(el); size();
      const draw = () => { controls.update(); renderer.render(scene, camera); };
      const run = () => renderer.setAnimationLoop(document.hidden ? null : draw);
      document.addEventListener('visibilitychange', run); run(); draw();

      const ray = new T.Raycaster(), at = new T.Vector2();
      const move = (e: PointerEvent) => {
        const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
        at.set((x / r.width) * 2 - 1, 1 - (y / r.height) * 2); ray.setFromCamera(at, camera);
        const hit = ray.intersectObjects(group.children, false).find((h) => h.object.userData.tip);
        setTip(hit ? { text: hit.object.userData.tip, x: Math.min(x + 10, r.width - 200), y: Math.max(0, y - 30) } : null);
      };
      const leave = () => setTip(null);
      canvas.addEventListener('pointermove', move); canvas.addEventListener('pointerdown', move); canvas.addEventListener('pointerleave', leave);

      stop = () => {
        renderer.setAnimationLoop(null); document.removeEventListener('visibilitychange', run); ro.disconnect(); controls.dispose();
        scene.traverse((o: any) => { o.geometry?.dispose(); for (const m of [o.material].flat()) { m?.map?.dispose(); m?.dispose(); } });
        renderer.dispose(); renderer.forceContextLoss(); canvas.remove(); setTip(null);
      };
    })().catch(() => !dead && onFail());
    return () => { dead = true; stop(); };
  }, [id, theme]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={host} className="viz-3d" data-testid="viz-3d" role="img" aria-label="3D chart: drag to rotate, pinch or scroll to zoom. The same numbers are in the Excel export.">
      {tip && <div className="chart-tip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div>}
    </div>
  );
}
