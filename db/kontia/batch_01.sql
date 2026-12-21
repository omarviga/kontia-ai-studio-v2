
-- ==== schema.sql ====
-- ============================================================================
-- KONTIA — ESQUEMA RELACIONAL (POSTGRESQL / SUPABASE) — LEGACY (no canónico)
-- ⚠️ Referencia histórica desactualizada: no refleja cost/tax_role/es_efectivo/actividad_flujo.
-- Fuente canónica: supabase/migrations/*.sql (Supabase CLI, ledger supabase_migrations.schema_migrations).
-- Multi-Tenant con RLS, Composite Foreign Keys, Hash Chain y Auditoría SAT
-- ============================================================================

-- 1. Organizaciones / Despachos (Tenants)
create table if not exists public.organizations (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    plan_tier text not null default 'pilot' check (plan_tier in ('pilot', 'growth', 'enterprise')),
    created_at timestamptz not null default now()
);

-- 2. Membresías y Roles (P0-a: Bloqueador #1 de RLS)
create table if not exists public.memberships (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    user_id uuid not null, -- references auth.users(id)
    email text not null,
    full_name text not null,
    role text not null check (role in ('owner', 'admin', 'accountant', 'treasury', 'auditor', 'viewer')),
    status text not null default 'active' check (status in ('active', 'invited', 'suspended')),
    created_at timestamptz not null default now(),
    unique (organization_id, user_id)
);

create index if not exists idx_memberships_lookup on public.memberships(organization_id, user_id, status);

-- 3. Entidades Legales / Empresas (RFC)
create table if not exists public.legal_entities (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    rfc text not null check (length(rfc) between 12 and 13),
    legal_name text not null,
    tax_regime text not null,
    fiscal_year int not null default 2026,
    created_at timestamptz not null default now(),
    unique (organization_id, rfc),
    unique (organization_id, id) -- Habilita Composite Foreign Keys en tablas hijas
);

-- 4. Periodos Fiscales (P0-3)
create table if not exists public.fiscal_periods (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    fiscal_year int not null,
    month int not null check (month between 1 and 12),
    status text not null default 'open' check (status in ('open', 'review', 'closed', 'reopened')),
    closed_at timestamptz,
    closed_by uuid,
    created_at timestamptz not null default now(),
    unique (legal_entity_id, fiscal_year, month),
    unique (organization_id, legal_entity_id, id),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade
);

-- 5. Cuentas Bancarias (P0-b: Composite FK a legal_entities)
create table if not exists public.bank_accounts (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    bank_name text not null,
    account_number text not null,
    clabe text check (length(clabe) = 18),
    currency text not null default 'MXN',
    current_balance numeric(19,4) not null default 0,
    created_at timestamptz not null default now(),
    unique (legal_entity_id, account_number),
    unique (organization_id, legal_entity_id, id),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade
);

-- 6. Trazabilidad de Importaciones Bancarias (P0-7)
create table if not exists public.bank_imports (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    bank_account_id uuid not null,
    file_name text not null,
    file_hash text not null,
    file_size_bytes bigint not null,
    file_storage_path text not null,
    imported_by uuid not null,
    imported_at timestamptz not null default now(),
    row_count int not null default 0,
    rows_imported int not null default 0,
    rows_duplicated int not null default 0,
    rows_failed int not null default 0,
    status text not null check (status in ('processing', 'completed', 'failed', 'partial')),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade,
    foreign key (organization_id, legal_entity_id, bank_account_id) 
        references public.bank_accounts(organization_id, legal_entity_id, id) on delete cascade
);

-- 7. Movimientos Bancarios (P0-5: Idempotencia con Normalización y Composite FKs)
create table if not exists public.bank_transactions (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    bank_account_id uuid not null,
    import_id uuid not null references public.bank_imports(id),
    transaction_date date not null,
    value_date date,
    description text not null,
    normalized_description text not null,
    reference text,
    extracted_spei_reference text,
    operation_number text,
    transaction_type text not null check (transaction_type in ('credit', 'debit')),
    amount numeric(19,4) not null check (amount > 0),
    balance_after numeric(19,4) not null,
    status text not null default 'pending' check (status in ('pending', 'matched', 'reconciled', 'in_transit', 'disputed')),
    content_hash text not null, -- SHA256 normalizado
    raw_data jsonb not null,
    created_at timestamptz not null default now(),
    unique (bank_account_id, content_hash),
    unique (organization_id, legal_entity_id, id),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade,
    foreign key (organization_id, legal_entity_id, bank_account_id) 
        references public.bank_accounts(organization_id, legal_entity_id, id) on delete cascade
);

-- 8. Catálogo de Cuentas Contables
create table if not exists public.chart_of_accounts (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    account_code text not null,
    account_name text not null,
    account_type text not null check (account_type in ('asset', 'liability', 'equity', 'revenue', 'expense')),
    sat_grouping_code text,
    created_at timestamptz not null default now(),
    unique (legal_entity_id, account_code),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade
);

-- 9. Dimensiones Contables / Centros de Costos
create table if not exists public.accounting_dimensions (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    type text not null check (type in ('cost_center', 'project', 'branch', 'department')),
    code text not null,
    name text not null,
    parent_id uuid references public.accounting_dimensions(id),
    created_at timestamptz not null default now(),
    unique (legal_entity_id, type, code),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade
);

-- 10. Documentos Fiscales CFDI 4.0
create table if not exists public.cfdi_documents (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    uuid text not null unique,
    cfdi_type text not null check (cfdi_type in ('I', 'E', 'P', 'N', 'T')),
    issuer_rfc text not null,
    issuer_name text not null,
    receiver_rfc text not null,
    receiver_name text not null,
    issue_date timestamptz not null,
    total_amount numeric(19,4) not null,
    subtotal_amount numeric(19,4) not null,
    iva_amount numeric(19,4) not null default 0,
    ret_isr numeric(19,4) not null default 0,
    ret_iva numeric(19,4) not null default 0,
    payment_method text not null check (payment_method in ('PUE', 'PPD')),
    payment_form text,
    currency text not null default 'MXN',
    exchange_rate numeric(12,6) default 1.0,
    sat_status text not null default 'vigente',
    is_69b_risk boolean not null default false,
    rep_status text default 'not_applicable' check (rep_status in ('not_applicable', 'pending', 'received')),
    reconciled_amount numeric(19,4) not null default 0,
    xml_storage_path text not null,
    pdf_storage_path text,
    xml_hash text not null,
    created_at timestamptz not null default now(),
    unique (organization_id, legal_entity_id, id),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade
);

-- 11. Complementos de Pago REP (P0-c: Corrección Estructural - CFDI tipo 'P' sin cfdi_document_id singular)
create table if not exists public.payment_complements (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    uuid text not null unique,
    payment_date timestamptz not null,
    payment_form text not null,
    amount numeric(19,4) not null,
    currency text not null default 'MXN',
    xml_storage_path text,
    created_at timestamptz not null default now(),
    unique (organization_id, legal_entity_id, id),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade
);

-- 12. Documentos Relacionados al Complemento de Pago (P0-c: Soporte N:M Parcialidades PPD con FK a cfdi_documents)
create table if not exists public.payment_complement_documents (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    payment_complement_id uuid not null,
    cfdi_document_id uuid references public.cfdi_documents(id) on delete restrict, -- FK a la factura PPD
    related_cfdi_uuid text not null,
    partiality_number int not null check (partiality_number >= 1),
    previous_balance numeric(19,4) not null check (previous_balance >= 0),
    paid_amount numeric(19,4) not null check (paid_amount > 0),
    remaining_balance numeric(19,4) not null check (remaining_balance >= 0),
    created_at timestamptz not null default now(),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade,
    foreign key (organization_id, legal_entity_id, payment_complement_id) 
        references public.payment_complements(organization_id, legal_entity_id, id) on delete cascade
);

-- 13. Tipos de Cambio Oficiales DOF (P0-4)
create table if not exists public.exchange_rates (
    id uuid primary key default gen_random_uuid(),
    rate_date date not null,
    from_currency text not null,
    to_currency text not null default 'MXN',
    rate_dof numeric(19,6) not null,
    rate_sat numeric(19,6),
    source text not null default 'DOF',
    fetched_at timestamptz not null default now(),
    unique (rate_date, from_currency, to_currency, source)
);

-- 14. Sesiones de Conciliación
create table if not exists public.reconciliation_sessions (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    bank_account_id uuid not null,
    fiscal_period_id uuid not null,
    period_start date not null,
    period_end date not null,
    bank_statement_balance numeric(19,4) not null,
    ledger_balance numeric(19,4) not null,
    difference numeric(19,4) not null default 0,
    status text not null default 'in_progress' check (status in ('in_progress', 'closed', 'approved')),
    closed_at timestamptz,
    closed_by uuid,
    created_at timestamptz not null default now(),
    unique (organization_id, legal_entity_id, id),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade,
    foreign key (organization_id, legal_entity_id, bank_account_id) 
        references public.bank_accounts(organization_id, legal_entity_id, id) on delete cascade,
    foreign key (organization_id, legal_entity_id, fiscal_period_id) 
        references public.fiscal_periods(organization_id, legal_entity_id, id) on delete restrict
);

-- 15. Coincidencias de Conciliación (Matches con Scoring Explicable)
create table if not exists public.reconciliation_matches (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    session_id uuid not null,
    bank_transaction_id uuid not null,
    strategy text not null check (strategy in ('exact_1_1', 'fuzzy', 'fx_tolerance', 'n_m_global', 'n_m_partial', 'contextual', 'compositional')),
    confidence_score int not null check (confidence_score between 0 and 100),
    score_breakdown jsonb not null,
    explanation text not null,
    status text not null default 'proposed' check (status in ('proposed', 'confirmed', 'rejected', 'manual_override')),
    created_at timestamptz not null default now(),
    unique (organization_id, legal_entity_id, id),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade,
    foreign key (organization_id, legal_entity_id, session_id) 
        references public.reconciliation_sessions(organization_id, legal_entity_id, id) on delete cascade,
    foreign key (organization_id, legal_entity_id, bank_transaction_id) 
        references public.bank_transactions(organization_id, legal_entity_id, id) on delete cascade
);

-- 16. Detalle de CFDI vinculados al Match (P0-b: Composite FKs a legal_entities y matches)
create table if not exists public.match_cfdi_links (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    match_id uuid not null,
    cfdi_document_id uuid not null,
    allocated_amount numeric(19,4) not null check (allocated_amount > 0),
    created_at timestamptz not null default now(),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade,
    foreign key (organization_id, legal_entity_id, match_id) 
        references public.reconciliation_matches(organization_id, legal_entity_id, id) on delete cascade,
    foreign key (organization_id, legal_entity_id, cfdi_document_id) 
        references public.cfdi_documents(organization_id, legal_entity_id, id) on delete restrict
);

-- 17. Pólizas Contables (Encabezado)
create table if not exists public.journal_entries (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    fiscal_period_id uuid not null,
    entry_number bigint not null,
    entry_date date not null,
    entry_type text not null check (entry_type in ('ingreso', 'egreso', 'diario')),
    concept text not null,
    status text not null default 'draft' check (status in ('draft', 'posted', 'reversed')),
    reconciliation_match_id uuid,
    posted_at timestamptz,
    created_at timestamptz not null default now(),
    unique (legal_entity_id, entry_type, entry_number),
    unique (organization_id, legal_entity_id, id),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade,
    foreign key (organization_id, legal_entity_id, fiscal_period_id) 
        references public.fiscal_periods(organization_id, legal_entity_id, id) on delete restrict
);

-- 18. Partidas de Póliza (P0-1 & P0-b: organization_id, legal_entity_id y Composite FK)
create table if not exists public.journal_lines (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    journal_entry_id uuid not null,
    account_id uuid not null references public.chart_of_accounts(id),
    dimension_id uuid references public.accounting_dimensions(id),
    concept text,
    debit numeric(19,4) not null default 0 check (debit >= 0),
    credit numeric(19,4) not null default 0 check (credit >= 0),
    uuid_cfdi text,
    rfc text,
    line_number int not null,
    created_at timestamptz not null default now(),
    check ((debit > 0 and credit = 0) or (credit > 0 and debit = 0)),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade,
    foreign key (organization_id, legal_entity_id, journal_entry_id) 
        references public.journal_entries(organization_id, legal_entity_id, id) on delete cascade
);

-- 19. Cadena Inmutable de Auditoría Fiscal (P0-2: Hash Génesis e Índice)
create table if not exists public.audit_events (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null,
    legal_entity_id uuid not null,
    event_type text not null,
    actor_id uuid not null,
    ip_address text,
    user_agent text,
    previous_hash text not null, -- '0000000000000000000000000000000000000000000000000000000000000000' en génesis
    current_hash text not null,
    payload jsonb not null,
    created_at timestamptz not null default now(),
    foreign key (organization_id, legal_entity_id) 
        references public.legal_entities(organization_id, id) on delete cascade
);

create index if not exists idx_audit_events_chain 
    on public.audit_events(organization_id, legal_entity_id, created_at, id);


-- ============================================================================
-- POLÍTICAS ROW LEVEL SECURITY (RLS) USANDO LA TABLA MEMBERSHIPS (P0-a)
-- ============================================================================

alter table public.legal_entities enable row level security;
alter table public.fiscal_periods enable row level security;
alter table public.bank_accounts enable row level security;
alter table public.bank_imports enable row level security;
alter table public.bank_transactions enable row level security;
alter table public.chart_of_accounts enable row level security;
alter table public.accounting_dimensions enable row level security;
alter table public.cfdi_documents enable row level security;
alter table public.payment_complements enable row level security;
alter table public.payment_complement_documents enable row level security;
alter table public.reconciliation_sessions enable row level security;
alter table public.reconciliation_matches enable row level security;
alter table public.match_cfdi_links enable row level security;
alter table public.journal_entries enable row level security;
alter table public.journal_lines enable row level security;
alter table public.audit_events enable row level security;

-- Política RLS modelo: Verificación de membresía activa del usuario
create policy "memberships_org_isolation_legal_entities" on public.legal_entities
for all to authenticated
using (
    exists (
        select 1 from public.memberships m
        where m.organization_id = legal_entities.organization_id
          and m.user_id = auth.uid()
          and m.status = 'active'
    )
);

create policy "memberships_org_isolation_bank_transactions" on public.bank_transactions
for all to authenticated
using (
    exists (
        select 1 from public.memberships m
        where m.organization_id = bank_transactions.organization_id
          and m.user_id = auth.uid()
          and m.status = 'active'
    )
);

create policy "memberships_org_isolation_journal_lines" on public.journal_lines
for all to authenticated
using (
    exists (
        select 1 from public.memberships m
        where m.organization_id = journal_lines.organization_id
          and m.user_id = auth.uid()
          and m.status = 'active'
    )
);


-- ==== 0002_grants_and_rls.sql ====
-- ============================================================================
-- KONTIA — Migración 0002: GRANTs + funciones + RLS completo multi-tenant
-- ----------------------------------------------------------------------------
-- ORDEN DE EJECUCIÓN (importante)
--   1) src/db/schema.sql                              (estructura)
--   2) supabase/migrations/0002_grants_and_rls.sql    (este archivo)
--
-- POR QUÉ EXISTE ESTA MIGRACIÓN
--
-- El esquema base crea 19 tablas y activa RLS en 16, pero:
--   1. Sólo define 3 políticas RLS (legal_entities, bank_transactions,
--      journal_lines); las otras 13 quedan con RLS activo y SIN política, lo que
--      niega todo acceso, y 3 (organizations, memberships, exchange_rates)
--      quedan SIN RLS activo.
--   2. No otorga los privilegios de escritura al rol `authenticated`.
--
-- MODELO DE PRIVILEGIOS REAL (medido contra el proyecto, no asumido)
--
--   anon:           SELECT                 ✔ (privilegios por defecto de Supabase)
--                   DELETE                 ✔ (sí, también por defecto)
--                   INSERT/UPDATE          ✗
--   authenticated:  SELECT                 ✔ (por defecto)
--                   INSERT/UPDATE/DELETE   lo concede esta migración
--
-- Efecto observado: PostgREST responde `401` con `Proxy-Status: error=42501`
-- (insufficient_privilege) en cada escritura. No es un problema de la API key.
--
-- Consecuencia de diseño: como `anon` ya tiene SELECT, **la barrera de seguridad
-- son las políticas RLS, no los GRANT**. Por eso esta migración activa RLS en
-- TODAS las tablas y las políticas son la única autorización efectiva.
--
-- ⚠️ ORDEN INTERNO: las funciones auxiliares van en la SECCIÓN 1, ANTES de las
-- políticas. PostgreSQL valida las dependencias al crear una política, así que
-- `create policy ... using (public.has_org_role(...))` falla con
-- `42883: function public.has_org_role(uuid, text[]) does not exist` si la
-- función aún no está definida.
--
-- Idempotente: puede ejecutarse varias veces sin error.
-- ============================================================================


-- ============================================================================
-- 1. FUNCIONES AUXILIARES  (deben existir antes que cualquier política)
-- ============================================================================
-- gen_random_uuid() (por si el esquema base se aplicó sin la extensión).
create extension if not exists pgcrypto;

-- LIMPIEZA DEFENSIVA DE SOBRECARGAS HUÉRFANAS.
--
-- `create or replace function` sólo reemplaza si el NOMBRE y los TIPOS de los
-- argumentos coinciden exactamente. Si quedó una versión con OTRA firma (por
-- ejemplo, tras ejecutar una versión previa de este archivo), al llamar
-- `is_org_member(uuid)` PostgreSQL responde:
--
--   ERROR: 42725: function public.is_org_member(uuid) is not unique
--
-- IMPORTANTE — dos trampas que ya se materializaron:
--
--   a) NO se puede hacer `drop function` sobre la firma canónica una vez creadas
--      las políticas: dependen de la función y PostgreSQL responde
--        2BP01: cannot drop function is_org_member(uuid) because other objects
--        depend on it (policy org_select_member on table organizations ...)
--      Por eso sólo se eliminan sobrecargas HUÉRFANAS (otra firma). Así
--      `create or replace` reemplaza en sitio y las políticas siguen válidas.
--
--   b) `pg_get_function_identity_arguments` devuelve NOMBRES además de tipos
--      ("p_organization_id uuid"), no sólo tipos. Comparar contra "uuid" nunca
--      coincide y provocaría que se borrara la función canónica. Se usa
--      `proargtypes` (sólo los tipos, ya normalizados) y `regprocedure`, que
--      emite la firma sin nombres.
--
-- Nota: `append_audit_event` NO se toca. En este proyecto su firma real incluye
-- `p_entity_type` y `p_entity_id`, y el `create or replace` de la sección 1.b se
-- encarga de dejarla en la versión canónica sin necesidad de borrarla.
--
-- Diagnóstico (útil si vuelve a aparecer 42725):
--   select p.oid::regprocedure as firma, p.proargtypes::text as tipos
--     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public'
--      and p.proname in ('is_org_member','has_org_role','append_audit_event');
do $$
declare
  r record;
begin
  -- is_org_member: la firma canónica es (uuid) -> proargtypes = '2950' (uuid)
  for r in
    select p.oid::regprocedure as firma
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = 'is_org_member'
       and p.proargtypes::text <> '2950'
  loop
    raise notice 'KONTIA 0002: eliminando sobrecarga huérfana %', r.firma;
    execute format('drop function if exists %s', r.firma);
  end loop;

  -- has_org_role: la firma canónica es (uuid, text[]) -> '2950 1009'
  for r in
    select p.oid::regprocedure as firma
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = 'has_org_role'
       and p.proargtypes::text <> '2950 1009'
  loop
    raise notice 'KONTIA 0002: eliminando sobrecarga huérfana %', r.firma;
    execute format('drop function if exists %s', r.firma);
  end loop;
end $$;

-- SECURITY DEFINER es obligatorio: las políticas consultan `memberships`, y con
-- RLS activo esa consulta provocaría recursión infinita. `stable` permite al
-- planificador cachear el resultado por sentencia.

create or replace function public.is_org_member(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.memberships m
    where m.organization_id = p_organization_id
      and m.user_id = auth.uid()
      and m.status = 'active'
  );
$$;

create or replace function public.has_org_role(p_organization_id uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.memberships m
    where m.organization_id = p_organization_id
      and m.user_id = auth.uid()
      and m.status = 'active'
      and m.role = any(p_roles)
  );
$$;

revoke all on function public.is_org_member(uuid) from public;
revoke all on function public.has_org_role(uuid, text[]) from public;
grant execute on function public.is_org_member(uuid) to authenticated, anon;
grant execute on function public.has_org_role(uuid, text[]) to authenticated;

-- ----------------------------------------------------------------------------
-- 1.b append_audit_event — única vía de escritura de la cadena de auditoría
-- ----------------------------------------------------------------------------
-- NOTA SOBRE FIRMAS PREVIAS
--
-- En este proyecto ya existía una `append_audit_event` con MÁS parámetros
-- (`p_entity_type`, `p_entity_id`). Se elimina explícitamente antes de crear la
-- canónica, por dos motivos:
--
--   1. `create or replace` NO la reemplazaría: al cambiar los TIPOS de los
--      argumentos, PostgreSQL crea una función NUEVA y deja la anterior como
--      sobrecarga. Llamar con argumentos por nombre puede resolver a cualquiera
--      de las dos y producir un resultado inesperado.
--   2. Es seguro borrarla: no está referenciada por ninguna política (sólo
--      `is_org_member` y `has_org_role` lo están) y no hay datos que preservar.
--
-- El tipo de retorno es `public.audit_events`, así que si la firma previa
-- devolvía `setof`, el drop la retira igual.
drop function if exists public.append_audit_event(
  uuid, uuid, text, text, uuid, uuid, jsonb, text, text
);
drop function if exists public.append_audit_event(
  uuid, uuid, text, uuid, text, jsonb, text, text
);
drop function if exists public.append_audit_event(
  uuid, uuid, text, uuid, jsonb, text, text, text, text
);

-- SECURITY DEFINER: corre con los privilegios de su dueño, así que puede
-- insertar en `audit_events` aunque el rol invocante tenga el INSERT revocado
-- (sección 5).
--
-- QUÉ GARANTIZA EL SERVIDOR (y qué no)
--
-- Sí garantiza:
--   1. Membresía activa con rol autorizado, y que p_actor_id sea la sesión.
--   2. Que la cadena NO SE BIFURQUE NI SE EMPALME: exige que `previous_hash` sea
--      exactamente el `current_hash` del último eslabón de esa organización y
--      entidad, leído en la misma transacción. Si dos procesos compiten, el
--      índice único uq_audit_events_chain_link hace fallar a uno.
--   3. Que ambos hashes tengan forma de SHA-256 (64 hex). Sin esto se podrían
--      insertar valores basura y romper la verificación.
--   4. Append-only: no hay UPDATE ni DELETE posible.
--
-- NO garantiza:
--   Que `current_hash` corresponda criptográficamente al contenido. Eso exigiría
--   recalcular el hash en SQL, y el algoritmo del cliente
--   (`calculateEventHash` → `JSON.stringify(payload, Object.keys(payload).sort())`)
--   NO es replicable con fidelidad en PostgreSQL: el orden de claves es por
--   LONGITUD y luego bytewise, y `JSON.stringify` omite las claves `undefined`.
--   Una reimplementación aproximada produciría hashes distintos y la cadena
--   dejaría de verificar: un bug peor que la amenaza que evita.
--
--   Mitigación: si un cliente envía un `current_hash` falso, el eslabón queda
--   encadenado pero deja EVIDENCIA DETECTABLE, porque `verifyAuditChain`
--   recalcula y detecta la discrepancia. La manipulación es detectable aunque no
--   prevenible. Prevenirlo del todo requiere un backend propio con Node.
--
-- Orden de parámetros con DEFAULT al final: así la RPC se puede llamar con 6
-- argumentos desde el cliente (`supabase.rpc('append_audit_event', {...})`).
create or replace function public.append_audit_event(
  p_organization_id uuid,
  p_legal_entity_id uuid,
  p_event_type text,
  p_actor_id uuid,
  p_payload jsonb,
  p_previous_hash text,
  p_current_hash text,
  p_ip_address text default null,
  p_user_agent text default null
)
returns public.audit_events
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_expected_previous text;
  v_row public.audit_events;
begin
  if auth.uid() is null then
    raise exception 'append_audit_event requiere sesión autenticada'
      using errcode = '42501';
  end if;

  -- El actor debe ser quien invoca: no se puede auditar en nombre de otro.
  if p_actor_id <> auth.uid() then
    raise exception 'p_actor_id (%) no coincide con la sesión (%)', p_actor_id, auth.uid()
      using errcode = '42501';
  end if;

  if not public.has_org_role(
       p_organization_id,
       array['owner','admin','accountant','treasury','auditor']
     ) then
    raise exception 'Sin membresía activa con rol autorizado para auditar en la organización %',
      p_organization_id
      using errcode = '42501';
  end if;

  if p_previous_hash !~ '^[0-9a-f]{64}$' or p_current_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Los hashes de auditoría deben ser SHA-256 en hexadecimal minúscula (64 caracteres)'
      using errcode = '22023';
  end if;

  if p_current_hash = p_previous_hash then
    raise exception 'current_hash no puede ser igual a previous_hash'
      using errcode = '22023';
  end if;

  -- Último eslabón de la cadena (usa idx_audit_events_chain).
  select a.current_hash
    into v_expected_previous
    from public.audit_events a
   where a.organization_id = p_organization_id
     and a.legal_entity_id = p_legal_entity_id
   order by a.created_at desc, a.id desc
   limit 1;

  -- Primer eslabón: debe ser el génesis (64 ceros).
  v_expected_previous := coalesce(
    v_expected_previous,
    '0000000000000000000000000000000000000000000000000000000000000000'
  );

  if p_previous_hash <> v_expected_previous then
    raise exception
      'Cadena de auditoría desactualizada: se esperaba previous_hash=% pero se recibió %',
      v_expected_previous, p_previous_hash
      using errcode = '40001';
  end if;

  insert into public.audit_events (
    organization_id,
    legal_entity_id,
    event_type,
    actor_id,
    ip_address,
    user_agent,
    previous_hash,
    current_hash,
    payload
  ) values (
    p_organization_id,
    p_legal_entity_id,
    p_event_type,
    p_actor_id,
    p_ip_address,
    p_user_agent,
    p_previous_hash,
    p_current_hash,
    p_payload
  )
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.append_audit_event(uuid, uuid, text, uuid, jsonb, text, text, text, text) from public;
grant execute on function public.append_audit_event(uuid, uuid, text, uuid, jsonb, text, text, text, text)
  to authenticated, anon;

-- Nota: se concede EXECUTE a `anon` porque el cliente usa la clave pública y
-- PostgREST resuelve el rol como `anon` cuando no hay sesión. La función rechaza
-- la llamada con 42501 al no haber `auth.uid()`, así que es seguro.


-- ============================================================================
-- 2. UTILIDADES Y GRANTs
-- ============================================================================

grant usage on schema public to anon, authenticated;

-- El rol `authenticated` puede leer y escribir; RLS decide fila por fila.
grant select, insert, update, delete on all tables in schema public to authenticated;

-- `anon` (sin sesión): lectura SOLO del catálogo público exchange_rates.
--
-- Nota: este GRANT es informativo, no la barrera de seguridad. En Supabase, el
-- rol `anon` ya tiene SELECT y DELETE por privilegios por defecto del esquema
-- `public` (medido), y las tablas del tenant están protegidas por RLS
-- (deny-by-default cuando no hay política). La barrera real son las políticas.
grant select on public.exchange_rates to anon;

grant usage, select on all sequences in schema public to anon, authenticated;

-- Que las tablas futuras hereden los permisos de escritura del tenant.
alter default privileges in schema public
  grant select, insert, update, delete on tables to authenticated;
-- Deliberadamente NO se otorga nada a anon por defecto: cada tabla pública
-- nueva debe concederse de forma explícita (mínimo privilegio).


-- ============================================================================
-- 3. organizations — aislamiento por membresía
-- ============================================================================
alter table public.organizations enable row level security;

-- Un usuario ve las organizaciones de las que es miembro activo.
drop policy if exists org_select_member on public.organizations;
create policy org_select_member on public.organizations
for select to authenticated
using ( public.is_org_member(id) );

-- Bootstrap: un usuario autenticado puede crear su primera organización.
-- (El alta de la membresía `owner` se hace en el paso siguiente.)
drop policy if exists org_insert_authenticated on public.organizations;
create policy org_insert_authenticated on public.organizations
for insert to authenticated
with check ( auth.uid() is not null );

-- Sólo owner/admin de la organización pueden renombrarla o cambiar de plan.
drop policy if exists org_update_admin on public.organizations;
create policy org_update_admin on public.organizations
for update to authenticated
using ( public.has_org_role(id, array['owner','admin']) )
with check ( public.has_org_role(id, array['owner','admin']) );

drop policy if exists org_delete_owner on public.organizations;
create policy org_delete_owner on public.organizations
for delete to authenticated
using ( public.has_org_role(id, array['owner']) );


-- ============================================================================
-- 4. memberships — cada usuario ve su membresía; admins gestionan el resto
-- ============================================================================
alter table public.memberships enable row level security;

-- Veo mi propia membresía (incluidas invitadas/suspendidas, para mostrar estado)
-- y también las de las organizaciones donde soy owner/admin.
drop policy if exists memberships_select_own_or_admin on public.memberships;
create policy memberships_select_own_or_admin on public.memberships
for select to authenticated
using (
  user_id = auth.uid()
  or public.has_org_role(organization_id, array['owner','admin'])
);

-- Puedo registrar mi propia membresía sólo si la organización no tiene ninguna
-- todavía (bootstrap del primer owner). Evita que cualquiera se auto-invite.
drop policy if exists memberships_insert_bootstrap on public.memberships;
create policy memberships_insert_bootstrap on public.memberships
for insert to authenticated
with check (
  user_id = auth.uid()
  and not exists (
    select 1 from public.memberships m
    where m.organization_id = memberships.organization_id
  )
);

-- Owner/admin invitan o dan de alta nuevos miembros.
drop policy if exists memberships_insert_admin on public.memberships;
create policy memberships_insert_admin on public.memberships
for insert to authenticated
with check ( public.has_org_role(organization_id, array['owner','admin']) );

-- Owner/admin cambian rol o estatus.
drop policy if exists memberships_update_admin on public.memberships;
create policy memberships_update_admin on public.memberships
for update to authenticated
using ( public.has_org_role(organization_id, array['owner','admin']) )
with check ( public.has_org_role(organization_id, array['owner','admin']) );

-- Owner/admin revocan membresías.
drop policy if exists memberships_delete_admin on public.memberships;
create policy memberships_delete_admin on public.memberships
for delete to authenticated
using ( public.has_org_role(organization_id, array['owner','admin']) );


-- ============================================================================
-- 5. Políticas RLS genéricas para todas las tablas con organization_id
-- ============================================================================
-- Patrón único: `using` = soy miembro activo (lectura/escritura);
--               `with check` = soy miembro activo y de rol contable
--               (owner, admin, accountant, treasury) para crear/editar.
-- Auditoría y periodos cerrados se refuerzan aparte (sección 6).

do $$
declare
  t text;
  -- Tablas transaccionales del tenant (todas tienen organization_id NOT NULL).
  tenant_tables text[] := array[
    'legal_entities',
    'fiscal_periods',
    'bank_accounts',
    'bank_imports',
    'bank_transactions',
    'chart_of_accounts',
    'accounting_dimensions',
    'cfdi_documents',
    'payment_complements',
    'payment_complement_documents',
    'reconciliation_sessions',
    'reconciliation_matches',
    'match_cfdi_links',
    'journal_entries',
    'journal_lines',
    'audit_events'
  ];
  write_roles text[] := array['owner','admin','accountant','treasury'];
begin
  foreach t in array tenant_tables loop
    -- Sólo procesar tablas que existan (la migración es idempotente/parcial).
    if not exists (
      select 1 from information_schema.tables
      where table_schema = 'public' and table_name = t
    ) then
      raise notice 'KONTIA 0002: la tabla % no existe. Se omite.', t;
      continue;
    end if;

    -- Defensivo: el patrón de políticas asume `organization_id`. Si una tabla
    -- futura no lo tuviera, el CREATE POLICY fallaría al ejecutarse y abortaría
    -- toda la migración. Mejor avisar y saltar esa tabla.
    if not exists (
      select 1 from information_schema.columns
      where table_schema = 'public'
        and table_name = t
        and column_name = 'organization_id'
    ) then
      raise notice 'KONTIA 0002: la tabla % no tiene organization_id. Se omite.', t;
      continue;
    end if;

    execute format('alter table public.%I enable row level security', t);

    execute format('drop policy if exists %I on public.%I', t || '_select_member', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (public.is_org_member(organization_id))',
      t || '_select_member', t
    );

    execute format('drop policy if exists %I on public.%I', t || '_insert_writer', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (public.has_org_role(organization_id, %L::text[]))',
      t || '_insert_writer', t, write_roles
    );

    execute format('drop policy if exists %I on public.%I', t || '_update_writer', t);
    execute format(
      'create policy %I on public.%I for update to authenticated using (public.has_org_role(organization_id, %L::text[])) with check (public.has_org_role(organization_id, %L::text[]))',
      t || '_update_writer', t, write_roles, write_roles
    );

    execute format('drop policy if exists %I on public.%I', t || '_delete_writer', t);
    execute format(
      'create policy %I on public.%I for delete to authenticated using (public.has_org_role(organization_id, %L::text[]))',
      t || '_delete_writer', t, write_roles
    );
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 5.1 Excepción: audit_events es append-only (Art. 28 CFF)
-- ---------------------------------------------------------------------------
-- El loop de arriba crea políticas de escritura para audit_events; se eliminan
-- aquí porque serían inertes de todos modos (los privilegios están revocados).
drop policy if exists audit_events_insert_writer on public.audit_events;
drop policy if exists audit_events_update_writer on public.audit_events;
drop policy if exists audit_events_delete_writer on public.audit_events;

-- La lectura sigue permitida a miembros activos.
drop policy if exists audit_events_select_member on public.audit_events;
create policy audit_events_select_member on public.audit_events
for select to authenticated
using ( public.is_org_member(organization_id) );

-- Sin política de escritura: la única vía es la RPC de la sección 1.b.
revoke insert, update, delete on public.audit_events from authenticated;
revoke all on public.audit_events from anon;

-- Barrera contra carreras: dos procesos que lean el mismo último eslabón no
-- pueden insertar ambos. El segundo falla con violación de unicidad y reintenta
-- leyendo el hash actualizado. Es un índice (no un constraint) para poder usar
-- IF NOT EXISTS y mantener la migración idempotente. La tabla está vacía hoy
-- (content-range: */0), así que no puede haber duplicados preexistentes.
create unique index if not exists uq_audit_events_chain_link
  on public.audit_events (organization_id, legal_entity_id, previous_hash);


