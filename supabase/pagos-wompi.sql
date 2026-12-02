-- =========================================================
-- INSANITY SOCIETY — Pagos en línea con Wompi
-- Ejecuta este archivo DESPUÉS de cuentas.sql (y de clientes-admin.sql):
-- Supabase > SQL Editor > New query > pegar todo > Run.
-- Se puede ejecutar más de una vez sin problema.
--
-- Cómo funciona:
--  * El pedido se crea como "pendiente_pago" y el cliente paga en Wompi
--    (Nequi, tarjeta, PSE, Bancolombia…). En línea se pagan solo las prendas:
--    el envío sigue siendo contra entrega.
--  * Wompi avisa a la función "wompi" (Edge Function) y esta llama a
--    wompi_evento(), que comprueba la firma secreta del aviso. Si el pago fue
--    aprobado, el pedido pasa solo a "confirmado" (y descuenta inventario).
--  * Un pedido que no se paga en 24 horas se cancela solo y su código de
--    descuento queda libre otra vez.
--  * Las llaves secretas viven SOLO aquí, en una tabla que nadie puede leer
--    desde la web (ni siquiera el panel). Se guardan con el paso 2 de abajo.
-- =========================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------- 1) Llaves de Wompi (privadas) ----------
create table if not exists public.pagos_config (
  id                  boolean primary key default true check (id),
  llave_publica       text not null check (llave_publica ~ '^pub_(test|prod)_'),
  secreto_integridad  text not null check (length(secreto_integridad) >= 10),
  secreto_eventos     text not null check (length(secreto_eventos) >= 10),
  activo              boolean not null default true,
  horas_para_pagar    integer not null default 24 check (horas_para_pagar between 1 and 168),
  actualizado_en      timestamptz not null default now()
);
alter table public.pagos_config enable row level security;   -- sin políticas: nadie la lee desde la web
revoke all on public.pagos_config from public, anon, authenticated;

-- ---------- 2) Cada intento de pago (una referencia por intento) ----------
create table if not exists public.pagos (
  referencia      text primary key,
  pedido_id       bigint not null references public.pedidos (id) on delete cascade,
  monto_centavos  bigint not null check (monto_centavos > 0),
  estado          text not null default 'CREADO',   -- CREADO, PENDING, APPROVED, DECLINED, VOIDED, ERROR
  metodo          text,
  transaccion_id  text,
  creado_en       timestamptz not null default now(),
  actualizado_en  timestamptz not null default now()
);
create index if not exists pagos_pedido_idx on public.pagos (pedido_id);
alter table public.pagos enable row level security;
drop policy if exists "pagos admin lee" on public.pagos;
create policy "pagos admin lee" on public.pagos
  for select to authenticated using ((select public.is_admin()));
revoke all on public.pagos from public, anon, authenticated;
grant select on public.pagos to authenticated;

-- Nadie fuera del servidor puede tocar los datos del pago de un pedido
-- (el panel sí puede cambiar el estado del pedido, como siempre).
create or replace function public.proteger_datos_pago()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Las funciones del servidor corren como su dueño; la web y el panel, como anon/authenticated
  if current_user in ('anon', 'authenticated')
     and (new.pago_estado is distinct from old.pago_estado
          or new.pago_metodo is distinct from old.pago_metodo
          or new.pago_referencia is distinct from old.pago_referencia
          or new.pago_transaccion is distinct from old.pago_transaccion
          or new.pagado_en is distinct from old.pagado_en) then
    raise exception 'DATOS_PAGO_PROTEGIDOS';
  end if;
  return new;
end;
$$;
drop trigger if exists pedidos_proteger_pago on public.pedidos;
create trigger pedidos_proteger_pago before update on public.pedidos
  for each row execute function public.proteger_datos_pago();

-- ---------- 3) ¿Están activos los pagos? (lo consulta la tienda) ----------
create or replace function public.pagos_activos()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce((select activo from public.pagos_config where id), false);
$$;
comment on function public.pagos_activos() is 'Insanity [pagos]';
revoke all on function public.pagos_activos() from public;
grant execute on function public.pagos_activos() to anon, authenticated;

-- ---------- 4) Cancelar pedidos que vencieron sin pagarse ----------
-- Se ejecuta sola cada 10 minutos (paso 7) y también antes de crear cada pedido.
-- No cancela un pedido que tenga un pago "en proceso" (PSE o transferencia sin terminar).
create or replace function public.cancelar_pedidos_vencidos()
returns integer
language plpgsql security definer
set search_path = public
as $$
declare n integer;
begin
  update public.pedidos p
     set estado = 'cancelado',
         notas = left(concat_ws(' · ', nullif(p.notas, ''), 'Cancelado automáticamente: no se pagó a tiempo'), 600)
   where p.estado = 'pendiente_pago'
     and p.pago_vence is not null and p.pago_vence < now()
     and not exists (select 1 from public.pagos x where x.pedido_id = p.id and x.estado in ('PENDING', 'APPROVED'));
  get diagnostics n = row_count;
  return n;
