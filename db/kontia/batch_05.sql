
-- ==== 0122_exchange_rates_admin.sql ====
-- 0122 — Tipos de cambio administrables

drop policy if exists exchange_rates_admin_write on public.exchange_rates;
create policy exchange_rates_admin_write on public.exchange_rates
for all to authenticated
using (exists (select 1 from public.memberships m where m.user_id=auth.uid() and m.status='active' and m.role in ('owner','admin')))
with check (exists (select 1 from public.memberships m where m.user_id=auth.uid() and m.status='active' and m.role in ('owner','admin')));
notify pgrst, 'reload schema';


-- ==== 0123_foreign_payments.sql ====
-- 0123 — Liquidación de documentos extranjeros y diferencia cambiaria

create table if not exists public.foreign_document_payments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  foreign_document_id uuid not null references public.foreign_documents(id) on delete cascade,
  payment_date date not null,
  payment_exchange_rate numeric(19,6) not null check (payment_exchange_rate > 0),
  paid_mxn numeric(19,2) not null check (paid_mxn > 0),
  fx_difference_mxn numeric(19,2) not null,
  bank_account_id uuid not null references public.bank_accounts(id) on delete restrict,
  fx_gain_account_id uuid references public.chart_of_accounts(id) on delete restrict,
  fx_loss_account_id uuid references public.chart_of_accounts(id) on delete restrict,
  proposal_id uuid references public.accounting_proposals(id) on delete set null,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id, id) on delete cascade,
  unique (foreign_document_id)
);
create index if not exists foreign_payments_entity_idx on public.foreign_document_payments(organization_id, legal_entity_id, payment_date);
alter table public.foreign_document_payments enable row level security;
drop policy if exists foreign_payments_select_member on public.foreign_document_payments;
create policy foreign_payments_select_member on public.foreign_document_payments for select using (public.is_org_member(organization_id));
drop policy if exists foreign_payments_write_role on public.foreign_document_payments;
create policy foreign_payments_write_role on public.foreign_document_payments for all using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury'])) with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));
grant select, insert, update, delete on public.foreign_document_payments to authenticated;
notify pgrst, 'reload schema';


-- ==== 0124_foreign_revaluation.sql ====
-- 0124 — Revaluación de saldos extranjeros al cierre

alter table public.foreign_documents add column if not exists carrying_mxn numeric(19,2);
update public.foreign_documents set carrying_mxn = amount_mxn where carrying_mxn is null;
alter table public.foreign_documents alter column carrying_mxn set not null;
alter table public.foreign_documents add column if not exists last_revaluation_date date;

create table if not exists public.foreign_document_revaluations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  foreign_document_id uuid not null references public.foreign_documents(id) on delete cascade,
  cutoff_date date not null,
  exchange_rate numeric(19,6) not null check (exchange_rate > 0),
  book_before_mxn numeric(19,2) not null,
  revalued_mxn numeric(19,2) not null,
  difference_mxn numeric(19,2) not null,
  proposal_id uuid references public.accounting_proposals(id) on delete set null,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id, id) on delete cascade,
  unique (foreign_document_id, cutoff_date)
);
create index if not exists foreign_reval_entity_idx on public.foreign_document_revaluations(organization_id, legal_entity_id, cutoff_date);
alter table public.foreign_document_revaluations enable row level security;
drop policy if exists foreign_reval_select_member on public.foreign_document_revaluations;
create policy foreign_reval_select_member on public.foreign_document_revaluations for select using (public.is_org_member(organization_id));
drop policy if exists foreign_reval_write_role on public.foreign_document_revaluations;
create policy foreign_reval_write_role on public.foreign_document_revaluations for all using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury'])) with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));
grant select, insert, update, delete on public.foreign_document_revaluations to authenticated;
notify pgrst, 'reload schema';


-- ==== 0125_foreign_partial_payments.sql ====
-- 0125 — Pagos parciales y múltiples liquidaciones

alter table public.foreign_documents add column if not exists settled_foreign numeric(19,2) not null default 0;
update public.foreign_documents set settled_foreign = 0 where settled_foreign is null;

alter table public.foreign_document_payments add column if not exists amount_foreign numeric(19,2);
alter table public.foreign_document_payments add column if not exists book_mxn_applied numeric(19,2);
update public.foreign_document_payments set amount_foreign = 0 where amount_foreign is null;
update public.foreign_document_payments set book_mxn_applied = paid_mxn where book_mxn_applied is null;
alter table public.foreign_document_payments alter column amount_foreign set not null;
alter table public.foreign_document_payments alter column book_mxn_applied set not null;

alter table public.foreign_document_payments drop constraint if exists foreign_document_payments_foreign_document_id_key;
drop index if exists foreign_document_payments_foreign_document_id_key;

create index if not exists foreign_payments_document_idx on public.foreign_document_payments(foreign_document_id, payment_date);
notify pgrst, 'reload schema';


-- ==== 0126_foreign_payment_bank_link.sql ====
-- 0126 — Vínculo de liquidación extranjera con movimiento bancario

alter table public.foreign_document_payments add column if not exists bank_transaction_id uuid references public.bank_transactions(id) on delete restrict;
create unique index if not exists foreign_payments_bank_tx_unique on public.foreign_document_payments(bank_transaction_id) where bank_transaction_id is not null;
notify pgrst, 'reload schema';


-- ==== 0127_foreign_payment_approval.sql ====
-- 0127 — Cierre automático al aprobar la póliza de liquidación extranjera

alter table public.foreign_document_payments add column if not exists approved_at timestamptz;

create or replace function public.on_foreign_payment_approved()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_payment uuid; v_doc uuid; v_bank uuid;
begin
  if new.status <> 'posted' or new.source_key not like 'manual:foreign-payment:%' then return new; end if;
  v_payment := split_part(new.source_key, ':', 3)::uuid;
  select foreign_document_id, bank_transaction_id into v_doc, v_bank
  from public.foreign_document_payments
  where id = v_payment and proposal_id = new.id;
  if v_doc is null then return new; end if;
  update public.foreign_document_payments set approved_at = now() where id = v_payment and approved_at is null;
  if v_bank is not null then
    update public.bank_transactions set status = 'matched' where id = v_bank and status = 'pending';
  end if;
  update public.foreign_documents set status = 'paid'
  where id = v_doc and settled_foreign >= amount_foreign - 0.005 and status = 'open';
  return new;
end $$;

drop trigger if exists foreign_payment_approved on public.accounting_proposals;
create trigger foreign_payment_approved
after update of status on public.accounting_proposals
for each row execute function public.on_foreign_payment_approved();

notify pgrst, 'reload schema';


-- ==== 0128_foreign_approval_state.sql ====
-- 0128 — Aplicación al aprobar y reverso de revaluaciones extranjeras

alter table public.foreign_document_revaluations add column if not exists status text not null default 'pending';
alter table public.foreign_document_revaluations drop constraint if exists foreign_document_revaluations_status_check;
alter table public.foreign_document_revaluations add constraint foreign_document_revaluations_status_check check (status in ('pending','applied','reversed','cancelled'));
alter table public.foreign_document_revaluations add column if not exists reversed_at timestamptz;
alter table public.foreign_document_revaluations add column if not exists reversal_proposal_id uuid references public.accounting_proposals(id) on delete set null;
update public.foreign_document_revaluations set status='applied' where proposal_id is not null and status='pending';

