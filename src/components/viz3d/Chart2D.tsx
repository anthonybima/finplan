/** The 2D kinds of the Visualize page (recharts, plus a small SVG heatmap). */
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Scatter, ScatterChart, Tooltip, Treemap, XAxis, YAxis, ZAxis } from 'recharts';
import { money, pct } from '../../lib/format';
import type { Kind, VizData } from '../../lib/vizData';
import { COLORS } from '../ui';
import { fmtValue, maxAbs } from './layout';

const color = (i: number) => COLORS[i % COLORS.length];
/** What the legend says for this chart (also drawn into the PNG). Charts that name their marks themselves need none. */
export function legendOf(d: VizData, kind: Kind): { name: string; color: string }[] {
  if (kind === 'donut') return d.cats.map((name, i) => ({ name: `${name} · ${fmtValue(d.series[0].values[i] || 0, d.unit, true)}`, color: color(i) }));
  if (['heatmap', 'treemap', 'waterfall', 'scatter', '3d-scatter', '3d-surface'].includes(kind)) return [];
  if (kind === '3d-tower') return [{ name: 'Net worth', color: COLORS[0] }, { name: 'Debt', color: COLORS[10] }];
  return d.series.length > 1 ? d.series.map((s, i) => ({ name: s.name, color: color(i) })) : [];
}

const axis = { tickLine: false, axisLine: false, fontSize: 11, stroke: 'var(--muted)' } as const;
const tipBox = { background: 'var(--card)', border: '1px solid var(--line)', borderRadius: 8, fontSize: 12 };

function Tile({ x, y, width, height, name, index }: any) {
  if (!(width > 0 && height > 0)) return null;
  return (
    <g>
      <rect x={x} y={y} width={width} height={height} rx={4} fill={color(index)} stroke="var(--card)" strokeWidth={2} />
      {width > 60 && height > 22 && <text x={x + 6} y={y + 16} fontSize={11} fontWeight={600} fill="#fff">{String(name).slice(0, Math.floor(width / 7))}</text>}
    </g>
  );
}

function Heatmap({ d }: { d: VizData }) {
  const L = 150, W = 52, H = 26, max = maxAbs(d), signed = d.series.some((s) => s.values.some((v) => (v || 0) < 0));
  const width = L + d.cats.length * W, height = (d.series.length + 1) * H;
  return (
    <div className="scroll-x"><svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Heatmap" fontSize={10}>
      {d.cats.map((c, i) => <text key={i} x={L + i * W + W / 2} y={16} textAnchor="middle" fill="var(--muted)">{c}</text>)}
      {d.series.map((s, j) => (
        <g key={s.name}>
          <text x={L - 8} y={(j + 1) * H + 17} textAnchor="end" fill="var(--ink)">{s.name.slice(0, 24)}</text>
          {s.values.map((v, i) => (
            <rect key={i} x={L + i * W + 1} y={(j + 1) * H + 1} width={W - 2} height={H - 2} rx={4}
              fill={!v ? 'var(--line)' : signed ? (v > 0 ? 'var(--good)' : 'var(--bad)') : 'var(--brand)'} fillOpacity={v ? 0.15 + 0.85 * (Math.abs(v) / max) : 0.4}>
              <title>{`${s.name} · ${d.cats[i]}: ${v == null ? '—' : fmtValue(v, d.unit)}`}</title>
            </rect>))}
        </g>))}
    </svg></div>
  );
}

export default function Chart2D({ d, kind }: { d: VizData; kind: Kind }) {
  if (kind === 'heatmap') return <Heatmap d={d} />;
  const rows = d.cats.map((cat, i) => ({ cat, ...Object.fromEntries(d.series.map((s, j) => [`s${j}`, s.values[i]])) }));
  const fmt = (v: unknown) => fmtValue(Number(v), d.unit);
  const yAxis = <YAxis {...axis} width={72} tickFormatter={(v) => fmtValue(v, d.unit, true)} />;
  const grid = <CartesianGrid vertical={false} stroke="var(--line)" />;
  const x = <XAxis {...axis} dataKey="cat" minTickGap={8} />;
  const tip = <Tooltip formatter={fmt} contentStyle={tipBox} />;
  let chart;
  if (kind === 'line') chart = (
    <LineChart data={rows}>{grid}{x}{yAxis}{tip}
      {d.series.map((s, j) => <Line isAnimationActive={false} key={j} dataKey={`s${j}`} name={s.name} stroke={color(j)} strokeWidth={2} dot={rows.length < 30} />)}
    </LineChart>);
  else if (kind === 'donut') chart = (
    <PieChart><Pie isAnimationActive={false} data={d.cats.map((name, i) => ({ name, value: d.series[0].values[i] }))} dataKey="value" nameKey="name" innerRadius="52%" outerRadius="88%" paddingAngle={1}>
      {d.cats.map((_, i) => <Cell key={i} fill={color(i)} stroke="var(--card)" />)}</Pie>{tip}</PieChart>);
  else if (kind === 'treemap') chart = (
    <Treemap isAnimationActive={false} data={d.cats.map((name, i) => ({ name, size: d.series[0].values[i] || 0 }))} dataKey="size" content={<Tile />}>{tip}</Treemap>);
  else if (kind === 'scatter') chart = (
    <ScatterChart margin={{ top: 12, right: 12 }}>
      <CartesianGrid stroke="var(--line)" />
      <XAxis {...axis} type="number" dataKey="value" name="Value" tickFormatter={(v) => money(v, true)} />
      <YAxis {...axis} type="number" dataKey="ret" name="Return" width={56} tickFormatter={(v) => pct(v, 0)} />
      <ZAxis type="number" dataKey="weight" range={[60, 600]} name="Weight" />
      <Tooltip contentStyle={tipBox} formatter={(v, n) => (n === 'Value' ? money(Number(v)) : pct(Number(v)))} labelFormatter={() => ''} />
      {d.points!.map((p, i) => <Scatter isAnimationActive={false} key={i} name={p.name} data={[p]} fill={p.ret >= 0 ? 'var(--good)' : 'var(--bad)'} label={{ dataKey: () => p.name, position: 'top', fontSize: 10, fill: 'var(--ink)' }} />)}
    </ScatterChart>);
  else if (kind === 'waterfall') {
    let run = 0;
    const steps = d.cats.map((cat, i) => { const v = d.series[0].values[i] || 0, from = run; run += v; return { cat, range: [i ? from : 0, run], v }; });
    chart = (
      <BarChart data={steps}>{grid}{x}{yAxis}
        <Tooltip contentStyle={tipBox} formatter={(_v, _n, p: any) => fmt(p.payload.v)} />
        <Bar isAnimationActive={false} dataKey="range" name={d.series[0].name} radius={3}>
          {steps.map((s, i) => <Cell key={i} fill={i === 0 ? 'var(--brand)' : s.v >= 0 ? 'var(--good)' : 'var(--bad)'} />)}</Bar>
      </BarChart>);
  } else chart = (
    <BarChart data={rows}>{grid}{x}{yAxis}<Tooltip formatter={fmt} contentStyle={tipBox} cursor={{ fill: 'var(--bg)' }} />
      {d.series.map((s, j) => <Bar isAnimationActive={false} key={j} dataKey={`s${j}`} name={s.name} fill={color(j)} stackId={kind === 'stacked' ? 'a' : undefined} stroke="var(--card)" />)}
    </BarChart>);
  return <div style={{ height: 380 }}><ResponsiveContainer>{chart}</ResponsiveContainer></div>;
}