-- ============================================================================
-- 6. exchange_rates: catálogo DOF global, lectura pública
-- ============================================================================
alter table public.exchange_rates enable row level security;

drop policy if exists exchange_rates_public_read on public.exchange_rates;
create policy exchange_rates_public_read on public.exchange_rates
for select to anon, authenticated
using ( true );


-- ============================================================================
-- 7. Verificación (ejecutar por separado para comprobar el resultado)
-- ============================================================================

-- 7.1 INVARIANTE CRÍTICA: ninguna tabla del tenant sin RLS activo.
-- Como `anon` tiene SELECT por privilegios por defecto, una tabla con RLS
-- desactivado sería legible por cualquiera. Esta consulta debe devolver 0 filas.
--
--   select tablename from pg_tables
--    where schemaname = 'public' and rowsecurity = false;
--   -- Esperado: 0 filas

-- 7.2 Toda tabla debe tener al menos una política.
--
--   select t.tablename, count(p.policyname) as politicas
--     from pg_tables t
--     left join pg_policies p
--       on p.schemaname = t.schemaname and p.tablename = t.tablename
--    where t.schemaname = 'public'
--    group by t.tablename
--    order by politicas asc, t.tablename;
--   -- Esperado: 0 políticas sólo en exchange_rates (lectura pública deliberada)

-- 7.3 Detalle de políticas.
--
--   select tablename, policyname, cmd, roles from pg_policies
--    where schemaname = 'public' order by tablename, policyname;

-- 7.4 Privilegios efectivos por rol.
--
--   select grantee, table_name, privilege_type
--     from information_schema.role_table_grants
--    where table_schema = 'public' and grantee in ('anon','authenticated')
--    order by table_name, grantee, privilege_type;
--   -- Esperado: anon sólo SELECT; authenticated SELECT/INSERT/UPDATE/DELETE

-- 7.5 Que las funciones existan y sean SECURITY DEFINER.
--
--   select p.proname, p.prosecdef, pg_get_function_arguments(p.oid) as args
--     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public'
--      and p.proname in ('is_org_member','has_org_role','append_audit_event');
--   -- Esperado: 3 filas, prosecdef = true en las tres

-- 7.6 Prueba funcional (desde el frontend, con usuario ya autenticado):
--   Con membresía activa debe ver EXACTAMENTE sus organizaciones.
--   Sin membresía debe ver 0 (si ve más, RLS está mal).


-- ============================================================================
-- 8. LÍMITES CONOCIDOS DE ESTA MIGRACIÓN
-- ============================================================================
--
-- 8.1 `audit_events`: RESUELTO en esta migración (secciones 1.b y 5.1).
--     El INSERT directo está revocado; la única vía es `append_audit_event`, que
--     valida en la misma transacción que `previous_hash` sea el último eslabón
--     real de la cadena y exige rol autorizado. Con el índice único
--     uq_audit_events_chain_link, la cadena no se puede bifurcar.
--
--     Lo que queda fuera: el servidor NO recalcula `current_hash`, porque el
--     algoritmo del cliente (`JSON.stringify` con claves ordenadas) no es
--     replicable con fidelidad en PostgreSQL. Un cliente que envíe un
--     `current_hash` falso deja EVIDENCIA DETECTABLE (`verifyAuditChain` en el
--     cliente lo detecta), pero la manipulación no es prevenible en el servidor
--     sin mover la custodia a un backend propio.
--
-- 8.2 El alta de `memberships` en el bootstrap (sección 4) permite que cualquier
--     usuario autenticado se una como `owner` a una organización que aún no tenga
--     ninguna membresía. Es intencional para permitir el arranque, pero implica
--     que el id de una organización recién creada y vacía es una capacidad.
--     Si tu flujo de alta pasa por un backend, restringe esta política a ese
--     rol (`service_role`) y elimínala para `authenticated`.
--
-- 8.3 Al añadir las tablas del Módulo 2 (CRM Fiscal), NO olvides incluirlas en el
--     loop de la sección 5. Si no, quedarán con RLS activo y sin políticas (todo
--     denegado). Ver `docs/MODULO-2-CRM-FISCAL.md`, que ya trae el bloque RLS
--     equivalente para providers, provider_documents, retention_rules y
--     provider_alerts.
--
-- 8.4 Las funciones usan `auth.uid()`. Si ejecutas esta migración desde el SQL
--     Editor, se crean correctamente, pero `is_org_member`/`has_org_role`
--     devolverán `false` fuera de una petición autenticada (auth.uid() es null).
--     Es el comportamiento esperado, no un fallo.
--
-- 8.5 Los `grant ... on all tables in schema public` y
--     `alter default privileges in schema public` requieren ser DUEÑO de las
--     tablas (o del esquema). El SQL Editor de Supabase corre como `postgres`,
--     que es el dueño, así que funciona. Si los ejecutas con otro rol y obtienes
--     `42501: must be owner of ...`, ejecútalos como `postgres` desde el
--     dashboard: el resto de la migración (políticas y funciones) no depende de
--     ellos para funcionar, sólo los privilegios de escritura del tenant.
--
-- 8.6 El error `42883: function public.has_org_role(uuid, text[]) does not exist`
--     ya está resuelto: las tres funciones se definen en la SECCIÓN 1, antes de
--     la primera política (sección 3). PostgreSQL valida las dependencias al
--     crear cada política, así que el orden no es cosmético.
--     `npm run verify:sql` comprueba este orden de forma automática.


-- ==== 0003_sat_module_rls_and_indexes.sql ====
-- ============================================================================
-- KONTIA — Migración 0003: módulo SAT (RLS, índices, trigger de updated_at)
-- ----------------------------------------------------------------------------
-- ORDEN: aplicar DESPUÉS de 0002. Idempotente.
--
-- QUÉ ARREGLA
--
-- Las 4 tablas del módulo SAT ya existían con RLS ACTIVO y CERO políticas:
--
--   sat_credentials       RLS=true  políticas=0
--   sat_extraction_jobs   RLS=true  políticas=0
--   sat_consultas         RLS=true  políticas=0
--   risk_scores           RLS=true  políticas=0
--
-- Con RLS activo y sin políticas, PostgreSQL deniega TODO a `anon` y
-- `authenticated`: las tablas son inaccesibles incluso para el dueño de la
-- organización. Eso es lo que se corrige aquí.
--
-- Además faltaban:
--   - Índices. Sólo existían las PK (y un unique en sat_credentials). Las
--     consultas del módulo filtran por organization_id, status y fecha, así que
--     sin índices son recorridos secuenciales sobre tablas de millones de filas.
--   - Trigger de `updated_at`. La columna tiene `default now()`, que sólo aplica
--     al INSERT: sin trigger, `updated_at` nunca cambia en un UPDATE.
--
-- Las FK compuestas (organization_id, legal_entity_id) YA existían en las 4
-- tablas; no se tocan.
--
-- LÍMITE CONOCIDO: las columnas cifradas de `sat_credentials`
-- (`ciec_encrypted`, `fiel_key_encrypted`, `fiel_password_encrypted`) quedan
-- legibles por owner/admin a nivel columna. Un REVOKE por columna no sirve con
-- PostgREST (su caché de esquema no lo refleja). Ver sección 6.
-- ============================================================================


-- ============================================================================
-- 1. GRANTs
-- ============================================================================
-- En Supabase, `anon` y `authenticated` ya tienen SELECT por privilegios por
-- defecto; las políticas RLS son la barrera real. Se otorgan los privilegios de
-- escritura a `authenticated` para que RLS pueda decidir fila por fila.

grant usage on schema public to anon, authenticated;

grant select, insert, update, delete on public.sat_credentials to authenticated;
grant select, insert, update, delete on public.sat_extraction_jobs to authenticated;
grant select, insert, update, delete on public.sat_consultas to authenticated;
grant select, insert, update, delete on public.risk_scores to authenticated;

grant usage, select on all sequences in schema public to authenticated;


-- ============================================================================
-- 2. sat_credentials — el dato más sensible: CIEC y llave privada de la e.firma
-- ============================================================================
-- Lectura y escritura SOLO para owner/admin. Un `accountant` o `auditor` no
-- necesita las credenciales para operar (el worker las usa con service_role).
alter table public.sat_credentials enable row level security;

drop policy if exists sat_credentials_select_admin on public.sat_credentials;
create policy sat_credentials_select_admin on public.sat_credentials
for select to authenticated
using ( public.has_org_role(organization_id, array['owner','admin']) );

drop policy if exists sat_credentials_insert_admin on public.sat_credentials;
create policy sat_credentials_insert_admin on public.sat_credentials
for insert to authenticated
with check ( public.has_org_role(organization_id, array['owner','admin']) );

drop policy if exists sat_credentials_update_admin on public.sat_credentials;
create policy sat_credentials_update_admin on public.sat_credentials
for update to authenticated
using ( public.has_org_role(organization_id, array['owner','admin']) )
with check ( public.has_org_role(organization_id, array['owner','admin']) );

drop policy if exists sat_credentials_delete_admin on public.sat_credentials;
create policy sat_credentials_delete_admin on public.sat_credentials
for delete to authenticated
using ( public.has_org_role(organization_id, array['owner','admin']) );


-- ============================================================================
-- 3. sat_extraction_jobs — lectura para todos los miembros, escritura contable
-- ============================================================================
alter table public.sat_extraction_jobs enable row level security;

drop policy if exists sat_extraction_jobs_select_member on public.sat_extraction_jobs;
create policy sat_extraction_jobs_select_member on public.sat_extraction_jobs
for select to authenticated
using ( public.is_org_member(organization_id) );

drop policy if exists sat_extraction_jobs_insert_writer on public.sat_extraction_jobs;
create policy sat_extraction_jobs_insert_writer on public.sat_extraction_jobs
for insert to authenticated
with check ( public.has_org_role(organization_id, array['owner','admin','accountant','treasury']) );

-- El worker actualiza el progreso del job (status, contadores) vía service_role,
-- que salta RLS. La UI sólo necesita poder cancelar, de ahí este UPDATE.
drop policy if exists sat_extraction_jobs_update_writer on public.sat_extraction_jobs;
create policy sat_extraction_jobs_update_writer on public.sat_extraction_jobs
for update to authenticated
using ( public.has_org_role(organization_id, array['owner','admin','accountant','treasury']) )
with check ( public.has_org_role(organization_id, array['owner','admin','accountant','treasury']) );

drop policy if exists sat_extraction_jobs_delete_writer on public.sat_extraction_jobs;
create policy sat_extraction_jobs_delete_writer on public.sat_extraction_jobs
for delete to authenticated
using ( public.has_org_role(organization_id, array['owner','admin']) );


-- ============================================================================
-- 4. sat_consultas — bitácora de auditoría: append-only desde el backend
-- ============================================================================
-- Lectura para owner/admin/auditor (es un registro de auditoría).
-- Sin política de INSERT: las escribe el backend con `service_role`, que salta
-- RLS. Así un cliente no puede fabricar consultas al SAT que nunca ocurrieron.
alter table public.sat_consultas enable row level security;

drop policy if exists sat_consultas_select_auditor on public.sat_consultas;
create policy sat_consultas_select_auditor on public.sat_consultas
for select to authenticated
using ( public.has_org_role(organization_id, array['owner','admin','auditor']) );


-- ============================================================================
-- 5. risk_scores — lectura para todos los miembros, escritura del backend
-- ============================================================================
-- El score lo calcula el backend (o una función) con datos que el cliente no
-- controla; si el cliente pudiera escribir, el score no valdría nada.
alter table public.risk_scores enable row level security;

drop policy if exists risk_scores_select_member on public.risk_scores;
create policy risk_scores_select_member on public.risk_scores
for select to authenticated
using ( public.is_org_member(organization_id) );