create or replace function public.on_foreign_proposal_approved()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_payment uuid; v_doc uuid; v_bank uuid; v_book numeric; v_amount numeric; v_reval uuid; v_cutoff date; v_revalued numeric; v_before numeric;
begin
  if new.status <> 'posted' then return new; end if;

  if new.source_key like 'manual:foreign-payment:%' then
    v_payment := split_part(new.source_key, ':', 3)::uuid;
    select foreign_document_id, bank_transaction_id, book_mxn_applied, amount_foreign
      into v_doc, v_bank, v_book, v_amount
    from public.foreign_document_payments
    where id = v_payment and proposal_id = new.id and approved_at is null and cancelled_at is null
    for update;
    if v_doc is null then return new; end if;
    update public.foreign_document_payments set approved_at = now() where id = v_payment;
    update public.foreign_documents
      set carrying_mxn = greatest(0, carrying_mxn - v_book),
          settled_foreign = least(amount_foreign, settled_foreign + v_amount),
          status = case when settled_foreign + v_amount >= amount_foreign - 0.005 then 'paid' else status end
    where id = v_doc;
    if v_bank is not null then
      update public.bank_transactions set status = 'matched' where id = v_bank and status = 'pending';
    end if;
    return new;
  end if;

  if new.source_key like 'manual:foreign-reval:%' then
    v_doc := split_part(new.source_key, ':', 3)::uuid;
    v_cutoff := split_part(new.source_key, ':', 4)::date;
    select id, revalued_mxn, book_before_mxn into v_reval, v_revalued, v_before
    from public.foreign_document_revaluations
    where foreign_document_id = v_doc and cutoff_date = v_cutoff and proposal_id = new.id and status = 'pending'
    for update;
    if v_reval is null then return new; end if;
    update public.foreign_document_revaluations set status = 'applied' where id = v_reval;
    update public.foreign_documents set carrying_mxn = v_revalued, last_revaluation_date = v_cutoff where id = v_doc;
    return new;
  end if;
  return new;
end $$;

drop trigger if exists foreign_payment_approved on public.accounting_proposals;
drop trigger if exists foreign_proposal_approved on public.accounting_proposals;
create trigger foreign_proposal_approved
after update of status on public.accounting_proposals
for each row execute function public.on_foreign_proposal_approved();

create or replace function public.cancel_foreign_revaluation(p_id uuid)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare r public.foreign_document_revaluations%rowtype; v_org uuid;
begin
  select * into r from public.foreign_document_revaluations where id=p_id for update;
  if not found then raise exception 'Revaluación no encontrada.'; end if;
  select organization_id into v_org from public.foreign_documents where id=r.foreign_document_id;
  if auth.uid() is null or not coalesce(public.has_org_role(v_org,array['owner','admin','accountant']),false) then raise exception 'No autorizado.'; end if;
  if r.status <> 'pending' then raise exception 'Sólo se puede cancelar una revaluación pendiente.'; end if;
  update public.foreign_document_revaluations set status='cancelled' where id=p_id;
  delete from public.accounting_proposals where id=r.proposal_id and status='draft';
end $$;
revoke all on function public.cancel_foreign_revaluation(uuid) from public,anon;
grant execute on function public.cancel_foreign_revaluation(uuid) to authenticated;

notify pgrst, 'reload schema';


-- ==== 0129_foreign_revaluation_reversal.sql ====
-- 0129 — Reverso de revaluaciones extranjeras

alter table public.foreign_document_revaluations add column if not exists fx_gain_account_id uuid references public.chart_of_accounts(id) on delete restrict;
alter table public.foreign_document_revaluations add column if not exists fx_loss_account_id uuid references public.chart_of_accounts(id) on delete restrict;
notify pgrst, 'reload schema';


-- ==== 0130_foreign_reversal_approval.sql ====
-- 0130 — Reverso de revaluación aplicado al aprobar

alter table public.foreign_document_revaluations drop constraint if exists foreign_document_revaluations_status_check;
alter table public.foreign_document_revaluations add constraint foreign_document_revaluations_status_check check (status in ('pending','applied','reversal_pending','reversed','cancelled'));

create or replace function public.on_foreign_proposal_approved()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_payment uuid; v_doc uuid; v_bank uuid; v_book numeric; v_amount numeric; v_reval uuid; v_cutoff date; v_revalued numeric; v_before numeric;
begin
  if new.status <> 'posted' then return new; end if;

  if new.source_key like 'manual:foreign-payment:%' then
    v_payment := split_part(new.source_key, ':', 3)::uuid;
    select foreign_document_id, bank_transaction_id, book_mxn_applied, amount_foreign
      into v_doc, v_bank, v_book, v_amount
    from public.foreign_document_payments
    where id = v_payment and proposal_id = new.id and approved_at is null and cancelled_at is null
    for update;
    if v_doc is null then return new; end if;
    update public.foreign_document_payments set approved_at = now() where id = v_payment;
    update public.foreign_documents
      set carrying_mxn = greatest(0, carrying_mxn - v_book),
          settled_foreign = least(amount_foreign, settled_foreign + v_amount),
          status = case when settled_foreign + v_amount >= amount_foreign - 0.005 then 'paid' else status end
    where id = v_doc;
    if v_bank is not null then
      update public.bank_transactions set status = 'matched' where id = v_bank and status = 'pending';
    end if;
    return new;
  end if;

  if new.source_key like 'manual:foreign-reval:%' then
    v_doc := split_part(new.source_key, ':', 3)::uuid;
    v_cutoff := split_part(new.source_key, ':', 4)::date;
    select id, revalued_mxn, book_before_mxn into v_reval, v_revalued, v_before
    from public.foreign_document_revaluations
    where foreign_document_id = v_doc and cutoff_date = v_cutoff and proposal_id = new.id and status = 'pending'
    for update;
    if v_reval is null then return new; end if;
    update public.foreign_document_revaluations set status = 'applied' where id = v_reval;
    update public.foreign_documents set carrying_mxn = v_revalued, last_revaluation_date = v_cutoff where id = v_doc;
    return new;
  end if;

  if new.source_key like 'manual:foreign-reval-reversal:%' then
    v_reval := split_part(new.source_key, ':', 3)::uuid;
    select r.foreign_document_id, r.book_before_mxn into v_doc, v_before
    from public.foreign_document_revaluations r
    where r.id = v_reval and r.reversal_proposal_id = new.id and r.status = 'reversal_pending'
    for update;
    if v_doc is null then return new; end if;
    update public.foreign_document_revaluations set status = 'reversed', reversed_at = now() where id = v_reval;
    update public.foreign_documents set carrying_mxn = v_before, last_revaluation_date = null where id = v_doc;
    return new;
  end if;
  return new;
end $$;

notify pgrst, 'reload schema';


-- ==== 0131_foreign_payment_cancel_column.sql ====
-- 0131 — Columna de cancelación para pagos extranjeros

alter table public.foreign_document_payments add column if not exists cancelled_at timestamptz;
notify pgrst, 'reload schema';


-- ==== 0132_foreign_payment_reversal.sql ====
-- 0132 — Reverso de pagos extranjeros aprobados

alter table public.foreign_document_payments add column if not exists reversal_proposal_id uuid references public.accounting_proposals(id) on delete set null;
alter table public.foreign_document_payments add column if not exists reversed_at timestamptz;
notify pgrst, 'reload schema';


-- ==== 0133_foreign_payment_reversal_trigger.sql ====
-- 0133 — Trigger de reverso de pagos extranjeros

