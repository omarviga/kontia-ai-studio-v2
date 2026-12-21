-- ============================================================================
-- KONTIA — Esquema operativo limpio de facturas, bancos, pólizas y migraciones
--          0004..0020 para Supabase (pkrxfjuquhfchbwtiqqd)
-- ============================================================================
-- Ejecutar DESPUÉS de bootstrap_pkrxf.sql en Supabase -> SQL Editor.
-- Idempotente: puedes volver a ejecutarlo sin errores ni pérdida de datos.
-- ============================================================================

create extension if not exists pgcrypto;

-- Helper de updated_at (usado por sat_credentials, sat_extraction_jobs, etc.)
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 1. Ajustes idempotentes sobre las tablas de bootstrap_pkrxf.sql
--    (equivale a lo que esperan 0003, 0005, 0006, 0007, 0017 y 0018)
-- ----------------------------------------------------------------------------
alter table public.sat_credentials
  add column if not exists last_used_at timestamptz,
  add column if not exists last_validated_at timestamptz,
  add column if not exists consent_version text,
  add column if not exists fiel_cer_encrypted text,
  add column if not exists fiel_cer_iv text,
  add column if not exists fiel_cer_key_version integer;

alter table public.sat_credentials
  drop constraint if exists sat_credentials_fiel_completa;
alter table public.sat_credentials
  add constraint sat_credentials_fiel_completa check (
    credential_type <> 'fiel'
    or (fiel_cer_encrypted is null and fiel_key_encrypted is null and fiel_password_encrypted is null)
    or (fiel_cer_encrypted is not null and fiel_key_encrypted is not null and fiel_password_encrypted is not null)
  );

alter table public.risk_scores
  add column if not exists risk_level text not null default 'low';

alter table public.sat_listas_69b
  add column if not exists datos_completos jsonb,
  add column if not exists archivo_fecha date;

alter table public.bank_accounts
  add column if not exists current_balance numeric(19,4) not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.bank_accounts'::regclass
      and contype = 'u'
      and conkey = (
        select array_agg(a.attnum order by u.ord)
        from unnest(array['legal_entity_id', 'account_number']) with ordinality as u(col, ord)
        join pg_attribute a on a.attrelid = 'public.bank_accounts'::regclass and a.attname = u.col
      )
  ) then
    alter table public.bank_accounts
      add constraint bank_accounts_legal_entity_id_account_number_key
      unique (legal_entity_id, account_number);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.bank_accounts'::regclass
      and contype = 'u'
      and conkey = (
        select array_agg(a.attnum order by u.ord)
        from unnest(array['organization_id', 'legal_entity_id', 'id']) with ordinality as u(col, ord)
        join pg_attribute a on a.attrelid = 'public.bank_accounts'::regclass and a.attname = u.col
      )
  ) then
    alter table public.bank_accounts
      add constraint bank_accounts_organization_id_legal_entity_id_id_key
      unique (organization_id, legal_entity_id, id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.sat_listas_69b'::regclass
      and contype = 'u'
      and conkey = (
        select array_agg(a.attnum order by u.ord)
        from unnest(array['lista_type', 'rfc', 'fecha_publicacion']) with ordinality as u(col, ord)
        join pg_attribute a on a.attrelid = 'public.sat_listas_69b'::regclass and a.attname = u.col
      )
  ) then
    alter table public.sat_listas_69b
      add constraint sat_listas_69b_lista_type_rfc_fecha_publicacion_key
      unique (lista_type, rfc, fecha_publicacion);
  end if;
end $$;

create unique index if not exists uq_sat_69b_sin_fecha
  on public.sat_listas_69b (lista_type, rfc, archivo_fecha)
  where fecha_publicacion is null;
create index if not exists idx_sat_69b_rfc on public.sat_listas_69b (rfc);
create index if not exists idx_sat_69b_tipo on public.sat_listas_69b (lista_type);
create index if not exists idx_sat_69b_rfc_fecha
  on public.sat_listas_69b (rfc, fecha_publicacion desc nulls last);

create index if not exists idx_risk_scores_org_calc
  on public.risk_scores (organization_id, calculated_at desc);
create index if not exists idx_risk_scores_legal_entity
  on public.risk_scores (legal_entity_id, calculated_at desc);
