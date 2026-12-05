/**
 * Minimální náhrada Supabase API pro end-to-end testy frontendu:
 * anonymní přihlášení (GoTrue) a volání RPC (PostgREST) nad PGlite se všemi migracemi.
 * Statické soubory se servírují z adresáře buildu. Realtime není emulován
 * (aplikace má záložní dotazování).
 */
import { createServer, type Server } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createDb, createUser, type Db, type User } from '../db/harness';

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.xlsx': 'application/octet-stream', '.csv': 'text/csv' };

function b64url(o: unknown) { return Buffer.from(JSON.stringify(o)).toString('base64url'); }
function jwt(u: User) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub: u.id, role: 'authenticated', is_anonymous: u.anonymous, exp, aud: 'authenticated' })}.sig`;
}
function userJson(u: User) {
  return { id: u.id, aud: 'authenticated', role: 'authenticated', is_anonymous: u.anonymous, email: u.anonymous ? '' : `${u.id}@test`, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
}

export interface FakeSupabase { db: Db; server: Server; url: string; close: () => Promise<void>; serial: <T>(fn: () => Promise<T>) => Promise<T> }

export async function startFakeSupabase(port: number, distDir: string): Promise<FakeSupabase> {
  const db = await createDb({ realClock: true });
  const users = new Map<string, User>();
  const argTypes = new Map<string, { names: string[]; types: string[]; setof: boolean }>();
  let chain = Promise.resolve();
  const serial = <T,>(fn: () => Promise<T>) => { const p = chain.then(fn); chain = p.then(() => undefined, () => undefined); return p; };

  async function fnSig(fn: string) {
    if (!argTypes.has(fn)) {
      const r = await db.query<{ names: string[] | null; types: string; setof: boolean }>(
        `select proargnames as names, proretset as setof, array_to_string(array(select format_type(t, null) from unnest(proargtypes) t), ',') as types
         from pg_proc where proname = $1 and pronamespace = 'public'::regnamespace limit 1`, [fn]);
      if (!r.rows[0]) throw Object.assign(new Error(`Funkce ${fn} neexistuje`), { status: 404 });
      const types = r.rows[0].types ? r.rows[0].types.split(',') : [];
      argTypes.set(fn, { names: (r.rows[0].names ?? []).slice(0, types.length), types, setof: r.rows[0].setof });
    }
    return argTypes.get(fn)!;
  }

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || '{}') : {};
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' });
        res.end(data === undefined ? '' : JSON.stringify(data));
      };
      try {
        if (req.method === 'OPTIONS') return send(204, undefined);
        const bearer = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
        const sub = bearer.split('.').length === 3 ? JSON.parse(Buffer.from(bearer.split('.')[1], 'base64url').toString()).sub : null;
        const me = sub ? users.get(sub) ?? null : null;

        if (url.pathname === '/auth/v1/signup' && req.method === 'POST') {
          const u = await serial(() => createUser(db, true));
          users.set(u.id, u);
          return send(200, { access_token: jwt(u), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: `r-${u.id}`, user: userJson(u) });
        }
        if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
          const r = await serial(() => db.query<{ id: string }>('select id from auth.users where email = $1', [body.email]));
          const id = r.rows[0]?.id;
          if (!id) return send(400, { error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials' });
          const u: User = { id, anonymous: false };
          users.set(id, u);
          return send(200, { access_token: jwt(u), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: `r-${id}`, user: { ...userJson(u), email: body.email } });
        }
        if (url.pathname === '/auth/v1/user') return me ? send(200, userJson(me)) : send(401, { message: 'no user' });
        if (url.pathname === '/auth/v1/logout') return send(204, undefined);
        if (url.pathname.startsWith('/rest/v1/rpc/')) {
          const fn = url.pathname.slice('/rest/v1/rpc/'.length);
          const result = await serial(async () => {
            const sig = await fnSig(fn);
            const parts: string[] = []; const vals: unknown[] = [];
            sig.names.forEach((n, i) => {
              if (!(n in body)) return;
              const v = body[n];
              vals.push(Array.isArray(v) && sig.types[i].endsWith('[]') ? v : v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
              parts.push(`${n} => $${vals.length}::${sig.types[i]}`);
            });
            await db.exec('reset role');
            await db.query(`select set_config('request.jwt.claims', $1, false)`, [me ? JSON.stringify({ sub: me.id, role: 'authenticated', is_anonymous: me.anonymous }) : '']);
            await db.exec(me ? 'set role authenticated' : 'set role anon');
            try {
              if (sig.setof) return (await db.query(`select * from public.${fn}(${parts.join(', ')})`, vals)).rows;
              return (await db.query<{ r: unknown }>(`select public.${fn}(${parts.join(', ')}) as r`, vals)).rows[0]?.r ?? null;
            } finally { await db.exec('reset role'); }
          });
          return send(200, result);
        }
        if (url.pathname.startsWith('/rest/v1/')) {
          const table = url.pathname.slice('/rest/v1/'.length);
          const out = await serial(() => rest(db, me, req.method ?? 'GET', table, url.searchParams, body, req.headers));
          if (out.contentRange) res.setHeader('Content-Range', out.contentRange);
          return send(out.status, out.body);
        }
        if (url.pathname.startsWith('/realtime/') || url.pathname.startsWith('/storage/') || url.pathname.startsWith('/functions/')) return send(404, { message: 'not emulated' });
        // statické soubory
        // simulace nasazení v podadresáři: /nejaky/podadresar/* → obsah dist
        const path = url.pathname.replace(/^\/nejaky\/podadresar(?=\/)/, '');
        let file = join(distDir, decodeURIComponent(path));
        if (!existsSync(file) || statSync(file).isDirectory()) file = join(distDir, 'index.html');
        res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
        res.end(readFileSync(file));
      } catch (e) {
        const err = e as Error & { status?: number; code?: string };
        if (process.env.FAKE_DEBUG) console.log('FAKE ERROR', req.method, req.url, err.message);
        send(err.status ?? 400, { message: err.message, code: err.code ?? 'P0001' });
      }
    });
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  return { db, serial, server, url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) };
}


// ---------------------------------------------------------------------
// Minimální PostgREST: select (včetně vnoření o jednu úroveň a JSON cesty ->),
// filtry eq/neq/is/in, order, limit/Range, count=exact, insert/update/delete.
// Vše běží pod rolí authenticated s RLS, stejně jako ve skutečném Supabase.
// ---------------------------------------------------------------------
const ident = (s: string) => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`bad identifier ${s}`); return `"${s}"`; };

function splitTop(s: string): string[] {
  const out: string[] = []; let depth = 0; let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

async function fkJoin(db: Db, parent: string, child: string): Promise<{ child: string; parent: string; cond: (p: string, c: string) => string; toOne: boolean } | null> {
  const q = await db.query<{ src: string; dst: string; scols: string[]; dcols: string[] }>(`
    select cl.relname src, cf.relname dst,
      array(select a.attname::text from unnest(c.conkey) with ordinality k(n, o) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n order by k.o) scols,
      array(select a.attname::text from unnest(c.confkey) with ordinality k(n, o) join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n order by k.o) dcols
    from pg_constraint c join pg_class cl on cl.oid = c.conrelid join pg_class cf on cf.oid = c.confrelid
    where c.contype = 'f' and ((cl.relname = $1 and cf.relname = $2) or (cl.relname = $2 and cf.relname = $1))
    order by array_length(c.conkey, 1)`, [parent, child]);
  const r = q.rows[0];
  if (!r) return null;
  const toOne = r.src === parent;   // parent má FK na child → objekt
  return {
    child, parent, toOne,
    cond: (p, c) => r.scols.map((sc, i) => (toOne ? `${c}.${ident(r.dcols[i])} = ${p}.${ident(sc)}` : `${c}.${ident(sc)} = ${p}.${ident(r.dcols[i])}`)).join(' and '),
  };
}

async function selectList(db: Db, table: string, sel: string, alias: string): Promise<string> {
  const parts = splitTop(sel || '*');
  const cols: string[] = [];
  for (const p of parts) {
    const m = p.match(/^([a-z_]+)\((.*)\)$/s);
    if (m) {
      const [, emb, inner] = m;
      const j = await fkJoin(db, table, emb);
      if (!j) throw new Error(`no relationship ${table} -> ${emb}`);
      const ca = `e_${emb}`;
      const innerSel = inner.trim() === '*' ? `row_to_json(${ca})` : `json_build_object(${splitTop(inner).map((c) => `'${c}', ${ca}.${ident(c)}`).join(', ')})`;
      cols.push(j.toOne
        ? `(select ${innerSel} from public.${ident(emb)} ${ca} where ${j.cond(alias, ca)} limit 1) as ${ident(emb)}`
        : `coalesce((select json_agg(${innerSel}) from public.${ident(emb)} ${ca} where ${j.cond(alias, ca)}), '[]'::json) as ${ident(emb)}`);
    } else if (p === '*') cols.push(`${alias}.*`);
    else if (p.includes('->')) {
      const [col, key] = p.split('->');
      cols.push(`${alias}.${ident(col)}->'${key.replace(/'/g, '')}' as ${ident(key)}`);
    } else cols.push(`${alias}.${ident(p)}`);
  }
  return cols.join(', ');
}

