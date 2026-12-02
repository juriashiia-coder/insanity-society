-- =========================================================
-- INSANITY SOCIETY — Aviso de pedido pagado (WhatsApp / correo)
-- Ejecuta este archivo DESPUÉS de pagos-wompi.sql:
-- Supabase > SQL Editor > New query > pegar todo > Run.
-- Se puede ejecutar más de una vez sin problema.
--
-- Cuando Wompi aprueba un pago, la función "wompi" te manda el pedido completo
-- (prendas, tallas, colores, datos de envío). Este archivo garantiza que el
-- aviso salga UNA sola vez por pedido, aunque Wompi avise varias veces.
-- =========================================================

alter table public.pedidos add column if not exists aviso_enviado_en timestamptz;

-- Marca el pedido como avisado y devuelve sus datos (solo si está pagado y no se había avisado)
create or replace function public.pedido_para_aviso(p_pedido bigint)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  p public.pedidos%rowtype;
  v_correo text;
begin
  update public.pedidos
     set aviso_enviado_en = now()
   where id = p_pedido and pago_estado = 'APPROVED' and aviso_enviado_en is null
  returning * into p;
  if not found then return null; end if;
  select u.email into v_correo from auth.users u where u.id = p.cliente_id;
  return jsonb_build_object(
    'id', p.id, 'total', p.total, 'subtotal', p.subtotal, 'descuento', p.descuento, 'cupon', p.cupon,
    'items', p.items, 'nombre', p.cliente_nombre, 'cedula', p.cedula, 'celular', p.celular,
    'departamento', p.departamento, 'ciudad', p.ciudad, 'direccion', p.direccion, 'barrio', p.barrio,
    'notas', p.notas, 'metodo', p.pago_metodo, 'referencia', p.pago_referencia, 'pagado_en', p.pagado_en,
    'correo', v_correo);
end;
$$;
comment on function public.pedido_para_aviso(bigint) is 'Insanity [avisos]';
revoke all on function public.pedido_para_aviso(bigint) from public, anon, authenticated;
grant execute on function public.pedido_para_aviso(bigint) to service_role;

-- Si ningún aviso se pudo enviar, se desmarca para intentarlo con el siguiente aviso de Wompi
create or replace function public.pedido_aviso_fallo(p_pedido bigint)
returns void
language sql volatile security definer
set search_path = public
as $$
  update public.pedidos set aviso_enviado_en = null where id = p_pedido;
$$;
comment on function public.pedido_aviso_fallo(bigint) is 'Insanity [avisos]';
revoke all on function public.pedido_aviso_fallo(bigint) from public, anon, authenticated;
grant execute on function public.pedido_aviso_fallo(bigint) to service_role;

-- Los pedidos que ya estaban pagados antes de instalar esto no se avisan
update public.pedidos set aviso_enviado_en = coalesce(pagado_en, now())
 where pago_estado = 'APPROVED' and aviso_enviado_en is null;
