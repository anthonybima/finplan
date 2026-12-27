/** Shared placement and labelling of the 3D views. */
import { money, pct } from '../../lib/format';
import type { VizData } from '../../lib/vizData';
import type { Stage } from './Scene3D';

export const fmtValue = (v: number, unit: VizData['unit'], compact = false) => (unit === '%' ? pct(v, 1) : money(v, compact));
export const maxAbs = (d: VizData) => Math.max(1e-9, ...d.series.flatMap((s) => s.values.map((v) => Math.abs(v || 0))));
/** Evenly spaced position of item i of n across `width`, centred. */
export const spread = (i: number, n: number, width: number) => (n > 1 ? (i / (n - 1) - 0.5) * width : 0);
/** At most `max` category labels along x (depth z). */
export function catLabels(s: Stage, cats: string[], width: number, z: number, max = 8) {
  const step = Math.ceil(cats.length / max);
  cats.forEach((c, i) => { if (i % step === 0) s.label(c, spread(i, cats.length, width), -0.3, z); });
}