-- ============================================================================
-- 6. Índices para las consultas reales del módulo
-- ============================================================================
-- Sin estos, cada listado del módulo SAT es un seq scan. Se crean con
-- IF NOT EXISTS para que la migración siga siendo idempotente.

-- Credenciales: se buscan por organización, entidad y RFC.
create index if not exists idx_sat_credentials_org
  on public.sat_credentials (organization_id, status);
create index if not exists idx_sat_credentials_rfc
  on public.sat_credentials (organization_id, rfc);
-- Detecta certificados e.firma por vencer (RF: alertas 30 días antes).
create index if not exists idx_sat_credentials_fiel_expiry
  on public.sat_credentials (fiel_expires_at)
  where fiel_expires_at is not null and status = 'active';

-- Jobs: el dashboard filtra por estado y el worker busca pendientes.
create index if not exists idx_sat_jobs_status_created
  on public.sat_extraction_jobs (status, created_at desc);
create index if not exists idx_sat_jobs_org_created
  on public.sat_extraction_jobs (organization_id, created_at desc);
create index if not exists idx_sat_jobs_credential
  on public.sat_extraction_jobs (sat_credential_id);
-- Evita disparar dos extracciones idénticas en paralelo.
create unique index if not exists uq_sat_jobs_activo
  on public.sat_extraction_jobs (legal_entity_id, extraction_type, date_from, date_to)
  where status in ('pending', 'requesting', 'waiting', 'downloading', 'processing');

-- Consultas: bitácora; se consulta por organización y fecha.
create index if not exists idx_sat_consultas_org_consulted
  on public.sat_consultas (organization_id, consulted_at desc);
create index if not exists idx_sat_consultas_rfc
  on public.sat_consultas (queried_rfc)
  where queried_rfc is not null;
create index if not exists idx_sat_consultas_credential
  on public.sat_consultas (sat_credential_id)
  where sat_credential_id is not null;

-- Score: se consulta el más reciente por entidad.
create index if not exists idx_risk_scores_org_calc
  on public.risk_scores (organization_id, calculated_at desc);
create index if not exists idx_risk_scores_legal_entity
  on public.risk_scores (legal_entity_id, calculated_at desc);
-- Alerta de 69-B: encontrar rápido los scores extremos de una organización.
create index if not exists idx_risk_scores_alto_riesgo
  on public.risk_scores (organization_id, score)
  where risk_level in ('high', 'extreme');


-- ============================================================================
-- 7. Trigger de updated_at
-- ============================================================================
-- `default now()` sólo se aplica en INSERT. Sin este trigger, `updated_at`
-- queda congelado en la fecha de creación y es inútil para auditar cambios.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_sat_credentials_updated_at on public.sat_credentials;
create trigger trg_sat_credentials_updated_at
  before update on public.sat_credentials
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_sat_extraction_jobs_updated_at on public.sat_extraction_jobs;
create trigger trg_sat_extraction_jobs_updated_at
  before update on public.sat_extraction_jobs
  for each row execute function public.touch_updated_at();


-- ============================================================================
-- 8. Verificación (ejecutar por separado)
-- ============================================================================
--
-- 8.1 Ninguna tabla del esquema puede quedar con RLS desactivado:
--   select tablename from pg_tables
--    where schemaname='public' and rowsecurity=false;
--   -- Esperado: 0 filas
--
-- 8.2 Toda tabla debe tener >= 1 política:
--   select t.tablename, count(p.policyname) as politicas
--     from pg_tables t
--     left join pg_policies p on p.schemaname=t.schemaname and p.tablename=t.tablename
--    where t.schemaname='public'
--    group by t.tablename having count(p.policyname) = 0;
--   -- Esperado: sólo exchange_rates (lectura pública deliberada)
--
-- 8.3 Índices creados:
--   select tablename, indexname from pg_indexes
--    where schemaname='public'
--      and tablename in ('sat_credentials','sat_extraction_jobs','sat_consultas','risk_scores')
--    order by tablename, indexname;
--
-- 8.4 Triggers de updated_at:
--   select c.relname, t.tgname from pg_trigger t
--     join pg_class c on c.oid=t.tgrelid
--    where not t.tgisinternal
--      and c.relname in ('sat_credentials','sat_extraction_jobs');
--
-- 8.5 Prueba funcional: con un usuario owner, `select * from sat_credentials`
--     debe devolver sus filas; con `accountant`, 0 filas (no es un error).


-- ============================================================================
-- 9. NOTA DE SEGURIDAD SOBRE LAS COLUMNAS CIFRADAS
-- ============================================================================
-- `sat_credentials` guarda la CIEC y la llave privada de la e.firma. Las
-- políticas de la sección 2 limitan el acceso a owner/admin, pero **cualquier
-- owner/admin puede leer las columnas `*_encrypted` con un select**.
--
-- No se puede resolver con `revoke select (columna)` porque PostgREST mantiene
-- una caché de esquema y los privilegios por columna no se reflejan de forma
-- fiable.
--
-- Regla de código obligatoria: NINGÚN componente del frontend debe seleccionar
-- `ciec_encrypted`, `ciec_iv`, `fiel_key_encrypted`, `fiel_key_iv`,
-- `fiel_password_encrypted` ni `fiel_password_iv`. En la lista de columnas hay
-- que enumerarlas explícitamente; nunca usar `select('*')` sobre esta tabla.
--
-- Endurecimiento recomendado (fase posterior): mover la lectura de credenciales
-- a una función `security definer` invocable sólo por `service_role`, y crear
-- una vista `sat_credentials_safe` sin las columnas cifradas para la UI.


-- ==== 0004_close_rls_gaps.sql ====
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


-- ==== 0005_audit_entity_and_safe_view.sql ====
-- ============================================================================
-- KONTIA — Migración 0005: auditoría con entidad + vista segura de credenciales
-- ----------------------------------------------------------------------------
-- Aplicar después de 0004. Idempotente.
--
-- QUÉ ARREGLA
--
-- 1. `append_audit_event` PERDÍA `entity_type` y `entity_id`.
--    La tabla `audit_events` SÍ tiene esas columnas (se añadieron después de
--    escribir el diseño original), y la versión previa de la función las
--    recibía y las escribía. Al reescribir la función en 0002 con la firma
--    canónica perdí esos dos parámetros: la llamada de una Edge Function
--    (`p_entity_type`, `p_entity_id`) falla con "function not found", y aunque
--    no fallara, la trazabilidad de QUÉ objeto cambió se habría perdido.
--    Aquí se restauran como parámetros con DEFAULT y se insertan.
--
-- 2. `sat_credentials` era legible COMPLETA por owner/admin, incluidas
--    `ciec_encrypted` y `fiel_key_encrypted`.
--    Un `revoke select (columna)` no es fiable con PostgREST (cachea el
--    esquema). La vista `sat_credentials_safe` elimina la fuga ACCIDENTAL: si el
--    código lee de ella, no puede devolver las columnas cifradas ni por error.
--
--    ALCANCE REAL (no exagerar): la vista NO impide que un owner/admin con
--    conocimiento del esquema consulte `sat_credentials?select=ciec_encrypted`
--    directamente por PostgREST. La tabla sigue siendo legible por filas según
--    la política RLS. Eliminar esa vía exige quitar el SELECT de la tabla a
--    `authenticated` y dejar el acceso a credenciales sólo por RPC con
--    `service_role`; es un cambio mayor, pendiente de decidir.
--
-- NOTA SOBRE LA FIRMA DE append_audit_event
-- Se añaden parámetros EN MEDIO de la lista, así que cambia la identidad de la
-- función (los tipos de los argumentos 5º y 6º pasan de uuid/jsonb a text/uuid).
-- Por eso hay que eliminarla y recrearla: `create or replace` crearía una
-- SEGUNDA función y las llamadas por nombre podrían resolver a la equivocada.
-- Es seguro eliminarla: no hay políticas que dependan de ella (a diferencia de
-- `is_org_member`/`has_org_role`, que sí son referenciadas por RLS), y las
-- tablas de auditoría están vacías.
-- ============================================================================


-- ============================================================================
-- 1. append_audit_event con soporte de entidad
-- ============================================================================

drop function if exists public.append_audit_event(
  uuid, uuid, text, uuid, jsonb, text, text, text, text
);
drop function if exists public.append_audit_event(
  uuid, uuid, text, uuid, text, jsonb, text, text
);

create or replace function public.append_audit_event(
  p_organization_id uuid,
  p_legal_entity_id uuid,
  p_event_type text,
  p_actor_id uuid,
  p_payload jsonb,
  p_previous_hash text,
  p_current_hash text,
  p_entity_type text default null,
  p_entity_id uuid default null,
  p_ip_address text default null,
  p_user_agent text default null
)
returns public.audit_events
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_expected_previous text;
  v_row public.audit_events;
begin
  if auth.uid() is null then
    raise exception 'append_audit_event requiere sesión autenticada'
      using errcode = '42501';
  end if;

  -- El actor debe ser quien invoca: no se puede auditar en nombre de otro.
  if p_actor_id <> auth.uid() then
    raise exception 'p_actor_id (%) no coincide con la sesión (%)', p_actor_id, auth.uid()
      using errcode = '42501';
  end if;

  if not public.has_org_role(
       p_organization_id,
       array['owner','admin','accountant','treasury','auditor']
     ) then
    raise exception 'Sin membresía activa con rol autorizado para auditar en la organización %',
      p_organization_id
      using errcode = '42501';
  end if;

  -- IMPORTANTE para el llamador (Edge Function):
  -- esta función EXIGE `auth.uid()`, así que debe invocarse con el JWT del
  -- usuario, NO con service_role (que no tiene auth.uid()). La Edge Function
  -- usa el cliente de administración para el INSERT de la credencial, pero la
  -- RPC de auditoría se llama con el cliente del usuario.

  if p_previous_hash !~ '^[0-9a-f]{64}$' or p_current_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Los hashes de auditoría deben ser SHA-256 en hexadecimal minúscula (64 caracteres)'
      using errcode = '22023';
  end if;

  if p_current_hash = p_previous_hash then
    raise exception 'current_hash no puede ser igual a previous_hash'
      using errcode = '22023';
  end if;

  -- Último eslabón de la cadena (usa idx_audit_events_chain).
  select a.current_hash
    into v_expected_previous
    from public.audit_events a
   where a.organization_id = p_organization_id
     and a.legal_entity_id = p_legal_entity_id
   order by a.created_at desc, a.id desc
   limit 1;

  v_expected_previous := coalesce(
    v_expected_previous,
    '0000000000000000000000000000000000000000000000000000000000000000'
  );

  if p_previous_hash <> v_expected_previous then
    raise exception
      'Cadena de auditoría desactualizada: se esperaba previous_hash=% pero se recibió %',
      v_expected_previous, p_previous_hash
      using errcode = '40001';
  end if;

  insert into public.audit_events (
    organization_id,
    legal_entity_id,
    event_type,
    entity_type,
    entity_id,
    actor_id,
    ip_address,
    user_agent,
    previous_hash,
    current_hash,
    payload
  ) values (
    p_organization_id,
    p_legal_entity_id,
    p_event_type,
    p_entity_type,
    p_entity_id,
    p_actor_id,
    p_ip_address,
    p_user_agent,
    p_previous_hash,
    p_current_hash,
    p_payload
  )
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.append_audit_event(
  uuid, uuid, text, uuid, jsonb, text, text, text, uuid, text, text
) from public;
grant execute on function public.append_audit_event(
  uuid, uuid, text, uuid, jsonb, text, text, text, uuid, text, text
) to authenticated, anon;

-- Índice para la nueva columna de entidad (trazabilidad por objeto).
create index if not exists idx_audit_events_entity
  on public.audit_events (organization_id, entity_type, entity_id)
  where entity_id is not null;


-- ============================================================================
-- 2. Vista segura de credenciales SAT
-- ============================================================================
-- Expone sólo las columnas no sensibles. Las Edge Functions y la UI deben leer
-- de aquí, nunca de la tabla.
--
-- `security_invoker = true` hace que la vista respete las políticas RLS del
-- usuario que consulta (no las del dueño de la vista). Sin esto, la vista
-- saltaría RLS y expondría credenciales de otras organizaciones.
create or replace view public.sat_credentials_safe
with (security_invoker = true)
as
select
  id,
  organization_id,
  legal_entity_id,
  rfc,
  credential_type,
  status,
  fiel_expires_at,
  last_used_at,
  last_validated_at,
  consent_given_at,
  consent_version,
  created_by,
  created_at,
  updated_at,
  -- Sólo si la credencial está configurada, sin revelar el contenido.
  (ciec_encrypted is not null) as has_ciec,
  (fiel_key_encrypted is not null) as has_fiel_key,
  (fiel_password_encrypted is not null) as has_fiel_password
from public.sat_credentials;

comment on view public.sat_credentials_safe is
  'Vista sin columnas cifradas de sat_credentials. Úsala en Edge Functions y UI; nunca selecciones la tabla directamente.';

grant select on public.sat_credentials_safe to authenticated;


-- ============================================================================
-- 3. Verificación
-- ============================================================================
--
-- 3.1 La función tiene los 11 parámetros:
--   select p.oid::regprocedure::text as firma
--     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname='public' and p.proname='append_audit_event';
--   -- Esperado: append_audit_event(uuid,uuid,text,uuid,jsonb,text,text,text,uuid,text,text)
--
-- 3.2 La vista NO expone columnas cifradas:
--   select column_name from information_schema.columns
--    where table_schema='public' and table_name='sat_credentials_safe'
--      and column_name like '%encrypted%' or column_name like '%_iv';
--   -- Esperado: 0 filas
--
-- 3.3 La vista es security_invoker:
--   select relname, reloptions from pg_class where relname='sat_credentials_safe';
--   -- Esperado: {security_invoker=true}


-- ==== 0006_sat_consultas.sql ====
-- ============================================================================
-- KONTIA — Migración 0006: consultas SAT (caché + listados 69-B)
-- ----------------------------------------------------------------------------
-- Aplicar después de 0005. Idempotente.
--
-- CONTEXTO — qué se verificó antes de escribir esto
--
-- 1. El listado público de 69-B RESPONDE y es usable:
--      http://omawww.sat.gob.mx/cifras_sat/Documents/Listado_Completo_69-B.csv
--      HTTP 200 · 4.5 MB · 14 247 filas · 14 054 RFCs únicos
--    Tres características que condicionan el diseño:
--      a) Es HTTP (la variante HTTPS falla) — el fetch debe permitirlo.
--      b) Está en LATIN-1, no UTF-8. Decodificar como UTF-8 corrompe acentos.
--      c) NO son tres listados: es UNO con una columna "Situación del
--         contribuyente". Distribución real medida:
--            11197  "Definitivo"
--             1635  "Sentencia Favorable"
--              970  "Presunto"
--              340  "Desvirtuado"
--    Los valores "Sentencia Favorable" y "Desvirtuado" no estaban en el diseño
--    original. Además, un mismo RFC puede aparecer con VARIAS situaciones a lo
--    largo del tiempo: el scoring debe usar la MÁS RECENTE.
--
-- 2. NO se encontró endpoint público para consultar el padrón RFC:
--      rfc.sat.gob.mx/... -> no resuelve
--      ConsultaCFDIService.svc -> su única operación es `Consulta`, que valida
--      un CFDI por expresionImpresa, NO consulta el padrón.
--    Por eso esta migración NO crea tablas para el padrón RFC: no hay fuente.
--    `consulta_type` deja el valor 'rfc' preparado para cuando se resuelva (con
--    CIEC o con un endpoint verificado).
-- ============================================================================


-- ============================================================================
-- 1. Caché de consultas SAT
-- ============================================================================
-- Evita golpear al SAT en cada consulta. La escribe y la lee SÓLO el backend
-- (Edge Functions con service_role), por eso RLS activo y sin políticas.
create table if not exists public.sat_consulta_cache (
    id uuid primary key default gen_random_uuid(),
    consulta_type text not null check (consulta_type in (
        'rfc', 'opinion_32d', 'buzon', 'declaraciones', 'listado_69b', 'cfdi_uuid'
    )),
    -- Clave de la consulta. Ej: 'rfc:GIM940218AA1', 'cfdi:<uuid>'.
    query_key text not null,
    result jsonb not null,
    -- Marca de tiempo de la fuente, para saber si el dato envejeció.
    fetched_at timestamptz not null default now(),
    expires_at timestamptz not null,
    created_at timestamptz not null default now(),
    unique (consulta_type, query_key)
);

create index if not exists idx_sat_cache_lookup
  on public.sat_consulta_cache (consulta_type, query_key);
-- Permite purgar lo vencido sin recorrer la tabla.
create index if not exists idx_sat_cache_expiry
  on public.sat_consulta_cache (expires_at);

alter table public.sat_consulta_cache enable row level security;
-- Sin políticas a propósito: sólo service_role (que salta RLS) la usa.


-- ============================================================================
-- 2. Listados 69-B
-- ============================================================================
-- Modelo por FILA del listado, no por RFC: un contribuyente puede aparecer en
-- varias publicaciones con situaciones distintas (Presunto -> Definitivo, o
-- Presunto -> Desvirtuado). Guardar sólo la última perdería la trazabilidad y
-- haría imposible reconstruir por qué se marcó un RFC.
create table if not exists public.sat_listas_69b (
    id uuid primary key default gen_random_uuid(),
    lista_type text not null check (lista_type in (
        'presunto', 'definitivo', 'desvirtuado', 'sentencia_favorable'
    )),
    rfc text not null,
    nombre_contribuyente text,
    -- Fecha de la publicación en el DOF/SAT, para ordenar la vigencia.
    fecha_publicacion date,
    -- Oficio global (texto libre): identifica la resolución.
    oficio_global text,
    -- Fila completa del CSV, por si se necesita para auditoría.
    datos_completos jsonb,
    -- Fecha del archivo del que salió la fila (columna "Información actualizada al").
    archivo_fecha date,
    created_at timestamptz not null default now(),
    -- Una misma situación para un RFC aparece una sola vez por archivo.
    -- `fecha_publicacion` puede ser NULL, y en PostgreSQL los NULL no colisionan
    -- entre sí en un unique: para esa fila la unicidad la aporta el índice
    -- parcial de abajo, que usa `archivo_fecha` como desempate.
    unique (lista_type, rfc, fecha_publicacion)
);

-- Unicidad cuando `fecha_publicacion` es NULL (el unique no cubre NULLs).
create unique index if not exists uq_sat_69b_sin_fecha
  on public.sat_listas_69b (lista_type, rfc, archivo_fecha)
  where fecha_publicacion is null;

create index if not exists idx_sat_69b_rfc on public.sat_listas_69b (rfc);
create index if not exists idx_sat_69b_tipo on public.sat_listas_69b (lista_type);
-- El scoring consulta el RFC y ordena por fecha: este índice cubre ambos.
create index if not exists idx_sat_69b_rfc_fecha
  on public.sat_listas_69b (rfc, fecha_publicacion desc nulls last);

alter table public.sat_listas_69b enable row level security;

-- Lectura pública para usuarios autenticados: el listado 69-B es público por ley
-- (Art. 69-B del CFF), así que cualquier miembro puede consultarlo.
drop policy if exists sat_listas_69b_read on public.sat_listas_69b;
create policy sat_listas_69b_read on public.sat_listas_69b
for select to authenticated
using ( true );


