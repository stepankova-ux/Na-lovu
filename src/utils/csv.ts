/**
 * Reverzibilní escapování pro export/import (CSV i XLSX).
 *
 * 1) Ochrana proti „formula injection“: pokud hodnota začíná znakem
 *    = + - @ tabulátor, CR nebo apostrof ('), přidá se na začátek apostrof.
 *    Při importu se jeden úvodní apostrof odstraní. Převod je bezeztrátový.
 * 2) Více hodnot v jedné buňce (okruhy, štítky) se odděluje svislou čarou |.
 *    Svislá čára uvnitř hodnoty se zapisuje jako \| a zpětné lomítko jako \\.
 * 3) Hierarchie okruhů se zapisuje jako „Rodič > Dítě“ (mezera, >, mezera).
 */

const DANGEROUS = /^[=+\-@\t\r']/;

export function escapeCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return DANGEROUS.test(s) ? `'${s}` : s;
}

export function unescapeCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value);
  return s.startsWith("'") ? s.slice(1) : s;
}

export function joinMulti(values: string[]): string {
  return values.map((v) => v.replace(/\\/g, '\\\\').replace(/\|/g, '\\|')).join('|');
}

export function splitMulti(cell: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < cell.length; i++) {
    const ch = cell[i];
    if (ch === '\\' && i + 1 < cell.length && (cell[i + 1] === '|' || cell[i + 1] === '\\')) {
      cur += cell[i + 1];
      i++;
    } else if (ch === '|') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((v) => v.trim()).filter((v) => v.length > 0);
}

/** CSV podle RFC 4180 (uvozovky, zdvojené uvozovky, CRLF). */
export function toCsv(rows: (string | number | null | undefined)[][], delimiter: ',' | ';' = ';'): string {
  const enc = (v: string | number | null | undefined) => {
    const s = typeof v === 'number' ? String(v) : escapeCell(v);
    return /["\r\n,;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + rows.map((r) => r.map(enc).join(delimiter)).join('\r\n') + '\r\n';
}
