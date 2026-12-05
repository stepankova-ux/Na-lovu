import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { escapeCell, unescapeCell, joinMulti, splitMulti, toCsv } from '../../src/utils/csv';
import { autoMap, buildRows, parseCsv, parseXlsx, validateRows, similarity, normalizeHeader } from '../../src/utils/importParse';
import { buildXlsx } from '../../src/utils/exportFile';

describe('Escapování a formula injection', () => {
  const tricky = ['=1+1', '+420 123', '-5', '@SUM(A1)', "'apostrof", "''dva", '\tTab', 'normální', '', 'a=b', 'Žluťoučký kůň'];
  test('reverzibilní převod', () => {
    for (const v of tricky) expect(unescapeCell(escapeCell(v))).toBe(v);
    expect(escapeCell('=1+1')).toBe("'=1+1");
    expect(escapeCell('a=b')).toBe('a=b');
  });
  test('víceznačné hodnoty se svislou čarou a zpětným lomítkem', () => {
    const vals = ['A | B', 'C\\D', 'Rodič > Dítě', 'x|y\\|z'];
    expect(splitMulti(joinMulti(vals))).toEqual(vals.map((v) => v.trim()));
    expect(splitMulti('Česká literatura|Maturitní opakování')).toEqual(['Česká literatura', 'Maturitní opakování']);
    expect(splitMulti('a\\|b|c')).toEqual(['a|b', 'c']);
    expect(splitMulti(' | ')).toEqual([]);
  });
  test('CSV: uvozovky, středník, nové řádky, BOM', () => {
    const csv = toCsv([['id', 'text'], ['001', 'Řekl: "ahoj"; pak\nodešel'], ['002', '=HYPERLINK("x")']], ';');
    expect(csv.startsWith('﻿')).toBe(true);
    const t = parseCsv(csv);
    expect(t.headers).toEqual(['id', 'text']);
    expect(t.rows[0]).toEqual(['001', 'Řekl: "ahoj"; pak\nodešel']);
    expect(t.rowNumbers).toEqual([2, 4]);   // víceřádková buňka posune další řádek
    expect(unescapeCell(t.rows[1][1])).toBe('=HYPERLINK("x")');
  });
  test('CSV s čárkou jako oddělovačem', () => {
    const t = parseCsv('id,otazka\r\n001,"Text, s čárkou"\r\n');
    expect(t.rows[0]).toEqual(['001', 'Text, s čárkou']);
  });
});

describe('Import šablon', () => {
  test('vyplněná CSV šablona: diacritika, ID 001, více okruhů', () => {
    const t = parseCsv(readFileSync('public/templates/na-lovu-sablona-vyplnena.csv', 'utf8'));
    const m = autoMap(t.headers);
    const rows = buildRows(t, m);
    expect(rows).toHaveLength(5);
    expect(rows[0].id).toBe('001');
    expect(rows[0].row).toBe(2);
    expect(rows[0].okruhy).toEqual(['Česká literatura > Literatura 20. století', 'Maturitní opakování']);
    expect(rows[0].stitky).toEqual(['maturita', 'Čapek']);
    expect(rows[4].odpoved_a).toBe('|−3| = 3');
    expect(validateRows(rows, m).errors).toEqual([]);
  });
  test('vyplněná XLSX šablona zachová textové ID', async () => {
    const t = await parseXlsx(readFileSync('public/templates/na-lovu-sablona-vyplnena.xlsx').buffer as ArrayBuffer);
    const rows = buildRows(t, autoMap(t.headers));
    expect(rows.map((r) => r.id)).toEqual(['001', '002', '003', '004', '005']);
    expect(rows[1].otazka).toContain('Máj');
  });
  test('XLSX export → import je bezeztrátový', async () => {
    const data = [['007', '=SUM(1)', "'x", '-3 °C', 'Ř|Š\\Ž']];
    const buf = await buildXlsx([{ name: 'T', header: ['id', 'a', 'b', 'c', 'd'], rows: data }]);
    const t = await parseXlsx(buf);
    expect(t.rows[0].map(unescapeCell)).toEqual(data[0]);
  });
  test('mapování hlaviček s diakritikou a aliasy', () => {
    expect(normalizeHeader(' Správná odpověď ')).toBe('spravna_odpoved');
    const m = autoMap(['ID', 'Otázka', 'Okruh', 'A', 'B', 'C', 'D', 'Správná', 'Štítky']);
    expect(m).toMatchObject({ id: 0, otazka: 1, okruhy: 2, odpoved_a: 3, odpoved_d: 6, spravna_odpoved: 7, stitky: 8 });
  });
  test('validace s čísly řádků', () => {
    const t = parseCsv('id;okruhy;otazka;odpoved_a;odpoved_b;odpoved_c;odpoved_d;spravna_odpoved;obtiznost\n001;X;Q;a;b;c;d;E;\n001;X;Q;a;a;c;d;A;9\n;;;;;;;;\n002;X;;a;b;c;d;A;\n');
    const m = autoMap(t.headers);
    const { errors, warnings } = validateRows(buildRows(t, m), m);
    const msgs = errors.map((e) => `${e.row}:${e.message}`);
    expect(msgs.some((x) => x.startsWith('2:Správná'))).toBe(true);
    expect(msgs.some((x) => x.startsWith('3:Odpovědi'))).toBe(true);
    expect(msgs.some((x) => x.startsWith('3:Obtížnost'))).toBe(true);
    expect(msgs.some((x) => x.startsWith('3:ID'))).toBe(true);
    // řádek 4 obsahuje jen oddělovače a přeskočí se; čísla řádků odpovídají souboru
    expect(msgs.some((x) => x.startsWith('5:Chybí text'))).toBe(true);
    expect(msgs.some((x) => x.startsWith('4:'))).toBe(false);
    expect(warnings.some((w) => w.row === 3)).toBe(true);
  });
  test('podobnost otázek', () => {
    expect(similarity('Kdo napsal Válku s mloky?', 'kdo napsal valku s mloky')).toBe(1);
    expect(similarity('Hlavní město Francie', 'Nejvyšší hora Alp')).toBe(0);
  });
});