create index if not exists idx_risk_scores_alto_riesgo
  on public.risk_scores (organization_id, score)
  where risk_level in ('high', 'extreme');

-- ----------------------------------------------------------------------------
-- 2. Tablas base operativas (bancos, periodos, catálogo, CFDI, pólizas, audit)
-- ----------------------------------------------------------------------------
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
  content_hash text not null,
  raw_data jsonb not null,
  created_at timestamptz not null default now(),
  unique (bank_account_id, content_hash),
  unique (organization_id, legal_entity_id, id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, bank_account_id)
    references public.bank_accounts(organization_id, legal_entity_id, id) on delete cascade
);

create table if not exists public.chart_of_accounts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  account_code text not null,
  account_name text not null,
  account_type text not null check (account_type in ('asset', 'liability', 'equity', 'revenue', 'expense')),
  sat_grouping_code text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (legal_entity_id, account_code),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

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

-- CFDI 4.0 (incluye todas las columnas de importService.ts y endurecimiento 0008/0009/0010)
create table if not exists public.cfdi_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  uuid text not null unique,
  series text,
  folio text,
  cfdi_type text not null check (cfdi_type in ('I', 'E', 'P', 'N', 'T')),
  version text not null,
  issuer_rfc text not null,
  issuer_name text not null,
  issuer_tax_regime text,
  receiver_rfc text not null,
  receiver_name text not null,
  receiver_tax_regime text,
  receiver_uso_cfdi text,
  receiver_domicilio_cp text,
  issue_date timestamptz not null,
  stamp_date timestamptz,
  total_amount numeric(19,4) not null,
  subtotal_amount numeric(19,4) not null,
  discount_amount numeric(19,4) not null,
  iva_amount numeric(19,4) not null,
  ieps_amount numeric(19,4) not null,
  iva_base numeric(19,4),
  ret_isr numeric(19,4) not null,
  ret_iva numeric(19,4) not null,
  impuestos_locales_trasladados numeric(19,4) not null default 0,
  impuestos_locales_retenidos numeric(19,4) not null default 0,
  impuestos_locales_detalle jsonb not null default '{"traslados":[],"retenciones":[]}'::jsonb,
  payment_method text check (payment_method is null or payment_method in ('PUE', 'PPD')),
  payment_form text,
  currency text not null,
  exchange_rate numeric(12,6) not null,
  exportacion text not null,
  lugar_expedicion text,
  sello_cfd text,
  sello_sat text,
  sello_sat_status text,
  sello_sat_reason text,
  no_certificado_emisor text,
  no_certificado_sat text,
  tfd_version text,
  rfc_prov_certif text,
  sat_status text not null check (sat_status in ('vigente', 'cancelado')),
  sat_status_source text,
  sat_status_checked_at timestamptz,
  is_69b_risk boolean not null,
  rep_status text not null check (rep_status in ('not_applicable', 'pending', 'received')),
  reconciled_amount numeric(19,4) not null,
  xml_storage_path text not null,
  pdf_storage_path text,
  xml_hash text not null,
  raw_data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, legal_entity_id, id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

create index if not exists idx_cfdi_org_entity_date
  on public.cfdi_documents (organization_id, legal_entity_id, issue_date desc);
create index if not exists idx_cfdi_receiver_cp
  on public.cfdi_documents (receiver_domicilio_cp)
  where receiver_domicilio_cp is not null;

drop trigger if exists trg_cfdi_documents_updated_at on public.cfdi_documents;
create trigger trg_cfdi_documents_updated_at
  before update on public.cfdi_documents
  for each row execute function public.touch_updated_at();

-- Complementos de pago (0013: currency, tipo_cambio, moneda_dr, tipo_cambio_dr NOT NULL sin default)
create table if not exists public.payment_complements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  uuid text not null unique,
  payment_date timestamptz not null,
  payment_form text not null,
  amount numeric(19,4) not null,
  currency text not null,
  tipo_cambio numeric(12,6) not null,
  xml_storage_path text,
  created_at timestamptz not null default now(),
  unique (organization_id, legal_entity_id, id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

create table if not exists public.payment_complement_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  payment_complement_id uuid not null,
  cfdi_document_id uuid references public.cfdi_documents(id) on delete restrict,
  related_cfdi_uuid text not null,
  partiality_number int not null check (partiality_number >= 1),
  previous_balance numeric(19,4) not null check (previous_balance >= 0),
  paid_amount numeric(19,4) not null check (paid_amount > 0),
  remaining_balance numeric(19,4) not null check (remaining_balance >= 0),
  moneda_dr text not null,
  tipo_cambio_dr numeric(12,6) not null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, payment_complement_id)
    references public.payment_complements(organization_id, legal_entity_id, id) on delete cascade
);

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

