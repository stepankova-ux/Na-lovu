// Plánovaná údržba: finalizace pokusů bez aktivního klienta, úklid podle retence
// a mazání starých anonymních relací. Použijte, pokud nemáte pg_cron
// (např. volání z GitHub Actions nebo z externího cronu každou minutu).
// Ochrana: hlavička x-cron-secret musí odpovídat tajemství CRON_SECRET.
import { createClient } from 'npm:@supabase/supabase-js@2';

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('x-cron-secret') !== secret) {
    return new Response(JSON.stringify({ error: 'Neautorizováno.' }), { status: 401 });
  }
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const out: Record<string, unknown> = {};
  const fin = await admin.rpc('finalize_expired');
  out.finalized = fin.error ? fin.error.message : fin.data;

  const url = new URL(req.url);
  if (url.searchParams.get('cleanup') === '1') {
    const cl = await admin.rpc('cleanup_retention');
    out.cleanup = cl.error ? cl.error.message : cl.data;
    // anonymní uživatelé starší 30 dnů (pokud je SQL nemohlo smazat samo)
    const limit = Date.now() - 30 * 24 * 3600 * 1000;
    let removed = 0;
    for (let page = 1; page <= 100; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
      if (error || !data.users.length) break;
      for (const u of data.users) {
        if (u.is_anonymous && new Date(u.created_at).getTime() < limit) {
          const { error: e } = await admin.auth.admin.deleteUser(u.id);
          if (!e) removed++;
        }
      }
      if (data.users.length < 1000) break;
    }
    out.anonymous_removed = removed;
  }
  return new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json' } });
});