function whereClause(params: URLSearchParams, alias: string, vals: unknown[]): string {
  const conds: string[] = [];
  for (const [k, v] of params) {
    if (['select', 'order', 'limit', 'offset', 'columns', 'on_conflict'].includes(k)) continue;
    const [op, ...rest] = v.split('.');
    const val = rest.join('.');
    const col = `${alias}.${ident(k)}`;
    if (op === 'eq') { vals.push(val); conds.push(`${col}::text = $${vals.length}`); }
    else if (op === 'neq') { vals.push(val); conds.push(`${col}::text <> $${vals.length}`); }
    else if (op === 'is') conds.push(`${col} is ${val === 'null' ? 'null' : val === 'true' ? 'true' : 'false'}`);
    else if (op === 'in') { vals.push(val.replace(/^\(|\)$/g, '').split(',')); conds.push(`${col}::text = any($${vals.length})`); }
    else throw new Error(`unsupported filter ${op}`);
  }
  return conds.length ? `where ${conds.join(' and ')}` : '';
}

async function rest(db: Db, me: User | null, method: string, table: string, params: URLSearchParams, body: any, headers: Record<string, any>) {
  ident(table);
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [me ? JSON.stringify({ sub: me.id, role: 'authenticated', is_anonymous: me.anonymous }) : '']);
  await db.exec(me ? 'set role authenticated' : 'set role anon');
  const single = String(headers.accept ?? '').includes('vnd.pgrst.object');
  const prefer = String(headers.prefer ?? '');
  try {
    const vals: unknown[] = [];
    if (method === 'GET' || method === 'HEAD') {
      const where = whereClause(params, 't', vals);
      const order = (params.get('order') ?? '').split(',').filter(Boolean).map((o) => {
        const [c, dir, nulls] = o.split('.');
        return `t.${ident(c)} ${dir === 'desc' ? 'desc' : 'asc'}${nulls === 'nullsfirst' ? ' nulls first' : nulls === 'nullslast' ? ' nulls last' : ''}`;
      });
      let limit = params.get('limit') ? Number(params.get('limit')) : null;
      let offset = params.get('offset') ? Number(params.get('offset')) : 0;
      const range = String(headers.range ?? '');
      if (/^\d+-\d+$/.test(range)) { const [a, b] = range.split('-').map(Number); offset = a; limit = b - a + 1; }
      let contentRange: string | undefined;
      if (prefer.includes('count=exact')) {
        const c = await db.query<{ n: number }>(`select count(*)::int n from public.${ident(table)} t ${where}`, vals);
        contentRange = `0-0/${c.rows[0].n}`;
      }
      if (method === 'HEAD' || (params.get('select') ?? '').startsWith('id') && prefer.includes('count=exact') && String(headers['x-head'] ?? '') === '1') {
        return { status: 200, body: undefined, contentRange };
      }
      const sql = `select ${await selectList(db, table, params.get('select') ?? '*', 't')} from public.${ident(table)} t ${where}
        ${order.length ? `order by ${order.join(', ')}` : ''} ${limit !== null ? `limit ${limit}` : ''} offset ${offset}`;
      const rows = (await db.query(sql, vals)).rows;
      if (single) return rows.length === 1 ? { status: 200, body: rows[0], contentRange } : { status: 406, body: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' } };
      return { status: 200, body: rows, contentRange };
    }
    if (method === 'POST') {
      const items = Array.isArray(body) ? body : [body];
      const out: unknown[] = [];
      for (const it of items) {
        const keys = Object.keys(it);
        const v = keys.map((k) => (it[k] !== null && typeof it[k] === 'object' ? JSON.stringify(it[k]) : it[k]));
        const r = await db.query(`insert into public.${ident(table)} (${keys.map(ident).join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, v);
        out.push(r.rows[0]);
      }
      if (!prefer.includes('return=representation')) return { status: 201, body: undefined };
      const sel = params.get('select');
      const shaped = sel ? out.map((r: any) => Object.fromEntries(splitTop(sel).map((c) => [c, r[c]]))) : out;
      return { status: 201, body: single ? shaped[0] : shaped };
    }
    if (method === 'PATCH') {
      const keys = Object.keys(body);
      keys.forEach((k) => vals.push(body[k] !== null && typeof body[k] === 'object' ? JSON.stringify(body[k]) : body[k]));
      const set = keys.map((k, i) => `${ident(k)} = $${i + 1}`).join(', ');
      const where = whereClause(params, 't', vals);
      const r = await db.query(`update public.${ident(table)} t set ${set} ${where} returning *`, vals);
      return { status: prefer.includes('return=representation') ? 200 : 204, body: prefer.includes('return=representation') ? r.rows : undefined };
    }
    if (method === 'DELETE') {
      const where = whereClause(params, 't', vals);
      await db.query(`delete from public.${ident(table)} t ${where}`, vals);
      return { status: 204, body: undefined };
    }
    return { status: 405, body: { message: 'method' } };
  } finally {
    await db.exec('reset role');
  }
}
