-- KONTIA — Self-contained SQL: DFN Schema (13 tables + ingestion jobs),
--          CFDI <-> DFN Unification & Per-Company Soft-Cancel
-- Apply directly in Supabase -> SQL Editor AFTER bootstrap_pkrxf.sql and esquema_facturas_pkrxf.sql.
-- Safe and idempotent: creates missing DFN tables before applying unification constraints/indexes.
-- Note: Kept in `db/kontia/` so `supabase/migrations/` stays managed in Lovable.

BEGIN;

create extension if not exists pgcrypto;

-- Helper used by fiscal_documents trigger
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
-- 0) Ensure DFN schema exists (same structure as batch_07 / migration 0209 + 0210)
-- ----------------------------------------------------------------------------
create table if not exists public.fiscal_documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid,
  uuid_cfdi text not null,
  document_type text not null check (document_type in ('INGRESO','EGRESO','NOMINA','PAGO','TRASLADO')),
  cfdi_type text not null check (cfdi_type in ('I','E','N','P','T')),
  source text not null default 'SAT',
  serie text,
  folio text,
  issue_date timestamptz,
  status text not null default 'ACTIVE',
  currency text not null default 'MXN',
  exchange_rate numeric(12,6),
  subtotal numeric(19,4) not null default 0,
  discount numeric(19,4) not null default 0,
  taxes_transferred numeric(19,4) not null default 0,
  taxes_withheld numeric(19,4) not null default 0,
  total numeric(19,4) not null default 0,
  payment_method text check (payment_method in ('PUE','PPD')),
  payment_form text,
  raw_xml_path text,
  storage_bucket_path text,
  workflow_status text not null default 'NEW'
    check (workflow_status in ('NEW','CLASSIFIED','DEDUCTIBILITY_EVALUATED','POLICY_DRAFTED','APPROVED','POSTED','REJECTED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.fiscal_document_parties (
  id uuid primary key default gen_random_uuid(),
  fiscal_document_id uuid not null references public.fiscal_documents (id) on delete cascade,
  role text not null check (role in ('ISSUER','RECEIVER')),
  rfc text not null,
  business_name text,
  tax_regime text,
  zip_code text,
  cfdi_use text,
  constraint fiscal_document_parties_uniq unique (fiscal_document_id, role)
);

create table if not exists public.fiscal_document_concepts (
  id uuid primary key default gen_random_uuid(),
  fiscal_document_id uuid not null references public.fiscal_documents (id) on delete cascade,
  product_service_code text,
  unit_code text,
  quantity numeric(19,4) not null default 0,
  description text,
  unit_price numeric(19,4) not null default 0,
  amount numeric(19,4) not null default 0
);

create table if not exists public.fiscal_document_taxes (
  id uuid primary key default gen_random_uuid(),
  fiscal_document_id uuid not null references public.fiscal_documents (id) on delete cascade,
  tax_type text not null check (tax_type in ('IVA','ISR','IEPS')),
  factor_type text,
  rate numeric(12,6),
  amount numeric(19,4) not null default 0,
  flow text not null check (flow in ('TRANSFERRED','WITHHELD'))
);

create table if not exists public.business_classifications (
  id uuid primary key default gen_random_uuid(),
  fiscal_document_id uuid not null references public.fiscal_documents (id) on delete cascade,
  category text not null check (category in ('VIATICO','CAJA_CHICA','COMPRA','ACTIVO_FIJO','NOMINA','REEMBOLSO','INVENTARIO','VENTA','PAGO')),
  confidence numeric(5,4) not null default 0,
  suggested_by text,
  rules_applied jsonb not null default '[]'::jsonb,
  confirmed_by_user boolean not null default false,
  confirmed_by text,
  confirmed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.deductibility_evaluations (
  id uuid primary key default gen_random_uuid(),
  fiscal_document_id uuid not null references public.fiscal_documents (id) on delete cascade,
  status text not null check (status in ('DEDUCTIBLE','PARCIALMENTE_DEDUCIBLE','OBSERVADO','NO_DEDUCIBLE','NOT_APPLICABLE')),
  deductible_amount numeric(19,4) not null default 0,
  non_deductible_amount numeric(19,4) not null default 0,
  iva_accreditable numeric(19,4) not null default 0,
  iva_non_accreditable numeric(19,4) not null default 0,
  observations jsonb not null default '[]'::jsonb,
  evaluated_at timestamptz not null default now()
);

-- Ensure NOT_APPLICABLE is allowed if table existed from older migration 0209
alter table public.deductibility_evaluations
  drop constraint if exists deductibility_evaluations_status_check;
alter table public.deductibility_evaluations
  add constraint deductibility_evaluations_status_check
  check (status in ('DEDUCTIBLE','PARCIALMENTE_DEDUCIBLE','OBSERVADO','NO_DEDUCIBLE','NOT_APPLICABLE'));

create table if not exists public.deductibility_rule_results (
  id uuid primary key default gen_random_uuid(),
  evaluation_id uuid not null references public.deductibility_evaluations (id) on delete cascade,
  fiscal_document_id uuid not null references public.fiscal_documents (id) on delete cascade,
  rule_code text not null,
  result text not null check (result in ('PASS','FAIL','WARN')),
  message text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.accounting_policy_drafts (
  id uuid primary key default gen_random_uuid(),
  fiscal_document_id uuid not null references public.fiscal_documents (id) on delete cascade,
  status text not null default 'DRAFT' check (status in ('DRAFT','APPROVED','POSTED','REJECTED')),
  template_code text,
  generated_at timestamptz not null default now(),
  approved_at timestamptz,
  approved_by text
);

create table if not exists public.accounting_policy_entries (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references public.accounting_policy_drafts (id) on delete cascade,
  account_number text not null,
  account_name text,
  debit numeric(19,4) not null default 0,
  credit numeric(19,4) not null default 0,
  description text
);

create table if not exists public.workflow_events (
  id uuid primary key default gen_random_uuid(),
  fiscal_document_id uuid not null references public.fiscal_documents (id) on delete cascade,
  previous_status text,
  new_status text not null,
  performed_by text,
  comments text,
  created_at timestamptz not null default now()
);

create table if not exists public.sat_metadata (
  fiscal_document_id uuid primary key references public.fiscal_documents (id) on delete cascade,
  sat_status text,
  download_source text,
  download_date timestamptz,
  xml_hash text,
  replacement_uuid text,
  cancelled boolean not null default false
);

create table if not exists public.document_attachments (
  id uuid primary key default gen_random_uuid(),
  fiscal_document_id uuid not null references public.fiscal_documents (id) on delete cascade,
  file_type text not null,
  bucket_path text not null,
  checksum text,
  created_at timestamptz not null default now()
);

create table if not exists public.document_complements (
  fiscal_document_id uuid primary key references public.fiscal_documents (id) on delete cascade,
  payload jsonb not null default '{}'::jsonb
);

create table if not exists public.cfdi_ingestion_jobs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.organizations (id) on delete cascade,
  source text not null default 'SAT',
  bucket_path text,
  xml_count integer not null default 0 check (xml_count >= 0),
  processed_count integer not null default 0 check (processed_count >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  status text not null default 'RUNNING' check (status in ('RUNNING','COMPLETED','FAILED','PARTIAL')),
  errors jsonb not null default '[]'::jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists fiscal_documents_tenant_idx on public.fiscal_documents (tenant_id);
create index if not exists fiscal_documents_uuid_idx on public.fiscal_documents (uuid_cfdi);
create index if not exists fiscal_documents_type_idx on public.fiscal_documents (document_type);
create index if not exists fiscal_documents_workflow_idx on public.fiscal_documents (workflow_status);
create index if not exists fiscal_documents_issue_idx on public.fiscal_documents (issue_date);
create index if not exists fiscal_document_parties_rfc_idx on public.fiscal_document_parties (rfc);
create index if not exists fiscal_document_parties_doc_idx on public.fiscal_document_parties (fiscal_document_id);
create index if not exists fiscal_document_concepts_doc_idx on public.fiscal_document_concepts (fiscal_document_id);
create index if not exists fiscal_document_taxes_doc_idx on public.fiscal_document_taxes (fiscal_document_id);
create index if not exists deductibility_evaluations_status_idx on public.deductibility_evaluations (status);
create index if not exists deductibility_evaluations_doc_idx on public.deductibility_evaluations (fiscal_document_id);
create index if not exists workflow_events_doc_idx on public.workflow_events (fiscal_document_id);
create index if not exists cfdi_ingestion_jobs_tenant_idx on public.cfdi_ingestion_jobs (tenant_id);

alter table public.fiscal_documents enable row level security;
alter table public.fiscal_document_parties enable row level security;
alter table public.fiscal_document_concepts enable row level security;
alter table public.fiscal_document_taxes enable row level security;
alter table public.business_classifications enable row level security;
alter table public.deductibility_evaluations enable row level security;
alter table public.deductibility_rule_results enable row level security;
alter table public.accounting_policy_drafts enable row level security;
alter table public.accounting_policy_entries enable row level security;
alter table public.workflow_events enable row level security;
alter table public.sat_metadata enable row level security;
alter table public.document_attachments enable row level security;
alter table public.document_complements enable row level security;
alter table public.cfdi_ingestion_jobs enable row level security;

drop policy if exists fiscal_documents_select on public.fiscal_documents;
create policy fiscal_documents_select on public.fiscal_documents for select using (public.is_org_member(tenant_id));
drop policy if exists fiscal_documents_insert on public.fiscal_documents;
create policy fiscal_documents_insert on public.fiscal_documents for insert with check (public.has_org_role(tenant_id, array['owner','admin','accountant','treasury']));
drop policy if exists fiscal_documents_update on public.fiscal_documents;
create policy fiscal_documents_update on public.fiscal_documents for update using (public.has_org_role(tenant_id, array['owner','admin','accountant','treasury']));

drop policy if exists fiscal_document_parties_rw on public.fiscal_document_parties;
create policy fiscal_document_parties_rw on public.fiscal_document_parties for all
  using (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.is_org_member(d.tenant_id)))
  with check (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.has_org_role(d.tenant_id, array['owner','admin','accountant','treasury'])));
drop policy if exists fiscal_document_concepts_rw on public.fiscal_document_concepts;
create policy fiscal_document_concepts_rw on public.fiscal_document_concepts for all
  using (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.is_org_member(d.tenant_id)))
  with check (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.has_org_role(d.tenant_id, array['owner','admin','accountant','treasury'])));