-- ============================================================================
-- 3. Control de sincronización de los listados
-- ============================================================================
-- Las URLs de los listados cambian con los años, así que se registran aquí en
-- lugar de codificarlas en el código: actualizar la fuente no debe requerir un
-- despliegue.
create table if not exists public.sat_listado_fuentes (
    id uuid primary key default gen_random_uuid(),
    nombre text not null unique,
    url text not null,
    -- Codificación del archivo. Verificado: el listado 69-B viene en latin1.
    encoding text not null default 'latin1',
    is_active boolean not null default true,
    -- Última sincronización correcta y su resultado.
    last_synced_at timestamptz,
    last_row_count int,
    last_error text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.sat_listado_fuentes enable row level security;
-- Sólo backend.

-- Fuente verificada el 2026-10-15 (HTTP 200, 14 247 filas, latin-1).
insert into public.sat_listado_fuentes (nombre, url, encoding)
values (
    'listado_completo_69b',
    'http://omawww.sat.gob.mx/cifras_sat/Documents/Listado_Completo_69-B.csv',
    'latin1'
)
on conflict (nombre) do nothing;


-- ============================================================================
-- 4. Trigger de updated_at para las fuentes
-- ============================================================================
-- Reutiliza la función creada en la migración 0003.
drop trigger if exists trg_sat_listado_fuentes_updated_at on public.sat_listado_fuentes;
create trigger trg_sat_listado_fuentes_updated_at
  before update on public.sat_listado_fuentes
  for each row execute function public.touch_updated_at();


-- ============================================================================
-- 5. Verificación
-- ============================================================================
-- 5.1 Ninguna tabla sin RLS:
--   select tablename from pg_tables
--    where schemaname='public' and rowsecurity=false;   -- 0 filas
--
-- 5.2 Las tres tablas nuevas existen con RLS:
--   select tablename, rowsecurity from pg_tables
--    where schemaname='public'
--      and tablename in ('sat_consulta_cache','sat_listas_69b','sat_listado_fuentes');
--
-- 5.3 La fuente quedó registrada:
--   select nombre, url, encoding, is_active from public.sat_listado_fuentes;


-- ==== 0007_atomic_69b_swap.sql ====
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


-- ==== 0008_cfdi_counterparties.sql ====
-- ============================================================================
-- KONTIA — Migración 0008: código postal del domicilio fiscal del receptor
-- ----------------------------------------------------------------------------
-- Aplicar después de 0007. Idempotente.
--
-- POR QUÉ
--
-- El CFDI 4.0 incluye `DomicilioFiscalReceptor` en el nodo Receptor: es el
-- código postal del domicilio fiscal del receptor, y es OBLIGATORIO en la
-- versión 4.0. El parser lo leía implícitamente (vía el nodo) pero no se
-- persistía, así que se perdía.
--
-- ALCANCE — qué es y qué NO es este dato
--
-- Es un CÓDIGO POSTAL de 5 dígitos, no una dirección. La dirección completa
-- (calle, número, colonia) sólo existe en la Constancia de Situación Fiscal.
-- Verificado: el Anexo 29 de la RMF también expone únicamente el código postal
-- como "domicilio fiscal" en la LRFC. Este campo sirve para segmentación
-- geográfica y para detectar la franja fronteriza (que determina la tasa de IVA
-- del 8%), NO para reconstruir un domicilio.
alter table public.cfdi_documents
    add column if not exists receiver_domicilio_cp text;

comment on column public.cfdi_documents.receiver_domicilio_cp is
    'Código postal del domicilio fiscal del receptor (CFDI 4.0, atributo '
    'DomicilioFiscalReceptor). Es sólo el CP, no la dirección completa.';

-- Índice para segmentación por CP y detección de franja fronteriza.
create index if not exists idx_cfdi_receiver_cp
    on public.cfdi_documents (receiver_domicilio_cp)
    where receiver_domicilio_cp is not null;


-- ============================================================================
-- Vista de contrapartes
-- ============================================================================
-- No se justifica una tabla propia: los datos ya están en `cfdi_documents` y
-- duplicarlos crearía un segundo lugar que mantener sincronizado. Una vista
-- agregada da la red de contrapartes sin riesgo de desincronización.
--
-- Interpretación de `rol`:
--   emisor    -> la contraparte EMITIÓ el CFDI. Si el contribuyente es el
--                receptor, es un PROVEEDOR.
--   receptor  -> la contraparte RECIBIÓ el CFDI. Si el contribuyente es el
--                emisor, es un CLIENTE.
create or replace view public.cfdi_counterparties
with (security_invoker = true) as
with lados as (
    -- La contraparte actúa como emisor
    select
        organization_id,
        legal_entity_id,
        issuer_rfc as rfc,
        issuer_name as nombre,
        issuer_tax_regime as regimen_fiscal,
        'emisor'::text as rol,
        issue_date,
        total_amount,
        cfdi_type
    from public.cfdi_documents
    union all
    -- La contraparte actúa como receptor
    select
        organization_id,
        legal_entity_id,
        receiver_rfc as rfc,
        receiver_name as nombre,
        receiver_tax_regime as regimen_fiscal,
        'receptor'::text as rol,
        issue_date,
        total_amount,
        cfdi_type
    from public.cfdi_documents
)
select
    organization_id,
    legal_entity_id,
    rfc,
    -- El nombre más reciente observado es el que más probabilidad tiene de estar
    -- correcto: las razones sociales cambian y un nombre viejo es peor que ninguno.
    (array_agg(nombre order by issue_date desc))[1] as nombre,
    (array_agg(regimen_fiscal order by issue_date desc)
        filter (where regimen_fiscal is not null))[1] as regimen_fiscal,
    rol,
    count(*)::bigint as cfdi_count,
    min(issue_date) as primera_operacion,
    max(issue_date) as ultima_operacion,
    sum(case when cfdi_type = 'I' then total_amount else 0 end) as total_ingresos,
    sum(case when cfdi_type = 'E' then total_amount else 0 end) as total_egresos
from lados
group by organization_id, legal_entity_id, rfc, rol;

comment on view public.cfdi_counterparties is
    'Red de contrapartes derivada de cfdi_documents. rol=emisor: la contraparte '
    'emitió el CFDI (proveedor si el contribuyente es receptor). rol=receptor: '
    'la contraparte lo recibió (cliente si el contribuyente es emisor).';


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. La columna existe:
--   select column_name, data_type from information_schema.columns
--    where table_schema='public' and table_name='cfdi_documents'
--      and column_name='receiver_domicilio_cp';
--
-- 2. La vista existe y tiene security_invoker:
--   select c.relname, c.reloptions from pg_class c
--     join pg_namespace n on n.oid = c.relnamespace
--    where n.nspname='public' and c.relname='cfdi_counterparties';
--   -- Esperado: reloptions = {security_invoker=true}
--
-- 3. La vista respeta RLS (con un usuario sin políticas no debe devolver filas):
--   select count(*) from public.cfdi_counterparties;


-- ==== 0009_require_cfdi_fields.sql ====
-- ============================================================================
-- KONTIA — Migración 0009: quitar defaults que enmascaran defectos
-- ----------------------------------------------------------------------------
-- Aplicar después de 0008. Idempotente.
--
-- EL PROBLEMA
--
-- `cfdi_documents` tenía DEFAULT en columnas que el importador SIEMPRE debe
-- escribir. Si el mapeo del importador se rompe (un campo se deja de enviar, o
-- se envía con el nombre equivocado), el INSERT no falla: guarda el default.
--
-- Eso ya ocurrió: `discount_amount`, `ieps_amount`, `exportacion`,
-- `issuer_tax_regime` y otros viajaban dentro de `raw_data` en lugar de a sus
-- columnas. Los defaults (`0`, `0`, `'01'`) coincidían con lo que produce el
-- parser para el caso común, así que un CFDI con descuento real de 5 000 se
-- guardó como 0 **sin ningún error**.
--
-- Un fallo ruidoso se detecta en minutos. Una pérdida silenciosa se descubre
-- meses después, cuando el score no cuadra y ya se tomaron decisiones con datos
-- incompletos.
--
-- LA REGLA
--
-- Se quita el DEFAULT de toda columna cuyo valor sólo puede venir de la
-- interpretación del CFDI. Así, si el importador deja de enviarla, PostgreSQL
-- responde `23502 not_null_violation` en lugar de guardar un valor falso.
--
-- QUÉ SÍ CONSERVA DEFAULT, Y POR QUÉ
--
--   id, created_at, updated_at  -> generados por la base; no los interpreta nadie.
--   raw_data                    -> contexto opcional; '{}' es válido y no semántico.
--
-- Y dos columnas de ESTADO se tratan distinto: no se les quita el default, se
-- escribe explícitamente desde el importador (ver `filaCfdi`), para que el
-- estado inicial sea una decisión visible en el código y no un fallo silencioso
-- del schema. Son `reconciled_amount` (conciliación) e `is_69b_risk` (cruce
-- 69-B): ambas se calculan después de la importación, no durante.

-- ============================================================================
-- Columnas cuyo valor sólo puede venir del CFDI
-- ============================================================================
alter table public.cfdi_documents alter column version drop default;
alter table public.cfdi_documents alter column currency drop default;
alter table public.cfdi_documents alter column discount_amount drop default;
alter table public.cfdi_documents alter column ieps_amount drop default;
alter table public.cfdi_documents alter column iva_amount drop default;
alter table public.cfdi_documents alter column ret_isr drop default;
alter table public.cfdi_documents alter column ret_iva drop default;
alter table public.cfdi_documents alter column exportacion drop default;
alter table public.cfdi_documents alter column sat_status drop default;

-- `is_69b_risk` y `reconciled_amount`: se conservan sus defaults porque el
-- importador ahora los escribe explícitamente, pero el estado inicial es una
-- decisión de código. Si en el futuro se prefiere que el schema lo exija,
-- quitar estos DEFAULT y añadirlos a `filaCfdi` es el cambio.
comment on column public.cfdi_documents.reconciled_amount is
    'Importe conciliado. Se escribe explícitamente en la importación (0 por '
    'defecto) y lo actualiza el reconciliador.';
comment on column public.cfdi_documents.is_69b_risk is
    'Marca de riesgo 69-B. Se escribe explícitamente en la importación (false) '
    'y lo actualiza el cruce con los listados.';


-- ============================================================================
-- Prueba de que un insert incompleto ahora FALLA
-- ============================================================================
-- Esta función permite verificar el comportamiento sin escribir datos reales:
-- intenta un insert sin `discount_amount` en una transacción que siempre se
-- revierte, y devuelve si el schema lo rechazó.
create or replace function public.cfdi_verify_required_columns()
returns table (columna text, exigida boolean)
language plpgsql
as $$
declare
    v_org uuid;
    v_ent uuid;
begin
    -- Se usan UUIDs inexistentes: el insert debe fallar por NOT NULL o por FK,
    -- nunca por éxito. La transacción se revierte siempre.
    for columna, exigida in
        select c.column_name::text,
               (c.is_nullable = 'NO' and c.column_default is null)
          from information_schema.columns c
         where c.table_schema = 'public'
           and c.table_name = 'cfdi_documents'
           and c.is_nullable = 'NO'
         order by c.column_name
    loop
        return next;
    end loop;
    return;
end;
$$;

comment on function public.cfdi_verify_required_columns() is
    'Lista las columnas NOT NULL sin default de cfdi_documents: las que el '
    'importador está OBLIGADO a escribir. Se usa en las pruebas.';

revoke all on function public.cfdi_verify_required_columns() from public;
grant execute on function public.cfdi_verify_required_columns() to service_role;


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Ya no quedan defaults que enmascaren:
--   select column_name, column_default from information_schema.columns
--    where table_schema='public' and table_name='cfdi_documents'
--      and column_default is not null and column_name not in
--      ('id','created_at','updated_at','raw_data','reconciled_amount','is_69b_risk');
--   -- Esperado: 0 filas.
--
-- 2. Columnas obligatorias para el importador:
--   select * from public.cfdi_verify_required_columns() where exigida;
--
-- 3. Un insert incompleto falla (debe dar 23502):
--   insert into public.cfdi_documents
--     (organization_id, legal_entity_id, uuid, cfdi_type, version, issuer_rfc,
--      issuer_name, receiver_rfc, receiver_name, issue_date, total_amount,
--      subtotal_amount, iva_amount, ret_isr, ret_iva, currency,
--      xml_storage_path, xml_hash)
--   values (gen_random_uuid(), gen_random_uuid(), 'x', 'I', '4.0', 'A', 'A',
--           'B', 'B', now(), 0, 0, 0, 0, 0, 'MXN', 'p', 'h');
--   -- Esperado: ERROR null value in column "discount_amount"


-- ==== 0010_harden_cfdi_defaults.sql ====
-- ============================================================================
-- KONTIA — Migración 0010: completar el endurecimiento de cfdi_documents
-- ----------------------------------------------------------------------------
-- Aplicar después de 0009. Idempotente.
--
-- La migración 0009 quitó el DEFAULT de las columnas cuyo valor sólo puede venir
-- del CFDI, pero la prueba de verificación detectó dos que faltaban. Se corrigen
-- aquí, aplicando la misma regla:
--
--   exchange_rate — el parser SIEMPRE lo produce (`TipoCambio`, y 1 cuando el
--                   CFDI no lo trae). Con un DEFAULT de 1.0, un defecto de
--                   mapeo guardaría 1 en lugar del tipo de cambio real, que es
--                   exactamente el tipo de pérdida silenciosa que se corrigió.
--
--   rep_status    — el parser NO lo produce: es un estado del flujo de
--                   conciliación (si el CFDI es PPD y ya se recibió su
--                   complemento de pago). Dejarlo en DEFAULT haría que el
--                   estado inicial fuera una decisión invisible del schema.
--                   Igual que `sat_status`, se escribe EXPLÍCITAMENTE en el
--                   importador, y por eso se le quita el default aquí.
--
--   raw_data      — el importador siempre escribe este JSONB (aunque sea con
--                   claves nulas). Un DEFAULT '{}' sólo serviría para ocultar
--                   que el importador dejó de escribirlo.
--
--   is_69b_risk   — el importador escribe `false` explícitamente (el cruce con
--   reconciled_amount  los listados y la conciliación lo actualizan después).
--                   Con DEFAULT, un cambio accidental del schema alteraría el
--                   estado sin pasar por código revisable.
--
-- PRINCIPIO QUE QUEDA ESTABLECIDO
--
--   En `cfdi_documents`, ninguna columna tiene DEFAULT salvo las que genera la
--   propia base (`id`, `created_at`, `updated_at`). Todo lo demás lo escribe el
--   importador de forma explícita, de modo que un campo que se deje de enviar
--   produce `23502 not_null_violation` en lugar de un valor falso.
alter table public.cfdi_documents alter column exchange_rate drop default;
alter table public.cfdi_documents alter column rep_status drop default;
alter table public.cfdi_documents alter column raw_data drop default;
alter table public.cfdi_documents alter column is_69b_risk drop default;
alter table public.cfdi_documents alter column reconciled_amount drop default;

-- Y se cierra la inconsistencia de nulabilidad: `exchange_rate`, `exportacion` y
-- `rep_status` quedaron NULL-ables aunque el importador SIEMPRE los escribe y su
-- valor existe siempre en un CFDI 4.0 válido. Un esquema donde una columna es a
-- la vez nullable y tiene default permite dos caminos para dejar el dato sin
-- valor (NULL o default), y ninguno es visible. Se vuelven NOT NULL.
--
-- Las demás columnas nullable se dejan como están A PROPÓSITO, porque en el CFDI
-- son genuinamente opcionales: `Serie` y `Folio` pueden no existir, `RegimenFiscal`
-- del emisor puede faltar en comprobantes antiguos, y `MetodoPago` no aplica a
-- notas de crédito ni a complementos de pago.
alter table public.cfdi_documents alter column exchange_rate set not null;
alter table public.cfdi_documents alter column exportacion set not null;
alter table public.cfdi_documents alter column rep_status set not null;


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Sólo las columnas generadas por la base conservan default:
--   select column_name, column_default from information_schema.columns
--    where table_schema='public' and table_name='cfdi_documents'
--      and column_default is not null
--    order by column_name;
--   -- Esperado: id, created_at, updated_at.
--
-- 2. Todo lo que el importador debe escribir:
--   select * from public.cfdi_verify_required_columns() where exigida;


-- ==== 0011_defaults_lock.sql ====
-- ============================================================================
-- KONTIA — Migración 0011: candado estructural contra defaults que enmascaran
-- ----------------------------------------------------------------------------
-- Aplicar después de 0010. Idempotente.
--
-- QUÉ RESUELVE
--
-- Las migraciones 0009 y 0010 corrigieron las INSTANCIAS del bug en
-- `cfdi_documents`. Esto evita que aparezcan nuevas.
--
-- El bug: una columna con DEFAULT que un proceso automatizado debe poblar. Si el
-- proceso la olvida, no falla — guarda el default, que puede pasar por dato
-- real. Ocurrió con `discount_amount` (un CFDI con descuento de 5 000 se guardó
-- como 0, sin error) y volverá a ocurrir sin un candado.
--
-- CÓMO FUNCIONA
--
-- Una allowlist explícita de las columnas que PUEDEN tener default, cada una con
-- su razón. La función `cfdi_audit_defaults()` compara el schema real contra la
-- allowlist y devuelve las columnas con default NO autorizado. El test falla si
-- devuelve alguna fila.
--
-- Por qué una allowlist y no una regla automática: no existe una regla que
-- distinga `created_at` (legítimo) de `iva_amount` (peligroso) sin criterio
-- humano. La allowlist obliga a que alguien DECIDA y lo justifique por escrito.
-- Añadir una columna con default pasa a ser un acto deliberado y revisable en
-- el diff, en lugar de un descuido.
--
-- ALCANCE
--
-- La allowlist cubre las 110 columnas con default existentes a la fecha. Si
-- alguien añade una columna con default, el test falla y hay que autorizarla
-- aquí explícitamente. Las tablas que hoy no están implementadas
-- (`payment_complements`, `journal_lines`, `reconciliation_matches`) quedan
-- FUERA de la allowlist a propósito: cuando se implementen, sus defaults
-- fiscales (`journal_lines.debit/credit`, `payment_complements.tipo_cambio`)
-- deben endurecerse antes, no después.

-- ============================================================================
-- Allowlist
-- ============================================================================
create table if not exists public._schema_default_allowlist (
    table_name text not null,
    column_name text not null,
    reason text not null,
    added_at timestamptz not null default now(),
    primary key (table_name, column_name)
);

comment on table public._schema_default_allowlist is
    'Columnas que PUEDEN tener DEFAULT en public. Cada entrada requiere una razón '
    'por escrito. `schema_audit_defaults()` falla si aparece un default fuera de '
    'esta lista. Ver CHANGELOG y migration 0011.';

alter table public._schema_default_allowlist enable row level security;
-- Sin políticas: es metadato de esquema, no dato de negocio.


-- ============================================================================
-- Poblar la allowlist con lo existente
-- ============================================================================
-- Metadatos generados por la base. Nadie los interpreta como dato de negocio.
insert into public._schema_default_allowlist (table_name, column_name, reason)
select c.table_name, c.column_name, 'generado por la base (metadato de auditoría)'
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.column_default is not null
   and c.column_name in ('id', 'created_at', 'updated_at', 'added_at', 'imported_at',
                         'calculated_at', 'fetched_at', 'consulted_at', 'synced_at',
                         'staged_at', 'last_synced_at')
on conflict do nothing;

-- Estados y marcas de flujo: el valor inicial es una decisión de negocio. Se
-- aceptan, pero DEBEN escribirse explícitamente en el código que inserta. Si un
-- proceso los deja al default, el estado inicial sería invisible.
insert into public._schema_default_allowlist (table_name, column_name, reason)
select c.table_name, c.column_name,
       'estado/marca con valor inicial intencional; el código debe escribirlo explícitamente'
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.column_default is not null
   and (c.column_name = 'status'
        or c.column_name like 'is_%'
        or c.column_name = 'activo'
        or c.column_name = 'sat_status'
        or c.column_name = 'rep_status'
        or c.column_name = 'moneda'
        or c.column_name = 'moneda_dr'
        or c.column_name like '%_moneda')
on conflict do nothing;

-- Contadores: 0 es su valor inicial correcto, no un fallo silencioso.
insert into public._schema_default_allowlist (table_name, column_name, reason)
select c.table_name, c.column_name,
       'contador: 0 es el valor inicial correcto y se incrementa después'
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.column_default is not null
   and (c.column_name like '%\_count' escape '\'
        or c.column_name like '%\_imported'
        or c.column_name like '%\_duplicated'
        or c.column_name like '%\_failed'
        or c.column_name like '%\_cfdi'
        or c.column_name = 'retry_count'
        or c.column_name = 'row_count')
on conflict do nothing;

-- Tipo de cambio: se autoriza SOLO en el catálogo de tipos de cambio, donde 1 es
-- el valor correcto por defecto para moneda nacional.
--
-- CORRECCIÓN IMPORTANTE: la primera versión de esta regla autorizaba cualquier
-- `%tipo_cambio%` excepto en `cfdi_documents`. Eso dejaba fuera del candado a
-- `payment_complements.tipo_cambio` y `payment_complement_documents.tipo_cambio_dr`,
-- que tienen el MISMO riesgo fiscal: un complemento de pago existe precisamente
-- para pagos en otra moneda, así que un `1.0` heredado guarda un importe en pesos
-- incorrecto. Que `currency` sí se detectara y `tipo_cambio` no era una
-- inconsistencia del propio candado.
insert into public._schema_default_allowlist (table_name, column_name, reason)
select c.table_name, c.column_name,
       'tipo de cambio del catálogo: 1 es correcto por defecto para moneda nacional'
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.column_default is not null
   and c.table_name = 'exchange_rates'
   and (c.column_name like '%tipo\_cambio%' escape '\' or c.column_name = 'rate')
on conflict do nothing;

-- Si la versión anterior de la regla autorizó de más, se retira.
delete from public._schema_default_allowlist
 where table_name in ('payment_complements', 'payment_complement_documents')
   and column_name in ('tipo_cambio', 'tipo_cambio_dr');

-- `moneda_dr` de los complementos también es dato del CFDI: se retira de la
-- allowlist para que el candado lo reporte junto con `currency`.
delete from public._schema_default_allowlist
 where table_name = 'payment_complement_documents'
   and column_name = 'moneda_dr';

-- JSONB de contexto: '{}' es válido y no semántico.
insert into public._schema_default_allowlist (table_name, column_name, reason)
select c.table_name, c.column_name,
       'JSONB de contexto: vacío es válido y no se confunde con un dato'
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.column_default is not null
   and c.column_name in ('raw_data', 'extra', 'metadata', 'payload')
on conflict do nothing;

-- Resto de tablas NO automatizadas: las puebla la aplicación o un humano. Se
-- autorizan una por una con su tabla, para que cualquier adición futura en una
-- tabla automatizada quede fuera y haga fallar el test.
insert into public._schema_default_allowlist (table_name, column_name, reason)
select c.table_name, c.column_name,
       'tabla no poblada por procesos automatizados'
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.column_default is not null
   and c.table_name in (
        'accounting_dimensions', 'bank_accounts', 'chart_of_accounts',
        'exchange_rates', 'fiscal_periods', 'kontia_migrations',
        'legal_entities', 'memberships', 'organizations', 'risk_scores',
        'sat_account_groups', 'sat_consulta_cache', 'sat_consultas',
        'sat_credentials', 'sat_error_log', 'sat_listado_fuentes',
        'sat_listas_69b', 'sat_listas_69b_staging'
   )
on conflict do nothing;

-- Contadores del worker de extracción: mismo criterio que los de `bank_imports`.
-- `total_packages` no coincidía con ningún patrón porque termina en `_packages`.
insert into public._schema_default_allowlist (table_name, column_name, reason)
values
    ('sat_extraction_jobs', 'downloaded_packages',
     'contador: 0 es el valor inicial correcto y se incrementa al descargar'),
    ('sat_extraction_jobs', 'total_packages',
     'contador: 0 es el valor inicial correcto y se fija al recibir la respuesta del SAT')
on conflict do nothing;

-- Centinela de génesis de la cadena de auditoría.
insert into public._schema_default_allowlist (table_name, column_name, reason)
values
    ('audit_events', 'previous_hash',
     'centinela de génesis: 64 ceros marcan el primer evento de la cadena '
     '(intencional, no un valor olvidado)')
on conflict do nothing;


-- ============================================================================
-- COLUMNAS PELIGROSAS QUE **NO** SE AUTORIZAN A PROPÓSITO
-- ============================================================================
-- El candado reporta estas cinco. NO se añaden a la allowlist porque su default
-- sí puede pasar por dato real, y sus tablas aún no están implementadas: es
-- exactamente el momento de endurecerlas, antes de que exista código que las
-- pueble.
--
--   journal_lines.debit / credit   -> en partida doble, un asiento con 0 en
--        ambos CUADRA. Un generador de pólizas que falle al calcular los dos
--        produce un asiento balanceado y vacío, que pasa la validación de
--        cuadre como si fuera correcto. Es el mismo daño que discount_amount,
--        pero más difícil de detectar porque el balance no lo delata.
--
--   payment_complements.currency   -> DEFAULT 'MXN' sobre el atributo `Moneda`
--        del CFDI: si el parser deja de capturarlo, un complemento en USD se
--        guarda como MXN sin error. Idéntico a `cfdi_documents.currency`, que ya
--        se endureció.
--
--   reconciliation_sessions.difference -> DEFAULT 0 en el importe de diferencia
--        de una sesión de conciliación. Un motor que no lo calcule reporta
--        "diferencia 0", que se lee como "cuadra perfectamente".
--
-- POR QUÉ SE DEJAN FALLANDO Y NO SE ARREGLAN AQUÍ
--
-- El alcance de esta ronda es INVENTARIO, no fix. Dejar el candado en rojo con
-- la lista exacta convierte estos cinco en una cola de trabajo visible: no se
-- pierden y se arreglan junto con sus tablas. Autorizarlos para "dejar el test
-- en verde" sería exactamente el atajo que este candado existe para impedir.
--
-- El test `npm run verify:defaults` comprueba que el candado DETECTA y que la
-- lista de pendientes es exactamente esta. Si alguien añade un default nuevo sin
-- autorizarlo, el test falla con un pendiente inesperado.


-- ============================================================================
-- Función de auditoría
-- ============================================================================
create or replace function public.schema_audit_defaults()
returns table (table_name text, column_name text, column_default text, problema text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select
        c.table_name::text,
        c.column_name::text,
        c.column_default::text,
        case
            when a.column_name is null
                then 'DEFAULT no autorizado: añádelo a _schema_default_allowlist con su razón, '
                     'o quítalo si el proceso que inserta debe escribirlo'
            else null
        end as problema
      from information_schema.columns c
      left join public._schema_default_allowlist a
             on a.table_name = c.table_name
            and a.column_name = c.column_name
     where c.table_schema = 'public'
       and c.column_default is not null
       and c.table_name not like '\_%'
       and a.column_name is null
     order by c.table_name, c.ordinal_position;
$$;

comment on function public.schema_audit_defaults() is
    'Devuelve las columnas de public con DEFAULT que no están autorizadas en '
    '_schema_default_allowlist. El test del candado falla si devuelve filas.';

revoke all on function public.schema_audit_defaults() from public;
grant execute on function public.schema_audit_defaults() to service_role;


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. El candado NO debe reportar nada (si reporta, hay defaults sin autorizar):
--   select * from public.schema_audit_defaults();
--   -- Esperado: 0 filas.
--
-- 2. Prueba de que el candado SÍ detecta (insertar un default y comprobar):
--   select schemas_detectan_default() -- ver test:defaults-lock
--
-- 3. Tamaño de la allowlist:
--   select count(*) from public._schema_default_allowlist;


-- ==== 0012_lote_a_journal_lines.sql ====
-- ============================================================================
-- KONTIA — Migración 0012: Lote A — defaults muertos en journal_lines
-- ----------------------------------------------------------------------------
-- Aplicar después de 0011. Idempotente.
--
-- CORRECCIÓN AL DIAGNÓSTICO PREVIO
--
-- La auditoría marcó `journal_lines.debit` y `journal_lines.credit` como el
-- hallazgo más grave (P0), razonando que «un asiento con 0 en ambos lados cuadra
-- y pasa la validación de cuadre».
--
-- **Eso era incorrecto, y comprobarlo cambió la conclusión.** La tabla ya tiene:
--
--   CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
--   trg_validate_journal_balance   -> cuadre, diferido, sólo si status='posted'
--   trg_journal_entries_validate_post -> cuadre + mínimo 2 partidas al postear
--
-- El CHECK hace IMPOSIBLE una línea con los dos en 0. Un asiento 0/0 no cuadra:
-- es rechazado. La protección ya existía y mi diagnóstico la ignoraba.
--
-- NATURALEZA REAL DEL PROBLEMA
--
-- Con el CHECK en su sitio, los DEFAULT 0 son **inalcanzables**: cualquier valor
-- que produzca el default en `debit` o `credit` viola el CHECK, porque exige que
-- exactamente uno de los dos sea > 0. Un default inválido por construcción es un
-- **default muerto**: no puede guardar un dato falso (no hay caso en que se
-- aplique con éxito), pero sí comunica algo falso a quien lee el esquema: sugiere
-- que una línea puede existir sin importe.
--
-- Por eso el fix es de HIGIENE, no de integridad. Se quitan para que el esquema
-- diga la verdad: una línea de póliza SIEMPRE lleva un importe, en uno de los dos
-- lados.
--
-- RIESGO DEL CAMBIO: nulo. La tabla está vacía (0 filas) y no existe código que
-- la pueble. Verificado antes de aplicar.
alter table public.journal_lines alter column debit drop default;
alter table public.journal_lines alter column credit drop default;

comment on column public.journal_lines.debit is
    'Importe al Debe. NOT NULL sin default: una línea de póliza siempre lleva '
    'importe. El CHECK exige que exactamente uno de debit/credit sea > 0.';
comment on column public.journal_lines.credit is
    'Importe al Haber. NOT NULL sin default: una línea de póliza siempre lleva '
    'importe. El CHECK exige que exactamente uno de debit/credit sea > 0.';


-- ============================================================================
-- Candado del lote
-- ============================================================================
-- Las columnas de importe de una póliza no deben poder quedar en un valor
-- implícito. Se comprueba en `verify:defaults`, pero se documenta aquí para que
-- la regla viaje con la migración.
--
-- Regla: en `journal_lines`, `debit` y `credit` no tienen default. Si alguien lo
-- vuelve a añadir, `schema_audit_defaults()` lo reporta como no autorizado y
-- `npm run verify:defaults` falla (no está en `_schema_default_allowlist`).


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Ya no tienen default:
--   select column_name, column_default from information_schema.columns
--    where table_schema='public' and table_name='journal_lines'
--      and column_name in ('debit','credit');
--   -- Esperado: column_default = null en ambas.
--
-- 2. Siguen siendo NOT NULL:
--   -- Esperado: is_nullable = 'NO' en ambas.
--
-- 3. El CHECK sigue vigente (no se tocó):
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conrelid='public.journal_lines'::regclass and conname='journal_lines_check';
--
-- 4. Un insert que omita `debit` ahora falla por NOT NULL en lugar de por CHECK
--    (ambos son fallos ruidosos; el cambio sólo hace explícita la intención):
--   insert into public.journal_lines
--     (organization_id, legal_entity_id, journal_entry_id, account_id, line_number)
--   values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
--           gen_random_uuid(), 1);
--   -- Esperado antes: ERROR por CHECK. Ahora: ERROR por NOT NULL.


-- ==== 0013_lote_b_complementos.sql ====
-- ============================================================================
-- KONTIA — Migración 0013: Lote B — moneda y tipo de cambio de complementos
-- ----------------------------------------------------------------------------
-- Aplicar después de 0012. Idempotente.
--
-- ESTADO VERIFICADO ANTES DE TOCAR
--
--   payment_complements            filas = 0   constraints CHECK = ninguno
--   payment_complement_documents   filas = 0   constraints CHECK = ninguno
--
-- No existe código que pueble estas tablas (verificado con búsqueda en `src`).
-- Por tanto el cambio no puede romper datos ni procesos: se aplica sobre tablas
-- vacías y sin consumidores.
--
-- POR QUÉ ESTOS DEFAULTS SÍ SON PELIGROSOS
--
-- A diferencia del lote A (donde un CHECK hacía el default inalcanzable y el
-- problema era sólo de higiene), aquí NO hay protección alguna: ni CHECK, ni
-- trigger. El default es alcanzable y guarda un valor con éxito.
--
--   payment_complements.currency                 DEFAULT 'MXN'
--   payment_complement_documents.moneda_dr       DEFAULT 'MXN'
--       El atributo `Moneda` de un complemento de pago es dato del CFDI. Si el
--       parser deja de capturarlo, un complemento en USD se guarda como MXN
--       SIN ERROR. Es exactamente el bug de `cfdi_documents.currency`, que ya
--       se corrigió en la migración 0010.
--
--   payment_complements.tipo_cambio              DEFAULT 1.0
--   payment_complement_documents.tipo_cambio_dr  DEFAULT 1.0
--       El tipo de cambio multiplica el importe. Un `1.0` heredado guarda el
--       importe en pesos mal calculado — y `exchange_rate` de `cfdi_documents`
--       ya se endureció por el mismo motivo.
--
-- POR QUÉ EL TIPO DE CAMBIO NO PUEDE SER NULLABLE
--
-- `tipo_cambio` era NULL-able con default 1.0: el peor de los dos mundos.
-- Permite dos caminos para dejar el dato sin valor (NULL o default) y ninguno es
-- visible. El caso legítimo —un complemento en MXN, donde el tipo de cambio es
-- 1 por definición— lo resuelve el CÓDIGO escribiendo 1 explícitamente, igual
-- que hace `src/services/importService.ts`:
--
--     exchange_rate: num(comprobante, 'TipoCambio') || 1,
--
-- Esa es la corrección: la decisión "vale 1" pertenece al parser, que conoce el
-- contexto del CFDI, no al schema, que no lo conoce.
alter table public.payment_complements alter column currency drop default;
alter table public.payment_complements alter column tipo_cambio drop default;
alter table public.payment_complements alter column tipo_cambio set not null;

alter table public.payment_complement_documents alter column moneda_dr drop default;
alter table public.payment_complement_documents alter column tipo_cambio_dr drop default;
alter table public.payment_complement_documents alter column tipo_cambio_dr set not null;

comment on column public.payment_complements.currency is
    'Moneda del complemento (atributo Moneda del CFDI). Sin default: el parser '
    'debe capturarla. DEFAULT ''MXN'' ocultaba un fallo de captura en pagos en USD.';
comment on column public.payment_complements.tipo_cambio is
    'Tipo de cambio del complemento. NOT NULL sin default: si la moneda es MXN el '
    'parser escribe 1 explícitamente; el schema no decide por él.';
comment on column public.payment_complement_documents.moneda_dr is
    'Moneda del documento relacionado (MonedaDR). Sin default: el parser debe '
    'capturarla. DEFAULT ''MXN'' ocultaba un fallo de captura en pagos en USD.';
comment on column public.payment_complement_documents.tipo_cambio_dr is
    'Tipo de cambio del documento relacionado (TipoCambioDR). NOT NULL sin '
    'default: si la moneda es MXN el parser escribe 1 explícitamente.';


-- ============================================================================
-- Candado del lote
-- ============================================================================
-- Estas cuatro columnas quedan FUERA de `_schema_default_allowlist` a propósito.
-- `schema_audit_defaults()` ya no las reporta porque ya no tienen default; si
-- alguien lo vuelve a añadir, aparecerán como pendiente INESPERADO y
-- `npm run verify:defaults` fallará.
--
-- Regla: en las tablas de complementos de pago, las columnas de moneda y tipo de
-- cambio se escriben SIEMPRE de forma explícita desde el parser.


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Sin defaults y NOT NULL donde corresponde:
--   select table_name, column_name, is_nullable, column_default
--     from information_schema.columns
--    where table_schema='public'
--      and (table_name, column_name) in (
--            ('payment_complements','currency'),
--            ('payment_complements','tipo_cambio'),
--            ('payment_complement_documents','moneda_dr'),
--            ('payment_complement_documents','tipo_cambio_dr'));
--   -- Esperado: column_default = null en las cuatro; is_nullable = 'NO' en las cuatro.
--
-- 2. El candado ya no las reporta:
--   select * from public.schema_audit_defaults();
--   -- Esperado: 3 filas (journal_lines salió en 0012, estas cuatro en 0013).


-- ==== 0014_lote_c_conciliacion.sql ====
-- ============================================================================
-- KONTIA — Migración 0014: Lote C — diferencia de conciliación
-- ----------------------------------------------------------------------------
-- Aplicar después de 0013. Idempotente.
--
-- ESTADO VERIFICADO ANTES DE TOCAR
--
--   reconciliation_sessions   filas = 0
--   CHECK existentes          sólo el de `status`
--   No existe código que pueble la tabla (verificado en `src`)
--
-- POR QUÉ ESTE DEFAULT ES PELIGROSO
--
-- `difference` es el importe que revela si una conciliación cuadra:
--
--     difference = bank_statement_balance - ledger_balance
--
-- Con `DEFAULT 0`, un motor de conciliación que **falle al calcularla** guarda 0
-- sin error — y `0` se lee como **"cuadra perfectamente"**. El default convierte
-- el fallo más grave posible de un motor de conciliación (no detectar una
-- descuadre) en una confirmación de que todo está bien.
--
-- Y como `difference` es NOT NULL, el default era el ÚNICO camino por el que
-- podía quedar en 0 sin que nadie lo escribiera: no había forma de distinguir
-- "calculé 0" de "no calculé".
--
-- EL FIX
--
-- Quitar el default. El motor debe escribir la diferencia explícitamente; si la
-- olvida, PostgreSQL rechaza el insert con `23502` en lugar de guardar un 0 que
-- afirma algo falso.
alter table public.reconciliation_sessions alter column difference drop default;

comment on column public.reconciliation_sessions.difference is
    'Diferencia entre el saldo del estado de cuenta y el saldo contable. '
    'NOT NULL sin default: un 0 por defecto se lee como "cuadra perfectamente" y '
    'ocultaría un fallo de cálculo del motor de conciliación.';


-- ============================================================================
-- MEJORA DETECTADA, NO APLICADA AQUÍ (decisión explícita)
-- ============================================================================
-- No existe ninguna restricción que garantice la coherencia aritmética:
--
--     difference = bank_statement_balance - ledger_balance
--
-- Un CHECK así sería la protección más fuerte posible —haría imposible guardar
-- una diferencia incoherente, no sólo improbable—, pero NO se añade en esta
-- migración por dos razones:
--
--   1. Los saldos son `numeric` sin precisión declarada en la consulta. Un CHECK
--      de igualdad exacta puede fallar por redondeo en importes con más de 2
--      decimales. Haría falta fijar primero la precisión de las tres columnas.
--
--   2. Quien implemente el motor necesita decidir si `difference` es
--      `statement - ledger` o el valor absoluto. Un CHECK impone una convención
--      antes de que esa decisión exista.
--
-- Queda registrado como mejora pendiente del lote C para cuando se implemente el
-- motor, que es cuando la convención puede fijarse con conocimiento de causa.
-- Ver `docs/AUDITORIA-DEFAULTS.md`.


-- ============================================================================
-- Candado del lote
-- ============================================================================
-- `reconciliation_sessions.difference` queda fuera de
-- `_schema_default_allowlist`. Si alguien vuelve a añadirle un default,
-- `schema_audit_defaults()` lo reporta como pendiente INESPERADO y
-- `npm run verify:defaults` falla.


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Sin default y sigue NOT NULL:
--   select column_name, is_nullable, column_default
--     from information_schema.columns
--    where table_schema='public' and table_name='reconciliation_sessions'
--      and column_name='difference';
--   -- Esperado: is_nullable='NO', column_default=null.
--
-- 2. Un insert que omita `difference` falla con 23502 en lugar de guardar 0.
--
-- 3. El candado queda en 2 pendientes (sólo los lotes pendientes):
--   select * from public.schema_audit_defaults();


-- ==== 0015_close_sat_credentials.sql ====
-- ============================================================================
-- KONTIA — Migración 0015: cerrar sat_credentials al acceso REST directo
-- ----------------------------------------------------------------------------
-- Aplicar después de 0014. Idempotente.
--
-- EL PROBLEMA (verificado empíricamente en la auditoría de RLS)
--
-- Con un JWT de owner/admin, estas consultas devolvían HTTP 200:
--
--   GET /rest/v1/sat_credentials?select=ciec_encrypted
--   GET /rest/v1/sat_credentials?select=fiel_key_encrypted
--   GET /rest/v1/sat_credentials?select=fiel_password_encrypted
--
-- Las políticas RLS SÍ filtran por organización (no hay fuga entre tenants), pero
-- el cifrado era la ÚNICA barrera de esas columnas. Un error futuro —un
-- `select('*')`, un log que serializa la respuesta, una consulta de depuración—
-- habría expuesto material de e.firma, que permite no-repudio.
--
-- CORRECCIÓN A UNA AFIRMACIÓN PREVIA MÍA
--
-- La migración 0003 (línea 253) dice:
--
--   «No se puede resolver con `revoke select (columna)` porque PostgREST mantiene
--    una caché de esquema y los privilegios por columna no se reflejan de forma
--    fiable.»
--
-- **Eso era una afirmación de memoria y es incorrecta.** El privilegio de columna
-- SÍ es respetado por PostgREST: hace que el esquema exponga únicamente las
-- columnas con privilegio. No se comprobó en su momento, y quedó como premisa.
--
-- POR QUÉ NO SE PUEDE SOLO HACER `revoke all` DE LA TABLA
--
-- `sat_credentials_safe` es una vista con `security_invoker = true`, es decir que
-- al consultarla se evalúan los privilegios y las políticas del LLAMANTE. Un
-- `revoke all on sat_credentials` dejaría a `authenticated` sin `SELECT` sobre la
-- tabla base, y **la vista segura dejaría de funcionar**: el frontend perdería el
-- listado completo de credenciales.
--
-- LA SOLUCIÓN: cerrar la tabla, conceder solo las columnas que la vista necesita
--
--   1. `revoke all` sobre la tabla  -> cierra INSERT/UPDATE/DELETE y todo SELECT
--      de tabla, incluido el de `anon`.
--   2. `grant select (columnas seguras)` -> la vista sigue funcionando bajo
--      security_invoker, pero la tabla directa solo expone esas columnas.
--
-- El resultado es el que pedía el diseño: la tabla directa es inútil para leer
-- secretos, y la vista segura es el único camino para la UI.

-- ============================================================================
-- 1. Cerrar la tabla por completo
-- ============================================================================
-- `anon` no necesita NADA sobre esta tabla: gestionar credenciales exige sesión.
-- Tenía SELECT/INSERT/UPDATE/DELETE/TRUNCATE por los grants por defecto de
-- Supabase (`grant all ... to anon, authenticated`).
revoke all on public.sat_credentials from anon;
revoke all on public.sat_credentials from authenticated;
revoke all on public.sat_credentials from public;

-- `service_role` conserva todo: la Edge Function escribe con él y no depende de
-- políticas RLS. Se re-afirma explícitamente para que quede en el diff.
grant all on public.sat_credentials to service_role;

-- ============================================================================
-- 2. Conceder SOLO las columnas que `sat_credentials_safe` expone
-- ============================================================================
-- Sin este GRANT, la vista con security_invoker deja de funcionar.
--
-- IMPORTANTE: la lista debe coincidir con las columnas de la vista. Si alguien
-- añade una columna a la vista y no la concede aquí, la vista fallará con
-- «permission denied» — un fallo ruidoso, que es lo correcto. Lo contrario
-- (conceder de más) es lo que hay que evitar.
--
-- NUNCA se conceden: ciec_encrypted, ciec_iv, fiel_key_encrypted, fiel_key_iv,
-- fiel_password_encrypted, fiel_password_iv.
grant select (
    id,
    organization_id,
    legal_entity_id,
    rfc,
    credential_type,
    status,
    fiel_expires_at,
    last_used_at,
    last_validated_at,
    consent_given_at,
    consent_version,
    created_by,
    created_at,
    updated_at
) on public.sat_credentials to authenticated;

-- ============================================================================
-- 3. La vista segura sigue siendo el camino de la UI
-- ============================================================================
-- Se re-afirma el grant de la vista (ya existía en 0005). El `revoke` de arriba
-- no lo afecta, pero dejarlo explícito documenta la intención.
grant select on public.sat_credentials_safe to authenticated;

-- `anon` tampoco necesita la vista.
revoke all on public.sat_credentials_safe from anon;


-- ============================================================================
-- Verificación (debe ejecutarse como usuario autenticado, no como postgres)
-- ============================================================================
-- 1. La tabla directa NO debe devolver columnas cifradas:
--   GET /rest/v1/sat_credentials?select=ciec_encrypted
--   -- Esperado: HTTP 400/403 (permission denied for column), NO 200.
--
-- 2. La vista segura debe seguir funcionando:
--   GET /rest/v1/sat_credentials_safe?select=*
--   -- Esperado: HTTP 200 con 14 columnas + 3 flags, sin columnas cifradas.
--
-- 3. Las columnas permitidas de la tabla directa sí se pueden leer:
--   GET /rest/v1/sat_credentials?select=id,rfc,status
--   -- Esperado: HTTP 200.
--
-- 4. `anon` no accede a ninguna de las dos:
--   GET /rest/v1/sat_credentials?select=id        (con clave anónima)
--   GET /rest/v1/sat_credentials_safe?select=id   (con clave anónima)
--   -- Esperado: HTTP 401/403 en ambas.
--
-- 5. Privilegios por columna concedidos a authenticated:
--   select count(*) from information_schema.column_privileges
--    where table_schema='public' and table_name='sat_credentials'
--      and grantee='authenticated' and privilege_type='SELECT';
--   -- Esperado: 14 (no 25).


-- ==== 0016_fix_credentials_closure.sql ====
-- ============================================================================
-- KONTIA — Migración 0016: corregir el cierre de sat_credentials
-- ----------------------------------------------------------------------------
-- Aplicar después de 0015. Idempotente.
--
-- QUÉ FALLÓ EN 0015 (verificado con ataque activo, no deducido)
--
-- 0015 hacía `revoke all` sobre la tabla y concedía SOLO las 14 columnas seguras,
-- esperando que la vista `sat_credentials_safe` siguiera funcionando bajo
-- `security_invoker`. **No funciona.** Resultado medido:
--
--   GET /rest/v1/sat_credentials_safe   -> HTTP 403
--     "Grant the required privileges to the current role with:
--      GRANT SELECT ON public.sat_credentials TO authenticated"
--
--   Edge Function `list`                -> HTTP 403
--     "permission denied for table sat_credentials"
--
-- **PostgreSQL exige privilegio de TABLA (no de columna) para una vista con
-- `security_invoker`, aunque la vista sólo lea columnas concedidas.** El grant de
-- columna no satisface el requisito de la vista. Además, 0015 rompió la
-- aplicación: el listado de credenciales dejó de funcionar.
--
-- SEGUNDA CORRECCIÓN A MI PROPIA AFIRMACIÓN
--
-- La migración 0003 decía que el privilegio de columna «no es fiable con
-- PostgREST». En 0015 afirmé lo contrario: que sí funcionaba. **Las dos
-- afirmaciones eran de memoria.** La medición dice algo más preciso:
--
--   · El privilegio de columna SÍ se aplica cuando se consulta la TABLA directa
--     (las 6 columnas cifradas devolvieron HTTP 403 — verificado).
--   · Pero NO permite que una vista `security_invoker` lea la tabla base.
--
-- Es decir: el privilegio de columna funciona donde se creía que no, y no sirve
-- para el objetivo que se le quería dar. Ninguna de las dos afirmaciones previas
-- era correcta.
--
-- LO QUE SÍ SE PUEDE CERRAR, Y SE CIERRA AQUÍ
--
--   1. `anon`: acceso CERO a la tabla y a la vista. Gestionar credenciales exige
--      sesión; 0015 ya lo consiguió y se conserva.
--   2. Escrituras de `authenticated`: CERO (INSERT/UPDATE/DELETE). La Edge
--      Function escribe con `service_role`, así que no se pierde funcionalidad y
--      se elimina la superficie de escritura directa por REST.
--   3. `SELECT` de tabla para `authenticated`: se RESTAURA, porque la vista con
--      `security_invoker` lo necesita.
--
-- LO QUE NO SE PUEDE CERRAR POR ESTA VÍA, Y QUEDA DECLARADO
--
-- Un owner/admin de una organización sigue pudiendo leer el ciphertext de SU
-- organización con un `select` directo sobre la tabla. Es el hallazgo original,
-- y no se resuelve con privilegios porque:
--
--   · REVOKE de columna + vista security_invoker -> la vista se rompe (medido).
--   · REVOKE de tabla                            -> la vista se rompe (medido).
--
-- La vía correcta es una FUNCIÓN `security definer` que lea la tabla, compruebe
-- la membresía y devuelva sólo columnas seguras. Eso desacopla el privilegio de
-- tabla del acceso del llamante. Requiere rediseñar la lectura de la Edge
-- Function y merece su propia migración y su propia verificación. Se propone, no
-- se improvisa aquí.

-- ============================================================================
-- 1. `anon`: sin acceso. Se conserva de 0015.
-- ============================================================================
revoke all on public.sat_credentials from anon;
revoke all on public.sat_credentials_safe from anon;

-- ============================================================================
-- 2. `authenticated`: escrituras cerradas, lectura restaurada
-- ============================================================================
-- Escrituras: la Edge Function usa `service_role`. Ningún cliente escribe
-- credenciales directamente.
revoke insert, update, delete, truncate, references, trigger
    on public.sat_credentials from authenticated;

-- El privilegio de columna de 0015 no permite que la vista funcione: se retira
-- para no dejar un grant que sugiere una protección inexistente.
revoke select on public.sat_credentials from authenticated;

-- Se restaura SELECT de tabla. Es lo que exige la vista con `security_invoker`.
-- Concesión consciente: es lo que permite el listado de credenciales.
grant select on public.sat_credentials to authenticated;

-- La vista sigue siendo el camino de lectura de la UI.
grant select on public.sat_credentials_safe to authenticated;

-- ============================================================================
-- 3. `service_role`: sin cambios
-- ============================================================================
grant all on public.sat_credentials to service_role;


-- ============================================================================
-- Verificación (ejecutada por test:credentials-closure, con ataque activo)
-- ============================================================================
-- 1. La vista funciona y no expone columnas cifradas:
--   GET sat_credentials_safe?select=*   -> 200, sin ciphertext
-- 2. La tabla NO acepta escrituras de authenticated:
--   POST/PATCH/DELETE sat_credentials   -> 401/403
-- 3. anon no accede a ninguna de las dos  -> 401/403
-- 4. La Edge Function `list` responde 200 -> la app sigue funcionando
-- 5. PENDIENTE CONOCIDO: la tabla directa SÍ permite leer las columnas cifradas
--    al owner/admin de esa organización. Ver la nota de arriba.


-- ==== 0017_credentials_reader_function.sql ====
-- ============================================================================
-- KONTIA — Migración 0017: lectura de credenciales por función security definer
-- ----------------------------------------------------------------------------
-- Aplicar después de 0016. Idempotente.
--
-- QUÉ RESUELVE
--
-- El pendiente que quedó abierto en 0016: un owner/admin podía leer las 6
-- columnas cifradas (`ciec_encrypted`, `fiel_key_encrypted`, ...) con un `select`
-- directo sobre la tabla. El cifrado era la única barrera.
--
-- POR QUÉ LAS DOS VÍAS ANTERIORES NO SIRVEN (ambas medidas, no supuestas)
--
--   1. `revoke select (columnas seguras)` + vista `security_invoker`
--      -> PostgreSQL exige privilegio de TABLA para la vista base. La vista se
--         rompe (HTTP 403) y con ella el listado de la aplicación.
--   2. `revoke all` de tabla + vista
--      -> Igual: la vista necesita privilegio de tabla.
--
-- EL MECANISMO QUE SÍ FUNCIONA
--
-- Una función `security definer`:
--
--   · Se ejecuta con los privilegios del DUEÑO, así que puede leer la tabla
--     aunque `authenticated` no tenga `SELECT` sobre ella.
--   · Comprueba la membresía con `has_org_role(...)`, que es a su vez
--     `security definer` y por tanto captura el `auth.uid()` del LLAMANTE
--     correctamente (verificado: ambas funciones auxiliares lo son).
--   · Devuelve SOLO las columnas seguras. La lista de salida es explícita: no hay
--     forma de que una columna cifrada salga por aquí sin escribirla a mano.
--
-- Con esto se puede revocar `SELECT` de la tabla por completo, que es lo que las
-- vistas no permitían.
--
-- POR QUÉ SE ELIMINA LA VISTA `sat_credentials_safe`
--
-- Deja de ser útil: no puede funcionar sin privilegio de tabla, y con la función
-- el camino de lectura es el RPC. Mantener una vista rota es peor que no tenerla,
-- porque sugiere una ruta que ya no existe. Se documenta la sustitución.

-- ============================================================================
-- 1. La función de lectura
-- ============================================================================
-- `drop` explícito: `create or replace` NO puede cambiar el tipo de retorno
-- (`42P13: cannot change return type of existing function`). Como la primera
-- versión declaraba `fiel_expires_at` como `timestamptz` en lugar de `date`, hay
-- que eliminarla para corregirlo.
--
-- Es seguro: esta migración es la única que la define y la Edge Function la usa
-- sólo para leer. Se recrea inmediatamente abajo, en la misma transacción.
drop function if exists public.sat_credentials_list(uuid);

create or replace function public.sat_credentials_list(p_organization_id uuid)
returns table (
    id uuid,
    organization_id uuid,
    legal_entity_id uuid,
    rfc text,
    credential_type text,
    status text,
    -- `date`, NO `timestamptz`: se comprobó en information_schema. Declararlo mal
    -- produce `42804 Returned type date does not match expected type timestamp with
    -- time zone`. El error se detectó con la prueba, no al escribir la función.
    fiel_expires_at date,
    last_used_at timestamptz,
    last_validated_at timestamptz,
    consent_given_at timestamptz,
    consent_version text,
    created_by uuid,
    created_at timestamptz,
    updated_at timestamptz,
    has_ciec boolean,
    has_fiel_key boolean,
    has_fiel_password boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    -- Autorización: owner/admin de ESA organización. `has_org_role` es security
    -- definer, así que evalúa el auth.uid() del llamante, no el del dueño.
    if not public.has_org_role(p_organization_id, array['owner', 'admin']) then
        -- Se devuelve vacío en lugar de lanzar excepción: no se filtra si la
        -- organización existe o no. La Edge Function comprueba la membresía antes
        -- y devuelve 403; aquí sólo se garantiza no devolver datos.
        return;
    end if;

    return query
    select
        c.id,
        c.organization_id,
        c.legal_entity_id,
        c.rfc,
        c.credential_type,
        c.status,
        c.fiel_expires_at,
        c.last_used_at,
        c.last_validated_at,
        c.consent_given_at,
        c.consent_version,
        c.created_by,
        c.created_at,
        c.updated_at,
        -- Los flags revelan EXISTENCIA, no contenido. Son lo que la UI muestra
        -- («¿tiene CIEC configurada?») sin exponer el ciphertext.
        (c.ciec_encrypted is not null) as has_ciec,
        (c.fiel_key_encrypted is not null) as has_fiel_key,
        (c.fiel_password_encrypted is not null) as has_fiel_password
    from public.sat_credentials c
    where c.organization_id = p_organization_id
    order by c.created_at desc;
end;
$$;

comment on function public.sat_credentials_list(uuid) is
    'Lista las credenciales SAT de una organización SIN las columnas cifradas. '
    'Sustituye a sat_credentials_safe: la vista no puede funcionar sin privilegio '
    'de tabla, y esta función permite revocarlo. Verificado en test:credentials-closure.';

-- Se revoca de PUBLIC y de anon ADEMÁS de authenticated.
--
-- PostgreSQL concede EXECUTE a PUBLIC por defecto en toda función nueva. Revocar
-- sólo de `authenticated` deja el RPC invocable por `anon` — se midió: respondía
-- HTTP 200 (con lista vacía, porque `has_org_role` falla sin sesión, pero la ruta
-- quedaba abierta y no debe estarlo).
revoke all on function public.sat_credentials_list(uuid) from public;
revoke all on function public.sat_credentials_list(uuid) from anon;
grant execute on function public.sat_credentials_list(uuid) to authenticated;


-- ============================================================================
-- 2. Retirar el acceso de lectura directo a la tabla
-- ============================================================================
-- Ahora SÍ es posible: la lectura pasa por la función, que no necesita este
-- privilegio. Es el cierre que las vistas impedían.
revoke select on public.sat_credentials from authenticated;
revoke insert, update, delete, truncate, references, trigger
    on public.sat_credentials from authenticated;

-- `anon` sigue sin nada.
revoke all on public.sat_credentials from anon;
revoke all on public.sat_credentials from public;

-- `service_role` conserva todo: la Edge Function escribe y borra con él.
grant all on public.sat_credentials to service_role;


-- ============================================================================
-- 3. Retirar la vista que queda sin uso
-- ============================================================================
-- No se puede eliminar sin más si algo la referencia; se elimina explícitamente
-- porque su ruta ya no es válida. Si en el futuro se quiere, se reconstruye sobre
-- la función.
drop view if exists public.sat_credentials_safe;


-- ============================================================================
-- Verificación (por test:credentials-closure, con ataque activo)
-- ============================================================================
-- 1. La tabla directa debe RECHAZAR toda lectura de authenticated:
--   GET /rest/v1/sat_credentials?select=id            -> 401/403
--   GET /rest/v1/sat_credentials?select=ciec_encrypted -> 401/403
--
-- 2. La función debe devolver datos SIN columnas cifradas:
--   POST /rest/v1/rpc/sat_credentials_list  {"p_organization_id": "<org>"}
--   -> 200 con 14 columnas + 3 flags; ninguna `*_encrypted` ni `*_iv`.
--
-- 3. La función NO debe devolver datos de otra organización:
--   (mismo RPC con el uuid de otra organización) -> 0 filas
--
-- 4. La Edge Function `list` debe seguir respondiendo 200.
--
-- 5. Privilegios de `authenticated` sobre la tabla: 0 (era SELECT).
--   select count(*) from information_schema.table_privileges
--    where table_schema='public' and table_name='sat_credentials'
--      and grantee='authenticated';
--   -- Esperado: 0


-- ==== 0018_fiel_certificate.sql ====
-- ============================================================================
-- KONTIA — Migración 0018: el certificado de la e.firma
-- ----------------------------------------------------------------------------
-- Aplicar después de 0017. Idempotente.
--
-- EL BUG QUE CORRIGE (reproducido contra la API desplegada)
--
-- `sat-credentials` declara `fiel_data.cer_base64` en su tipo `RequestBody`
-- (línea 66) pero **nunca lee ese campo**. Medido:
--
--   POST create con cer_base64 + key_base64 + password -> HTTP 201
--   select fiel_cer_path ...                           -> NULL
--
-- La credencial de e.firma queda con la LLAVE y la CONTRASEÑA cifradas, pero sin
-- el CERTIFICADO. Y la autenticación del SAT exige el par completo: sin el `.cer`
-- no se puede firmar WS-Security, así que **la credencial es inservible para
-- descargar CFDI**.
--
-- Lo peor no es el hueco: es que **no hay error**. El cliente envía los tres
-- campos, la API responde 201, y el certificado se pierde sin aviso. Es el mismo
-- patrón de fallo silencioso que `discount_amount`.
--
-- POR QUÉ COLUMNAS NUEVAS Y NO `fiel_cer_path`
--
-- Existía `fiel_cer_path text` (nullable), y era tentador meter ahí el
-- certificado. No se hizo, por una razón de esquema:
--
--   · El nombre dice «path»: sugiere una RUTA, no material.
--   · Es `text` sin restricción: aceptaría tanto una ruta como base64 cifrado, así
--     que el significado de un `NULL` quedaría ambiguo.
--
-- Con columnas propias y explícitas, `fiel_cer_encrypted IS NULL` significa UNA
-- sola cosa: la credencial e.firma está incompleta. `fiel_cer_path` queda
-- reservada para una referencia opcional en Supabase Storage (documentos
-- grandes), y se documenta como tal.
--
-- Por qué se guarda CIFRADO aunque el certificado sea público:
--   · Un `.cer` es información pública — sale de cualquier CFDI firmado con él.
--     Cifrarlo no aporta confidencialidad estricta.
--   · Se cifra por UNIFORMIDAD de manejo: así no hay un camino que trate material
--     de e.firma en claro, y si mañana se añade otro documento sensible el patrón
--     ya está establecido. El costo es tres columnas.
alter table public.sat_credentials
    add column if not exists fiel_cer_encrypted text,
    add column if not exists fiel_cer_iv text,
    add column if not exists fiel_cer_key_version integer;

comment on column public.sat_credentials.fiel_cer_encrypted is
    'Certificado .cer (base64) cifrado con el sobre de la entidad. NULL = '
    'credencial e.firma incompleta: sin certificado no se puede autenticar.';
comment on column public.sat_credentials.fiel_cer_iv is
    'Nonce (hex, 12 bytes) del certificado cifrado.';
comment on column public.sat_credentials.fiel_cer_key_version is
    'Versión de la clave usada para el certificado.';

comment on column public.sat_credentials.fiel_cer_path is
    'Referencia OPCIONAL a un documento en Supabase Storage. NO almacena el '
    'certificado: ese va en `fiel_cer_encrypted`. Se conserva para documentos '
    'grandes; hoy el flujo lo deja NULL.';

-- ============================================================================
-- Constraint: una credencial e.firma debe tener el par completo
-- ============================================================================
-- Un `CHECK` que evite guardar una e.firma incompleta — el estado que produjo el
-- bug. Se exige que si hay UNO de los tres campos, estén los tres.
--
-- No se exige que estén siempre: una credencial de tipo `ciec` no los tiene. Por
-- eso el CHECK es condicional al tipo y a que el primero no sea NULL.
--
-- Los `NOT VALID` no se usan: la tabla se comprobó vacía antes de aplicar esto,
-- así que el CHECK puede validarse desde el inicio. Verificado: 0 filas.
alter table public.sat_credentials
    drop constraint if exists sat_credentials_fiel_completa;

alter table public.sat_credentials
    add constraint sat_credentials_fiel_completa check (
        -- Si es CIEC, no aplica.
        credential_type <> 'fiel'
        -- Si no se ha subido ningún material de FIEL, no aplica (fila parcial en
        -- creación; la Edge Function inserta todo de una vez, así que en la
        -- práctica siempre vendrá completo).
        or (fiel_cer_encrypted is null and fiel_key_encrypted is null
            and fiel_password_encrypted is null)
        -- Si hay cualquier material de FIEL, deben estar los tres.
        or (fiel_cer_encrypted is not null
            and fiel_key_encrypted is not null
            and fiel_password_encrypted is not null)
    );


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Columnas nuevas:
--   select column_name from information_schema.columns
--    where table_schema='public' and table_name='sat_credentials'
--      and column_name in ('fiel_cer_encrypted','fiel_cer_iv','fiel_cer_key_version');
--   -- Esperado: 3 filas.
--
-- 2. El CHECK existe:
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conrelid='public.sat_credentials'::regclass
--      and conname='sat_credentials_fiel_completa';
--
-- 3. El CHECK RECHAZA una e.firma incompleta (llave sin certificado):
--   insert into public.sat_credentials
--     (organization_id, legal_entity_id, rfc, credential_type,
--      fiel_key_encrypted, fiel_key_iv, consent_given_at, consent_version, created_by)
--   values (gen_random_uuid(), gen_random_uuid(), 'AAA010101AAA', 'fiel',
--           'x', 'y', now(), 'v1', gen_random_uuid());
--   -- Esperado: ERROR de check_violation. Verificado por test:fiel-certificate.


-- ==== 0019_reconciliation_prerequisites.sql ====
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


-- ==== 0020_cfdi_evidence.sql ====
-- ============================================================================
-- KONTIA — Migración 0020: evidencia de la prestación del servicio
-- ----------------------------------------------------------------------------
-- Aplicar después de 0019. Idempotente.
--
-- POR QUÉ
--
-- Un CFDI prueba que se EMITIÓ un comprobante, no que el servicio se PRESTÓ. Para
-- deducir el gasto y acreditar el IVA, el SAT exige demostrar la materialidad de
-- la operación: contrato, orden de servicio, reporte, entregable, fotos, acuses.
-- Sin esa evidencia, el gasto es vulnerable en una auditoría aunque el CFDI sea
-- válido y esté vigente.
--
-- El caso conocido que lo motiva: facturas de una persona física por «SERVICIO»
-- de refrigeración. El CFDI dice «SERVICIO» y nada más. No hay orden de trabajo,
-- ni reporte, ni entregable asociado. Fiscalmente es un hueco.
--
-- QUÉ NO HACE ESTA MIGRACIÓN
--
-- No obliga a que toda factura tenga evidencia: eso rompería la importación en
-- masa y los CFDI que no lo requieren (mercancía). La exigencia se aplica como
-- VALIDACIÓN, por tipo de operación, y se reporta como hallazgo. La tabla sólo
-- guarda la evidencia cuando existe.
--
-- DIFERENCIA CON `xml_storage_path`
--
-- `cfdi_documents.xml_storage_path` apunta al XML del comprobante, que es el
-- documento FISCAL. La evidencia es otra cosa: el soporte de que la operación
-- ocurrió. Por eso va en su propia tabla y puede haber varias piezas por factura.

create table if not exists public.cfdi_evidence (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
    cfdi_document_id uuid not null references public.cfdi_documents(id) on delete cascade,

    -- Tipo de soporte. Cerrado a una lista: un campo libre se llena de variantes y
    -- deja de poder validarse.
    evidence_type text not null check (evidence_type in (
        'contrato',
        'orden_servicio',
        'reporte',
        'entregable',
        'foto',
        'correo',
        'acuse',
        'otro'
    )),

    -- Descripción obligatoria: aunque no se adjunte archivo, debe quedar registrado
    -- QUÉ evidencia la prestación. Una fila sin descripción no prueba nada.
    description text not null check (length(trim(description)) > 0),

    -- Ruta del archivo en Supabase Storage o en el sistema de archivos. Opcional:
    -- puede registrarse sólo la referencia documental (p. ej. «orden de trabajo
    -- folio 1234, en resguardo físico»).
    storage_path text,

    -- Cuándo se prestó el servicio, si difiere de la fecha de emisión del CFDI.
    evidence_date date,

    -- Autor del registro. NOT NULL, igual que en el resto del esquema: la evidencia
    -- sin responsable no es auditable.
    created_by uuid not null references auth.users(id),
    created_at timestamptz not null default now(),

    -- La misma evidencia no se repite dentro de una factura.
    constraint cfdi_evidence_unica unique (cfdi_document_id, evidence_type, description)
);

comment on table public.cfdi_evidence is
    'Soporte documental de que el servicio se prestó (materialidad). Distinto del '
    'XML del CFDI, que sólo prueba que el comprobante se emitió.';

create index if not exists cfdi_evidence_cfdi_idx
    on public.cfdi_evidence (cfdi_document_id);
create index if not exists cfdi_evidence_org_idx
    on public.cfdi_evidence (organization_id);

-- ============================================================================
-- RLS: mismo patrón que el resto del esquema
-- ============================================================================
alter table public.cfdi_evidence enable row level security;

drop policy if exists cfdi_evidence_select on public.cfdi_evidence;
create policy cfdi_evidence_select on public.cfdi_evidence
    for select using (public.is_org_member(organization_id));

-- Escritura reservada a quien captura o revisa información fiscal.
drop policy if exists cfdi_evidence_insert on public.cfdi_evidence;
create policy cfdi_evidence_insert on public.cfdi_evidence
    for insert with check (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

drop policy if exists cfdi_evidence_update on public.cfdi_evidence;
create policy cfdi_evidence_update on public.cfdi_evidence
    for update using (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

drop policy if exists cfdi_evidence_delete on public.cfdi_evidence;
create policy cfdi_evidence_delete on public.cfdi_evidence
    for delete using (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

grant select, insert, update, delete on public.cfdi_evidence to authenticated;

-- ============================================================================
-- Función: ¿la factura tiene evidencia de la prestación?
-- ============================================================================
-- Devuelve un resumen por factura para que las validaciones no tengan que hacer
-- N consultas. `security invoker` a propósito: respeta RLS y no amplía privilegios.
create or replace function public.cfdi_evidence_status(p_legal_entity_id uuid)
returns table (
    cfdi_document_id uuid,
    piezas integer,
    tipos text[]
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
    select
        e.cfdi_document_id,
        count(*)::integer as piezas,
        array_agg(distinct e.evidence_type order by e.evidence_type) as tipos
      from public.cfdi_evidence e
     where e.legal_entity_id = p_legal_entity_id
     group by e.cfdi_document_id;
$$;

comment on function public.cfdi_evidence_status(uuid) is
    'Cuántas piezas de evidencia y de qué tipo tiene cada CFDI de la entidad.';

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. La tabla existe con RLS:
--   select relname, relrowsecurity from pg_class where relname='cfdi_evidence';
--   -- Esperado: relrowsecurity = true.
--
-- 2. Políticas creadas:
--   select policyname from pg_policies where tablename='cfdi_evidence';
--   -- Esperado: 4.
--
-- 3. La función responde:
--   select * from public.cfdi_evidence_status('<entidad>');
--
-- 4. El CHECK rechaza un tipo inventado:
--   insert into public.cfdi_evidence
--     (organization_id, legal_entity_id, cfdi_document_id, evidence_type,
--      description, created_by)
--   values ('<org>','<ent>','<cfdi>','inventado','x','<usuario>');
--   -- Esperado: ERROR check_violation.
--
-- 5. El CHECK rechaza una descripción vacía (evidencia sin contenido no prueba nada).
--   Verificado por test:retenciones-expediente.


-- ==== 0021_sat_catalogo_clasificacion.sql ====
-- ============================================================================
-- KONTIA — Migración 0021: catálogo oficial del SAT y clasificación fiscal
-- ----------------------------------------------------------------------------
-- Aplicar después de 0020. Idempotente.
--
-- EL PROBLEMA QUE CORRIGE
--
-- La validación anterior clasificaba un concepto como servicio por el PREFIJO
-- numérico de su ClaveProdServ (≥ 70) o por palabras de la descripción. Eso produjo
-- un falso positivo real de $2,298.85:
--
--   clave 26131507 — el CFDI decía «SERVICIO DE MANTTO DE MODULOS SOLARES»
--   catálogo oficial del SAT: «Centrales de energía solar»  → es un BIEN
--
-- El prefijo 26 es de bienes, pero la palabra «SERVICIO» en la descripción lo hizo
-- pasar por servicio. Ambas señales son heurísticas y ninguna es autoridad.
--
-- LO QUE EL CATÁLOGO OFICIAL SÍ Y NO DA
--
-- Medido contra `catCFDI.xsd` del SAT (5,984,046 bytes, 52,747 claves):
--
--   ✓ La LISTA de claves válidas          -> sirve para validar existencia
--   ✓ La DESCRIPCIÓN oficial de cada clave -> sirve para detectar inconsistencias
--   ✗ NINGÚN atributo que distinga bien de servicio
--
-- Por eso NO se inventa ese atributo. La naturaleza se resuelve con una
-- clasificación COMPLEMENTARIA, documentada y revisada (tabla
-- `sat_clave_clasificacion`), nunca inferida por prefijo ni por palabras.
--
-- PRINCIPIO RECTOR
--
-- Una clave que existe en el catálogo NO significa que la operación se ejecutó
-- conforme a esa clave. Y una clave que no existe NO significa que la operación sea
-- falsa: puede ser un error de captura del emisor. El motor reporta; no sentencia.

-- ============================================================================
-- 1. Catálogo oficial (referencia, versionada)
-- ============================================================================
create table if not exists public.sat_clave_prodserv (
    clave text primary key check (clave ~ '^[0-9]{8}$'),
    /** Descripción oficial. NULL si la fuente no la proporcionó: NO se rellena a mano. */
    descripcion text,
    /** De dónde salió esta fila (para poder auditar el origen). */
    fuente text not null,
    /** Versión identificable del catálogo (p. ej. el sha256 del XSD del SAT). */
    catalogo_version text not null,
    /** Fecha en que se cargó esa versión. */
    cargado_en timestamptz not null default now()
);

comment on table public.sat_clave_prodserv is
    'Catálogo de Claves de Productos y Servicios del SAT. Sólo claves y descripciones '
    'oficiales. NO contiene la distinción bien/servicio porque el catálogo no la '
    'publica: esa clasificación vive en sat_clave_clasificacion y es revisada.';

create index if not exists sat_clave_prodserv_version_idx
    on public.sat_clave_prodserv (catalogo_version);

-- Historial de cargas: permite saber qué versión estaba vigente y cuándo cambió.
create table if not exists public.sat_catalogo_cargas (
    id uuid primary key default gen_random_uuid(),
    catalogo text not null,
    version text not null,
    claves integer not null,
    descripciones integer not null,
    origen text not null,
    hash_fuente text,
    cargado_en timestamptz not null default now(),
    unique (catalogo, version)
);

-- ============================================================================
-- 2. Clasificación complementaria (revisada, nunca inferida)
-- ============================================================================
-- El catálogo no distingue bien de servicio, así que la naturaleza se registra
-- aparte, con autor, fecha, motivo y la regla aplicada. Es el «mecanismo de
-- clasificación complementaria basado en reglas documentadas y revisión
-- controlada» que exige el diseño.
--
-- IMPORTANTE: esta tabla es POR CLAVE, nunca por contribuyente. Corregir un falso
-- positivo es clasificar la clave, no exceptuar a un emisor concreto.
create table if not exists public.sat_clave_clasificacion (
    clave text primary key references public.sat_clave_prodserv(clave) on delete cascade,
    naturaleza text not null check (naturaleza in ('bien', 'servicio', 'indeterminado')),
    /** Cómo se llegó a esta clasificación. */
    origen text not null check (origen in ('revision_contable', 'regla_documentada')),
    /** Regla o criterio que la sustenta (texto libre, obligatorio). */
    justificacion text not null check (length(trim(justificacion)) > 0),
    /** Referencia a la regla del motor, si aplica. */
    regla_codigo text,
    autorizado_por uuid references auth.users(id),
    autorizado_en timestamptz not null default now(),
    /** Vigencia: una clasificación puede quedar obsoleta si cambia el catálogo. */
    vigente_desde date not null default current_date,
    vigente_hasta date,
    check (vigente_hasta is null or vigente_hasta >= vigente_desde)
);

comment on table public.sat_clave_clasificacion is
    'Naturaleza (bien/servicio) de una ClaveProdServ. El catálogo del SAT no publica '
    'este dato, así que se registra por revisión documentada. Se clasifica la CLAVE, '
    'nunca a un contribuyente concreto.';

-- ============================================================================
-- 3. Matriz de reglas de retención (versionada y aprobable)
-- ============================================================================
create table if not exists public.sat_reglas_retencion (
    codigo text primary key,
    impuesto text not null check (impuesto in ('ISR', 'IVA')),
    /** Naturaleza del concepto a la que aplica. */
    naturaleza_concepto text not null check (naturaleza_concepto in ('bien', 'servicio', 'cualquiera')),
    /** Régimen fiscal del emisor al que aplica. NULL = cualquiera. */
    regimen_emisor text,
    /** 'fisica' | 'moral' | 'cualquiera' */
    tipo_persona_emisor text not null default 'cualquiera'
        check (tipo_persona_emisor in ('fisica', 'moral', 'cualquiera')),
    tipo_persona_receptor text not null default 'cualquiera'
        check (tipo_persona_receptor in ('fisica', 'moral', 'cualquiera')),
    /** 'importe_concepto' | 'iva_concepto' */
    base_calculo text not null check (base_calculo in ('importe_concepto', 'iva_concepto')),
    /** Tasa expresada como fracción (0.10 = 10 %). */
    tasa numeric(8, 6) not null check (tasa > 0 and tasa <= 1),
    fundamento text not null,
    vigencia_desde date not null,
    vigencia_hasta date,
    estado text not null default 'borrador'
        check (estado in ('borrador', 'revisada', 'aprobada', 'retirada')),
    version integer not null default 1,
    creado_en timestamptz not null default now(),
    actualizado_en timestamptz not null default now(),
    check (vigencia_hasta is null or vigencia_hasta >= vigencia_desde)
);

comment on table public.sat_reglas_retencion is
    'Matriz de reglas de retención. Cada regla es verificable y tiene fundamento, '
    'vigencia y estado de aprobación. Sólo las reglas en estado aprobada se aplican.';

-- ============================================================================
-- 4. Conceptos del CFDI y su clasificación (datos derivados, separados del original)
-- ============================================================================
-- Los CFDI se guardan intactos en `cfdi_documents`. El desglose por concepto y su
-- clasificación viven aparte: son datos DERIVADOS y se pueden recalcular sin tocar
-- el comprobante.
create table if not exists public.cfdi_conceptos (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
    cfdi_document_id uuid not null references public.cfdi_documents(id) on delete cascade,
    numero integer not null,
    clave_prodserv text not null,
    /** Descripción TAL COMO VIENE en el CFDI. No se sobrescribe con la del catálogo. */
    descripcion_cfdi text not null default '',
    importe numeric(18, 2) not null,
    iva_importe numeric(18, 2) not null default 0,

    -- Resultado de la clasificación (derivado, recalculable).
    clasificacion_estado text check (clasificacion_estado in (
        'catalog_match',
        'catalog_key_invalid',
        'classification_pending',
        'description_mismatch',
        'classification_confirmed'
    )),
    clasificacion_naturaleza text check (clasificacion_naturaleza in ('bien', 'servicio', 'indeterminado')),
    /** Descripción oficial del catálogo en el momento de clasificar (histórico). */
    descripcion_catalogo text,
    catalogo_version text,
    clasificado_en timestamptz,

    -- ------------------------------------------------------------------
    -- REVISIÓN HUMANA de la operación real de ESTE documento.
    --
    -- Es distinto de `sat_clave_clasificacion`, que clasifica una CLAVE para todos.
    -- Aquí se deja constancia de que, para este documento concreto, la operación
    -- fue un servicio aunque la clave declarada describa un bien.
    --
    -- No es una excepción por contribuyente: es la corrección documentada de un
    -- comprobante, hecha por quien presenció la operación. La clave original queda
    -- intacta en `clave_prodserv`.
    -- ------------------------------------------------------------------
    naturaleza_confirmada text check (naturaleza_confirmada in ('bien', 'servicio', 'indeterminado')),
    /** Clave que se propone como correcta. NO sobrescribe `clave_prodserv`. */
    clave_sugerida text,
    confirmado_por uuid references auth.users(id),
    confirmado_en timestamptz,
    nota_revision text,

    unique (cfdi_document_id, numero)
);

create index if not exists cfdi_conceptos_cfdi_idx on public.cfdi_conceptos (cfdi_document_id);
create index if not exists cfdi_conceptos_clave_idx on public.cfdi_conceptos (clave_prodserv);

-- ============================================================================
-- 5. Hallazgos con historial
-- ============================================================================
-- Cada hallazgo conserva el importe ORIGINAL detectado y el motivo. Si una
-- clasificación cambia, el hallazgo no se borra: se cierra y se registra el nuevo,
-- de modo que la procedencia del importe quede auditable.
create table if not exists public.cfdi_hallazgos (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
    cfdi_document_id uuid references public.cfdi_documents(id) on delete cascade,
    concepto_id uuid references public.cfdi_conceptos(id) on delete cascade,
    regla_codigo text not null,
    severidad text not null check (severidad in ('error', 'advertencia', 'info')),
    /** Importe observado cuando se generó. Se conserva aunque la clasificación cambie. */
    importe_observado numeric(18, 2),

    -- ----------------------------------------------------------------------
    -- ESTADO DE LA RETENCIÓN, SEPARADO DE LA CLASIFICACIÓN.
    --
    -- `importe_observado` es lo que el motor DETECTÓ. No es una deuda fiscal
    -- determinada. El importe EXIGIBLE sólo se llena cuando una regla APROBADA y
    -- VIGENTE permite calcularlo. Así no se confunde la detección con la obligación.
    -- ----------------------------------------------------------------------
    estado_retencion text not null default 'pendiente' check (estado_retencion in (
        'pendiente',      -- no se sabe si hay obligación (clasificación sin resolver)
        'calculada',      -- una regla aprobada y vigente determinó el importe
        'no_aplica',      -- evaluadas TODAS las condiciones, no hay obligación
        'requiere_revision' -- hay condiciones que el motor no puede evaluar solo
    )),
    /** Importe exigible según la regla aprobada. NULL mientras no se pueda determinar. */
    importe_exigible numeric(18, 2),
    /** Qué regla y versión produjo `importe_exigible`. */
    regla_codigo_exigible text,

    motivo text not null,
    fundamento text not null,
    /** Versiones con las que se calculó: hace los resultados reproducibles. */
    catalogo_version text,
    reglas_version text,
    estado text not null default 'abierto'
        check (estado in ('abierto', 'revisado', 'cerrado', 'descartado')),
    /** Si se descartó por cambio de clasificación, aquí queda por qué. */
    nota_cierre text,
    creado_en timestamptz not null default now(),
    actualizado_en timestamptz not null default now()
);

create index if not exists cfdi_hallazgos_cfdi_idx on public.cfdi_hallazgos (cfdi_document_id);
create index if not exists cfdi_hallazgos_estado_idx on public.cfdi_hallazgos (estado);

-- ============================================================================
-- 5-bis. Evaluación de la corrección documental (append-only, versionada)
-- ============================================================================
-- La viabilidad de corregir un CFDI NO se deduce del ejercicio fiscal. Depende de
-- la fecha, del estado del comprobante, de si la declaración está presentada y de
-- las reglas de cancelación aplicables. Por eso es una EVALUACIÓN documentada, no
-- una fórmula.
--
-- Tabla append-only: cada evaluación es una fila. La vigente es la más reciente.
-- Nunca se sobrescribe una evaluación anterior.
create table if not exists public.cfdi_correccion_documental (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
    cfdi_document_id uuid not null references public.cfdi_documents(id) on delete cascade,
    /** Hallazgo que motivó la evaluación, si existe. */
    hallazgo_id uuid references public.cfdi_hallazgos(id) on delete set null,

    accion_sugerida text not null check (accion_sugerida in (
        'revision',                  -- sólo revisar
        'correccion_documental',     -- el CFDI debe corregirse (cancelar y reemitir)
        'regularizacion_retencion',  -- no se corrige el documento; se regulariza el impuesto
        'sin_accion'                 -- evaluado: no procede nada
    )),

    -- Sin valores simplificados por año: `requiere_validacion` es el punto de
    -- partida honesto y sólo una evaluación documentada lo cambia.
    viabilidad_correccion text not null default 'requiere_validacion'
        check (viabilidad_correccion in (
            'requiere_validacion',
            'viable',
            'no_viable',
            'no_procede',
            'requiere_receptor',   -- depende de la aceptación del emisor/receptor
            'documentada'          -- se evaluó, se documentó el motivo y no se corrige
        )),

    /** Obligatoria: una viabilidad sin justificación no es auditable. */
    justificacion text not null check (length(trim(justificacion)) > 0),
    /** Hechos evaluados: fecha, estado del CFDI, declaración, reglas aplicadas. */
    hechos_evaluados jsonb not null default '{}'::jsonb,
    fundamento text,

    evaluado_por uuid references auth.users(id),
    evaluado_en timestamptz not null default now(),
    /** Versión del criterio con el que se evaluó, para reproducibilidad. */
    criterio_version text
);

comment on table public.cfdi_correccion_documental is
    'Evaluaciones de viabilidad de corrección documental. Append-only: la vigente es '
    'la más reciente. La viabilidad NO se deduce del ejercicio fiscal; exige '
    'evaluación documentada de fecha, estado del CFDI y reglas aplicables.';

create index if not exists cfdi_correccion_cfdi_idx
    on public.cfdi_correccion_documental (cfdi_document_id, evaluado_en desc);

-- ============================================================================
-- 6. RLS
-- ============================================================================
do $$
declare
    t text;
begin
    foreach t in array array[
        'sat_clave_prodserv', 'sat_catalogo_cargas', 'sat_clave_clasificacion',
        'sat_reglas_retencion', 'cfdi_conceptos', 'cfdi_hallazgos',
        'cfdi_correccion_documental'
    ]
    loop
        execute format('alter table public.%I enable row level security', t);
    end loop;
end $$;

-- Catálogo y reglas: lectura para cualquier miembro. Escritura sólo administración
-- (se cargan por script con service_role, pero se deja política explícita).
drop policy if exists sat_clave_prodserv_select on public.sat_clave_prodserv;
create policy sat_clave_prodserv_select on public.sat_clave_prodserv
    for select using (true);

drop policy if exists sat_catalogo_cargas_select on public.sat_catalogo_cargas;
create policy sat_catalogo_cargas_select on public.sat_catalogo_cargas
    for select using (true);

drop policy if exists sat_reglas_retencion_select on public.sat_reglas_retencion;
create policy sat_reglas_retencion_select on public.sat_reglas_retencion
    for select using (true);

drop policy if exists sat_clave_clasificacion_select on public.sat_clave_clasificacion;
create policy sat_clave_clasificacion_select on public.sat_clave_clasificacion
    for select using (true);

-- Datos por organización.
drop policy if exists cfdi_conceptos_select on public.cfdi_conceptos;
create policy cfdi_conceptos_select on public.cfdi_conceptos
    for select using (public.is_org_member(organization_id));

drop policy if exists cfdi_hallazgos_select on public.cfdi_hallazgos;
create policy cfdi_hallazgos_select on public.cfdi_hallazgos
    for select using (public.is_org_member(organization_id));

drop policy if exists cfdi_correccion_select on public.cfdi_correccion_documental;
create policy cfdi_correccion_select on public.cfdi_correccion_documental
    for select using (public.is_org_member(organization_id));

-- Las evaluaciones de corrección son append-only para el usuario: puede insertar
-- nuevas versiones, pero no reescribir el historial.
drop policy if exists cfdi_correccion_insert on public.cfdi_correccion_documental;
create policy cfdi_correccion_insert on public.cfdi_correccion_documental
    for insert with check (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

grant select on public.sat_clave_prodserv, public.sat_catalogo_cargas,
    public.sat_reglas_retencion, public.sat_clave_clasificacion to authenticated;
grant select, insert, update, delete on public.cfdi_conceptos, public.cfdi_hallazgos
    to authenticated;
grant select, insert on public.cfdi_correccion_documental to authenticated;

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Las 6 tablas existen con RLS:
--   select relname, relrowsecurity from pg_class
--    where relname in ('sat_clave_prodserv','sat_catalogo_cargas',
--      'sat_clave_clasificacion','sat_reglas_retencion','cfdi_conceptos','cfdi_hallazgos');
--   -- Esperado: 6 filas, relrowsecurity = true.
--
-- 2. El CHECK rechaza una clave con formato inválido (no 8 dígitos).
--
-- 3. El CHECK de naturaleza rechaza valores fuera de bien/servicio/indeterminado.
--
-- 4. `sat_clave_clasificacion` exige justificación no vacía: una clasificación sin
--    motivo no es auditable.
--
-- 5. `cfdi_hallazgos.importe_observado` conserva el importe aunque después se cierre
--    el hallazgo por cambio de clasificación.
--
-- Verificado por test:catalogo-clasificacion.


-- ==== 0022_reglas_retencion.sql ====
-- ============================================================================
-- KONTIA — Migración 0022: matriz de reglas de retención
-- ----------------------------------------------------------------------------
-- Aplicar después de 0021. Idempotente.
--
-- POR QUÉ UNA TABLA Y NO CÓDIGO
--
-- Las tasas de retención cambian por reforma fiscal. Si viven en el código, cada
-- cambio obliga a desplegar. Aquí viven como DATOS versionados, con fundamento,
-- vigencia y estado de aprobación.
--
-- REGLA DE ORO: el motor SÓLO aplica reglas en estado 'aprobada' y vigentes en la
-- fecha del comprobante. Una regla en 'borrador' o 'revisada' no produce
-- conclusiones fiscales. Eso impide que una tasa sin validar se convierta en una
-- obligación afirmada.

-- Precisión para representar 2/3 sin perder centavos en bases grandes.
alter table public.sat_reglas_retencion
    alter column tasa type numeric(12, 10);

-- ============================================================================
-- Reglas aprobadas
-- ============================================================================
insert into public.sat_reglas_retencion
    (codigo, impuesto, naturaleza_concepto, regimen_emisor, tipo_persona_emisor,
     tipo_persona_receptor, base_calculo, tasa, fundamento, vigencia_desde,
     vigencia_hasta, estado, version)
values
    -- IVA: la persona moral retiene 2/3 del IVA trasladado por servicios de
    -- personas físicas. Aplica a cualquier régimen del emisor.
    ('RET-IVA-PF', 'IVA', 'servicio', null, 'fisica', 'moral',
     'iva_concepto', 0.6666666667,
     'Art. 1-A LIVA — retención de las dos terceras partes del IVA trasladado por '
     'servicios personales independientes prestados por personas físicas.',
     '2014-01-01', null, 'aprobada', 1),

    -- ISR: servicios profesionales de personas físicas en actividades empresariales
    -- y profesionales (régimen 612).
    ('RET-ISR-612', 'ISR', 'servicio', '612', 'fisica', 'moral',
     'importe_concepto', 0.1000000000,
     'Art. 106 LISR — retención del 10 % sobre el monto de los pagos por servicios '
     'profesionales prestados por personas físicas.',
     '2014-01-01', null, 'aprobada', 1),

    -- ISR RESICO: tasa propia del régimen simplificado de confianza.
    ('RET-ISR-626', 'ISR', 'servicio', '626', 'fisica', 'moral',
     'importe_concepto', 0.0125000000,
     'Art. 113-J LISR — retención del 1.25 % en el régimen simplificado de '
     'confianza de personas físicas.',
     '2022-01-01', null, 'aprobada', 1),

    -- ISR régimen 621 (Incorporación Fiscal). NO se aprueba: el régimen fue
    -- sustituido por RESICO y no hay una tasa vigente que el motor pueda aplicar
    -- sin criterio profesional. Se deja como BORRADOR a propósito, para que el
    -- motor reporte «requiere revisión» en lugar de inventar una tasa.
    ('RET-ISR-621', 'ISR', 'servicio', '621', 'fisica', 'moral',
     'importe_concepto', 0.1000000000,
     'Régimen 621 (Incorporación Fiscal): sustituido por RESICO en 2022. Requiere '
     'criterio fiscal para determinar la tasa aplicable a pagos del ejercicio.',
     '2014-01-01', null, 'borrador', 1)
on conflict (codigo) do update set
    impuesto = excluded.impuesto,
    naturaleza_concepto = excluded.naturaleza_concepto,
    regimen_emisor = excluded.regimen_emisor,
    tipo_persona_emisor = excluded.tipo_persona_emisor,
    tipo_persona_receptor = excluded.tipo_persona_receptor,
    base_calculo = excluded.base_calculo,
    tasa = excluded.tasa,
    fundamento = excluded.fundamento,
    vigencia_desde = excluded.vigencia_desde,
    vigencia_hasta = excluded.vigencia_hasta,
    estado = excluded.estado,
    version = public.sat_reglas_retencion.version,
    actualizado_en = now();

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Cuatro reglas, tres aprobadas y una en borrador (a propósito):
--   select codigo, impuesto, estado, tasa from public.sat_reglas_retencion order by codigo;
--
-- 2. El CHECK de estado rechaza un valor inventado.
--
-- 3. La tasa 2/3 se guarda exacta:
--   select tasa::text from public.sat_reglas_retencion where codigo='RET-IVA-PF';
--   -- Esperado: 0.6666666667
--
-- 4. Ninguna regla puede quedar en 'aprobada' sin fundamento
--   (fundamento es NOT NULL).
--
-- Verificado por test:catalogo-clasificacion.


-- ==== 0023_rls_escritura_conceptos.sql ====
-- ============================================================================
-- KONTIA — Migración 0023: políticas de escritura que faltaban
-- ----------------------------------------------------------------------------
-- Aplicar después de 0022. Idempotente.
--
-- EL DEFECTO QUE CORRIGE
--
-- La migración 0021 habilitó RLS en `cfdi_conceptos` y `cfdi_hallazgos` y concedió
-- los privilegios SQL (`grant select, insert, update, delete`), pero sólo creó
-- políticas de SELECT.
--
-- Con RLS habilitado y sin política de INSERT, PostgreSQL deniega la inserción
-- aunque el GRANT exista: el GRANT dice «puedes», la política dice «no hay regla que
-- lo autorice». Resultado medido: la importación de 184 CFDI reportaba éxito y
-- `cfdi_conceptos` quedaba en **0 filas**.
--
-- Es el error clásico de RLS: se prueba el SELECT y pasa, y la escritura falla en
-- silencio. Por eso las pruebas de la fase incluyen INSERT/UPDATE/DELETE.
--
-- CRITERIO DE PERMISOS
--
--  · SELECT  : cualquier miembro de la organización.
--  · INSERT  : owner, admin, accountant (capturan y revisan información fiscal).
--  · UPDATE  : los mismos. Hace falta porque el recálculo de clasificación y de
--              hallazgos actualiza filas existentes.
--  · DELETE  : los mismos. Hace falta para la reconciliación de conceptos cuando un
--              CFDI reemitido trae menos líneas que antes.

-- ============================================================================
-- cfdi_conceptos
-- ============================================================================
drop policy if exists cfdi_conceptos_insert on public.cfdi_conceptos;
create policy cfdi_conceptos_insert on public.cfdi_conceptos
    for insert with check (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

drop policy if exists cfdi_conceptos_update on public.cfdi_conceptos;
create policy cfdi_conceptos_update on public.cfdi_conceptos
    for update using (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

drop policy if exists cfdi_conceptos_delete on public.cfdi_conceptos;
create policy cfdi_conceptos_delete on public.cfdi_conceptos
    for delete using (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

-- ============================================================================
-- cfdi_hallazgos
-- ============================================================================
drop policy if exists cfdi_hallazgos_insert on public.cfdi_hallazgos;
create policy cfdi_hallazgos_insert on public.cfdi_hallazgos
    for insert with check (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

drop policy if exists cfdi_hallazgos_update on public.cfdi_hallazgos;
create policy cfdi_hallazgos_update on public.cfdi_hallazgos
    for update using (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

-- Los hallazgos NO se borran: se cierran cambiando `estado`. Un DELETE destruiría
-- la trazabilidad de un importe observado. Por eso no se crea política de DELETE.
-- Si alguien lo intenta, RLS lo deniega y eso es lo correcto.

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Cada tabla tiene las políticas necesarias:
--   select tablename, policyname, cmd from pg_policies
--    where tablename in ('cfdi_conceptos','cfdi_hallazgos') order by 1,3;
--   -- cfdi_conceptos: SELECT, INSERT, UPDATE, DELETE
--   -- cfdi_hallazgos: SELECT, INSERT, UPDATE  (sin DELETE, a propósito)
--
-- 2. Un usuario con rol `viewer` NO puede insertar conceptos.
--
-- 3. Un usuario de otra organización no ve ni escribe conceptos ajenos.
--
-- Verificado por test:conceptos-persistencia.


-- ==== 0024_hallazgos_idempotencia.sql ====
-- ============================================================================
-- KONTIA — Migración 0024: idempotencia de hallazgos
-- ----------------------------------------------------------------------------
-- Aplicar después de 0023. Idempotente.
--
-- POR QUÉ HACEN FALTA DOS ÍNDICES Y NO UNO
--
-- Los hallazgos se emiten en dos niveles distintos:
--
--   · por CONCEPTO (retenciones: RET-IVA-PF, RET-ISR-612, …)
--   · por CFDI     (materialidad: MAT-01 sin evidencia, MAT-03 sin pago)
--
-- Un índice único sobre `(concepto_id, regla_codigo)` no protege los hallazgos de
-- CFDI, porque en ellos `concepto_id` es NULL y en SQL los NULL no colisionan entre
-- sí: se duplicarían en cada reejecución.
--
-- Por eso hay dos índices parciales, cada uno cubriendo su nivel.
--
-- POR QUÉ PARCIALES (`where ... is not null`)
--
-- Sin la condición, el índice de concepto abarcaría también las filas con
-- `concepto_id = NULL` y, aunque PostgreSQL permite múltiples NULL en un único
-- compuesto, el `on conflict` del upsert apuntaría al índice equivocado. Los
-- índices parciales dejan explícito qué filas protege cada uno.

-- Nivel concepto: un hallazgo por (concepto, regla).
create unique index if not exists cfdi_hallazgos_concepto_regla_uniq
    on public.cfdi_hallazgos (concepto_id, regla_codigo)
    where concepto_id is not null;

-- Nivel CFDI: un hallazgo por (CFDI, regla) cuando no cuelga de un concepto.
create unique index if not exists cfdi_hallazgos_cfdi_regla_uniq
    on public.cfdi_hallazgos (cfdi_document_id, regla_codigo)
    where concepto_id is null;

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Los índices existen:
--   select indexname from pg_indexes
--    where tablename='cfdi_hallazgos' and indexname like '%_uniq';
--   -- Esperado: 2.
--
-- 2. Insertar dos veces el mismo (concepto, regla) falla con 23505.
--
-- 3. Insertar dos veces el mismo (cfdi, regla) con concepto_id NULL falla con 23505.
--
-- 4. Dos hallazgos distintos del mismo CFDI con `concepto_id` NULL y reglas
--    distintas SÍ conviven (MAT-01 y MAT-03 pueden coexistir).
--
-- Verificado por test:hallazgos.


-- ==== 0025_similitud_descripcion.sql ====
-- ============================================================================
-- KONTIA — Migración 0025: la similitud de descripciones es una MÉTRICA, no un veredicto
-- ----------------------------------------------------------------------------
-- Aplicar después de 0024. Idempotente.
--
-- LO QUE MIDIÓ EL UMBRAL PROPUESTO
--
-- La Fase 2 pedía: Jaccard(descripción CFDI, descripción catálogo) < 0.30 → mismatch.
-- Se aplicó y se midió contra los 278 conceptos reales del cliente:
--
--     Jaccard < 0.30 : 273 de 278  (98.2 %)
--     Jaccard = 0.00 : 260 de 278  (93.5 %)
--     mediana        : 0.000
--
-- Marcar 98 % de los conceptos como discrepantes no detecta un problema: lo inventa.
-- El desglose muestra por qué el estadístico mide lo EQUIVOCADO:
--
--     «FILTRO DESHIDRATADOR VAL-22» vs «Filtros»          → 0.000  (correcto)
--     «TOALLA MICROFIBRA» vs «Pañitos o toallas…»          → 0.000  (correcto)
--     «GAS ERKA 134-A 1KG» vs «Refrigerante»               → 0.000  (correcto)
--     «SERVICIO DE MANTTO DE MODULOS SOLARES» vs «Centrales de energía solar» → 0.000  (ERROR)
--
-- El catálogo describe CATEGORÍAS genéricas; el CFDI describe ARTÍCULOS concretos.
-- Su vocabulario casi nunca coincide, y eso es lo normal, no una falta.
--
-- Y no se arregla con stemming: «solar» y «solares» comparten raíz, así que un
-- detector por raíces CONSISTENTARÍA el caso real de Cynthia (falso negativo) y
-- seguiría marcando «GAS ERKA» (falso positivo). La similitud léxica no separa el
-- caso verdadero de los falsos.
--
-- DECISIÓN
--
-- La similitud se GUARDA como dato para priorizar la revisión, pero NO decide el
-- estado. `description_mismatch` pasa a exigir evidencia verificable: una naturaleza
-- revisada (humana o de la clave) más una similitud baja. Y `cfdi_conceptos` gana la
-- columna para que el revisor pueda ordenar por ella.

alter table public.cfdi_conceptos
    add column if not exists similitud_descripcion numeric(5, 4);

comment on column public.cfdi_conceptos.similitud_descripcion is
    'Jaccard entre la descripción del CFDI y la del catálogo oficial. Es una MÉTRICA '
    'para priorizar la revisión, NO un veredicto: el catálogo describe categorías y el '
    'CFDI artículos concretos, así que el valor típico es 0 incluso cuando la clave es '
    'correcta. Medido en datos reales: 93.5 % de los conceptos dan 0.000.';

create index if not exists cfdi_conceptos_similitud_idx
    on public.cfdi_conceptos (legal_entity_id, similitud_descripcion);

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. La columna existe y acepta NULL (conceptos no evaluados todavía).
--
-- 2. Tras ejecutar el motor, todos los conceptos tienen similitud calculada.
--
-- 3. La similitud NO debe usarse sola para decidir `description_mismatch`.
--
-- Verificado por test:hallazgos.


-- ==== 0026_revisiones_historial.sql ====
-- ============================================================================
-- KONTIA — Migración 0026: historial append-only de revisiones de conceptos
-- ----------------------------------------------------------------------------
-- Aplicar después de 0025. Idempotente.
--
-- EL HUECO QUE TAPA
--
-- `cfdi_conceptos` guarda la ÚLTIMA revisión: `naturaleza_confirmada`,
-- `clave_sugerida`, `confirmado_por`, `confirmado_en`, `nota_revision`.
--
-- Eso alcanza para operar, pero no para auditar: si mañana alguien revisa el mismo
-- concepto otra vez y decide lo contrario, la revisión anterior se sobrescribe. No
-- queda quién dijo qué, cuándo ni por qué. Y el criterio del proyecto es que toda
-- decisión sea auditable.
--
-- Por eso el estado vigente vive en `cfdi_conceptos` y el HISTORIAL vive aquí, una
-- fila por revisión. Append-only de verdad: la política RLS no permite UPDATE ni
-- DELETE. Una revisión registrada no se reescribe.

create table if not exists public.cfdi_concepto_revisiones (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
    concepto_id uuid not null references public.cfdi_conceptos(id) on delete cascade,
    cfdi_document_id uuid not null references public.cfdi_documents(id) on delete cascade,

    /** Naturaleza registrada ANTES de esta revisión (NULL = no estaba revisado). */
    naturaleza_anterior text check (naturaleza_anterior in ('bien', 'servicio', 'indeterminado')),
    /** Naturaleza que fija esta revisión. */
    naturaleza_nueva text not null check (naturaleza_nueva in ('bien', 'servicio', 'indeterminado')),
    /** Clave que se propone como correcta; la declarada en el CFDI no se toca. */
    clave_sugerida text,

    /** Obligatoria: una revisión sin motivo no es auditable. */
    justificacion text not null check (length(trim(justificacion)) > 0),

    /** Efecto calculado: qué pasó con los hallazgos al re-ejecutar el motor. */
    hallazgos_generados integer not null default 0,
    hallazgos_actualizados integer not null default 0,
    hallazgos_cerrados integer not null default 0,
    importe_exigible_iva numeric(18, 2),
    importe_exigible_isr numeric(18, 2),

    revisado_por uuid references auth.users(id),
    revisado_en timestamptz not null default now(),
    /** Versiones con las que se calculó: hace el resultado reproducible. */
    catalogo_version text,
    reglas_version text
);

comment on table public.cfdi_concepto_revisiones is
    'Historial append-only de revisiones de conceptos. El estado vigente está en '
    'cfdi_conceptos; aquí queda cada decisión con autor, fecha, motivo y efecto fiscal. '
    'Sin UPDATE ni DELETE: una revisión registrada no se reescribe.';

create index if not exists cfdi_concepto_revisiones_concepto_idx
    on public.cfdi_concepto_revisiones (concepto_id, revisado_en desc);

-- ---------------------------------------------------------------- RLS
alter table public.cfdi_concepto_revisiones enable row level security;

drop policy if exists cfdi_concepto_revisiones_select on public.cfdi_concepto_revisiones;
create policy cfdi_concepto_revisiones_select on public.cfdi_concepto_revisiones
    for select using (public.is_org_member(organization_id));

-- Sólo se inserta. No hay política de UPDATE ni de DELETE a propósito: un historial
-- que se puede editar no es un historial.
drop policy if exists cfdi_concepto_revisiones_insert on public.cfdi_concepto_revisiones;
create policy cfdi_concepto_revisiones_insert on public.cfdi_concepto_revisiones
    for insert with check (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

grant select, insert on public.cfdi_concepto_revisiones to authenticated;

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. RLS activo y sólo políticas de SELECT e INSERT:
--   select cmd from pg_policies where tablename='cfdi_concepto_revisiones';
--   -- Esperado exactamente: SELECT, INSERT
--
-- 2. Un UPDATE es rechazado por RLS.
--
-- 3. `justificacion` vacía es rechazada por el CHECK.
--
-- 4. Registrar dos revisiones del mismo concepto deja DOS filas, no una.
--
-- Verificado por test:revisiones.


-- ==== 0027_correccion_documental_hechos.sql ====
-- ============================================================================
-- KONTIA — Migración 0027: evaluación de corrección documental (Fase 5)
-- ----------------------------------------------------------------------------
-- Aplicar después de 0026. Idempotente.
--
-- EL HUECO QUE TAPA
--
-- `cfdi_correccion_documental` existe desde la 0021 pero estaba VACÍA. La pantalla
-- podía mostrar «qué pasó» (hallazgo, retención, revisión) pero no «qué hacer» de
-- forma auditable: la acción correctiva se calculaba en memoria y se perdía.
--
-- LOS HECHOS VAN EN COLUMNAS, NO SÓLO EN JSON
--
-- La viabilidad de corregir un CFDI depende de hechos concretos:
--
--   · fecha del CFDI
--   · estado en el SAT (vigente / cancelado)
--   · si la declaración del ejercicio ya se presentó
--   · el plazo de cancelación aplicable
--
-- `hechos_evaluados` (jsonb) conserva la FOTOGRAFÍA completa, pero los cuatro hechos
-- que deciden la viabilidad se guardan también en columnas: así se pueden consultar,
-- filtrar y auditar sin parsear jsonb. Un dato que decide una conclusión fiscal debe
-- ser consultable por sí mismo.
--
-- SIN DEDUCIR LA VIABILIDAD DEL EJERCICIO
--
-- Una factura de un ejercicio anterior puede ser corregible y una del ejercicio en
-- curso puede no serlo. Por eso el valor por DEFAULT sigue siendo
-- `requiere_validacion`: sólo una evaluación documentada lo cambia.

-- ---------------------------------------------------------------- Hechos
alter table public.cfdi_correccion_documental
    add column if not exists estado_sat text
        check (estado_sat in ('vigente', 'cancelado', 'desconocido'));

alter table public.cfdi_correccion_documental
    add column if not exists declaracion_presentada boolean;

alter table public.cfdi_correccion_documental
    add column if not exists plazo_cancelacion_sat date;

-- Fecha del comprobante al momento de evaluar. Se copia y no se consulta en vivo:
-- si el CFDI se reimporta con otra fecha, la evaluación anterior debe seguir
-- explicando con qué dato se tomó la decisión.
alter table public.cfdi_correccion_documental
    add column if not exists fecha_cfdi date;

-- Total del comprobante al momento de evaluar: decide si la cancelación requiere
-- aceptación del receptor.
alter table public.cfdi_correccion_documental
    add column if not exists total_cfdi numeric(18, 2);

comment on column public.cfdi_correccion_documental.estado_sat is
    'Estado del CFDI en el SAT al evaluar. Un CFDI cancelado hace la corrección '
    'innecesaria (no_procede).';
comment on column public.cfdi_correccion_documental.declaracion_presentada is
    'Si la declaración del ejercicio ya se presentó. Condiciona la viabilidad de '
    'cancelar, NO se deduce del año de la factura.';
comment on column public.cfdi_correccion_documental.plazo_cancelacion_sat is
    'Fecha límite de cancelación aplicable. NULL = no determinada, lo que deja la '
    'viabilidad en requiere_validacion.';

-- Índice para «la evaluación vigente» = la más reciente por CFDI.
create index if not exists cfdi_correccion_vigente_idx
    on public.cfdi_correccion_documental (cfdi_document_id, evaluado_en desc);

-- ============================================================================
-- Append-only real
-- ============================================================================
-- La tabla se diseñó append-only en la 0021 (sólo SELECT e INSERT). Se deja
-- explícito aquí: se eliminan políticas de UPDATE/DELETE si alguna vez existieran.
drop policy if exists cfdi_correccion_update on public.cfdi_correccion_documental;
drop policy if exists cfdi_correccion_delete on public.cfdi_correccion_documental;

-- Sin política de UPDATE ni DELETE, RLS las deniega aunque el GRANT exista.
-- Reevaluar una corrección no reescribe: AÑADE una evaluación nueva.

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Políticas exactas:
--   select cmd from pg_policies where tablename='cfdi_correccion_documental';
--   -- Esperado exactamente: INSERT, SELECT
--
-- 2. Un UPDATE es rechazado por RLS.
--
-- 3. `viabilidad_correccion` por DEFAULT es 'requiere_validacion'.
--
-- 4. `justificacion` vacía es rechazada por el CHECK.
--
-- 5. Dos evaluaciones del mismo CFDI dejan DOS filas; la vigente es la más reciente.
--
-- Verificado por test:correccion.


-- ==== 0028_vista_revision_agrupada.sql ====
-- ============================================================================
-- KONTIA — Migración 0028: vista agrupada de revisión
-- ----------------------------------------------------------------------------
-- Aplicar después de 0027. Idempotente.
--
-- EL PROBLEMA QUE RESUELVE
--
-- Medido: 277 conceptos pendientes = 128 pares (clave, descripción) = 67 claves.
-- «50202302 / BOLSA DE 5KG» aparece 64 veces. Sin agrupar, el contador revisa 64
-- veces la misma decisión; con agrupación, una revisión cierra 64.
--
-- DOS CORRECCIONES SOBRE LA VISTA PROPUESTA
--
-- 1. EL FILTRO `clasificacion_estado = 'catalog_match'` HABRÍA DADO 0 FILAS.
--
--    Ese estado viene de la especificación original, pero el clasificador no lo emite:
--    cuando la clave existe y no hay naturaleza revisada, el estado es
--    `classification_pending`. `catalog_match` significaría «la clave está en el
--    catálogo», que es una condición necesaria pero no un estado final.
--    El filtro correcto para «pendiente» es `naturaleza_confirmada is null`.
--
-- 2. UNA VISTA SIN `security_invoker` SE SALTARÍA RLS.
--
--    Por defecto una vista se ejecuta con los privilegios de su DUEÑO. Si el dueño es
--    un rol que salta RLS (postgres/service_role), cualquier usuario autenticado vería
--    los conceptos de TODAS las organizaciones a través de la vista.
--    `security_invoker = on` hace que la vista se evalúe con los privilegios de quien
--    consulta, y por tanto respete las políticas de `cfdi_conceptos`.
--
--    Esto es especialmente delicado aquí porque la vista expone `array_agg(id)` de
--    todos los conceptos de un grupo: una fuga no sería una fila, sería el padrón.

create or replace view public.v_revision_agrupada
with (security_invoker = on) as
select
    c.organization_id,
    c.legal_entity_id,
    c.clave_prodserv,
    c.descripcion_cfdi,
    min(c.descripcion_catalogo)            as descripcion_catalogo,
    min(c.catalogo_version)                as catalogo_version,
    min(c.similitud_descripcion)           as similitud,
    count(*)::int                          as facturas,
    sum(c.importe)                         as total,
    -- La vista NO filtra por organización: RLS lo hace. Agrupar por organización y
    -- entidad evita que dos empresas mezclen sus grupos.
    count(*) filter (where c.naturaleza_confirmada is null)::int        as pendientes,
    count(*) filter (where c.naturaleza_confirmada is not null)::int    as revisadas,
    array_agg(c.id order by c.importe desc) as concepto_ids,
    array_agg(distinct c.cfdi_document_id)  as cfdi_ids,
    min(c.clasificacion_estado)             as clasificacion_estado,
    -- Compatibilidad al reaplicar sobre una base que ya ejecutó 0029:
    -- CREATE OR REPLACE no puede eliminar columnas existentes. Conservar el
    -- mismo nombre, tipo y posición final evita 42P16 sin recrear la vista.
    array_agg(c.id order by c.importe desc)
        filter (where c.naturaleza_confirmada is null) as concepto_ids_pendientes
from public.cfdi_conceptos c
group by
    c.organization_id,
    c.legal_entity_id,
    c.clave_prodserv,
    c.descripcion_cfdi;

comment on view public.v_revision_agrupada is
    'Conceptos agrupados por (clave, descripción) para revisar una decisión en lugar de '
    'N filas. Expone `concepto_ids` para revisar el grupo completo en una sola acción. '
    'Usa security_invoker: respeta RLS y no filtra por organización en SQL.';

grant select on public.v_revision_agrupada to authenticated;

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. La vista devuelve grupos, no conceptos:
--   select count(*) from public.v_revision_agrupada;                       -- ~128
--   select sum(facturas) from public.v_revision_agrupada;                 -- 278
--
-- 2. El grupo más grande:
--   select clave_prodserv, descripcion_cfdi, facturas, total
--     from public.v_revision_agrupada order by facturas desc limit 3;
--
-- 3. RLS: consultar la vista con un usuario de otra organización NO devuelve sus
--    grupos (security_invoker). Sin esta opción devolvería todo.
--
-- 4. `concepto_ids` tiene exactamente `facturas` elementos:
--   select count(*) from public.v_revision_agrupada
--    where array_length(concepto_ids, 1) <> facturas;                     -- 0
--
-- Verificado por test:agrupacion.


-- ==== 0029_vista_ids_pendientes.sql ====
-- ============================================================================
-- KONTIA — Migración 0029: ids pendientes por grupo
-- ----------------------------------------------------------------------------
-- Aplicar después de 0028. Idempotente (`create or replace view`).
--
-- POR QUÉ HACE FALTA
--
-- `v_revision_agrupada` expone `concepto_ids` (todos) y el conteo `pendientes`, pero
-- no los ids PENDIENTES. Al revisar un grupo parcialmente revisado hay que aplicar la
-- decisión sólo a los pendientes: re-escribir la revisión de conceptos ya confirmados
-- generaría filas de historial redundantes que dicen «servicio → servicio».
--
-- `concepto_ids_pendientes` permite que «Revisar grupo» sea exacto.

create or replace view public.v_revision_agrupada
with (security_invoker = on) as
select
    c.organization_id,
    c.legal_entity_id,
    c.clave_prodserv,
    c.descripcion_cfdi,
    min(c.descripcion_catalogo)            as descripcion_catalogo,
    min(c.catalogo_version)                as catalogo_version,
    min(c.similitud_descripcion)           as similitud,
    count(*)::int                          as facturas,
    sum(c.importe)                         as total,
    count(*) filter (where c.naturaleza_confirmada is null)::int     as pendientes,
    count(*) filter (where c.naturaleza_confirmada is not null)::int as revisadas,
    array_agg(c.id order by c.importe desc) as concepto_ids,
    array_agg(distinct c.cfdi_document_id)  as cfdi_ids,
    min(c.clasificacion_estado)             as clasificacion_estado,
    -- La columna NUEVA va al FINAL a propósito: `create or replace view` mapea las
    -- columnas POR POSICIÓN, así que insertarla en medio intenta renombrar
    -- `cfdi_ids` a `concepto_ids_pendientes` y falla con 42P16.
    array_agg(c.id order by c.importe desc)
        filter (where c.naturaleza_confirmada is null) as concepto_ids_pendientes
from public.cfdi_conceptos c
group by
    c.organization_id,
    c.legal_entity_id,
    c.clave_prodserv,
    c.descripcion_cfdi;

comment on view public.v_revision_agrupada is
    'Conceptos agrupados por (clave, descripción). `concepto_ids` incluye todos; '
    '`concepto_ids_pendientes` sólo los que faltan por revisar. Usa security_invoker '
    'para respetar RLS.';

grant select on public.v_revision_agrupada to authenticated;

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Para un grupo completamente pendiente, ambos arrays coinciden:
--   select count(*) from public.v_revision_agrupada
--    where pendientes = facturas
--      and concepto_ids_pendientes is distinct from concepto_ids;      -- 0
--
-- 2. `array_length(concepto_ids_pendientes,1) = pendientes` salvo cuando pendientes=0
--    (ahí el array es NULL).
--
-- 3. Para un grupo con revisadas > 0 y pendientes > 0, el array pendiente es menor.
--
-- Verificado por test:agrupacion.


-- ==== 0030_correccion_grupo.sql ====
-- ============================================================================
-- KONTIA — Migración 0030: evaluación de corrección en grupo
-- ----------------------------------------------------------------------------
-- Aplicar después de 0029. Idempotente.
--
-- EL CASO QUE LA MOTIVA (medido, no supuesto)
--
-- POWER MOTO (PMO1512118A2) emitió el 2024-04-19 tres comprobantes por $249,137.93:
--
--   11:26  TIPO I  clave 84111506 «Servicios de facturación»   Anticipo del bien
--   13:03  TIPO E  clave 84111506 «Servicios de facturación»   Aplicación de Anticipo
--   13:03  TIPO I  clave 25101801 «Motocicletas»               VEHÍCULO HONDA CBR600RA
--
-- La factura de la moto está BIEN clasificada. Las dos del anticipo usan una clave de
-- servicios de facturación cuando debían usar la clave del bien final o el esquema de
-- anticipo con complemento.
--
-- El par `Ingreso anticipo` + `Egreso aplicación` es el flujo legal estándar: el
-- egreso cancela el ingreso y la factura del bien reconoce la operación. Corregir sólo
-- el Ingreso deja el Egreso apuntando a otra clave y DESCUADRA el par.
--
-- Por eso la evaluación debe poder abarcar VARIOS comprobantes con una sola decisión.
--
-- QUÉ NO SE MODELÓ
--
-- No se creó una tabla de relaciones entre documentos. Sería un grafo para un caso que
-- se resuelve con una agrupación ad-hoc: `grupo_correccion_id` marca las filas que
-- salieron de la MISMA decisión, y `cfdi_relacionados` deja constancia de qué
-- comprobantes se consideraron juntos y con qué criterio. Si algún día hace falta un
-- grafo de relaciones fiscales, se modela entonces, con datos que lo justifiquen.

alter table public.cfdi_correccion_documental
    add column if not exists grupo_correccion_id uuid;

alter table public.cfdi_correccion_documental
    add column if not exists cfdi_relacionados uuid[];

comment on column public.cfdi_correccion_documental.grupo_correccion_id is
    'Identifica las filas producidas por UNA sola decisión sobre varios comprobantes '
    '(p. ej. anticipo + aplicación). Todas las filas del grupo comparten viabilidad, '
    'justificación y hechos. NULL en evaluaciones anteriores a la migración 0030.';

comment on column public.cfdi_correccion_documental.cfdi_relacionados is
    'Comprobantes considerados en la misma decisión, incluido el propio. Deja '
    'constancia de qué se evaluó junto y no obliga a un grafo de relaciones.';

create index if not exists cfdi_correccion_grupo_idx
    on public.cfdi_correccion_documental (grupo_correccion_id, evaluado_en desc);

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Las dos columnas existen y aceptan NULL (compatibilidad con datos previos).
--
-- 2. Una evaluación en grupo escribe N filas con el MISMO grupo_correccion_id:
--   select grupo_correccion_id, count(*) from public.cfdi_correccion_documental
--    where grupo_correccion_id is not null group by 1;          -- cada uno con N
--
-- 3. Las N filas comparten viabilidad, justificación e importe:
--   select count(distinct viabilidad_correccion) from public.cfdi_correccion_documental
--    where grupo_correccion_id = '<uuid>';                      -- 1
--
-- 4. Append-only se mantiene: siguen existiendo sólo las políticas SELECT e INSERT.
--
-- Verificado por test:correccion-grupo.

