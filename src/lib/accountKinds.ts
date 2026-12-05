import type { AccountKind } from './types';

export const KIND_LABEL: Record<AccountKind, string> = { bank: 'Bank account', ewallet: 'E-wallet', cash: 'Cash', investment: 'Investment', asset: 'Other asset', receivable: 'Loan given (piutang)', debt: 'Debt / loan' };
