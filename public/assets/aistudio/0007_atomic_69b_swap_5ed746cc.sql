-- ============================================================================
-- KONTIA — Migración 0007: recarga atómica de los listados 69-B
-- ----------------------------------------------------------------------------
-- Aplicar después de 0006. Idempotente.
--
-- PROBLEMA QUE RESUELVE
--
-- La sincronización de 0006 vaciaba `sat_listas_69b` y luego insertaba por lotes.
-- Entre el DELETE y el último INSERT hay una ventana de ~8 segundos (medido) en
-- la que la tabla está VACÍA o INCOMPLETA. En esa ventana:
--
--   - `check-69b` de un RFC que SÍ está en el listado responde "sin registro".
--   - Peor: `handleCheck69B` sólo detecta el caso "tabla completamente vacía" y
--     responde 503. Si la tabla está a medias (mitad de los lotes insertados),
--     devuelve "sin registro" como si fuera un resultado válido.
--
-- Ese falso negativo es exactamente el error que este módulo existe para evitar,
-- así que la ventana hay que cerrarla.
--
-- SOLUCIÓN
--
-- Tabla de staging + función que hace el intercambio en UNA transacción. La
-- tabla de producción nunca queda vacía: o tiene los datos viejos completos, o
-- los nuevos completos.
create table if not exists public.sat_listas_69b_staging (
    like public.sat_listas_69b including defaults
);

-- El staging no necesita las restricciones únicas (se llena por lotes y podría
-- haber duplicados legítimos de la fuente); el swap hace DISTINCT ON.

alter table public.sat_listas_69b_staging enable row level security;
-- Sin políticas: sólo service_role la toca.


-- ============================================================================
-- Función de intercambio atómico
-- ============================================================================
-- `security definer` para poder truncar la tabla de producción sin depender de
-- los privilegios del rol que invoca la RPC. Sólo se concede EXECUTE a
-- service_role, que es quien sincroniza.
create or replace function public.sat_swap_listas_69b()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_filas integer;
begin
  -- Todo lo que sigue ocurre en UNA transacción: si algo falla, la tabla de
  -- producción conserva su contenido anterior íntegro.
  select count(*) into v_filas from public.sat_listas_69b_staging;

  if v_filas = 0 then
    raise exception 'El staging está vacío: no se intercambia para no dejar el listado sin datos';
  end if;

  -- DELETE en lugar de TRUNCATE: TRUNCATE no es seguro si otra transacción tiene
  -- la tabla referenciada, y aquí el volumen (14K filas) hace que DELETE sea
  -- suficientemente rápido.
  --
  -- IMPORTANTE — por qué el DELETE lleva WHERE:
  -- PostgREST aplica su guarda de "safe updates" a las sentencias DELETE/UPDATE
  -- incluso cuando están DENTRO de una función invocada por RPC. Sin filtro, la
  -- llamada falla con `DELETE requires a WHERE clause` (PGRST116/21000), aunque
  -- la función se ejecute por SQL directo sin problema — lo que hace que el
  -- fallo sólo aparezca en la Edge Function y no en una prueba con la Management
  -- API. El `WHERE true` es semánticamente un borrado total, pero satisface la
  -- guarda.
  delete from public.sat_listas_69b where true;

  insert into public.sat_listas_69b (
    lista_type, rfc, nombre_contribuyente, fecha_publicacion,
    oficio_global, datos_completos, archivo_fecha, created_at
  )
  select distinct on (lista_type, rfc, fecha_publicacion)
    lista_type, rfc, nombre_contribuyente, fecha_publicacion,
    oficio_global, datos_completos, archivo_fecha, created_at
  from public.sat_listas_69b_staging
  order by lista_type, rfc, fecha_publicacion;

  -- TRUNCATE aquí sí es válido: la guarda de PostgREST sólo aplica a DELETE y
  -- UPDATE, no a TRUNCATE.
  truncate table public.sat_listas_69b_staging;

  return v_filas;
end;
$$;

revoke all on function public.sat_swap_listas_69b() from public;
-- Sólo el backend puede intercambiar. No se concede a `authenticated`: la
-- sincronización corre con service_role.
grant execute on function public.sat_swap_listas_69b() to service_role;


-- ============================================================================
-- Función de limpieza del staging
-- ============================================================================
-- Se hace por RPC y no con un DELETE del cliente porque `.delete().lt(...)` desde
-- supabase-js falló con "DELETE requires a WHERE clause" pese a llevar filtro.
-- Con una función, la limpieza es TRUNCATE: atómica, instantánea y sin
-- ambigüedad sobre el filtro.
create or replace function public.sat_clear_staging_69b()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_filas integer;
begin
  select count(*) into v_filas from public.sat_listas_69b_staging;
  truncate table public.sat_listas_69b_staging;
  return v_filas;
end;
$$;

revoke all on function public.sat_clear_staging_69b() from public;
grant execute on function public.sat_clear_staging_69b() to service_role;


-- ============================================================================
-- Índices del staging
-- ============================================================================
-- No se copian los de la tabla de producción: el staging sólo se escribe en
-- lote y se lee completo una vez. Un índice por RFC ahí sólo encarecería la
-- inserción de 14 000 filas.
create index if not exists idx_sat_69b_staging_rfc
  on public.sat_listas_69b_staging (rfc);


-- ============================================================================
-- Log de errores internos de las Edge Functions
-- ============================================================================
-- Por qué existe: el CLI de Supabase 2.121 no tiene `functions logs`, así que un
-- 500 en una Edge Function no deja rastro consultable desde el entorno de
-- desarrollo. Sin esto, diagnosticar un fallo exige adivinar.
create table if not exists public.sat_error_log (
    id uuid primary key default gen_random_uuid(),
    context text not null,
    message text not null,
    stack text,
    extra jsonb,
    created_at timestamptz not null default now()
);

create index if not exists idx_sat_error_log_recent
  on public.sat_error_log (created_at desc);

alter table public.sat_error_log enable row level security;
-- Sin políticas: sólo service_role escribe y lee. No es un dato de negocio.


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. La función existe:
--   select p.oid::regprocedure::text, p.prosecdef
--     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname='public' and p.proname='sat_swap_listas_69b';
--
-- 2. Ambas tablas con RLS:
--   select tablename, rowsecurity from pg_tables
--    where schemaname='public'
--      and tablename in ('sat_listas_69b','sat_listas_69b_staging','sat_error_log');
--
-- 3. Prueba del intercambio (no destructiva: el staging está vacío, así que debe
--    negarse sin tocar la tabla de producción):
--   select public.sat_swap_listas_69b();
--   -- Esperado: ERROR "El staging está vacío..."
--   -- Y la tabla de producción debe seguir con sus 14 143 filas.
--
-- 4. Errores recientes de las Edge Functions:
--   select context, message, created_at from public.sat_error_log
--    order by created_at desc limit 10;