end;
$$;
comment on function public.cancelar_pedidos_vencidos() is 'Insanity [pagos]';
revoke all on function public.cancelar_pedidos_vencidos() from public, anon, authenticated;

-- ---------- 5) Iniciar el pago de MI pedido ----------
-- Devuelve lo necesario para abrir el pago de Wompi, con la firma de integridad
-- calculada aquí (el secreto nunca sale del servidor). Se puede llamar varias
-- veces ("Pagar ahora" desde Mis pedidos): cada intento tiene su propia referencia.
create or replace function public.iniciar_pago(p_pedido bigint)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  cfg public.pagos_config%rowtype;
  ped public.pedidos%rowtype;
  v_ref text;
  v_monto bigint;
  intentos integer;
begin
  if uid is null then raise exception 'CUENTA_REQUERIDA'; end if;
  select * into cfg from public.pagos_config where id and activo;
  if not found then raise exception 'PAGOS_NO_CONFIGURADOS'; end if;

  perform public.cancelar_pedidos_vencidos();
  select * into ped from public.pedidos where id = p_pedido and cliente_id = uid for update;
  if not found then raise exception 'PEDIDO_NO_ENCONTRADO'; end if;
  if ped.estado = 'cancelado' then raise exception 'PEDIDO_VENCIDO'; end if;
  if ped.estado <> 'pendiente_pago' or ped.pago_estado = 'APPROVED' then raise exception 'PEDIDO_YA_PAGADO'; end if;
  if exists (select 1 from public.pagos where pedido_id = ped.id and estado = 'PENDING'
               and actualizado_en > now() - interval '30 minutes') then
    raise exception 'PAGO_EN_PROCESO';
  end if;
  select count(*) into intentos from public.pagos where pedido_id = ped.id;
  if intentos >= 15 then raise exception 'DEMASIADOS_INTENTOS'; end if;

  v_monto := ped.total::bigint * 100;
  if v_monto < 150000 then raise exception 'MONTO_MUY_BAJO'; end if;  -- Wompi pide mínimo $1.500
  v_ref := 'INS' || ped.id || '-' || substr(md5(gen_random_uuid()::text), 1, 8);

  insert into public.pagos (referencia, pedido_id, monto_centavos) values (v_ref, ped.id, v_monto);
  update public.pedidos set pago_referencia = v_ref where id = ped.id;

  return jsonb_build_object(
    'llave_publica', cfg.llave_publica,
    'referencia', v_ref,
    'monto_centavos', v_monto,
    'moneda', 'COP',
    'firma', encode(extensions.digest(v_ref || v_monto::text || 'COP' || cfg.secreto_integridad, 'sha256'), 'hex'),
    'pedido', ped.id,
    'vence', ped.pago_vence
  );
end;
$$;
comment on function public.iniciar_pago(bigint) is 'Insanity [pagos]';
revoke all on function public.iniciar_pago(bigint) from public, anon;
grant execute on function public.iniciar_pago(bigint) to authenticated;

