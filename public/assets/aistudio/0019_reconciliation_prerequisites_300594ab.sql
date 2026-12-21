-- ============================================================================
-- KONTIA — Migración 0019: prerrequisitos para persistir conciliación
-- ----------------------------------------------------------------------------
-- Aplicar después de 0018. Idempotente.
--
-- EL PROBLEMA
--
-- El motor de conciliación produce pólizas con `account_id` y `fiscal_period_id`.
-- Ambas son FK NOT NULL, y **las dos tablas están vacías**:
--
--   chart_of_accounts  0 filas  -> ninguna póliza se puede insertar (FK violado)
--   fiscal_periods     0 filas  -> ninguna sesión de conciliación se puede abrir
--
-- El catálogo contable existía SOLO en el mock (`src/data/mockMexicanData.ts`).
-- Nunca se sembró en la base, así que el motor era funcionalmente inalcanzable.
--
-- POR QUÉ NO SE RESUELVE CON UNA MIGRACIÓN QUE INSERTE LAS CUENTAS
--
-- `chart_of_accounts` es POR ENTIDAD LEGAL:
--   · `organization_id` y `legal_entity_id` son NOT NULL.
--   · UNIQUE (legal_entity_id, account_code).
--
-- Una migración se ejecuta una vez, sobre datos que no existen todavía. Las
-- cuentas tienen que crearse cuando se crea la entidad, no antes. Por eso se
-- expone una FUNCIÓN que se invoca por entidad.
--
-- Y por eso el onboarding necesitará llamarla: una entidad sin catálogo no puede
-- tener pólizas. Queda como dependencia declarada, no como sorpresa.
--
-- LOS CÓDIGOS NO SE INVENTAN
--
-- Salen de `src/data/mockMexicanData.ts`, que es donde estaban definidos. El motor
-- busca estas cuentas POR NOMBRE, así que los nombres importan tanto como los
-- códigos: si no coinciden, el motor cae a `accounts[i]` por posición y produce
-- pólizas contra la cuenta equivocada.

