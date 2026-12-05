import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_KEY, SUPABASE_URL, isConfigured } from '../utils/config';

export const supabase: SupabaseClient = createClient(
  isConfigured ? SUPABASE_URL : 'http://localhost:54321',
  isConfigured ? SUPABASE_KEY : 'missing-key',
  {
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: 'na-lovu-auth',
    },
    realtime: { params: { eventsPerSecond: 5 } },
  },
);

/** Zajistí relaci; pro žáka vytvoří anonymní relaci (bez e-mailu). */
export async function ensureSession(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  if (data.session?.user) return data.session.user.id;
  const { data: anon, error } = await supabase.auth.signInAnonymously();
  if (error || !anon.user) {
    throw new Error('Nepodařilo se vytvořit anonymní relaci. Zkontrolujte, že jsou v Supabase povolena anonymní přihlášení. ' + (error?.message ?? ''));
  }
  return anon.user.id;
}