drop policy if exists fiscal_document_taxes_rw on public.fiscal_document_taxes;
create policy fiscal_document_taxes_rw on public.fiscal_document_taxes for all
  using (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.is_org_member(d.tenant_id)))
  with check (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.has_org_role(d.tenant_id, array['owner','admin','accountant','treasury'])));
drop policy if exists business_classifications_rw on public.business_classifications;
create policy business_classifications_rw on public.business_classifications for all
  using (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.is_org_member(d.tenant_id)))
  with check (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.has_org_role(d.tenant_id, array['owner','admin','accountant','treasury'])));
drop policy if exists deductibility_evaluations_rw on public.deductibility_evaluations;
create policy deductibility_evaluations_rw on public.deductibility_evaluations for all
  using (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.is_org_member(d.tenant_id)))
  with check (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.has_org_role(d.tenant_id, array['owner','admin','accountant','treasury'])));
drop policy if exists deductibility_rule_results_rw on public.deductibility_rule_results;
create policy deductibility_rule_results_rw on public.deductibility_rule_results for all
  using (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.is_org_member(d.tenant_id)))
  with check (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.has_org_role(d.tenant_id, array['owner','admin','accountant','treasury'])));
drop policy if exists accounting_policy_drafts_rw on public.accounting_policy_drafts;
create policy accounting_policy_drafts_rw on public.accounting_policy_drafts for all
  using (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.is_org_member(d.tenant_id)))
  with check (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.has_org_role(d.tenant_id, array['owner','admin','accountant','treasury'])));
