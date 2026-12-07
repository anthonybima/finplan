import type { AppData } from './types';
import { downloadRows } from './tableExport';
import { accountsSpec, txnsSpec } from './tableSpecs';
import { portfolioData, selectedPortfolio } from './portfolios';

export type ExportDo = 'exportPortfolioXlsx' | 'exportPortfolioPdf' | 'exportTxnsXlsx';
/** The spotlight actions "Export portfolio to Excel / PDF" (the portfolio chosen on the Portfolio page) and "Export transactions to Excel" (all of them, newest first). Returns the file name. */
export function exportDo(what: ExportDo, d: AppData) {
  if (what === 'exportTxnsXlsx') return downloadRows(txnsSpec(d, [...d.txns].sort((a, z) => z.date.localeCompare(a.date)), null), 'xlsx');
  const pf = selectedPortfolio(d.settings), pd = portfolioData(d, pf);
  return downloadRows(accountsSpec(pd, null, pf, pd.accounts), what === 'exportPortfolioPdf' ? 'pdf' : 'xlsx');
}
