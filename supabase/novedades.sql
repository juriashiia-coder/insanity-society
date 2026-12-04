-- =========================================================
-- INSANITY SOCIETY — Etiqueta «NUEVO» en productos
-- Ejecútalo una vez en Supabase > SQL Editor > New query > Run.
-- Se puede ejecutar más de una vez sin problema.
--
-- nuevo_hasta: hasta cuándo se muestra la etiqueta NUEVO en la tienda.
-- Vacío = sin etiqueta. Cuando pasa la fecha, la etiqueta se quita sola.
-- Se edita desde el panel: Tienda → Editar producto → Promoción.
-- =========================================================
alter table public.productos add column if not exists nuevo_hasta timestamptz;
comment on column public.productos.nuevo_hasta is 'Insanity: etiqueta NUEVO visible hasta esta fecha (null = sin etiqueta)';
