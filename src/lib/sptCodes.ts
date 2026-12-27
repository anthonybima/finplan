/**
 * SPT Tahunan PPh Orang Pribadi: asset (harta) and debt (utang) codes, Coretax and legacy, in one table.
 *
 * Confirmed from the DJP Coretax guides: harta 102 Tabungan, 403 Kendaraan Usaha, 502 Rumah Toko, utang 101 Utang Bank.
 * Every other code (and every legacy code) is best-effort: check it against the Coretax dropdown before reporting.
 */
export type SptGroup = 'kas' | 'piutang' | 'investasi' | 'bergerak' | 'tidakBergerak' | 'utang';

export interface SptCode {
  code: string;
  legacy: string;     // kode harta in the old SPT 1770 form ('' = none)
  label: string;
  group: SptGroup;
  confirmed?: boolean; // confirmed from a DJP Coretax guide
}

export const GROUP_LABEL: Record<SptGroup, string> = {
  kas: 'Kas & setara kas', piutang: 'Piutang', investasi: 'Investasi', bergerak: 'Alat transportasi / harta bergerak', tidakBergerak: 'Harta tidak bergerak', utang: 'Utang',
};

const H = (code: string, legacy: string, label: string, group: SptGroup, confirmed = false): SptCode => ({ code, legacy, label, group, ...(confirmed ? { confirmed } : {}) });

export const HARTA_CODES: SptCode[] = [
  H('101', '011', 'Uang tunai', 'kas'),
  H('102', '012', 'Tabungan', 'kas', true),
  H('103', '013', 'Giro', 'kas'),
  H('104', '014', 'Deposito', 'kas'),
  H('109', '019', 'Setara kas lainnya (e-wallet, kas RDN)', 'kas'),
  H('201', '021', 'Piutang', 'piutang'),
  H('209', '029', 'Piutang lainnya', 'piutang'),
  H('301', '032', 'Saham / penyertaan modal', 'investasi'),
  H('302', '034', 'Obligasi pemerintah / SBN', 'investasi'),
  H('303', '033', 'Obligasi korporasi', 'investasi'),
  H('304', '036', 'Reksadana', 'investasi'),
  H('309', '039', 'Investasi lainnya (kripto, emas digital, P2P)', 'investasi'),
  H('401', '043', 'Mobil / motor pribadi', 'bergerak'),
  H('403', '043', 'Kendaraan usaha', 'bergerak', true),
  H('409', '059', 'Harta bergerak lainnya (logam mulia, perhiasan)', 'bergerak'),
  H('501', '061', 'Tanah dan/atau bangunan tempat tinggal', 'tidakBergerak'),
  H('502', '062', 'Rumah toko / bangunan usaha', 'tidakBergerak', true),
  H('509', '069', 'Harta tidak bergerak lainnya', 'tidakBergerak'),
];

/** Codes of the old 1770 form (PER-36/PJ/2015) that have no row of their own above → the nearest Coretax code (for importing last year's SPT). */
export const LEGACY_EXTRA: Record<string, string> = { '022': '209', '031': '301', '035': '303', '037': '309', '038': '309', '041': '401', '042': '401', '049': '409', '051': '409', '052': '409', '053': '409', '054': '409', '055': '409', '063': '509' };

export const UTANG_CODES: SptCode[] = [
  H('101', '', 'Utang bank / LKBB (KPR, leasing, kartu kredit)', 'utang', true),
  H('109', '', 'Utang lainnya', 'utang'),
];

/** The code list that applies: debts use the utang list (its codes overlap with harta codes). */
export const codesFor = (isDebt: boolean) => (isDebt ? UTANG_CODES : HARTA_CODES);
export const findCode = (code: string | undefined, isDebt: boolean) => codesFor(isDebt).find((c) => c.code === code);
export const codeLabel = (c: SptCode) => `${c.code} · ${c.label}`;

export const CODE_NOTE = 'Kode harta selain 102/403/502 dan utang 101 perlu dicek di dropdown Coretax.';

/** "Lapor di SPT": every account is reported unless switched off; only `false` is stored. */
export const inSpt = (a: { sptInclude?: boolean }) => a.sptInclude !== false;
export function withSptInclude<A extends { sptInclude?: boolean }>(a: A, include: boolean): A {
  const { sptInclude: _s, ...rest } = a;
  return (include ? rest : { ...rest, sptInclude: false }) as A;
}
