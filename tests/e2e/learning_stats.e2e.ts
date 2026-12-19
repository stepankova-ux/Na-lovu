import { beforeAll, afterAll, expect, test } from 'vitest';
import { build } from 'vite';
import { chromium, type Browser, type Page } from 'playwright-core';
import { join } from 'node:path';
import { startFakeSupabase, type FakeSupabase } from './fakeSupabase';
import { setupTeacherWithQuestions, createQuiz, createCompetition, sql } from '../db/harness';

const PORT = 54997;
const DIST = join(__dirname, '../../.e2e-dist-learning');
let fake: FakeSupabase;
let browser: Browser;
beforeAll(async () => {
  process.env.VITE_SUPABASE_URL = `http://127.0.0.1:${PORT}`;
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'e2e-publishable-key';
  await build({root:join(__dirname,'../..'),logLevel:'warn',build:{outDir:DIST,emptyOutDir:true}});
  fake = await startFakeSupabase(PORT,DIST);
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH ?? '/usr/bin/google-chrome',args:['--no-sandbox']});
});
afterAll(async () => { await browser?.close(); await fake?.close(); });
async function optionRects(page: Page) {
  return page.locator('.game-opt').evaluateAll(nodes => nodes.map(node => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return { x, y, width, height };
  }));
}

test('mobile reading lock, maximum questions, accuracy switch, teacher filters, review and XLSX export', async () => {
  const {comp,email} = await fake.serial(async () => {
    const a=await setupTeacherWithQuestions(fake.db,{count:3});
    const email=(await sql(fake.db,'select email from auth.users where id=$1',[a.teacher.id]))[0].email;
    const quiz=await createQuiz(fake.db,a.teacher,{category_ids:a.cats,settings:{ initial_time_s:90,min_read_s:3,max_questions:1,feedback_ms:0}});
    const comp=await createCompetition(fake.db,a.teacher,quiz,{visibility:'immediate'});
    return {comp,email};
  });
  const student=await browser.newContext({viewport:{width:390,height:844}});
  const page=await student.newPage();
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`${fake.url}/#/pin`);
  await page.getByLabel('PIN').fill(comp.pin);
  await page.getByLabel('Jméno nebo přezdívka').fill('Test žák');
  await page.getByRole('button',{name:'Připojit se'}).click();
  await page.getByRole('button',{name:'Začít hru'}).click();
  await page.locator('.game-question.is-reading .game-read-status').waitFor();
  const lockedRects = await optionRects(page);
  expect(await page.locator('.game-opt:disabled').count()).toBe(4);
  expect(await page.locator('.game-opt-text').count()).toBe(4);
  await page.keyboard.press('A');
  expect(await page.locator('.game-count.correct').textContent()).toContain('0');
  await page.waitForFunction(()=>document.querySelectorAll('.game-opt:not(:disabled)').length===4);
  expect(await optionRects(page)).toEqual(lockedRects);
  expect(await page.locator('.game-read-status').textContent()).toBe('Můžeš odpovědět.');
  const question=await page.locator('#q-text').textContent();
  const correct=await fake.serial(async()=> (await sql(fake.db,`select o->>'text' as t from competition_questions cq,jsonb_array_elements(cq.options) o where cq.competition_id=$1 and cq.text=$2 and (o->>'id')::uuid=cq.correct_option_id`,[comp.id,question]))[0].t);
  const all=await page.locator('.game-opt-text').allTextContents();
  await page.locator('.game-opt').nth(all.findIndex(x=>x!==correct)).click();
  await page.getByText('Dosažen maximální počet otázek').waitFor();
  expect(await page.getByRole('link',{name:'Zpět na nastavení kvízu'}).count()).toBe(0);
  await page.goto(`${fake.url}/#/hra/${comp.id}/score`);
  await page.getByLabel('Řazení žebříčku').selectOption('accuracy');
  await page.getByText('Test žák',{exact:false}).first().waitFor();
  expect(errors).toEqual([]);
  await student.close();

  const teacher=await browser.newContext({viewport:{width:1280,height:850},acceptDownloads:true});
  const t=await teacher.newPage();
  t.on('pageerror',e=>errors.push(e.message));
  await t.goto(`${fake.url}/#/ucitel`);
  await t.getByLabel('E-mail').fill(email);
  await t.getByLabel('Heslo').fill('test-heslo');
  await t.getByRole('button',{name:'Přihlásit se'}).click();
  await t.getByRole('heading',{name:/Dobrý den/}).waitFor();
  await t.goto(`${fake.url}/#/ucitel/souteze/${comp.id}/statistiky`);
  await t.getByLabel('Řazení žebříčku').selectOption('accuracy');
  await t.getByRole('tab',{name:'Otázky'}).click();
  await t.getByRole('button',{name:'Vytvořit opakovací soutěž (1)'}).waitFor();
  expect(await t.locator('.stats-option').count()).toBe(4);
  await t.getByLabel('Jen otázky s chybami').check();
  await t.getByLabel('Hráč',{exact:true}).selectOption({label:'Test žák'});
  const [download]=await Promise.all([t.waitForEvent('download'),t.getByRole('button',{name:'Export XLSX'}).click()]);
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
  t.on('dialog',d=>void d.accept());
  await t.getByRole('button',{name:'Vytvořit opakovací soutěž (1)'}).click();
  await t.getByRole('heading',{name:/Opakování/}).waitFor();
  expect(errors).toEqual([]);
  await teacher.close();
},60000);

