import { Table } from './layout';
import { useMemo } from 'react';
import type { AppData } from '../lib/types';
import { portfolioProjection } from '../lib/projection';
import { money, pct } from '../lib/format';
import { Card } from './ui';

/** Where one portfolio's own money, return and monthly contribution lead in 1 / 3 / 5 / 10 years (10th–90th percentile band). */
export function ProjectionCard({ data, pid, name }: { data: AppData; pid: string; name: string }) {
  const p = useMemo(() => portfolioProjection(data, pid), [data.accounts, data.txns, data.goals, data.settings, pid]);
  const max = Math.max(1, ...p.rows.map((r) => r.p90));
  return (
    <Card title={`Projection · ${name}`} className="mt" action={<span className="small muted">{pct(p.share, 0)} of all assets</span>}>
      <div className="pj-inputs small">
        <span>Value <b>{money(p.value, true)}</b></span>
        <span>Expected return <b>{pct(p.ret)}</b>/yr</span>
        <span>Volatility <b>{pct(p.vol)}</b></span>
        <span>Adds <b>{money(p.monthly, true)}</b>/mo</span>
        <span>{p.from === 'split' ? <>Income share <b>{p.pct}%</b></> : <>from goals (no income split)</>}</span>
      </div>
      <div className="scroll-x mt-s"><Table className="table pj-table">
        <thead><tr><th>In</th><th className="r">Expected</th><th className="r">Low (10%)</th><th className="r">High (90%)</th><th className="hide-m">Range</th></tr></thead>
        <tbody>{p.rows.map((r) => (
          <tr key={r.years}>
            <td>{r.years} yr</td><td className="r"><b>{money(r.expected, true)}</b></td><td className="r">{money(r.p10, true)}</td><td className="r">{money(r.p90, true)}</td>
            <td className="hide-m"><div className="pj-bar"><span style={{ left: `${(r.p10 / max) * 100}%`, width: `${((r.p90 - r.p10) / max) * 100}%` }} /><i style={{ left: `${(r.expected / max) * 100}%` }} /></div></td>
          </tr>))}
        </tbody>
      </Table></div>
      <div className="small muted mt-s">Estimates from this portfolio's allocation (long-run assumptions in Risk), not forecasts. Low / high = 10th / 90th percentile of 1,500 simulated paths.</div>
    </Card>
  );
}
