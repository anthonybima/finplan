/** The app's pages (sidebar, bottom bar, spotlight search) and the tabs of Portfolio. Icons are attached in App.tsx. */
export type Page = 'home' | 'markets' | 'recap' | 'txns' | 'plan' | 'wealth' | 'connections' | 'analyst' | 'visualize' | 'risk' | 'advice' | 'ask' | 'news' | 'weekly' | 'settings';

export const PAGES: { id: Page; label: string; short?: string; words?: string }[] = [
  { id: 'home', label: 'Dashboard', words: 'beranda home overview' },
  { id: 'markets', label: 'Markets', words: 'pasar saham quotes charts' },
  { id: 'recap', label: 'Market recap', short: 'Recap', words: 'rekap pasar' },
  { id: 'txns', label: 'Transactions', words: 'transaksi pemasukan pengeluaran income expense' },
  { id: 'plan', label: 'Plan & Goals', words: 'goals tujuan budget anggaran rencana' },
  { id: 'wealth', label: 'Portfolio', words: 'akun rekening aset kekayaan accounts wealth net worth' },
  { id: 'connections', label: 'Connections', words: 'koneksi pluang stockbit bitget alpaca holdings' },
  { id: 'analyst', label: 'Analyst', words: 'analisis' },
  { id: 'visualize', label: 'Visualize', words: 'grafik chart 3d model visualisasi diagram' },
  { id: 'risk', label: 'Risk', words: 'risiko stress test var health score' },
  { id: 'advice', label: 'Advice', words: 'saran tips' },
  { id: 'ask', label: 'Ask Claude', words: 'ai chat tanya' },
  { id: 'news', label: 'News', words: 'berita' },
  { id: 'weekly', label: 'Weekly review', words: 'mingguan review' },
  { id: 'settings', label: 'Settings', words: 'pengaturan backup security keamanan' },
];

/** Tabs under Portfolio (views/Wealth.tsx MoreTabs). */
export const WEALTH_TABS: Record<string, { label: string; words?: string }> = {
  alloc: { label: 'Allocation', words: 'alokasi asset class' },
  split: { label: 'Income split', words: 'bagi penghasilan' },
  growth: { label: 'Growth', words: 'pertumbuhan naik turun persen bulan upload change growth mom perubahan' },
  versions: { label: 'Versions', words: 'portfolio versions history timeline compare snapshot per change month versi riwayat' },
  currency: { label: 'By currency', words: 'mata uang usd' },
  rates: { label: 'Rates', words: 'kurs exchange rate' },
  year: { label: 'By year', words: 'tahun' },
  loans: { label: 'Loans', words: 'piutang utang pinjaman hutang lend borrow loan' },
  spt: { label: 'SPT Tahunan', words: 'pajak tax coretax harta utang laporan' },
};