-- Conciliación y pólizas (0012 y 0014: sin defaults peligrosos)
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
  difference numeric(19,4) not null,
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

create table if not exists public.journal_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  journal_entry_id uuid not null,
  account_id uuid not null references public.chart_of_accounts(id),
  dimension_id uuid references public.accounting_dimensions(id),
  concept text,
  debit numeric(19,4) not null check (debit >= 0),
  credit numeric(19,4) not null check (credit >= 0),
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

create table if not exists public.audit_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  event_type text not null,
  entity_type text,
  entity_id uuid,
  actor_id uuid not null,
  ip_address text,
  user_agent text,
  previous_hash text not null default '0000000000000000000000000000000000000000000000000000000000000000',
  current_hash text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

create index if not exists idx_audit_events_chain
  on public.audit_events (organization_id, legal_entity_id, created_at, id);
create index if not exists idx_audit_events_entity
  on public.audit_events (organization_id, entity_type, entity_id)
  where entity_id is not null;

-- ----------------------------------------------------------------------------
-- 3. Tablas de soporte de migraciones 0004, 0006, 0007, 0011 y 0020
-- ----------------------------------------------------------------------------
create table if not exists public.kontia_migrations (
  id text primary key,
  applied_at timestamptz not null default now()
);

create table if not exists public.sat_account_groups (
  code text primary key,
  name text not null,
  account_type text,
  created_at timestamptz not null default now()
);

create table if not exists public.sat_listado_fuentes (
  id uuid primary key default gen_random_uuid(),
  nombre text not null unique,
  url text not null,
  encoding text not null default 'latin1',
  is_active boolean not null default true,
  last_synced_at timestamptz,
  last_row_count int,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.sat_listado_fuentes (nombre, url, encoding)
values (
  'listado_completo_69b',
  'http://omawww.sat.gob.mx/cifras_sat/Documents/Listado_Completo_69-B.csv',
  'latin1'
)
on conflict (nombre) do nothing;

drop trigger if exists trg_sat_listado_fuentes_updated_at on public.sat_listado_fuentes;
create trigger trg_sat_listado_fuentes_updated_at
  before update on public.sat_listado_fuentes
  for each row execute function public.touch_updated_at();

create table if not exists public.sat_listas_69b_staging (
  like public.sat_listas_69b including defaults
);
create index if not exists idx_sat_69b_staging_rfc
  on public.sat_listas_69b_staging (rfc);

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

create table if not exists public._schema_default_allowlist (
  table_name text not null,
  column_name text not null,
  reason text not null,
  added_at timestamptz not null default now(),
  primary key (table_name, column_name)
);

-- Conceptos de CFDI (desglose por partida)
create table if not exists public.cfdi_conceptos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  cfdi_document_id uuid not null references public.cfdi_documents(id) on delete cascade,
  numero integer not null,
  clave_prodserv text not null,
  descripcion_cfdi text not null default '',
  importe numeric(18, 2) not null,
  iva_importe numeric(18, 2) not null default 0,
  clasificacion_estado text check (clasificacion_estado in (
    'catalog_match',
    'catalog_key_invalid',
    'classification_pending',
    'description_mismatch',
    'classification_confirmed'
  )),
  clasificacion_naturaleza text check (clasificacion_naturaleza in ('bien', 'servicio', 'indeterminado')),
  descripcion_catalogo text,
  catalogo_version text,
  clasificado_en timestamptz,
  created_at timestamptz not null default now(),
  unique (cfdi_document_id, numero)
);
create index if not exists cfdi_conceptos_cfdi_idx on public.cfdi_conceptos (cfdi_document_id);
create index if not exists cfdi_conceptos_clave_idx on public.cfdi_conceptos (clave_prodserv);

