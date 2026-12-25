-- ============================================================================
-- KONTIA Cloud — Endurecimiento de Planes, Límites, Cobranza SPEI y Cláusula 12
-- Proyecto destino: Supabase pkrxfjuquhfchbwtiqqd
-- Seguro para re-ejecución (idempotente). NO modifica supabase/migrations/.
-- ============================================================================

-- 1. Alinear catálogo de planes SAT / suscripción con Propuesta Económica y Anexo A
alter table if exists public.sat_subscription_plans
  add column if not exists max_users int not null default 2;

insert into public.sat_subscription_plans (
  code,
  display_name,
  base_rfcs,
  max_users,
  bank_limit,
  bank_scope,
  history_rule,
  history_months,
  monthly_price_mxn,
  extra_rfc_price_mxn
) values
  ('starter', 'Contador', 3, 2, 1, 'entity', 'rolling_months', 12, 490, null),
  ('pyme', 'PyME', 5, 3, 3, 'organization', 'previous_year_plus_current', 12, 1499, null),
  ('despacho', 'Despacho', 15, 6, 5, 'entity', 'rolling_months', 24, 990, 79),
  ('enterprise', 'Despacho Pro', 30, 15, null, 'organization', 'rolling_months', 48, 1690, 79)
on conflict (code) do update set
  display_name = excluded.display_name,
  base_rfcs = excluded.base_rfcs,
  max_users = excluded.max_users,
  bank_limit = excluded.bank_limit,
  bank_scope = excluded.bank_scope,
  history_rule = excluded.history_rule,
  history_months = excluded.history_months,
  monthly_price_mxn = excluded.monthly_price_mxn,
  extra_rfc_price_mxn = excluded.extra_rfc_price_mxn;

-- 2. Estado operativo de suscripción en entitlements (Cláusula 12 del Contrato SaaS)
alter table if exists public.sat_download_entitlements
  add column if not exists subscription_status text not null default 'active';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'sat_download_entitlements_subscription_status_check'
      and conrelid = 'public.sat_download_entitlements'::regclass
  ) then
    alter table public.sat_download_entitlements
      add constraint sat_download_entitlements_subscription_status_check
      check (subscription_status in ('active', 'trial', 'past_due', 'suspended', 'cancelled'));
  end if;
end $$;

-- 3. Ventana de descarga y estado completo de capacidades del plan
create or replace function public.sat_download_window(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare
  entitlement public.sat_download_entitlements;
  plan public.sat_subscription_plans;
  today date := (now() at time zone 'America/Mexico_City')::date;
  start_date date;
begin
  if not coalesce(public.is_org_member(p_org), false) then
    raise exception 'Sin acceso a la organización';
  end if;

  select *
    into entitlement
    from public.sat_download_entitlements
   where organization_id = p_org;

  if not found then
    return jsonb_build_object(
      'configured', false,
      'reason', 'El contrato aún no tiene un plan asignado'
    );
  end if;

  if not entitlement.enabled or entitlement.subscription_status in ('suspended', 'cancelled') then
    return jsonb_build_object(
      'configured', false,
      'plan_code', entitlement.plan_code,
      'subscription_status', entitlement.subscription_status,
      'reason', case
        when entitlement.subscription_status = 'cancelled'
          then 'La suscripción fue cancelada. La exportación de datos sigue disponible durante 30 días naturales.'
        else 'El acceso operativo está suspendido por saldo vencido. Regulariza tu pago para reactivar operaciones; la exportación sigue disponible.'
      end
    );
  end if;

  select * into strict plan from public.sat_subscription_plans where code = entitlement.plan_code;

  if plan.history_rule = 'current_year' then
    start_date := make_date(extract(year from today)::int, 1, 1);
  elsif plan.history_rule = 'previous_year_plus_current' then
    start_date := make_date(extract(year from today)::int - 1, 1, 1);
  else
    start_date := (today - make_interval(months => plan.history_months))::date;
  end if;

  return jsonb_build_object(
    'configured', true,
    'plan_code', entitlement.plan_code,
    'plan_name', plan.display_name,
    'date_from', start_date,
    'date_to', today,
    'rfc_limit', plan.base_rfcs + entitlement.extra_rfcs,
    'user_limit', plan.max_users,
    'bank_limit', plan.bank_limit,
    'bank_scope', plan.bank_scope,
    'subscription_status', entitlement.subscription_status
  );
end;
$$;

revoke all on function public.sat_download_window(uuid) from public, anon;
grant execute on function public.sat_download_window(uuid) to authenticated;

-- 4. Enforcement en base de datos para RFCs, cuentas bancarias, usuarios internos y suspensión
create or replace function public.enforce_subscription_capacity()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  entitlement public.sat_download_entitlements;
  plan public.sat_subscription_plans;
  used int;
  exclude_id uuid := coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid);
