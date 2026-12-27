import { COLORS } from '../ui';
import { money, pct } from '../../lib/format';
import type { VizData } from '../../lib/vizData';
import Scene3D from './Scene3D';

/** Holdings: return (left–right), weight (up), volatility (depth); bigger ball = more money. */
export default function Scatter3D({ data, id, onFail }: { data: VizData; id: string; onFail: () => void }) {
  return <Scene3D id={id} onFail={onFail} build={(s) => {
    const p = data.points || [];
    const top = (f: (x: (typeof p)[number]) => number) => Math.max(1e-9, ...p.map((x) => Math.abs(f(x))));
    const r = top((x) => x.ret), w = top((x) => x.weight), v = top((x) => x.vol), val = top((x) => x.value);
    p.forEach((x) => {
      const px = (x.ret / r) * 5, py = (x.weight / w) * 5 + 0.3, pz = (x.vol / v - 0.5) * 7;
      s.dot(0.18 + 0.45 * Math.sqrt(x.value / val), COLORS[x.ret >= 0 ? 0 : 10], px, py, pz, `${x.name}: return ${pct(x.ret)}, weight ${pct(x.weight)}, volatility ${pct(x.vol, 0)}, ${money(x.value)}`);
      s.label(x.name, px, py + 0.8, pz);
    });
    s.label('Return →', 6, -0.3, 4.3); s.label('Weight ↑', -6.5, 5.5, -3.5); s.label('Volatility', -6.5, -0.3, 3);
  }} />;
}