-- ---------- 6) Aplicar el resultado de una transacción de Wompi ----------
-- Solo la llama la función "wompi" del servidor (con la llave de servicio):
--  * después de comprobar la firma de un aviso (wompi_evento), o
--  * con la transacción leída directamente de la API de Wompi (botón "Verificar").
create or replace function public.wompi_aplicar(p_tx jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  pg public.pagos%rowtype;
  ped public.pedidos%rowtype;
  v_estado text := upper(coalesce(p_tx->>'status', ''));
  v_metodo text := left(nullif(p_tx->>'payment_method_type', ''), 30);
  v_tx text := left(nullif(p_tx->>'id', ''), 80);
begin
  if v_estado not in ('PENDING', 'APPROVED', 'DECLINED', 'VOIDED', 'ERROR') then
    return jsonb_build_object('ok', false, 'motivo', 'estado_desconocido');
  end if;
  select * into pg from public.pagos where referencia = p_tx->>'reference' for update;
  if not found then return jsonb_build_object('ok', false, 'motivo', 'referencia_desconocida'); end if;
  if coalesce((p_tx->>'amount_in_cents')::bigint, -1) <> pg.monto_centavos
     or coalesce(p_tx->>'currency', 'COP') <> 'COP' then
    raise exception 'MONTO_NO_COINCIDE';
  end if;

  -- Un pago aprobado nunca vuelve atrás por un aviso viejo que llegue tarde
  if pg.estado <> 'APPROVED' or v_estado = 'VOIDED' then
    update public.pagos
       set estado = v_estado, metodo = coalesce(v_metodo, metodo),
           transaccion_id = coalesce(v_tx, transaccion_id), actualizado_en = now()
     where referencia = pg.referencia;
  end if;

  select * into ped from public.pedidos where id = pg.pedido_id for update;
  if v_estado = 'APPROVED' then
    update public.pedidos
       set estado = case when estado in ('pendiente_pago', 'pendiente', 'cancelado') then 'confirmado' else estado end,
           pago_estado = 'APPROVED', pago_metodo = v_metodo, pago_referencia = pg.referencia,
           pago_transaccion = v_tx, pagado_en = coalesce(pagado_en, now())
     where id = ped.id;
  elsif coalesce(ped.pago_estado, '') <> 'APPROVED'
        or (v_estado = 'VOIDED' and ped.pago_referencia = pg.referencia) then  -- pago anulado: el panel lo verá
    update public.pedidos
       set pago_estado = v_estado, pago_metodo = coalesce(v_metodo, pago_metodo),
           pago_referencia = pg.referencia, pago_transaccion = coalesce(v_tx, pago_transaccion)
     where id = ped.id;
  end if;

  select * into ped from public.pedidos where id = pg.pedido_id;
  return jsonb_build_object('ok', true, 'pedido', ped.id, 'estado_pedido', ped.estado,
                            'pago', coalesce(ped.pago_estado, v_estado), 'metodo', ped.pago_metodo,
                            'total', ped.total);
end;
$$;
comment on function public.wompi_aplicar(jsonb) is 'Insanity [pagos]';
revoke all on function public.wompi_aplicar(jsonb) from public, anon, authenticated;
grant execute on function public.wompi_aplicar(jsonb) to service_role;

-- ---------- 7) Aviso (evento) de Wompi: comprobar la firma y aplicar ----------
-- Firma = SHA256( valores de signature.properties + timestamp + secreto de eventos )
create or replace function public.wompi_evento(p_evento jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  cfg public.pagos_config%rowtype;
  prop text;
  cadena text := '';
  valor jsonb;
begin
  select * into cfg from public.pagos_config where id;
  if not found then raise exception 'PAGOS_NO_CONFIGURADOS'; end if;
  if p_evento->>'event' is distinct from 'transaction.updated' then
    return jsonb_build_object('ok', true, 'ignorado', p_evento->>'event');
  end if;
  if jsonb_typeof(p_evento->'signature'->'properties') <> 'array' or p_evento->'signature'->>'checksum' is null then
    raise exception 'FIRMA_INVALIDA';
  end if;
  for prop in select jsonb_array_elements_text(p_evento->'signature'->'properties') loop
    valor := (p_evento->'data') #> string_to_array(prop, '.');
    cadena := cadena || coalesce(valor #>> '{}', '');
  end loop;
  cadena := cadena || coalesce(p_evento->>'timestamp', '') || cfg.secreto_eventos;
  if lower(encode(extensions.digest(cadena, 'sha256'), 'hex')) <> lower(p_evento->'signature'->>'checksum') then
    raise exception 'FIRMA_INVALIDA';
  end if;
  return public.wompi_aplicar(p_evento->'data'->'transaction');
end;
$$;
comment on function public.wompi_evento(jsonb) is 'Insanity [pagos]';
revoke all on function public.wompi_evento(jsonb) from public, anon, authenticated;
grant execute on function public.wompi_evento(jsonb) to service_role;

-- Para la función "wompi": ¿pruebas (sandbox) o producción?
create or replace function public.wompi_ambiente()
returns text
language sql stable security definer
set search_path = public
as $$
  select case when llave_publica like 'pub_prod_%' then 'production' else 'sandbox' end
    from public.pagos_config where id;
$$;
comment on function public.wompi_ambiente() is 'Insanity [pagos]';
revoke all on function public.wompi_ambiente() from public, anon, authenticated;
grant execute on function public.wompi_ambiente() to service_role;

-- ---------- 8) Tarea automática: cancelar impagos cada 10 minutos ----------
do $cron$
begin
  begin
    create extension if not exists pg_cron;
  exception when others then
    raise notice 'No se pudo activar pg_cron (%). Actívalo en Database > Extensions y vuelve a ejecutar este archivo.', sqlerrm;
    return;
  end;
  perform cron.unschedule(jobid) from cron.job where jobname = 'insanity-cancelar-impagos';
  perform cron.schedule('insanity-cancelar-impagos', '*/10 * * * *', 'select public.cancelar_pedidos_vencidos()');
end
$cron$;


 DESPUÉS de ejecutar este archivo, guarda tus llaves (paso aparte, NO lo
 compartas con nadie). En una consulta NUEVA, reemplaza los tres valores
 y ejecútala. Para pasar a producción, ejecútala otra vez con las llaves prod.

insert into public.pagos_config (id, llave_publica, secreto_integridad, secreto_eventos)
values (true, 'pub_prod_n75ZoykJKvkdrVTnzZrpZqXc4twB1tyF', 'prod_integrity_27ROefy6j0OiphAexfSEjJHRMbFusiUJ', 'prod_events_KU7sk7V7PnDlhqEjBvg1OM9h4t0mvVEO')
on conflict (id) do update set llave_publica = excluded.llave_publica,
  secreto_integridad = excluded.secreto_integridad, secreto_eventos = excluded.secreto_eventos,
  activo = true, actualizado_en = now();

select public.pagos_activos();