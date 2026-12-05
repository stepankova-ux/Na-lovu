import Papa from 'papaparse';
import type { ImportRow } from '../types';
import { splitMulti, unescapeCell } from './csv';

export const IMPORT_COLUMNS = [
  { key: 'id', label: 'id', required: false, help: 'Vlastní textové ID, např. 001' },
  { key: 'predmet', label: 'predmet', required: false, help: 'Název předmětu' },
  { key: 'okruhy', label: 'okruhy', required: true, help: 'Okruhy oddělené |, hierarchie „Rodič > Dítě“' },
  { key: 'podokruh', label: 'podokruh', required: false, help: 'Volitelný podokruh (text)' },
  { key: 'stitky', label: 'stitky', required: false, help: 'Štítky oddělené |' },
  { key: 'otazka', label: 'otazka', required: true, help: 'Text otázky' },
  { key: 'odpoved_a', label: 'odpoved_a', required: true, help: 'Odpověď A' },
  { key: 'odpoved_b', label: 'odpoved_b', required: true, help: 'Odpověď B' },
  { key: 'odpoved_c', label: 'odpoved_c', required: true, help: 'Odpověď C' },
  { key: 'odpoved_d', label: 'odpoved_d', required: true, help: 'Odpověď D' },
  { key: 'spravna_odpoved', label: 'spravna_odpoved', required: true, help: 'A, B, C nebo D' },
  { key: 'obtiznost', label: 'obtiznost', required: false, help: '1–5' },
  { key: 'rocnik', label: 'rocnik', required: false, help: 'Ročník' },
  { key: 'vysvetleni', label: 'vysvetleni', required: false, help: 'Vysvětlení správné odpovědi' },
] as const;

export type ColumnKey = (typeof IMPORT_COLUMNS)[number]['key'];
export type Mapping = Partial<Record<ColumnKey, number>>;

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 5000;

export function normalizeHeader(h: string): string {
  return h
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[\s\-.]+/g, '_');
}

const ALIASES: Record<string, ColumnKey> = {
  id: 'id', vlastni_id: 'id', cislo: 'id',
  predmet: 'predmet', subject: 'predmet',
  okruhy: 'okruhy', okruh: 'okruhy', kategorie: 'okruhy',
  podokruh: 'podokruh',
  stitky: 'stitky', stitek: 'stitky', tagy: 'stitky',
  otazka: 'otazka', text: 'otazka', zneni: 'otazka',
  odpoved_a: 'odpoved_a', a: 'odpoved_a',
  odpoved_b: 'odpoved_b', b: 'odpoved_b',
  odpoved_c: 'odpoved_c', c: 'odpoved_c',
  odpoved_d: 'odpoved_d', d: 'odpoved_d',
  spravna_odpoved: 'spravna_odpoved', spravna: 'spravna_odpoved', spravne: 'spravna_odpoved', klic: 'spravna_odpoved',
  obtiznost: 'obtiznost',
  rocnik: 'rocnik', trida: 'rocnik',
  vysvetleni: 'vysvetleni', komentar: 'vysvetleni',
};

export function autoMap(headers: string[]): Mapping {
  const m: Mapping = {};
  headers.forEach((h, i) => {
    const key = ALIASES[normalizeHeader(h)];
    if (key && m[key] === undefined) m[key] = i;
  });
  return m;
}

/** rowNumbers: skutečné číslo řádku v souboru (1 = hlavička), aby chyby odpovídaly Excelu. */
export interface Table { headers: string[]; rows: string[][]; rowNumbers?: number[] }

export function parseCsv(text: string): Table {
  const clean = text.replace(/^﻿/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const res = Papa.parse<string[]>(clean, { delimiter, skipEmptyLines: false });
  if (res.errors.length && !res.data.length) throw new Error(`Soubor CSV nelze přečíst: ${res.errors[0].message}`);
  // Čísla řádků: Papa vrací záznamy; víceřádkové buňky posunou čísla řádků souboru,
  // proto počítáme fyzické řádky podle počtu zalomení v záznamu.
  const [headers = [], ...records] = res.data;
  const rows: string[][] = [];
  const rowNumbers: number[] = [];
  let line = 1 + (headers.join('').match(/\n/g)?.length ?? 0);
  for (const r of records) {
    line += 1;
    const cells = r.map((c) => String(c ?? ''));
    const extra = cells.join('').match(/\n/g)?.length ?? 0;
    if (cells.some((c) => c.trim() !== '')) { rows.push(cells); rowNumbers.push(line); }
    line += extra;
  }
  return { headers: headers.map((h) => String(h ?? '')), rows, rowNumbers };
}

export async function parseXlsx(buf: ArrayBuffer): Promise<Table> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('Sešit neobsahuje žádný list.');
  const table: string[][] = [];
  const nums: number[] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const out: string[] = [];
    for (let c = 1; c <= ws.columnCount; c++) {
      const cell = row.getCell(c);
      out.push(cell.text ?? '');
    }
    table.push(out);
    nums.push(row.number);
  });
  const [headers = [], ...rows] = table;
  const keep = rows.map((r, i) => [r, nums[i + 1]] as const).filter(([r]) => r.some((c) => c.trim() !== ''));
  return { headers, rows: keep.map(([r]) => r), rowNumbers: keep.map(([, n]) => n) };
}