create or replace function public.on_foreign_proposal_approved()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_payment uuid; v_doc uuid; v_bank uuid; v_book numeric; v_amount numeric; v_reval uuid; v_cutoff date; v_revalued numeric; v_before numeric;
begin
  if new.status <> 'posted' then return new; end if;

  if new.source_key like 'manual:foreign-payment:%' then
    v_payment := split_part(new.source_key, ':', 3)::uuid;
    select foreign_document_id, bank_transaction_id, book_mxn_applied, amount_foreign
      into v_doc, v_bank, v_book, v_amount
    from public.foreign_document_payments
    where id = v_payment and proposal_id = new.id and approved_at is null and cancelled_at is null
    for update;
    if v_doc is null then return new; end if;
    update public.foreign_document_payments set approved_at = now() where id = v_payment;
    update public.foreign_documents
      set carrying_mxn = greatest(0, carrying_mxn - v_book),
          settled_foreign = least(amount_foreign, settled_foreign + v_amount),
          status = case when settled_foreign + v_amount >= amount_foreign - 0.005 then 'paid' else status end
    where id = v_doc;
    if v_bank is not null then
      update public.bank_transactions set status = 'matched' where id = v_bank and status = 'pending';
    end if;
    return new;
  end if;

  if new.source_key like 'manual:foreign-payment-reversal:%' then
    v_payment := split_part(new.source_key, ':', 3)::uuid;
    select foreign_document_id, bank_transaction_id, book_mxn_applied, amount_foreign
      into v_doc, v_bank, v_book, v_amount
    from public.foreign_document_payments
    where id = v_payment and reversal_proposal_id = new.id and reversed_at is null and approved_at is not null
    for update;
    if v_doc is null then return new; end if;
    update public.foreign_document_payments set reversed_at = now() where id = v_payment;
    update public.foreign_documents
      set carrying_mxn = carrying_mxn + v_book,
          settled_foreign = greatest(0, settled_foreign - v_amount),
          status = case when status = 'paid' then 'open' else status end
    where id = v_doc;
    if v_bank is not null then
      update public.bank_transactions set status = 'pending' where id = v_bank and status = 'matched';
    end if;
    return new;
  end if;

  if new.source_key like 'manual:foreign-reval:%' then
    v_doc := split_part(new.source_key, ':', 3)::uuid;
    v_cutoff := split_part(new.source_key, ':', 4)::date;
    select id, revalued_mxn, book_before_mxn into v_reval, v_revalued, v_before
    from public.foreign_document_revaluations
    where foreign_document_id = v_doc and cutoff_date = v_cutoff and proposal_id = new.id and status = 'pending'
    for update;
    if v_reval is null then return new; end if;
    update public.foreign_document_revaluations set status = 'applied' where id = v_reval;
    update public.foreign_documents set carrying_mxn = v_revalued, last_revaluation_date = v_cutoff where id = v_doc;
    return new;
  end if;

  if new.source_key like 'manual:foreign-reval-reversal:%' then
    v_reval := split_part(new.source_key, ':', 3)::uuid;
    select r.foreign_document_id, r.book_before_mxn into v_doc, v_before
    from public.foreign_document_revaluations r
    where r.id = v_reval and r.reversal_proposal_id = new.id and r.status = 'reversal_pending'
    for update;
    if v_doc is null then return new; end if;
    update public.foreign_document_revaluations set status = 'reversed', reversed_at = now() where id = v_reval;
    update public.foreign_documents set carrying_mxn = v_before, last_revaluation_date = null where id = v_doc;
    return new;
  end if;
  return new;
end $$;
notify pgrst, 'reload schema';


-- ==== 0134_foreign_payment_reconciliation.sql ====
-- 0134 — Conciliación formal de pagos extranjeros

create table if not exists public.foreign_payment_reconciliations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  payment_id uuid not null references public.foreign_document_payments(id) on delete cascade,
  bank_transaction_id uuid not null references public.bank_transactions(id) on delete restrict,
  status text not null default 'reconciled' check (status in ('reconciled','reversed')),
  reconciled_at timestamptz not null default now(),
  reconciled_by uuid references auth.users(id),
  reversed_at timestamptz,
  note text,
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id, id) on delete cascade
);
create unique index if not exists foreign_payment_recon_active_unique on public.foreign_payment_reconciliations(payment_id) where status='reconciled';
create index if not exists foreign_payment_recon_bank_idx on public.foreign_payment_reconciliations(bank_transaction_id, status);
alter table public.foreign_payment_reconciliations enable row level security;
drop policy if exists foreign_payment_recon_select on public.foreign_payment_reconciliations;
create policy foreign_payment_recon_select on public.foreign_payment_reconciliations for select using (public.is_org_member(organization_id));
drop policy if exists foreign_payment_recon_write on public.foreign_payment_reconciliations;
create policy foreign_payment_recon_write on public.foreign_payment_reconciliations for all using (public.has_org_role(organization_id,array['owner','admin','accountant','treasury'])) with check (public.has_org_role(organization_id,array['owner','admin','accountant','treasury']));
grant select,insert,update,delete on public.foreign_payment_reconciliations to authenticated;
notify pgrst, 'reload schema';


-- ==== 0135_foreign_tax_treatment.sql ====
-- 0135 — Tratamiento fiscal de compras extranjeras

alter table public.foreign_documents add column if not exists tax_treatment text not null default 'none';
alter table public.foreign_documents drop constraint if exists foreign_documents_tax_treatment_check;
alter table public.foreign_documents add constraint foreign_documents_tax_treatment_check check (tax_treatment in ('none','iva_servicios','iva_isr_servicios','iva_bienes'));
alter table public.foreign_documents add column if not exists iva_rate numeric(5,2) not null default 0;
alter table public.foreign_documents add column if not exists isr_rate numeric(5,2) not null default 0;
alter table public.foreign_documents add column if not exists tax_base_mxn numeric(19,2) not null default 0;
alter table public.foreign_documents add column if not exists iva_amount_mxn numeric(19,2) not null default 0;
alter table public.foreign_documents add column if not exists isr_withheld_mxn numeric(19,2) not null default 0;
alter table public.foreign_documents add column if not exists tax_notes text;
notify pgrst, 'reload schema';


-- ==== 0136_foreign_iva_proposal.sql ====
-- 0136 — Propuesta contable de IVA de compras extranjeras

alter table public.foreign_documents add column if not exists tax_iva_credit_account_id uuid references public.chart_of_accounts(id) on delete restrict;
alter table public.foreign_documents add column if not exists tax_iva_payable_account_id uuid references public.chart_of_accounts(id) on delete restrict;
alter table public.foreign_documents add column if not exists tax_proposal_id uuid references public.accounting_proposals(id) on delete set null;
notify pgrst, 'reload schema';


-- ==== 0137_foreign_isr_payments.sql ====
-- 0137 — ISR retenido en pagos extranjeros parciales

alter table public.foreign_documents add column if not exists tax_isr_payable_account_id uuid references public.chart_of_accounts(id) on delete restrict;
alter table public.foreign_document_payments add column if not exists isr_withheld_mxn numeric(19,2) not null default 0;
alter table public.foreign_document_payments add column if not exists cash_mxn numeric(19,2);
update public.foreign_document_payments set cash_mxn = paid_mxn where cash_mxn is null;
alter table public.foreign_document_payments alter column cash_mxn set not null;
notify pgrst, 'reload schema';


-- ==== 0138_foreign_payment_isr_account.sql ====
-- 0138 — Cuenta de ISR en pagos extranjeros

alter table public.foreign_document_payments add column if not exists isr_account_id uuid references public.chart_of_accounts(id) on delete restrict;
notify pgrst, 'reload schema';


-- ==== 0139_foreign_iva_reversal.sql ====
-- 0139 — Reverso de propuesta de IVA extranjera

alter table public.foreign_documents add column if not exists tax_reversal_proposal_id uuid references public.accounting_proposals(id) on delete set null;
alter table public.foreign_documents add column if not exists tax_reversed_at timestamptz;