-- ============================================================================
-- 1. Sembrar el catálogo contable estándar de una entidad
-- ============================================================================
-- `security definer` para poder insertar sin depender del rol del llamante (las
-- políticas RLS de `chart_of_accounts` exigen owner/admin/accountant/treasury).
-- Comprueba la autorización explícitamente.
create or replace function public.seed_standard_chart_of_accounts(
    p_organization_id uuid,
    p_legal_entity_id uuid
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_insertadas integer := 0;
begin
    -- Autorización: sólo owner/admin de la organización.
    if not public.has_org_role(p_organization_id, array['owner', 'admin']) then
        raise exception 'No autorizado para inicializar el catálogo de la organización %',
            p_organization_id
            using errcode = '42501';
    end if;

    -- La entidad debe pertenecer a la organización.
    if not exists (
        select 1 from public.legal_entities
         where id = p_legal_entity_id and organization_id = p_organization_id
    ) then
        raise exception 'La entidad % no pertenece a la organización %',
            p_legal_entity_id, p_organization_id
            using errcode = '23503';
    end if;

    -- Catálogo estándar. Los nombres deben coincidir con lo que el motor busca:
    -- 'Bancos', 'Clientes', 'Proveedores', 'IVA Acreditable', 'IVA Trasladado',
    -- 'Comisiones' | 'Gastos'.
    insert into public.chart_of_accounts
        (organization_id, legal_entity_id, account_code, account_name,
         account_type, sat_grouping_code, is_active)
    values
        (p_organization_id, p_legal_entity_id, '112000100000',
         'Bancos Nacionales - BBVA Operativa MXN', 'asset', '102.01', true),
        (p_organization_id, p_legal_entity_id, '115000100000',
         'Clientes Nacionales - Cartera General', 'asset', '105.01', true),
        (p_organization_id, p_legal_entity_id, '211000100000',
         'Proveedores Nacionales - Cuentas por Pagar', 'liability', '201.01', true),
        (p_organization_id, p_legal_entity_id, '118000100000',
         'IVA Acreditable Efectivamente Pagado', 'asset', '118.01', true),
        (p_organization_id, p_legal_entity_id, '218000100000',
         'IVA Trasladado Efectivamente Cobrado', 'liability', '208.01', true),
        (p_organization_id, p_legal_entity_id, '610000100000',
         'Gastos Financieros - Comisiones Bancarias', 'expense', '601.84', true)
    on conflict (legal_entity_id, account_code) do nothing;

    get diagnostics v_insertadas = row_count;
    return v_insertadas;
end;
$$;

comment on function public.seed_standard_chart_of_accounts(uuid, uuid) is
    'Crea el catálogo contable estándar (6 cuentas) para una entidad legal. '
    'Idempotente. Necesario antes de generar pólizas: journal_lines.account_id es '
    'FK NOT NULL y el motor busca las cuentas por nombre.';

revoke all on function public.seed_standard_chart_of_accounts(uuid, uuid) from public;
revoke all on function public.seed_standard_chart_of_accounts(uuid, uuid) from anon;
grant execute on function public.seed_standard_chart_of_accounts(uuid, uuid) to authenticated;
grant execute on function public.seed_standard_chart_of_accounts(uuid, uuid) to service_role;


-- ============================================================================
-- 2. Obtener o crear el periodo fiscal de una fecha
-- ============================================================================
-- `fiscal_periods` no existía para ninguna entidad. Sin él no se puede abrir una
-- sesión de conciliación (`fiscal_period_id` NOT NULL).
--
-- La función es idempotente: devuelve el periodo existente o crea el del mes de
-- la fecha. UNIQUE (legal_entity_id, fiscal_year, month) lo garantiza.
create or replace function public.get_or_create_fiscal_period(
    p_organization_id uuid,
    p_legal_entity_id uuid,
    p_fecha date
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_id uuid;
    v_year integer := extract(year from p_fecha)::integer;
    v_month integer := extract(month from p_fecha)::integer;
begin
    if not public.has_org_role(p_organization_id, array['owner', 'admin', 'accountant']) then
        raise exception 'No autorizado para operar el periodo fiscal de la organización %',
            p_organization_id
            using errcode = '42501';
    end if;

    select id into v_id
      from public.fiscal_periods
     where legal_entity_id = p_legal_entity_id
       and fiscal_year = v_year
       and month = v_month;

    if v_id is not null then
        return v_id;
    end if;

    -- `fiscal_periods` NO tiene columnas de fecha: el periodo se identifica por
    -- (fiscal_year, month). Se comprobó en information_schema; la primera versión
    -- de esta función asumía `period_start`/`period_end` y fallaba con
    -- `42703 column "period_start" does not exist`.
    insert into public.fiscal_periods
        (organization_id, legal_entity_id, fiscal_year, month, status)
    values
        (p_organization_id, p_legal_entity_id, v_year, v_month, 'open')
    on conflict (legal_entity_id, fiscal_year, month) do nothing
    returning id into v_id;

    -- Si otro proceso lo creó entre la consulta y el insert, se lee de nuevo.
    if v_id is null then
        select id into v_id
          from public.fiscal_periods
         where legal_entity_id = p_legal_entity_id
           and fiscal_year = v_year
           and month = v_month;
    end if;

    return v_id;
end;
$$;

comment on function public.get_or_create_fiscal_period(uuid, uuid, date) is
    'Devuelve el periodo fiscal del mes de la fecha, creándolo (status=open) si no '
    'existe. Idempotente por UNIQUE (legal_entity_id, fiscal_year, month).';

revoke all on function public.get_or_create_fiscal_period(uuid, uuid, date) from public;
revoke all on function public.get_or_create_fiscal_period(uuid, uuid, date) from anon;
grant execute on function public.get_or_create_fiscal_period(uuid, uuid, date) to authenticated;
grant execute on function public.get_or_create_fiscal_period(uuid, uuid, date) to service_role;


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Las funciones existen y son security definer:
--   select proname, prosecdef from pg_proc
--    where proname in ('seed_standard_chart_of_accounts','get_or_create_fiscal_period');
--   -- Esperado: ambas con prosecdef = true.
--
-- 2. Sembrar produce 6 cuentas y es idempotente (la segunda vez, 0):
--   select public.seed_standard_chart_of_accounts('<org>','<ent>');  -- 6
--   select public.seed_standard_chart_of_accounts('<org>','<ent>');  -- 0
--
-- 3. El periodo es idempotente:
--   select public.get_or_create_fiscal_period('<org>','<ent>','2026-03-15');
--   select public.get_or_create_fiscal_period('<org>','<ent>','2026-03-20');  -- mismo id
--
-- 4. La autorización se comprueba (con un usuario ajeno debe fallar con 42501).
--   Verificado por test:reconciliation-persist.