-- Evidencia documental de materialidad (0020)
create table if not exists public.cfdi_evidence (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  cfdi_document_id uuid not null references public.cfdi_documents(id) on delete cascade,
  evidence_type text not null check (evidence_type in (
    'contrato', 'orden_servicio', 'reporte', 'entregable', 'foto', 'correo', 'acuse', 'otro'
  )),
  description text not null check (length(trim(description)) > 0),
  storage_path text,
  evidence_date date,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  constraint cfdi_evidence_unica unique (cfdi_document_id, evidence_type, description)
);
create index if not exists cfdi_evidence_cfdi_idx on public.cfdi_evidence (cfdi_document_id);
create index if not exists cfdi_evidence_org_idx on public.cfdi_evidence (organization_id);

-- Catálogo oficial de claves ProdServ (lectura opcional al importar conceptos)
create table if not exists public.sat_clave_prodserv (
  clave text primary key check (clave ~ '^[0-9]{8}$'),
  descripcion text,
  fuente text not null,
  catalogo_version text not null,
  cargado_en timestamptz not null default now()
);
create index if not exists sat_clave_prodserv_version_idx
  on public.sat_clave_prodserv (catalogo_version);

-- Relaciones CFDI (CfdiRelacionados, consultadas y guardadas por importService/invoiceImport)
create table if not exists public.cfdi_relations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  source_cfdi_id uuid not null references public.cfdi_documents(id) on delete cascade,
  related_cfdi_uuid text not null,
  relation_type text not null check (relation_type in ('01', '02', '03', '04', '05', '06', '07')),
  created_at timestamptz not null default now(),
  constraint cfdi_relations_unique unique (organization_id, source_cfdi_id, related_cfdi_uuid, relation_type)
);
create index if not exists cfdi_relations_source_idx on public.cfdi_relations (source_cfdi_id);
create index if not exists cfdi_relations_related_idx on public.cfdi_relations (related_cfdi_uuid);
create index if not exists cfdi_relations_tipo_idx on public.cfdi_relations (organization_id, relation_type);

-- ----------------------------------------------------------------------------
-- 4. RLS y permisos multi-tenant en todas las tablas nuevas
-- ----------------------------------------------------------------------------
do $$
declare
  t text;
  org_tables text[] := array[
    'fiscal_periods',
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
    'cfdi_conceptos',
    'cfdi_evidence',
    'cfdi_relations'
  ];
begin
  foreach t in array org_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I_select on public.%I', t, t);
    execute format('create policy %I_select on public.%I for select to authenticated using (public.is_org_member(organization_id))', t, t);
    execute format('drop policy if exists %I_insert on public.%I', t, t);
    execute format('create policy %I_insert on public.%I for insert to authenticated with check (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))', t, t);
    execute format('drop policy if exists %I_update on public.%I', t, t);
    execute format('create policy %I_update on public.%I for update to authenticated using (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury''])) with check (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))', t, t);
    execute format('drop policy if exists %I_delete on public.%I', t, t);
    execute format('create policy %I_delete on public.%I for delete to authenticated using (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'']))', t, t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

alter table public.audit_events enable row level security;
drop policy if exists audit_events_select_member on public.audit_events;
create policy audit_events_select_member on public.audit_events
  for select to authenticated
  using (public.is_org_member(organization_id));
grant select on public.audit_events to authenticated;

alter table public.exchange_rates enable row level security;
drop policy if exists exchange_rates_public_read on public.exchange_rates;
create policy exchange_rates_public_read on public.exchange_rates
  for select to anon, authenticated
  using (true);
grant select on public.exchange_rates to anon, authenticated;

alter table public.sat_account_groups enable row level security;
drop policy if exists sat_account_groups_public_read on public.sat_account_groups;
create policy sat_account_groups_public_read on public.sat_account_groups
  for select to anon, authenticated
  using (true);
revoke insert, update, delete on public.sat_account_groups from anon, authenticated;
grant select on public.sat_account_groups to anon, authenticated;

alter table public.sat_clave_prodserv enable row level security;
drop policy if exists sat_clave_prodserv_read on public.sat_clave_prodserv;
create policy sat_clave_prodserv_read on public.sat_clave_prodserv
  for select to authenticated
  using (true);
grant select on public.sat_clave_prodserv to authenticated;

-- Bucket privado para XML/PDF subidos desde la app (expense-documents)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'expense-documents',
  'expense-documents',
  false,
  10485760,
  array['application/xml', 'text/xml', 'application/pdf']
)
on conflict (id) do nothing;

