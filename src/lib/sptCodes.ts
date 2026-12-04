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
  H('401', '051', 'Mobil / motor pribadi', 'bergerak'),
  H('403', '054', 'Kendaraan usaha', 'bergerak', true),
  H('409', '059', 'Harta bergerak lainnya (logam mulia, perhiasan)', 'bergerak'),
  H('501', '041', 'Tanah dan/atau bangunan tempat tinggal', 'tidakBergerak'),
  H('502', '042', 'Rumah toko / bangunan usaha', 'tidakBergerak', true),
  H('509', '049', 'Harta tidak bergerak lainnya', 'tidakBergerak'),
];

export const UTANG_CODES: SptCode[] = [
  H('101', '', 'Utang bank / LKBB (KPR, leasing, kartu kredit)', 'utang', true),
  H('109', '', 'Utang lainnya', 'utang'),
];

/** The code list that applies: debts use the utang list (its codes overlap with harta codes). */
export const codesFor = (isDebt: boolean) => (isDebt ? UTANG_CODES : HARTA_CODES);
export const findCode = (code: string | undefined, isDebt: boolean) => codesFor(isDebt).find((c) => c.code === code);
export const codeLabel = (c: SptCode) => `${c.code} · ${c.label}`;

export const CODE_NOTE = 'Kode harta selain 102/403/502 dan utang 101 perlu dicek di dropdown Coretax.';
