export type TxnType = 'income' | 'expense' | 'transfer';

export interface Txn {
  id: string;
  date: string; // YYYY-MM-DD
  amount: number; // always positive
  type: TxnType;
  category: string;
  account: string; // account id
  note: string;
  source: 'manual' | 'import' | 'estatement' | 'receipt';
}

export type AccountKind = 'cash' | 'bank' | 'ewallet' | 'investment' | 'asset' | 'debt' | 'receivable';
export type AssetClass = 'cash' | 'deposit' | 'bond' | 'stock' | 'mutualfund' | 'crypto' | 'gold' | 'property' | 'receivable';

/** Details of a loan (lib/loans.ts). direction 'from' = money I borrowed (kind 'debt', utang); 'to' = money I lent (kind 'receivable', piutang). */
export interface LoanPayment { id: string; date: string; amount: number; note?: string }
export interface LoanInfo {
  direction: 'from' | 'to';
  counterparty: string; // who lent / borrowed: a person or an institution. Never sent to Claude unless names are included (lib/aiContext.ts)
  principal?: number;   // amount lent / borrowed originally, in the account's currency
  start?: string;       // YYYY-MM-DD
  due?: string;         // YYYY-MM-DD
  note?: string;
  payments?: LoanPayment[]; // repayments recorded so far (each one also reduced `balance`)
}

/** One balance reading of an account (lib/growth.ts records them in the data update, one per day at most). `v` = rupiah balance (debt: positive), `fx` = balance in the account currency. */
export type HistorySrc = 'manual' | 'import' | 'statement' | 'sync' | 'update';
export interface BalancePoint { d: string; v: number; fx?: number; r?: number; ro?: boolean; src?: HistorySrc } // r = live rate that day; ro = only the rate moved (not an upload)
export type FxValuation = 'live' | 'average';

export interface FxLot { id: string; date: string; type: 'opening' | 'buy' | 'sell' | 'interest'; amount: number /* units, > 0 */; rate: number /* Rp per unit */; note?: string }

export interface Account {
  id: string;
  name: string;
  kind: AccountKind;
  balance: number; // for debt: outstanding amount (positive)
  assetClass?: AssetClass; // investment / asset
  interestRate?: number; // debt APR %, or deposit rate %
  monthlyPayment?: number; // debt installment
  updatedAt: string;
  synced?: Source; // managed automatically by a connection
  opened?: string; // year the account was opened / asset bought: "2019" (or "2019-03")
  openedSet?: boolean; // synced account: `opened` was typed by you, so re-syncs keep it instead of the positions' oldest year
  group?: string;  // bank / app / insurer, e.g. "Mayapada": accounts are grouped by it in Portfolio
  currency?: string;    // account currency (ISO, e.g. USD, SGD); absent / IDR = rupiah
  fxBalance?: number;   // amount in that currency; `balance` is its rupiah value under the chosen valuation (lib/fx.ts idrValue)
  avgRate?: number;     // rupiah per 1 unit of `currency`: the average acquisition rate (kurs perolehan, lib/fxCost.ts)
  avgRateAuto?: boolean; // false = typed by hand; otherwise maintained from balance changes
  fxLots?: FxLot[];     // transactions in the foreign currency; when present, `avgRate` comes from them only (lib/fxLots.ts)
  valuation?: FxValuation; // overrides settings.fxValuation for this account
  maturity?: string;    // maturity date (bonds, time deposits), YYYY-MM-DD
  tenorMonths?: number; // duration / term (jangka waktu) of a deposit, bond or loan, in months
  accountNo?: string; // full account number (encrypted on the device and in sync; never sent to Claude)
  ref?: string;    // masked label from the last 4 characters, e.g. "···9990"
  needsBalance?: boolean; // imported without a balance: enter it in the monthly update
  portfolio?: string; // portfolio id (Settings.portfolios); missing = 'main' (lib/portfolios.ts)
  owner?: string;   // account holder, e.g. "Anthony", "Spouse"; missing = the main taxpayer (lib/portfolios.ts ownerOf). Never sent to Claude.
  loan?: LoanInfo; // kind 'debt' / 'receivable' only: who, how much, when, repayments (lib/loans.ts)
  history?: BalancePoint[]; // balance readings over time (≤60, older ones thinned to month-end); never copied by Duplicate, never sent to Claude
  sptInclude?: boolean; // "Lapor di SPT": undefined = yes; only false is stored (lib/sptCodes.ts)
  sptCode?: string; // SPT Tahunan asset / debt code override (lib/sptCodes.ts); missing = guessed from kind / class / name
}

