import { COLORS } from '../ui';
import type { VizData } from '../../lib/vizData';
import Scene3D from './Scene3D';
import { catLabels, fmtValue, maxAbs, spread } from './layout';

/** A surface over category (years) × series (percentiles); a dot on every value carries the tooltip. */
export default function Surface3D({ data, id, onFail }: { data: VizData; id: string; onFail: () => void }) {
  return <Scene3D id={id} onFail={onFail} build={(s) => {
    const n = data.cats.length, m = data.series.length, max = maxAbs(data), pos: number[] = [], col: number[] = [], idx: number[] = [];
    const lo = [0.08, 0.46, 0.43], hi = [0.96, 0.62, 0.04]; // teal (low) → amber (high)
    data.series.forEach((row, j) => {
      const z = spread(j, m, 6);
      s.label(row.name, -6, 0.2, z);
      row.values.forEach((v, i) => {
        const t = (v || 0) / max, x = spread(i, n, 10);
        pos.push(x, t * 6, z); col.push(...lo.map((c, k) => c + (hi[k] - c) * t));
        s.dot(0.12, COLORS[j % COLORS.length], x, t * 6, z, `${row.name} · ${data.cats[i]}: ${fmtValue(v || 0, data.unit)}`);
        if (i && j) { const a = j * n + i; idx.push(a - n - 1, a - n, a, a - n - 1, a, a - 1); }
      });
    });
    const g = new s.T.BufferGeometry();
    g.setAttribute('position', new s.T.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new s.T.Float32BufferAttribute(col, 3));
    g.setIndex(idx); g.computeVertexNormals();
    s.add(new s.T.Mesh(g, s.material()));
    catLabels(s, data.cats, 10, 3.8, 11);
  }} />;
}
