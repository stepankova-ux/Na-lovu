/** Konfigurace z veřejných proměnných prostředí (nikdy žádná tajemství). */
export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? '';
export const SUPABASE_KEY = ((import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY) as string | undefined)?.trim() ?? '';
export const isConfigured = Boolean(SUPABASE_URL && SUPABASE_KEY);

/**
 * Veřejná adresa aplikace (s koncovým lomítkem), ze které se generují odkazy a QR kódy.
 * Pořadí: VITE_PUBLIC_APP_URL → aktuální adresa stránky bez hash části.
 * Díky tomu fungují odkazy na libovolném hostingu i v podadresáři.
 */
export function publicAppUrl(): string {
  const configured = (import.meta.env.VITE_PUBLIC_APP_URL as string | undefined)?.trim();
  if (configured) return configured.endsWith('/') ? configured : configured + '/';
  const { origin, pathname } = window.location;
  const dir = pathname.endsWith('/') ? pathname : pathname.replace(/[^/]*$/, '');
  return origin + dir;
}

/** Odkaz na připojení k soutěži (token z odkazu/QR). */
export function joinUrl(token: string): string {
  return `${publicAppUrl()}#/j/${encodeURIComponent(token)}`;
}

/** Krátká adresa pro ruční zadání PIN. */
export function pinUrl(): string {
  return `${publicAppUrl()}#/pin`;
}

export function mediaUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (/^https?:\/\//.test(path)) return path;
  return `${SUPABASE_URL}/storage/v1/object/public/media/${path.split('/').map(encodeURIComponent).join('/')}`;
}
