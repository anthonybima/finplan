/**
 * Spotlight search (⌘K / Ctrl+K): what can be found, how it is scored and grouped. Pure functions (no React, no I/O), so they can be unit tested.
 * The UI is components/Spotlight.tsx; what happens on Enter (`Act`) is carried out in App.tsx.
 * Privacy: an account is found by its name, bank, owner and the LAST 4 characters of its number; the full account number is never read here.
 */
import type { AppData, Source } from './types';
import { PAGES, WEALTH_TABS, type Page } from './pages';
import { KIND_LABEL } from './accountKinds';
import { CATALOG } from './marketCatalog';
import { money } from './format';
import { groupOf } from './institutions';
import { refOf } from './accountNo';
import { isFx, usedCurrencies } from './fx';
import { SOURCE_LABEL } from './holdings';
import { isLoan, counterpartyOf, directionOf } from './loans';
import { VIZ } from './vizData';

export type Group = 'Recent' | 'Pages' | 'Actions' | 'Accounts' | 'Holdings' | 'Goals' | 'Transactions' | 'Markets';
export const GROUP_ORDER: Group[] = ['Recent', 'Pages', 'Actions', 'Accounts', 'Holdings', 'Goals', 'Transactions', 'Markets'];
export type DoKind = 'addAccount' | 'addLoanTo' | 'addLoanFrom' | 'addTxn' | 'scanReceipt' | 'import' | 'estatement' | 'monthly' | 'refreshPrices' | 'syncPluang' | 'newPortfolio' | 'exportPortfolioXlsx' | 'exportPortfolioPdf' | 'exportTxnsXlsx' | 'askClaude' | 'phoneView' | 'inviteUser' | 'addPasskey' | 'securitySettings' | 'lock' | 'signOut';
/** What Enter does. */
export type Act =
  | { t: 'page'; page: Page; tab?: string }
  | { t: 'do'; what: DoKind }
  | { t: 'account'; id: string; synced?: boolean }
  | { t: 'loan'; id: string }
  | { t: 'holding'; source: Source }
  | { t: 'goal'; id: string }
  | { t: 'txn'; q: string }
  | { t: 'market'; symbol: string };

export interface Item { id: string; group: Group; title: string; sub?: string; right?: string; keywords?: string; act: Act }
export interface Hit extends Item { score: number }
export interface Result { group: Group; items: Hit[]; more: number }

/* ------------------------------------------------------------------ matching */

/** Lower case, no accents. */
export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const WORD = /[^a-z0-9·]+/;

/** How well one query word matches a text (both normalised): 0 = no match, up to 100. Exact > prefix > word start > substring > subsequence. */
function wordScore(q: string, text: string, fuzzy = true): number {
  if (!q || !text) return 0;
  if (text === q) return 100;
  if (text.startsWith(q)) return 90;
  const words = text.split(WORD).filter(Boolean);
  const wi = words.findIndex((w) => w.startsWith(q));
  if (wi >= 0) return 82 - Math.min(wi * 3, 18);
  const si = text.indexOf(q);
  if (si >= 0) return 62 - Math.min(si / 2, 10);
  // subsequence ("gpy" → GoPay): the letters in order, starting at a word start, within a short window; never for numbers (they must be a real part of the text)
  if (!fuzzy || q.length < 2 || /^[\d.,-]+$/.test(q)) return 0;
  let best = 0;
  for (let s0 = 0; s0 < text.length; s0++) {
    if (text[s0] !== q[0] || !(s0 === 0 || WORD.test(text[s0 - 1]))) continue;
    let ti = 1, bonus = 4, prev = s0;
    for (let i = s0 + 1; i < Math.min(text.length, s0 + q.length * 2 + 2) && ti < q.length; i++) {
      if (text[i] !== q[ti]) continue;
      bonus += 1 + (prev === i - 1 ? 2 : 0) + (WORD.test(text[i - 1]) ? 3 : 0);
      prev = i; ti++;
    }
    if (ti === q.length) best = Math.max(best, 20 + Math.min(25, bonus));
  }
  return best;
}

/** Score of a query (words separated by spaces, all must match) against an item's title, then its sub line and keywords (a bit less). 0 = no match. */
export function scoreItem(query: string, it: Pick<Item, 'title' | 'sub' | 'keywords'>): number {
  const qs = norm(query).split(/\s+/).filter(Boolean);
  if (!qs.length) return 0;
  const title = norm(it.title), rest = norm(`${it.sub ?? ''} ${it.keywords ?? ''}`);
  let sum = 0;
  for (const q of qs) {
    const s = Math.max(wordScore(q, title), wordScore(q, rest, false) * 0.7);
    if (!s) return 0;
    sum += s;
  }
  return sum / qs.length - Math.min(title.length, 60) * 0.05; // shorter titles first on a tie
}

