/* =========================================================
   INSANITY SOCIETY — Panel de administración
   La seguridad real está en la base de datos (supabase/setup.sql):
   aunque alguien abra esta página, sin cuenta de administrador
   no puede crear, editar ni borrar nada.
   ========================================================= */
(() => {
  'use strict';

  const $ = (s, c = document) => c.querySelector(s);
  const $$ = (s, c = document) => Array.from(c.querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const slug = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  const dinero = (n) => (n == null ? 'Por confirmar' : '$' + Number(n).toLocaleString('es-CO'));
  const soloNumero = (v) => { const d = String(v || '').replace(/\D/g, ''); return d ? parseInt(d, 10) : null; };

  const BUCKET = 'productos';
  const TALLAS = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', 'Única'];
  const vistas = ['vistaConfig', 'vistaLogin', 'vistaSinPermiso', 'vistaPanel'];
  const mostrar = (id) => vistas.forEach((v) => $('#' + v).classList.toggle('hidden', v !== id));

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 2800);
  }
  function errorEn(sel, msg) { const e = $(sel); e.textContent = msg || ''; e.classList.toggle('hidden', !msg); }
  const traducir = (err) => {
    const m = (err && (err.message || err.error_description || String(err))) || 'Error desconocido';
    if (/Invalid login credentials/i.test(m)) return 'Correo o contraseña incorrectos.';
    if (/duplicate key|already exists/i.test(m)) return 'Ya existe un producto con ese nombre. Cambia el nombre.';
    if (/row-level security|permission denied/i.test(m)) return 'Tu cuenta no tiene permiso para esta acción.';
    if (/Failed to fetch|NetworkError/i.test(m)) return 'Sin conexión con Supabase. Revisa tu internet y js/config.js.';
    if (/'stock'|stock column|column.*stock/i.test(m) && /does not exist|schema cache|could not find/i.test(m)) return 'Falta activar el inventario: ejecuta supabase/inventario.sql en Supabase (SQL Editor).';
    if (/preventa|usos_por_cliente|usos_maximos/i.test(m) && /does not exist|schema cache|could not find/i.test(m)) return 'Falta activar preventa y límites de cupones: ejecuta supabase/cupones-preventa.sql en Supabase (SQL Editor).';
    if (/nuevo_hasta/i.test(m) && /does not exist|schema cache|could not find/i.test(m)) return 'Falta activar la etiqueta NUEVO: ejecuta supabase/novedades.sql en Supabase (SQL Editor).';
    if (/destacado|oferta_pct|oferta_hasta|cupones|validar_cupon/i.test(m) && /does not exist|schema cache|could not find/i.test(m)) return 'Falta activar las promociones: ejecuta supabase/promos.sql en Supabase (SQL Editor).';
    if (/pedidos|crear_pedido/i.test(m) && /does not exist|schema cache|could not find/i.test(m)) return 'Falta activar los pedidos: ejecuta supabase/pedidos.sql en Supabase (SQL Editor).';
    return m;
  };

  // ---------- Conexión ----------
  const cfg = window.INSANITY_CONFIG || {};
  if (!cfg.supabaseUrl || !cfg.supabaseKey || !window.supabase) { mostrar('vistaConfig'); return; }
  // Misma sesión que la tienda: quien ya entró a su cuenta no tiene que volver a iniciar sesión
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { storageKey: 'insanity-cuenta', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, flowType: 'implicit' }
  });

  // ---------- Sesión ----------
  async function revisarSesion() {
    const { data: { session } } = await sb.auth.getSession();
    const user = session?.user;
    $('#usuarioActual').classList.toggle('hidden', !user);
    $('#btnSalir').classList.toggle('hidden', !user);
    if (!user) { mostrar('vistaLogin'); return; }
    $('#usuarioActual').textContent = user.email;
    const { data, error } = await sb.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
    if (error || !data) { mostrar('vistaSinPermiso'); return; }
    mostrar('vistaPanel');
    cargarProductos();
    document.dispatchEvent(new CustomEvent('admin:listo'));
  }

  $('#formLogin').addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEn('#loginError', '');
    const btn = e.submitter || $('#formLogin button');
    btn.disabled = true; btn.textContent = 'Entrando…';
    const { error } = await sb.auth.signInWithPassword({ email: $('#loginEmail').value.trim(), password: $('#loginPass').value });
    btn.disabled = false; btn.textContent = 'Entrar';
    if (error) { errorEn('#loginError', traducir(error)); return; }
    $('#loginPass').value = '';
    revisarSesion();
  });
  $('#btnSalir').addEventListener('click', async () => {
    const { error } = await sb.auth.signOut();
    // Sin conexión: borrar igualmente la sesión guardada en este dispositivo
    if (error) { try { Object.keys(localStorage).filter((k) => k.startsWith('sb-') || k.startsWith('insanity-cuenta')).forEach((k) => localStorage.removeItem(k)); } catch { /* */ } location.reload(); return; }
    productos = [];
    revisarSesion();
  });

  // ---------- Lista ----------
  let productos = [];
  async function cargarProductos() {
    errorEn('#panelError', '');
    $('#listaProductos').innerHTML = '<p class="admin-cargando">Cargando productos…</p>';
    const { data, error } = await sb.from('productos').select('*').order('orden').order('nombre');
    if (error) { errorEn('#panelError', traducir(error)); $('#listaProductos').innerHTML = ''; return; }
    productos = data || [];
    if (!$('#subInventario')?.classList.contains('hidden')) setTimeout(renderInventario);
    $('#listaColecciones').innerHTML = [...new Set(productos.map((p) => p.coleccion))].map((c) => `<option value="${esc(c)}">`).join('');
    renderLista();
  }

  // Colores de un producto incluyendo los de materiales con colores propios
  const coloresDe = (p) => [...new Set([...(p.colores || []), ...(p.variantes || []).flatMap((v) => (Array.isArray(v.colores) ? v.colores : []))])];
  // ---------- Descargar Excel con todos los productos ----------
  // La librería (SheetJS) se carga solo al pulsar el botón, para no hacer más lento el panel
  let cargaXlsx = null;
  const cargarXlsx = () => cargaXlsx || (cargaXlsx = new Promise((ok, mal) => {
    if (window.XLSX) return ok(window.XLSX);
    const sc = document.createElement('script');
    sc.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
    sc.onload = () => (window.XLSX ? ok(window.XLSX) : mal(new Error('No cargó la librería de Excel')));
    sc.onerror = () => { cargaXlsx = null; mal(new Error('No se pudo descargar la librería de Excel. Revisa tu conexión.')); };
    document.head.appendChild(sc);
  }));
  const nombreCategoria = (c) => $(`#pCategoria option[value="${CSS.escape(c || '')}"]`)?.textContent || c || '';
  const fechaTxt = (f) => (f ? new Date(f).toLocaleDateString('es-CO') : '');
  const siNo = (b) => (b ? 'Sí' : 'No');
  function filasExcel() {
    const hoy = new Date();
    const productosFilas = [], inventario = [];
    const lista = [...productos].sort((a, b) => (a.orden || 0) - (b.orden || 0) || String(a.nombre).localeCompare(b.nombre));
    lista.forEach((p) => {
      const pct = Number(p.oferta_pct) || 0;
      const ofertaVigente = pct > 0 && (!p.oferta_hasta || new Date(p.oferta_hasta) > hoy) ? pct : 0;
      const materiales = p.variantes?.length ? p.variantes : [null];
      materiales.forEach((v) => {
        const precio = v ? v.precio : p.precio;
        const colores = v && Array.isArray(v.colores) && v.colores.length ? v.colores : (p.colores || []);
        productosFilas.push({
          'Producto': p.nombre,
          'Colección': p.coleccion || '',
          'Categoría': nombreCategoria(p.categoria),
          'Material': v ? v.nombre : (p.material || ''),
          'Precio': precio ?? 'Por confirmar',
          'Oferta %': ofertaVigente || '',
          'Precio con oferta': ofertaVigente && precio != null ? Math.round(precio * (1 - ofertaVigente / 100) / 100) * 100 : '',
          'Oferta hasta': ofertaVigente ? fechaTxt(p.oferta_hasta) : '',
          'Colores': colores.join(', '),
          'N.º colores': colores.length,
          'Tallas': (p.tallas || []).join(', '),
          'Unidades': p.stock ? colores.reduce((s, c) => s + (p.tallas || []).reduce((x, t) => x + (parseInt(p.stock[`${c}|${t}`], 10) || 0), 0), 0) : 'Sin control',
          'Visible': siNo(p.activo),
          'Destacado': siNo(p.destacado),
          'Preventa': siNo(p.preventa),
          'Orden': p.orden ?? '',
          'ID': p.id
        });
      });
      if (p.stock) coloresDe(p).forEach((c) => (p.tallas || []).forEach((t) => {
        inventario.push({ 'Producto': p.nombre, 'Colección': p.coleccion || '', 'Color': c, 'Talla': t, 'Unidades': parseInt(p.stock[`${c}|${t}`], 10) || 0 });
      }));
    });
    return { productosFilas, inventario };
  }
  function hoja(XLSX, filas, anchoMax = 60) {
    const ws = XLSX.utils.json_to_sheet(filas);
    const cols = Object.keys(filas[0] || {});
    ws['!cols'] = cols.map((k) => ({ wch: Math.min(anchoMax, Math.max(k.length, ...filas.map((f) => String(f[k] ?? '').length)) + 2) }));
    if (filas.length) ws['!autofilter'] = { ref: ws['!ref'] };
    // Precios con formato de pesos ($90.000)
    cols.forEach((k, ci) => { if (!k.startsWith('Precio')) return; filas.forEach((_, ri) => { const c = ws[XLSX.utils.encode_cell({ r: ri + 1, c: ci })]; if (c && c.t === 'n') c.z = '"$"#,##0'; }); });
    return ws;
  }
  $('#btnExcel')?.addEventListener('click', async () => {
    const btn = $('#btnExcel');
    if (!productos.length) { toast('Todavía no hay productos cargados.'); return; }
    btn.disabled = true; const txt = btn.textContent; btn.textContent = 'Preparando…';
    try {
      const XLSX = await cargarXlsx();
      const { productosFilas, inventario } = filasExcel();
      const libro = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(libro, hoja(XLSX, productosFilas), 'Productos');
      if (inventario.length) XLSX.utils.book_append_sheet(libro, hoja(XLSX, inventario), 'Inventario');
      const d = new Date(), dos = (n) => String(n).padStart(2, '0');
      XLSX.writeFile(libro, `Productos Insanity Society ${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}.xlsx`);
      toast(`Excel descargado: ${productos.length} producto${productos.length === 1 ? '' : 's'}.`);
    } catch (err) {
      errorEn('#panelError', 'No se pudo crear el Excel: ' + traducir(err));
    } finally { btn.disabled = false; btn.textContent = txt; }
  });

  // Estado del inventario de un producto
  function estadoStock(p) {
    if (!p.stock || typeof p.stock !== 'object') return 'sin-control';
    const vals = coloresDe(p).flatMap((c) => p.tallas.map((t) => parseInt(p.stock[`${c}|${t}`], 10) || 0));
    const total = vals.reduce((s, n) => s + n, 0);
    if (!total) return 'agotado';
    return vals.some((n) => n > 0 && n <= 3) || vals.some((n) => n === 0) ? 'bajo' : 'ok';
  }
  const unidades = (p) => (p.stock ? coloresDe(p).reduce((s, c) => s + p.tallas.reduce((x, t) => x + (parseInt(p.stock[`${c}|${t}`], 10) || 0), 0), 0) : null);
  function badgeStock(p) {
    const e = estadoStock(p);
    if (e === 'sin-control') return '';
    if (e === 'agotado') return '<span class="admin-badge admin-badge--agotado">Agotado</span>';
    return `<span class="admin-badge ${e === 'bajo' ? 'admin-badge--bajo' : 'admin-badge--stock'}">${unidades(p)} und.${e === 'bajo' ? ' · revisar' : ''}</span>`;
  }
  const nuevoVigente = (p) => !!p.nuevo_hasta && new Date(p.nuevo_hasta) > new Date();
  const ofertaVigente = (p) => Number(p.oferta_pct) > 0 && (!p.oferta_hasta || new Date(p.oferta_hasta) > new Date());
  const fechaCorta = (f) => new Date(f).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' });
  // Fecha (YYYY-MM-DD) <-> fin de ese día en hora de Colombia
  const aFinDeDia = (d) => (d ? `${d}T23:59:59-05:00` : null);
  const en30Dias = () => aFechaInput(new Date(Date.now() + 30 * 864e5).toISOString());
  const aFechaInput = (iso) => { if (!iso) return ''; const d = new Date(new Date(iso).getTime() - 5 * 3600 * 1000); return d.toISOString().slice(0, 10); };
  const primeraFoto = (p) => { const g = [p.imagenes, ...(p.variantes || []).map((v) => v.imagenes)].find((x) => x && Object.keys(x).length); const i = g && (g[p.colores?.[0]] || Object.values(g)[0]); return i?.frente || i?.espalda || null; };

  function renderLista() {
    const q = slug($('#buscar').value);
    const estado = $('#filtroEstado').value;
    const lista = productos.filter((p) =>
      (!q || slug(p.nombre + ' ' + p.coleccion).includes(q)) &&
      (estado === 'todos' || (estado === 'activos' && p.activo) || (estado === 'ocultos' && !p.activo) ||
       (estado === 'destacados' && p.destacado) || (estado === 'ofertas' && ofertaVigente(p)) || (estado === 'preventa' && p.preventa) ||
       (estado === 'agotados' && estadoStock(p) === 'agotado') || (estado === 'bajo' && estadoStock(p) === 'bajo')));
    $('#conteo').textContent = `${lista.length} de ${productos.length}`;
    $('#listaProductos').innerHTML = lista.length ? lista.map((p) => {
      const foto = primeraFoto(p);
      const precio = p.variantes?.length ? p.variantes.map((v) => dinero(v.precio)).join(' / ') : dinero(p.precio);
      return `
      <article class="admin-item ${p.activo ? '' : 'is-oculto'}" data-id="${esc(p.id)}">
        <div class="admin-thumb">${foto ? `<img src="${esc(foto)}" alt="" loading="lazy" />` : `<span>${esc(p.coleccion)}</span>`}</div>
        <div class="admin-item-info">
          <p class="producto-col">${esc(p.coleccion)}</p>
          <h3>${esc(p.nombre)}</h3>
          ${p.destacado || p.oferta_pct || p.stock || p.preventa || nuevoVigente(p) ? `<p class="admin-badges">${nuevoVigente(p) ? `<span class="admin-badge admin-badge--nuevo">🆕 Nuevo hasta ${esc(fechaCorta(p.nuevo_hasta))}</span>` : ''}${p.preventa ? `<span class="admin-badge admin-badge--preventa${p.preventa_hasta && new Date(p.preventa_hasta) < new Date() ? ' is-vencida' : ''}">⏳ Preventa${p.preventa_hasta ? ' hasta ' + esc(fechaCorta(p.preventa_hasta)) : ''}</span>` : ''}${badgeStock(p)}${p.destacado ? '<span class="admin-badge">★ Destacado</span>' : ''}${p.oferta_pct ? `<span class="admin-badge admin-badge--oferta${ofertaVigente(p) ? '' : ' is-vencida'}">-${p.oferta_pct}%${p.oferta_hasta ? ' hasta ' + esc(fechaCorta(p.oferta_hasta)) : ''}${ofertaVigente(p) ? '' : ' (vencida)'}</span>` : ''}</p>` : ''}
          <p class="admin-meta">${esc(precio)} · ${esc(coloresDe(p).join(', '))} · ${esc(p.tallas.join(' '))}</p>
        </div>
        <div class="admin-item-acciones">
          <label class="admin-switch" title="Visible en la tienda">
            <input type="checkbox" data-accion="activo" ${p.activo ? 'checked' : ''} />
            <span>${p.activo ? 'Visible' : 'Oculto'}</span>
          </label>
          <button type="button" class="btn-secundario" data-accion="editar">Editar</button>
        </div>
      </article>`;
    }).join('') : '<p class="admin-cargando">No hay productos con ese filtro.</p>';
  }
  $('#buscar').addEventListener('input', renderLista);
  $('#filtroEstado').addEventListener('change', renderLista);

  $('#listaProductos').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-accion="editar"]');
    if (btn) abrirEditor(productos.find((p) => p.id === btn.closest('.admin-item').dataset.id));
  });
  $('#listaProductos').addEventListener('change', async (e) => {
    if (e.target.dataset.accion !== 'activo') return;
    const id = e.target.closest('.admin-item').dataset.id;
    const activo = e.target.checked;
    const { error } = await sb.from('productos').update({ activo }).eq('id', id);
    if (error) { toast(traducir(error)); e.target.checked = !activo; return; }
    productos.find((p) => p.id === id).activo = activo;
    renderLista();
    toast(activo ? 'Producto visible en la tienda' : 'Producto oculto');
  });

  // ---------- Editor ----------
  let editando = null;          // producto original (null = nuevo)
  let estado = null;            // copia de trabajo: colores, tallas, variantes, imagenes
  const modal = $('#editorModal');

  function abrirEditor(p) {
    editando = p || null;
    estado = {
      colores: [...(p?.colores || ['Negro'])],
      tallas: [...(p?.tallas || ['S', 'M', 'L', 'XL'])],
      variantes: JSON.parse(JSON.stringify(p?.variantes || [])),
      imagenes: JSON.parse(JSON.stringify(p?.imagenes || {})),
      stock: p?.stock && typeof p.stock === 'object' ? { ...p.stock } : null
    };
    if (algunPropio() && estado.colores.length) {
      const suma = [...new Set(estado.variantes.filter(conPropios).flatMap((v) => v.colores))];
      if (estado.colores.length === suma.length && estado.colores.every((c, i) => c === suma[i]) && !Object.keys(estado.imagenes).length) estado.colores = [];
    }
    $('#editorTitulo').textContent = p ? 'Editar producto' : 'Nuevo producto';
    $('#pNombre').value = p?.nombre || '';
    $('#pColeccion').value = p?.coleccion || '';
    $('#pCategoria').value = p?.categoria || 'camiseta';
    $('#pMaterial').value = p?.material || '';
    $('#pPrecio').value = p?.precio != null ? Number(p.precio).toLocaleString('es-CO') : '';
    $('#pOrden').value = p?.orden ?? (Math.max(0, ...productos.map((x) => x.orden || 0)) + 10);
    $('#pActivo').checked = p ? p.activo : true;
    $('#pDestacado').checked = !!p?.destacado;
    $('#pNuevo').checked = !!p && nuevoVigente(p);
    $('#pNuevoHasta').value = p && nuevoVigente(p) ? aFechaInput(p.nuevo_hasta) : '';
    $('#pNuevoCampos').classList.toggle('hidden', !$('#pNuevo').checked);
    $('#pOfertaPct').value = p?.oferta_pct || '';
    $('#pOfertaHasta').value = aFechaInput(p?.oferta_hasta);
    $('#pPreventa').checked = !!p?.preventa;
    $('#pPreventaHasta').value = aFechaInput(p?.preventa_hasta);
    $('#pPreventaEntrega').value = p?.preventa_entrega || '';
    mostrarCamposPreventa();
    actualizarVistaOferta();
    $('#btnBorrar').classList.toggle('hidden', !p);
    errorEn('#editorError', '');
    actualizarId();
    $('#pControlStock').checked = !!estado.stock;
    renderTallas(); renderColores(); renderVariantes(); renderImagenes(); renderStock();
    modal.classList.remove('hidden');
    document.body.classList.add('no-scroll');
    $('#pNombre').focus();
  }
  function actualizarVistaOferta() {
    const pct = parseInt($('#pOfertaPct').value, 10) || 0;
    const base = estado.variantes.length ? Math.min(...estado.variantes.filter((v) => v.precio != null).map((v) => v.precio)) : soloNumero($('#pPrecio').value);
    const el = $('#pOfertaVista');
    if (!pct) { el.textContent = 'Sin oferta.'; return; }
    if (pct > 90) { el.textContent = 'Máximo 90%.'; return; }
    el.textContent = base && isFinite(base) ? `Precio con oferta: ${dinero(Math.round(base * (1 - pct / 100) / 100) * 100)}${estado.variantes.length ? ' (variante más barata)' : ''} en lugar de ${dinero(base)}.` : `${pct}% de descuento.`;
  }
  function mostrarCamposPreventa() {
    const on = $('#pPreventa').checked;
    $('#pPreventaCampos').classList.toggle('hidden', !on);
    $('#pPreventaAyuda').classList.toggle('hidden', !on);
  }
  $('#pPreventa').addEventListener('change', mostrarCamposPreventa);
  ['#pOfertaPct', '#pPrecio'].forEach((s) => $(s).addEventListener('input', actualizarVistaOferta));
  $('#pOfertaPct').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 2); });

  function cerrarEditor() { modal.classList.add('hidden'); document.body.classList.remove('no-scroll'); editando = null; }
  $('#btnNuevo').addEventListener('click', () => abrirEditor(null));
  $('#cerrarEditor').addEventListener('click', cerrarEditor);
  $('#btnCancelar').addEventListener('click', cerrarEditor);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.classList.contains('hidden')) cerrarEditor(); });

  const idActual = () => editando ? editando.id : slug($('#pNombre').value);
  function actualizarId() { $('#pIdTxt').textContent = idActual() || '—'; }
  $('#pNombre').addEventListener('input', actualizarId);
  $('#pPrecio').addEventListener('input', (e) => { const n = soloNumero(e.target.value); e.target.value = n == null ? '' : n.toLocaleString('es-CO'); });

  // Tallas
  function renderTallas() {
    const todas = [...new Set([...TALLAS, ...estado.tallas])];
    $('#pTallas').innerHTML = todas.map((t) => `
      <label class="chip chip--talla"><input type="checkbox" value="${esc(t)}" ${estado.tallas.includes(t) ? 'checked' : ''} /><span>${esc(t)}</span></label>`).join('');
  }
  $('#pTallas').addEventListener('change', () => {
    const marcadas = $$('#pTallas input:checked').map((i) => i.value);
    const orden = [...new Set([...TALLAS, ...estado.tallas])];
    estado.tallas = orden.filter((t) => marcadas.includes(t));
    renderStock();
  });

  // Inventario: tabla colores × tallas
  const claveStock = (c, t) => `${c}|${t}`;
  function totalStock(stock) { return Object.values(stock || {}).reduce((s, n) => s + (parseInt(n, 10) || 0), 0); }
  function renderStock() {
    const cont = $('#pStock');
    const activo = $('#pControlStock').checked;
    $('#pStockHerramientas').classList.toggle('hidden', !activo);
    if (!activo) { cont.innerHTML = '<p class="admin-hint">Sin control de inventario: el producto se vende sin límite (ideal para prendas bajo pedido).</p>'; return; }
    estado.stock = estado.stock || {};
    const { tallas } = estado;
    const colores = coloresEnUso();
    if (!colores.length || !tallas.length) { cont.innerHTML = '<p class="admin-hint">Agrega colores y tallas para cargar unidades.</p>'; return; }
    const v = (c, t) => parseInt(estado.stock[claveStock(c, t)], 10) || 0;
    cont.innerHTML = `
      <div class="stock-tabla-wrap">
        <table class="stock-tabla">
          <thead><tr><th>Color \ Talla</th>${tallas.map((t) => `<th>${esc(t)}</th>`).join('')}<th>Total</th></tr></thead>
          <tbody>${colores.map((c) => `
            <tr><th>${esc(c)}</th>${tallas.map((t) => `<td><input type="number" min="0" max="9999" inputmode="numeric" data-c="${esc(c)}" data-t="${esc(t)}" value="${v(c, t)}" class="${v(c, t) === 0 ? 'is-cero' : v(c, t) <= 3 ? 'is-bajo' : ''}" aria-label="${esc(c)} talla ${esc(t)}" /></td>`).join('')}
              <td class="stock-total-fila">${tallas.reduce((s, t) => s + v(c, t), 0)}</td></tr>`).join('')}
          </tbody>
          <tfoot><tr><th>Total</th>${tallas.map((t) => `<td>${colores.reduce((s, c) => s + v(c, t), 0)}</td>`).join('')}<td class="stock-gran-total">${colores.reduce((s, c) => s + tallas.reduce((x, t) => x + v(c, t), 0), 0)}</td></tr></tfoot>
        </table>
      </div>`;
  }
  $('#pControlStock').addEventListener('change', () => { if (!$('#pControlStock').checked) estado.stock = null; renderStock(); });
  $('#pStock').addEventListener('input', (e) => {
    const i = e.target; if (!i.dataset.c) return;
    const n = Math.max(0, Math.min(9999, parseInt(i.value, 10) || 0));
    estado.stock[claveStock(i.dataset.c, i.dataset.t)] = n;
  });
  $('#pStock').addEventListener('change', (e) => { if (e.target.dataset.c) { const pos = [e.target.dataset.c, e.target.dataset.t]; renderStock(); $(`#pStock input[data-c="${CSS.escape(pos[0])}"][data-t="${CSS.escape(pos[1])}"]`)?.focus(); } });
  $('#btnStockLlenar').addEventListener('click', () => {
    const n = Math.max(0, parseInt($('#pStockValor').value, 10) || 0);
    coloresEnUso().forEach((c) => estado.tallas.forEach((t) => { estado.stock[claveStock(c, t)] = n; }));
    renderStock();
  });
  $('#btnStockVaciar').addEventListener('click', () => {
    if (!window.confirm('¿Poner todas las unidades en 0? (marca el producto como agotado)')) return;
    coloresEnUso().forEach((c) => estado.tallas.forEach((t) => { estado.stock[claveStock(c, t)] = 0; }));
    renderStock();
  });

  // ---------- Colores, materiales y fotos ----------
  // "ámbito": 'g' = colores/fotos generales del producto; un número = material (variante) con colores y fotos propios
  const propios = (v) => Array.isArray(v?.colores);
  const ambito = (a) => (a === 'g' ? estado : estado.variantes[+a]);
  // Todos los colores en uso (generales + los de cada material): inventario y validaciones
  const coloresEnUso = () => [...new Set([...estado.colores, ...estado.variantes.flatMap((v) => (propios(v) ? v.colores : []))])];
  // Si todos los materiales tienen colores propios, los generales no hacen falta
  const todosPropios = () => estado.variantes.length > 0 && estado.variantes.every(propios);
  // Basta con que un material tenga colores propios: los que no tengan usan los de ese material
  const conPropios = (v) => propios(v) && v.colores.length > 0;
  const algunPropio = () => estado.variantes.some(conPropios);
  const normColor = (v) => { const s = v.trim().replace(/\s+/g, ' '); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; };

  function chipsColoresHtml(a) {
    const { colores } = ambito(a);
    if (!colores.length) return '<small class="admin-hint">Agrega al menos un color.</small>';
    return colores.map((c, i) => `
      <span class="admin-tag admin-tag--color" data-a="${a}" data-i="${i}">
        <button type="button" class="tag-mover" data-accion="izq" ${i === 0 ? 'disabled' : ''} aria-label="Mover ${esc(c)} a la izquierda" title="Mover antes">◀</button>
        <button type="button" class="tag-nombre" data-accion="renombrar" title="Toca para cambiar el nombre">${esc(c)}${i === 0 ? ' <small>(principal)</small>' : ''}</button>
        <button type="button" class="tag-mover" data-accion="der" ${i === colores.length - 1 ? 'disabled' : ''} aria-label="Mover ${esc(c)} a la derecha" title="Mover después">▶</button>
        <button type="button" data-accion="quitar" aria-label="Quitar ${esc(c)}" title="Quitar">✕</button>
      </span>`).join('');
  }
  function imagenesHtml(a) {
    const obj = ambito(a);
    const pre = a === 'g' ? '' : `${obj.nombre || 'material'} · `;
    return obj.colores.map((c) => `
      <div class="admin-img-color">
        <p>${esc(pre + c)}</p>
        <div class="admin-img-slots">
          ${['frente', 'espalda'].map((vista) => {
            const url = obj.imagenes?.[c]?.[vista];
            return `
            <div class="admin-slot" data-a="${a}" data-color="${esc(c)}" data-vista="${vista}">
              <div class="admin-slot-img">${url ? `<img src="${esc(url)}" alt="${esc(c)} ${vista}" />` : `<span>${vista === 'frente' ? 'Frente' : 'Espalda'}</span>`}</div>
              <label class="btn-secundario admin-subir">${url ? 'Cambiar' : 'Subir'}<input type="file" accept="image/*" hidden /></label>
              ${url ? '<button type="button" class="admin-quitar-foto">Quitar</button>' : ''}
            </div>`;
          }).join('')}
        </div>
      </div>`).join('') || '<small class="admin-hint">Agrega colores para subir sus fotos.</small>';
  }
  const avisoPropios = () => `<small class="admin-hint">${todosPropios()
    ? 'Todos los materiales tienen sus propios colores y fotos (abajo, en Variantes de material), así que aquí no hace falta ninguno.'
    : 'Sin colores generales: los materiales sin colores propios muestran los colores y fotos de los que sí los tienen. Si quieres, agrega aquí colores generales.'}</small>`;
  function renderColores() { $('#pColores').innerHTML = !estado.colores.length && algunPropio() ? avisoPropios() : chipsColoresHtml('g'); }
  function renderImagenes() { $('#pImagenes').innerHTML = !estado.colores.length && algunPropio() ? avisoPropios() : imagenesHtml('g'); }
  // Vuelve a pintar el ámbito tocado (y el inventario, que usa todos los colores)
  function repintar(a) {
    if (a === 'g') { renderColores(); renderImagenes(); } else renderVariantes();
    renderStock();
  }

  function agregarColorEn(a, texto) {
    const nombre = normColor(texto);
    if (!nombre) return false;
    const obj = ambito(a);
    if (obj.colores.some((c) => slug(c) === slug(nombre))) { toast(`«${nombre}» ya está en la lista.`); return false; }
    obj.colores.push(nombre);
    repintar(a);
    return true;
  }
  function agregarColor() { if (agregarColorEn('g', $('#pColorNuevo').value)) $('#pColorNuevo').value = ''; }
  $('#btnAgregarColor').addEventListener('click', agregarColor);
  $('#pColorNuevo').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); agregarColor(); } });

  // Renombrar un color sin perder sus fotos ni sus unidades de inventario
  function renombrarColor(a, i, texto) {
    const obj = ambito(a);
    const viejo = obj.colores[i];
    const nuevo = normColor(texto);
    if (!nuevo || nuevo === viejo) return true;
    if (obj.colores.some((c, j) => j !== i && slug(c) === slug(nuevo))) { toast(`«${nuevo}» ya está en la lista.`); return false; }
    obj.colores[i] = nuevo;
    if (obj.imagenes?.[viejo]) { obj.imagenes[nuevo] = obj.imagenes[viejo]; delete obj.imagenes[viejo]; }
    if (estado.stock) {
      const sigueEnUso = coloresEnUso().includes(viejo);
      Object.keys(estado.stock).forEach((k) => {
        const [c, t] = k.split('|');
        if (c !== viejo) return;
        const nk = claveStock(nuevo, t);
        if (!(nk in estado.stock)) estado.stock[nk] = estado.stock[k];
        if (!sigueEnUso) delete estado.stock[k];
      });
    }
    return true;
  }
  function editarNombre(tag) {
    const a = tag.dataset.a, i = +tag.dataset.i;
    const actual = ambito(a).colores[i];
    const input = document.createElement('input');
    input.type = 'text'; input.value = actual; input.className = 'tag-input'; input.maxLength = 40;
    input.setAttribute('aria-label', `Nuevo nombre para ${actual}`);
    tag.replaceChildren(input);
    input.focus(); input.select();
    let hecho = false;
    const terminar = (guardar) => {
      if (hecho) return; hecho = true;
      if (guardar && !renombrarColor(a, i, input.value)) { hecho = false; input.focus(); return; }
      repintar(a);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); terminar(true); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); terminar(false); }
    });
    input.addEventListener('blur', () => terminar(true));
  }
  function accionColor(e) {
    const b = e.target.closest('.admin-tag--color button[data-accion]');
    if (!b) return false;
    const tag = b.closest('.admin-tag--color');
    const a = tag.dataset.a, i = +tag.dataset.i, obj = ambito(a);
    const acc = b.dataset.accion;
    if (acc === 'renombrar') { editarNombre(tag); return true; }
    if (acc === 'izq' || acc === 'der') {
      const j = acc === 'izq' ? i - 1 : i + 1;
      if (j < 0 || j >= obj.colores.length) return true;
      [obj.colores[i], obj.colores[j]] = [obj.colores[j], obj.colores[i]];
      repintar(a);
      tag.parentElement && $(`.admin-tag--color[data-a="${a}"][data-i="${j}"] [data-accion="${acc}"]:not([disabled])`)?.focus();
      return true;
    }
    if (acc === 'quitar') {
      const c = obj.colores[i];
      if (obj.imagenes?.[c] && Object.keys(obj.imagenes[c]).length && !window.confirm(`«${c}» tiene fotos subidas. ¿Quitarlo de todas formas?`)) return true;
      obj.colores.splice(i, 1);
      if (obj.imagenes) delete obj.imagenes[c];
      repintar(a);
    }
    return true;
  }
  $('#pColores').addEventListener('click', accionColor);

  // Variantes de material (cada una con su precio y, si se quiere, sus propios colores y fotos)
  function renderVariantes() {
    const conVar = estado.variantes.length > 0;
    $('#pPrecio').disabled = conVar;
    $('#pPrecio').placeholder = conVar ? 'Se usa el precio de cada variante' : 'Vacío = precio por confirmar';
    $('#pVariantes').innerHTML = estado.variantes.map((v, i) => `
      <div class="admin-variante-bloque${propios(v) ? ' is-propia' : ''}" data-i="${i}">
        <div class="admin-variante" data-i="${i}">
          <input type="text" data-campo="nombre" value="${esc(v.nombre)}" placeholder="Ej: Burda" aria-label="Nombre de la variante" />
          <input type="text" data-campo="precio" inputmode="numeric" value="${v.precio != null ? Number(v.precio).toLocaleString('es-CO') : ''}" placeholder="Precio" aria-label="Precio de la variante" />
          <button type="button" class="icon-btn" data-quitar="${i}" aria-label="Quitar variante">✕</button>
        </div>
        ${estado.colores.length ? `<button type="button" class="btn-secundario admin-pasar" data-pasar="${i}">⇩ Pasar colores y fotos generales a ${esc(v.nombre || 'este material')}</button>` : ''}
        <label class="check-row admin-check admin-variante-propia">
          <input type="checkbox" data-propia="${i}" ${propios(v) ? 'checked' : ''} />
          <span>Colores y fotos propios para este material <small class="admin-hint">(si se ve distinto o tiene otros colores)</small></span>
        </label>
        ${propios(v) ? `
          <div class="admin-variante-extra">
            <p class="admin-sub">Colores de ${esc(v.nombre || 'este material')}</p>
            <div class="admin-tags" data-tags="${i}">${chipsColoresHtml(i)}</div>
            <div class="admin-inline">
              <input type="text" data-nuevo-color="${i}" placeholder="Ej: Verde militar" aria-label="Nuevo color para ${esc(v.nombre || 'este material')}" />
              <button type="button" class="btn-secundario" data-agregar-color="${i}">Agregar</button>
            </div>
            <p class="admin-sub">Fotos de ${esc(v.nombre || 'este material')}</p>
            <div class="admin-imagenes">${imagenesHtml(i)}</div>
          </div>` : ''}
      </div>`).join('');
  }
  $('#btnAgregarVariante').addEventListener('click', () => { estado.variantes.push({ nombre: '', precio: null }); renderVariantes(); $$('#pVariantes input[data-campo=nombre]').pop()?.focus(); });
  $('#pVariantes').addEventListener('input', (e) => {
    const row = e.target.closest('.admin-variante'); if (!row || !e.target.dataset.campo) return;
    const v = estado.variantes[+row.dataset.i];
    if (e.target.dataset.campo === 'nombre') v.nombre = e.target.value;
    else { v.precio = soloNumero(e.target.value); e.target.value = v.precio == null ? '' : v.precio.toLocaleString('es-CO'); }
  });
  $('#pVariantes').addEventListener('change', (e) => {
    if (e.target.dataset.propia != null) {
      const v = estado.variantes[+e.target.dataset.propia];
      if (e.target.checked) {
        // Arranca con los colores y fotos generales (luego se quitan/agregan los que apliquen)
        v.colores = [...estado.colores];
        v.imagenes = { ...JSON.parse(JSON.stringify(estado.imagenes || {})), ...(v.imagenes || {}) };
      } else {
        const fotos = Object.values(v.imagenes || {}).some((x) => Object.keys(x).length);
        if (fotos && !window.confirm(`Se quitarán los colores y fotos propios de «${v.nombre || 'este material'}». ¿Continuar?`)) { e.target.checked = true; return; }
        delete v.colores; delete v.imagenes;
      }
      renderVariantes(); renderColores(); renderImagenes(); renderStock();
      return;
    }
    if (e.target.type === 'file') subirFoto(e);
  });
  $('#pVariantes').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.dataset.nuevoColor != null) {
      e.preventDefault();
      const i = e.target.dataset.nuevoColor;
      if (agregarColorEn(i, e.target.value)) $(`#pVariantes [data-nuevo-color="${i}"]`)?.focus();
    }
  });
  // Pasa los colores y fotos generales a un material (sin borrar lo que ese material ya tenga)
  function pasarGenerales(i) {
    const v = estado.variantes[i];
    v.colores = [...new Set([...(propios(v) ? v.colores : []), ...estado.colores])];
    v.imagenes = v.imagenes || {};
    let fotos = 0;
    estado.colores.forEach((c) => {
      const g = estado.imagenes[c];
      if (!g) return;
      const antes = Object.keys(v.imagenes[c] || {}).length;
      v.imagenes[c] = { ...g, ...(v.imagenes[c] || {}) };
      fotos += Object.keys(v.imagenes[c]).length - antes;
    });
    toast(`Listo: ${estado.colores.length} color${estado.colores.length === 1 ? '' : 'es'} y ${fotos} foto${fotos === 1 ? '' : 's'} pasados a ${v.nombre || 'este material'}. Recuerda pulsar Guardar.`);
    if (todosPropios() && window.confirm('Todos los materiales ya tienen sus propios colores y fotos. ¿Vaciar los colores y fotos generales? (ya no se usan)')) {
      estado.colores = []; estado.imagenes = {};
    }
    renderVariantes(); renderColores(); renderImagenes(); renderStock();
  }
  $('#pVariantes').addEventListener('click', (e) => {
    if (accionColor(e)) return;
    const pasar = e.target.closest('[data-pasar]');
    if (pasar) { pasarGenerales(+pasar.dataset.pasar); return; }
    const add = e.target.closest('[data-agregar-color]');
    if (add) { const i = add.dataset.agregarColor; if (agregarColorEn(i, $(`#pVariantes [data-nuevo-color="${i}"]`).value)) $(`#pVariantes [data-nuevo-color="${i}"]`)?.focus(); return; }
    if (e.target.closest('.admin-quitar-foto')) { quitarFoto(e); return; }
    const b = e.target.closest('[data-quitar]'); if (!b) return;
    const v = estado.variantes[+b.dataset.quitar];
    if (propios(v) && Object.values(v.imagenes || {}).some((x) => Object.keys(x).length) && !window.confirm(`«${v.nombre || 'Esta variante'}» tiene fotos propias. ¿Quitarla?`)) return;
    estado.variantes.splice(+b.dataset.quitar, 1); renderVariantes(); renderColores(); renderImagenes(); renderStock(); actualizarVistaOferta();
  });

  // Fotos (generales o de un material)
  async function subirFoto(e) {
    if (e.target.type !== 'file' || !e.target.files[0]) return;
    const slot = e.target.closest('.admin-slot');
    const { a, color, vista } = slot.dataset;
    if (!idActual()) { errorEn('#editorError', 'Escribe primero el nombre del producto.'); return; }
    const obj = ambito(a);
    slot.classList.add('subiendo');
    slot.querySelector('.admin-slot-img').innerHTML = '<span>Subiendo…</span>';
    try {
      const blob = await comprimir(e.target.files[0]);
      const pre = a === 'g' ? '' : `${slug(obj.nombre || 'material-' + a)}-`;
      const ruta = `${idActual()}/${pre}${slug(color)}-${vista}-${Date.now()}.webp`;
      const { error } = await sb.storage.from(BUCKET).upload(ruta, blob, { contentType: 'image/webp', cacheControl: '31536000' });
      if (error) throw error;
      const { data } = sb.storage.from(BUCKET).getPublicUrl(ruta);
      obj.imagenes = obj.imagenes || {};
      obj.imagenes[color] = { ...(obj.imagenes[color] || {}), [vista]: data.publicUrl };
      toast('Foto subida. Recuerda pulsar Guardar.');
    } catch (err) {
      errorEn('#editorError', 'No se pudo subir la foto: ' + traducir(err));
    }
    if (a === 'g') renderImagenes(); else renderVariantes();
  }
  function quitarFoto(e) {
    const { a, color, vista } = e.target.closest('.admin-slot').dataset;
    const obj = ambito(a);
    if (obj.imagenes?.[color]) {
      delete obj.imagenes[color][vista];
      if (!Object.keys(obj.imagenes[color]).length) delete obj.imagenes[color];
    }
    if (a === 'g') renderImagenes(); else renderVariantes();
  }
  $('#pImagenes').addEventListener('change', subirFoto);
  $('#pImagenes').addEventListener('click', (e) => { if (e.target.closest('.admin-quitar-foto')) quitarFoto(e); });

  // Reduce la foto a máx. 1200 px y la convierte a WebP
  function comprimir(file) {
    return new Promise((resolve, reject) => {
      if (!file.type.startsWith('image/')) return reject(new Error('El archivo no es una imagen.'));
      const img = new Image();
      img.onload = () => {
        const max = 1200, k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(img.src);
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('No se pudo procesar la imagen.'))), 'image/webp', 0.85);
      };
      img.onerror = () => reject(new Error('No se pudo leer la imagen.'));
      img.src = URL.createObjectURL(file);
    });
  }

  // Guardar
  $('#formProducto').addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEn('#editorError', '');
    const variantes = estado.variantes.filter((v) => v.nombre.trim() || v.precio != null);
    const fallo =
      !$('#pNombre').value.trim() ? 'Escribe el nombre.' :
      !$('#pColeccion').value.trim() ? 'Escribe la colección.' :
      !estado.colores.length && !variantes.length ? 'Agrega al menos un color.' :
      !estado.colores.length && !variantes.some(conPropios) ? 'Agrega al menos un color general, o marca «Colores y fotos propios» en algún material y ponle sus colores.' :
      !estado.tallas.length ? 'Marca al menos una talla.' :
      variantes.some((v) => !v.nombre.trim() || v.precio == null) ? 'Cada variante necesita nombre y precio.' :
      new Set(variantes.map((v) => v.nombre.trim().toLowerCase())).size < variantes.length ? 'Dos variantes tienen el mismo nombre.' :
      null;
    if (fallo) { errorEn('#editorError', fallo); return; }

    const limpiarFotos = (imgs, colores) => Object.fromEntries(Object.entries(imgs || {}).filter(([c, v]) => colores.includes(c) && Object.keys(v).length));
    const imagenes = limpiarFotos(estado.imagenes, estado.colores);
    const fila = {
      nombre: $('#pNombre').value.trim(),
      coleccion: $('#pColeccion').value.trim().toUpperCase(),
      categoria: $('#pCategoria').value,
      material: $('#pMaterial').value.trim() || null,
      tallas: estado.tallas,
      // Si los generales están vacíos (todos los materiales tienen los suyos) se guardan todos los colores en uso
      colores: estado.colores.length ? estado.colores : coloresEnUso(),
      precio: variantes.length ? Math.min(...variantes.map((v) => v.precio)) : soloNumero($('#pPrecio').value),
      variantes: variantes.length ? variantes.map((v) => (conPropios(v)
        ? { nombre: v.nombre.trim(), precio: v.precio, colores: v.colores, imagenes: limpiarFotos(v.imagenes, v.colores) }
        : { nombre: v.nombre.trim(), precio: v.precio })) : null,
      imagenes: Object.keys(imagenes).length ? imagenes : null,
      orden: parseInt($('#pOrden').value, 10) || 0,
      activo: $('#pActivo').checked,
      destacado: $('#pDestacado').checked,
      // La etiqueta NUEVO solo se envía si la columna ya existe (supabase/novedades.sql) o si se marcó
      ...(productos.some((x) => 'nuevo_hasta' in x) || $('#pNuevo').checked ? {
        nuevo_hasta: $('#pNuevo').checked ? aFinDeDia($('#pNuevoHasta').value || en30Dias()) : null
      } : {}),
      oferta_pct: Math.min(90, parseInt($('#pOfertaPct').value, 10) || 0) || null,
      oferta_hasta: (parseInt($('#pOfertaPct').value, 10) || 0) ? aFinDeDia($('#pOfertaHasta').value) : null,
      // Las columnas de preventa solo se envían si ya existen (supabase/cupones-preventa.sql)
      ...(productos.some((x) => 'preventa' in x) || $('#pPreventa').checked ? {
        preventa: $('#pPreventa').checked,
        preventa_hasta: $('#pPreventa').checked ? aFinDeDia($('#pPreventaHasta').value) : null,
        preventa_entrega: $('#pPreventa').checked ? ($('#pPreventaEntrega').value.trim() || null) : null
      } : {}),
      stock: $('#pControlStock').checked
        ? Object.fromEntries(coloresEnUso().flatMap((c) => estado.tallas.map((t) => [claveStock(c, t), Math.max(0, parseInt(estado.stock?.[claveStock(c, t)], 10) || 0)])))
        : null
    };

    if (fila.nuevo_hasta && new Date(fila.nuevo_hasta) < new Date()) {
      errorEn('#editorError', 'La fecha de «NUEVO» ya pasó. Elige una fecha futura o desmarca la etiqueta.'); return;
    }
    if (fila.preventa && fila.preventa_hasta && new Date(fila.preventa_hasta) < new Date()) {
      errorEn('#editorError', 'La fecha de cierre de la preventa ya pasó. Elige una fecha futura o desmarca «En preventa».'); return;
    }
    const btn = $('#btnGuardar');
    btn.disabled = true; btn.textContent = 'Guardando…';
    const { error } = editando
      ? await sb.from('productos').update(fila).eq('id', editando.id)
      : await sb.from('productos').insert({ id: idActual(), ...fila });
    btn.disabled = false; btn.textContent = 'Guardar';
    if (error) { errorEn('#editorError', traducir(error)); return; }
    toast(editando ? 'Cambios guardados' : 'Producto creado');
    cerrarEditor();
    cargarProductos();
  });

  // Eliminar
  $('#btnBorrar').addEventListener('click', async () => {
    if (!editando) return;
    if (!window.confirm(`¿Eliminar "${editando.nombre}" para siempre?\n\nSi solo quieres sacarlo de la tienda por un tiempo, mejor desmarca "Visible en la tienda".`)) return;
    const { error } = await sb.from('productos').delete().eq('id', editando.id);
    if (error) { errorEn('#editorError', traducir(error)); return; }
    toast('Producto eliminado');
    cerrarEditor();
    cargarProductos();
  });

  // ---------- Pestaña Inventario ----------
  function renderInventario() {
    const cont = $('#inventarioLista'); if (!cont) return;
    const conCtrl = productos.filter((p) => estadoStock(p) !== 'sin-control');
    const agot = conCtrl.filter((p) => estadoStock(p) === 'agotado');
    const bajos = conCtrl.filter((p) => estadoStock(p) === 'bajo');
    const total = conCtrl.reduce((s, p) => s + unidades(p), 0);
    $('#invResumen').innerHTML = `
      <div class="inv-card"><strong>${total.toLocaleString('es-CO')}</strong><span>unidades en inventario</span></div>
      <div class="inv-card inv-card--bajo"><strong>${bajos.length}</strong><span>con tallas agotadas o pocas unidades</span></div>
      <div class="inv-card inv-card--agotado"><strong>${agot.length}</strong><span>producto${agot.length === 1 ? '' : 's'} agotado${agot.length === 1 ? '' : 's'}</span></div>
      <div class="inv-card inv-card--sin"><strong>${productos.length - conCtrl.length}</strong><span>sin control (bajo pedido)</span></div>`;
    const filtro = $('#invFiltro').value;
    const orden = { agotado: 0, bajo: 1, ok: 2, 'sin-control': 3 };
    const lista = productos.filter((p) => filtro === 'todos' || estadoStock(p) === filtro || (filtro === 'controlados' && estadoStock(p) !== 'sin-control'))
      .sort((a, b) => orden[estadoStock(a)] - orden[estadoStock(b)] || a.orden - b.orden);
    cont.innerHTML = lista.length ? lista.map((p) => {
      const e = estadoStock(p);
      const faltan = e === 'sin-control' ? [] : coloresDe(p).flatMap((c) => p.tallas.filter((t) => (parseInt(p.stock[`${c}|${t}`], 10) || 0) <= 3).map((t) => `${c} ${t}: ${parseInt(p.stock[`${c}|${t}`], 10) || 0}`));
      const foto = primeraFoto(p);
      return `
      <article class="admin-item inv-item inv-${e}${p.activo ? '' : ' is-oculto'}" data-id="${esc(p.id)}">
        <div class="admin-thumb">${foto ? `<img src="${esc(foto)}" alt="" loading="lazy" />` : `<span>${esc(p.coleccion)}</span>`}</div>
        <div class="admin-item-info">
          <h3>${esc(p.nombre)}</h3>
          <p class="admin-meta">${e === 'sin-control' ? 'Sin control de inventario (se vende sin límite)'
            : e === 'agotado' ? 'Agotado en todas las tallas y colores'
            : `${unidades(p)} unidades${faltan.length ? ` · Revisar: ${esc(faltan.slice(0, 6).join(' · '))}${faltan.length > 6 ? ` y ${faltan.length - 6} más` : ''}` : ''}`}</p>
        </div>
        <div class="admin-item-acciones">
          <span class="inv-estado">${{ agotado: 'Agotado', bajo: 'Revisar', ok: 'OK', 'sin-control': 'Sin control' }[e]}</span>
          <button type="button" class="btn-secundario" data-inv-editar>Editar unidades</button>
        </div>
      </article>`;
    }).join('') : '<p class="admin-cargando">No hay productos con ese filtro.</p>';
  }
  $('#invFiltro')?.addEventListener('change', renderInventario);
  $('#inventarioLista')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-inv-editar]'); if (!b) return;
    abrirEditor(productos.find((p) => p.id === b.closest('[data-id]').dataset.id));
    if (!$('#pControlStock').checked) { $('#pControlStock').checked = true; renderStock(); }
    setTimeout(() => $('#pStockFieldset')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  });
  document.addEventListener('admin:seccion', (e) => { if (e.detail === 'inventario') renderInventario(); });

  // Utilidades compartidas con js/admin-contenido.js
  async function subirImagen(file, carpeta) {
    const blob = await comprimir(file);
    const ruta = `${carpeta}/${Date.now()}-${Math.random().toString(36).slice(2, 7)}.webp`;
    const { error } = await sb.storage.from(BUCKET).upload(ruta, blob, { contentType: 'image/webp', cacheControl: '31536000' });
    if (error) throw error;
    return sb.storage.from(BUCKET).getPublicUrl(ruta).data.publicUrl;
  }
  window.AdminCore = { sb, toast, esc, slug, traducir, subirImagen, errorEn, recargarProductos: () => cargarProductos(), get productos() { return productos; } };

  sb.auth.onAuthStateChange((evento) => { if (evento === 'SIGNED_OUT') revisarSesion(); });
  revisarSesion();

  // Etiqueta NUEVO: al marcarla se propone una fecha (30 días) que se puede cambiar
  document.getElementById('pNuevo')?.addEventListener('change', (e) => {
    document.getElementById('pNuevoCampos').classList.toggle('hidden', !e.target.checked);
    const f = document.getElementById('pNuevoHasta');
    if (e.target.checked && !f.value) f.value = en30Dias();
  });
})();