create or replace function public.on_foreign_proposal_approved()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_payment uuid; v_doc uuid; v_bank uuid; v_book numeric; v_amount numeric; v_reval uuid; v_cutoff date; v_revalued numeric; v_before numeric;
begin
  if new.status <> 'posted' then return new; end if;

  if new.source_key like 'manual:foreign-payment:%' then
    v_payment := split_part(new.source_key, ':', 3)::uuid;
    select foreign_document_id, bank_transaction_id, book_mxn_applied, amount_foreign into v_doc, v_bank, v_book, v_amount
    from public.foreign_document_payments where id = v_payment and proposal_id = new.id and approved_at is null and cancelled_at is null for update;
    if v_doc is null then return new; end if;
    update public.foreign_document_payments set approved_at = now() where id = v_payment;
    update public.foreign_documents set carrying_mxn = greatest(0, carrying_mxn - v_book), settled_foreign = least(amount_foreign, settled_foreign + v_amount), status = case when settled_foreign + v_amount >= amount_foreign - 0.005 then 'paid' else status end where id = v_doc;
    if v_bank is not null then update public.bank_transactions set status = 'matched' where id = v_bank and status = 'pending'; end if;
    return new;
  end if;

  if new.source_key like 'manual:foreign-payment-reversal:%' then
    v_payment := split_part(new.source_key, ':', 3)::uuid;
    select foreign_document_id, bank_transaction_id, book_mxn_applied, amount_foreign into v_doc, v_bank, v_book, v_amount
    from public.foreign_document_payments where id = v_payment and reversal_proposal_id = new.id and reversed_at is null and approved_at is not null for update;
    if v_doc is null then return new; end if;
    update public.foreign_document_payments set reversed_at = now() where id = v_payment;
    update public.foreign_documents set carrying_mxn = carrying_mxn + v_book, settled_foreign = greatest(0, settled_foreign - v_amount), status = case when status = 'paid' then 'open' else status end where id = v_doc;
    if v_bank is not null then update public.bank_transactions set status = 'pending' where id = v_bank and status = 'matched'; end if;
    return new;
  end if;

  if new.source_key like 'manual:foreign-reval:%' then
    v_doc := split_part(new.source_key, ':', 3)::uuid;
    v_cutoff := split_part(new.source_key, ':', 4)::date;
    select id, revalued_mxn, book_before_mxn into v_reval, v_revalued, v_before from public.foreign_document_revaluations where foreign_document_id = v_doc and cutoff_date = v_cutoff and proposal_id = new.id and status = 'pending' for update;
    if v_reval is null then return new; end if;
    update public.foreign_document_revaluations set status = 'applied' where id = v_reval;
    update public.foreign_documents set carrying_mxn = v_revalued, last_revaluation_date = v_cutoff where id = v_doc;
    return new;
  end if;

  if new.source_key like 'manual:foreign-reval-reversal:%' then
    v_reval := split_part(new.source_key, ':', 3)::uuid;
    select r.foreign_document_id, r.book_before_mxn into v_doc, v_before from public.foreign_document_revaluations r where r.id = v_reval and r.reversal_proposal_id = new.id and r.status = 'reversal_pending' for update;
    if v_doc is null then return new; end if;
    update public.foreign_document_revaluations set status = 'reversed', reversed_at = now() where id = v_reval;
    update public.foreign_documents set carrying_mxn = v_before, last_revaluation_date = null where id = v_doc;
    return new;
  end if;

  if new.source_key like 'manual:foreign-tax-iva-reversal:%' then
    v_doc := split_part(new.source_key, ':', 3)::uuid;
    update public.foreign_documents set tax_reversed_at = now() where id = v_doc and tax_reversal_proposal_id = new.id;
    return new;
  end if;
  return new;
end $$;
notify pgrst, 'reload schema';


-- ==== 0140_cancel_foreign_reversals.sql ====
-- 0140 — Cancelación de reversos pendientes

create or replace function public.cancel_foreign_iva_reversal(p_doc uuid)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare d public.foreign_documents%rowtype; v_org uuid;
begin
  select * into d from public.foreign_documents where id=p_doc for update;
  if not found then raise exception 'Compra no encontrada.'; end if;
  v_org := d.organization_id;
  if auth.uid() is null or not coalesce(public.has_org_role(v_org,array['owner','admin','accountant']),false) then raise exception 'No autorizado.'; end if;
  if d.tax_reversal_proposal_id is null then raise exception 'No hay reverso de IVA pendiente.'; end if;
  delete from public.accounting_proposals where id=d.tax_reversal_proposal_id and status='draft';
  update public.foreign_documents set tax_reversal_proposal_id=null where id=p_doc;
end $$;
revoke all on function public.cancel_foreign_iva_reversal(uuid) from public,anon;
grant execute on function public.cancel_foreign_iva_reversal(uuid) to authenticated;

create or replace function public.cancel_foreign_payment_reversal(p_payment uuid)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare p public.foreign_document_payments%rowtype;
begin
  select * into p from public.foreign_document_payments where id=p_payment for update;
  if not found then raise exception 'Pago no encontrado.'; end if;
  if auth.uid() is null or not coalesce(public.has_org_role(p.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  if p.reversal_proposal_id is null then raise exception 'No hay reverso de pago pendiente.'; end if;
  if p.reversed_at is not null then raise exception 'El reverso ya se aplicó; no se puede cancelar.'; end if;
  delete from public.accounting_proposals where id=p.reversal_proposal_id and status='draft';
  update public.foreign_document_payments set reversal_proposal_id=null where id=p_payment;
end $$;
revoke all on function public.cancel_foreign_payment_reversal(uuid) from public,anon;
grant execute on function public.cancel_foreign_payment_reversal(uuid) to authenticated;
notify pgrst, 'reload schema';


-- ==== 0141_foreign_reversal_audit.sql ====
-- 0141 — Auditoría de cancelaciones de reversos extranjeros

create table if not exists public.foreign_reversal_cancellations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  kind text not null check (kind in ('iva','payment','revaluation')),
  foreign_document_id uuid references public.foreign_documents(id) on delete set null,
  payment_id uuid references public.foreign_document_payments(id) on delete set null,
  revaluation_id uuid references public.foreign_document_revaluations(id) on delete set null,
  proposal_id uuid references public.accounting_proposals(id) on delete set null,
  cancelled_by uuid references auth.users(id),
  cancelled_at timestamptz not null default now(),
  note text,
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id, id) on delete cascade
);
create index if not exists foreign_reversal_cancel_entity_idx on public.foreign_reversal_cancellations(organization_id, legal_entity_id, cancelled_at desc);
alter table public.foreign_reversal_cancellations enable row level security;
drop policy if exists foreign_reversal_cancel_select on public.foreign_reversal_cancellations;
create policy foreign_reversal_cancel_select on public.foreign_reversal_cancellations for select using (public.is_org_member(organization_id));
grant select on public.foreign_reversal_cancellations to authenticated;

create or replace function public.cancel_foreign_iva_reversal(p_doc uuid)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare d public.foreign_documents%rowtype;
begin
  select * into d from public.foreign_documents where id=p_doc for update;
  if not found then raise exception 'Compra no encontrada.'; end if;
  if auth.uid() is null or not coalesce(public.has_org_role(d.organization_id,array['owner','admin','accountant']),false) then raise exception 'No autorizado.'; end if;
  if d.tax_reversal_proposal_id is null then raise exception 'No hay reverso de IVA pendiente.'; end if;
  insert into public.foreign_reversal_cancellations(organization_id,legal_entity_id,kind,foreign_document_id,proposal_id,cancelled_by) values(d.organization_id,d.legal_entity_id,'iva',d.id,d.tax_reversal_proposal_id,auth.uid());
  delete from public.accounting_proposals where id=d.tax_reversal_proposal_id and status='draft';
  update public.foreign_documents set tax_reversal_proposal_id=null where id=p_doc;
