import { serverMode } from './lib/serverCloud';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard, ArrowLeftRight, Target, Wallet, LineChart, ShieldAlert, Sparkles, Newspaper, CalendarCheck, Settings as Cog, Plus, Menu, Plug, Lock, LogOut, CandlestickChart, Monitor, Bot,
  Activity, Search, Box, PanelLeftClose, PanelLeftOpen, ChevronRight, RefreshCw,
} from 'lucide-react';
import { useAppData, type Update } from './lib/store';
import type { Session } from './lib/auth';
import { Avatar } from './views/Login';
import { setLocale } from './lib/format';
import { setProxyAllowed } from './lib/net';
import type { AppData } from './lib/types';
import { Logo, ToastHost, toast } from './components/ui';
import { replaceSource } from './lib/holdings';
import { pluangConnectorAvailable, syncPluangConnector } from './lib/pluangConnector';
import { syncPluangInto } from './lib/pluangMcp';
import { MonthlyBanner, MonthlyUpdateModal } from './components/MonthlyUpdate';
import { SaveChip } from './components/YourData';
import { DevicePending, PendingDevicesBanner } from './components/Devices';
import { UpdateBanner } from './components/UpdateBanner';
import { myDevice, registerDevice, type ThisDevice } from './lib/devices';
import { getDevice, removeLocalUser } from './lib/auth';
import { revalueFx } from './lib/fx';
import { syncDrafts } from './lib/incomeSplit';
import { autoMonthSnapshot } from './lib/growth';
import { liveStale, liveSummary, refreshLive } from './lib/live';
import Spotlight, { SHORTCUT } from './components/Spotlight';
import { sendIntent } from './lib/intent';
import { pushRecent, type DoKind, type Item } from './lib/spotlight';
import { monthlyOf, reminderLabel, reminderState, showReminderNotification } from './lib/reminders';
import Welcome from './views/Welcome';
import Dashboard from './views/Dashboard';
import Skeleton from './components/Skeleton';
import { LoadBoundary, preloadable } from './lib/preloadable';
import { useViewMode } from './lib/viewMode';
import { useBp, useCrumb } from './lib/layout';
import { Menu as Dropdown, usePull } from './components/layout';
import { PAGES, type Page } from './lib/pages';

export type { Page };
export interface ViewProps { data: AppData; update: Update; go: (p: Page) => void; openImport?: (what?: 'auto' | 'accounts' | 'portfolio') => void; askClaude?: (question: string) => void; enterBalances?: (ids: string[]) => void }

const ICON: Record<Page, typeof LayoutDashboard> = { home: LayoutDashboard, markets: CandlestickChart, recap: Activity, txns: ArrowLeftRight, plan: Target, wealth: Wallet, connections: Plug, analyst: LineChart, visualize: Box, risk: ShieldAlert, advice: Sparkles, ask: Bot, news: Newspaper, weekly: CalendarCheck, settings: Cog };
const Markets = preloadable(() => import('./views/Markets'));
const Recap = preloadable(() => import('./views/Recap'));
const Transactions = preloadable(() => import('./views/Transactions'));
const Plan = preloadable(() => import('./views/Plan'));
const Wealth = preloadable(() => import('./views/Wealth'));
const Connections = preloadable(() => import('./views/Connections'));
const Analyst = preloadable(() => import('./views/Analyst'));
const Visualize = preloadable(() => import('./views/Visualize'));
const Risk = preloadable(() => import('./views/Risk'));
const AdviceView = preloadable(() => import('./views/AdviceView'));
const AskClaude = preloadable(() => import('./views/AskClaude'));
const News = preloadable(() => import('./views/News'));
const Weekly = preloadable(() => import('./views/Weekly'));
const SettingsView = preloadable(() => import('./views/SettingsView'));
const TxnModal = preloadable(() => import('./views/Transactions').then((m) => ({ default: m.TxnModal })));
const SmartScan = preloadable(() => import('./components/SmartScan'));
const ImportData = preloadable(() => import('./components/ImportData'));
/** The code each page needs beyond the first download (the Dashboard is part of it). Order = idle prefetch order. */
const CHUNK: Partial<Record<Page, { prefetch: () => Promise<unknown> }>> = { markets: Markets, recap: Recap, wealth: Wealth, txns: Transactions, plan: Plan, connections: Connections, analyst: Analyst, visualize: Visualize, risk: Risk, advice: AdviceView, ask: AskClaude, news: News, weekly: Weekly, settings: SettingsView };
const prefetch = (p: Page) => CHUNK[p]?.prefetch();
/** Fetch a page's code as soon as the user points at, tabs to or touches its button. */
const warm = (p: Page) => { const f = () => { prefetch(p); }; return { onPointerEnter: f, onFocus: f, onTouchStart: f }; };
const idle = (f: () => void) => (window.requestIdleCallback ? window.requestIdleCallback(f) : window.setTimeout(f, 200));
/** Once the Dashboard is up: the other pages one at a time while the browser is idle, then the dialogs. */
function prefetchAll() {
  const queue = [...Object.values(CHUNK), SmartScan, ImportData];
  const next = () => { const c = queue.shift(); if (c) c.prefetch().then(() => idle(next)); };
  idle(next);
}
const NAV = PAGES.map((p) => ({ ...p, icon: ICON[p.id] }));
const MOBILE: Page[] = ['home', 'markets', 'recap', 'wealth'];

