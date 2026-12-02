// =========================================================
// INSANITY SOCIETY — Función "wompi" (Supabase Edge Function)
//
// Recibe dos cosas:
//  1) Los AVISOS de Wompi (URL de eventos): Wompi avisa cuando un pago cambia
//     de estado. Del aviso solo se usa el número de transacción: el estado real
//     se lee directo de la API de Wompi. Si el pago fue aprobado, el pedido pasa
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

// =========================================================
// AVISO DE PEDIDO PAGADO (WhatsApp y/o correo)
// Se activa solo con los "secrets" de la función (Edge Functions > Secrets):
//  * WhatsApp (GREEN-API): GREENAPI_URL, GREENAPI_ID, GREENAPI_TOKEN y AVISO_WHATSAPP_TELEFONO
//                          (el número que RECIBE el aviso, ej. +573001234567)
//  * WhatsApp (CallMeBot): AVISO_WHATSAPP_TELEFONO y AVISO_WHATSAPP_APIKEY
//  * Telegram:            TELEGRAM_BOT_TOKEN y TELEGRAM_CHAT_ID
//  * Correo (Resend):      RESEND_API_KEY y AVISO_CORREO (a dónde llega)
//                          AVISO_CORREO_DESDE es opcional (por defecto onboarding@resend.dev)
// Sin esos secrets no se envía nada. Cada pedido se avisa una sola vez.
// =========================================================
const env = (k: string) => (Deno.env.get(k) ?? '').trim();
const dinero = (n: unknown) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');
const MEDIOS: Record<string, string> = { CARD: 'tarjeta', NEQUI: 'Nequi', PSE: 'PSE', BANCOLOMBIA_TRANSFER: 'Bancolombia', BANCOLOMBIA_QR: 'QR Bancolombia', BANCOLOMBIA_COLLECT: 'corresponsal Bancolombia', BANCOLOMBIA_BNPL: 'Bancolombia a cuotas', DAVIPLATA: 'Daviplata', PCOL: 'Puntos Colombia', SU_PLUS: 'SU+ Pay' };
const escHtml = (t: unknown) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

type Item = { nombre?: string; color?: string; talla?: string; variante?: string; cantidad?: number; precio?: number; preventa?: boolean; entrega?: string };
type PedidoAviso = { id: number; total: number; subtotal: number; descuento: number; cupon?: string; items: Item[]; nombre?: string; cedula?: string; celular?: string; departamento?: string; ciudad?: string; direccion?: string; barrio?: string; notas?: string; metodo?: string; referencia?: string; correo?: string };

function textoPedido(p: PedidoAviso, prueba: boolean): string {
  const lineas = (p.items || []).map((i) => `• ${i.cantidad}× ${i.nombre}\n   ${[i.variante, i.color, i.talla].filter(Boolean).join(' · ')}${i.preventa ? ` · PREVENTA${i.entrega ? ' (' + i.entrega + ')' : ''}` : ''} — ${dinero((i.precio || 0) * (i.cantidad || 1))}`);
  return [
    `${prueba ? '🧪 PRUEBA (sandbox) — ' : ''}💳 *PEDIDO PAGADO #${p.id}*`,
    `Total: *${dinero(p.total)}* con ${MEDIOS[p.metodo || ''] || p.metodo || 'Wompi'}`,
    '',
    ...lineas,
    ...(p.descuento ? ['', `Descuento ${p.cupon || ''}: −${dinero(p.descuento)}`] : []),
    '',
    '*Enviar a:*',
    `${p.nombre || ''}${p.cedula ? ' · CC ' + p.cedula : ''}`,
    `Cel: ${p.celular || ''}`,
    `${p.direccion || ''}${p.barrio ? ', barrio ' + p.barrio : ''}`,
    `${[p.ciudad, p.departamento].filter(Boolean).join(', ')}`,
    ...(p.notas ? [`Notas: ${p.notas}`] : []),
    ...(p.correo ? [`Correo: ${p.correo}`] : []),
    '',
    `Envío contra entrega. Ref. Wompi: ${p.referencia || ''}`,
    'Panel: https://insanitysociety.com/admin.html',
  ].join('\n');
}