export type Source = 'bitget' | 'bittime' | 'alpaca' | 'pluang' | 'stockbit' | 'tradingview' | 'manual';

/** One investment position (from a connected app or entered by hand). */
export interface Holding {
  id: string;
  source: Source;
  symbol: string; // BBCA, AAPL, BTC
  name: string;
  assetClass: AssetClass;
  qty: number; // units (shares, coins). IDX: shares, not lots
  avgPrice: number; // per unit, in `currency`
  price: number; // last price per unit, in `currency`
  currency: 'IDR' | 'USD';
  market?: 'IDX' | 'US' | 'CRYPTO' | 'OTHER';
  tv?: string; // TradingView symbol override, e.g. IDX:BBCA
  excluded?: boolean; // e.g. paper-trading money: shown, but not counted in net worth
  category?: string; // source's own grouping, e.g. 'US Stocks'
  priceAt?: string;
  opened?: string; // year of first purchase: "2021" (or "2021-06")
}

export interface ConnectionState { lastSync?: string; status?: 'ok' | 'error'; message?: string; via?: 'mcp' | 'file' | 'api'; summary?: Record<string, number> }

export interface Budget { category: string; limit: number }

export interface Goal {
  id: string;
  name: string;
  target: number;
  current: number;
  targetDate: string; // YYYY-MM-DD
  monthlyContribution: number;
  assetClass: AssetClass; // where the money is invested
  portfolio?: string; // portfolio id (Settings.portfolios); missing = 'main'
}

/** One slice of the income split rule: share of income for a portfolio, and where in that portfolio the money should go. */
export interface IncomeShare { portfolio: string; pct: number; account?: string }
/** An income transaction split across portfolios (lib/incomeSplit.ts): a draft until the money is marked dispersed. */
export interface Allocation {
  id: string;
  txn: string; // income txn id
  date: string;
  amount: number;
  source?: string; // account id the income landed in (txn.account)
  splits: (IncomeShare & { amount: number })[];
  status: 'draft' | 'dispersed';
  dispersedAt?: string;
  note?: string;
  moves?: { txn: string; from: string; to: string; amount: number }[]; // transfers made when dispersed, so undo can reverse them
}

export interface Snapshot {
  date: string;
  netWorth: number;
  assets: number;
  liabilities: number;
  liquid: number;
  weekIncome: number;
  weekExpense: number;
  note: string;
  byPortfolio?: Record<string, { assets: number; debt: number; net: number }>;
}

export interface CategoryRule { keyword: string; category: string }

export interface RiskAnswers { horizon: number; reaction: number; experience: number; income: number; goal: number }

export type WidgetType = 'quote' | 'ratio' | 'list' | 'compare';
export interface Widget {
  id: string; type: WidgetType; title: string; symbols: string[];
  range: '1D' | '5D' | '1M' | '3M' | '6M' | 'YTD' | '1Y' | '5Y';
  chart: 'area' | 'line' | 'candle'; size: 's' | 'm' | 'l';
  source?: 'auto' | 'yahoo' | 'alpaca'; // where FinPlan gets the numbers
  view?: 'native' | 'tradingview'; // draw with FinPlan, or embed TradingView's live chart
}
export interface MarketDashboard { id: string; name: string; refreshSec: number; widgets: Widget[] }

export interface MonthlyReminder {
  enabled: boolean;
  week: 1 | 2 | 3 | 4 | 5;   // 5 = last
  day: number;               // 0 = Sunday … 6 = Saturday
  time: string;              // "09:00", for notifications and the calendar event
  notify: boolean;           // device notification when FinPlan is open on/after the day
  doneMonth?: string;        // "YYYY-MM" completed
  snoozeUntil?: string;      // ISO date: hide the banner until this day
  notifiedMonth?: string;    // "YYYY-MM" a device notification was already shown
}

/** K/I = kawin, penghasilan istri digabung; HB = hidup berpisah; PH = pisah harta; MT = memilih terpisah (lib/sptTax.ts). */
export type PtkpStatus = 'TK' | 'K' | 'KI' | 'HB' | 'PH' | 'MT';
/** A withholding slip (L-1 E). `final` slips are not a tax credit. */
export interface SptBukti { pemotong: string; nomor?: string; tanggal?: string; jenis?: string; bruto?: number; pph: number; final?: boolean }
/** What you type for one tax year's SPT (settings.sptInputs): key "2025" (main taxpayer) or "2025|Name". */
export interface SptInput {
  status?: PtkpStatus;
  dependents?: number; // tanggungan at the start of the year
  bruto?: number; neto?: number; // penghasilan from pekerjaan
  netoLain?: number;   // other non-final domestic net income
  bukti?: SptBukti[];
  cost?: Record<string, { nilai: number; tahun?: string }>; // account id → nilai perolehan (stored under the year key, not per owner)
  carry?: Record<string, 'keep' | 'disposed'>; // last year's row (SptPrevRow.key) that has no FinPlan account
}
/** One harta / utang row read from last year's SPT (lib/sptPrev.ts). `nilai` = value at year end (utang: saldo); 0 = not shown. */
export interface SptPrevRow { key: string; kode: string; nama: string; tahun: string; perolehan: number; nilai: number }
export interface SptPrev {
  year: number; status?: PtkpStatus; dependents?: number; neto?: number; pph?: number;
  harta: SptPrevRow[]; utang: SptPrevRow[]; tanggungan: { nama: string; hubungan: string }[]; // no NIK / NPWP is kept
}