drop policy if exists accounting_policy_entries_rw on public.accounting_policy_entries;
create policy accounting_policy_entries_rw on public.accounting_policy_entries for all
  using (exists (select 1 from public.accounting_policy_drafts p join public.fiscal_documents d on d.id = p.fiscal_document_id where p.id = draft_id and public.is_org_member(d.tenant_id)))
  with check (exists (select 1 from public.accounting_policy_drafts p join public.fiscal_documents d on d.id = p.fiscal_document_id where p.id = draft_id and public.has_org_role(d.tenant_id, array['owner','admin','accountant','treasury'])));
drop policy if exists workflow_events_rw on public.workflow_events;
create policy workflow_events_rw on public.workflow_events for all
  using (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.is_org_member(d.tenant_id)))
  with check (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.has_org_role(d.tenant_id, array['owner','admin','accountant','treasury'])));
drop policy if exists sat_metadata_rw on public.sat_metadata;
create policy sat_metadata_rw on public.sat_metadata for all
  using (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.is_org_member(d.tenant_id)))
  with check (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.has_org_role(d.tenant_id, array['owner','admin','accountant','treasury'])));
drop policy if exists document_attachments_rw on public.document_attachments;
create policy document_attachments_rw on public.document_attachments for all
  using (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.is_org_member(d.tenant_id)))
  with check (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.has_org_role(d.tenant_id, array['owner','admin','accountant','treasury'])));
