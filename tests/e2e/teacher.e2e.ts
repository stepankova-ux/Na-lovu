import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { build } from 'vite';
import { chromium, type Browser } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeSupabase, type FakeSupabase } from './fakeSupabase';
import { createUser, sql } from '../db/harness';

const PORT = 54998;
const DIST = join(__dirname, '../../.e2e-dist-t');
const SHOTS = process.env.E2E_SHOTS ?? join(__dirname, '../../.e2e-shots');
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
let fake: FakeSupabase;
let browser: Browser;

beforeAll(async () => {
  process.env.VITE_SUPABASE_URL = `http://127.0.0.1:${PORT}`;
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'e2e-publishable-key';
  await build({ root: join(__dirname, '../..'), logLevel: 'warn', build: { outDir: DIST, emptyOutDir: true } });
  fake = await startFakeSupabase(PORT, DIST);
  mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
});
afterAll(async () => { await browser?.close(); await fake?.close(); });

describe('Učitel: hlavní průchod v prohlížeči', () => {
  test('přihlášení → ukázková data → otázka → kvíz → soutěž → publikace → žák → statistiky → import', async () => {
    await fake.serial(() => createUser(fake.db, false, 'ucitel@skola.cz'));
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/websocket|realtime|404|Failed to load resource/i.test(m.text())) errors.push(`console: ${m.text()}`); });

    try {
    await page.goto(`${fake.url}/#/ucitel`);
    await page.getByRole('heading', { name: 'Přihlášení učitele' }).waitFor();
    await page.getByLabel('E-mail').fill('ucitel@skola.cz');
    await page.getByLabel('Heslo').fill('libovolne-heslo');
    await page.getByRole('button', { name: 'Přihlásit se' }).click();
    await page.getByRole('heading', { name: /Dobrý den/ }).waitFor();
    await page.getByRole('button', { name: 'Vložit ukázkové otázky a kvízy' }).click();
    await page.locator('.stat span', { hasText: '28' }).waitFor();
    await page.screenshot({ path: join(SHOTS, 't01-prehled.png') });

    // databáze otázek + nová otázka
    await page.getByRole('link', { name: 'Databáze otázek' }).click();
    await page.getByText('28 otázek').waitFor();
    await page.getByLabel('Hledat').fill('mloky');
    await page.getByText('1 otázek').waitFor();
    await page.getByLabel('Hledat').fill('');
    await page.getByRole('button', { name: '+ Nová otázka' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Text otázky').fill('Kolik nohou má pavouk?');
    await dlg.getByLabel('Odpověď A', { exact: true }).fill('6');
    await dlg.getByLabel('Odpověď B', { exact: true }).fill('8');
    await dlg.getByLabel('Odpověď C', { exact: true }).fill('10');
    await dlg.getByLabel('Odpověď D', { exact: true }).fill('4');
    await dlg.getByLabel('Odpověď B je správná').check();
    await dlg.getByLabel('Přidat okruh').selectOption({ index: 1 });
    await page.screenshot({ path: join(SHOTS, 't02-editor-otazky.png') });
    await dlg.getByRole('button', { name: 'Uložit' }).click();
    await page.getByText('29 otázek').waitFor();
    // hromadná archivace
    await page.locator('tbody input[type=checkbox]').first().check();
    await page.getByRole('button', { name: 'Archivovat' }).click();
    await page.getByText('28 otázek').waitFor();
    await page.screenshot({ path: join(SHOTS, 't03-otazky.png') });

    // okruhy s počty
    await page.getByRole('link', { name: 'Předměty a okruhy' }).click();
    await page.getByRole('button', { name: 'Literatura 20. století' }).waitFor();
    await page.screenshot({ path: join(SHOTS, 't04-okruhy.png') });

    // kvíz – editor, náhled počtu, vzhled
    await page.getByRole('link', { name: 'Moje kvízy' }).click();
    await page.getByRole('link', { name: 'Ukázkový kvíz – Přežij čas' }).click();
    await page.getByRole('tab', { name: 'Výběr a losování' }).click();
    await page.getByText(/Dostupných otázek: \d+/).waitFor();
    await page.getByText('Součet vah: 100 %').waitFor();
    await page.screenshot({ path: join(SHOTS, 't05-kviz-vyber.png'), fullPage: true });
    await page.getByRole('tab', { name: 'Časomíra' }).click();
    expect(await page.getByLabel('Cíl – počet správných odpovědí').inputValue()).toBe('10');
    await page.getByRole('tab', { name: 'Vzhled' }).click();
    await page.locator('.device .game').waitFor();
    await page.getByLabel('Název hry').fill('Lov na vědomosti');
    await page.locator('.device .game-title', { hasText: 'Lov na vědomosti' }).waitFor();
    await page.screenshot({ path: join(SHOTS, 't06-vzhled.png') });
    await page.getByRole('button', { name: 'Uložit', exact: true }).click();
    await page.getByText('Kvíz uložen.').waitFor();

    // soutěž z kvízu a publikace
    await page.getByRole('link', { name: 'Moje kvízy' }).click();
    await page.locator('.quiz-card', { hasText: 'Časová výzva' }).getByRole('link', { name: 'Vytvořit soutěž' }).click();
    await page.getByRole('heading', { name: 'Nastavení soutěže' }).waitFor();
    await page.getByLabel('Označení třídy').fill('4.A');
    await page.getByLabel('Viditelnost výsledků pro žáky').selectOption('immediate');
    await page.getByRole('button', { name: 'Publikovat' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Publikovat' }).click();
    await page.locator('.pin-small').waitFor();
    const pin = (await page.locator('.pin-small').textContent())!.trim();
    expect(pin).toMatch(/^\d{6}$/);
    // právě jedna soutěž (žádné duplicitní koncepty) a nastavení se uložilo
    expect(await sql(fake.db, 'select class_label, visibility from competitions where not is_test')).toEqual([{ class_label: '4.A', visibility: 'immediate' }]);
    await page.screenshot({ path: join(SHOTS, 't07-soutez.png'), fullPage: true });

    // žák se připojí a hraje
    const pctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
    const pp = await pctx.newPage();
    await pp.goto(`${fake.url}/#/pin`);
    await pp.getByLabel('PIN').fill(pin);
    await pp.getByLabel('Jméno nebo přezdívka').fill('Žofie');
    await pp.getByRole('button', { name: 'Připojit se' }).click();
    await pp.getByRole('button', { name: 'Začít hru' }).click();
    await pp.locator('.game-opt:not([disabled])').first().waitFor({ timeout: 8000 });
    await pp.locator('.game-opt').first().click();
    await pp.locator('.game-feedback', { hasText: /Správně|Chybně/ }).waitFor();

    // učitel vidí hráče a ukončí soutěž (s upozorněním na rozehraný pokus)
    await page.getByRole('button', { name: 'Obnovit' }).click();
    await page.getByRole('cell', { name: 'Žofie' }).waitFor();
    await page.getByRole('button', { name: 'Ukončit soutěž' }).click();
    await page.getByRole('dialog').getByText(/rozehraných pokusů/).waitFor();
    await page.getByRole('dialog').getByRole('button', { name: 'Ukončit' }).click();
    await page.getByText(/Přerušeno pokusů: 1/).waitFor();
    await pp.getByText(/přerušen/).waitFor({ timeout: 15000 });
    await pctx.close();

    await page.getByRole('navigation').getByRole('link', { name: 'Výsledky a statistiky' }).click();
    await page.getByRole('link', { name: 'Statistiky', exact: true }).click();
    await page.getByText('pokusů').first().waitFor();
    await page.getByRole('tab', { name: 'Všechny pokusy' }).click();
    await page.getByRole('cell', { name: 'Žofie' }).waitFor();
    await page.getByRole('tab', { name: 'Otázky' }).click();
    await page.screenshot({ path: join(SHOTS, 't08-statistiky.png'), fullPage: true });

    // import vyplněné šablony
    await page.getByRole('link', { name: 'Import a export' }).click();
    await page.locator('input[type=file]').first().setInputFiles(join(__dirname, '../../public/templates/na-lovu-sablona-vyplnena.csv'));
    await page.getByText('Mapování sloupců').waitFor();
    await page.screenshot({ path: join(SHOTS, 't09-import.png'), fullPage: true });
    await page.getByRole('button', { name: 'Importovat 5 otázek' }).click();
    await page.getByText(/Hotovo: přidáno 5/).waitFor();
    const n = await sql(fake.db, `select count(*)::int n from questions where custom_id in ('001','002','003','004','005')`);
    expect(n[0].n).toBe(5);

    expect(errors).toEqual([]);
    } catch (e) {
      await page.screenshot({ path: join(SHOTS, 't-fail.png'), fullPage: true });
      console.log('CHYBY STRÁNKY:', errors);
      throw e;
    }
    await ctx.close();
  });
});