function htmlPedido(p: PedidoAviso, prueba: boolean): string {
  const filas = (p.items || []).map((i) => `<tr><td style="padding:8px 0;border-bottom:1px solid #2a2a2a;color:#eeeeee"><strong>${escHtml(i.cantidad)}× ${escHtml(i.nombre)}</strong><br><span style="color:#aaa;font-size:13px">${escHtml([i.variante, i.color, i.talla].filter(Boolean).join(' · '))}${i.preventa ? ' · PREVENTA' : ''}</span></td><td style="padding:8px 0;border-bottom:1px solid #2a2a2a;text-align:right;white-space:nowrap;color:#eeeeee">${dinero((i.precio || 0) * (i.cantidad || 1))}</td></tr>`).join('');
  const dato = (k: string, v: unknown) => (v ? `<tr><td style="color:#aaa;padding:3px 12px 3px 0;vertical-align:top">${k}</td><td style="padding:3px 0;color:#eeeeee">${escHtml(v)}</td></tr>` : '');
  return `<div style="background:#0d0d0d;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#eee">
  <div style="max-width:560px;margin:0 auto;background:#161616;border:1px solid #2a2a2a;border-radius:12px;padding:24px">
    ${prueba ? '<p style="background:#3a2a00;color:#ffcf85;padding:8px 12px;border-radius:8px;margin:0 0 16px">🧪 Pago de PRUEBA (sandbox): no es dinero real.</p>' : ''}
    <h1 style="color:#c0393f;font-size:22px;margin:0 0 4px">Pedido pagado #${p.id}</h1>
    <p style="margin:0 0 16px;color:#ccc">Total <strong style="color:#fff">${dinero(p.total)}</strong> con ${escHtml(MEDIOS[p.metodo || ''] || p.metodo || 'Wompi')}</p>
    <table style="width:100%;border-collapse:collapse;font-size:15px;color:#eeeeee">${filas}
      ${p.descuento ? `<tr><td style="padding:8px 0;color:#aaa">Descuento ${escHtml(p.cupon || '')}</td><td style="text-align:right;color:#eeeeee">−${dinero(p.descuento)}</td></tr>` : ''}
      <tr><td style="padding:10px 0;font-weight:bold;color:#ffffff">Total</td><td style="text-align:right;font-weight:bold;color:#ffffff">${dinero(p.total)}</td></tr>
    </table>
    <h2 style="font-size:16px;margin:20px 0 8px;color:#fff">Enviar a</h2>
    <table style="font-size:14px;border-collapse:collapse;color:#eeeeee">
      ${dato('Nombre', p.nombre)}${dato('Cédula', p.cedula)}${dato('Celular', p.celular)}${dato('Dirección', p.direccion)}${dato('Barrio', p.barrio)}
      ${dato('Ciudad', [p.ciudad, p.departamento].filter(Boolean).join(', '))}${dato('Notas', p.notas)}${dato('Correo', p.correo)}
    </table>
    <p style="color:#aaa;font-size:13px;margin:18px 0 0">Envío contra entrega · Ref. Wompi ${escHtml(p.referencia || '')}</p>
    <p style="margin:18px 0 0"><a href="https://insanitysociety.com/admin.html" style="background:#3a060a;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:bold;border:1px solid #8a252b">Abrir el panel</a></p>
  </div></div>`;
}