export async function readImportFile(file: File): Promise<Table> {
  if (file.size > MAX_IMPORT_BYTES) throw new Error('Soubor je větší než 5 MB.');
  const name = file.name.toLowerCase();
  if (name.endsWith('.xlsx')) return parseXlsx(await file.arrayBuffer());
  if (name.endsWith('.csv') || name.endsWith('.txt')) {
    const buf = await file.arrayBuffer();
    let text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
    if (text.includes('�')) {
      // pravděpodobně Windows-1250 (starší Excel)
      try { text = new TextDecoder('windows-1250').decode(buf); } catch { /* ponechat UTF-8 */ }
    }
    return parseCsv(text);
  }
  throw new Error('Podporované formáty jsou XLSX a CSV (UTF-8, oddělovač čárka nebo středník).');
}

export function buildRows(table: Table, mapping: Mapping): ImportRow[] {
  const get = (r: string[], k: ColumnKey) => {
    const i = mapping[k];
    return i === undefined ? '' : unescapeCell(r[i] ?? '').trim();
  };
  return table.rows.map((r, idx) => ({
    row: table.rowNumbers?.[idx] ?? idx + 2, // řádek 1 je hlavička
    id: get(r, 'id'),
    predmet: get(r, 'predmet'),
    okruhy: splitMulti(get(r, 'okruhy')),
    podokruh: get(r, 'podokruh'),
    stitky: splitMulti(get(r, 'stitky')),
    otazka: get(r, 'otazka'),
    odpoved_a: get(r, 'odpoved_a'),
    odpoved_b: get(r, 'odpoved_b'),
    odpoved_c: get(r, 'odpoved_c'),
    odpoved_d: get(r, 'odpoved_d'),
    spravna_odpoved: get(r, 'spravna_odpoved').toUpperCase(),
    obtiznost: get(r, 'obtiznost'),
    rocnik: get(r, 'rocnik'),
    vysvetleni: get(r, 'vysvetleni'),
  }));
}

export interface Issue { row: number; message: string }

/** Klientská kontrola (server kontroluje znovu a autoritativně). */
export function validateRows(rows: ImportRow[], mapping: Mapping): { errors: Issue[]; warnings: Issue[] } {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  for (const c of IMPORT_COLUMNS) {
    if (c.required && mapping[c.key] === undefined) errors.push({ row: 1, message: `Chybí povinný sloupec „${c.label}“.` });
  }
  if (rows.length > MAX_IMPORT_ROWS) errors.push({ row: 0, message: `Soubor má ${rows.length} řádků, maximum je ${MAX_IMPORT_ROWS}.` });
  const ids = new Map<string, number>();
  const texts = new Map<string, number>();
  for (const r of rows) {
    if (!r.otazka) errors.push({ row: r.row, message: 'Chybí text otázky.' });
    const opts = [r.odpoved_a, r.odpoved_b, r.odpoved_c, r.odpoved_d];
    if (opts.some((o) => !o)) errors.push({ row: r.row, message: 'Všechny čtyři odpovědi A–D jsou povinné.' });
    else if (new Set(opts.map((o) => o.toLowerCase())).size !== 4) errors.push({ row: r.row, message: 'Odpovědi A–D musí být navzájem různé.' });
    if (!['A', 'B', 'C', 'D'].includes(r.spravna_odpoved)) errors.push({ row: r.row, message: `Správná odpověď musí být A, B, C nebo D (uvedeno „${r.spravna_odpoved}“).` });
    if (!r.okruhy.length) errors.push({ row: r.row, message: 'Chybí okruh.' });
    if (r.obtiznost && !/^[1-5]$/.test(r.obtiznost)) errors.push({ row: r.row, message: 'Obtížnost musí být číslo 1–5.' });
    if (r.otazka.length > 5000) errors.push({ row: r.row, message: 'Text otázky je delší než 5 000 znaků.' });
    if (r.id) {
      if (ids.has(r.id)) errors.push({ row: r.row, message: `ID „${r.id}“ je už na řádku ${ids.get(r.id)}.` });
      else ids.set(r.id, r.row);
    }
    const norm = normalizeText(r.otazka);
    if (norm) {
      if (texts.has(norm)) warnings.push({ row: r.row, message: `Stejná nebo velmi podobná otázka je na řádku ${texts.get(norm)}.` });
      else texts.set(norm, r.row);
    }
  }
  return { errors, warnings };
}

export function normalizeText(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** Podobnost dvou textů (Jaccard nad slovy). */
export function similarity(a: string, b: string): number {
  const A = new Set(normalizeText(a).split(' ').filter(Boolean));
  const B = new Set(normalizeText(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

/** Varování na podobné otázky v existující databázi (bez stejného vlastního ID). */
export function similarToExisting(rows: ImportRow[], existing: { custom_id: string | null; text: string }[]): Issue[] {
  const out: Issue[] = [];
  const exact = new Map(existing.map((e) => [normalizeText(e.text), e]));
  const budget = rows.length * existing.length <= 2_000_000;
  for (const r of rows) {
    const n = normalizeText(r.otazka);
    const hit = exact.get(n);
    if (hit && hit.custom_id !== (r.id || null)) {
      out.push({ row: r.row, message: `Stejná otázka už je v databázi${hit.custom_id ? ` (ID ${hit.custom_id})` : ''}.` });
      continue;
    }
    if (!budget) continue;
    for (const e of existing) {
      if (e.custom_id && e.custom_id === r.id) continue;
      if (similarity(r.otazka, e.text) >= 0.85) {
        out.push({ row: r.row, message: `Podobná otázka už je v databázi${e.custom_id ? ` (ID ${e.custom_id})` : ''}: „${e.text.slice(0, 60)}…“` });
        break;
      }
    }
  }
  return out;
}