/** Taxpayer identity and dependents for the SPT Tahunan draft (lib/spt.ts). Personal identifiers: never sent to Claude (lib/aiContext.ts). */
export interface Taxpayer {
  name?: string; nik?: string; npwp?: string; address?: string;
  status?: PtkpStatus;
  dependents?: { name: string; nik?: string; relation: string; job?: string }[];
}

export interface Settings {
  currency: string;
  locale: string;
  name: string;
  weeklyDay: number; // 0 = Sunday
  lastWeeklyReview?: string;
  risk?: RiskAnswers;
  feeds: string[];
  rules: CategoryRule[];
  monthlyIncomeTarget?: number;
  usdIdr: number;
  fxValuation?: FxValuation; // value foreign-currency accounts at; missing = 'average' (live when an account has no average)
  usdIdrAt?: string;
  portfolios?: { id: string; name: string; color?: string }[]; // user-defined portfolios; 'main' (Personal) always exists
  incomeSplit?: IncomeShare[]; // how income is split across portfolios (pct sums to 100)
  incomeSplitSince?: string;   // YYYY-MM-DD the rule was first set: only income from then on gets a draft
  fxRates?: Record<string, { rate: number; at: string; src: 'live' | 'manual' | 'default' }>; // rupiah per unit, other than USD
  connections: Partial<Record<Source, ConnectionState>>;
  privacyNoProxy?: boolean;
  newsV2?: boolean;
  dashboards?: MarketDashboard[];
  marketsLayout?: number; // sample-layout version applied to saved dashboards
  liveAt?: string; // last live refresh of prices and exchange rates (lib/live.ts)
  activeDashboard?: string;
  lastBackupAt?: string;
  monthlyUpdate?: MonthlyReminder;
  devicesNeedApproval?: boolean; // new devices wait until an allowed device approves them
  taxpayer?: Taxpayer;
  sptYearEnd?: Record<string, Record<string, number>>; // tax year → account id → rupiah value on 31 Dec; a value typed here wins over Account.history
  sptInputs?: Record<string, SptInput>;
  sptPrev?: Record<string, SptPrev>; // last year's SPT as imported, same keys
  recentSpotlight?: string[];    // ids of the last things picked in the ⌘K search (lib/spotlight.ts)
  keepDemo?: boolean;            // user chose to keep the sample data (hides the 'remove sample data' banner)
}

export interface NewsItem { title: string; link: string; date: string; source: string; summary: string; section?: string }

export interface AppData {
  version: 1;
  accounts: Account[];
  txns: Txn[];
  budgets: Budget[];
  goals: Goal[];
  snapshots: Snapshot[];
  holdings: Holding[];
  settings: Settings;
  /** Devices that opened this account (phones, computers), by Browser ID: see lib/devices.ts */
  devices?: import('./devices').DeviceRec[];
  /** Insurance policies: never counted in net worth (lib/insurance.ts) */
  policies?: import('./insurance').Policy[];
  /** Income split drafts / dispersed allocations (lib/incomeSplit.ts) */
  allocations?: Allocation[];
}

export const EXPENSE_CATEGORIES = [
  'Food & Dining', 'Groceries', 'Transport', 'Housing', 'Utilities', 'Health', 'Education',
  'Shopping', 'Entertainment', 'Family & Gifts', 'Insurance', 'Debt Payment', 'Charity / Zakat', 'Fees & Admin', 'Other',
];
export const INCOME_CATEGORIES = ['Salary', 'Business', 'Bonus', 'Investment Return', 'Other Income'];

// Needs / wants / savings mapping for 50/30/20 analysis
export const NEEDS = new Set(['Groceries', 'Transport', 'Housing', 'Utilities', 'Health', 'Education', 'Insurance', 'Debt Payment', 'Fees & Admin']);
