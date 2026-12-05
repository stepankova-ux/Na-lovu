// CORS omezený na schválené originy (proměnná ALLOWED_ORIGINS, čárkami oddělený seznam).
// CORS není autentizace – každá funkce navíc ověřuje JWT nebo tajný klíč.
export function corsHeaders(req: Request): Record<string, string> {
  const allowed = (Deno.env.get('ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const origin = req.headers.get('origin') ?? '';
  const ok = allowed.length === 0 ? '' : allowed.includes(origin) ? origin : '';
  return {
    'Access-Control-Allow-Origin': ok || 'null',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

export function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(req), 'Content-Type': 'application/json' } });
}