end $$;

create or replace function public.cancel_foreign_payment_reversal(p_payment uuid)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare p public.foreign_document_payments%rowtype;
begin
  select * into p from public.foreign_document_payments where id=p_payment for update;
  if not found then raise exception 'Pago no encontrado.'; end if;
  if auth.uid() is null or not coalesce(public.has_org_role(p.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  if p.reversal_proposal_id is null then raise exception 'No hay reverso de pago pendiente.'; end if;
  if p.reversed_at is not null then raise exception 'El reverso ya se aplicó; no se puede cancelar.'; end if;
  insert into public.foreign_reversal_cancellations(organization_id,legal_entity_id,kind,foreign_document_id,payment_id,proposal_id,cancelled_by) values(p.organization_id,p.legal_entity_id,'payment',p.foreign_document_id,p.id,p.reversal_proposal_id,auth.uid());
  delete from public.accounting_proposals where id=p.reversal_proposal_id and status='draft';
  update public.foreign_document_payments set reversal_proposal_id=null where id=p_payment;
end $$;

create or replace function public.cancel_foreign_revaluation(p_id uuid)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare r public.foreign_document_revaluations%rowtype; v_org uuid;
begin
  select * into r from public.foreign_document_revaluations where id=p_id for update;
  if not found then raise exception 'Revaluación no encontrada.'; end if;
  select organization_id into v_org from public.foreign_documents where id=r.foreign_document_id;
  if auth.uid() is null or not coalesce(public.has_org_role(v_org,array['owner','admin','accountant']),false) then raise exception 'No autorizado.'; end if;
  if r.status <> 'pending' then raise exception 'Sólo se puede cancelar una revaluación pendiente.'; end if;
  insert into public.foreign_reversal_cancellations(organization_id,legal_entity_id,kind,foreign_document_id,revaluation_id,proposal_id,cancelled_by) values(r.organization_id,r.legal_entity_id,'revaluation',r.foreign_document_id,r.id,r.proposal_id,auth.uid());
  update public.foreign_document_revaluations set status='cancelled' where id=p_id;
  delete from public.accounting_proposals where id=r.proposal_id and status='draft';
end $$;
notify pgrst, 'reload schema';


-- ==== 0142_monitoring.sql ====
-- 0142 — Monitoreo externo: errores, latencia, jobs y alertas

create table if not exists public.monitoring_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid,
  user_id uuid,
  kind text not null check (kind in ('error','latency')),
  route text not null,
  message text,
  status_code int,
  duration_ms numeric(12,2),
  fingerprint text not null,
  context jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists monitoring_events_org_time_idx on public.monitoring_events(organization_id, created_at desc);
create index if not exists monitoring_events_kind_idx on public.monitoring_events(organization_id, kind, created_at desc);

create table if not exists public.monitoring_job_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  legal_entity_id uuid,
  job_name text not null,
  status text not null check (status in ('success','failed','running')),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  duration_ms numeric(12,2),
  attempts int not null default 1,
  error text,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists monitoring_jobs_name_time_idx on public.monitoring_job_runs(job_name, started_at desc);

create table if not exists public.monitoring_alerts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid,
  fingerprint text not null,
  kind text not null,
  severity text not null check (severity in ('critical','warning','info')),
  title text not null,
  detail text,
  status text not null default 'open' check (status in ('open','resolved')),
  occurrences int not null default 1,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  resolved_at timestamptz,
  unique (organization_id, fingerprint)
);
create index if not exists monitoring_alerts_org_status_idx on public.monitoring_alerts(organization_id, status, last_seen desc);

alter table public.monitoring_events enable row level security;
alter table public.monitoring_job_runs enable row level security;
alter table public.monitoring_alerts enable row level security;

create or replace function public.record_monitoring_alert(
  p_org uuid, p_entity uuid, p_fingerprint text, p_kind text, p_severity text, p_title text, p_detail text
) returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_id uuid;
begin
  insert into public.monitoring_alerts(organization_id,legal_entity_id,fingerprint,kind,severity,title,detail,status,occurrences,first_seen,last_seen)
  values(p_org,p_entity,left(p_fingerprint,200),p_kind,p_severity,left(p_title,200),left(p_detail,1000),'open',1,now(),now())
  on conflict (organization_id,fingerprint) do update set
    occurrences = public.monitoring_alerts.occurrences + 1,
    last_seen = now(),
    severity = excluded.severity,
    title = excluded.title,
    detail = excluded.detail,
    status = 'open',
    resolved_at = null
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.record_monitoring_alert(uuid,uuid,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.record_monitoring_alert(uuid,uuid,text,text,text,text,text) to service_role;

create or replace function public.resolve_monitoring_alert(p_alert uuid)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
begin
  update public.monitoring_alerts set status='resolved', resolved_at=now() where id=p_alert;
end $$;
revoke all on function public.resolve_monitoring_alert(uuid) from public,anon,authenticated;
grant execute on function public.resolve_monitoring_alert(uuid) to service_role;

notify pgrst, 'reload schema';


-- ==== 0143_supplier_payment_runs.sql ====
-- 0143 — Payment run de cuentas por pagar y registro de notas de crédito

create table if not exists public.supplier_payment_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  run_number int not null,
  scheduled_date date not null,
  status text not null default 'draft' check (status in ('draft','exported','cancelled')),
  total_cents bigint not null check (total_cents > 0),
  idempotency_key text not null,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id, id) on delete cascade,
  unique (legal_entity_id, run_number),
  unique (legal_entity_id, idempotency_key)
);
create table if not exists public.supplier_payment_run_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  run_id uuid not null references public.supplier_payment_runs(id) on delete cascade,
  supplier_payment_id uuid not null references public.supplier_payments(id) on delete restrict,
  amount_cents bigint not null check (amount_cents > 0),
  created_at timestamptz not null default now(),
  unique (supplier_payment_id),
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id, id) on delete cascade
);
create index if not exists supplier_payment_runs_entity_idx on public.supplier_payment_runs(organization_id, legal_entity_id, created_at desc);
alter table public.supplier_payment_runs enable row level security;
alter table public.supplier_payment_run_items enable row level security;
drop policy if exists supplier_payment_runs_select on public.supplier_payment_runs;
create policy supplier_payment_runs_select on public.supplier_payment_runs for select using (public.is_org_member(organization_id));
drop policy if exists supplier_payment_run_items_select on public.supplier_payment_run_items;
create policy supplier_payment_run_items_select on public.supplier_payment_run_items for select using (public.is_org_member(organization_id));
grant select on public.supplier_payment_runs, public.supplier_payment_run_items to authenticated;

