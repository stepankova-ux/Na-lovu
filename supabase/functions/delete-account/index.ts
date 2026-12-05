// Smazání účtu učitele (vyžaduje service role, proto běží na serveru).
// Volá se z aplikace: supabase.functions.invoke('delete-account').
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders, json } from '../_shared/cors.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) });
  if (req.method !== 'POST') return json(req, { error: 'Metoda není povolena.' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) return json(req, { error: 'Chybí přihlášení.' }, 401);

  const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authHeader } } });
  const { data: { user }, error } = await userClient.auth.getUser();
  if (error || !user) return json(req, { error: 'Neplatné přihlášení.' }, 401);
  if (user.is_anonymous) return json(req, { error: 'Anonymní relaci nelze smazat touto funkcí.' }, 403);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  // obrázky učitele ve Storage
  for (let i = 0; i < 50; i++) {
    const { data: files } = await admin.storage.from('media').list(user.id, { limit: 1000 });
    if (!files?.length) break;
    await admin.storage.from('media').remove(files.map((f) => `${user.id}/${f.name}`));
    if (files.length < 1000) break;
  }
  // smazání uživatele – data se kaskádově odstraní (owner_id → auth.users ON DELETE CASCADE)
  const { error: delErr } = await admin.auth.admin.deleteUser(user.id);
  if (delErr) return json(req, { error: delErr.message }, 500);
  return json(req, { ok: true });
});
