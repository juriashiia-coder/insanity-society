// =========================================================
// INSANITY SOCIETY — Función "wompi" (Supabase Edge Function)
//
// Recibe dos cosas:
//  1) Los AVISOS de Wompi (URL de eventos): Wompi avisa cuando un pago cambia
//     de estado. La firma del aviso se comprueba en la base (wompi_evento) con el
//     secreto de eventos; si es válida y el pago fue aprobado, el pedido pasa
//     solo a "confirmado".
//  2) La VERIFICACIÓN que pide la tienda cuando el cliente vuelve de Wompi:
//     { "verificar": "<id de la transacción>" }. Aquí no se confía en lo que
//     manda el navegador: la transacción se lee directo de la API de Wompi.
//
// No necesita configurar nada: las llaves de Wompi están en la base
// (tabla pagos_config) y SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY las pone
// Supabase automáticamente. IMPORTANTE: desactiva "Verify JWT" en esta función,
// porque Wompi no puede enviar una sesión de Supabase.
// =========================================================

const SB_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info, x-event-checksum',
};

function responder(cuerpo: unknown, status = 200) {
  return new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

// Llama a una función de la base con la llave de servicio
async function rpc(nombre: string, args: Record<string, unknown>) {
  const headers: Record<string, string> = { apikey: SB_KEY, 'Content-Type': 'application/json' };
  if (SB_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SB_KEY}`; // llave antigua (JWT)
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${nombre}`, { method: 'POST', headers, body: JSON.stringify(args) });
  const texto = await r.text();
  let datos: unknown = null;
  try { datos = JSON.parse(texto); } catch { datos = texto; }
  return { ok: r.ok, status: r.status, datos, texto };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return responder({ ok: false, error: 'Método no permitido' }, 405);
  if (!SB_URL || !SB_KEY) return responder({ ok: false, error: 'Función sin configurar' }, 500);

  let cuerpo: Record<string, unknown>;
  try { cuerpo = await req.json(); } catch { return responder({ ok: false, error: 'JSON inválido' }, 400); }

  // ---------- 1) Aviso de Wompi ----------
  if (typeof cuerpo.event === 'string') {
    const r = await rpc('wompi_evento', { p_evento: cuerpo });
    if (r.ok) return responder({ ok: true, resultado: r.datos });
    if (/FIRMA_INVALIDA/.test(r.texto)) {
      console.warn('[wompi] Aviso con firma inválida: se ignora');
      return responder({ ok: false, error: 'Firma inválida' }, 401);
    }
    if (/MONTO_NO_COINCIDE/.test(r.texto)) {
      console.warn('[wompi] El monto del aviso no coincide con el pedido');
      return responder({ ok: false, error: 'Monto no coincide' }, 200); // no reintentar
    }
    console.error('[wompi] Error procesando aviso:', r.status, r.texto);
    return responder({ ok: false, error: 'Error interno' }, 500); // Wompi lo reintentará
  }

  // ---------- 2) Verificación al volver de Wompi ----------
  const id = typeof cuerpo.verificar === 'string' ? cuerpo.verificar.trim() : '';
  if (!/^[\w-]{3,80}$/.test(id)) return responder({ ok: false, error: 'Transacción inválida' }, 400);

  const amb = await rpc('wompi_ambiente', {});
  if (!amb.ok || typeof amb.datos !== 'string') return responder({ ok: false, error: 'Pagos no configurados' }, 503);
  const base = Deno.env.get('WOMPI_API') // (solo para pruebas; normalmente no existe)
    ?? (amb.datos === 'production' ? 'https://production.wompi.co/v1' : 'https://sandbox.wompi.co/v1');

  let tx: Record<string, unknown> | null = null;
  try {
    const w = await fetch(`${base}/transactions/${encodeURIComponent(id)}`);
    if (w.status === 404) return responder({ ok: false, error: 'Transacción no encontrada' }, 404);
    if (!w.ok) return responder({ ok: false, error: 'Wompi no respondió' }, 502);
    tx = (await w.json())?.data ?? null;
  } catch {
    return responder({ ok: false, error: 'Wompi no respondió' }, 502);
  }
  if (!tx) return responder({ ok: false, error: 'Transacción no encontrada' }, 404);

  const r = await rpc('wompi_aplicar', { p_tx: tx });
  if (!r.ok) {
    console.error('[wompi] Error aplicando transacción:', r.status, r.texto);
    return responder({ ok: false, error: /MONTO_NO_COINCIDE/.test(r.texto) ? 'Monto no coincide' : 'Error interno' }, 500);
  }
  return responder(r.datos);
});