create or replace function public.create_supplier_payment_run(p_entity uuid, p_payment_ids uuid[], p_date date, p_key text)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_org uuid; v_run uuid; v_total bigint:=0; v_num int; v_count int;
begin
  select organization_id into v_org from legal_entities where id=p_entity;
  if auth.uid() is null or not coalesce(has_org_role(v_org,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  if p_date is null or coalesce(btrim(p_key),'')='' then raise exception 'Fecha y referencia son obligatorias.'; end if;
  if p_payment_ids is null or array_length(p_payment_ids,1) is null or array_length(p_payment_ids,1) > 200 then raise exception 'Selecciona entre 1 y 200 pagos.'; end if;
  select count(*), coalesce(sum(amount_cents),0) into v_count, v_total from supplier_payments where id = any(p_payment_ids) and organization_id=v_org and legal_entity_id=p_entity and status in ('planned','approved');
  if v_count <> array_length(p_payment_ids,1) then raise exception 'Algún pago no pertenece a la entidad o no está programado.'; end if;
  if exists (select 1 from supplier_payment_run_items where supplier_payment_id = any(p_payment_ids)) then raise exception 'Algún pago ya pertenece a un payment run.'; end if;
  select coalesce(max(run_number),0)+1 into v_num from supplier_payment_runs where legal_entity_id=p_entity;
  insert into supplier_payment_runs(organization_id,legal_entity_id,run_number,scheduled_date,total_cents,idempotency_key,created_by) values(v_org,p_entity,v_num,p_date,v_total,p_key,auth.uid()) returning id into v_run;
  insert into supplier_payment_run_items(organization_id,legal_entity_id,run_id,supplier_payment_id,amount_cents)
  select v_org,p_entity,v_run,id,amount_cents from supplier_payments where id = any(p_payment_ids);
  return v_run;
exception when unique_violation then
  select id into v_run from supplier_payment_runs where legal_entity_id=p_entity and idempotency_key=p_key;
  if v_run is null then raise; end if;
  return v_run;
end $$;
revoke all on function public.create_supplier_payment_run(uuid,uuid[],date,text) from public,anon;
grant execute on function public.create_supplier_payment_run(uuid,uuid[],date,text) to authenticated;

create or replace function public.cancel_supplier_payment_run(p_run uuid)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare r public.supplier_payment_runs%rowtype;
begin
  select * into r from public.supplier_payment_runs where id=p_run for update;
  if not found then raise exception 'Payment run no encontrado.'; end if;
  if auth.uid() is null or not coalesce(has_org_role(r.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  if r.status='cancelled' then return; end if;
  update public.supplier_payment_runs set status='cancelled' where id=p_run;
  delete from public.supplier_payment_run_items where run_id=p_run;
end $$;
revoke all on function public.cancel_supplier_payment_run(uuid) from public,anon;
grant execute on function public.cancel_supplier_payment_run(uuid) to authenticated;

notify pgrst, 'reload schema';


-- ==== 0144_collection_runs.sql ====
-- 0144 — Cobranza AR por lote

create table if not exists public.collection_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  run_number int not null,
  scheduled_date date not null,
  status text not null default 'draft' check (status in ('draft','exported','cancelled')),
  total_cents bigint not null check (total_cents > 0),
  idempotency_key text not null,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id,id) on delete cascade,
  unique (legal_entity_id, run_number),
  unique (legal_entity_id, idempotency_key)
);
create table if not exists public.collection_run_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  run_id uuid not null references public.collection_runs(id) on delete cascade,
  cfdi_document_id uuid not null references public.cfdi_documents(id) on delete restrict,
  amount_cents bigint not null check (amount_cents > 0),
  created_at timestamptz not null default now(),
  unique (cfdi_document_id),
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id,id) on delete cascade
);
create index if not exists collection_runs_entity_idx on public.collection_runs(organization_id,legal_entity_id,created_at desc);
alter table public.collection_runs enable row level security;
alter table public.collection_run_items enable row level security;
drop policy if exists collection_runs_select on public.collection_runs;
create policy collection_runs_select on public.collection_runs for select using (public.is_org_member(organization_id));
drop policy if exists collection_run_items_select on public.collection_run_items;
create policy collection_run_items_select on public.collection_run_items for select using (public.is_org_member(organization_id));
grant select on public.collection_runs,public.collection_run_items to authenticated;

