-- =========================================================
-- INSANITY SOCIETY — Gestión de clientes desde el panel
-- Ejecuta este archivo completo en Supabase → SQL Editor (DESPUÉS de cuentas.sql: usa sus funciones).
-- Crea dos funciones que solo pueden usar los administradores:
--   · admin_cambiar_celular: cambia el celular de una cuenta (y en la Lista VIP y su código).
--   · admin_borrar_cuenta:   borra la cuenta de un cliente que lo pidió.
--   · admin_cambiar_correo:  cambia el correo de una cuenta (cliente que perdió el acceso a su correo).
-- Se puede ejecutar varias veces sin problema.
-- =========================================================

-- ---------- Cambiar el celular de una cuenta ----------
create or replace function public.admin_cambiar_celular(p_cliente uuid, p_celular text)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  cel text := regexp_replace(coalesce(p_celular, ''), '\D', '', 'g');
  anterior text;
begin
  if not public.is_admin() then raise exception 'SIN_PERMISO'; end if;
  if cel ~ '^57\d{10}$' then cel := substr(cel, 3); end if;
  if cel !~ '^3\d{9}$' then raise exception 'CELULAR_INVALIDO'; end if;

  select celular into anterior from public.clientes where id = p_cliente for update;
  if not found then raise exception 'CLIENTE_NO_EXISTE'; end if;
  if anterior = cel then return jsonb_build_object('anterior', anterior, 'nuevo', cel); end if;
  if exists (select 1 from public.clientes where celular = cel and id <> p_cliente) then
    raise exception 'CELULAR_EN_USO';
  end if;
  if public.celular_reservado(cel, p_cliente) then raise exception 'CELULAR_RESERVADO'; end if;

  -- El número anterior queda reservado 30 días (igual que cuando el cliente lo cambia)
  perform public.reservar_celular(anterior, p_cliente);
  delete from public.celulares_reservados where celular = cel and cliente_id = p_cliente;
  update public.clientes set celular = cel where id = p_cliente;

  -- Lista VIP: se mueve su inscripción al número nuevo (si el número nuevo no estaba ya inscrito)
  if not exists (select 1 from public.suscriptores where celular = cel) then
    update public.suscriptores set celular = cel where celular = anterior;
  end if;

  -- Su código de bienvenida queda ligado al número nuevo, para que nadie que se registre
  -- después con el número viejo lo herede.
  update public.cupones set celular_vip = cel
   where celular_vip = anterior and cliente_id = p_cliente;

  return jsonb_build_object('anterior', anterior, 'nuevo', cel);
end;
$$;
comment on function public.admin_cambiar_celular(uuid, text) is 'Insanity [clientes-admin]';
revoke all on function public.admin_cambiar_celular(uuid, text) from public, anon;
grant execute on function public.admin_cambiar_celular(uuid, text) to authenticated;

-- ---------- Borrar la cuenta de un cliente ----------
-- Borra su acceso y su perfil (nombre, celular, correo) y lo saca de la Lista VIP.
-- Sus pedidos se conservan en el historial de ventas, ya sin estar ligados a la cuenta.
create or replace function public.admin_borrar_cuenta(p_cliente uuid)
returns jsonb
language plpgsql security definer
set search_path = public, auth
as $$
declare
  cl public.clientes%rowtype;
  v_correo text;
begin
  if not public.is_admin() then raise exception 'SIN_PERMISO'; end if;
  if p_cliente = auth.uid() then raise exception 'NO_PUEDES_BORRARTE'; end if;
  if exists (select 1 from public.admins where user_id = p_cliente) then raise exception 'ES_ADMIN'; end if;

  select * into cl from public.clientes where id = p_cliente;
  select lower(email) into v_correo from auth.users where id = p_cliente;
  if cl.id is null and v_correo is null then raise exception 'CLIENTE_NO_EXISTE'; end if;

  delete from public.suscriptores
   where (cl.celular is not null and celular = cl.celular)
      or (v_correo is not null and lower(correo) = v_correo);

  delete from auth.users where id = p_cliente;   -- el perfil en "clientes" se borra solo (cascade)
  delete from public.clientes where id = p_cliente; -- por si quedó sin usuario

  return jsonb_build_object('borrado', true, 'nombre', cl.nombre, 'correo', v_correo);
end;
$$;
comment on function public.admin_borrar_cuenta(uuid) is 'Insanity [clientes-admin]';
revoke all on function public.admin_borrar_cuenta(uuid) from public, anon;
grant execute on function public.admin_borrar_cuenta(uuid) to authenticated;

-- ---------- Cambiar el correo de una cuenta ----------
-- Para el cliente que perdió el acceso a su correo y no recuerda la contraseña: te escribe por
-- WhatsApp desde su número registrado, cambias aquí el correo y él recupera la contraseña con el nuevo.
create or replace function public.admin_cambiar_correo(p_cliente uuid, p_correo text)
returns jsonb
language plpgsql security definer
set search_path = public, auth
as $$
declare
  v text := lower(trim(coalesce(p_correo, '')));
  anterior text;
  proveedores jsonb;
begin
  if not public.is_admin() then raise exception 'SIN_PERMISO'; end if;
  if v !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' or length(v) > 160 then raise exception 'CORREO_INVALIDO'; end if;
  if exists (select 1 from public.admins where user_id = p_cliente) then raise exception 'ES_ADMIN'; end if;
  select lower(email), raw_app_meta_data -> 'providers' into anterior, proveedores from auth.users where id = p_cliente for update;
  if not found then raise exception 'CLIENTE_NO_EXISTE'; end if;
  if anterior = v then return jsonb_build_object('anterior', anterior, 'nuevo', v); end if;
  if proveedores is not null and not (proveedores ? 'email') then raise exception 'CUENTA_GOOGLE'; end if;
  if exists (select 1 from auth.users where lower(email) = v and id <> p_cliente) then raise exception 'CORREO_EN_USO'; end if;

  update auth.users set email = v, updated_at = now() where id = p_cliente;   -- su perfil se actualiza solo
  update auth.identities set identity_data = identity_data || jsonb_build_object('email', v), updated_at = now()
   where user_id = p_cliente and provider = 'email';
  return jsonb_build_object('anterior', anterior, 'nuevo', v);
end;
$$;
comment on function public.admin_cambiar_correo(uuid, text) is 'Insanity [clientes-admin]';
revoke all on function public.admin_cambiar_correo(uuid, text) from public, anon;
grant execute on function public.admin_cambiar_correo(uuid, text) to authenticated;