drop policy if exists expense_documents_select on storage.objects;
create policy expense_documents_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'expense-documents'
    and exists (
      select 1 from public.memberships m
      where m.user_id = auth.uid()
        and m.status = 'active'
        and m.organization_id::text = (storage.foldername(name))[1]
    )
  );

drop policy if exists expense_documents_insert on storage.objects;
create policy expense_documents_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'expense-documents'
    and exists (
      select 1 from public.memberships m
      where m.user_id = auth.uid()
        and m.status = 'active'
        and m.role in ('owner', 'admin', 'accountant', 'treasury')
        and m.organization_id::text = (storage.foldername(name))[1]
    )
  );

drop policy if exists expense_documents_delete on storage.objects;
create policy expense_documents_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'expense-documents'
    and exists (
      select 1 from public.memberships m
      where m.user_id = auth.uid()
        and m.status = 'active'
        and m.role in ('owner', 'admin', 'accountant')
        and m.organization_id::text = (storage.foldername(name))[1]
    )
  );

alter table public.kontia_migrations enable row level security;
revoke all on public.kontia_migrations from anon, authenticated;

alter table public.sat_listado_fuentes enable row level security;
revoke all on public.sat_listado_fuentes from anon, authenticated;
grant all on public.sat_listado_fuentes to service_role;

alter table public.sat_listas_69b_staging enable row level security;
revoke all on public.sat_listas_69b_staging from anon, authenticated;
grant all on public.sat_listas_69b_staging to service_role;

alter table public.sat_error_log enable row level security;
revoke all on public.sat_error_log from anon, authenticated;
grant all on public.sat_error_log to service_role;

alter table public._schema_default_allowlist enable row level security;
revoke all on public._schema_default_allowlist from anon, authenticated;
grant all on public._schema_default_allowlist to service_role;

-- ----------------------------------------------------------------------------
-- 5. Vistas y funciones de migraciones 0005, 0007, 0008, 0009, 0017, 0019, 0020
-- ----------------------------------------------------------------------------

-- 0008: Red de contrapartes
create or replace view public.cfdi_counterparties
with (security_invoker = true) as
with lados as (
  select organization_id, legal_entity_id, issuer_rfc as rfc, issuer_name as nombre,
         issuer_tax_regime as regimen_fiscal, 'emisor'::text as rol,
         issue_date, total_amount, cfdi_type
    from public.cfdi_documents
  union all
  select organization_id, legal_entity_id, receiver_rfc as rfc, receiver_name as nombre,
         receiver_tax_regime as regimen_fiscal, 'receptor'::text as rol,
         issue_date, total_amount, cfdi_type
    from public.cfdi_documents
)
select organization_id, legal_entity_id, rfc,
       (array_agg(nombre order by issue_date desc))[1] as nombre,
       (array_agg(regimen_fiscal order by issue_date desc) filter (where regimen_fiscal is not null))[1] as regimen_fiscal,
       rol,
       count(*)::bigint as cfdi_count,
       min(issue_date) as primera_operacion,
       max(issue_date) as ultima_operacion,
       sum(case when cfdi_type = 'I' then total_amount else 0 end) as total_ingresos,
       sum(case when cfdi_type = 'E' then total_amount else 0 end) as total_egresos
  from lados
 group by organization_id, legal_entity_id, rfc, rol;
grant select on public.cfdi_counterparties to authenticated;