create or replace function public.create_collection_run(p_entity uuid,p_items jsonb,p_date date,p_key text)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_org uuid; v_run uuid; v_num int; v_total bigint:=0; v_item jsonb; v_invoice uuid; v_amount bigint; v_available bigint; v_rfc text;
begin
  select organization_id,rfc into v_org,v_rfc from legal_entities where id=p_entity;
  if auth.uid() is null or not coalesce(has_org_role(v_org,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  if p_date is null or coalesce(btrim(p_key),'')='' then raise exception 'Fecha y referencia son obligatorias.'; end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 200 then raise exception 'Selecciona entre 1 y 200 facturas.'; end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_invoice := (v_item->>'invoice_id')::uuid; v_amount := (v_item->>'amount_cents')::bigint;
    if v_amount<=0 then raise exception 'Importe inválido.'; end if;
    select f.total_amount*100-coalesce((select sum(amount_cents) from payment_applications where cfdi_document_id=f.id and status='confirmed'),0)-coalesce((select sum(amount_cents) from credit_applications where invoice_cfdi_id=f.id),0)
      into v_available from cfdi_documents f where f.id=v_invoice and f.organization_id=v_org and f.legal_entity_id=p_entity and f.cfdi_type='I' and f.issuer_rfc=v_rfc and f.currency='MXN' and coalesce(f.sat_status,'') not ilike '%cancel%';
    if v_available is null then raise exception 'Factura no elegible: %',v_invoice; end if;
    if v_amount>v_available then raise exception 'Importe mayor al saldo de la factura %',v_invoice; end if;
    if exists(select 1 from collection_run_items where cfdi_document_id=v_invoice) then raise exception 'La factura % ya pertenece a otro lote',v_invoice; end if;
    v_total:=v_total+v_amount;
  end loop;
  select coalesce(max(run_number),0)+1 into v_num from collection_runs where legal_entity_id=p_entity;
  insert into collection_runs(organization_id,legal_entity_id,run_number,scheduled_date,total_cents,idempotency_key,created_by) values(v_org,p_entity,v_num,p_date,v_total,p_key,auth.uid()) returning id into v_run;
  insert into collection_run_items(organization_id,legal_entity_id,run_id,cfdi_document_id,amount_cents)
  select v_org,p_entity,v_run,(value->>'invoice_id')::uuid,(value->>'amount_cents')::bigint from jsonb_array_elements(p_items);
  return v_run;
exception when unique_violation then
  select id into v_run from collection_runs where legal_entity_id=p_entity and idempotency_key=p_key;
  if v_run is null then raise; end if; return v_run;
end $$;
revoke all on function public.create_collection_run(uuid,jsonb,date,text) from public,anon;
grant execute on function public.create_collection_run(uuid,jsonb,date,text) to authenticated;

create or replace function public.cancel_collection_run(p_run uuid)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare r public.collection_runs%rowtype;
begin
  select * into r from public.collection_runs where id=p_run for update;
  if not found then raise exception 'Lote no encontrado.'; end if;
  if auth.uid() is null or not coalesce(has_org_role(r.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  update public.collection_runs set status='cancelled' where id=p_run;
  delete from public.collection_run_items where run_id=p_run;
end $$;
revoke all on function public.cancel_collection_run(uuid) from public,anon;
grant execute on function public.cancel_collection_run(uuid) to authenticated;
notify pgrst,'reload schema';


-- ==== 0145_collection_reminders.sql ====
-- 0145 — Recordatorios de cobranza

create table if not exists public.collection_reminders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  collection_run_id uuid references public.collection_runs(id) on delete set null,
  cfdi_document_id uuid not null references public.cfdi_documents(id) on delete cascade,
  due_date date not null,
  reminder_date date not null,
  status text not null default 'pending' check (status in ('pending','sent','dismissed')),
  note text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id,id) on delete cascade,
  unique (cfdi_document_id, reminder_date)
);
create index if not exists collection_reminders_entity_idx on public.collection_reminders(organization_id,legal_entity_id,status,reminder_date);
alter table public.collection_reminders enable row level security;
drop policy if exists collection_reminders_select on public.collection_reminders;
create policy collection_reminders_select on public.collection_reminders for select using (public.is_org_member(organization_id));
grant select on public.collection_reminders to authenticated;

create or replace function public.generar_recordatorios_cobranza(p_run uuid,p_reminder_date date default current_date)
returns int language plpgsql security definer set search_path=public,pg_catalog as $$
declare r public.collection_runs%rowtype; v_count int:=0;
begin
  select * into r from public.collection_runs where id=p_run;
  if not found then raise exception 'Lote no encontrado.'; end if;
  if auth.uid() is null or not coalesce(has_org_role(r.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  insert into public.collection_reminders(organization_id,legal_entity_id,collection_run_id,cfdi_document_id,due_date,reminder_date,created_by)
  select r.organization_id,r.legal_entity_id,r.id,i.cfdi_document_id,
    f.issue_date + coalesce(c.payment_terms_days,30), coalesce(p_reminder_date,current_date), auth.uid()
  from public.collection_run_items i
  join public.cfdi_documents f on f.id=i.cfdi_document_id
  left join public.customers c on c.legal_entity_id=r.legal_entity_id and c.rfc=f.receiver_rfc
  where i.run_id=p_run
  on conflict (cfdi_document_id,reminder_date) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke all on function public.generar_recordatorios_cobranza(uuid,date) from public,anon;
grant execute on function public.generar_recordatorios_cobranza(uuid,date) to authenticated;

create or replace function public.marcar_recordatorio(p_id uuid,p_status text)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare r public.collection_reminders%rowtype;
begin
  select * into r from public.collection_reminders where id=p_id for update;
  if not found then raise exception 'Recordatorio no encontrado.'; end if;
  if auth.uid() is null or not coalesce(has_org_role(r.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  if p_status not in ('pending','sent','dismissed') then raise exception 'Estado inválido.'; end if;
  update public.collection_reminders set status=p_status, sent_at=case when p_status='sent' then now() else sent_at end where id=p_id;
end $$;
revoke all on function public.marcar_recordatorio(uuid,text) from public,anon;
grant execute on function public.marcar_recordatorio(uuid,text) to authenticated;
notify pgrst,'reload schema';


-- ==== 0146_payment_run_approval.sql ====
-- 0146 — Aprobación de payment run con propuesta de póliza

alter table public.supplier_payment_runs drop constraint if exists supplier_payment_runs_status_check;
alter table public.supplier_payment_runs add constraint supplier_payment_runs_status_check check (status in ('draft','approved','exported','cancelled'));
alter table public.supplier_payment_runs add column if not exists proposal_id uuid references public.accounting_proposals(id) on delete set null;
alter table public.supplier_payment_runs add column if not exists approved_by uuid references auth.users(id);
alter table public.supplier_payment_runs add column if not exists approved_at timestamptz;

create or replace function public.approve_supplier_payment_run(p_run uuid,p_payable_account uuid,p_bank_account uuid)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare r public.supplier_payment_runs%rowtype; v_proposal uuid; v_item record; v_lines jsonb; v_total text;
begin
  select * into r from public.supplier_payment_runs where id=p_run for update;
  if not found then raise exception 'Payment run no encontrado.'; end if;
  if auth.uid() is null or not coalesce(has_org_role(r.organization_id,array['owner','admin','accountant']),false) then raise exception 'No autorizado para aprobar pagos.'; end if;
  if r.status<>'draft' then raise exception 'El lote no está en borrador.'; end if;
  if not exists(select 1 from chart_of_accounts where id=p_payable_account and organization_id=r.organization_id and legal_entity_id=r.legal_entity_id and account_type='liability' and is_active) then raise exception 'Cuenta de proveedores inválida.'; end if;
  if not exists(select 1 from chart_of_accounts where id=p_bank_account and organization_id=r.organization_id and legal_entity_id=r.legal_entity_id and account_type='asset' and is_active) then raise exception 'Cuenta de banco/activo inválida.'; end if;
  for v_item in select supplier_payment_id from public.supplier_payment_run_items where run_id=p_run loop
    perform public.transition_supplier_payment(v_item.supplier_payment_id,'approve',null,'Aprobado por payment run');
  end loop;
  v_total := (r.total_cents/100.0)::numeric(19,2)::text;
  v_lines := jsonb_build_array(
    jsonb_build_object('account_id',p_payable_account,'concept','Pago a proveedores · lote '||r.run_number,'debit',v_total,'credit','0.00'),
    jsonb_build_object('account_id',p_bank_account,'concept','Pago a proveedores · lote '||r.run_number,'debit','0.00','credit',v_total)
  );
  v_proposal := public.save_accounting_proposal(r.legal_entity_id,'payment-run:'||r.id::text,r.scheduled_date,'Pago a proveedores · lote '||r.run_number,v_lines);
  update public.supplier_payment_runs set status='approved',proposal_id=v_proposal,approved_by=auth.uid(),approved_at=now() where id=p_run;
  return v_proposal;
end $$;
revoke all on function public.approve_supplier_payment_run(uuid,uuid,uuid) from public,anon;
grant execute on function public.approve_supplier_payment_run(uuid,uuid,uuid) to authenticated;
notify pgrst,'reload schema';


-- ==== 0147_payment_run_execution.sql ====
-- 0147 — Ejecución de payment run contra banco

alter table public.supplier_payment_runs drop constraint if exists supplier_payment_runs_status_check;
alter table public.supplier_payment_runs add constraint supplier_payment_runs_status_check check (status in ('draft','approved','paid','exported','cancelled'));
alter table public.supplier_payment_runs add column if not exists paid_by uuid references auth.users(id);
alter table public.supplier_payment_runs add column if not exists paid_at timestamptz;

create or replace function public.pay_supplier_payment_run(p_run uuid,p_banks jsonb)
returns int language plpgsql security definer set search_path=public,pg_catalog as $$
declare r public.supplier_payment_runs%rowtype; v_item record; v_bank uuid; v_count int:=0;
begin
  select * into r from public.supplier_payment_runs where id=p_run for update;
  if not found then raise exception 'Payment run no encontrado.'; end if;
  if auth.uid() is null or not coalesce(has_org_role(r.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  if r.status<>'approved' then raise exception 'El lote debe estar aprobado para ejecutar pagos.'; end if;
  if p_banks is null or jsonb_typeof(p_banks)<>'object' then raise exception 'Mapa de movimientos bancarios requerido.'; end if;
  for v_item in select supplier_payment_id from public.supplier_payment_run_items where run_id=p_run loop
    v_bank := nullif(p_banks->>v_item.supplier_payment_id::text,'')::uuid;
    if v_bank is null then raise exception 'Falta movimiento bancario para el pago %',v_item.supplier_payment_id; end if;
    perform public.transition_supplier_payment(v_item.supplier_payment_id,'paid',v_bank,null);
    v_count:=v_count+1;
  end loop;
  update public.supplier_payment_runs set status='paid',paid_by=auth.uid(),paid_at=now() where id=p_run;
  return v_count;
end $$;
revoke all on function public.pay_supplier_payment_run(uuid,jsonb) from public,anon;
grant execute on function public.pay_supplier_payment_run(uuid,jsonb) to authenticated;
notify pgrst,'reload schema';


-- ==== 0148_payment_run_requires_posted.sql ====
-- 0148 — La ejecución del lote exige póliza aprobada

create or replace function public.pay_supplier_payment_run(p_run uuid,p_banks jsonb)
returns int language plpgsql security definer set search_path=public,pg_catalog as $$
declare r public.supplier_payment_runs%rowtype; v_item record; v_bank uuid; v_count int:=0; v_status text;
begin
  select * into r from public.supplier_payment_runs where id=p_run for update;
  if not found then raise exception 'Payment run no encontrado.'; end if;
  if auth.uid() is null or not coalesce(has_org_role(r.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  if r.status<>'approved' then raise exception 'El lote debe estar aprobado para ejecutar pagos.'; end if;
  if r.proposal_id is null then raise exception 'El lote no tiene propuesta de póliza.'; end if;
  select status into v_status from public.accounting_proposals where id=r.proposal_id;
  if v_status is distinct from 'posted' then raise exception 'Primero aprueba la póliza del lote en Contabilidad electrónica.'; end if;
  if p_banks is null or jsonb_typeof(p_banks)<>'object' then raise exception 'Mapa de movimientos bancarios requerido.'; end if;
  for v_item in select supplier_payment_id from public.supplier_payment_run_items where run_id=p_run loop
    v_bank := nullif(p_banks->>v_item.supplier_payment_id::text,'')::uuid;
    if v_bank is null then raise exception 'Falta movimiento bancario para el pago %',v_item.supplier_payment_id; end if;
    perform public.transition_supplier_payment(v_item.supplier_payment_id,'paid',v_bank,null);
    v_count:=v_count+1;
  end loop;
  update public.supplier_payment_runs set status='paid',paid_by=auth.uid(),paid_at=now() where id=p_run;
  return v_count;
end $$;
revoke all on function public.pay_supplier_payment_run(uuid,jsonb) from public,anon;
grant execute on function public.pay_supplier_payment_run(uuid,jsonb) to authenticated;
notify pgrst,'reload schema';


-- ==== 0150_provider_bank_accounts.sql ====
-- 0150 — Cuentas bancarias por proveedor

create table if not exists public.provider_bank_accounts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  provider_id uuid not null references public.providers(id) on delete cascade,
  alias text,
  bank_name text,
  clabe text not null check (clabe ~ '^[0-9]{18}$'),
  beneficiary_name text not null,
  currency text not null default 'MXN' check (currency = 'MXN'),
  is_active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id,id) on delete cascade,
  unique (provider_id, clabe)
);
create index if not exists provider_bank_accounts_entity_idx on public.provider_bank_accounts(organization_id,legal_entity_id,provider_id);
alter table public.provider_bank_accounts enable row level security;
drop policy if exists provider_bank_accounts_select on public.provider_bank_accounts;
create policy provider_bank_accounts_select on public.provider_bank_accounts for select using (public.is_org_member(organization_id));
drop policy if exists provider_bank_accounts_write on public.provider_bank_accounts;
create policy provider_bank_accounts_write on public.provider_bank_accounts for all using (public.has_org_role(organization_id,array['owner','admin','accountant','treasury'])) with check (public.has_org_role(organization_id,array['owner','admin','accountant','treasury']));
grant select,insert,update,delete on public.provider_bank_accounts to authenticated;
notify pgrst,'reload schema';


-- ==== 0151_supplier_run_reconciliation.sql ====
-- 0151 — Conciliación formal de payment runs pagados

create table if not exists public.supplier_payment_run_reconciliations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  run_id uuid not null references public.supplier_payment_runs(id) on delete cascade,
  status text not null default 'reconciled' check (status in ('reconciled','reversed')),
  reconciled_at timestamptz not null default now(),
  reconciled_by uuid references auth.users(id),
  reversed_at timestamptz,
  note text,
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id,id) on delete cascade
);
create unique index if not exists supplier_run_recon_active_unique on public.supplier_payment_run_reconciliations(run_id) where status='reconciled';
alter table public.supplier_payment_run_reconciliations enable row level security;
drop policy if exists supplier_run_recon_select on public.supplier_payment_run_reconciliations;
create policy supplier_run_recon_select on public.supplier_payment_run_reconciliations for select using (public.is_org_member(organization_id));
grant select on public.supplier_payment_run_reconciliations to authenticated;

create or replace function public.reconcile_supplier_payment_run(p_run uuid)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare r public.supplier_payment_runs%rowtype; v_id uuid; v_item record;
begin
  select * into r from public.supplier_payment_runs where id=p_run for update;
  if not found then raise exception 'Payment run no encontrado.'; end if;
  if auth.uid() is null or not coalesce(has_org_role(r.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  if r.status<>'paid' then raise exception 'Sólo se concilia un lote pagado.'; end if;
  if exists(select 1 from supplier_payment_run_items i join supplier_payments p on p.id=i.supplier_payment_id where i.run_id=p_run and (p.status<>'paid' or p.bank_transaction_id is null)) then raise exception 'Hay pagos sin banco o sin estado pagado.'; end if;
  if exists(select 1 from supplier_payment_run_reconciliations where run_id=p_run and status='reconciled') then raise exception 'El lote ya está conciliado.'; end if;
  insert into supplier_payment_run_reconciliations(organization_id,legal_entity_id,run_id,reconciled_by) values(r.organization_id,r.legal_entity_id,p_run,auth.uid()) returning id into v_id;
  for v_item in select p.bank_transaction_id from supplier_payment_run_items i join supplier_payments p on p.id=i.supplier_payment_id where i.run_id=p_run loop
    update bank_transactions set status='reconciled' where id=v_item.bank_transaction_id and status in ('pending','matched');
  end loop;
  return v_id;
end $$;
revoke all on function public.reconcile_supplier_payment_run(uuid) from public,anon;
grant execute on function public.reconcile_supplier_payment_run(uuid) to authenticated;

create or replace function public.unreconcile_supplier_payment_run(p_recon uuid)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare c public.supplier_payment_run_reconciliations%rowtype; v_item record;
begin
  select * into c from public.supplier_payment_run_reconciliations where id=p_recon for update;
  if not found then raise exception 'Conciliación no encontrada.'; end if;
  if auth.uid() is null or not coalesce(has_org_role(c.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  if c.status<>'reconciled' then raise exception 'La conciliación ya está deshecha.'; end if;
  update public.supplier_payment_run_reconciliations set status='reversed', reversed_at=now() where id=p_recon;
  for v_item in select p.bank_transaction_id from supplier_payment_run_items i join supplier_payments p on p.id=i.supplier_payment_id where i.run_id=c.run_id loop
    update bank_transactions set status='matched' where id=v_item.bank_transaction_id and status='reconciled';
  end loop;
end $$;
revoke all on function public.unreconcile_supplier_payment_run(uuid) from public,anon;
grant execute on function public.unreconcile_supplier_payment_run(uuid) to authenticated;
notify pgrst,'reload schema';


-- ==== 0152_fix_collection_reminder_due_date.sql ====
-- 0152 — Fix suma de días de crédito en recordatorios

create or replace function public.generar_recordatorios_cobranza(p_run uuid,p_reminder_date date default current_date)
returns int language plpgsql security definer set search_path=public,pg_catalog as $$
declare r public.collection_runs%rowtype; v_count int:=0;
begin
  select * into r from public.collection_runs where id=p_run;
  if not found then raise exception 'Lote no encontrado.'; end if;
  if auth.uid() is null or not coalesce(has_org_role(r.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.'; end if;
  insert into public.collection_reminders(organization_id,legal_entity_id,collection_run_id,cfdi_document_id,due_date,reminder_date,created_by)
  select r.organization_id,r.legal_entity_id,r.id,i.cfdi_document_id,
    (f.issue_date::date + coalesce(c.payment_terms_days,30)), coalesce(p_reminder_date,current_date), auth.uid()
  from public.collection_run_items i
  join public.cfdi_documents f on f.id=i.cfdi_document_id
  left join public.customers c on c.legal_entity_id=r.legal_entity_id and c.rfc=f.receiver_rfc
  where i.run_id=p_run
  on conflict (cfdi_document_id,reminder_date) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke all on function public.generar_recordatorios_cobranza(uuid,date) from public,anon;
grant execute on function public.generar_recordatorios_cobranza(uuid,date) to authenticated;
notify pgrst,'reload schema';

