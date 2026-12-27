import { PageHeader } from '../components/layout';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Image as ImageIcon } from 'lucide-react';
import type { ViewProps } from '../App';
import { GROUPS, toSpec, VIZ, vizById, type Kind, type VizData } from '../lib/vizData';
import { ownerList } from '../lib/portfolios';
import { downloadRows } from '../lib/tableExport';
import { BREADTH, breadthSymbols, buildCalendar, type Calendar } from '../lib/breadth';
import { getSeries, type Pt } from '../lib/market';
import { useIntent } from '../lib/intent';
import { PortfolioBar, usePortfolio } from '../components/PortfolioBar';
import { Card, Seg, toast } from '../components/ui';
import Chart2D, { legendOf } from '../components/viz3d/Chart2D';
import Bars3D from '../components/viz3d/Bars3D';
import Surface3D from '../components/viz3d/Surface3D';
import Scatter3D from '../components/viz3d/Scatter3D';
import Tower3D from '../components/viz3d/Tower3D';
import { hasWebGL } from '../components/viz3d/Scene3D';
import { exportPng } from '../components/viz3d/exportPng';
import '../components/viz3d/viz.css';

const KIND_NAME: Record<Kind, string> = { line: 'Line', bar: 'Bars', stacked: 'Stacked', donut: 'Donut', treemap: 'Treemap', heatmap: 'Heatmap', scatter: 'Scatter', waterfall: 'Waterfall', '3d-bars': '3D bars', '3d-surface': '3D surface', '3d-scatter': '3D scatter', '3d-tower': '3D towers' };
const VIEW3D = { '3d-bars': Bars3D, '3d-surface': Surface3D, '3d-scatter': Scatter3D, '3d-tower': Tower3D } as const;
/** The 2D chart shown when 3D (WebGL) is not available. */
const FLAT: Partial<Record<Kind, Kind>> = { '3d-bars': 'bar', '3d-surface': 'line', '3d-scatter': 'scatter', '3d-tower': 'bar' };
const RANGES = [{ v: '6', l: '6m' }, { v: '12', l: '1y' }, { v: '36', l: '3y' }, { v: '0', l: 'All' }] as const;

/** IDX sector returns of the last 20 sessions, fetched only while that view is open. */
function useBreadth(on: boolean): Calendar | null {
  const [cal, setCal] = useState<Calendar | null>(null);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    const m = BREADTH[0], series: Record<string, Pt[]> = {}, offs: Record<string, number> = {};
    Promise.all(breadthSymbols(m).map((s) => getSeries(s, '3M').then((x) => { series[s] = x.points; offs[s] = x.gmtoffset ?? 0; }).catch(() => {})))
      .then(() => { if (alive) setCal(buildCalendar(m, series, offs)); });
    return () => { alive = false; };
  }, [on]);
  return cal;
}

/** Visualize: a catalog of everything FinPlan's data can show, as charts and 3D models. */
export default function Visualize({ data }: ViewProps) {
  const [id, setId] = useState(VIZ[0].id);
  const [picked, setKind] = useState<Kind | null>(null);
  const [q, setQ] = useState('');
  const [range, setRange] = useState<(typeof RANGES)[number]['v']>('12');
  const [pid, setPid] = usePortfolio(data);
  const [ownerPick, setOwner] = useState('all');
  const [webgl, setWebgl] = useState(hasWebGL);
  const chart = useRef<HTMLDivElement>(null);
  const pick = (v: string) => { setId(v); setKind(null); };
  useIntent(['viz'], (i) => { if (i.t === 'viz') pick(i.id); });

  const viz = vizById(id) || VIZ[0];
  const owners = useMemo(() => ownerList(data), [data]);
  const owner = owners.includes(ownerPick) ? ownerPick : 'all';
  const breadth = useBreadth(viz.id === 'breadth');
  const d: VizData = useMemo(() => viz.build(data, { pid, owner, months: Number(range) || undefined, breadth }), [viz, data, pid, owner, range, breadth]);
  const kind = picked && viz.kinds.includes(picked) ? picked : viz.kinds[0];
  const shown = !webgl && FLAT[kind] ? FLAT[kind]! : kind;
  const View = VIEW3D[shown as keyof typeof VIEW3D];
  const legend = d.empty ? [] : legendOf(d, shown);
  const found = VIZ.filter((v) => `${v.title} ${v.group}`.toLowerCase().includes(q.trim().toLowerCase()));

  const png = () => exportPng(chart.current!, viz.title, legend, `FinPlan_${viz.id}.png`).catch(() => toast('Could not make the picture'));
  const xlsx = () => downloadRows(toSpec(viz, d), 'xlsx').then((n) => toast(`Saved ${n}`)).catch(() => toast('Could not make the file'));

  return (
    <>
      <PageHeader title="Visualize" sub="Everything your data can show, in charts and 3D" />
      <PortfolioBar data={data} cur={pid} onPick={setPid} />
      {owners.length > 1 && <div className="pf-bar" role="group" aria-label="Pemilik"><span className="small muted pf-label">Pemilik:</span>
        {['all', ...owners].map((o) => <span key={o} className={`chip pf-chip ${owner === o ? 'on' : ''}`}><button className="pf-pick" onClick={() => setOwner(o)} aria-pressed={owner === o}>{o === 'all' ? 'Semua' : o}</button></span>)}</div>}
      <div className="viz-layout">
        <aside className="card viz-list" aria-label="Charts">
          <input className="input" type="search" placeholder="Search charts" aria-label="Search charts" value={q} onChange={(e) => setQ(e.target.value)} />
          {GROUPS.filter((g) => found.some((v) => v.group === g)).map((g) => (
            <div key={g}><h3>{g}</h3>{found.filter((v) => v.group === g).map((v) => <button key={v.id} className={`nav-btn ${v.id === viz.id ? 'active' : ''}`} onClick={() => pick(v.id)}>{v.title}</button>)}</div>))}
          {!found.length && <div className="empty small">No chart matches.</div>}
        </aside>
        <div>
          <select className="input viz-pick mt-s" aria-label="Chart" value={viz.id} onChange={(e) => pick(e.target.value)}>
            {GROUPS.map((g) => <optgroup key={g} label={g}>{VIZ.filter((v) => v.group === g).map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}</optgroup>)}
          </select>
          <Card title={viz.title} action={<span className="row" style={{ gap: 8 }}>
            <button className="btn sm" onClick={png} disabled={!!d.empty}><ImageIcon size={14} /> Export PNG</button>
            <button className="btn sm" onClick={xlsx} disabled={!!d.empty}><Download size={14} /> Export data (Excel)</button></span>}>
            <div className="row between" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              <Seg value={kind} onChange={setKind} options={viz.kinds.map((k) => ({ v: k, l: KIND_NAME[k] }))} />
              <Seg value={range} onChange={setRange} options={[...RANGES]} />
            </div>
            {!webgl && FLAT[kind] && <div className="small muted">3D is not available on this device: showing the flat chart.</div>}
            <div ref={chart} data-testid="viz-chart">
              {d.empty ? <div className="empty">{d.empty}</div> : View ? <View data={d} id={`${viz.id}|${kind}|${JSON.stringify(d)}`} onFail={() => setWebgl(false)} /> : <Chart2D d={d} kind={shown} />}
            </div>
            {legend.length > 0 && <div className="viz-legend">{legend.map((l) => <span key={l.name}><i style={{ background: l.color }} />{l.name}</span>)}</div>}
            {d.note && !d.empty && <div className="small muted mt-s">{d.note}</div>}
          </Card>
        </div>
      </div>
    </>
  );
}
