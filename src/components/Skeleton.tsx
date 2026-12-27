/** Placeholder with the page's layout while its code loads: heading, stat tiles, cards. */
import type { Page } from '../lib/pages';

const SHAPE: Partial<Record<Page, [stats: number, cards: number, cols?: 2 | 3]>> = {
  markets: [8, 2, 2], recap: [4, 2, 2], txns: [0, 1], plan: [0, 4, 2], wealth: [4, 2], connections: [0, 4, 2], visualize: [0, 2], settings: [0, 4, 2], analyst: [4, 2, 2], risk: [4, 4, 2],
};
const bars = (n: number) => Array.from({ length: n }, (_, i) => i);

export default function Skeleton({ page }: { page: Page }) {
  const [stats, cards, cols] = SHAPE[page] || [0, 3];
  return (
    <div className="skeleton" role="status" aria-label="Loading page">
      <div className="page-head"><div><div className="sk sk-title" /><div className="sk sk-sub" /></div></div>
      {stats > 0 && <div className="grid g4 keep">{bars(stats).map((i) => <div key={i} className="card stat"><div className="sk sk-line" /><div className="sk sk-title" /></div>)}</div>}
      <div className={`grid mt ${cols ? `g${cols}` : ''}`}>{bars(cards).map((i) => <div key={i} className="card"><div className="sk sk-line" /><div className="sk sk-block" /></div>)}</div>
    </div>
  );
}
