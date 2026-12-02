/* =========================================================
   INSANITY SOCIETY — Cuentas y Lista VIP (panel)
   Configuración de la invitación (contenido -> 'vip'), cuentas de clientes con su
   código de bienvenida, y la Lista VIP (quienes aceptaron recibir promociones).
   ========================================================= */
(() => {
  'use strict';
  const $ = (s, c = document) => c.querySelector(s);
  let core = null;
  let cargado = false;
  let subs = [];
  let codigos = {};   // codigo -> fila de cupones
  let usos = {};      // codigo -> { n, total }
  let cfg = {};
  let mostrarHasta = 100;
  let clientes = [];
  let pedidosCli = {}; // cliente_id -> { n, total }
  let mostrarCli = 50;
  let sinCuentas = false;
  const esPersonal = (c) => /^(VIP|BIEN)-/.test(c || '');

  const dinero = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');
  const numero = (n) => Math.round(Number(n) || 0).toLocaleString('es-CO');
  const soloNumero = (v) => { const d = String(v ?? '').replace(/\D/g, ''); return d ? parseInt(d, 10) : null; };
  const fecha = (t) => new Date(t).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Bogota' });
  const e = (s) => core.esc(s);

  document.addEventListener('admin:listo', () => { core = window.AdminCore; });
  document.addEventListener('admin:seccion', (ev) => { if (ev.detail === 'vip' || ev.detail === 'clientes') cargar(); });
  // Botón "Actualizar" y cambios en vivo (los avisa admin-pedidos.js)
  document.addEventListener('admin:refrescar', (ev) => { if (ev.detail === 'clientes' || ev.detail === 'vip') cargar(); });
  let miId = null;     // la cuenta del administrador que tiene el panel abierto

  async function cargar() {
    core.errorEn('#vipError', '');
    if (!cargado) $('#vipLista').innerHTML = '<p class="admin-cargando">Cargando…</p>';
    const [rc, rs, rcu, rp, rcl, rpc] = await Promise.all([
      core.sb.from('contenido').select('valor').eq('clave', 'vip').maybeSingle(),
      core.sb.from('suscriptores').select('*').order('creado_en', { ascending: false }),
      core.sb.from('cupones').select('codigo, activo, vence, valor, minimo_compra').not('celular_vip', 'is', null),
      core.sb.from('pedidos').select('cupon, total, estado').or('cupon.like.VIP-%,cupon.like.BIEN-%'),
      core.sb.from('clientes').select('*').order('creado_en', { ascending: false }).limit(5000),
      core.sb.from('pedidos').select('cliente_id, total, estado').not('cliente_id', 'is', null).limit(10000)
    ]);
    const err = rs.error || rc.error || rcu.error;
    if (err) {
      const falta = /suscriptores|celular_vip|suscribir_vip/i.test(err.message || '') && /does not exist|schema cache|could not find/i.test(err.message || '');
      core.errorEn('#vipError', falta ? 'Falta activar la Lista VIP: ejecuta supabase/cupones-preventa.sql y luego supabase/lista-vip.sql en Supabase (SQL Editor).' : core.traducir(err));
      $('#vipLista').innerHTML = '';
      return;
    }
    try { miId = (await core.sb.auth.getSession()).data.session?.user?.id || null; } catch { miId = null; }
    cfg = rc.data?.valor || {};
    subs = rs.data || [];
    sinCuentas = !!rcl.error;
    clientes = rcl.data || [];
    pedidosCli = {};
    (rpc.data || []).filter((p) => ['confirmado', 'enviado', 'entregado'].includes(p.estado)).forEach((p) => {
      const u = pedidosCli[p.cliente_id] || (pedidosCli[p.cliente_id] = { n: 0, total: 0 });
      u.n += 1; u.total += Number(p.total) || 0;
    });
    codigos = Object.fromEntries((rcu.data || []).map((c) => [c.codigo, c]));
    usos = {};
    (rp.data || []).filter((p) => p.estado !== 'cancelado' && esPersonal(p.cupon)).forEach((p) => {
      const u = usos[p.cupon] || (usos[p.cupon] = { n: 0, total: 0 });
      u.n += 1; u.total += Number(p.total) || 0;
    });
    cargado = true;
    pintarConfig();
    render();
  }

  // ---------- Configuración ----------
  function pintarConfig() {
    $('#vCfgActivo').checked = !!cfg.activo;
    $('#vCfgTitulo').value = cfg.titulo || '';
    $('#vCfgTexto').value = cfg.texto || '';
    $('#vCfgRegalo').checked = !!cfg.regalo_activo;
    $('#vCfgPct').value = cfg.porcentaje || '';
    $('#vCfgMinimo').value = cfg.minimo_compra ? numero(cfg.minimo_compra) : '';
    $('#vCfgDias').value = cfg.dias_validez || '';
    $('#vCfgPausar').checked = !!cfg.codigos_pausados;
    $('#vCfgGoogle').checked = !!cfg.google_activo;
    avisoConfig();
    $('#vCfgEstado').textContent = '';
  }
  function avisoConfig() {
    const pct = soloNumero($('#vCfgPct').value);
    const regalo = $('#vCfgRegalo').checked;
    const activo = $('#vCfgActivo').checked;
    const min = soloNumero($('#vCfgMinimo').value);
    const dias = soloNumero($('#vCfgDias').value);
    let t;
    if (!regalo) t = `La gente crea su cuenta sin código de descuento.${activo ? '' : ' La invitación está apagada (igual se pide cuenta para comprar).'}`;
    else if (!pct) t = '⚠ Falta el porcentaje: mientras esté vacío NO se entregan códigos (la gente crea su cuenta sin regalo).';
    else t = `Cada cuenta nueva recibe un código personal de ${pct}%${min ? ` para compras desde ${dinero(min)}` : ''}${dias ? `, válido por ${dias} día${dias === 1 ? '' : 's'}` : ', sin vencimiento'}. Un solo uso, solo en su cuenta, y uno por celular en toda la vida.${activo ? '' : ' (La invitación está apagada: no sale la ventanita ni la barra del pie.)'}`;
    $('#vCfgAviso').textContent = t;
    $('#vCfgAviso').classList.toggle('vip-aviso-alerta', activo && regalo && !pct);
  }
  ['#vCfgActivo', '#vCfgRegalo', '#vCfgPausar', '#vCfgGoogle'].forEach((s) => $(s).addEventListener('change', () => { avisoConfig(); $('#vCfgEstado').textContent = 'Cambios sin guardar'; }));
  ['#vCfgPct', '#vCfgDias'].forEach((s) => $(s).addEventListener('input', (ev) => { ev.target.value = ev.target.value.replace(/\D/g, ''); avisoConfig(); $('#vCfgEstado').textContent = 'Cambios sin guardar'; }));
  $('#vCfgMinimo').addEventListener('input', (ev) => { const n = soloNumero(ev.target.value); ev.target.value = n == null ? '' : numero(n); avisoConfig(); $('#vCfgEstado').textContent = 'Cambios sin guardar'; });
  ['#vCfgTitulo', '#vCfgTexto'].forEach((s) => $(s).addEventListener('input', () => { $('#vCfgEstado').textContent = 'Cambios sin guardar'; }));

  $('#vipConfig').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    core.errorEn('#vipError', '');
    const pct = soloNumero($('#vCfgPct').value);
    if (pct != null && (pct < 1 || pct > 90)) { core.errorEn('#vipError', 'El descuento debe estar entre 1% y 90% (o vacío).'); $('#vCfgPct').focus(); return; }
    const valor = {
      activo: $('#vCfgActivo').checked,
      regalo_activo: $('#vCfgRegalo').checked,
      porcentaje: pct || null,
      minimo_compra: soloNumero($('#vCfgMinimo').value) || 0,
      dias_validez: soloNumero($('#vCfgDias').value) || null,
      codigos_pausados: $('#vCfgPausar').checked,
      google_activo: $('#vCfgGoogle').checked,
      titulo: $('#vCfgTitulo').value.trim() || 'Crea tu cuenta',
      texto: $('#vCfgTexto').value.trim() || 'Guarda tus pedidos, síguelos desde cualquier dispositivo y entérate primero de lanzamientos y preventas.'
    };
    const btn = $('#vCfgGuardar'); btn.disabled = true;
    const { error } = await core.sb.from('contenido').upsert({ clave: 'vip', valor });
    btn.disabled = false;
    if (error) { core.errorEn('#vipError', core.traducir(error)); return; }
    cfg = valor;
    $('#vCfgEstado').textContent = 'Guardado ✓';
    core.toast('Configuración guardada');
    render();
  });

  // ---------- Suscriptores ----------
  function estadoCodigo(s) {
    const cod = s.codigo ?? s.codigo_bienvenida;
    if (!cod) return { txt: 'Sin código', cls: '' };
    const c = codigos[cod];
    if (usos[cod]?.n) return { txt: 'Usado', cls: 'vip-est--usado' };
    if (!c || !c.activo) return { txt: 'Desactivado', cls: 'vip-est--off' };
    if (c.vence && new Date(c.vence) <= new Date()) return { txt: 'Vencido', cls: 'vip-est--off' };
    if (cfg.codigos_pausados) return { txt: 'Pausado', cls: 'vip-est--off' };
    return { txt: 'Sin usar', cls: 'vip-est--libre' };
  }
  function filtrados() {
    const q = core.slug($('#vipBuscar').value.trim());
    const qn = $('#vipBuscar').value.replace(/\D/g, '');
    return subs.filter((s) => !q || core.slug([s.nombre, s.correo, s.codigo].join(' ')).includes(q) || (qn && String(s.celular).includes(qn)));
  }
  function render() {
    const entregados = Object.keys(codigos).length;
    const usados = Object.keys(codigos).filter((c) => usos[c]?.n).length;
    const ventas = Object.values(usos).reduce((t, u) => t + u.total, 0);
    const conv = entregados ? Math.round((usados / entregados) * 100) : 0;
    $('#vipConteo').textContent = `${numero(clientes.length)} cuenta${clientes.length === 1 ? '' : 's'} · ${numero(subs.length)} en la Lista VIP`;
    $('#vipResumen').innerHTML = `
      <div class="inv-card"><strong>${numero(clientes.length)}</strong><span>cuentas creadas</span></div>
      <div class="inv-card"><strong>${numero(subs.length)}</strong><span>en la Lista VIP (aceptan promociones)</span></div>
      <div class="inv-card"><strong>${numero(usados)} / ${numero(entregados)}</strong><span>códigos de bienvenida usados${entregados ? ` (${conv}%)` : ''}</span></div>
      <div class="inv-card"><strong>${dinero(ventas)}</strong><span>en pedidos con código de bienvenida</span></div>`;
    renderClientes();
    const lista = filtrados();
    $('#vipLista').innerHTML = lista.length ? lista.slice(0, mostrarHasta).map((s) => {
      const est = estadoCodigo(s);
      return `
      <article class="admin-item vip-item" data-id="${s.id}">
        <div class="vip-avatar" aria-hidden="true">${e((s.nombre || '?').trim().charAt(0).toUpperCase() || '?')}</div>
        <div class="admin-item-info">
          <h3>${e(s.nombre || 'Sin nombre')}</h3>
          <p class="admin-meta"><a href="https://wa.me/57${e(s.celular)}" target="_blank" rel="noopener">${e(s.celular.replace(/(\d{3})(\d{3})(\d{4})/, '$1 $2 $3'))}</a>${s.correo ? ' · ' + e(s.correo) : ''} · ${e(fecha(s.creado_en))}${s.origen ? ' · ' + e(s.origen === 'popup' ? 'ventanita' : s.origen === 'pie' ? 'pie de página' : s.origen === 'cuenta' ? 'al crear su cuenta' : s.origen) : ''}</p>
          ${s.codigo ? `<p class="vip-cod"><code>${e(s.codigo)}</code> <span class="vip-est ${est.cls}">${est.txt}</span>${codigos[s.codigo] ? ` <span class="admin-meta">${codigos[s.codigo].valor}%${codigos[s.codigo].vence ? ' · vence ' + e(fecha(codigos[s.codigo].vence)) : ''}</span>` : ''}</p>` : '<p class="admin-meta">Se inscribió sin regalo</p>'}
        </div>
        <div class="admin-item-acciones">
          <button type="button" class="btn-secundario admin-peligro" data-accion="borrar">Eliminar</button>
        </div>
      </article>`;
    }).join('') : `<p class="admin-cargando">${subs.length ? 'Nadie coincide con la búsqueda.' : 'Aún nadie se ha inscrito. Al crear su cuenta, el cliente puede marcar que quiere recibir promociones.'}</p>`;
    $('#vipMas').classList.toggle('hidden', lista.length <= mostrarHasta);
  }
  // ---------- Cuentas ----------
  function renderClientes() {
    $('#cliConteo').textContent = clientes.length ? `(${numero(clientes.length)})` : '';
    if (sinCuentas) { $('#cliLista').innerHTML = '<p class="admin-cargando">Las cuentas aún no están activas: ejecuta <code>supabase/cuentas.sql</code> en Supabase (SQL Editor).</p>'; $('#cliMas').classList.add('hidden'); return; }
    const q = core.slug($('#cliBuscar').value.trim());
    const qn = $('#cliBuscar').value.replace(/\D/g, '');
    const lista = clientes.filter((c) => !q || core.slug([c.nombre, c.correo, c.codigo_bienvenida].join(' ')).includes(q) || (qn && String(c.celular).includes(qn)));
    $('#cliLista').innerHTML = lista.length ? lista.slice(0, mostrarCli).map((c) => {
      const est = estadoCodigo(c);
      const compras = pedidosCli[c.id];
      return `
      <article class="admin-item vip-item" data-cliente="${e(c.id)}">
        <div class="vip-avatar" aria-hidden="true">${e((c.nombre || '?').trim().charAt(0).toUpperCase() || '?')}</div>
        <div class="admin-item-info">
          <h3>${e(c.nombre)}${c.id === miId ? ' <span class="vip-est vip-est--libre">Tú</span>' : ''}${c.acepta_promos ? ' <span class="vip-est vip-est--libre">Lista VIP</span>' : ''}</h3>
          <p class="admin-meta"><a href="https://wa.me/57${e(c.celular)}" target="_blank" rel="noopener">${e(c.celular.replace(/(\d{3})(\d{3})(\d{4})/, '$1 $2 $3'))}</a>${c.correo ? ' · ' + e(c.correo) : ''} · desde ${e(fecha(c.creado_en))}</p>
          <p class="admin-meta">${compras ? `${compras.n} compra${compras.n === 1 ? '' : 's'} · ${dinero(compras.total)}` : 'Sin compras todavía'}</p>
          ${c.codigo_bienvenida ? `<p class="vip-cod"><code>${e(c.codigo_bienvenida)}</code> <span class="vip-est ${est.cls}">${est.txt}</span></p>` : ''}
        </div>
        <div class="admin-item-acciones">
          ${c.id === miId ? '<p class="admin-hint cli-tuya">Es tu cuenta: edítala desde la tienda, en Mi cuenta → Editar perfil.</p>' : `
          <button type="button" class="btn-secundario" data-cli-accion="celular">Cambiar celular</button>
          <button type="button" class="btn-secundario" data-cli-accion="correo">Cambiar correo</button>
          <button type="button" class="btn-secundario admin-peligro" data-cli-accion="borrar">Borrar cuenta</button>`}
        </div>
      </article>`;
    }).join('') : `<p class="admin-cargando">${clientes.length ? 'Nadie coincide con la búsqueda.' : 'Aún no hay cuentas creadas.'}</p>`;
    $('#cliMas').classList.toggle('hidden', lista.length <= mostrarCli);
  }
  $('#cliBuscar').addEventListener('input', () => { mostrarCli = 50; renderClientes(); });

  // ---------- Cambiar celular / borrar cuenta (solo administradores; lo valida la base de datos) ----------
  const ERRORES_CLI = {
    SIN_PERMISO: 'Tu cuenta no tiene permisos de administrador.',
    CELULAR_INVALIDO: 'Ese celular no es válido: deben ser 10 dígitos y empezar por 3.',
    CELULAR_EN_USO: 'Ese celular ya pertenece a otra cuenta.',
    CLIENTE_NO_EXISTE: 'Esa cuenta ya no existe. Recarga la lista.',
    NO_PUEDES_BORRARTE: 'No puedes borrar tu propia cuenta desde aquí.',
    ES_ADMIN: 'Esa es una cuenta de administrador: no se puede cambiar ni borrar desde el panel.',
    CELULAR_RESERVADO: 'Ese celular lo dejó otra cuenta hace menos de 30 días: todavía está reservado.',
    CORREO_INVALIDO: 'Ese correo no es válido.',
    CORREO_EN_USO: 'Ese correo ya pertenece a otra cuenta.',
    CUENTA_GOOGLE: 'Esa cuenta entra con Google: su correo lo maneja Google y no se puede cambiar aquí.'
  };
  function errorCli(err) {
    const m = err?.message || '';
    if (/admin_cambiar_celular|admin_borrar_cuenta|admin_cambiar_correo/.test(m) && /does not exist|schema cache|could not find/i.test(m)) return 'Falta activar esta función: ejecuta supabase/clientes-admin.sql en Supabase (SQL Editor).';
    const cod = Object.keys(ERRORES_CLI).find((k) => m.includes(k));
    return cod ? ERRORES_CLI[cod] : core.traducir(err);
  }
  $('#cliLista').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-cli-accion]'); if (!btn) return;
    const c = clientes.find((x) => x.id === btn.closest('[data-cliente]').dataset.cliente); if (!c) return;
    core.errorEn('#cliError', '');
    const celBonito = (n) => String(n).replace(/(\d{3})(\d{3})(\d{4})/, '$1 $2 $3');
    if (btn.dataset.cliAccion === 'celular') {
      const nuevo = window.prompt(`Nuevo celular para ${c.nombre} (actual: ${celBonito(c.celular)}).\n10 dígitos, empieza por 3:`, '');
      if (nuevo === null || !nuevo.trim()) return;
      btn.disabled = true;
      const { data, error } = await core.sb.rpc('admin_cambiar_celular', { p_cliente: c.id, p_celular: nuevo });
      btn.disabled = false;
      if (error) { core.errorEn('#cliError', errorCli(error)); return; }
      core.toast(`Celular de ${c.nombre} cambiado a ${celBonito(data.nuevo)}.`);
      cargar();
    } else if (btn.dataset.cliAccion === 'correo') {
      const nuevo = window.prompt(`Nuevo correo para ${c.nombre} (actual: ${c.correo || 'sin correo'}).\n\nHazlo solo si te escribió por WhatsApp desde su número registrado (${celBonito(c.celular)}).`, '');
      if (nuevo === null || !nuevo.trim()) return;
      btn.disabled = true;
      const { data, error } = await core.sb.rpc('admin_cambiar_correo', { p_cliente: c.id, p_correo: nuevo });
      btn.disabled = false;
      if (error) { core.errorEn('#cliError', errorCli(error)); return; }
      core.toast(`Correo de ${c.nombre} cambiado a ${data.nuevo}. Ya puede recuperar su contraseña con ese correo.`);
      cargar();
    } else {
      const escrito = window.prompt(`Vas a BORRAR la cuenta de ${c.nombre} (${c.correo || celBonito(c.celular)}).\n\nSe eliminan su acceso, sus datos y su inscripción en la Lista VIP. Sus pedidos se conservan. No se puede deshacer.\n\nPara confirmar, escribe BORRAR:`, '');
      if (escrito === null) return;
      if (escrito.trim().toUpperCase() !== 'BORRAR') { core.errorEn('#cliError', 'No se borró nada: hay que escribir BORRAR para confirmar.'); return; }
      btn.disabled = true;
      const { error } = await core.sb.rpc('admin_borrar_cuenta', { p_cliente: c.id });
      btn.disabled = false;
      if (error) { core.errorEn('#cliError', errorCli(error)); return; }
      core.toast(`Cuenta de ${c.nombre} borrada.`);
      cargar();
    }
  });
  $('#cliMas').addEventListener('click', () => { mostrarCli += 50; renderClientes(); });
  $('#vipBuscar').addEventListener('input', () => { mostrarHasta = 100; render(); });
  $('#vipMas').addEventListener('click', () => { mostrarHasta += 100; render(); });

  $('#vipLista').addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-accion="borrar"]'); if (!b) return;
    const s = subs.find((x) => String(x.id) === b.closest('[data-id]').dataset.id); if (!s) return;
    // Si tiene cuenta, salir de la Lista VIP solo significa "no más promociones":
    // conserva su cuenta y su código de bienvenida.
    const cuentaDe = clientes.find((c) => c.celular === s.celular);
    const apagarCodigo = !!s.codigo && !cuentaDe;
    if (!confirm(`¿Quitar a ${s.nombre || s.celular} de la Lista VIP?\n\n${cuentaDe
      ? 'Tiene cuenta: deja de recibir promociones, pero conserva su cuenta y su código de bienvenida.'
      : (s.codigo ? `Su código ${s.codigo} quedará desactivado.` : 'Deja de recibir promociones.')}\n\nHazlo, por ejemplo, si pidió darse de baja.`)) return;
    if (apagarCodigo) {
      const r = await core.sb.from('cupones').update({ activo: false }).eq('codigo', s.codigo);
      if (r.error) { core.toast(core.traducir(r.error)); return; }
    }
    if (cuentaDe) {
      const r = await core.sb.from('clientes').update({ acepta_promos: false }).eq('id', cuentaDe.id);
      if (r.error) { core.toast(core.traducir(r.error)); return; }
      cuentaDe.acepta_promos = false;
    }
    const { error } = await core.sb.from('suscriptores').delete().eq('id', s.id);
    if (error) { core.toast(core.traducir(error)); return; }
    subs = subs.filter((x) => x.id !== s.id);
    if (apagarCodigo && codigos[s.codigo]) codigos[s.codigo].activo = false;
    render();
    core.toast('Quitado de la Lista VIP');
  });

  // ---------- Exportar (CSV que abre en Excel) ----------
  $('#vipExportar').addEventListener('click', () => {
    if (!subs.length) { core.toast('Aún no hay suscriptores para descargar.'); return; }
    const celda = (v) => {
      let t = String(v ?? '');
      if (/^[=+\-@]/.test(t)) t = "'" + t; // evita fórmulas al abrir en Excel
      return `"${t.replace(/"/g, '""')}"`;
    };
    const filas = [['Nombre', 'WhatsApp', 'Correo', 'Fecha', 'Origen', 'Código', 'Estado del código']]
      .concat(subs.map((s) => [s.nombre || '', '57' + s.celular, s.correo || '', fecha(s.creado_en), s.origen || '', s.codigo || '', estadoCodigo(s).txt]));
    const csv = '﻿' + filas.map((f) => f.map(celda).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `lista-vip-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
})();
