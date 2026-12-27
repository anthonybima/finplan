import { COLORS } from '../ui';
import type { VizData } from '../../lib/vizData';
import Scene3D from './Scene3D';
import { catLabels, fmtValue, maxAbs, spread } from './layout';

/** Category × series × value: one row of bars per series; negative values hang below the floor. */
export default function Bars3D({ data, id, onFail }: { data: VizData; id: string; onFail: () => void }) {
  return <Scene3D id={id} onFail={onFail} build={(s) => {
    const n = data.cats.length, m = data.series.length, max = maxAbs(data);
    const w = Math.min(1, (11 / Math.max(1, n)) * 0.7), d = Math.min(1, (7 / m) * 0.65);
    data.series.forEach((row, j) => {
      const z = spread(j, m, 6);
      s.label(row.name, -6.8, 0.2, z);
      row.values.forEach((v, i) => {
        if (!v) return;
        const h = (v / max) * 5;
        s.box(w, Math.abs(h), d, COLORS[j % COLORS.length], spread(i, n, 10), h / 2, z, `${row.name} · ${data.cats[i]}: ${fmtValue(v, data.unit)}`);
      });
    });
    catLabels(s, data.cats, 10, 4.3);
  }} />;
}