function useMediaQuery(q: string) {
  const [on, setOn] = useState(() => matchMedia(q).matches);
  useEffect(() => { const m = matchMedia(q), f = () => setOn(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, [q]);
  return on;
}

export interface AppProps { session: Session; initial: AppData | null; persist: (d: AppData | null) => void; onLock: () => void; onSignOut: () => void }

export default function App({ session, initial, persist, onLock, onSignOut }: AppProps) {
  const { data, setData, update } = useAppData(initial, persist);
  const [page, setPage] = useState<Page>('home');
  const [sheet, setSheet] = useState(false);
  const [quickAdd, setQuickAdd] = useState(false);
  const [spot, setSpot] = useState(false);
  const bp = useBp(), crumb = useCrumb();
  const [railPick, setRailPick] = useState(() => { try { return localStorage.getItem('finplan.rail'); } catch { return null; } });
  const narrow = useMediaQuery('(max-width: 1279px)');
  const rail = bp === 'tablet' || (railPick ? railPick === '1' : narrow);
  const toggleRail = () => { const v = rail ? '0' : '1'; setRailPick(v); try { localStorage.setItem('finplan.rail', v); } catch { /* */ } };
  const main = useRef<HTMLElement>(null);

  useEffect(() => { if (data) setLocale(data.settings.locale, data.settings.currency); }, [data?.settings.locale, data?.settings.currency]);
  useEffect(() => { window.scrollTo(0, 0); document.querySelector('.phone-scroll')?.scrollTo(0, 0); }, [page]);
  const [viewMode, setViewMode] = useViewMode();
  // ---- this device in the account's device list (Browser ID); removed devices erase the account from themselves ----
  const [thisDev, setThisDev] = useState<ThisDevice | null>(null);
  useEffect(() => { getDevice().then((i) => setThisDev({ id: i.id, short: i.short, browser: i.browser, os: i.os, platform: i.platform })).catch(() => {}); }, []);
  useEffect(() => { if (data && thisDev && registerDevice(data, thisDev)) update((d) => registerDevice(d, thisDev) ?? d); }, [!!data, thisDev, data?.devices]);
  // foreign-currency accounts: keep their rupiah value in step with the rates (USD/IDR, SGD/IDR…)
  useEffect(() => { if (data && revalueFx(data) !== data) update((d) => revalueFx(d)); }, [data?.settings.usdIdr, data?.settings.fxRates, data?.settings.fxValuation, data?.accounts]);
  // first load of a new month: a month-end snapshot of the last one, rebuilt from the balance histories
  useEffect(() => { if (data && autoMonthSnapshot(data) !== data) update(autoMonthSnapshot); }, [!!data]);
  // income split: every new income transaction gets a draft (and a deleted one loses it)
  useEffect(() => { if (data && syncDrafts(data) !== data) update(syncDrafts); }, [data?.txns, data?.settings.incomeSplit, data?.settings.incomeSplitSince]);
  // live prices + exchange rates: on open, every 15 min while visible, and when coming back to the app
  const dataRef = useRef(data); dataRef.current = data;
  useEffect(() => {
    if (!data) return;
    const tick = (force = false) => { const d = dataRef.current; if (d && !document.hidden && (force || liveStale(d))) refreshLive(d, update).catch(() => {}); };
    tick(true); // every sign-in starts with fresh prices and rates
    const onTick = () => tick(); const t = setInterval(onTick, 60e3); document.addEventListener('visibilitychange', onTick);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onTick); };
  }, [!!data]);
  // ⌘K / Ctrl+K opens the search from anywhere; "/" does too when you are not typing in a field
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!dataRef.current) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); setSpot((s) => !s); return; }
      const t = e.target as HTMLElement | null;
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !(t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable))) { e.preventDefault(); setSpot(true); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const meRec = myDevice(data, thisDev?.id);
  useEffect(() => {
    if (meRec?.status !== 'removed') return;
    removeLocalUser(session.user.id);
    try { sessionStorage.setItem('finplan.removedNotice', `This device (${meRec.short}) was removed from “${session.user.name}” by ${meRec.statusBy || 'another device'}. FinPlan erased this account from it.`); } catch { /* */ }
    onSignOut();
  }, [meRec?.status]);
  useEffect(() => { setProxyAllowed(!data?.settings.privacyNoProxy); }, [data?.settings.privacyNoProxy]);

  // Inside Claude: pull the Pluang portfolio through Claude's Pluang connector when FinPlan opens (at most every 2 h).
  const pluangAuto = useRef(false);
  const hasData = !!data;
  useEffect(() => { if (hasData) prefetchAll(); }, [hasData]);
  useEffect(() => {
    if (!hasData || pluangAuto.current) return;
    pluangAuto.current = true;
    const c = data!.settings.connections.pluang, fresh = c?.lastSync && Date.now() - Date.parse(c.lastSync) < 2 * 3600_000 && c.status !== 'error';
    if (fresh && data!.holdings.some((h) => h.source === 'pluang')) return;
    (async () => {
      if (!(await pluangConnectorAvailable())) return;
      try {
        await pullPluangConnector();
      } catch (e: any) {
        update((d) => ({ ...d, settings: { ...d.settings, connections: { ...d.settings.connections, pluang: { ...d.settings.connections.pluang, status: 'error', message: e?.message || String(e) } } } }));
      }
    })();
  }, [hasData]);

  /** Pull the Pluang portfolio through Claude's Pluang connector (inside Claude). */
  const pullPluangConnector = async () => {
    const r = await syncPluangConnector(dataRef.current!.settings.usdIdr);
    update((d) => replaceSource(d, 'pluang', r.holdings, { via: 'mcp', summary: r.summary, message: `Live via Claude's Pluang connector · ${r.summary.positions} positions` }));
    toast(`Pluang portfolio synced: ${r.summary.positions} positions`);
  };

  // Back from Pluang's sign-in (the FinPlan server redirects to /?pluang=connected or /?pluang=error&reason=…): toast, sync, clean the URL.
  const pluangBack = useRef(false);
  useEffect(() => {
    if (!hasData || pluangBack.current) return;
    const q = new URLSearchParams(location.search), r = q.get('pluang'), reason = q.get('reason');
    if (!r) return;
    pluangBack.current = true;
    ['pluang', 'reason'].forEach((k) => q.delete(k));
    history.replaceState(null, '', location.pathname + (q.size ? `?${q}` : '') + location.hash);
    if (r === 'error') return toast(`Pluang sign-in failed${reason ? `: ${reason}` : ''}`);
    toast('Pluang connected');
    syncPluangInto(update, data!.settings.usdIdr)
      .then((x) => toast(`Pluang synced: ${x.summary.positions} positions`))
      .catch((e: any) => toast(e?.message || 'Pluang sync failed'));
  }, [hasData]);

  // Clock for reminders: re-evaluated every minute and when the app comes back to the foreground.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const id = window.setInterval(tick, 60_000);
    const vis = () => document.visibilityState === 'visible' && tick();
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', vis); };
  }, []);
  const weeklyDue = useMemo(() => {
    const l = data?.settings.lastWeeklyReview;
    return !l || (now.getTime() - new Date(l).getTime()) / 864e5 > 7;
  }, [data?.settings.lastWeeklyReview, now]);

  // Monthly account update (default: 1st Sunday of the month)
  const [monthlyOpen, setMonthlyOpen] = useState(false);
  const [needBal, setNeedBal] = useState<string[] | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [askPreset, setAskPreset] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState<null | 'auto' | 'accounts' | 'portfolio'>(null);
  const remDate = now.toDateString();
  const rem = useMemo(() => (data ? reminderState(data, now) : null), [data?.accounts, data?.settings.monthlyUpdate, remDate]);
  const monthlyDue = rem?.status === 'due' || rem?.status === 'overdue';
  const toldToday = useRef('');
  const notifying = useRef(false);
  useEffect(() => { // in-app toast, once a day while due
    if (!monthlyDue || toldToday.current === remDate) return;
    toldToday.current = remDate;
    toast(rem!.status === 'due' ? 'Today is your monthly account update' : 'Your monthly account update is waiting');
  }, [monthlyDue, remDate]);
  useEffect(() => { // device notification, once a month, from the set time on
    if (!data || !rem || !monthlyDue || notifying.current) return;
    const r = monthlyOf(data.settings);
    if (!r.notify || r.notifiedMonth === rem.month) return;
    const [hh, mm] = (r.time || '09:00').split(':').map(Number);
    if (rem.status === 'due' && now.getHours() * 60 + now.getMinutes() < (hh || 0) * 60 + (mm || 0)) return;
    notifying.current = true;
    showReminderNotification(`Time to update your accounts (${reminderLabel(r)}).`, () => setMonthlyOpen(true)).then((shown) => {
      if (shown) update((d) => ({ ...d, settings: { ...d.settings, monthlyUpdate: { ...monthlyOf(d.settings), notifiedMonth: rem.month } } }));
    }).finally(() => { notifying.current = false; });
  }, [monthlyDue, rem?.month, now, data?.settings.monthlyUpdate]);

  const pull = usePull(main, () => { if (dataRef.current) { toast('Refreshing prices…'); refreshLive(dataRef.current, update).then((r) => toast(liveSummary(r))).catch(() => toast('Prices are not reachable right now')); } }, bp === 'phone' && !!data);

  if (!data) return <><Welcome onStart={(d) => setData({ ...d, settings: { ...d.settings, name: d.settings.name || session.user.name } })} /><ToastHost /></>;

  const go = (p: Page) => { setPage(p); setSheet(false); };
  /** Enter on a search result: remember it, close the search, go there. Views that keep their own state (Portfolio, Transactions, Markets) get an intent (lib/intent.ts). */
  const doAction = (what: DoKind) => {
    switch (what) {
      case 'addAccount': go('wealth'); sendIntent({ t: 'newAccount' }); break;
      case 'addLoanTo': go('wealth'); sendIntent({ t: 'newAccount', loan: 'to' }); break;
      case 'addLoanFrom': go('wealth'); sendIntent({ t: 'newAccount', loan: 'from' }); break;
      case 'addTxn': setQuickAdd(true); break;
      case 'scanReceipt': go('txns'); sendIntent({ t: 'txnScan' }); break;
      case 'import': setImportOpen('auto'); break;
      case 'estatement': go('wealth'); sendIntent({ t: 'wealthDo', what: 'estatement' }); break;
      case 'exportPortfolioXlsx': case 'exportPortfolioPdf': case 'exportTxnsXlsx':
        toast('Making the file…'); import('./lib/exportDo').then((m) => m.exportDo(what, data)).then((n) => toast(`Saved ${n}`)).catch(() => toast('Could not make the file')); break;
      case 'newPortfolio': go('wealth'); sendIntent({ t: 'wealthDo', what: 'newPortfolio' }); break;
      case 'monthly': setMonthlyOpen(true); break;
      case 'refreshPrices': toast('Refreshing prices…'); refreshLive(data, update).then((r) => toast(liveSummary(r))).catch(() => toast('Prices are not reachable right now')); break;
      case 'syncPluang':
        toast('Syncing Pluang…');
        (async () => { if (await pluangConnectorAvailable()) await pullPluangConnector(); else { const x = await syncPluangInto(update, data.settings.usdIdr); toast(`Pluang synced: ${x.summary.positions} positions`); } })()
          .catch((e: any) => { toast(e?.message || 'Pluang sync failed: connect it first'); go('connections'); });
        break;
      case 'inviteUser': go('settings'); sendIntent({ t: 'inviteUser' }); break;
      case 'addPasskey': case 'securitySettings': go('settings'); sendIntent({ t: 'security', add: what === 'addPasskey' }); break;
      case 'askClaude': go('ask'); break;
      case 'phoneView': setViewMode(viewMode === 'phone' ? 'auto' : 'phone'); break;
      case 'lock': onLock(); break;
      case 'signOut': onSignOut(); break;
    }
  };
  const runSpot = (it: Item) => {
    setSpot(false);
    const a = it.act;
    if (!(a.t === 'do' && (a.what === 'lock' || a.what === 'signOut'))) update((d) => ({ ...d, settings: { ...d.settings, recentSpotlight: pushRecent(d.settings.recentSpotlight, it.id) } }));
    switch (a.t) {
      case 'page': go(a.page); if (a.tab) sendIntent(a.page === 'visualize' ? { t: 'viz', id: a.tab } : { t: 'wealthTab', tab: a.tab }); break;
      case 'account': if (a.synced) go('connections'); else { go('wealth'); sendIntent({ t: 'account', id: a.id }); } break;
      case 'loan': go('wealth'); sendIntent({ t: 'loan', id: a.id }); break;
      case 'holding': go('connections'); break;
      case 'goal': go('plan'); break;
      case 'txn': go('txns'); sendIntent({ t: 'txnSearch', q: a.q }); break;
      case 'market': go('markets'); sendIntent({ t: 'market', symbol: a.symbol }); break;
      case 'do': doAction(a.what); break;
    }
  };
  const props: ViewProps = { data, update, go, openImport: (w = 'auto') => setImportOpen(w), askClaude: (q) => { setAskPreset(q); go('ask'); }, enterBalances: (ids) => setNeedBal(ids) };
  const views: Record<Page, JSX.Element> = {
    home: <Dashboard {...props} weeklyDue={weeklyDue} />, markets: <Markets {...props} />, recap: <Recap {...props} />, txns: <Transactions {...props} />, plan: <Plan {...props} />,
    wealth: <Wealth {...props} />, connections: <Connections {...props} />, analyst: <Analyst {...props} />, visualize: <Visualize {...props} />, risk: <Risk {...props} />, advice: <AdviceView {...props} />, ask: <AskClaude {...props} preset={askPreset} onPresetUsed={() => setAskPreset(null)} />,
    news: <News {...props} />, weekly: <Weekly {...props} />, settings: <SettingsView {...props} onReset={() => setData(null)} session={session} onSignOut={onSignOut} thisDevice={thisDev} />,
  };

  if (meRec?.status === 'pending') return <><DevicePending rec={meRec} onSignOut={onSignOut} /><ToastHost /></>;
  if (meRec?.status === 'removed') return null;

  const dot = (id: Page) => (id === 'weekly' && weeklyDue ? 'Weekly review due' : (id === 'home' || id === 'wealth') && monthlyDue ? 'Monthly account update due' : '');
  const here = NAV.find((n) => n.id === page)!;
  const more = [...NAV].filter((n) => !MOBILE.includes(n.id));
  return (
    <div className={`app ${rail && bp !== 'phone' ? 'rail' : ''}`}>
      <aside className="sidebar">
        <div className="logo"><Logo /><span className="nl">FinPlan</span>
          {bp === 'desktop' && <button className="btn ghost sm rail-toggle" onClick={toggleRail} aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'} title={rail ? 'Expand sidebar' : 'Collapse sidebar'}>{rail ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}</button>}</div>
        <button className="btn spot-btn" onClick={() => setSpot(true)} aria-label="Search" title="Search (⌘K / Ctrl+K, or /)"><Search size={15} /><span className="nl">Search</span> <kbd className="nl">{SHORTCUT()}</kbd></button>
        {NAV.map((n) => (
          <button key={n.id} className={`nav-btn ${page === n.id ? 'active' : ''}`} aria-current={page === n.id ? 'page' : undefined} title={rail ? n.label : undefined} onClick={() => go(n.id)} {...warm(n.id)}>
            <n.icon size={18} /><span className="nl">{n.label}</span>{dot(n.id) && <span className="dot" title={dot(n.id)} />}
          </button>
        ))}
        <button className="btn primary add-btn" onClick={() => setQuickAdd(true)} title={rail ? 'Add transaction' : undefined} {...warm('txns')}><Plus size={16} /><span className="nl">Add transaction</span></button>
        <div className="user-chip">
          <Avatar u={session.user} size={30} />
          <div className="uc-who nl"><div>{session.user.name}</div><div className="uc-sub">{serverMode() ? "☁ FinPlan server" : "🔒 Encrypted"}</div></div>
          <button className="btn ghost sm" title="Lock" aria-label="Lock" onClick={onLock}><Lock size={16} /></button>
          <button className="btn ghost sm" title="Sign out" aria-label="Sign out" onClick={onSignOut}><LogOut size={16} /></button>
        </div>
        <SaveChip />
      </aside>

      <main ref={main}>
        {bp === 'phone' && (
          <header className="topbar">
            <div className="tb-title">{here.label}{crumb && page === 'wealth' && <span className="crumb"><ChevronRight size={14} />{crumb}</span>}</div>
            <SaveChip />
            <button className="btn ghost icon-btn" onClick={() => setSpot(true)} aria-label="Search" title="Search"><Search size={20} /></button>
            <Dropdown label="Account menu" btn="btn ghost icon-btn" trigger={<Avatar u={session.user} size={28} />}>
              <button onClick={() => go('txns')}><ArrowLeftRight size={16} /> Transactions</button>
              <button onClick={() => go('settings')}><Cog size={16} /> Settings</button>
              {viewMode === 'phone' && <button onClick={() => setViewMode('auto')}><Monitor size={16} /> Desktop view</button>}
              <button onClick={onLock}><Lock size={16} /> Lock</button>
              <button onClick={onSignOut}><LogOut size={16} /> Sign out</button>
            </Dropdown>
          </header>
        )}
        {pull > 0 && <div className="pull" style={{ opacity: pull, transform: `translate(-50%, ${pull * 24}px) rotate(${pull * 270}deg)` }}><RefreshCw size={18} /></div>}
        <UpdateBanner />
        <PendingDevicesBanner data={data} update={update} me={thisDev} />
        {rem && (page === 'home' || page === 'wealth') && <MonthlyBanner state={rem} data={data} update={update} onOpen={() => setMonthlyOpen(true)} />}
        <div className="page" key={page}><LoadBoundary><Suspense fallback={<Skeleton page={page} />}>{views[page]}</Suspense></LoadBoundary></div>
      </main>

      {page !== 'ask' && <button className="fab fab-default" onClick={() => setQuickAdd(true)} aria-label="Add transaction"><Plus size={26} /></button>}
      <nav className="bottom-nav" aria-label="Main">
        {MOBILE.map((id) => { const n = NAV.find((x) => x.id === id)!; return (
          <button key={id} className={page === id ? 'active' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => go(id)} {...warm(id)}><span className="ico-wrap"><n.icon size={21} />{id === 'home' && monthlyDue && <span className="dot" />}</span>{n.short || n.label.split(' ')[0]}</button>
        ); })}
        <button className={!MOBILE.includes(page) ? 'active' : ''} aria-expanded={sheet} onClick={() => setSheet(true)}><Menu size={21} />More</button>
      </nav>
      {sheet && (
        <div className="sheet-bg" onClick={() => setSheet(false)}>
          <div className="sheet" role="dialog" aria-label="More pages" onClick={(e) => e.stopPropagation()}>
            {more.map((n) => (
              <button key={n.id} className={page === n.id ? 'active' : ''} onClick={() => go(n.id)} {...warm(n.id)}><n.icon size={22} />{n.label}</button>
            ))}
            <button onClick={onLock}><Lock size={22} />Lock</button>
            {viewMode === 'phone' && <button onClick={() => { setViewMode('auto'); setSheet(false); }}><Monitor size={22} />Desktop view</button>}
            <button onClick={onSignOut}><LogOut size={22} />Sign out</button>
          </div>
        </div>
      )}
      <LoadBoundary><Suspense fallback={null}>
        {quickAdd && <TxnModal data={data} update={update} onClose={() => setQuickAdd(false)} />}
        {monthlyOpen && <MonthlyUpdateModal data={data} update={update} go={go} onClose={() => setMonthlyOpen(false)} onScan={() => setScanOpen(true)} onImport={() => setImportOpen('accounts')} />}
        {needBal && <MonthlyUpdateModal data={data} update={update} go={go} focusIds={needBal} onClose={() => setNeedBal(null)} onScan={() => setScanOpen(true)} onImport={() => setImportOpen('accounts')} />}
        {scanOpen && <SmartScan data={data} update={update} onClose={() => setScanOpen(false)} />}
        {importOpen && <ImportData data={data} update={update} go={go} what={importOpen} onClose={() => setImportOpen(null)} onNeedBalances={(ids) => { go('wealth'); setNeedBal(ids); }} />}
      </Suspense></LoadBoundary>
      {spot && <Spotlight data={data} onClose={() => setSpot(false)} onPick={runSpot} />}
      <ToastHost />
    </div>
  );
}