begin
  if tg_table_name = 'memberships' then
    if coalesce(new.status, 'active') <> 'active' then
      return new;
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.organization_id::text, 0));

  select *
    into entitlement
    from public.sat_download_entitlements
   where organization_id = new.organization_id;

  if not found then
    raise exception 'Asigne el plan contratado antes de dar de alta RFC, bancos o usuarios';
  end if;

  if not entitlement.enabled or entitlement.subscription_status in ('suspended', 'cancelled') then
    raise exception 'La suscripción está suspendida o cancelada; regularice el pago antes de agregar recursos';
  end if;

  select * into strict plan from public.sat_subscription_plans where code = entitlement.plan_code;

  if tg_table_name = 'legal_entities' then
    select count(*)
      into used
      from public.legal_entities
     where organization_id = new.organization_id
       and id <> exclude_id;
    if used >= plan.base_rfcs + entitlement.extra_rfcs then
      raise exception 'Se alcanzó el límite de RFC del contrato (%)', plan.base_rfcs + entitlement.extra_rfcs;
    end if;
  elsif tg_table_name = 'bank_accounts' and plan.bank_limit is not null then
    select count(*)
      into used
      from public.bank_accounts
     where organization_id = new.organization_id
       and id <> exclude_id
       and (plan.bank_scope = 'organization' or legal_entity_id = new.legal_entity_id);
    if used >= plan.bank_limit then
      raise exception 'Se alcanzó el límite de cuentas bancarias del contrato (%)', plan.bank_limit;
    end if;
  elsif tg_table_name = 'memberships' then
    select count(*)
      into used
      from public.memberships
     where organization_id = new.organization_id
       and status = 'active'
       and id <> exclude_id;
    if used >= plan.max_users then
      raise exception 'Se alcanzó el límite de usuarios internos del contrato (%)', plan.max_users;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_subscription_capacity() from public, anon, authenticated;

drop trigger if exists subscription_user_limit on public.memberships;
create trigger subscription_user_limit
  before insert or update of organization_id, status on public.memberships
  for each row execute function public.enforce_subscription_capacity();

-- 5. Persistencia remota de datos bancarios SPEI de KONTIA y vínculo cliente <-> organización
create table if not exists public.admin_billing_settings (
  id text primary key default 'default' check (id = 'default'),
  beneficiario text not null default 'PROTEUS DIGITAL MEDIA, S.A.S.',
  banco text not null default '',
  clabe text not null default '',
  correo_comprobantes text not null default 'omarvieyra@hotmail.com',
  updated_at timestamptz not null default now()
);

alter table if exists public.admin_billing_settings enable row level security;

drop policy if exists admin_billing_settings_all on public.admin_billing_settings;
create policy admin_billing_settings_all
  on public.admin_billing_settings
  for all
  to authenticated
  using (public.admin_es_kontia())
  with check (public.admin_es_kontia());

revoke all on public.admin_billing_settings from public, anon;
grant select, insert, update, delete on public.admin_billing_settings to authenticated;
grant all on public.admin_billing_settings to service_role;

alter table if exists public.admin_clients
  add column if not exists organization_id uuid references public.organizations(id) on delete set null;

create index if not exists admin_clients_org_idx on public.admin_clients(organization_id);

-- 6. Sincronización administrativa de estado operativo / suspensión hacia entitlements del despacho
create or replace function public.admin_sync_subscription_status(
  p_client_id uuid,
  p_subscription_status text,
  p_plan_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_org_id uuid;
  v_plan_code text;
begin
  if not public.admin_es_kontia() then
    raise exception 'No autorizado.';
  end if;

  if p_subscription_status not in ('active', 'trial', 'past_due', 'suspended', 'cancelled') then
    raise exception 'Estado de suscripción inválido: %', p_subscription_status;
  end if;

  select organization_id into v_org_id
  from public.admin_clients
  where id = p_client_id;

  if v_org_id is null then
    return jsonb_build_object(
      'ok', true,
      'synced', false,
      'reason', 'El cliente no tiene organization_id vinculado todavía.'
    );
  end if;

  if p_plan_code is not null then
    v_plan_code := lower(btrim(p_plan_code));
  else
    select coalesce(
      (select plan_code from public.sat_download_entitlements where organization_id = v_org_id),
      'despacho'
    ) into v_plan_code;
  end if;

  insert into public.sat_download_entitlements (
    organization_id,
    plan_code,
    enabled,
    subscription_status,
    updated_at
  ) values (
    v_org_id,
    v_plan_code,
    p_subscription_status not in ('suspended', 'cancelled'),
    p_subscription_status,
    now()
  )
  on conflict (organization_id) do update set
    plan_code = coalesce(p_plan_code, public.sat_download_entitlements.plan_code),
    enabled = (p_subscription_status not in ('suspended', 'cancelled')),
    subscription_status = p_subscription_status,
    updated_at = now();

  return jsonb_build_object(
    'ok', true,
    'synced', true,
    'organization_id', v_org_id,
    'subscription_status', p_subscription_status
  );
end;
$$;

revoke all on function public.admin_sync_subscription_status(uuid, text, text) from public, anon;
grant execute on function public.admin_sync_subscription_status(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