test('teacher preview: back to the same quiz settings before and after the game; stable desktop buttons', async () => {
  const {quiz,email} = await fake.serial(async () => {
    const a=await setupTeacherWithQuestions(fake.db,{count:3});
    const email=(await sql(fake.db,'select email from auth.users where id=$1',[a.teacher.id]))[0].email;
    const quiz=await createQuiz(fake.db,a.teacher,{category_ids:a.cats,settings:{ initial_time_s:90,min_read_s:3,max_questions:1,feedback_ms:0}});
    return {quiz,email};
  });
  const teacher=await browser.newContext({viewport:{width:1440,height:900}});
  try {
    const page=await teacher.newPage();
    await page.goto(`${fake.url}/#/ucitel`);
    await page.getByLabel('E-mail').fill(email);
    await page.getByLabel('Heslo').fill('test-heslo');
    await page.getByRole('button',{name:'Přihlásit se'}).click();
    await page.getByRole('heading',{name:/Dobrý den/}).waitFor();
    await page.goto(`${fake.url}/#/ucitel/kvizy/${quiz}`);
    const tryButton=page.getByRole('button',{name:'Vyzkoušet'});
    const back=page.getByRole('link',{name:'Zpět na nastavení kvízu'});
    await tryButton.click();
    await back.click();
    await page.waitForURL(`**/#/ucitel/kvizy/${quiz}?tab=timer`);
    await page.getByRole('tab',{name:'Časomíra',selected:true}).waitFor();
    await tryButton.click();
    await page.getByRole('button',{name:'Začít hru'}).click();
    await page.locator('.game-question.is-reading .game-read-status').waitFor();
    expect(await page.locator('.game-opt:disabled').count()).toBe(4);
    const lockedRects=await optionRects(page);
    await page.waitForFunction(()=>document.querySelectorAll('.game-opt:not(:disabled)').length===4);
    expect(await optionRects(page)).toEqual(lockedRects);
    await page.locator('.game-opt').first().click();
    await page.getByText('Dosažen maximální počet otázek').waitFor();
    await back.waitFor();
    await page.reload();
    await back.click();
    await page.waitForURL(`**/#/ucitel/kvizy/${quiz}?tab=timer`);
    await page.getByRole('tab',{name:'Časomíra',selected:true}).waitFor();
  } finally { await teacher.close(); }
},60000);
