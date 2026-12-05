import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { build } from 'vite';
import { chromium, type Browser, type Page } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeSupabase, type FakeSupabase } from './fakeSupabase';
import { setupTeacherWithQuestions, createQuiz, createCompetition, sql } from '../db/harness';

const PORT = 54999;
const DIST = join(__dirname, '../../.e2e-dist');
const SHOTS = process.env.E2E_SHOTS ?? join(__dirname, '../../.e2e-shots');
const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';

let fake: FakeSupabase;
let browser: Browser;

beforeAll(async () => {
  process.env.VITE_SUPABASE_URL = `http://127.0.0.1:${PORT}`;
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'e2e-publishable-key';
  await build({ root: join(__dirname, '../..'), logLevel: 'warn', build: { outDir: DIST, emptyOutDir: true }, base: '/podadresar/' === process.env.E2E_BASE ? '/podadresar/' : './' });
  fake = await startFakeSupabase(PORT, DIST);
  mkdirSync(SHOTS, { recursive: true });
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
});
afterAll(async () => { await browser?.close(); await fake?.close(); });

async function correctText(questionText: string): Promise<string> {
  return fake.serial(async () => {
    const r = await sql(fake.db, `select o->>'text' t from competition_questions cq, jsonb_array_elements(cq.options) o
      where cq.text = $1 and (o->>'id')::uuid = cq.correct_option_id order by cq.id desc limit 1`, [questionText]);
    return r[0].t;
  });
}

async function joinGame(page: Page, pin: string, nick: string) {
  await page.goto(`${fake.url}/#/pin`);
  await page.getByLabel('PIN').fill(pin);
  await page.getByLabel('Jméno nebo přezdívka').fill(nick);
  await page.getByRole('button', { name: 'Připojit se' }).click();
  await page.getByRole('heading', { name: 'Pravidla' }).waitFor();
}

