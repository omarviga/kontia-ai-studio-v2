-- ============================================================================
-- KONTIA — Migración 0004: cerrar RLS en las tablas restantes
-- ----------------------------------------------------------------------------
-- Aplicar después de 0003. Idempotente.
--
-- QUÉ ARREGLA
--
-- Tras 0003 la invariante "ninguna tabla pública con RLS desactivado" seguía
-- fallando en dos tablas:
--
--   1. `public.kontia_migrations` — tabla de control del ejecutor de
--      migraciones. Creada por `scripts/db-push.ts` sin RLS. Sin RLS y con el
--      SELECT que `anon`/`authenticated` tienen por privilegios por defecto,
--      cualquiera podría leer el historial de migraciones Y escribir en él.
--      No necesita política: se gestiona con `service_role`, que salta RLS.
--
--   2. `public.sat_account_groups` — catálogo GLOBAL de códigos de agrupación
--      del SAT (43 filas, sin organization_id). Es legible por diseño, pero
--      estaba SIN RLS, lo que además deja la tabla escribible.
--      Se alinea con `exchange_rates`: RLS activo + política de lectura pública
--      explícita. Así la intención queda declarada en lugar de depender de que
--      nadie desactive RLS por accidente.
--
-- Verificación al final del archivo.
-- ============================================================================


-- ============================================================================
-- 1. kontia_migrations — control interno, acceso cerrado
-- ============================================================================
alter table public.kontia_migrations enable row level security;

-- Sin políticas a propósito: RLS con cero políticas deniega todo a `anon` y
-- `authenticated`. El ejecutor usa la Management API (rol de servicio), que no
-- pasa por RLS.
revoke all on public.kontia_migrations from anon;
revoke all on public.kontia_migrations from authenticated;


-- ============================================================================
-- 2. sat_account_groups — catálogo público de solo lectura
-- ============================================================================
alter table public.sat_account_groups enable row level security;

drop policy if exists sat_account_groups_public_read on public.sat_account_groups;
create policy sat_account_groups_public_read on public.sat_account_groups
for select to anon, authenticated
using ( true );

-- Solo lectura: ningún rol de cliente puede modificarlo.
revoke insert, update, delete on public.sat_account_groups from anon;
revoke insert, update, delete on public.sat_account_groups from authenticated;
grant select on public.sat_account_groups to anon, authenticated;


-- ============================================================================
-- 3. Auditar el resto del esquema por si queda alguna tabla sin RLS
-- ============================================================================
-- Esta consulta DEBE devolver 0 filas. Si devuelve alguna, hay otra tabla
-- pública expuesta y hay que tratarla igual que las de arriba.
--
--   select tablename from pg_tables
--    where schemaname = 'public' and rowsecurity = false;
--
-- Y esta debe devolver sólo los catálogos públicos deliberados
-- (`exchange_rates`, `sat_account_groups`):
--
--   select t.tablename
--     from pg_tables t
--     left join (
--       select tablename, count(*)::int as n from pg_policies
--        where schemaname = 'public' group by tablename
--     ) p on p.tablename = t.tablename
--    where t.schemaname = 'public' and coalesce(p.n, 0) = 0
--    order by 1;