drop policy if exists document_complements_rw on public.document_complements;
create policy document_complements_rw on public.document_complements for all
  using (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.is_org_member(d.tenant_id)))
  with check (exists (select 1 from public.fiscal_documents d where d.id = fiscal_document_id and public.has_org_role(d.tenant_id, array['owner','admin','accountant','treasury'])));

drop policy if exists cfdi_ingestion_jobs_select on public.cfdi_ingestion_jobs;
create policy cfdi_ingestion_jobs_select on public.cfdi_ingestion_jobs for select using (public.is_org_member(tenant_id));
drop policy if exists cfdi_ingestion_jobs_insert on public.cfdi_ingestion_jobs;
create policy cfdi_ingestion_jobs_insert on public.cfdi_ingestion_jobs for insert with check (public.has_org_role(tenant_id, array['owner','admin','accountant','treasury']));
drop policy if exists cfdi_ingestion_jobs_update on public.cfdi_ingestion_jobs;
create policy cfdi_ingestion_jobs_update on public.cfdi_ingestion_jobs for update using (public.has_org_role(tenant_id, array['owner','admin','accountant','treasury']));

drop trigger if exists fiscal_documents_touch on public.fiscal_documents;
create trigger fiscal_documents_touch before update on public.fiscal_documents
  for each row execute function public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- 1) Link DFN projections 1:1 to canonical `cfdi_documents` rows with RESTRICT delete
--    so canonical invoices cannot be hard-deleted while a DFN projection exists.
-- ----------------------------------------------------------------------------
ALTER TABLE public.fiscal_documents
  ADD COLUMN IF NOT EXISTS cfdi_document_id uuid NULL
    REFERENCES public.cfdi_documents(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_fiscal_documents_cfdi_document_id
  ON public.fiscal_documents (cfdi_document_id)
  WHERE cfdi_document_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2) Replace global UUID uniqueness with per-company uniqueness so inter-company
--    CFDIs between two legal entities in the same organization store one canonical
--    row (and one DFN projection) per company.
-- ----------------------------------------------------------------------------
ALTER TABLE public.cfdi_documents
  DROP CONSTRAINT IF EXISTS cfdi_documents_uuid_key;

DROP INDEX IF EXISTS public.cfdi_documents_uuid_key;

CREATE UNIQUE INDEX IF NOT EXISTS uq_cfdi_documents_org_entity_uuid
  ON public.cfdi_documents (organization_id, legal_entity_id, uuid);

ALTER TABLE public.fiscal_documents
  DROP CONSTRAINT IF EXISTS fiscal_documents_uuid_cfdi_key;

DROP INDEX IF EXISTS public.fiscal_documents_uuid_cfdi_key;

CREATE UNIQUE INDEX IF NOT EXISTS uq_fiscal_documents_tenant_entity_uuid
  ON public.fiscal_documents (tenant_id, legal_entity_id, uuid_cfdi);

-- ----------------------------------------------------------------------------
-- 3) Read indexes for Buzón Inteligente and reconciliation lookups
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_fiscal_documents_tenant_entity_issue_date
  ON public.fiscal_documents (tenant_id, legal_entity_id, issue_date DESC);

CREATE INDEX IF NOT EXISTS idx_cfdi_documents_org_entity_status
  ON public.cfdi_documents (organization_id, legal_entity_id, sat_status);

-- ----------------------------------------------------------------------------
-- 4) Ensure cfdi_conceptos has the 4 XML detail columns required by importService.ts
--    (equivalent to migrations 0222 & 0225 in batch_07.sql)
-- ----------------------------------------------------------------------------
ALTER TABLE public.cfdi_conceptos
  ADD COLUMN IF NOT EXISTS cantidad numeric(18, 4),
  ADD COLUMN IF NOT EXISTS valor_unitario numeric(18, 4),
  ADD COLUMN IF NOT EXISTS objeto_imp text,
  ADD COLUMN IF NOT EXISTS clave_unidad text;

COMMIT;

NOTIFY pgrst, 'reload schema';