describe('Žák: celý průchod hrou v prohlížeči', () => {
  test('Časová výzva: PIN → pravidla → odpočet → odpovědi → obnova → konec → výsledek → SCORE', async () => {
    const { pin, compId } = await fake.serial(async () => {
      const A = await setupTeacherWithQuestions(fake.db, { count: 10 });
      const quiz = await createQuiz(fake.db, A.teacher, { category_ids: A.cats, settings: { initial_time_s: 14, bonus_s: 2, penalty_s: 3, feedback_ms: 800 }, theme: { title: 'Školní lov' } });
      const c = await createCompetition(fake.db, A.teacher, quiz, { visibility: 'immediate' });
      return { pin: c.pin, compId: c.id };
    });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await joinGame(page, pin, 'Anička');
    await expect(page.getByText('Máte 14 s. Odpovězte správně na co nejvíce otázek.')).toBeTruthy();
    expect(await page.getByText('Za chybnou odpověď ztratíte 3 s.').count()).toBe(1);
    await page.screenshot({ path: join(SHOTS, '01-uvod.png') });
    await page.getByRole('button', { name: 'Začít hru' }).click();

    await page.locator('.game-countdown').waitFor();
    await page.screenshot({ path: join(SHOTS, '02-odpocet.png') });
    const q1 = page.locator('#q-text');
    await q1.waitFor({ timeout: 8000 });
    const t1 = await q1.textContent();
    const ok1 = await correctText(t1!);
    await page.screenshot({ path: join(SHOTS, '03-otazka.png') });
    await page.locator('.game-opt', { hasText: ok1 }).click();
    await page.getByText('Správně!').waitFor();
    expect(await page.locator('.game-count.correct').textContent()).toContain('1');
    expect(await page.locator('.game-opt.ok').count()).toBe(1);
    await page.screenshot({ path: join(SHOTS, '04-spravne.png') });

    // další otázka, špatná odpověď klávesnicí
    await page.waitForFunction((prev) => document.querySelector('#q-text')?.textContent !== prev && !document.querySelector('.game-opt.ok'), t1, { timeout: 5000 });
    const t2 = await q1.textContent();
    const ok2 = await correctText(t2!);
    const opts = await page.locator('.game-opt-text').allTextContents();
    const wrongIdx = opts.findIndex((o) => o !== ok2);
    await page.keyboard.press('ABCD'[wrongIdx]);
    await page.getByText('Chybně.').waitFor();
    expect(await page.locator('.game-opt.bad').count()).toBe(1);
    expect(await page.locator('.game-opt.ok').count()).toBe(1);
    expect(await page.locator('.game-count.wrong').textContent()).toContain('1');
    await page.screenshot({ path: join(SHOTS, '05-chybne.png') });

    // obnova stránky: stejný pokus, čas se nevrací
    const before = await sql(fake.db, `select deadline_at from attempts where competition_id = $1`, [compId]);
    await page.reload();
    await page.locator('.game-timer').waitFor();
    await page.waitForTimeout(400);
    expect(await page.locator('.game-count.correct').textContent()).toContain('1');
    expect(await page.locator('.game-count.wrong').textContent()).toContain('1');
    const after = await sql(fake.db, `select count(*)::int n, max(deadline_at) d from attempts where competition_id = $1`, [compId]);
    expect(after[0].n).toBe(1);
    expect(new Date(after[0].d).getTime()).toBe(new Date(before[0].deadline_at).getTime());

    // výpadek sítě: upozornění, po připojení pokračuje
    await ctx.setOffline(true);
    await page.getByText(/Připojení k internetu bylo přerušeno/).waitFor({ timeout: 8000 });
    await page.screenshot({ path: join(SHOTS, '06-offline.png') });
    await ctx.setOffline(false);
    await page.waitForFunction(() => !document.querySelector('.game-banner'), undefined, { timeout: 8000 });

    // počkáme na vypršení času → výsledek
    await page.getByRole('heading', { name: 'Konec hry' }).waitFor({ timeout: 25000 });
    await page.screenshot({ path: join(SHOTS, '07-vysledek.png'), fullPage: true });
    expect(await page.locator('.result-big.ok span').textContent()).toBe('1');
    expect(await page.locator('.result-big.bad span').textContent()).toBe('1');
    await page.getByText('Vypršel čas').waitFor();
    await page.getByRole('button', { name: /přehled otázek/ }).click();
    expect(await page.locator('.review-item').count()).toBeGreaterThanOrEqual(2);

    await page.getByRole('link', { name: 'SCORE' }).click();
    await page.getByRole('heading', { name: 'SCORE' }).waitFor();
    await page.getByText('Anička (vy)').waitFor();
    await page.screenshot({ path: join(SHOTS, '08-score.png') });
    expect(errors).toEqual([]);
    await ctx.close();
  });

  test('Přežij čas na mobilu: dosažení cíle okamžitě ukončí hru úspěchem', async () => {
    const { pin } = await fake.serial(async () => {
      const A = await setupTeacherWithQuestions(fake.db, { count: 6 });
      const quiz = await createQuiz(fake.db, A.teacher, { mode: 'survive', category_ids: A.cats, settings: { initial_time_s: 30, target_correct: 3, feedback_ms: 300 } });
      const c = await createCompetition(fake.db, A.teacher, quiz, { visibility: 'immediate', attempts_limit: 2 });
      return { pin: c.pin };
    });
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    await joinGame(page, pin, 'Petr');
    expect(await page.getByText(/zbývající pokusy: 2/).count()).toBe(1);
    await page.getByRole('button', { name: 'Začít hru' }).click();
    for (let i = 0; i < 3; i++) {
      await page.locator('.game-opt:not([disabled])').first().waitFor({ timeout: 8000 });
      const t = await page.locator('#q-text').textContent();
      await page.locator('.game-opt', { hasText: await correctText(t!) }).tap();
      if (i === 1) await page.screenshot({ path: join(SHOTS, '09-mobil-prezij.png') });
      if (i < 2) await page.waitForFunction((prev) => document.querySelector('#q-text')?.textContent !== prev && !document.querySelector('.game-opt.ok'), t, { timeout: 5000 });
    }
    await page.getByRole('heading', { name: 'Cíl splněn!' }).waitFor({ timeout: 8000 });
    // žádný horizontální posun na mobilu
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow).toBe(false);
    await page.screenshot({ path: join(SHOTS, '10-mobil-vysledek.png'), fullPage: true });
    await page.getByRole('button', { name: 'Další pokus' }).waitFor();
    await ctx.close();
  });

  test('build pod podadresářem a přímý odkaz s obnovou stránky', async () => {
    expect(existsSync(join(DIST, 'index.html'))).toBe(true);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(`${fake.url}/nejaky/podadresar/#/soukromi`);
    await page.getByRole('heading', { name: /Ochrana údajů/ }).waitFor();
    await page.reload();
    await page.getByRole('heading', { name: /Ochrana údajů/ }).waitFor();
    await ctx.close();
  });
});