/** Search the items: best matches per group (default 8), groups ordered by their best hit. Empty query → nothing (the caller shows recents). */
export function search(items: Item[], query: string, perGroup = 8): Result[] {
  const by = new Map<Group, Hit[]>();
  for (const it of items) {
    const score = scoreItem(query, it);
    if (score > 0) by.set(it.group, [...(by.get(it.group) || []), { ...it, score }]);
  }
  return [...by.entries()]
    .map(([group, hits]) => { hits.sort((a, z) => z.score - a.score); return { group, items: hits.slice(0, perGroup), more: Math.max(0, hits.length - perGroup) }; })
    .sort((a, z) => z.items[0].score - a.items[0].score || GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(z.group));
}

/** The items in the order they are shown (for ↑ / ↓). */
export const flatten = (r: Result[]) => r.flatMap((g) => g.items);

/** Recent picks (by id, newest first) that still exist, at most `n`; shown when the query is empty. */
export function recents(items: Item[], ids: string[] | undefined, n = 5): Hit[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  return (ids || []).map((id) => byId.get(id)).filter((i): i is Item => !!i).slice(0, n).map((i) => ({ ...i, group: 'Recent', score: 1 }));
}
/** New recent list after picking `id`: newest first, no duplicates, at most 5. */
export const pushRecent = (ids: string[] | undefined, id: string) => [id, ...(ids || []).filter((x) => x !== id)].slice(0, 5);

/** What to show for an empty query: recents, then the first pages and actions. */
export function suggestions(items: Item[], ids: string[] | undefined): Result[] {
  const rec = recents(items, ids);
  const first = (g: Group, n: number) => items.filter((i) => i.group === g).slice(0, n).map((i) => ({ ...i, score: 1 }));
  return [{ group: 'Recent' as Group, items: rec, more: 0 }, { group: 'Actions' as Group, items: first('Actions', 6), more: 0 }, { group: 'Pages' as Group, items: first('Pages', 6), more: 0 }].filter((g) => g.items.length);
}

/* ------------------------------------------------------------------ what can be found */

/** Digit runs of 8+ (account numbers) in a label become "···1234": the full number is never shown or searched. */
export const maskNumbers = (s: string) => s.replace(/\d[\d\s-]{6,}\d/g, (m) => refOf(m.replace(/\D/g, '')) || '');

const ACTIONS: { what: DoKind; label: string; words: string; owner?: boolean; passkey?: boolean }[] = [
  { what: 'addAccount', label: 'Add account', words: 'new tambah akun rekening bank' },
  { what: 'addLoanTo', label: 'Add loan to someone (piutang)', words: 'lend lent pinjamkan piutang loan given' },
  { what: 'addLoanFrom', label: 'Add loan from someone (utang)', words: 'borrow borrowed utang hutang pinjam loan' },
  { what: 'addTxn', label: 'Add transaction', words: 'new tambah transaksi expense income pengeluaran' },
  { what: 'scanReceipt', label: 'Scan receipt / invoice', words: 'camera foto photo struk nota faktur kwitansi bill ocr kamera scan' },
  { what: 'import', label: 'Import data', words: 'csv excel xlsx upload impor' },
  { what: 'estatement', label: 'Import e-statement', words: 'pdf mutasi rekening koran statement' },
  { what: 'monthly', label: 'Monthly update: enter balances', words: 'update saldo balances bulanan reminder' },
  { what: 'refreshPrices', label: 'Refresh prices', words: 'live quotes harga kurs rates' },
  { what: 'syncPluang', label: 'Sync Pluang', words: 'pluang portfolio sinkron' },
  { what: 'newPortfolio', label: 'New portfolio', words: 'create buat portofolio' },
  { what: 'exportPortfolioXlsx', label: 'Export portfolio to Excel', words: 'download accounts xlsx spreadsheet ekspor unduh portofolio' },
  { what: 'exportPortfolioPdf', label: 'Export portfolio to PDF', words: 'download accounts print ekspor unduh portofolio' },
  { what: 'exportTxnsXlsx', label: 'Export transactions to Excel', words: 'download xlsx spreadsheet ekspor unduh transaksi' },
  { what: 'askClaude', label: 'Ask Claude', words: 'ai chat tanya' },
  { what: 'phoneView', label: 'Toggle phone view', words: 'mobile desktop layout tampilan' },
  { what: 'inviteUser', label: 'Invite a user', words: 'invite undang user pengguna akun account link member family keluarga', owner: true },
  { what: 'addPasskey', label: 'Add passkey (Face ID / fingerprint)', words: 'biometric face id touch id fingerprint windows hello sidik jari login masuk security keamanan', passkey: true },
  { what: 'securitySettings', label: 'Security settings', words: 'passkey recovery codes sign-in rules step-up keamanan pengaturan sandi password', passkey: true },
  { what: 'lock', label: 'Lock', words: 'kunci' },
  { what: 'signOut', label: 'Sign out', words: 'logout keluar' },
];

