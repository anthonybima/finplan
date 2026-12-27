import { COLORS } from '../ui';
import type { VizData } from '../../lib/vizData';
import Scene3D from './Scene3D';
import { fmtValue, maxAbs, spread } from './layout';

/** One tower per portfolio: assets (series 0) with the part that is debt (series 1) marked off at the bottom; what stands above it is net worth. */
export default function Tower3D({ data, id, onFail }: { data: VizData; id: string; onFail: () => void }) {
  return <Scene3D id={id} onFail={onFail} build={(s) => {
    const [assets, debt] = data.series, n = data.cats.length, max = maxAbs(data), w = Math.min(1.8, (10 / n) * 0.6);
    data.cats.forEach((name, i) => {
      const a = assets.values[i] || 0, d = debt.values[i] || 0, x = spread(i, n, Math.min(10, n * 3));
      const part = (from: number, to: number, color: string, what: string, v: number) => {
        if (to > from) s.box(w, ((to - from) / max) * 6, w, color, x, ((from + to) / 2 / max) * 6, 0, `${name} · ${what}: ${fmtValue(v, data.unit)}`);
      };
      part(0, d, COLORS[10], 'Debt', d);
      part(d, a, COLORS[0], 'Net worth', a - d);
      s.label(name, x, -0.3, w / 2 + 0.6);
      s.label(fmtValue(a - d, data.unit, true), x, (Math.max(a, d) / max) * 6 + 0.4, 0);
    });
  }} />;
}