async function enviarWhatsapp(texto: string): Promise<boolean> {
  const tel = env('AVISO_WHATSAPP_TELEFONO'), key = env('AVISO_WHATSAPP_APIKEY');
  if (!tel || !key) return false;
  try {
    const url = `${env('CALLMEBOT_API') || 'https://api.callmebot.com'}/whatsapp.php?phone=${encodeURIComponent(tel)}&apikey=${encodeURIComponent(key)}&text=${encodeURIComponent(texto)}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    const cuerpo = await r.text();
    if (!r.ok || (/invalid|error/i.test(cuerpo) && !/queued/i.test(cuerpo))) {
      console.error('[aviso] WhatsApp no enviado:', r.status, cuerpo.slice(0, 200));
      return false;
    }
    return true;
  } catch (e) { console.error('[aviso] WhatsApp falló:', e); return false; }
}

async function enviarGreenApi(texto: string): Promise<boolean> {
  const base = env('GREENAPI_URL').replace(/\/+$/, ''), id = env('GREENAPI_ID'), token = env('GREENAPI_TOKEN');
  const tel = env('AVISO_WHATSAPP_TELEFONO').replace(/\D/g, '');
  if (!base || !id || !token || !tel) return false;
  const numero = tel.length === 10 ? '57' + tel : tel; // 3001234567 → 573001234567
  try {
    const r = await fetch(`${base}/waInstance${id}/sendMessage/${token}`, {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: `${numero}@c.us`, message: texto }),
    });
    const cuerpo = await r.text();
    if (!r.ok || !/idMessage/.test(cuerpo)) { console.error('[aviso] WhatsApp (GREEN-API) no enviado:', r.status, cuerpo.slice(0, 300)); return false; }
    return true;
  } catch (e) { console.error('[aviso] WhatsApp (GREEN-API) falló:', e); return false; }
}

async function enviarTelegram(texto: string): Promise<boolean> {
  const token = env('TELEGRAM_BOT_TOKEN'), chat = env('TELEGRAM_CHAT_ID');
  if (!token || !chat) return false;
  try {
    const r = await fetch(`${env('TELEGRAM_API') || 'https://api.telegram.org'}/bot${token}/sendMessage`, {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: texto.replace(/\*/g, ''), disable_web_page_preview: true }),
    });
    if (!r.ok) { console.error('[aviso] Telegram no enviado:', r.status, (await r.text()).slice(0, 300)); return false; }
    return true;
  } catch (e) { console.error('[aviso] Telegram falló:', e); return false; }
}

async function enviarCorreo(asunto: string, html: string, texto: string): Promise<boolean> {
  const key = env('RESEND_API_KEY'), para = env('AVISO_CORREO');
  if (!key || !para) return false;
  try {
    const r = await fetch(`${env('RESEND_API') || 'https://api.resend.com'}/emails`, {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env('AVISO_CORREO_DESDE') || 'Insanity Society <onboarding@resend.dev>', to: para.split(',').map((x) => x.trim()).filter(Boolean), subject: asunto, html, text: texto.replace(/\*/g, '') }),
    });
    if (!r.ok) { console.error('[aviso] Correo no enviado:', r.status, (await r.text()).slice(0, 300)); return false; }
    return true;
  } catch (e) { console.error('[aviso] Correo falló:', e); return false; }
}

const hayCanales = () => !!((env('AVISO_WHATSAPP_TELEFONO') && env('AVISO_WHATSAPP_APIKEY')) || (env('GREENAPI_URL') && env('GREENAPI_ID') && env('GREENAPI_TOKEN') && env('AVISO_WHATSAPP_TELEFONO')) || (env('TELEGRAM_BOT_TOKEN') && env('TELEGRAM_CHAT_ID')) || (env('RESEND_API_KEY') && env('AVISO_CORREO')));

async function avisarPedidoPagado(pedido: number, prueba: boolean) {
  if (!hayCanales()) return;
  const r = await rpc('pedido_para_aviso', { p_pedido: pedido });
  if (!r.ok) { console.error('[aviso] No se pudo leer el pedido:', r.status, r.texto); return; }
  const p = r.datos as PedidoAviso | null;
  if (!p) return; // ya se había avisado
  const texto = textoPedido(p, prueba);
  const [wa, ga, tg, correo] = await Promise.all([
    enviarWhatsapp(texto),
    enviarGreenApi(texto),
    enviarTelegram(texto),
    enviarCorreo(`${prueba ? '[PRUEBA] ' : ''}💳 Pedido pagado #${p.id} — ${dinero(p.total)}`, htmlPedido(p, prueba), texto),
  ]);
  if (!wa && !ga && !tg && !correo) await rpc('pedido_aviso_fallo', { p_pedido: pedido }); // se reintenta con el próximo aviso
}