-- 0005: append_audit_event
drop function if exists public.append_audit_event(uuid, uuid, text, uuid, jsonb, text, text, text, text);
drop function if exists public.append_audit_event(uuid, uuid, text, uuid, text, jsonb, text, text);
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
    raise exception 'append_audit_event requiere sesión autenticada' using errcode = '42501';
  end if;
  if p_actor_id <> auth.uid() then
    raise exception 'p_actor_id (%) no coincide con la sesión (%)', p_actor_id, auth.uid() using errcode = '42501';
  end if;
  if not public.has_org_role(p_organization_id, array['owner','admin','accountant','treasury','auditor']) then
    raise exception 'Sin membresía activa con rol autorizado para auditar en la organización %', p_organization_id using errcode = '42501';
  end if;
  if p_previous_hash !~ '^[0-9a-f]{64}$' or p_current_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Los hashes de auditoría deben ser SHA-256 hex minúscula (64 caracteres)' using errcode = '22023';
  end if;
  if p_current_hash = p_previous_hash then
    raise exception 'current_hash no puede ser igual a previous_hash' using errcode = '22023';
  end if;
  select a.current_hash into v_expected_previous
    from public.audit_events a
   where a.organization_id = p_organization_id and a.legal_entity_id = p_legal_entity_id
   order by a.created_at desc, a.id desc
   limit 1;
  v_expected_previous := coalesce(v_expected_previous, '0000000000000000000000000000000000000000000000000000000000000000');
  if p_previous_hash <> v_expected_previous then
    raise exception 'Cadena de auditoría desactualizada' using errcode = '40001';
  end if;
  insert into public.audit_events (
    organization_id, legal_entity_id, event_type, entity_type, entity_id,
    actor_id, ip_address, user_agent, previous_hash, current_hash, payload
  ) values (
    p_organization_id, p_legal_entity_id, p_event_type, p_entity_type, p_entity_id,
    p_actor_id, p_ip_address, p_user_agent, p_previous_hash, p_current_hash, p_payload
  )
  returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.append_audit_event(uuid, uuid, text, uuid, jsonb, text, text, text, uuid, text, text) from public, anon;
grant execute on function public.append_audit_event(uuid, uuid, text, uuid, jsonb, text, text, text, uuid, text, text) to authenticated;

-- 0007: swap atómico 69-B
create or replace function public.sat_swap_listas_69b()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_filas integer;
begin
  select count(*) into v_filas from public.sat_listas_69b_staging;
  if v_filas = 0 then
    raise exception 'El staging está vacío: no se intercambia para no dejar el listado sin datos';
  end if;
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
  truncate table public.sat_listas_69b_staging;
  return v_filas;
end;
$$;
revoke all on function public.sat_swap_listas_69b() from public, anon, authenticated;
grant execute on function public.sat_swap_listas_69b() to service_role;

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
revoke all on function public.sat_clear_staging_69b() from public, anon, authenticated;
grant execute on function public.sat_clear_staging_69b() to service_role;

-- 0009: verificación de columnas requeridas de cfdi_documents
create or replace function public.cfdi_verify_required_columns()
returns table (columna text, exigida boolean)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select c.column_name::text, (c.is_nullable = 'NO' and c.column_default is null)
    from information_schema.columns c
   where c.table_schema = 'public'
     and c.table_name = 'cfdi_documents'
     and c.is_nullable = 'NO'
   order by c.column_name;
$$;
revoke all on function public.cfdi_verify_required_columns() from public;
grant execute on function public.cfdi_verify_required_columns() to service_role;

-- 0017: cierre definitivo de sat_credentials y lectura por RPC segura
drop function if exists public.sat_credentials_list(uuid);
create or replace function public.sat_credentials_list(p_organization_id uuid)
returns table (
  id uuid,
  organization_id uuid,
  legal_entity_id uuid,
  rfc text,
  credential_type text,
  status text,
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
  if not public.has_org_role(p_organization_id, array['owner', 'admin']) then
    return;
  end if;
  return query
  select c.id, c.organization_id, c.legal_entity_id, c.rfc, c.credential_type,
         c.status, c.fiel_expires_at, c.last_used_at, c.last_validated_at,
         c.consent_given_at, c.consent_version, c.created_by, c.created_at,
         c.updated_at,
         (c.ciec_encrypted is not null) as has_ciec,
         (c.fiel_key_encrypted is not null) as has_fiel_key,
         (c.fiel_password_encrypted is not null) as has_fiel_password
    from public.sat_credentials c
   where c.organization_id = p_organization_id
   order by c.created_at desc;
end;
$$;
revoke all on function public.sat_credentials_list(uuid) from public, anon;
grant execute on function public.sat_credentials_list(uuid) to authenticated;

revoke all on public.sat_credentials from public, anon, authenticated;
grant all on public.sat_credentials to service_role;
drop view if exists public.sat_credentials_safe;

-- 0019: catálogo estándar y periodos fiscales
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
  if not public.has_org_role(p_organization_id, array['owner', 'admin']) then
    raise exception 'No autorizado para inicializar el catálogo' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.legal_entities
     where id = p_legal_entity_id and organization_id = p_organization_id
  ) then
    raise exception 'La entidad no pertenece a la organización' using errcode = '23503';
  end if;
  insert into public.chart_of_accounts
    (organization_id, legal_entity_id, account_code, account_name, account_type, sat_grouping_code, is_active)
  values
    (p_organization_id, p_legal_entity_id, '112000100000', 'Bancos Nacionales - BBVA Operativa MXN', 'asset', '102.01', true),
    (p_organization_id, p_legal_entity_id, '115000100000', 'Clientes Nacionales - Cartera General', 'asset', '105.01', true),
    (p_organization_id, p_legal_entity_id, '211000100000', 'Proveedores Nacionales - Cuentas por Pagar', 'liability', '201.01', true),
    (p_organization_id, p_legal_entity_id, '118000100000', 'IVA Acreditable Efectivamente Pagado', 'asset', '118.01', true),
    (p_organization_id, p_legal_entity_id, '218000100000', 'IVA Trasladado Efectivamente Cobrado', 'liability', '208.01', true),
    (p_organization_id, p_legal_entity_id, '610000100000', 'Gastos Financieros - Comisiones Bancarias', 'expense', '601.84', true)
  on conflict (legal_entity_id, account_code) do nothing;
  get diagnostics v_insertadas = row_count;
  return v_insertadas;
