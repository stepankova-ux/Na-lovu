// Vygeneruje importní šablony do public/templates (prázdné i vyplněné, XLSX i CSV).
// Spuštění: npm run templates
import ExcelJS from 'exceljs';
import { writeFileSync, mkdirSync } from 'node:fs';

const HEADER = ['id', 'predmet', 'okruhy', 'podokruh', 'stitky', 'otazka', 'odpoved_a', 'odpoved_b', 'odpoved_c', 'odpoved_d', 'spravna_odpoved', 'obtiznost', 'rocnik', 'vysvetleni'];
const ROWS = [
  ['001', 'Český jazyk a literatura', 'Česká literatura > Literatura 20. století|Maturitní opakování', 'Próza', 'maturita|Čapek', 'Kdo napsal román Válka s mloky?', 'Karel Čapek', 'Jaroslav Hašek', 'Vladislav Vančura', 'Bohumil Hrabal', 'A', '2', '4. ročník', 'Román vyšel v roce 1936.'],
  ['002', 'Český jazyk a literatura', 'Česká literatura|Maturitní opakování', '', 'maturita', 'Kdo je autorem lyrickoepické skladby Máj?', 'Karel Jaromír Erben', 'Karel Hynek Mácha', 'Jan Neruda', 'Josef Kajetán Tyl', 'B', '1', '2. ročník', ''],
  ['003', 'Zeměpis', 'Evropa', 'Hlavní města', 'hlavní města', 'Hlavním městem Slovinska je:', 'Záhřeb', 'Bratislava', 'Lublaň', 'Bělehrad', 'C', '2', '', ''],
  ['004', 'Matematika', 'Aritmetika a algebra', '', '', 'Kolik je 15 % ze 200?', '15', '30', '20', '35', 'B', '1', '6. ročník', '0,15 · 200 = 30'],
  ['005', 'Matematika', 'Aritmetika a algebra', '', 'logika', 'Který zápis je pravdivý?', '|−3| = 3', '|−3| = −3', '|3| = −3', '|0| = 1', 'A', '3', '', 'Absolutní hodnota je vždy nezáporná.'],
];

const DANGEROUS = /^[=+\-@\t\r']/;
const esc = (v) => (DANGEROUS.test(v) ? `'${v}` : v);
// v šabloně „005“ obsahuje svislé čáry v textu otázky a odpovědí – v CSV/XLSX jsou jen
// víceznačné sloupce (okruhy, štítky) dělené |; ostatní sloupce se nedělí.

function csv(rows) {
  const enc = (v) => { const s = esc(String(v ?? '')); return /["\r\n,;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '﻿' + rows.map((r) => r.map(enc).join(';')).join('\r\n') + '\r\n';
}

async function xlsx(rows, file) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Otázky');
  ws.addRow(HEADER).font = { bold: true };
  for (const r of rows) ws.addRow(r.map((v) => esc(String(v))));
  ws.columns.forEach((c, i) => { c.width = [8, 24, 40, 14, 18, 50, 22, 22, 22, 22, 10, 9, 12, 30][i] ?? 16; });
  ws.eachRow((row) => row.eachCell((cell) => { cell.numFmt = '@'; }));
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  const help = wb.addWorksheet('Nápověda');
  [
    ['Sloupec', 'Povinný', 'Popis'],
    ['id', 'ne', 'Vlastní textové ID (např. 001). Podle něj se otázky při importu aktualizují.'],
    ['predmet', 'ne', 'Název předmětu. Pokud chybí, použije se předmět existujícího okruhu nebo „Obecné“.'],
    ['okruhy', 'ANO', 'Jeden či více okruhů oddělených |. Hierarchie: Rodič > Dítě.'],
    ['podokruh', 'ne', 'Volitelný textový podokruh.'],
    ['stitky', 'ne', 'Štítky oddělené |.'],
    ['otazka', 'ANO', 'Text otázky (až 5 000 znaků).'],
    ['odpoved_a … odpoved_d', 'ANO', 'Čtyři navzájem různé odpovědi.'],
    ['spravna_odpoved', 'ANO', 'A, B, C nebo D.'],
    ['obtiznost', 'ne', 'Číslo 1–5.'],
    ['rocnik', 'ne', 'Libovolný text, např. 3. ročník.'],
    ['vysvetleni', 'ne', 'Zobrazí se žákům v přehledu po hře.'],
    ['', '', ''],
    ['Escapování', '', 'V okruzích a štítcích zapište svislou čáru jako \\| a zpětné lomítko jako \\\\.'],
    ['', '', 'Hodnota začínající = + - @ nebo apostrofem má při exportu na začátku apostrof; při importu se jeden úvodní apostrof odstraní.'],
  ].forEach((r, i) => { const row = help.addRow(r); if (i === 0) row.font = { bold: true }; });
  help.columns.forEach((c, i) => { c.width = [22, 10, 100][i]; });
  writeFileSync(file, Buffer.from(await wb.xlsx.writeBuffer()));
}

mkdirSync('public/templates', { recursive: true });
writeFileSync('public/templates/na-lovu-sablona-prazdna.csv', csv([HEADER]));
writeFileSync('public/templates/na-lovu-sablona-vyplnena.csv', csv([HEADER, ...ROWS]));
await xlsx([], 'public/templates/na-lovu-sablona-prazdna.xlsx');
await xlsx(ROWS, 'public/templates/na-lovu-sablona-vyplnena.xlsx');
console.log('Šablony vygenerovány do public/templates/');