// Deja el aviso corriendo sin hacer esperar a Wompi ni al cliente
function enSegundoPlano(tarea: Promise<unknown>) {
  const rt = (globalThis as unknown as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
  const segura = tarea.catch((e) => console.error('[aviso] Error:', e));
  if (rt?.waitUntil) rt.waitUntil(segura); else return segura;
}

// Lee la transacción directamente de la API de Wompi y la aplica al pedido
async function aplicarDesdeWompi(id: string): Promise<{ status: number; cuerpo: unknown }> {
  const amb = await rpc('wompi_ambiente', {});
  if (!amb.ok || typeof amb.datos !== 'string') return { status: 503, cuerpo: { ok: false, error: 'Pagos no configurados' } };
  const base = Deno.env.get('WOMPI_API') // (solo para pruebas; normalmente no existe)
    ?? (amb.datos === 'production' ? 'https://production.wompi.co/v1' : 'https://sandbox.wompi.co/v1');

  let tx: Record<string, unknown> | null = null;
  try {
    const w = await fetch(`${base}/transactions/${encodeURIComponent(id)}`);
    if (w.status === 404) return { status: 404, cuerpo: { ok: false, error: 'Transacción no encontrada' } };
    if (!w.ok) return { status: 502, cuerpo: { ok: false, error: 'Wompi no respondió' } };
    tx = (await w.json())?.data ?? null;
  } catch {
    return { status: 502, cuerpo: { ok: false, error: 'Wompi no respondió' } };
  }
  if (!tx) return { status: 404, cuerpo: { ok: false, error: 'Transacción no encontrada' } };

  const r = await rpc('wompi_aplicar', { p_tx: tx });
  if (!r.ok) {
    console.error('[wompi] Error aplicando transacción:', r.status, r.texto);
    return { status: 500, cuerpo: { ok: false, error: /MONTO_NO_COINCIDE/.test(r.texto) ? 'Monto no coincide' : 'Error interno' } };
  }
  const d = r.datos as { pago?: string; pedido?: number } | null;
  if (d?.pago === 'APPROVED' && d.pedido) await enSegundoPlano(avisarPedidoPagado(d.pedido, amb.datos !== 'production'));
  return { status: 200, cuerpo: r.datos };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return responder({ ok: false, error: 'Método no permitido' }, 405);
  if (!SB_URL || !SB_KEY) return responder({ ok: false, error: 'Función sin configurar' }, 500);

  let cuerpo: Record<string, unknown>;
  try { cuerpo = await req.json(); } catch { return responder({ ok: false, error: 'JSON inválido' }, 400); }

  // ---------- 1) Aviso de Wompi ----------
  // No se confía en lo que dice el aviso: solo se toma el número de transacción y
  // se le pregunta a Wompi directamente cómo quedó. Así, aunque alguien conociera
  // el secreto de eventos, no podría marcar un pedido como pagado sin pagar.
  if (typeof cuerpo.event === 'string') {
    if (cuerpo.event !== 'transaction.updated') return responder({ ok: true, ignorado: cuerpo.event });
    const txAviso = (cuerpo.data as Record<string, Record<string, unknown>> | undefined)?.transaction;
    const idAviso = typeof txAviso?.id === 'string' ? txAviso.id : '';
    if (!/^[\w-]{3,80}$/.test(idAviso)) return responder({ ok: false, error: 'Aviso sin transacción' }, 400);
    const r = await aplicarDesdeWompi(idAviso);
    if (r.status >= 500) console.error('[wompi] No se pudo procesar el aviso:', r.cuerpo);
    // 404 (transacción de otro comercio o inventada) → 200 para que Wompi no reintente
    return responder(r.cuerpo, r.status === 404 ? 200 : r.status);
  }

  // ---------- 2) Verificación al volver de Wompi ----------
  const id = typeof cuerpo.verificar === 'string' ? cuerpo.verificar.trim() : '';
  if (!/^[\w-]{3,80}$/.test(id)) return responder({ ok: false, error: 'Transacción inválida' }, 400);

  const r = await aplicarDesdeWompi(id);
  return responder(r.cuerpo, r.status);
});