end;
$$;
revoke all on function public.seed_standard_chart_of_accounts(uuid, uuid) from public, anon;
grant execute on function public.seed_standard_chart_of_accounts(uuid, uuid) to authenticated, service_role;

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
    raise exception 'No autorizado para operar el periodo fiscal' using errcode = '42501';
  end if;
  select id into v_id
    from public.fiscal_periods
   where legal_entity_id = p_legal_entity_id and fiscal_year = v_year and month = v_month;
  if v_id is not null then
    return v_id;
  end if;
  insert into public.fiscal_periods (organization_id, legal_entity_id, fiscal_year, month, status)
  values (p_organization_id, p_legal_entity_id, v_year, v_month, 'open')
  on conflict (legal_entity_id, fiscal_year, month) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id
      from public.fiscal_periods
     where legal_entity_id = p_legal_entity_id and fiscal_year = v_year and month = v_month;
  end if;
  return v_id;
end;
$$;
revoke all on function public.get_or_create_fiscal_period(uuid, uuid, date) from public, anon;
grant execute on function public.get_or_create_fiscal_period(uuid, uuid, date) to authenticated, service_role;

-- 0020: estado de evidencia documental
create or replace function public.cfdi_evidence_status(p_legal_entity_id uuid)
returns table (cfdi_document_id uuid, piezas integer, tipos text[])
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select e.cfdi_document_id,
         count(*)::integer as piezas,
         array_agg(distinct e.evidence_type order by e.evidence_type) as tipos
    from public.cfdi_evidence e
   where e.legal_entity_id = p_legal_entity_id
   group by e.cfdi_document_id;
$$;
revoke all on function public.cfdi_evidence_status(uuid) from public, anon;
grant execute on function public.cfdi_evidence_status(uuid) to authenticated;

-- 0011: auditoría de defaults
create or replace function public.schema_audit_defaults()
returns table (table_name text, column_name text, column_default text, problema text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select c.table_name::text,
         c.column_name::text,
         c.column_default::text,
         case when a.column_name is null
              then 'DEFAULT no autorizado'
              else null
         end as problema
    from information_schema.columns c
    left join public._schema_default_allowlist a
           on a.table_name = c.table_name and a.column_name = c.column_name
   where c.table_schema = 'public'
     and c.column_default is not null
     and c.table_name not like '\_%'
     and a.column_name is null
   order by c.table_name, c.ordinal_position;
$$;
revoke all on function public.schema_audit_defaults() from public;
grant execute on function public.schema_audit_defaults() to service_role;

-- ----------------------------------------------------------------------------
-- 6. Recargar caché de PostgREST y confirmar tablas clave
-- ----------------------------------------------------------------------------
notify pgrst, 'reload schema';

select tablename, rowsecurity
from pg_tables
where schemaname = 'public'
  and tablename in (
    'cfdi_documents', 'cfdi_conceptos', 'cfdi_evidence',
    'payment_complements', 'payment_complement_documents',
    'chart_of_accounts', 'fiscal_periods',
    'reconciliation_sessions', 'journal_entries', 'journal_lines',
    'audit_events', 'sat_credentials', 'sat_error_log'
  )
order by tablename;
