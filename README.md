# Na lovu – vzdělávací kvízová hra pro školy

Webová aplikace, ve které učitel spravuje databázi otázek, sestavuje kvízy a pouští je třídám jako soutěže.
Žáci se připojují odkazem, QR kódem nebo PINem bez registrace a soupeří s časem ve dvou režimech:

* **Časová výzva** – co nejvíce správných odpovědí, než vyprší čas (výchozí 60 s, trest 3 s za chybu).
* **Přežij čas** – dosáhnout cíle správných odpovědí dřív, než vyprší čas (výchozí 30 s, cíl 10, bonus +5 s, trest 3 s).

Veškerou herní logiku (časomíru, losování, vyhodnocení, žebříček) rozhoduje **server** – klient čas jen zobrazuje.

Technologie: React + TypeScript + Vite (statický frontend) a Supabase (PostgreSQL, Auth, Storage, Realtime, Edge Functions).
Frontend lze nasadit kamkoli (GitHub Pages, Netlify, Vercel, běžný webhosting, vlastní doména); data zůstávají v Supabase,
takže změna hostingu nevyžaduje migraci dat.

---

## Obsah

1. [Co je v projektu](#1-co-je-v-projektu)
2. [Nastavení Supabase krok za krokem](#2-nastavení-supabase-krok-za-krokem)
3. [Spuštění na vlastním počítači](#3-spuštění-na-vlastním-počítači)
4. [Nasazení frontendu](#4-nasazení-frontendu)
5. [Změna hostingu nebo domény](#5-změna-hostingu-nebo-domény)
6. [Jak aplikaci používat](#6-jak-aplikaci-používat)
7. [Import a export otázek](#7-import-a-export-otázek)
8. [Zálohování, obnova, aktualizace](#8-zálohování-obnova-aktualizace)
9. [Bezpečnost a soukromí](#9-bezpečnost-a-soukromí)
10. [Testy](#10-testy)
11. [Limity tarifů a náklady](#11-limity-tarifů-a-náklady)
12. [Kontrola po nasazení](#12-kontrola-po-nasazení)
13. [Známá omezení](#13-známá-omezení)

---

## 1. Co je v projektu

```
src/                      frontend (React + TypeScript)
  pages/teacher, pages/player
  features/               auth, questions, categories, quizzes, competitions, gameplay,
                          leaderboard, statistics, theme-editor, import-export
  components, hooks, services, types, utils, styles
public/templates/         importní šablony (XLSX a CSV, prázdné i vyplněné)
supabase/migrations/      databáze: tabulky, RLS, serverové funkce, Storage, cron, Realtime
supabase/functions/       Edge Functions: delete-account, scheduled-maintenance
supabase/seed.sql         ukázková data pro lokální vývoj
supabase/config.toml      konfigurace pro lokální Supabase (CLI)
tests/                    unit/, db/ (integrační nad PostgreSQL), e2e/ (prohlížeč)
hosting/                  konfigurace hostingu (Netlify, Vercel, Apache, Nginx) – oddělené od aplikace
.github/workflows/        deploy.yml (GitHub Pages), maintenance.yml (volitelná údržba)
scripts/                  generování importních šablon
.env.example              vzor konfigurace frontendu
```

**Serverové funkce** (PostgreSQL, volané přes `supabase.rpc`, vše v transakci se zámky řádků):

| Oblast | Funkce |
|---|---|
| Hráč | `join_competition`, `competition_info`, `set_ready`, `start_attempt`, `attempt_state` (aktuální otázka i obnova), `submit_answer`, `finalize_attempt`, `leaderboard`, `attempt_result`, `my_attempts` |
| Učitel | `save_question`, `duplicate_question`, `bulk_update_questions`, `category_counts`, `pool_preview`, `save_quiz`, `duplicate_quiz`, `test_quiz`, `publish_competition`, `start_live`, `end_competition`, `publish_results`, `create_access_codes`, `grant_extra_attempts`, `remove_player`, `competition_stats`, `question_stats`, `category_stats`, `import_questions`, `backup_export`, `backup_restore`, `account_export`, `create_demo_content` |
| Plánované | `finalize_expired` (každou minutu), `cleanup_retention` (denně) |

---

## 2. Nastavení Supabase krok za krokem

Budete potřebovat účet na [supabase.com](https://supabase.com). Vše níže lze udělat v prohlížeči; varianta s příkazovou řádkou (CLI) je uvedena u každého kroku.

### 2.1 Projekt a region

1. **New project** → zadejte název (např. `na-lovu`), silné heslo databáze (uložte si ho) a **region v EU** (např. *Central EU (Frankfurt)*) – kvůli GDPR a rychlosti.
2. Po vytvoření otevřete **Project Settings → API** (případně **API Keys**) a poznamenejte si:
   * **Project URL** → do `VITE_SUPABASE_URL`
   * **Publishable key** (nebo starší *anon public*) → do `VITE_SUPABASE_PUBLISHABLE_KEY`
   * **Klíč `service_role` / secret NIKDY nedávejte do frontendu ani do repozitáře.** Edge Functions ho dostávají automaticky.

### 2.2 Přihlašování (Auth)

V **Authentication → Sign In / Providers**:

* **Email**: zapnuto, **Confirm email**: zapnuto (učitelé ověřují e-mail).
* **Allow anonymous sign-ins**: **zapnuto** (žáci se hrají bez e-mailu).
* Minimální délka hesla: 8.

V **Authentication → URL Configuration**:

* **Site URL**: veřejná adresa aplikace, např. `https://skola.cz/na-lovu/`
* **Redirect URLs**: stejná adresa a případně další (např. `http://localhost:5173/` pro vývoj, adresa GitHub Pages).

Doporučení: v **Authentication → Emails → SMTP Settings** nastavte vlastní SMTP server školy. Vestavěné odesílání Supabase má
velmi nízký limit e-mailů za hodinu a je určené jen pro zkoušení. Šablony e-mailů lze přeložit do češtiny tamtéž.

V **Authentication → Rate Limits** můžete omezit počet anonymních přihlášení za hodinu z jedné IP adresy (ochrana před zneužitím).

### 2.3 Databáze (migrace)

**Varianta A – bez instalace (SQL Editor):** v **SQL Editor** postupně otevřete a spusťte soubory ze `supabase/migrations/`
**v pořadí podle názvu** (`…0001_schema.sql`, `…0002_rls.sql`, … `…0007_realtime.sql`). Každý soubor vložte celý a klikněte **Run**.

**Varianta B – Supabase CLI:**

```bash
npm install -g supabase          # nebo: npx supabase …
supabase login
supabase link --project-ref <ID-projektu>
supabase db push                 # spustí všechny migrace
```

Migrace vytvoří tabulky, **RLS politiky na všech tabulkách**, serverové funkce, úložiště obrázků `media` (veřejné čtení,
zápis jen učitel do své složky, max. 2 MB, PNG/JPEG/WebP/GIF) a přidají tabulku hráčů do Realtime.

### 2.4 Plánovaná finalizace (pg_cron)

Pokusy, které hráč opustil (zavřel prohlížeč), se dokončí podle serverového času. Děje se to:

1. automaticky při každém načtení stavu hry nebo výsledků, a
2. **plánovanou úlohou každou minutu** – doporučeno.

Zapnutí: **Database → Extensions → pg_cron → Enable**. Poté v SQL Editoru spusťte znovu soubor
`20261126000006_grants_storage_cron.sql` (je bezpečné ho spustit opakovaně) – vytvoří úlohy
`na-lovu-finalize` (každou minutu) a `na-lovu-cleanup` (denně ve 3:17 UTC). Kontrola: **Integrations → Cron**.

Pokud pg_cron použít nemůžete, nasaďte Edge Function `scheduled-maintenance` (níže) a volejte ji externím cronem
nebo workflow `.github/workflows/maintenance.yml`.

### 2.5 Edge Functions a serverová tajemství

```bash
supabase functions deploy delete-account
supabase functions deploy scheduled-maintenance --no-verify-jwt
supabase secrets set ALLOWED_ORIGINS="https://skola.cz,https://uzivatel.github.io"
supabase secrets set CRON_SECRET="$(openssl rand -hex 24)"   # jen pro scheduled-maintenance
```

* `delete-account` – smazání účtu učitele (vyžaduje service role, proto běží na serveru). Bez ní tlačítko „Smazat účet“ nefunguje.
* `scheduled-maintenance` – náhrada za pg_cron; chráněná tajným klíčem v hlavičce `x-cron-secret`.
* `ALLOWED_ORIGINS` – seznam povolených adres frontendu (CORS). **Bez něj prohlížeč volání funkce zablokuje.** CORS není autentizace – funkce vždy ověřují přihlášení nebo tajný klíč.

Bez CLI: **Edge Functions → Deploy a new function → Via Editor**, vložte obsah `index.ts` (a `../_shared/cors.ts` jako sdílený soubor),
tajemství nastavte v **Edge Functions → Secrets**.

### 2.6 Realtime

Migrace přidá tabulku `competition_players` do publikace `supabase_realtime`; učitel tak v živé čekárně vidí příchozí žáky okamžitě.
Hráči Realtime nedostávají žádná data (jen signál „start“ přes broadcast) a mají vždy záložní dotazování každé 2,5 s.

---

## 3. Spuštění na vlastním počítači

Potřebujete [Node.js 20+](https://nodejs.org).

```bash
cp .env.example .env        # doplňte VITE_SUPABASE_URL a VITE_SUPABASE_PUBLISHABLE_KEY
npm ci
npm run dev                 # http://localhost:5173
```

Plně lokálně (bez cloudu) se Supabase CLI a Dockerem: `supabase start` (spustí migrace i `seed.sql` s učitelem
`ucitel@example.com` / `ukazka123`), do `.env` zadejte adresu a klíč, které CLI vypíše.

Produkční build: `npm run build` → výsledek ve složce `dist/` (statické soubory).

---

## 4. Nasazení frontendu

Aplikace používá **hash routing** (`…/#/ucitel`) a relativní cesty (`base: './'`). Funguje proto **v kořeni domény i v libovolném
podadresáři bez dalšího nastavení** a přímé odkazy i obnovení stránky fungují bez přesměrování na serveru.
Odkazy a QR kódy se generují z aktuální adresy (nebo z `VITE_PUBLIC_APP_URL`), nikdy nejsou natvrdo.

### GitHub Pages

1. Nahrajte projekt do repozitáře na GitHubu (soubor `.env` se díky `.gitignore` nenahraje).
2. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. **Settings → Secrets and variables → Actions → Variables** – přidejte `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`
   (jsou veřejné, proto „Variables“) a volitelně `VITE_PUBLIC_APP_URL` (např. `https://uzivatel.github.io/na-lovu/`).
4. Push do větve `main` spustí `.github/workflows/deploy.yml`: instalace → kontrola typů → testy → build → nasazení.
5. Adresu (např. `https://uzivatel.github.io/na-lovu/`) přidejte do Supabase **Site URL / Redirect URLs** a do `ALLOWED_ORIGINS`.

### Netlify / Vercel

* Importujte repozitář. Build command `npm run build`, výstupní složka `dist`.
* V nastavení projektu přidejte proměnné prostředí `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (a volitelně `VITE_PUBLIC_APP_URL`).
* Hotové konfigurace: `hosting/netlify.toml` nebo `hosting/vercel.json` – zkopírujte do kořene repozitáře.
* Alternativa: na Netlify lze složku `dist` jen přetáhnout myší (Deploys → drag & drop).

### Běžný webhosting (SFTP / správce souborů)

1. Na svém počítači: `.env` vyplnit → `npm ci` → `npm run build`.
2. Obsah složky `dist/` nahrajte přes SFTP nebo správce souborů do cílové složky (např. `www/na-lovu/`).
3. Zapněte HTTPS (u hostingu obvykle certifikát Let's Encrypt jedním kliknutím).
4. Volitelně nahrajte `hosting/.htaccess` (Apache) – vynutí HTTPS a nastaví cache. Pro Nginx viz `hosting/nginx.conf`.

### Vlastní doména

1. U registrátora domény nastavte DNS podle návodu hostingu (GitHub Pages: záznam `CNAME` na `uzivatel.github.io`;
   Netlify/Vercel: jejich záznamy `CNAME`/`A`).
2. Zapněte HTTPS u hostingu.
3. V Supabase aktualizujte **Site URL**, **Redirect URLs** a tajemství `ALLOWED_ORIGINS`.
4. Nastavte `VITE_PUBLIC_APP_URL` na novou adresu a aplikaci znovu sestavte.

---

## 5. Změna hostingu nebo domény

1. **Supabase projekt nechte stejný** – data zůstávají, nic se nemigruje.
2. Nasaďte frontend na nové místo (kapitola 4).
3. V Supabase přidejte novou adresu do **Redirect URLs** (případně změňte **Site URL**) a do `ALLOWED_ORIGINS`.
4. Upravte `VITE_PUBLIC_APP_URL`, znovu sestavte a ověřte (kapitola 12).

Důležité:

* **Staré odkazy a QR kódy** vedou na starou adresu. Buď na staré adrese ponechte přesměrování na novou
  (zachovejte část za `#`), nebo u soutěží vygenerujte a rozdejte nové QR kódy (v detailu soutěže).
* **Anonymní relace žáků se mezi adresami nepřenášejí** (prohlížeč je ukládá zvlášť pro každou doménu). Žák na nové adrese
  je pro aplikaci nový hráč. Pokud potřebujete, aby se žáci vrátili ke svým pokusům, použijte **individuální přístupové kódy**.

---

## 6. Jak aplikaci používat

**Učitel** (`#/ucitel`): registrace e-mailem → ověření e-mailu → přihlášení.

1. **Přehled** → „Vložit ukázkové otázky a kvízy“ (28 otázek ve 3 předmětech, 2 ukázkové kvízy).
2. **Předměty a okruhy** – hierarchické okruhy s počty aktivních otázek; štítky.
3. **Databáze otázek** – vyhledávání, filtry, hromadný výběr (přidat/přesunout/odebrat okruh, štítky, archivace, mazání), duplikace, obrázky.
   Jedna otázka může být ve více okruzích současně (např. *Česká literatura*, *Literatura 20. století* a *Maturitní opakování*) bez kopírování.
4. **Moje kvízy** – režim, výběr okruhů a filtrů, ruční zahrnutí/vyloučení, losování A/B/C, společné nebo individuální pořadí,
   promíchání odpovědí, chování po vyčerpání, časomíra a **editor vzhledu** s náhledem na mobilu a PC. Tlačítko **Vyzkoušet** spustí hru
   bez započtení do výsledků.
5. **Moje soutěže** – z kvízu vytvoříte soutěž pro třídu (označení třídy, pokusy 1/N/neomezeně, viditelnost výsledků, termíny,
   samostatný start nebo živá čekárna, individuální kódy). **Publikovat** uloží neměnný snapshot. Pak odkaz, QR (stažení), PIN na celou obrazovku, tisk.
6. **Výsledky a statistiky** – SCORE, všechny pokusy, historie hráče, statistiky otázek (četnost voleb, průměrná doba) a okruhů, export XLSX/CSV, režim promítání.

**Žák**: naskenuje QR nebo otevře odkaz, případně zadá PIN na `…/#/pin`, napíše přezdívku → pravidla → start → odpočet 3–2–1 → hra
(myš, dotyk nebo klávesy A–D / 1–4) → výsledek, přehled odpovědí, SCORE, další pokus.

---

## 7. Import a export otázek

Šablony: `public/templates/` (v aplikaci ke stažení na stránce Import a export) – prázdná a vyplněná, XLSX i CSV.

| Sloupec | Povinný | Poznámka |
|---|---|---|
| `id` | ne | textové vlastní ID; „001“ zůstane „001“; podle něj se otázky aktualizují |
| `predmet` | ne | chybí-li, použije se předmět existujícího okruhu, jinak „Obecné“ |
| `okruhy` | **ano** | více okruhů oddělte `\|`, hierarchie `Rodič > Dítě` |
| `podokruh` | ne | volný text |
| `stitky` | ne | oddělené `\|` |
| `otazka` | **ano** | až 5 000 znaků |
| `odpoved_a` … `odpoved_d` | **ano** | čtyři navzájem různé odpovědi |
| `spravna_odpoved` | **ano** | A, B, C nebo D |
| `obtiznost` | ne | 1–5 |
| `rocnik` | ne | text |
| `vysvetleni` | ne | zobrazí se v přehledu po hře |

**CSV**: UTF-8 (soubory z českého Excelu ve Windows-1250 se rozpoznají také), oddělovač čárka nebo středník (rozpozná se automaticky),
hodnoty s oddělovačem, uvozovkami nebo zalomením řádku v uvozovkách, uvozovky zdvojené (`""`).

**Escapování (reverzibilní):**

* Ve sloupcích `okruhy` a `stitky` se svislá čára uvnitř názvu zapisuje `\|`, zpětné lomítko `\\`.
* Ochrana proti „formula injection“: hodnota začínající `=`, `+`, `-`, `@`, tabulátorem, CR nebo apostrofem dostane při exportu
  na začátek apostrof `'`. Při importu se **jeden** úvodní apostrof odstraní. Export → import je tedy bezeztrátový (ověřeno testem).
  Upozornění: Excel úvodní apostrof v buňce sám skrývá; soubor upravený a znovu uložený v Excelu může apostrof ztratit.

**Postup importu:** výběr souboru → automatické mapování hlaviček (lze změnit) → náhled → kontrola (prázdné hodnoty, duplicitní ID,
duplicitní odpovědi, správný klíč, obtížnost, velikost a formát; podobné otázky jako varování) → volba režimu:

* **Přidat** – existující ID je chyba,
* **Přidat a aktualizovat podle ID** – stejné ID se přepíše (ID otázky i odpovědí se zachová),
* **Nahradit vybranou část** – smaže otázky zvoleného předmětu/okruhu a vloží soubor (nutné potvrzení napsáním „NAHRADIT“).

Nové okruhy se vytvoří jen po zaškrtnutí. Import je jedna transakce – **při jakékoli chybě se nezmění žádná data**; chyby se zobrazí s číslem řádku souboru.
Limity: 5 MB, 5 000 řádků na jeden import.

---

## 8. Zálohování, obnova, aktualizace

* **Záloha obsahu učitele**: Import a export → Záloha JSON. Obsahuje předměty, okruhy, štítky, otázky, kvízy, šablony vzhledu,
  seznam soutěží a **manifest obrázků** (cesty a adresy). Obrázky samotné zůstávají v Supabase Storage – při přesunu do jiného
  projektu je stáhněte podle manifestu a nahrajte znovu (cesta `<id-učitele>/<soubor>`).
* **Obnova**: tamtéž; data se **přidávají** (předměty/okruhy/štítky se párují podle názvu, otázky podle vlastního ID, nic se nemaže).
* **Export všech dat včetně výsledků**: Nastavení účtu → Exportovat všechna data.
* **Záloha celé databáze**: placené tarify Supabase mají denní zálohy; jinak `supabase db dump -f zaloha.sql` (CLI) nebo
  `pg_dump` s připojovacím řetězcem z **Project Settings → Database**.
* **Aktualizace aplikace**: stáhněte novou verzi, spusťte nové migrace (`supabase db push` nebo nové soubory v SQL Editoru),
  případně znovu nasaďte Edge Functions a frontend. Migrace nikdy neupravujte zpětně – přidávejte nové.

---

## 9. Bezpečnost a soukromí

* **RLS na všech tabulkách**. Učitel vidí jen svá data (kontroluje se vlastník i vazby mezi tabulkami pomocí složených cizích klíčů).
* **Žák nemá přímý přístup k žádné tabulce.** Vše jde přes serverové funkce, které ověřují identitu, členství, stav soutěže,
  limit pokusů a termíny. Správná odpověď se vrací až po vyhodnocení; snapshot otázek ani klíče se přes API ani Realtime nevydávají.
* **Autoritativní čas**: server ukládá start a absolutní termín; odpověď přijme jen před termínem a jen na aktuální otázku.
  Každá otázka má nejvýše jednu odpověď a jednu časovou transakci (unikátní omezení + zámek řádku + klíč idempotence),
  takže dvojklik, opakovaný požadavek ani souběh nezapočtou odpověď dvakrát. Server vynucuje i prodlevu zpětné vazby.
* **PIN**: náhodný, unikátní mezi aktivními soutěžemi; po 10 neúspěších za 10 minut na relaci (60 na IP) je hádání zablokováno.
  Odkaz/QR používá dlouhý náhodný token.
* **Individuální kódy** se ukládají jen jako hash (SHA-256 s ID soutěže) a jsou čitelné jen jednou při vytvoření.
* **Obrázky**: jen PNG/JPEG/WebP/GIF do 2 MB, zápis jen učitel do vlastní složky.
* Ve frontendu je pouze veřejný klíč; `service_role` jen v Edge Functions. Žádná tajemství v repozitáři.
* **XSS**: React text vždy escapuje; aplikace nepoužívá vkládání HTML.
* **Minimalizace údajů o žácích**: jen přezdívka, žádný e-mail ani datum narození, žádná reklama ani sledovací nástroje.
* **Retence**: výsledky ukončených soutěží se mažou po nastavené době (výchozí 365 dní, Nastavení účtu); anonymní relace po 30 dnech.
* **Před školním provozem** ověřte pravidla školy, právní základ zpracování osobních údajů (GDPR), smlouvu o zpracování
  se Supabase a hostingem a zvolte region v EU. Informační stránka pro žáky a rodiče je v aplikaci (`#/soukromi`).

---

## 10. Testy

```bash
npm run typecheck     # kontrola typů
npm test              # jednotkové + databázové integrační testy (bez sítě a bez Supabase)
npm run test:e2e      # prohlížečové testy (vyžadují Chrome/Chromium; cesta v CHROME_PATH)
```

* **Databázové testy** (`tests/db`) spouštějí všechny migrace nad skutečným PostgreSQL (PGlite) s náhradou schématu `auth`
  a rolí Supabase a s řízenými hodinami. Pokrývají: izolaci učitelů a RLS, anonymní hráče, dva hráče stejného jména, individuální
  kódy a limit pokusů napříč zařízeními, otázky ve více okruzích, archivaci, filtry, všechny tři režimy losování, váhy, vyčerpání
  okruhu, společnou posloupnost, promíchání bez změny klíče, oba herní režimy (bonus/trest/0/strop, limit otázky, limit skutečné
  délky, vyčerpání, cíl, neúspěch), pořadí a sdílená umístění (1, 2, 2, 4), nejlepší pokus, viditelnost výsledků, ruční ukončení,
  živou čekárnu, neměnný snapshot, finalizaci bez klienta, dvojklik/opakovaný požadavek, odpověď po termínu, ochranu PIN,
  statistiky, import (chyby s čísly řádků, ID 001, nové okruhy, aktualizace, nahrazení), zálohu a obnovu a **export → reimport** v CSV i XLSX.
* **E2E testy** (`tests/e2e`) sestaví frontend a spustí ho v Chrome proti testovacímu serveru, který nad stejnou databází emuluje
  potřebnou část Supabase API (anonymní a heslové přihlášení, RPC, podmnožinu PostgREST). Ověřují celou hru žáka (PIN, pravidla,
  odpočet, odpovědi myší i klávesnicí, obnovu stránky beze změny času, výpadek sítě, konec, výsledek, SCORE), režim Přežij čas
  na mobilu (bez vodorovného posunu), podadresář a celý průchod učitele (ukázková data, otázka, archivace, kvíz, vzhled,
  soutěž, publikace, hrající žák, ukončení s přerušením, statistiky, import šablony).

---

## 11. Limity tarifů a náklady

Aplikace nemá vlastní poplatky. Náklady určuje Supabase a hosting a **mohou se měnit** – ověřte aktuální ceník.

* **Supabase Free** stačí na vyzkoušení a menší provoz, má ale omezení (velikost databáze a úložiště, přenos dat, počet
  souběžných připojení Realtime, počet volání Edge Functions, **neaktivní projekty se po čase pozastavují**, bez automatických záloh).
  Pro pravidelný školní provoz zvažte placený tarif.
* Zátěž: každý hráč volá server při každé odpovědi a každých 5 s pro synchronizaci; třída 30 žáků je pro databázi malá zátěž.
* E-maily: vestavěné SMTP Supabase má velmi nízký limit – pro registraci více učitelů nastavte vlastní SMTP.
* Hosting frontendu (GitHub Pages, Netlify, Vercel) bývá pro statické stránky v základu zdarma; i zde platí jejich podmínky a limity.

---

## 12. Kontrola po nasazení

1. Otevřete aplikaci, zaregistrujte učitele, potvrďte e-mail, přihlaste se.
2. Vložte ukázková data nebo importujte vyplněnou šablonu.
3. Vytvořte soutěž z kvízu, publikujte ji. Zkontrolujte, že odkaz a QR vedou na **správnou veřejnou adresu**.
4. Na **dvou zařízeních** (např. mobil přes QR a počítač přes PIN) se připojte jako žáci a odehrajte hru. Jednomu obnovte stránku během hry.
5. Ověřte, že se oba objevili ve **společném SCORE** a ve statistikách.
6. Vyzkoušejte živou čekárnu (start pro všechny současně) a ukončení soutěže.
7. Vyzkoušejte obnovu hesla (odkaz otevřete ve stejném prohlížeči).
8. Pokud používáte pg_cron, zkontrolujte v **Integrations → Cron**, že úloha `na-lovu-finalize` běží.

---

## 13. Známá omezení

Upřímně, co nebylo možné ověřit nebo co má aplikace omezené:

* **Nebylo testováno proti skutečnému cloudovému Supabase.** Databázová logika je testována nad PostgreSQL 17 (PGlite)
  s náhradou schématu `auth`/`storage`; frontend proti testovacímu serveru emulujícímu část API. **Edge Functions, nahrávání
  obrázků do Storage, Realtime, odesílání e-mailů a pg_cron se v testech nespouštěly** – ověřte je podle kapitoly 12.
* **Souběh** je řešen zámky řádků, unikátními omezeními a idempotencí. Testy ověřují opakované a pozdní požadavky sekvenčně;
  skutečně paralelní zátěžový test více klientů proti Supabase nebyl proveden.
* Snapshot soutěže ukládá cestu k obrázku, ne obrázek. Smažete-li soubor ze Storage ručně, starší soutěže ho nezobrazí.
  Aplikace sama obrázky z úložiště nemaže (kromě smazání celého účtu).
* Bez individuálních kódů nelze zabránit obejití limitu pokusů novým prohlížečem nebo anonymním oknem.
* Obnova hesla a ověření e-mailu používají PKCE: odkaz z e-mailu otevřete ve stejném prohlížeči. Ověření e-mailu proběhne
  i jinde, jen se pak přihlaste ručně.
* Je-li v jednom prohlížeči přihlášený učitel a otevře odkaz soutěže, hraje pod svým účtem (vhodné pro zkoušku). Žáci by měli
  používat vlastní zařízení nebo anonymní okno.
* Pokus, ve kterém hráč neodpověděl ani na jednu otázku a vypršel čas, se eviduje jako „opuštěný“ a nezapočítává se do SCORE.
* Přesné poměry losování B/C nelze u krátkých her zaručit (algoritmus průběžně vyrovnává odchylku).
* Řazení podle abecedy v databázi závisí na kolaci databáze; v aplikaci se české řazení dělá v prohlížeči.
* Velikost hlavního balíčku JS je cca 0,6 MB (knihovna pro XLSX se načítá až při importu/exportu).