const fmtAmt = (n: number) => new Intl.NumberFormat('id-ID').format(Math.round(n));

/** Everything the search can find, from the app's data. Transactions: the latest `txns` only. */
export function buildItems(d: AppData, o: { txns?: number; owner?: boolean; passkey?: boolean } = {}): Item[] {
  const out: Item[] = [];
  const acctName = new Map(d.accounts.map((a) => [a.id, maskNumbers(a.name)]));

  for (const p of PAGES) out.push({ id: `page:${p.id}`, group: 'Pages', title: p.label, keywords: p.words, act: { t: 'page', page: p.id } });
  const fx = usedCurrencies(d).length > 0;
  for (const [tab, t] of Object.entries(WEALTH_TABS)) if (tab !== 'rates' || fx) out.push({ id: `page:wealth:${tab}`, group: 'Pages', title: `Portfolio · ${t.label}`, keywords: t.words, act: { t: 'page', page: 'wealth', tab } });

  for (const a of ACTIONS) if ((!a.owner || o.owner) && (!a.passkey || o.passkey)) out.push({ id: `act:${a.what}`, group: 'Actions', title: a.label, keywords: a.words, act: { t: 'do', what: a.what } });

  for (const v of VIZ) out.push({ id: `viz:${v.id}`, group: 'Actions', title: `Visualize: ${v.title}`, keywords: `chart grafik 3d ${v.group}`, act: { t: 'page', page: 'visualize', tab: v.id } });

  for (const a of d.accounts) {
    const ref = a.ref || refOf(a.accountNo), last4 = ref ? ref.replace(/^···/, '') : '';
    const loan = isLoan(a) && (a.loan || a.kind === 'receivable') ? counterpartyOf(a) : '';
    const sub = [KIND_LABEL[a.kind], groupOf(a) !== 'Other' ? groupOf(a) : '', a.owner, loan && `${directionOf(a) === 'to' ? 'to' : 'from'} ${loan}`, ref].filter(Boolean).join(' · ');
    out.push({
      id: `acct:${a.id}`, group: 'Accounts', title: acctName.get(a.id) || a.name, sub,
      right: a.needsBalance ? undefined : `${a.kind === 'debt' ? '−' : ''}${money(a.balance, true)}`,
      keywords: [last4, loan, a.loan?.note, a.group].filter(Boolean).join(' '),
      act: isLoan(a) && a.loan && !a.synced ? { t: 'loan', id: a.id } : { t: 'account', id: a.id, synced: !!a.synced },
    });
    // its modal holds the Transactions (valas) section with "Add buy"
    if (isFx(a) && !a.synced && !isLoan(a)) out.push({ id: `fxbuy:${a.id}`, group: 'Actions', title: `Add FX buy: ${acctName.get(a.id)}`, keywords: `valas dca beli kurs transaction ${a.currency}`, act: { t: 'account', id: a.id } });
  }
  for (const h of d.holdings) out.push({ id: `hold:${h.id}`, group: 'Holdings', title: `${h.symbol} · ${h.name}`, sub: `${SOURCE_LABEL[h.source] || h.source} · ${h.assetClass}`, keywords: h.tv, act: { t: 'holding', source: h.source } });
  for (const g of d.goals) out.push({ id: `goal:${g.id}`, group: 'Goals', title: g.name, sub: `${money(g.current, true)} of ${money(g.target, true)} by ${g.targetDate}`, act: { t: 'goal', id: g.id } });
  const latest = [...d.txns].sort((x, z) => z.date.localeCompare(x.date)).slice(0, o.txns ?? 500);
  for (const t of latest) {
    const title = t.note?.trim() || t.category;
    out.push({
      id: `txn:${t.id}`, group: 'Transactions', title: maskNumbers(title), sub: `${t.date} · ${t.category} · ${acctName.get(t.account) || '—'}`,
      right: `${t.type === 'income' ? '+' : t.type === 'expense' ? '−' : ''}${money(t.amount, true)}`,
      keywords: `${t.amount} ${fmtAmt(t.amount)} ${t.date}`, act: { t: 'txn', q: title },
    });
  }
  for (const i of CATALOG) out.push({ id: `mkt:${i.sym}`, group: 'Markets', title: i.name, sub: `${i.group} · ${i.sym}`, keywords: `${i.sym} ${i.tv ?? ''}`, act: { t: 'market', symbol: i.sym } });
  return out;
}
