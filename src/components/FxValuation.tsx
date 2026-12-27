import type { AppData, FxValuation } from '../lib/types';
import { Seg } from './ui';

/** "Value foreign-currency accounts at: My average rate / Live rate" (Settings and Portfolio → By currency). */
export function FxValuationToggle({ data, update }: { data: AppData; update: (fn: (d: AppData) => AppData) => void }) {
  return (
    <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }} data-testid="fx-valuation">
      <span className="small muted">Value foreign-currency accounts at:</span>
      <Seg value={data.settings.fxValuation ?? 'average'} onChange={(v: FxValuation) => update((d) => ({ ...d, settings: { ...d.settings, fxValuation: v } }))} options={[{ v: 'average', l: 'My average rate' }, { v: 'live', l: 'Live rate' }]} />
    </div>
  );
}
