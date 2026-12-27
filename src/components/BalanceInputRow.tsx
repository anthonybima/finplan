import type { ReactNode } from 'react';
import type { Account, Settings } from '../lib/types';
import { isFx } from '../lib/fx';
import { withFxAmount } from '../lib/fxCost';
import { money } from '../lib/format';
import { MoneyInput } from './ui';

/** A typed balance: rupiah value, plus the amount in its own currency for a foreign-currency account. */
export interface BalanceEntry { balance: number; fxBalance?: number }

/** Account `a` with the typed balance, as checked on `day`. */
export function withEntry(a: Account, e: BalanceEntry, day: string): Account {
  const { needsBalance: _n, ...rest } = a;
  return { ...rest, balance: e.balance, ...(isFx(a) && e.fxBalance !== undefined ? { fxBalance: e.fxBalance } : {}), updatedAt: day };
}

/** One "new balance" row (weekly review, monthly update): description on the left; input in the account's currency, rupiah below. */
export function BalanceInputRow({ a, settings, value, onChange, className, children }: { a: Account; settings: Settings; value: BalanceEntry; onChange: (e: BalanceEntry) => void; className: string; children: ReactNode }) {
  return (
    <div className={className}>
      <div className="grow" style={{ minWidth: 0 }}>{children}</div>
      <div style={{ width: 190 }}>{isFx(a)
        ? <><MoneyInput currency={a.currency} label={`${a.name} in ${a.currency}`} value={value.fxBalance ?? 0} onChange={(v) => onChange({ fxBalance: v, balance: withFxAmount(a, v, settings).balance })} />
            <div className="small muted" style={{ textAlign: 'right' }}>≈ {money(value.balance)}</div></>
        : <MoneyInput value={value.balance} onChange={(balance) => onChange({ balance })} />}</div>
    </div>
  );
}
