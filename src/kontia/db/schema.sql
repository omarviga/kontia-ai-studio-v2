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
