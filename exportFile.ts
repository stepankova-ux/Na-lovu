import { escapeCell, toCsv } from './csv';

export type Cell = string | number | null | undefined;
export interface ExportSheet { name: string; header: string[]; rows: Cell[][]; widths?: number[]; filter?: boolean }

export function download(filename: string, data: BlobPart, type: string) {
  const blob = new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadCsv(filename: string, header: string[], rows: Cell[][], delimiter: ',' | ';' = ';') {
  download(filename, toCsv([header, ...rows], delimiter), 'text/csv;charset=utf-8');
}

/** XLSX: hodnoty se zapisují jako text (nikoli vzorce), navíc s reverzibilním escapováním. */
export async function buildXlsx(sheets: ExportSheet[]): Promise<ArrayBuffer> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Na lovu';
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name.slice(0, 31));
    ws.addRow(s.header);
    ws.getRow(1).font = { bold: true };
    for (const r of s.rows) ws.addRow(r.map((v) => (typeof v === 'number' ? v : escapeCell(v))));
    ws.columns.forEach((c, i) => { c.width = s.widths?.[i] ?? 18; });
    if (s.filter && s.header.length) {
      ws.views = [{ state: 'frozen', ySplit: 1 }];
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, ws.rowCount), column: s.header.length } };
      ws.getRow(1).height = 30;
      ws.getRow(1).alignment = { wrapText: true, vertical: 'middle' };
    }
    // textový formát, aby se zachovalo např. ID „001“
    ws.eachRow((row) => row.eachCell((cell) => { if (typeof cell.value === 'string') cell.numFmt = '@'; }));
  }
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

export async function downloadXlsx(filename: string, sheets: ExportSheet[]) {
  const buf = await buildXlsx(sheets);
  download(filename, buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

export function downloadJson(filename: string, data: unknown) {
  download(filename, JSON.stringify(data, null, 2), 'application/json');
}

export function fileStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function safeName(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 60) || 'export';
}
