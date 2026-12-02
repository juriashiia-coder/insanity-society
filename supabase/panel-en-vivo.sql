-- =========================================================
-- INSANITY SOCIETY — Panel en vivo
-- Hace que los pedidos (y clientes) nuevos o pagados aparezcan solos en el
-- panel, sin recargar la página. Ejecútalo una vez en Supabase > SQL Editor.
-- Se puede ejecutar más de una vez sin problema.
-- Seguridad: Realtime respeta las mismas reglas de la tabla, así que solo
-- las cuentas de administrador reciben estos cambios.
-- =========================================================
do $vivo$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array['pedidos', 'clientes'] loop
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end
$vivo$;
