
-- ==== 0153_module_permissions.sql ====
-- 0153 — Permisos por módulo por membresía

create table if not exists public.membership_module_permissions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  membership_id uuid not null references public.memberships(id) on delete cascade,
  module text not null,
  can_view boolean not null default true,
  can_edit boolean not null default false,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  unique (membership_id, module)
);
create index if not exists membership_module_permissions_org_idx on public.membership_module_permissions(organization_id, membership_id);
alter table public.membership_module_permissions enable row level security;
drop policy if exists membership_module_permissions_select on public.membership_module_permissions;
create policy membership_module_permissions_select on public.membership_module_permissions for select to authenticated using (
  public.has_org_role(organization_id, array['owner','admin'])
  or exists (select 1 from public.memberships m where m.id=membership_id and m.user_id=auth.uid())
);
drop policy if exists membership_module_permissions_write on public.membership_module_permissions;
create policy membership_module_permissions_write on public.membership_module_permissions for all to authenticated using (public.has_org_role(organization_id,array['owner','admin'])) with check (public.has_org_role(organization_id,array['owner','admin']));
grant select,insert,update,delete on public.membership_module_permissions to authenticated;
notify pgrst,'reload schema';


-- ==== 0154_entity_permissions.sql ====
-- 0154 — Permisos por entidad legal

create table if not exists public.membership_entity_permissions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  membership_id uuid not null references public.memberships(id) on delete cascade,
  legal_entity_id uuid not null,
  can_view boolean not null default true,
  can_edit boolean not null default false,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  unique (membership_id, legal_entity_id),
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id,id) on delete cascade
);
create index if not exists membership_entity_permissions_org_idx on public.membership_entity_permissions(organization_id, membership_id);
alter table public.membership_entity_permissions enable row level security;
drop policy if exists membership_entity_permissions_select on public.membership_entity_permissions;
create policy membership_entity_permissions_select on public.membership_entity_permissions for select to authenticated using (
  public.has_org_role(organization_id, array['owner','admin'])
  or exists (select 1 from public.memberships m where m.id=membership_id and m.user_id=auth.uid())
);
drop policy if exists membership_entity_permissions_write on public.membership_entity_permissions;
create policy membership_entity_permissions_write on public.membership_entity_permissions for all to authenticated using (public.has_org_role(organization_id,array['owner','admin'])) with check (public.has_org_role(organization_id,array['owner','admin']));
grant select,insert,update,delete on public.membership_entity_permissions to authenticated;
notify pgrst,'reload schema';


-- ==== 0155_admin_sales_panel.sql ====
-- 0155 — Panel privado de clientes, ventas y cobranza KONTIA

create or replace function public.admin_es_kontia() returns boolean
language sql stable security definer set search_path=public,pg_catalog as $$
  select coalesce(((auth.jwt() -> 'app_metadata' ->> 'kontia_admin')::boolean), false);
$$;

create table if not exists public.admin_plans (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  monthly_price_cents bigint not null check (monthly_price_cents >= 0),
  active boolean not null default true,
  sort_order int not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_clients (
  id uuid primary key default gen_random_uuid(),
  display_name text not null,
  legal_name text,
  rfc text,
  email text,
  phone text,
  notes text,
  status text not null default 'active' check (status in ('active','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_subscriptions (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.admin_clients(id) on delete cascade,
  plan_id uuid references public.admin_plans(id) on delete set null,
  monthly_price_cents bigint not null check (monthly_price_cents >= 0),
  billing_day int not null check (billing_day between 1 and 31),
  start_date date not null default current_date,
  status text not null default 'active' check (status in ('active','paused','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_charges (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.admin_clients(id) on delete cascade,
  subscription_id uuid references public.admin_subscriptions(id) on delete set null,
  plan_id uuid references public.admin_plans(id) on delete set null,
  period date not null,
  concept text not null,
  plan_name text,
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  discount_type text not null default 'none' check (discount_type in ('none','percent','fixed')),
  discount_value numeric(12,2) not null default 0 check (discount_value >= 0),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  total_cents bigint not null check (total_cents >= 0),
  paid_cents bigint not null default 0 check (paid_cents >= 0),
  due_date date not null,
  status text not null default 'pending' check (status in ('pending','partial','paid','overdue','cancelled')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (subscription_id, period)
);
create index if not exists admin_charges_due_idx on public.admin_charges(due_date,status);
create index if not exists admin_charges_client_idx on public.admin_charges(client_id);

create table if not exists public.admin_payments (
  id uuid primary key default gen_random_uuid(),
  charge_id uuid not null references public.admin_charges(id) on delete cascade,
  amount_cents bigint not null check (amount_cents > 0),
  payment_date date not null default current_date,
  method text not null default 'transfer' check (method in ('transfer','cash','card','other')),
  reference text,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now()
);

alter table public.admin_plans enable row level security;
alter table public.admin_clients enable row level security;
alter table public.admin_subscriptions enable row level security;
alter table public.admin_charges enable row level security;
alter table public.admin_payments enable row level security;

drop policy if exists admin_plans_all on public.admin_plans;
create policy admin_plans_all on public.admin_plans for all to authenticated using (public.admin_es_kontia()) with check (public.admin_es_kontia());
drop policy if exists admin_clients_all on public.admin_clients;
create policy admin_clients_all on public.admin_clients for all to authenticated using (public.admin_es_kontia()) with check (public.admin_es_kontia());
drop policy if exists admin_subscriptions_all on public.admin_subscriptions;
create policy admin_subscriptions_all on public.admin_subscriptions for all to authenticated using (public.admin_es_kontia()) with check (public.admin_es_kontia());
drop policy if exists admin_charges_all on public.admin_charges;
create policy admin_charges_all on public.admin_charges for all to authenticated using (public.admin_es_kontia()) with check (public.admin_es_kontia());
drop policy if exists admin_payments_all on public.admin_payments;
create policy admin_payments_all on public.admin_payments for all to authenticated using (public.admin_es_kontia()) with check (public.admin_es_kontia());

grant select,insert,update,delete on public.admin_plans, public.admin_clients, public.admin_subscriptions, public.admin_charges, public.admin_payments to authenticated;

create or replace function public.admin_recalc_charge(p_charge uuid) returns void
language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_paid bigint; v_total bigint; v_due date; v_status text;
begin
  select coalesce(sum(amount_cents),0) into v_paid from public.admin_payments where charge_id=p_charge;
  select total_cents, due_date, status into v_total, v_due, v_status from public.admin_charges where id=p_charge for update;
  if not found or v_status='cancelled' then return; end if;
  update public.admin_charges
     set paid_cents=v_paid,
         status=case when v_paid>=v_total then 'paid' when v_paid>0 then 'partial' when v_due < current_date then 'overdue' else 'pending' end,
         updated_at=now()
   where id=p_charge;
end $$;

create or replace function public.admin_payments_after() returns trigger
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
  perform public.admin_recalc_charge(coalesce(new.charge_id, old.charge_id));
  return coalesce(new, old);
end $$;
drop trigger if exists admin_payments_recalc on public.admin_payments;
create trigger admin_payments_recalc after insert or update or delete on public.admin_payments for each row execute function public.admin_payments_after();

create or replace function public.admin_refresh_charge_statuses() returns int
language plpgsql security definer set search_path=public,pg_catalog as $$
declare n int;
begin
  if not public.admin_es_kontia() then raise exception 'No autorizado.'; end if;
  update public.admin_charges set
    paid_cents=coalesce((select sum(p.amount_cents) from public.admin_payments p where p.charge_id=admin_charges.id),0),
    status=case
      when status='cancelled' then 'cancelled'
      when coalesce((select sum(p.amount_cents) from public.admin_payments p where p.charge_id=admin_charges.id),0)>=total_cents then 'paid'
      when coalesce((select sum(p.amount_cents) from public.admin_payments p where p.charge_id=admin_charges.id),0)>0 then 'partial'
      when due_date < current_date then 'overdue'
      else 'pending' end,
    updated_at=now()
  where true;
  get diagnostics n=row_count;
  return n;
end $$;

create or replace function public.admin_generate_charges(p_period date default null) returns int
language plpgsql security definer set search_path=public,pg_catalog as $$
declare
  v_period date := date_trunc('month', coalesce(p_period,current_date))::date;
  v_due date;
  s record;
  p record;
  v_count int:=0;
begin
  if not public.admin_es_kontia() then raise exception 'No autorizado.'; end if;
  for s in
    select * from public.admin_subscriptions
    where status='active' and start_date <= (v_period + interval '1 month - 1 day')::date
  loop
    select * into p from public.admin_plans where id=s.plan_id;
    v_due := v_period + (least(s.billing_day, extract(day from (v_period + interval '1 month - 1 day'))::int) - 1);
    insert into public.admin_charges(client_id,subscription_id,plan_id,period,concept,plan_name,subtotal_cents,discount_type,discount_value,discount_cents,total_cents,due_date,status)
    values (s.client_id,s.id,s.plan_id,v_period,coalesce(p.name,'Mensualidad'),p.name,s.monthly_price_cents,'none',0,0,s.monthly_price_cents,v_due,case when v_due < current_date then 'overdue' else 'pending' end)
    on conflict (subscription_id, period) do nothing;
    if found then v_count:=v_count+1; end if;
  end loop;
  perform public.admin_refresh_charge_statuses();
  return v_count;
end $$;

revoke all on function public.admin_recalc_charge(uuid), public.admin_refresh_charge_statuses(), public.admin_generate_charges(date) from public,anon;
grant execute on function public.admin_refresh_charge_statuses(), public.admin_generate_charges(date) to authenticated;
notify pgrst,'reload schema';


-- ==== 0156_admin_sales_cron.sql ====
-- 0156 — Cron del panel de ventas

create extension if not exists pg_cron;

create or replace function public.admin_refresh_charge_statuses() returns int
language plpgsql security definer set search_path=public,pg_catalog as $$
declare n int;
begin
  if not public.admin_es_kontia() and session_user not in ('postgres','supabase_admin') then raise exception 'No autorizado.'; end if;
  update public.admin_charges set
    paid_cents=coalesce((select sum(p.amount_cents) from public.admin_payments p where p.charge_id=admin_charges.id),0),
    status=case
      when status='cancelled' then 'cancelled'
      when coalesce((select sum(p.amount_cents) from public.admin_payments p where p.charge_id=admin_charges.id),0)>=total_cents then 'paid'
      when coalesce((select sum(p.amount_cents) from public.admin_payments p where p.charge_id=admin_charges.id),0)>0 then 'partial'
      when due_date < current_date then 'overdue'
      else 'pending' end,
    updated_at=now()
  where true;
  get diagnostics n=row_count;
  return n;
end $$;

create or replace function public.admin_generate_charges(p_period date default null) returns int
language plpgsql security definer set search_path=public,pg_catalog as $$
declare
  v_period date := date_trunc('month', coalesce(p_period,current_date))::date;
  v_due date;
  s record;
  p record;
  v_count int:=0;
begin
  if not public.admin_es_kontia() and session_user not in ('postgres','supabase_admin') then raise exception 'No autorizado.'; end if;
  for s in
    select * from public.admin_subscriptions
    where status='active' and start_date <= (v_period + interval '1 month - 1 day')::date
  loop
    select * into p from public.admin_plans where id=s.plan_id;
    v_due := v_period + (least(s.billing_day, extract(day from (v_period + interval '1 month - 1 day'))::int) - 1);
    insert into public.admin_charges(client_id,subscription_id,plan_id,period,concept,plan_name,subtotal_cents,discount_type,discount_value,discount_cents,total_cents,due_date,status)
    values (s.client_id,s.id,s.plan_id,v_period,coalesce(p.name,'Mensualidad'),p.name,s.monthly_price_cents,'none',0,0,s.monthly_price_cents,v_due,case when v_due < current_date then 'overdue' else 'pending' end)
    on conflict (subscription_id, period) do nothing;
    if found then v_count:=v_count+1; end if;
  end loop;
  perform public.admin_refresh_charge_statuses();
  return v_count;
end $$;

revoke all on function public.admin_refresh_charge_statuses(), public.admin_generate_charges(date) from public,anon;
grant execute on function public.admin_refresh_charge_statuses(), public.admin_generate_charges(date) to authenticated;
select cron.unschedule('kontia-admin-ventas-daily') where exists (select 1 from cron.job where jobname='kontia-admin-ventas-daily');
select cron.schedule('kontia-admin-ventas-daily','15 7 * * *', $$select public.admin_generate_charges(); select public.admin_refresh_charge_statuses();$$);
notify pgrst,'reload schema';


-- ==== 0157_admin_subscription_discounts.sql ====
-- 0157 — Descuentos en suscripciones recurrentes

alter table public.admin_subscriptions add column if not exists discount_type text not null default 'none' check (discount_type in ('none','percent','fixed'));
alter table public.admin_subscriptions add column if not exists discount_value numeric(12,2) not null default 0 check (discount_value >= 0);

create or replace function public.admin_generate_charges(p_period date default null) returns int
language plpgsql security definer set search_path=public,pg_catalog as $$
declare
  v_period date := date_trunc('month', coalesce(p_period,current_date))::date;
  v_due date; v_discount bigint; s record; p record; v_count int:=0;
begin
  if not public.admin_es_kontia() and session_user not in ('postgres','supabase_admin') then raise exception 'No autorizado.'; end if;
  for s in select * from public.admin_subscriptions where status='active' and start_date <= (v_period + interval '1 month - 1 day')::date loop
    select * into p from public.admin_plans where id=s.plan_id;
    v_due := v_period + (least(s.billing_day, extract(day from (v_period + interval '1 month - 1 day'))::int) - 1);
    v_discount := case
      when s.discount_type='percent' then round(s.monthly_price_cents * least(100,greatest(0,s.discount_value)) / 100)
      when s.discount_type='fixed' then least(s.monthly_price_cents, greatest(0,round(s.discount_value)))
      else 0 end;
    insert into public.admin_charges(client_id,subscription_id,plan_id,period,concept,plan_name,subtotal_cents,discount_type,discount_value,discount_cents,total_cents,due_date,status)
    values (s.client_id,s.id,s.plan_id,v_period,coalesce(p.name,'Mensualidad'),p.name,s.monthly_price_cents,s.discount_type,s.discount_value,v_discount,s.monthly_price_cents-v_discount,v_due,case when v_due < current_date then 'overdue' else 'pending' end)
    on conflict (subscription_id, period) do nothing;
    if found then v_count:=v_count+1; end if;
  end loop;
  perform public.admin_refresh_charge_statuses();
  return v_count;
end $$;

revoke all on function public.admin_generate_charges(date) from public,anon;
grant execute on function public.admin_generate_charges(date) to authenticated;
notify pgrst,'reload schema';


-- ==== 0158_api_keys.sql ====
-- 0158 — API pública v1: llaves por organización y auditoría de uso
--
-- `api_keys`: una llave resuelve a EXACTAMENTE una organization_id. Solo se
-- guarda el hash SHA-256 hex de la llave (`key_hash`) y su prefijo
-- (`key_prefix`, primeros 12 caracteres, p. ej. `kontia_live_a1b2`) para
-- mostrarla. El texto plano de la llave nunca se guarda en BD ni en el repo.
-- `api_key_usage`: registro append-only de cada llamada con llave (endpoint,
-- method, status, duration_ms, ip, user_agent). NO es la cadena
-- `audit_events`: la RPC `append_audit_event` exige `auth.uid()` (sesión de
-- usuario) y rechaza service_role, así que el uso de llaves API se audita
-- aquí, fuera de esa cadena. Ver docs/API-PUBLICA.md.
--
-- RLS activado SIN políticas para authenticated (denegación por defecto,
-- mismo patrón que las tablas de monitoreo 0142): solo service_role accede,
-- vía REST desde `api/v1/_lib/`.

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  key_prefix text not null,
  key_hash text not null unique,
  scopes text[] not null default '{}',
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists api_keys_hash_idx on public.api_keys(key_hash);
create index if not exists api_keys_org_idx on public.api_keys(organization_id);

create table if not exists public.api_key_usage (
  id uuid primary key default gen_random_uuid(),
  key_id uuid not null references public.api_keys(id) on delete cascade,
  endpoint text not null,
  method text not null default 'GET',
  status int not null,
  duration_ms int,
  ip text,
  user_agent text,
  created_at timestamptz not null default now()
);
create index if not exists api_key_usage_key_time_idx on public.api_key_usage(key_id, created_at desc);

alter table public.api_keys enable row level security;
alter table public.api_key_usage enable row level security;

-- La tabla de uso es append-only: ni siquiera service_role la actualiza o
-- borra por accidente desde un cliente con sesión.
revoke update, delete on public.api_key_usage from authenticated, anon;

create or replace function public.api_key_usage_immutable()
returns trigger language plpgsql as $$
begin
  raise exception 'api_key_usage es append-only.';
end $$;

drop trigger if exists api_key_usage_immutable on public.api_key_usage;
create trigger api_key_usage_immutable
  before update or delete on public.api_key_usage
  for each row execute function public.api_key_usage_immutable();

notify pgrst, 'reload schema';


-- ==== 0159_imss.sql ====
-- 0159 — Módulo IMSS v1: rastreo y cálculo de cuotas (sin presentar al IMSS)
--
-- KONTIA no timbra CFDI (ADR-001) y no presenta nada al IMSS ni al INFONAVIT:
-- todo es rastreo, cálculo y archivos para carga manual en IDSE/SUA/SIPARE.
-- Toda propuesta contable nace en borrador y requiere aprobación humana
-- (RPC existente approve_accounting_proposal); el trigger imss_proposal_posted
-- sólo marca el cálculo como contabilizado cuando la propuesta ya está posteada.
--
-- Valores 2026 verificados (LSS, INEGI/DOF, INFONAVIT): UMA $117.31
-- (1 feb 2026–31 ene 2027), UMA 2025 $113.14 (enero 2026), SM $315.04,
-- ZLFN $440.87, UMI $100.81, recargo de mora 2.07 % mensual (parámetro
-- configurable; el cálculo de mora NO se codifica en v1).
-- La tabla CEAV sólo trae 2026 verificado: los años 2023–2025 y 2027–2030 de
-- la reforma DOF 16-dic-2020 deben capturarse antes de calcular otro año.
-- RLS: lectura is_org_member, escritura has_org_role(owner,admin,accountant,
-- treasury), mismo patrón que 0050. imss_parametros es global (sin
-- organization_id): lectura para authenticated, sin políticas de escritura.

-- ---------------------------------------------------------------------------
-- Parámetros globales por ejercicio
-- ---------------------------------------------------------------------------
create table if not exists public.imss_parametros (
  id uuid primary key default gen_random_uuid(),
  ejercicio int not null,
  vigencia_desde date not null,
  vigencia_hasta date not null,
  uma_diaria numeric(10,2) not null check (uma_diaria > 0),
  uma_2025_diaria numeric(10,2) check (uma_2025_diaria is null or uma_2025_diaria > 0),
  sm_general numeric(10,2) not null check (sm_general > 0),
  sm_zlfn numeric(10,2) not null check (sm_zlfn > 0),
  umi numeric(10,2) not null check (umi > 0),
  tasa_recargo_mensual numeric(6,4) not null default 0.0207 check (tasa_recargo_mensual >= 0),
  ceav_tabla jsonb not null default '{}'::jsonb,
  primas_rt_medias jsonb not null default '{}'::jsonb,
  factor_integracion jsonb not null default '{}'::jsonb,
  constraint imss_parametros_ejercicio_unique unique (ejercicio)
);
alter table public.imss_parametros enable row level security;
drop policy if exists imss_parametros_select on public.imss_parametros;
create policy imss_parametros_select on public.imss_parametros for select to authenticated using (true);

insert into public.imss_parametros (
  ejercicio, vigencia_desde, vigencia_hasta, uma_diaria, uma_2025_diaria,
  sm_general, sm_zlfn, umi, tasa_recargo_mensual, ceav_tabla, primas_rt_medias,
  factor_integracion
) values (
  2026, '2026-02-01', '2027-01-31', 117.31, 113.14,
  315.04, 440.87, 100.81, 0.0207,
  '{"2026": [3.150, 3.676, 4.851, 5.556, 6.026, 6.361, 6.613, 7.513]}'::jsonb,
  '{"I": 0.54355, "II": 1.13065, "III": 2.59840, "IV": 4.65325, "V": 7.58875}'::jsonb,
  '{"1": 12, "2": 14, "3": 16, "4": 18, "5": 20, "6_10": 22, "11_15": 24, "16_20": 26, "21_25": 28}'::jsonb
)
on conflict (ejercicio) do nothing;

-- ---------------------------------------------------------------------------
-- Registro patronal por entidad
-- ---------------------------------------------------------------------------
create table if not exists public.imss_registros_patronales (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  clase_riesgo text not null check (clase_riesgo in ('I','II','III','IV','V')),
  prima_rt numeric(8,5) not null check (prima_rt >= 0.005 and prima_rt <= 0.15),
  factor_prima numeric(3,1) not null default 2.3 check (factor_prima in (2.2, 2.3)),
  acreditacion_stps boolean not null default false,
  fecha_vigencia_desde date,
  fecha_vigencia_hasta date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint imss_registros_patronales_entidad_unique unique (legal_entity_id)
);

-- ---------------------------------------------------------------------------
-- Trabajadores IMSS por entidad
-- ---------------------------------------------------------------------------
create table if not exists public.imss_trabajadores (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  employee_id uuid references public.hr_employees(id) on delete set null,
  nss text not null check (nss ~ '^[0-9]{11}$'),
  curp text,
  rfc text,
  nombre text not null,
  salario_diario numeric(10,2) not null check (salario_diario > 0),
  fecha_ingreso date not null,
  fecha_baja date,
  dias_vacaciones int not null default 12 check (dias_vacaciones >= 0),
  promedio_variables_diario numeric(10,2) not null default 0 check (promedio_variables_diario >= 0),
  factor_integracion numeric(6,4) not null,
  sbc numeric(10,2) not null,
  sbc_tope_aplicado boolean not null default false,
  activo boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint imss_trabajadores_nss_unique unique (legal_entity_id, nss),
  constraint imss_trabajadores_baja_despues_ingreso check (fecha_baja is null or fecha_baja >= fecha_ingreso)
);
create index if not exists imss_trabajadores_entidad_idx on public.imss_trabajadores(legal_entity_id, activo);

-- ---------------------------------------------------------------------------
-- Créditos INFONAVIT por trabajador (un solo crédito activo por trabajador)
-- ---------------------------------------------------------------------------
create table if not exists public.imss_creditos_infonavit (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  trabajador_id uuid not null references public.imss_trabajadores(id) on delete cascade,
  modalidad text not null check (modalidad in ('porcentaje','cuota_fija','factor_vsm')),
  valor numeric(12,4) not null check (valor >= 0),
  seguro_danos numeric(10,2) not null default 0 check (seguro_danos >= 0),
  fecha_inicio date not null,
  activo boolean not null default true,
  aviso_ref text,
  created_at timestamptz not null default now()
);
create unique index if not exists imss_creditos_activo_unique
  on public.imss_creditos_infonavit(trabajador_id) where activo;

-- ---------------------------------------------------------------------------
-- Cálculo mensual (cuotas EyM/RT/IV/guarderías) + detalle por trabajador
-- ---------------------------------------------------------------------------
create table if not exists public.imss_calculo_mensual (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  periodo date not null check (extract(day from periodo) = 1),
  dias_mes int not null check (dias_mes between 28 and 31),
  status text not null default 'borrador' check (status in ('borrador','aprobado','contabilizado')),
  cuota_fija numeric(14,2) not null default 0,
  excedente_pat numeric(14,2) not null default 0,
  excedente_obr numeric(14,2) not null default 0,
  prest_dinero_pat numeric(14,2) not null default 0,
  prest_dinero_obr numeric(14,2) not null default 0,
  gastos_med_pat numeric(14,2) not null default 0,
  gastos_med_obr numeric(14,2) not null default 0,
  rt_pat numeric(14,2) not null default 0,
  iv_pat numeric(14,2) not null default 0,
  iv_obr numeric(14,2) not null default 0,
  guarderias_pat numeric(14,2) not null default 0,
  total_patron numeric(14,2) not null default 0,
  total_obrero numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0,
  obligation_id uuid references public.tax_obligations(id) on delete set null,
  proposal_id uuid references public.accounting_proposals(id) on delete set null,
  journal_entry_id uuid,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  constraint imss_calculo_mensual_periodo_unique unique (legal_entity_id, periodo)
);
create index if not exists imss_calculo_mensual_entidad_idx on public.imss_calculo_mensual(legal_entity_id, periodo desc);

create table if not exists public.imss_calculo_mensual_detalle (
  id uuid primary key default gen_random_uuid(),
  calculo_id uuid not null references public.imss_calculo_mensual(id) on delete cascade,
  trabajador_id uuid not null references public.imss_trabajadores(id),
  nss text not null,
  sbc numeric(10,2) not null,
  dias_cotizados int not null check (dias_cotizados >= 0),
  cuota_fija numeric(14,2) not null default 0,
  excedente_pat numeric(14,2) not null default 0,
  excedente_obr numeric(14,2) not null default 0,
  prest_dinero_pat numeric(14,2) not null default 0,
  prest_dinero_obr numeric(14,2) not null default 0,
  gastos_med_pat numeric(14,2) not null default 0,
  gastos_med_obr numeric(14,2) not null default 0,
  rt_pat numeric(14,2) not null default 0,
  iv_pat numeric(14,2) not null default 0,
  iv_obr numeric(14,2) not null default 0,
  guarderias_pat numeric(14,2) not null default 0,
  total_patron numeric(14,2) not null default 0,
  total_obrero numeric(14,2) not null default 0,
  constraint imss_calculo_mensual_detalle_unique unique (calculo_id, trabajador_id)
);
create index if not exists imss_calculo_mensual_detalle_calculo_idx on public.imss_calculo_mensual_detalle(calculo_id);

-- ---------------------------------------------------------------------------
-- Cálculo bimestral (RCV + INFONAVIT) + detalle por trabajador
-- ---------------------------------------------------------------------------
create table if not exists public.imss_calculo_bimestral (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  bimestre int not null check (bimestre between 1 and 6),
  anio int not null check (anio between 2000 and 2200),
  status text not null default 'borrador' check (status in ('borrador','aprobado','contabilizado')),
  retiro_pat numeric(14,2) not null default 0,
  ceav_pat numeric(14,2) not null default 0,
  ceav_obr numeric(14,2) not null default 0,
  aportacion_infonavit numeric(14,2) not null default 0,
  amortizaciones numeric(14,2) not null default 0,
  seguro_danos numeric(14,2) not null default 0,
  total_patron numeric(14,2) not null default 0,
  total_obrero numeric(14,2) not null default 0,
  total numeric(14,2) not null default 0,
  obligation_id uuid references public.tax_obligations(id) on delete set null,
  proposal_id uuid references public.accounting_proposals(id) on delete set null,
  journal_entry_id uuid,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  constraint imss_calculo_bimestral_periodo_unique unique (legal_entity_id, anio, bimestre)
);
create index if not exists imss_calculo_bimestral_entidad_idx on public.imss_calculo_bimestral(legal_entity_id, anio desc, bimestre desc);

create table if not exists public.imss_calculo_bimestral_detalle (
  id uuid primary key default gen_random_uuid(),
  calculo_id uuid not null references public.imss_calculo_bimestral(id) on delete cascade,
  trabajador_id uuid not null references public.imss_trabajadores(id),
  nss text not null,
  sbc numeric(10,2) not null,
  dias_cotizados int not null check (dias_cotizados >= 0),
  retiro_pat numeric(14,2) not null default 0,
  ceav_pat numeric(14,2) not null default 0,
  ceav_obr numeric(14,2) not null default 0,
  aportacion_infonavit numeric(14,2) not null default 0,
  amortizacion numeric(14,2) not null default 0,
  seguro_danos numeric(14,2) not null default 0,
  total_patron numeric(14,2) not null default 0,
  total_obrero numeric(14,2) not null default 0,
  constraint imss_calculo_bimestral_detalle_unique unique (calculo_id, trabajador_id)
);
create index if not exists imss_calculo_bimestral_detalle_calculo_idx on public.imss_calculo_bimestral_detalle(calculo_id);

-- ---------------------------------------------------------------------------
-- Emisiones EMA/EBA importadas + detalle (varios renglones por NSS: se suman)
-- ---------------------------------------------------------------------------
create table if not exists public.imss_emisiones (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  tipo text not null check (tipo in ('EMA','EBA')),
  periodo date not null check (extract(day from periodo) = 1),
  bimestre int check (bimestre is null or (bimestre between 1 and 6)),
  archivo_nombre text not null,
  archivo_hash text not null,
  mapeo_columnas jsonb not null default '{}'::jsonb,
  estado text not null default 'importada' check (estado in ('importada','conciliada')),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  constraint imss_emisiones_archivo_unique unique (legal_entity_id, archivo_hash)
);
create index if not exists imss_emisiones_entidad_idx on public.imss_emisiones(legal_entity_id, tipo, periodo desc);

create table if not exists public.imss_emision_detalle (
  id uuid primary key default gen_random_uuid(),
  emision_id uuid not null references public.imss_emisiones(id) on delete cascade,
  nss text not null,
  nombre text,
  dias_cotizados int not null check (dias_cotizados >= 0),
  salario_diario numeric(10,2) not null default 0,
  montos jsonb not null default '{}'::jsonb,
  total_patron numeric(14,2) not null default 0,
  total_obrero numeric(14,2) not null default 0
);
create index if not exists imss_emision_detalle_emision_idx on public.imss_emision_detalle(emision_id);

-- ---------------------------------------------------------------------------
-- Confronta cálculo vs emisión (por NSS y concepto)
-- ---------------------------------------------------------------------------
create table if not exists public.imss_confronta_diferencias (
  id uuid primary key default gen_random_uuid(),
  emision_id uuid not null references public.imss_emisiones(id) on delete cascade,
  calculo_tipo text not null check (calculo_tipo in ('mensual','bimestral')),
  calculo_id uuid not null,
  nss text not null,
  concepto text not null,
  monto_calculado numeric(14,2) not null default 0,
  monto_emision numeric(14,2) not null default 0,
  diferencia numeric(14,2) not null default 0,
  estado text not null default 'diferencia' check (estado in ('coincide','diferencia'))
);
create index if not exists imss_confronta_emision_idx on public.imss_confronta_diferencias(emision_id, calculo_tipo, calculo_id);

-- ---------------------------------------------------------------------------
-- Conciliación formal del pago de un cálculo contra el banco
-- ---------------------------------------------------------------------------
create table if not exists public.imss_pago_conciliaciones (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  calculo_tipo text not null check (calculo_tipo in ('mensual','bimestral')),
  calculo_id uuid not null,
  bank_transaction_id uuid not null references public.bank_transactions(id),
  status text not null default 'reconciled' check (status in ('reconciled','reversed')),
  reconciled_at timestamptz not null default now(),
  reconciled_by uuid references auth.users(id),
  reversed_at timestamptz,
  note text
);
-- Único ACTIVO por cálculo y por movimiento: una conciliación revertida no
-- bloquea volver a conciliar el mismo cálculo o el mismo movimiento.
create unique index if not exists imss_pago_conc_calculo_activo_unique
  on public.imss_pago_conciliaciones(calculo_tipo, calculo_id) where status = 'reconciled';
create unique index if not exists imss_pago_conc_banco_activo_unique
  on public.imss_pago_conciliaciones(bank_transaction_id) where status = 'reconciled';

-- ---------------------------------------------------------------------------
-- RLS (patrón 0050): lectura miembros; escritura owner/admin/accountant/treasury.
-- Los GRANTs los cubre 0002 (select/insert/update/delete a authenticated).
--
-- OJO: las tablas de detalle NO tienen organization_id. Aplicarles la política
-- genérica `is_org_member(organization_id)` aborta la migración con
-- «column organization_id does not exist», porque PostgreSQL valida la
-- expresión al crear la política. Por eso se separan en dos bloques: las
-- tablas raíz se protegen por su organization_id y las hijas por su padre.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'imss_registros_patronales','imss_trabajadores','imss_creditos_infonavit',
    'imss_calculo_mensual','imss_calculo_bimestral',
    'imss_emisiones','imss_pago_conciliaciones'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (public.is_org_member(organization_id))',
      t || '_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))',
      t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format(
      'create policy %I on public.%I for update to authenticated using (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury''])) with check (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))',
      t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format(
      'create policy %I on public.%I for delete to authenticated using (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))',
      t || '_delete', t);
  end loop;
end $$;

-- Tablas hijas: se autorizan a través de la entidad del cálculo/emisión padre.
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('imss_calculo_mensual_detalle', 'imss_calculo_mensual', 'calculo_id'),
      ('imss_calculo_bimestral_detalle', 'imss_calculo_bimestral', 'calculo_id'),
      ('imss_emision_detalle', 'imss_emisiones', 'emision_id'),
      ('imss_confronta_diferencias', 'imss_emisiones', 'emision_id')
    ) as v(child, parent, fk)
  loop
    execute format('alter table public.%I enable row level security', r.child);

    execute format('drop policy if exists %I on public.%I', r.child || '_select', r.child);
    execute format(
      'create policy %I on public.%I for select to authenticated using (exists (select 1 from public.%I p where p.id = %I and public.is_org_member(p.organization_id)))',
      r.child || '_select', r.child, r.parent, r.fk);

    execute format('drop policy if exists %I on public.%I', r.child || '_insert', r.child);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (exists (select 1 from public.%I p where p.id = %I and public.has_org_role(p.organization_id, array[''owner'',''admin'',''accountant'',''treasury''])))',
      r.child || '_insert', r.child, r.parent, r.fk);

    execute format('drop policy if exists %I on public.%I', r.child || '_update', r.child);
    execute format(
      'create policy %I on public.%I for update to authenticated using (exists (select 1 from public.%I p where p.id = %I and public.has_org_role(p.organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))) with check (exists (select 1 from public.%I p where p.id = %I and public.has_org_role(p.organization_id, array[''owner'',''admin'',''accountant'',''treasury''])))',
      r.child || '_update', r.child, r.parent, r.fk, r.parent, r.fk);

    execute format('drop policy if exists %I on public.%I', r.child || '_delete', r.child);
    execute format(
      'create policy %I on public.%I for delete to authenticated using (exists (select 1 from public.%I p where p.id = %I and public.has_org_role(p.organization_id, array[''owner'',''admin'',''accountant'',''treasury''])))',
      r.child || '_delete', r.child, r.parent, r.fk);
  end loop;
end $$;

-- updated_at en registros patronales y trabajadores.
create or replace function public.imss_touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists imss_registros_patronales_touch on public.imss_registros_patronales;
create trigger imss_registros_patronales_touch
  before update on public.imss_registros_patronales
  for each row execute function public.imss_touch_updated_at();
drop trigger if exists imss_trabajadores_touch on public.imss_trabajadores;
create trigger imss_trabajadores_touch
  before update on public.imss_trabajadores
  for each row execute function public.imss_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Conciliación formal de pago (patrón 0151): importe EXACTO, tolerancia 0.
-- ---------------------------------------------------------------------------
create or replace function public.reconcile_imss_pago(p_calculo_tipo text, p_calculo_id uuid, p_bank_transaction uuid)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_org uuid; v_ent uuid; v_total numeric; v_status text; v_banco record; v_id uuid;
begin
  if p_calculo_tipo not in ('mensual','bimestral') then raise exception 'Tipo de cálculo inválido: %.', p_calculo_tipo; end if;
  if p_calculo_tipo = 'mensual' then
    select organization_id, legal_entity_id, total, status into v_org, v_ent, v_total, v_status
      from public.imss_calculo_mensual where id = p_calculo_id for update;
  else
    select organization_id, legal_entity_id, total, status into v_org, v_ent, v_total, v_status
      from public.imss_calculo_bimestral where id = p_calculo_id for update;
  end if;
  if not found then raise exception 'Cálculo IMSS no encontrado.'; end if;
  if auth.uid() is null or not coalesce(public.has_org_role(v_org, array['owner','admin','accountant','treasury']), false) then
    raise exception 'No autorizado.';
  end if;
  if v_status not in ('aprobado','contabilizado') then raise exception 'Sólo se concilia un cálculo aprobado o contabilizado.'; end if;
  if exists(select 1 from public.imss_pago_conciliaciones where calculo_tipo = p_calculo_tipo and calculo_id = p_calculo_id and status = 'reconciled') then
    raise exception 'El cálculo ya está conciliado.';
  end if;
  select * into v_banco from public.bank_transactions where id = p_bank_transaction for update;
  if not found then raise exception 'Movimiento bancario no encontrado.'; end if;
  if v_banco.organization_id <> v_org or v_banco.legal_entity_id <> v_ent then
    raise exception 'El movimiento bancario es de otra entidad.';
  end if;
  if v_banco.transaction_type <> 'debit' then raise exception 'El pago al IMSS requiere un cargo (debit) en el banco.'; end if;
  if v_banco.amount <> v_total then
    raise exception 'El importe del movimiento (%) no coincide exactamente con el total del cálculo (%).', v_banco.amount, v_total;
  end if;
  if v_banco.status not in ('pending','matched') then raise exception 'El movimiento bancario ya está conciliado o no está disponible.'; end if;
  if exists(select 1 from public.imss_pago_conciliaciones where bank_transaction_id = p_bank_transaction and status = 'reconciled') then
    raise exception 'El movimiento bancario ya concilia otro cálculo.';
  end if;
  insert into public.imss_pago_conciliaciones(organization_id, legal_entity_id, calculo_tipo, calculo_id, bank_transaction_id, reconciled_by)
    values (v_org, v_ent, p_calculo_tipo, p_calculo_id, p_bank_transaction, auth.uid())
    returning id into v_id;
  update public.bank_transactions set status = 'reconciled' where id = p_bank_transaction;
  return v_id;
end;
$$;
revoke all on function public.reconcile_imss_pago(text, uuid, uuid) from public, anon;
grant execute on function public.reconcile_imss_pago(text, uuid, uuid) to authenticated;

create or replace function public.unreconcile_imss_pago(p_recon uuid)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare c public.imss_pago_conciliaciones%rowtype;
begin
  select * into c from public.imss_pago_conciliaciones where id = p_recon for update;
  if not found then raise exception 'Conciliación no encontrada.'; end if;
  if auth.uid() is null or not coalesce(public.has_org_role(c.organization_id, array['owner','admin','accountant','treasury']), false) then
    raise exception 'No autorizado.';
  end if;
  if c.status <> 'reconciled' then raise exception 'La conciliación ya está deshecha.'; end if;
  update public.imss_pago_conciliaciones set status = 'reversed', reversed_at = now() where id = p_recon;
  update public.bank_transactions set status = 'matched' where id = c.bank_transaction_id and status = 'reconciled';
end;
$$;
revoke all on function public.unreconcile_imss_pago(uuid) from public, anon;
grant execute on function public.unreconcile_imss_pago(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Trigger al postear una propuesta IMSS (patrón on_foreign_proposal_approved,
-- migración 0128). Idempotente: si el cálculo ya está contabilizado no hace nada.
-- save_accounting_proposal guarda source_key = 'manual:' || p_key, así que
-- p_key 'imss-mensual:<id>' llega aquí como 'manual:imss-mensual:<id>'.
-- ---------------------------------------------------------------------------
create or replace function public.on_imss_proposal_posted()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_calculo uuid;
begin
  if new.status <> 'posted' then return new; end if;

  if new.source_key like 'manual:imss-mensual:%' then
    v_calculo := split_part(new.source_key, ':', 3)::uuid;
    update public.imss_calculo_mensual
      set status = 'contabilizado', proposal_id = new.id, journal_entry_id = new.journal_entry_id
      where id = v_calculo and status = 'aprobado';
    return new;
  end if;

  if new.source_key like 'manual:imss-bimestral:%' then
    v_calculo := split_part(new.source_key, ':', 3)::uuid;
    update public.imss_calculo_bimestral
      set status = 'contabilizado', proposal_id = new.id, journal_entry_id = new.journal_entry_id
      where id = v_calculo and status = 'aprobado';
    return new;
  end if;

  return new;
end;
$$;

drop trigger if exists imss_proposal_posted on public.accounting_proposals;
create trigger imss_proposal_posted
after update of status on public.accounting_proposals
for each row execute function public.on_imss_proposal_posted();

notify pgrst, 'reload schema';


-- ==== 0160_carta_porte.sql ====
-- 0160 — Módulo Carta Porte v1: rastreo y validación del complemento 3.1
--
-- KONTIA no timbra CFDI (ADR-001), no presenta nada al SAT ni a ninguna
-- autoridad y no genera CFDIs con complemento: todo es rastreo y validación
-- de los CFDI ya importados (tipos I y T). Este módulo v1 NO contabiliza
-- nada: no hay propuestas contables ni triggers sobre pólizas.
--
-- El XML completo vive en Storage (bucket privado expense-documents, ruta
-- {organizationId}/{legalEntityId}/{xml_hash}.xml); el servicio descarga el
-- XML con xml_storage_path, lo parsea y persiste el resultado aquí para no
-- re-descargarlo en cada listado. Si cambia el xml_hash del CFDI, el
-- análisis queda pendiente y se re-analiza.
--
-- Catálogos (snapshot 2026-11-13): sólo se siembran los pequeños y estables
-- (c_FiguraTransporte 01–04, c_CveTransporte 01–05, c_ClaveUnidadPeso 01–05,
-- c_ConfigAutotransporte de referencia y la clave TPAF01 de c_TipoPermiso).
-- c_ClaveProdServCP NO se siembra: sólo se valida su formato (8 dígitos).
-- c_TipoPermiso y c_SubTipoRem NO se cierran en v1 (el catálogo SICT es
-- amplio y la tabla completa de subtipos no se embebió): en el código sólo
-- se valida su formato y lo desconocido es advertencia, no error.
-- Discrepancia documentada: fuentes secundarias del catálogo SAT listan
-- c_CveTransporte sólo hasta 04 (Ferroviario); la clave 05 se siembra como
-- «Multimodal» según la especificación del módulo y debe contrastarse
-- contra el catálogo oficial vigente antes de endurecerla.
--
-- RLS (patrón 0050): lectura is_org_member, escritura
-- has_org_role(owner, admin, accountant, treasury), mismo patrón que 0159.
-- carta_porte_catalogos es global (sin organization_id): lectura para
-- authenticated, sin políticas de escritura (igual que imss_parametros).
-- carta_porte_hallazgos es hija de carta_porte_analisis y se autoriza por
-- su padre (ver el comentario OJO de 0159: no aplicarle la política
-- genérica por organization_id, que no existe en la hija).

-- ---------------------------------------------------------------------------
-- Catálogos pequeños embebidos (globales, snapshot 2026-11-13)
-- ---------------------------------------------------------------------------
create table if not exists public.carta_porte_catalogos (
  id uuid primary key default gen_random_uuid(),
  catalogo text not null,
  clave text not null,
  descripcion text not null,
  snapshot_fecha date not null,
  constraint carta_porte_catalogos_clave_unique unique (catalogo, clave)
);
alter table public.carta_porte_catalogos enable row level security;
drop policy if exists carta_porte_catalogos_select on public.carta_porte_catalogos;
create policy carta_porte_catalogos_select on public.carta_porte_catalogos for select to authenticated using (true);

insert into public.carta_porte_catalogos (catalogo, clave, descripcion, snapshot_fecha) values
  ('c_FiguraTransporte', '01', 'Operador', '2026-11-13'),
  ('c_FiguraTransporte', '02', 'Propietario', '2026-11-13'),
  ('c_FiguraTransporte', '03', 'Arrendador', '2026-11-13'),
  ('c_FiguraTransporte', '04', 'Notificado', '2026-11-13'),
  ('c_CveTransporte', '01', 'Autotransporte', '2026-11-13'),
  ('c_CveTransporte', '02', 'Marítimo', '2026-11-13'),
  ('c_CveTransporte', '03', 'Aéreo', '2026-11-13'),
  ('c_CveTransporte', '04', 'Ferroviario', '2026-11-13'),
  ('c_CveTransporte', '05', 'Multimodal', '2026-11-13'),
  ('c_ClaveUnidadPeso', '01', 'Kilo', '2026-11-13'),
  ('c_ClaveUnidadPeso', '02', 'Gramo', '2026-11-13'),
  ('c_ClaveUnidadPeso', '03', 'Tonelada', '2026-11-13'),
  ('c_ClaveUnidadPeso', '04', 'Libra', '2026-11-13'),
  ('c_ClaveUnidadPeso', '05', 'Onza', '2026-11-13'),
  ('c_ConfigAutotransporte', 'C2', 'Camión unitario de 2 ejes (sin remolque)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'C3', 'Camión unitario de 3 ejes (sin remolque)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'T2S1', 'Tractocamión con semirremolque de 1 eje (sin remolque)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'T2S2', 'Tractocamión con semirremolque de 2 ejes (sin remolque)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'T3S1', 'Tractocamión con semirremolque de 1 eje (sin remolque)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'T3S2', 'Tractocamión con semirremolque de 2 ejes (sin remolque)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'T3S3', 'Tractocamión con semirremolque de 3 ejes (sin remolque)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'C2R1', 'Camión unitario de 2 ejes con remolque de 1 eje (remolque requerido)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'C2R2', 'Camión unitario de 2 ejes con remolque de 2 ejes (remolque requerido)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'C2R3', 'Camión unitario de 2 ejes con remolque de 3 ejes (remolque requerido)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'C3R2', 'Camión unitario de 3 ejes con remolque de 2 ejes (remolque requerido)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'C3R3', 'Camión unitario de 3 ejes con remolque de 3 ejes (remolque requerido)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'T2S1R2', 'Tractocamión, semirremolque de 1 eje y remolque de 2 ejes (remolque requerido)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'T2S1R3', 'Tractocamión, semirremolque de 1 eje y remolque de 3 ejes (remolque requerido)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'T3S2R2', 'Tractocamión, semirremolque de 2 ejes y remolque de 2 ejes (remolque requerido)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'T3S2R3', 'Tractocamión, semirremolque de 2 ejes y remolque de 3 ejes (remolque requerido)', '2026-11-13'),
  ('c_ConfigAutotransporte', 'T3S2R4', 'Tractocamión, semirremolque de 2 ejes y remolque de 4 ejes (remolque requerido)', '2026-11-13'),
  ('c_TipoPermiso', 'TPAF01', 'Autotransporte federal de carga general (clave de referencia; el catálogo completo no se cierra en v1)', '2026-11-13')
on conflict (catalogo, clave) do nothing;

-- ---------------------------------------------------------------------------
-- Análisis de un CFDI (un renglón por documento; upsert por cfdi_document_id)
-- ---------------------------------------------------------------------------
create table if not exists public.carta_porte_analisis (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  cfdi_document_id uuid not null references public.cfdi_documents(id) on delete cascade,
  cfdi_uuid text not null,
  tipo_cfdi text not null check (tipo_cfdi in ('I', 'T')),
  version_carta_porte text,
  idccp text,
  transp_internac text check (transp_internac is null or transp_internac in ('Sí', 'No')),
  estado text not null check (estado in ('valido', 'advertencias', 'con_errores', 'sin_complemento', 'no_aplica')),
  errores int not null default 0 check (errores >= 0),
  advertencias int not null default 0 check (advertencias >= 0),
  peso_bruto_total numeric(14,3),
  num_mercancias int check (num_mercancias is null or num_mercancias >= 0),
  total_dist_rec numeric(12,2),
  medios text[] not null default '{}',
  xml_hash text,
  analizado_en timestamptz not null default now(),
  analizado_por uuid references auth.users(id),
  created_at timestamptz not null default now(),
  constraint carta_porte_analisis_cfdi_unique unique (cfdi_document_id)
);
create index if not exists carta_porte_analisis_entidad_idx on public.carta_porte_analisis(legal_entity_id, estado);
create index if not exists carta_porte_analisis_estado_idx on public.carta_porte_analisis(organization_id, estado);

-- ---------------------------------------------------------------------------
-- Detalle de hallazgos V1–V30 del análisis
-- ---------------------------------------------------------------------------
create table if not exists public.carta_porte_hallazgos (
  id uuid primary key default gen_random_uuid(),
  analisis_id uuid not null references public.carta_porte_analisis(id) on delete cascade,
  codigo text not null,
  severidad text not null check (severidad in ('error', 'advertencia')),
  mensaje text not null,
  ruta text
);
create index if not exists carta_porte_hallazgos_analisis_idx on public.carta_porte_hallazgos(analisis_id, codigo);

-- ---------------------------------------------------------------------------
-- RLS (patrón 0050): lectura miembros; escritura owner/admin/accountant/treasury.
-- Los GRANTs los cubre 0002 (select/insert/update/delete a authenticated).
--
-- OJO: carta_porte_hallazgos NO tiene organization_id. Aplicarle la política
-- genérica `is_org_member(organization_id)` aborta la migración con
-- «column organization_id does not exist», porque PostgreSQL valida la
-- expresión al crear la política. Por eso se separan en dos bloques: la
-- tabla raíz se protege por su organization_id y la hija por su padre.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['carta_porte_analisis'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (public.is_org_member(organization_id))',
      t || '_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))',
      t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format(
      'create policy %I on public.%I for update to authenticated using (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury''])) with check (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))',
      t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format(
      'create policy %I on public.%I for delete to authenticated using (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))',
      t || '_delete', t);
  end loop;
end $$;

-- Tabla hija: se autoriza a través del análisis padre.
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('carta_porte_hallazgos', 'carta_porte_analisis', 'analisis_id')
    ) as v(child, parent, fk)
  loop
    execute format('alter table public.%I enable row level security', r.child);

    execute format('drop policy if exists %I on public.%I', r.child || '_select', r.child);
    execute format(
      'create policy %I on public.%I for select to authenticated using (exists (select 1 from public.%I p where p.id = %I and public.is_org_member(p.organization_id)))',
      r.child || '_select', r.child, r.parent, r.fk);

    execute format('drop policy if exists %I on public.%I', r.child || '_insert', r.child);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (exists (select 1 from public.%I p where p.id = %I and public.has_org_role(p.organization_id, array[''owner'',''admin'',''accountant'',''treasury''])))',
      r.child || '_insert', r.child, r.parent, r.fk);

    execute format('drop policy if exists %I on public.%I', r.child || '_update', r.child);
    execute format(
      'create policy %I on public.%I for update to authenticated using (exists (select 1 from public.%I p where p.id = %I and public.has_org_role(p.organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))) with check (exists (select 1 from public.%I p where p.id = %I and public.has_org_role(p.organization_id, array[''owner'',''admin'',''accountant'',''treasury''])))',
      r.child || '_update', r.child, r.parent, r.fk, r.parent, r.fk);

    execute format('drop policy if exists %I on public.%I', r.child || '_delete', r.child);
    execute format(
      'create policy %I on public.%I for delete to authenticated using (exists (select 1 from public.%I p where p.id = %I and public.has_org_role(p.organization_id, array[''owner'',''admin'',''accountant'',''treasury''])))',
      r.child || '_delete', r.child, r.parent, r.fk);
  end loop;
end $$;

notify pgrst, 'reload schema';


-- ==== 0161_sua_idse.sql ====
-- 0161 — SUA/IDSE fase 1: archivos para carga manual (sin presentar nada)
--
-- KONTIA no timbra CFDI (ADR-001) y no presenta nada al SAT, al IMSS ni a
-- ninguna autoridad: esta fase sólo genera archivos para cargarlos a mano en
-- IDSE (DISPMAG) y en el SUA 3.7.1 (Aseg/Afil/Movt/Cred/Incap). No hay envío
-- automático, no hay autenticación con e.firma ni certificado dentro de
-- KONTIA y no se descarga ningún acuse.
--
-- Qué agrega esta migración:
--  (a) numero_registro_patronal en imss_registros_patronales: es el hueco
--      más grave de la 0159 — sin el número de registro patronal no se puede
--      generar ningún registro DISPMAG (posiciones 1–11). No se valida su
--      formato: el número lo captura el despacho tal como lo emite el IMSS
--      (máximo 11 caracteres, el ancho del campo DISPMAG).
--  (b) En imss_trabajadores: tipo_trabajador ('1'–'4', por omisión '1'
--      Permanente), tipo_salario ('0'–'2', por omisión '0' Fijo) y
--      tipo_jornada ('0'–'6', por omisión '0' Normal), más los datos que
--      pide el DISPMAG y la 0159 no tenía: apellido_paterno,
--      apellido_materno, nombres (el nombre completo no se puede partir de
--      forma fiable), umf (3 dígitos, Unidad de Medicina Familiar, pos.
--      127–129 del alta) y clave_trabajador (hasta 10 caracteres, pos.
--      139–148). Los catálogos de tipo/jornada vienen SÓLO de fuentes
--      secundarias coincidentes, no oficiales: son valores confirmables por
--      el usuario, no verdades del SAT.
--  (c) numero_credito en imss_creditos_infonavit (10 dígitos, validado por
--      el manual oficial del SUA: crédito de 10 dígitos mayor que 0).
--  (d) imss_movimientos_afiliatorios: altas, bajas, reingresos,
--      modificaciones de salario, ausentismos e incapacidades, ligados al
--      trabajador. DISPMAG usa 08 (alta/reingreso), 02 (baja) y 07
--      (modificación); el SUA Movt.txt usa 02/07/08/11 (ausentismo) y 12
--      (incapacidad). Los movimientos 54/55 son sólo para plataformas
--      digitales y NO se generan. El estado 'generado' marca que el
--      movimiento ya se incluyó en un archivo (con su archivo_generado_id);
--      'cancelado' lo excluye de los archivos sin borrarlo.
--  (e) sua_archivos_generados: rastro de auditoría de cada archivo generado
--      (tipo, nombre, hash SHA-256 del contenido, registro patronal,
--      período, movimientos incluidos, generado por/cuándo, estado). Las
--      descargas de CSV/TXT actuales no dejan rastro en audit_events; este
--      registro es el rastro de esta fase.
--  (f) sua_mapeos_confirmados: el mapeo campo → posición confirmado por el
--      usuario para cada archivo SUA (patrón del parser EMA/EBA de la 0159:
--      sin layout oficial público, jamás posiciones inventadas). Un mapeo
--      por organización y archivo; los campos viven en jsonb y el servicio
--      los valida antes de generar. Sin mapeo confirmado no hay archivo SUA.
--
-- La LÍNEA SUMARIA del DISPMAG no se genera: su formato posicional no se
-- pudo verificar en ninguna fuente (la guía oficial no la menciona) y no se
-- inventa. El archivo trae sólo los registros de detalle verificados.
--
-- RLS (patrón 0050): lectura is_org_member, escritura
-- has_org_role(owner, admin, accountant, treasury). Las tres tablas nuevas
-- tienen organization_id propio (tablas raíz); los GRANTs los cubre 0002.

-- ---------------------------------------------------------------------------
-- (a) Número de registro patronal (0159 no lo tenía)
-- ---------------------------------------------------------------------------
alter table public.imss_registros_patronales
  add column if not exists numero_registro_patronal text;
comment on column public.imss_registros_patronales.numero_registro_patronal is
  'Número de registro patronal tal como lo emite el IMSS (máximo 11 caracteres, ancho del campo DISPMAG posiciones 1–11). Sin él no se puede generar ningún archivo DISPMAG.';

-- ---------------------------------------------------------------------------
-- (b) Datos DISPMAG en el trabajador
-- ---------------------------------------------------------------------------
alter table public.imss_trabajadores
  add column if not exists tipo_trabajador text not null default '1'
    check (tipo_trabajador in ('1', '2', '3', '4')),
  add column if not exists tipo_salario text not null default '0'
    check (tipo_salario in ('0', '1', '2')),
  add column if not exists tipo_jornada text not null default '0'
    check (tipo_jornada in ('0', '1', '2', '3', '4', '5', '6')),
  add column if not exists apellido_paterno text,
  add column if not exists apellido_materno text,
  add column if not exists nombres text,
  add column if not exists umf text check (umf is null or umf ~ '^[0-9]{3}$'),
  add column if not exists clave_trabajador text check (clave_trabajador is null or char_length(clave_trabajador) <= 10);
comment on column public.imss_trabajadores.tipo_trabajador is
  'DISPMAG pos. 116 (sólo alta): 1 Permanente, 2 Eventual ciudad, 3 Eventual construcción, 4 Eventual campo. Fuente secundaria (no oficial): valor confirmable por el usuario.';
comment on column public.imss_trabajadores.tipo_salario is
  'DISPMAG pos. 117 (alta y modificación): 0 Fijo, 1 Variable, 2 Mixto. Fuente secundaria (no oficial): valor confirmable por el usuario.';
comment on column public.imss_trabajadores.tipo_jornada is
  'DISPMAG pos. 118 (alta y modificación): 0 Normal, 1–5 días, 6 Reducida. Fuente secundaria (no oficial): valor confirmable por el usuario.';
comment on column public.imss_trabajadores.apellido_paterno is
  'DISPMAG pos. 23–49. Se captura aparte porque el nombre completo no se puede partir de forma fiable.';
comment on column public.imss_trabajadores.nombres is
  'DISPMAG pos. 77–103 (nombre(s) del trabajador).';
comment on column public.imss_trabajadores.umf is
  'DISPMAG pos. 127–129 (sólo alta): Unidad de Medicina Familiar, 3 dígitos. Si falta, el registro sale con blancos y la pantalla lo advierte.';
comment on column public.imss_trabajadores.clave_trabajador is
  'DISPMAG pos. 139–148: clave interna del trabajador (hasta 10 caracteres). Si falta, el registro sale con blancos y la pantalla lo advierte.';

-- ---------------------------------------------------------------------------
-- (c) Número de crédito INFONAVIT (lo exige Cred.txt del SUA)
-- ---------------------------------------------------------------------------
alter table public.imss_creditos_infonavit
  add column if not exists numero_credito text
    check (numero_credito is null or numero_credito ~ '^[0-9]{10}$');
comment on column public.imss_creditos_infonavit.numero_credito is
  'Número de crédito INFONAVIT (10 dígitos, mayor que 0): lo exige la validación de Cred.txt del SUA. Sin él no se puede generar Cred.txt.';

-- ---------------------------------------------------------------------------
-- (e) Archivos generados (antes que movimientos: el movimiento referencia
--     al archivo en el que se incluyó)
-- ---------------------------------------------------------------------------
create table if not exists public.sua_archivos_generados (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  registro_patronal_id uuid references public.imss_registros_patronales(id) on delete set null,
  tipo_archivo text not null check (tipo_archivo in (
    'dispmag_alta', 'dispmag_baja', 'dispmag_modificacion',
    'sua_aseg', 'sua_afil', 'sua_movt', 'sua_cred', 'sua_incap'
  )),
  nombre_archivo text not null,
  contenido_hash text not null,
  periodo text,
  movimientos_incluidos int not null default 0 check (movimientos_incluidos >= 0),
  estado text not null default 'generado' check (estado in ('generado', 'confirmado_cargado', 'descartado')),
  advertencias text[] not null default '{}',
  generado_por uuid references auth.users(id),
  generado_en timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists sua_archivos_generados_entidad_idx
  on public.sua_archivos_generados(legal_entity_id, tipo_archivo, generado_en desc);

-- ---------------------------------------------------------------------------
-- (d) Movimientos afiliatorios
-- ---------------------------------------------------------------------------
create table if not exists public.imss_movimientos_afiliatorios (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  trabajador_id uuid not null references public.imss_trabajadores(id) on delete cascade,
  registro_patronal_id uuid references public.imss_registros_patronales(id) on delete set null,
  tipo text not null check (tipo in ('alta', 'baja', 'reingreso', 'modificacion', 'ausentismo', 'incapacidad')),
  fecha_movimiento date not null,
  fecha_fin date,
  sbc numeric(10,2) check (sbc is null or sbc > 0),
  dias int check (dias is null or dias >= 0),
  folio_incapacidad text,
  causa_baja text check (causa_baja is null or causa_baja in ('1', '2', '3', '4', '5', '6', '7', '8', '9', 'A')),
  estado text not null default 'pendiente' check (estado in ('pendiente', 'generado', 'cancelado')),
  archivo_generado_id uuid references public.sua_archivos_generados(id) on delete set null,
  generado_en timestamptz,
  observaciones text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint imss_movimientos_fin_despues_inicio check (fecha_fin is null or fecha_fin >= fecha_movimiento)
);
create index if not exists imss_movimientos_entidad_idx
  on public.imss_movimientos_afiliatorios(legal_entity_id, estado, fecha_movimiento desc);
create index if not exists imss_movimientos_trabajador_idx
  on public.imss_movimientos_afiliatorios(trabajador_id, fecha_movimiento desc);
-- Un mismo trabajador no repite el mismo tipo de movimiento en la misma
-- fecha mientras no esté cancelado: evita generar el mismo registro dos veces.
create unique index if not exists imss_movimientos_unico_activo
  on public.imss_movimientos_afiliatorios(trabajador_id, tipo, fecha_movimiento)
  where estado <> 'cancelado';

-- updated_at (reutiliza la función de la 0159)
drop trigger if exists imss_movimientos_touch on public.imss_movimientos_afiliatorios;
create trigger imss_movimientos_touch
  before update on public.imss_movimientos_afiliatorios
  for each row execute function public.imss_touch_updated_at();

-- ---------------------------------------------------------------------------
-- (f) Mapeos SUA confirmados por el usuario (un mapeo por org y archivo)
-- ---------------------------------------------------------------------------
create table if not exists public.sua_mapeos_confirmados (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  archivo text not null check (archivo in ('aseg', 'afil', 'movt', 'cred', 'incap')),
  campos jsonb not null default '[]'::jsonb,
  notas text,
  confirmado_por uuid references auth.users(id),
  confirmado_en timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint sua_mapeos_confirmados_org_archivo_unique unique (organization_id, archivo)
);
comment on table public.sua_mapeos_confirmados is
  'Mapeo campo → posición confirmado por el usuario contra el SUA 3.7.1 del despacho (Utilerías → Exportar Datos a TXT). Sin layout oficial público, jamás posiciones inventadas: sin mapeo confirmado no hay archivo SUA.';

-- ---------------------------------------------------------------------------
-- RLS (patrón 0050): lectura miembros; escritura owner/admin/accountant/treasury.
-- Los GRANTs los cubre 0002. Las tres tablas nuevas tienen organization_id
-- propio (tablas raíz, no hijas).
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['sua_archivos_generados', 'imss_movimientos_afiliatorios', 'sua_mapeos_confirmados'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (public.is_org_member(organization_id))',
      t || '_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))',
      t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format(
      'create policy %I on public.%I for update to authenticated using (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury''])) with check (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))',
      t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format(
      'create policy %I on public.%I for delete to authenticated using (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))',
      t || '_delete', t);
  end loop;
end $$;

notify pgrst, 'reload schema';


-- ==== 0162_idse_acuses.sql ====
-- 0162 — SUA/IDSE: registro manual de acuses IDSE (sin presentar nada)
--
-- KONTIA no timbra CFDI (ADR-001) y no presenta nada al SAT, al IMSS ni a
-- ninguna autoridad: esta migración NO toca envío, e.firma ni automatización
-- del portal. Sólo registra, a mano, el resultado que el IDSE ya devolvió
-- cuando el despacho cargó el archivo en el portal: folio/lote de recepción,
-- fecha y hora de presentación, resultado (operado / rechazado / parcial) y
-- el PDF del acuse (acuse de recibo electrónico y/o constancia de
-- presentación de movimientos). KONTIA nunca infiere ni inventa el resultado
-- de un lote: lo que el usuario captura es lo que queda.
--
-- Qué agrega esta migración:
--  (a) idse_acuses: un renglón por presentación manual de un archivo
--      generado (DISPMAG o SUA). Único por (archivo_generado_id, folio_lote):
--      un mismo archivo no se registra dos veces con el mismo acuse. El
--      archivo es el ancla y es obligatorio: sin archivo generado no hay
--      acuse que registrar.
--  (b) idse_acuse_movimientos: vínculo EXPLÍCITO lote → movimientos. Es la
--      respuesta al límite 10 de docs/SUA-IDSE.md: la generación SUA no
--      consume movimientos, así que "movimientos cubiertos por el lote" no
--      es derivable de archivo_generado_id para archivos SUA. Para DISPMAG
--      el vínculo se propone desde archivo_generado_id (la generación
--      DISPMAG sí marca los movimientos); para SUA el despacho elige a mano
--      qué movimientos cubre el acuse. Cada vínculo guarda su resultado
--      (operado / rechazado) y, si fue rechazado, su motivo.
--  (c) idse_acuse_evidencias + bucket privado idse-acuses: el PDF del acuse
--      vive en Storage privado con SHA-256 (mismo patrón que
--      tax_obligation_evidence, migración 0107: hash con check hex,
--      idempotencia por (acuse, hash, kind), ruta
--      {org}/{entidad}/{acuseId}/{kind}-{ms}-{hash12}-{nombre}.{ext} y URL
--      firmada de 1 hora para descarga). No se eligió el patrón REPSE (edge
--      function + RPC + URL de 60 s): es más estricto pero más pesado, y el
--      acuse no necesita esa severidad — el patrón tax-evidence ya cubre
--      bucket privado, RLS por organización y hash. La evidencia es
--      append-only: no hay borrado desde la UI (un acuse registrado no se
--      "des-registra" quitándole el PDF).
--  (d) Movimientos: el estado admite 'operado' y 'rechazado' (terminales,
--      sólo desde 'pendiente' o 'generado'; nunca desde 'cancelado' y nunca
--      se reescriben desde otro acuse — lo garantiza la RPC de (f)). Se
--      agregan resultado_acuse_id (el acuse que resolvió el movimiento) y
--      motivo_resultado (el motivo del rechazo, obligatorio por vínculo
--      rechazado). El único parcial (trabajador, tipo, fecha) ya no bloquea
--      un movimiento 'rechazado': como el 'cancelado', un rechazo es un callejón
--      sin salida y el despacho debe poder registrar el movimiento corregido
--      como uno nuevo en pendiente; el rechazado queda en el historial.
--  (e) Bucket privado idse-acuses (10 MB, PDF/PNG/JPEG/WEBP) con políticas
--      de Storage espejo de tax-evidence (0107): lectura miembros, alta
--      owner/admin/accountant/treasury, baja owner/admin/accountant.
--  (f) RPC aplicar_resultado_acuse(p_acuse_id, p_vinculos jsonb): aplica el
--      resultado a los movimientos vinculados en UNA transacción (si un
--      movimiento no admite el cambio, no se aplica ninguno). Es
--      idempotente ante reintento del mismo acuse. El insert del acuse y la
--      RPC son dos pasos separados desde el cliente (sin transacción única):
--      si la RPC falla, el servicio elimina el acuse recién creado para que
--      el despacho pueda reintentarlo con el formulario intacto; el PDF se
--      sube DESPUÉS del registro, nunca antes.
--
-- RLS (patrón 0050): lectura is_org_member, escritura
-- has_org_role(owner, admin, accountant, treasury). Las tres tablas nuevas
-- tienen organization_id propio (tablas raíz); los GRANTs los cubre 0002.

-- ---------------------------------------------------------------------------
-- (a) Acuses IDSE registrados a mano
-- ---------------------------------------------------------------------------
create table if not exists public.idse_acuses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  registro_patronal_id uuid references public.imss_registros_patronales(id) on delete set null,
  archivo_generado_id uuid not null references public.sua_archivos_generados(id) on delete restrict,
  folio_lote text not null
    check (char_length(btrim(folio_lote)) > 0 and char_length(folio_lote) <= 80),
  fecha_presentacion timestamptz not null,
  resultado text not null check (resultado in ('operado', 'rechazado', 'parcial')),
  notas text,
  registrado_por uuid references auth.users(id),
  registrado_en timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint idse_acuses_archivo_folio_unique unique (archivo_generado_id, folio_lote)
);
create index if not exists idse_acuses_entidad_idx
  on public.idse_acuses(legal_entity_id, fecha_presentacion desc);
create index if not exists idse_acuses_registro_idx
  on public.idse_acuses(registro_patronal_id, fecha_presentacion desc);
create index if not exists idse_acuses_archivo_idx
  on public.idse_acuses(archivo_generado_id, registrado_en desc);
comment on table public.idse_acuses is
  'Resultado de la carga manual de un archivo en el portal IDSE, registrado a mano por el despacho (folio/lote, fecha y hora de presentación, resultado). KONTIA no presenta nada ni descarga acuses: esto es sólo el registro de lo que el IDSE ya devolvió.';
comment on column public.idse_acuses.folio_lote is
  'Número de lote o folio de recepción tal como lo devuelve el IDSE. Único por archivo: un mismo archivo no se registra dos veces con el mismo acuse.';
comment on column public.idse_acuses.resultado is
  'Resultado que el despacho leyó en el acuse: operado (todo aceptado), rechazado (nada aceptado) o parcial (parte aceptada, parte rechazada; el detalle vive en idse_acuse_movimientos).';

-- ---------------------------------------------------------------------------
-- (c) Evidencia: el PDF del acuse en Storage privado
-- ---------------------------------------------------------------------------
create table if not exists public.idse_acuse_evidencias (
  id uuid primary key default gen_random_uuid(),
  acuse_id uuid not null references public.idse_acuses(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  kind text not null check (kind in ('acuse_recibo', 'constancia_presentacion', 'otro')),
  file_name text not null,
  file_path text not null,
  file_hash text not null check (file_hash ~ '^[0-9a-f]{64}$'),
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  note text,
  uploaded_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  constraint idse_acuse_evidencias_unique unique (acuse_id, file_hash, kind)
);
create index if not exists idse_acuse_evidencias_acuse_idx
  on public.idse_acuse_evidencias(acuse_id, created_at desc);
comment on table public.idse_acuse_evidencias is
  'PDF (o imagen escaneada) del acuse de recibo electrónico / constancia de presentación de movimientos del IDSE. Vive en el bucket privado idse-acuses con SHA-256. Append-only: no se borra desde la UI.';

-- ---------------------------------------------------------------------------
-- (b) Vínculo explícito lote → movimientos
-- ---------------------------------------------------------------------------
create table if not exists public.idse_acuse_movimientos (
  id uuid primary key default gen_random_uuid(),
  acuse_id uuid not null references public.idse_acuses(id) on delete cascade,
  movimiento_id uuid not null references public.imss_movimientos_afiliatorios(id) on delete cascade,
  resultado text not null check (resultado in ('operado', 'rechazado')),
  motivo text,
  created_at timestamptz not null default now(),
  constraint idse_acuse_movimientos_unique unique (acuse_id, movimiento_id),
  constraint idse_acuse_movimientos_rechazo_con_motivo
    check (resultado <> 'rechazado' or (motivo is not null and char_length(btrim(motivo)) > 0))
);
create index if not exists idse_acuse_movimientos_movimiento_idx
  on public.idse_acuse_movimientos(movimiento_id);
comment on table public.idse_acuse_movimientos is
  'Qué movimientos cubrió cada acuse y con qué resultado individual. Vínculo explícito elegido por el despacho al registrar el acuse: para archivos SUA no es derivable del archivo (la generación SUA no consume movimientos).';

-- ---------------------------------------------------------------------------
-- (d) Movimientos: estados operado / rechazado
-- ---------------------------------------------------------------------------
-- El check de estado se creó inline en la 0161 (nombre autogenerado
-- {tabla}_{columna}_check); se localiza por su definición en vez de
-- asumir el nombre, y se repone con los dos estados nuevos.
do $$
declare c text;
begin
  select conname into c from pg_constraint
    where conrelid = 'public.imss_movimientos_afiliatorios'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%pendiente%'
      and pg_get_constraintdef(oid) like '%generado%';
  if c is not null then
    execute format('alter table public.imss_movimientos_afiliatorios drop constraint %I', c);
  end if;
end $$;
alter table public.imss_movimientos_afiliatorios
  add constraint imss_movimientos_afiliatorios_estado_check
    check (estado in ('pendiente', 'generado', 'cancelado', 'operado', 'rechazado'));
alter table public.imss_movimientos_afiliatorios
  add column if not exists resultado_acuse_id uuid
    references public.idse_acuses(id) on delete set null,
  add column if not exists motivo_resultado text;
comment on column public.imss_movimientos_afiliatorios.resultado_acuse_id is
  'Acuse IDSE que resolvió el movimiento (operado o rechazado). Sólo lo escribe la RPC aplicar_resultado_acuse.';
comment on column public.imss_movimientos_afiliatorios.motivo_resultado is
  'Motivo del rechazo tal como lo capturó el despacho al registrar el acuse (obligatorio si el movimiento quedó rechazado).';
-- Un movimiento rechazado ya no bloquea registrar el mismo tipo en la misma
-- fecha: como el cancelado, es un callejón sin salida y el despacho registra
-- el movimiento corregido como uno nuevo; el rechazado queda en el historial.
drop index if exists public.imss_movimientos_unico_activo;
create unique index if not exists imss_movimientos_unico_activo
  on public.imss_movimientos_afiliatorios(trabajador_id, tipo, fecha_movimiento)
  where estado not in ('cancelado', 'rechazado');

-- ---------------------------------------------------------------------------
-- (e) Bucket privado idse-acuses (patrón 0107 / tax-evidence)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'idse-acuses',
  'idse-acuses',
  false,
  10485760, -- 10 MB
  array['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- La evidencia debe pertenecer al acuse y a la misma organización/entidad.
create or replace function public.idse_acuse_evidencia_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  a public.idse_acuses%rowtype;
begin
  select * into a from public.idse_acuses where id = new.acuse_id;
  if not found then
    raise exception 'El acuse no existe.';
  end if;
  if a.organization_id <> new.organization_id or a.legal_entity_id <> new.legal_entity_id then
    raise exception 'La evidencia no corresponde al acuse.';
  end if;
  -- Un usuario autenticado no puede atribuir la carga a otra persona. El service_role
  -- (auth.uid() nulo) sí puede sembrar o migrar evidencia con un autor explícito.
  if auth.uid() is not null and new.uploaded_by <> auth.uid() then
    raise exception 'El autor de la evidencia debe ser el usuario autenticado.';
  end if;
  return new;
end;
$$;

drop trigger if exists idse_acuse_evidencia_guard on public.idse_acuse_evidencias;
create trigger idse_acuse_evidencia_guard
  before insert or update on public.idse_acuse_evidencias
  for each row execute function public.idse_acuse_evidencia_guard();

drop policy if exists idse_acuses_select on storage.objects;
create policy idse_acuses_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'idse-acuses'
    and public.is_org_member(
      case
        when (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
          then ((storage.foldername(name))[1])::uuid
        else null
      end
    )
  );

drop policy if exists idse_acuses_insert on storage.objects;
create policy idse_acuses_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'idse-acuses'
    and public.has_org_role(
      case
        when (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
          then ((storage.foldername(name))[1])::uuid
        else null
      end,
      array['owner', 'admin', 'accountant', 'treasury']
    )
  );

drop policy if exists idse_acuses_delete on storage.objects;
create policy idse_acuses_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'idse-acuses'
    and public.has_org_role(
      case
        when (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
          then ((storage.foldername(name))[1])::uuid
        else null
      end,
      array['owner', 'admin', 'accountant']
    )
  );

-- ---------------------------------------------------------------------------
-- RLS (patrón 0050): lectura miembros; escritura owner/admin/accountant/treasury.
-- Los GRANTs generales los cubre 0002. Los vínculos se escriben por RPC.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['idse_acuses', 'idse_acuse_evidencias'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (public.is_org_member(organization_id))',
      t || '_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))',
      t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format(
      'create policy %I on public.%I for update to authenticated using (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury''])) with check (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))',
      t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format(
      'create policy %I on public.%I for delete to authenticated using (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))',
      t || '_delete', t);
  end loop;
end $$;

alter table public.idse_acuse_movimientos enable row level security;
revoke insert, update, delete on public.idse_acuse_movimientos from authenticated;
grant select on public.idse_acuse_movimientos to authenticated;
drop policy if exists idse_acuse_movimientos_select on public.idse_acuse_movimientos;
create policy idse_acuse_movimientos_select on public.idse_acuse_movimientos
  for select to authenticated
  using (exists (
    select 1 from public.idse_acuses a
    where a.id = idse_acuse_movimientos.acuse_id
      and public.is_org_member(a.organization_id)
  ));

-- ---------------------------------------------------------------------------
-- (f) RPC: aplicar el resultado de un acuse a sus movimientos, en una
--     transacción. Idempotente ante reintento del mismo acuse: un movimiento
--     que ya quedó operado/rechazado por ESTE acuse se salta; si lo resolvió
--     OTRO acuse, o está cancelado, la RPC falla y no se aplica nada.
--     p_vinculos: [{movimiento_id, resultado: 'operado'|'rechazado', motivo?}]
-- ---------------------------------------------------------------------------
create or replace function public.aplicar_resultado_acuse(p_acuse_id uuid, p_vinculos jsonb)
returns integer
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_org uuid;
  v_n int := 0;
  v jsonb;
  v_mid uuid;
  v_res text;
  v_motivo text;
  v_estado text;
  v_org_mov uuid;
  v_ya_vinculado boolean;
begin
  select organization_id into v_org from public.idse_acuses where id = p_acuse_id;
  if v_org is null then
    raise exception 'El acuse no existe.';
  end if;
  if not public.has_org_role(v_org, array['owner', 'admin', 'accountant', 'treasury']) then
    raise exception 'Sin permiso para registrar el resultado de este acuse.';
  end if;
  if p_vinculos is null or jsonb_typeof(p_vinculos) <> 'array' then
    raise exception 'Los movimientos cubiertos deben ser una lista.';
  end if;
  for v in select * from jsonb_array_elements(p_vinculos) loop
    v_mid := nullif(v ->> 'movimiento_id', '')::uuid;
    v_res := v ->> 'resultado';
    v_motivo := nullif(btrim(coalesce(v ->> 'motivo', '')), '');
    if v_res not in ('operado', 'rechazado') then
      raise exception 'Resultado de movimiento no válido: debe ser operado o rechazado.';
    end if;
    if v_res = 'rechazado' and v_motivo is null then
      raise exception 'El movimiento rechazado necesita su motivo.';
    end if;
    select estado, organization_id into v_estado, v_org_mov
      from public.imss_movimientos_afiliatorios where id = v_mid for update;
    if not found then
      raise exception 'Un movimiento cubierto por el acuse no existe.';
    end if;
    if v_org_mov <> v_org then
      raise exception 'Un movimiento no pertenece a la organización del acuse.';
    end if;
    if v_estado = 'cancelado' then
      raise exception 'Un movimiento cancelado no puede recibir resultado de acuse.';
    end if;
    select exists (
      select 1 from public.idse_acuse_movimientos
      where acuse_id = p_acuse_id and movimiento_id = v_mid
    ) into v_ya_vinculado;
    if v_estado in ('operado', 'rechazado') then
      if not v_ya_vinculado then
        raise exception 'El movimiento ya tiene un resultado registrado en otro acuse.';
      end if;
      continue;
    end if;
    update public.imss_movimientos_afiliatorios
      set estado = v_res, resultado_acuse_id = p_acuse_id, motivo_resultado = v_motivo
      where id = v_mid;
    insert into public.idse_acuse_movimientos (acuse_id, movimiento_id, resultado, motivo)
      values (p_acuse_id, v_mid, v_res, v_motivo)
      on conflict (acuse_id, movimiento_id) do nothing;
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;

revoke all on function public.aplicar_resultado_acuse(uuid, jsonb) from public, anon;
grant execute on function public.aplicar_resultado_acuse(uuid, jsonb) to authenticated;
comment on function public.aplicar_resultado_acuse(uuid, jsonb) is
  'Aplica el resultado de un acuse IDSE registrado a mano a sus movimientos vinculados (operado/rechazado), en una transacción. Nunca reescribe el resultado de otro acuse ni toca movimientos cancelados.';

notify pgrst, 'reload schema';


-- ==== 0163_hr_employee_admin.sql ====
-- Personal: administración de trabajadores (edición, baja y reingreso) y resumen
-- de prenómina NO monetaria.
--
-- Por qué existe esta migración
-- ---------------------------------------------------------------------------
-- La etapa 1 (0091) dejó `hr_employees` con el trigger `hr_immutable`, que
-- bloquea cualquier UPDATE/DELETE. Eso protege el historial, pero también impide
-- corregir un nombre mal capturado o dar de baja a un trabajador: el directorio
-- solo mostraba trabajadores vigentes y no había forma de cambiar `left_on`.
--
-- Decisión: el historial de marcajes y la auditoría siguen siendo inmutables.
-- Solo `hr_employees` deja de serlo, y únicamente se escribe a través de
-- `hr_update_employee` (SECURITY DEFINER, permiso `manage`, bloqueo por entidad
-- y auditoría con el antes/después). `authenticated` conserva únicamente SELECT
-- sobre la tabla, igual que en 0091.
--
-- Qué NO hace
-- ---------------------------------------------------------------------------
-- No calcula percepciones, deducciones, ISR, cuotas IMSS/INFONAVIT ni timbra
-- CFDI de nómina. `hr_prenomina` devuelve días con asistencia, minutos entre la
-- primera entrada y la última salida, número de marcajes y días incompletos.
-- Es un insumo operativo, no una prenómina aprobada ni un documento fiscal.

-- 1. Permitir la actualización controlada de trabajadores.
drop trigger if exists hr_immutable on public.hr_employees;
revoke insert, update, delete on public.hr_employees from anon, authenticated;
grant select on public.hr_employees to authenticated;

-- El trigger inmutable sigue vigente en marcajes y auditoría.
do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgrelid = 'public.hr_attendance_events'::regclass
      and tgname = 'hr_immutable'
  ) then
    create trigger hr_immutable before update or delete on public.hr_attendance_events
    for each row execute function public.hr_immutable();
  end if;
  if not exists (
    select 1 from pg_trigger
    where tgrelid = 'public.hr_audit_events'::regclass
      and tgname = 'hr_immutable'
  ) then
    create trigger hr_immutable before update or delete on public.hr_audit_events
    for each row execute function public.hr_immutable();
  end if;
end $$;

-- 2. Directorio administrativo: incluye trabajadores con baja.
create or replace function public.hr_employee_admin_list(p_entity uuid)
returns table(id uuid, employee_code text, full_name text, hired_on date, left_on date, vigente boolean)
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
  if not coalesce(hr_can(p_entity,'manage'),false) then
    raise exception 'Sin permiso para administrar personal';
  end if;
  return query
  select e.id, e.employee_code, e.full_name, e.hired_on, e.left_on,
         (e.hired_on <= (clock_timestamp() at time zone 'UTC')::date
          and (e.left_on is null or e.left_on >= (clock_timestamp() at time zone 'UTC')::date))
  from hr_employees e
  where e.legal_entity_id = p_entity
  order by (e.left_on is not null), e.employee_code;
end $$;

-- 3. Edición, baja y reingreso con auditoría.
create or replace function public.hr_update_employee(
  p_employee uuid,
  p_code text,
  p_name text,
  p_hired date,
  p_left date
) returns void
language plpgsql security definer set search_path=public,pg_catalog as $$
declare
  anterior hr_employees;
  v_org uuid;
  v_entity uuid;
  v_code text := upper(btrim(coalesce(p_code,'')));
  v_name text := btrim(coalesce(p_name,''));
begin
  select * into anterior from hr_employees where id = p_employee;
  if not found then raise exception 'Trabajador inexistente'; end if;
  v_org := anterior.organization_id;
  v_entity := anterior.legal_entity_id;
  if not coalesce(hr_can(v_entity,'manage'),false) then
    raise exception 'Sin permiso para administrar personal';
  end if;
  if length(v_code) not between 1 and 40 then raise exception 'Código de trabajador inválido'; end if;
  if length(v_name) not between 3 and 200 then raise exception 'Nombre del trabajador inválido'; end if;
  if p_hired is null or p_hired > (clock_timestamp() at time zone 'UTC')::date then
    raise exception 'Fecha de ingreso inválida';
  end if;
  if p_left is not null and p_left < p_hired then
    raise exception 'La baja no puede ser anterior al ingreso';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('hr:'||v_entity::text,0));
  if exists(
    select 1 from hr_employees
    where legal_entity_id = v_entity and employee_code = v_code and id <> p_employee
  ) then
    raise exception 'Código de trabajador ya registrado';
  end if;

  update hr_employees
     set employee_code = v_code,
         full_name = v_name,
         hired_on = p_hired,
         left_on = p_left
   where id = p_employee;

  insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id,detail)
  values(
    v_org, v_entity, auth.uid(), 'employee_updated', p_employee,
    jsonb_build_object(
      'before', jsonb_build_object(
        'employee_code', anterior.employee_code,
        'full_name', anterior.full_name,
        'hired_on', anterior.hired_on,
        'left_on', anterior.left_on
      ),
      'after', jsonb_build_object(
        'employee_code', v_code,
        'full_name', v_name,
        'hired_on', p_hired,
        'left_on', p_left
      )
    )
  );

  if anterior.left_on is distinct from p_left then
    insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id)
    values(
      v_org, v_entity, auth.uid(),
      case when p_left is null then 'employee_rehired' else 'employee_terminated' end,
      p_employee
    );
  end if;
end $$;

-- 4. Resumen de prenómina no monetaria.
create or replace function public.hr_prenomina(p_entity uuid, p_from date, p_to date)
returns table(
  employee_id uuid,
  employee_code text,
  full_name text,
  dias integer,
  minutos integer,
  marcajes integer,
  dias_incompletos integer
)
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
  if not coalesce(hr_can(p_entity,'view'),false) then
    raise exception 'Sin acceso a personal';
  end if;
  if p_from is null or p_to is null or p_from > p_to then raise exception 'Periodo inválido'; end if;
  if (p_to - p_from) > 92 then raise exception 'El periodo no puede exceder 93 días'; end if;

  return query
  with eventos as (
    select e.employee_id, e.event_type, e.occurred_at,
           (e.occurred_at at time zone 'UTC')::date as dia
    from hr_attendance_events e
    where e.legal_entity_id = p_entity
      and e.occurred_at >= (p_from::timestamp at time zone 'UTC')
      and e.occurred_at <  ((p_to + 1)::timestamp at time zone 'UTC')
  ), por_dia as (
    select ev.employee_id, ev.dia,
           min(ev.occurred_at) filter (where ev.event_type = 'IN')  as entrada,
           max(ev.occurred_at) filter (where ev.event_type = 'OUT') as salida,
           count(*)::int as marcajes,
           (count(*) filter (where ev.event_type = 'IN'))::int  as entradas,
           (count(*) filter (where ev.event_type = 'OUT'))::int as salidas
    from eventos ev
    group by ev.employee_id, ev.dia
  ), resumen as (
    select d.employee_id,
           count(*)::int as dias,
           coalesce(
             (sum(round(extract(epoch from (d.salida - d.entrada)) / 60))
                filter (where d.entrada is not null and d.salida is not null and d.salida > d.entrada))::bigint,
             0
           )::int as minutos,
           coalesce(sum(d.marcajes),0)::int as marcajes,
           (count(*) filter (where d.entradas <> d.salidas))::int as dias_incompletos
    from por_dia d
    group by d.employee_id
  )
  select emp.id, emp.employee_code, emp.full_name,
         r.dias, r.minutos, r.marcajes, r.dias_incompletos
  from resumen r
  join hr_employees emp on emp.id = r.employee_id
  order by emp.employee_code;
end $$;

revoke all on function
  public.hr_employee_admin_list(uuid),
  public.hr_update_employee(uuid,text,text,date,date),
  public.hr_prenomina(uuid,date,date)
from public, anon;

grant execute on function
  public.hr_employee_admin_list(uuid),
  public.hr_update_employee(uuid,text,text,date,date),
  public.hr_prenomina(uuid,date,date)
to authenticated;


-- ==== 0164_dashboard_pending_followups.sql ====

create table public.dashboard_pending_followups (
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  pending_key text not null check (char_length(pending_key) between 1 and 350),
  assignee_user_id uuid,
  note text not null default '' check (char_length(note) <= 2000),
  primary key (legal_entity_id, pending_key)
);

alter table public.dashboard_pending_followups enable row level security;

create function public.can_access_dashboard_followup(p_entity uuid, p_edit boolean, p_assignee uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from public.legal_entities e
    join public.memberships m on m.organization_id = e.organization_id
    left join public.membership_entity_permissions ep
      on ep.membership_id = m.id and ep.organization_id = e.organization_id and ep.legal_entity_id = e.id
    where e.id = p_entity and m.user_id = auth.uid() and m.status = 'active'
      and (not p_edit or m.role in ('owner', 'admin'))
      and (case when p_edit then coalesce(ep.can_edit, true) else coalesce(ep.can_view, true) end)
      and (p_assignee is null or exists (
        select 1 from public.memberships a
        left join public.membership_entity_permissions ap
          on ap.membership_id = a.id and ap.organization_id = e.organization_id and ap.legal_entity_id = e.id
        where a.organization_id = e.organization_id and a.user_id = p_assignee
          and a.status = 'active' and coalesce(ap.can_view, true)
      ))
  );
$$;

revoke all on function public.can_access_dashboard_followup(uuid, boolean, uuid) from public;
grant execute on function public.can_access_dashboard_followup(uuid, boolean, uuid) to authenticated;
grant select, insert, update on public.dashboard_pending_followups to authenticated;

create policy dashboard_followup_read on public.dashboard_pending_followups for select to authenticated
  using (public.can_access_dashboard_followup(legal_entity_id, false, null));

create policy dashboard_followup_insert on public.dashboard_pending_followups for insert to authenticated
  with check (public.can_access_dashboard_followup(legal_entity_id, true, assignee_user_id));

create policy dashboard_followup_update on public.dashboard_pending_followups for update to authenticated
  using (public.can_access_dashboard_followup(legal_entity_id, true, null))
  with check (public.can_access_dashboard_followup(legal_entity_id, true, assignee_user_id));

create function public.dashboard_followup_members(p_entity uuid)
returns table (user_id uuid, full_name text)
language sql stable security definer set search_path = ''
as $$
  select m.user_id, coalesce(
    nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
    u.email::text,
    m.user_id::text
  ) as full_name
  from public.legal_entities e
  join public.memberships m on m.organization_id = e.organization_id
  join auth.users u on u.id = m.user_id
  left join public.membership_entity_permissions ep
    on ep.membership_id = m.id and ep.legal_entity_id = e.id
  where e.id = p_entity and m.status = 'active' and coalesce(ep.can_view, true)
    and public.can_access_dashboard_followup(p_entity, true, null)
  order by 2, m.user_id;
$$;

revoke all on function public.dashboard_followup_members(uuid) from public;
grant execute on function public.dashboard_followup_members(uuid) to authenticated;


-- ==== 0165_dashboard_pending_progress.sql ====

alter table public.dashboard_pending_followups
  add column progress text not null default 'todo'
    check (progress in ('todo', 'in_progress', 'waiting', 'attended')),
  add column commitment_date date,
  add column progress_reason text not null default ''
    check (char_length(progress_reason) <= 2000 and (progress <> 'waiting' or btrim(progress_reason) <> ''));

create function public.update_dashboard_pending_progress(
  p_entity uuid, p_key text, p_progress text, p_reason text, p_commitment date
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.can_access_dashboard_followup(p_entity, false, null) then
    raise exception 'Acceso denegado' using errcode = '42501';
  end if;

  update public.dashboard_pending_followups
  set progress = p_progress, progress_reason = coalesce(btrim(p_reason), ''),
      commitment_date = p_commitment
  where legal_entity_id = p_entity and pending_key = p_key
    and (assignee_user_id = auth.uid() or public.can_access_dashboard_followup(p_entity, true, null));

  if not found then
    raise exception 'Seguimiento no disponible para este usuario' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.update_dashboard_pending_progress(uuid, text, text, text, date) from public;
grant execute on function public.update_dashboard_pending_progress(uuid, text, text, text, date) to authenticated;


-- ==== 0166_sat_worker_queue.sql ====

alter table public.sat_initial_download_requests
  add column sat_request_id text,
  add column worker_lease uuid,
  add column lease_until timestamptz,
  add column next_attempt_at timestamptz not null default now(),
  add column worker_attempts integer not null default 0,
  add column worker_error text,
  add column package_paths text[] not null default '{}';

insert into storage.buckets (id, name, public, allowed_mime_types)
values ('sat-download-packages', 'sat-download-packages', false, array['application/zip']);

create function public.claim_initial_sat_download()
returns setof public.sat_initial_download_requests
language sql set search_path = ''
as $$
  with candidate as (
    select r.id
    from public.sat_initial_download_requests r
    join public.sat_credentials c on c.id = r.credential_id
      and c.legal_entity_id = r.legal_entity_id and c.organization_id = r.organization_id
    where c.credential_type = 'fiel' and c.status = 'active'
      and (r.status = 'awaiting_worker' or (r.status = 'running' and r.lease_until <= now()))
      and r.next_attempt_at <= now()
    order by r.next_attempt_at, r.created_at, r.id
    limit 1 for update of r skip locked
  )
  update public.sat_initial_download_requests r
  set status = 'running', worker_lease = gen_random_uuid(),
      lease_until = now() + interval '15 minutes',
      worker_attempts = r.worker_attempts + 1
  from candidate where r.id = candidate.id
  returning r.*;
$$;

revoke all on function public.claim_initial_sat_download() from public, anon, authenticated;
grant execute on function public.claim_initial_sat_download() to service_role;


-- ==== 0167_flujo_config.sql ====
/**
 * 0167 — Configuración de flujo de efectivo en el catálogo de cuentas
 * ---------------------------------------------------------------------------
 * Sustituye la heurística de nombre (esEfectivo por «bancos/caja/efectivo») por una
 * clasificación explícita y configurable en `chart_of_accounts`:
 *
 *   - `es_efectivo`    : la cuenta es efectivo o equivalente (caja, bancos, equivalentes).
 *   - `actividad_flujo`: actividad del flujo (operación / inversión / financiamiento).
 *                        `null` = usar reglas por tipo de cuenta y, si no hay evidencia,
 *                        marcar `requiere_clasificacion`.
 *
 * No se asume que toda cuenta bancaria o de inversión sea un equivalente de efectivo: la
 * marca es explícita y queda en false por defecto.
 */

alter table public.chart_of_accounts
  add column if not exists es_efectivo boolean not null default false;

alter table public.chart_of_accounts
  add column if not exists actividad_flujo text;

alter table public.chart_of_accounts
  drop constraint if exists chart_of_accounts_actividad_flujo_check;

alter table public.chart_of_accounts
  add constraint chart_of_accounts_actividad_flujo_check
  check (actividad_flujo is null or actividad_flujo in ('operacion', 'inversion', 'financiamiento'));


-- ==== 0168_clasificacion_balance.sql ====
/**
 * 0168 — Clasificación configurable de la posición de balance
 * ---------------------------------------------------------------------------
 * Sustituye las heurísticas de nombre de `calcularRazonesFinancieras` por una clasificación
 * explícita en `chart_of_accounts` para la posición de balance:
 *
 *   efectivo | cxc | inventario | activo_corriente | activo_no_corriente
 *   cxp | pasivo_corriente | pasivo_no_corriente
 *
 * `null` = sin configurar; en ese caso se usa la heurística anterior (comportamiento histórico
 * preservado, sin cambios silenciosos).
 */

alter table public.chart_of_accounts
  add column if not exists clasificacion_balance text;

alter table public.chart_of_accounts
  drop constraint if exists chart_of_accounts_clasificacion_balance_check;

alter table public.chart_of_accounts
  add constraint chart_of_accounts_clasificacion_balance_check
  check (clasificacion_balance is null or clasificacion_balance in (
    'efectivo', 'cxc', 'inventario', 'activo_corriente', 'activo_no_corriente',
    'cxp', 'pasivo_corriente', 'pasivo_no_corriente'
  ));


-- ==== 0169_bank_account_links.sql ====
/**
 * 0169 — Correspondencia bancaria-contable (bank_account_links)
 * ---------------------------------------------------------------------------
 * Vincula cada cuenta bancaria a una cuenta contable del catálogo, con:
 *   - Historial e inmutabilidad (no se elimina, se cierra con valid_to).
 *   - Cardinalidad N:1 (varios bancos → una cuenta contable), 1 banco → 1 cuenta vigente.
 *   - No superposición temporal (exclusion constraint por cuenta bancaria).
 *   - Integridad multiempresa vía FKs compuestas (org + entidad), protegida también
 *     ante cambios posteriores en los registros relacionados.
 *   - RLS con el mismo patrón genérico del resto del esquema.
 */

create extension if not exists btree_gist;

create table public.bank_account_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  bank_account_id uuid not null,
  account_id uuid not null,
  currency text not null default 'MXN' check (currency in ('MXN', 'USD', 'EUR')),
  valid_from date not null default current_date,
  valid_to date,
  motivo text,
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

-- Índices únicos para las FKs compuestas (permiten referenciar (org, entidad, id)).
create unique index if not exists uq_bank_accounts_org_entity_id
  on public.bank_accounts(organization_id, legal_entity_id, id);
create unique index if not exists uq_chart_of_accounts_org_entity_id
  on public.chart_of_accounts(organization_id, legal_entity_id, id);

-- FKs compuestas: garantizan misma organización y entidad del banco y de la cuenta,
-- incluso ante cambios posteriores en esos registros (on delete restrict protege el historial).
alter table public.bank_account_links
  add constraint bank_account_links_bank_fk
    foreign key (organization_id, legal_entity_id, bank_account_id)
    references public.bank_accounts(organization_id, legal_entity_id, id) on delete restrict;
alter table public.bank_account_links
  add constraint bank_account_links_account_fk
    foreign key (organization_id, legal_entity_id, account_id)
    references public.chart_of_accounts(organization_id, legal_entity_id, id) on delete restrict;

-- Protección temporal: una cuenta bancaria no puede tener dos correspondencias vigentes
-- que se superpongan en el tiempo. valid_to NULL se interpreta como "sin fin".
alter table public.bank_account_links
  add constraint bank_account_links_no_overlap
  exclude using gist (
    bank_account_id with =,
    daterange(valid_from, coalesce(valid_to, 'infinity'::date), '[)') with &&
  );

-- Guard: inmutabilidad + validación de moneda.
create or replace function public.guard_bank_account_link()
returns trigger language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  v_currency text;
begin
  if tg_op = 'DELETE' then
    raise exception 'La correspondencia bancaria es inmutable; ciérrela con valid_to.';
  end if;

  if tg_op = 'INSERT' then
    select currency into v_currency from public.bank_accounts where id = new.bank_account_id;
    if v_currency is not null and v_currency <> new.currency then
      raise exception 'La moneda del vínculo (%) no coincide con la de la cuenta bancaria (%).', new.currency, v_currency;
    end if;
    return new;
  end if;

  -- UPDATE: si ya está cerrada, ningún cambio es válido. Si está abierta, sólo se puede
  -- cerrar (valid_to) y registrar motivo; la identidad es inmutable.
  if old.valid_to is not null then
    raise exception 'No se puede modificar una correspondencia ya cerrada.';
  end if;
  if old.bank_account_id is distinct from new.bank_account_id
     or old.account_id is distinct from new.account_id
     or old.organization_id is distinct from new.organization_id
     or old.legal_entity_id is distinct from new.legal_entity_id
     or old.valid_from is distinct from new.valid_from
     or old.currency is distinct from new.currency then
    raise exception 'La correspondencia es inmutable; cree una nueva para cambiar la cuenta contable.';
  end if;
  return new;
end $$;

create trigger bank_account_link_guard
  before insert or update or delete on public.bank_account_links
  for each row execute function public.guard_bank_account_link();

-- RLS: mismo patrón genérico. Sin política de DELETE (historial inmutable).
alter table public.bank_account_links enable row level security;
create policy bank_account_links_select_member on public.bank_account_links
  for select to authenticated using (public.is_org_member(organization_id));
create policy bank_account_links_insert_writer on public.bank_account_links
  for insert to authenticated with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));
create policy bank_account_links_update_writer on public.bank_account_links
  for update to authenticated
  using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

revoke delete on public.bank_account_links from authenticated, anon;


-- ==== 0179_cfdi_concepto_cuenta.sql ====
-- ============================================================================
-- KONTIA — Migración 0179: clasificación contable por concepto CFDI
-- ----------------------------------------------------------------------------
-- JUSTIFICACIÓN: la clasificación CONTABLE de cada concepto del CFDI (cuenta de
-- gasto/costo asignada) no se persistía en ninguna tabla. `expenses` guarda las
-- partidas distribuidas, no el concepto del XML. Para la clasificación asistida
-- (Entregable 1B.3) se necesita persistir la cuenta por `cfdi_conceptos`, separada
-- de la clasificación FISCAL (`naturaleza_confirmada`, que ya existía).
--
-- No se sobrescribe silenciosamente: se conserva origen y autor de la confirmación.
-- ============================================================================

alter table public.cfdi_conceptos
  add column if not exists cuenta_id uuid references public.chart_of_accounts (id),
  add column if not exists cuenta_origen text
    check (cuenta_origen in ('historial', 'confirmada', 'manual')),
  add column if not exists cuenta_confirmado_por uuid references auth.users (id),
  add column if not exists cuenta_confirmado_en timestamptz;

comment on column public.cfdi_conceptos.cuenta_id is
  'Cuenta contable (gasto/costo) asignada al concepto. Independiente de naturaleza_confirmada (fiscal).';
comment on column public.cfdi_conceptos.cuenta_origen is
  'Origen de la asignación: historial (clave), confirmada (revisión humana) o manual.';


-- ==== 0180_cuenta_por_defecto.sql ====
-- ============================================================================
-- KONTIA — Migración 0180: cuentas por defecto (automatización de pólizas)
-- ----------------------------------------------------------------------------
-- JUSTIFICACIÓN: para "automatizar pólizas" (objetivo del onboarding) se necesita un mapeo
-- configurable de "tipo de operación → cuenta contable". Hoy no existe: cada póliza se arma
-- pidiendo la cuenta manualmente. Esta tabla es la fuente de la propuesta automática de cuentas.
-- ============================================================================

create table if not exists public.cuenta_por_defecto (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  tipo text not null check (tipo in (
    'iva_acreditable', 'iva_trasladado', 'gasto_general', 'ingresos',
    'proveedores', 'clientes', 'retencion_isr', 'retencion_iva'
  )),
  cuenta_id uuid not null references public.chart_of_accounts (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cuenta_por_defecto_unica unique (legal_entity_id, tipo)
);

comment on table public.cuenta_por_defecto is
  'Cuentas contables por defecto por tipo de operación. Fuente de la propuesta automática de pólizas.';

create index if not exists cuenta_por_defecto_entity_idx
  on public.cuenta_por_defecto (legal_entity_id);

alter table public.cuenta_por_defecto enable row level security;

drop policy if exists cuenta_por_defecto_select on public.cuenta_por_defecto;
create policy cuenta_por_defecto_select on public.cuenta_por_defecto
  for select using (public.is_org_member(organization_id));

drop policy if exists cuenta_por_defecto_insert on public.cuenta_por_defecto;
create policy cuenta_por_defecto_insert on public.cuenta_por_defecto
  for insert with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists cuenta_por_defecto_update on public.cuenta_por_defecto;
create policy cuenta_por_defecto_update on public.cuenta_por_defecto
  for update using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop trigger if exists cuenta_por_defecto_touch on public.cuenta_por_defecto;
create trigger cuenta_por_defecto_touch
  before update on public.cuenta_por_defecto
  for each row execute function public.touch_updated_at();


-- ==== 0181_centro_operaciones.sql ====
-- ============================================================================
-- KONTIA — Migración 0181: métricas del Centro de Operaciones
-- ----------------------------------------------------------------------------
-- Una sola consulta agrega, por empresa, lo que el contador necesita saber:
-- CFDI, conceptos sin clasificar, pólizas borrador/contabilizadas, banco pendiente.
-- Evita N+1 (un solo RPC en lugar de 5 consultas por empresa).
-- ============================================================================

drop function if exists public.centro_operaciones_metricas(uuid);
create or replace function public.centro_operaciones_metricas(p_org uuid)
returns table (
  entity_id uuid,
  rfc text,
  nombre text,
  cfdi_total bigint,
  cfdi_sin_clasificar bigint,
  polizas_borrador bigint,
  polizas_contabilizadas bigint,
  banco_pendiente bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select
    e.id as entity_id,
    e.rfc,
    e.legal_name as nombre,
    coalesce((select count(*) from public.cfdi_documents d
      where d.organization_id = p_org and d.legal_entity_id = e.id), 0)::bigint,
    coalesce((select count(*) from public.cfdi_conceptos c
      where c.organization_id = p_org and c.legal_entity_id = e.id and c.cuenta_id is null), 0)::bigint,
    coalesce((select count(*) from public.journal_entries j
      where j.organization_id = p_org and j.legal_entity_id = e.id and j.status = 'draft'), 0)::bigint,
    coalesce((select count(*) from public.journal_entries j
      where j.organization_id = p_org and j.legal_entity_id = e.id and j.status = 'posted'), 0)::bigint,
    coalesce((select count(*) from public.bank_transactions b
      where b.organization_id = p_org and b.legal_entity_id = e.id and b.status = 'pending'), 0)::bigint
  from public.legal_entities e
  where e.organization_id = p_org
    and public.is_org_member(p_org)
  order by e.legal_name;
$$;

comment on function public.centro_operaciones_metricas(uuid) is
  'Métricas por empresa para el Centro de Operaciones (CFDI, clasificación, pólizas, banco).';

revoke all on function public.centro_operaciones_metricas(uuid) from public;
revoke all on function public.centro_operaciones_metricas(uuid) from anon;
grant execute on function public.centro_operaciones_metricas(uuid) to authenticated;


-- ==== 0182_centro_operaciones_fiscal.sql ====
-- ============================================================================
-- KONTIA — Migración 0182: dimensión fiscal del Centro de Operaciones
-- ----------------------------------------------------------------------------
-- Añade "obligaciones pendientes" (por declarar) al RPC de métricas, para que el
-- Centro de Operaciones cubra las TRES dimensiones: operativo, contable y fiscal.
-- Reutiliza `tax_obligations`; no duplica el cálculo fiscal (vive en calculoImpuestosService).
-- ============================================================================

drop function if exists public.centro_operaciones_metricas(uuid);

create or replace function public.centro_operaciones_metricas(p_org uuid)
returns table (
  entity_id uuid,
  rfc text,
  nombre text,
  cfdi_total bigint,
  cfdi_sin_clasificar bigint,
  polizas_borrador bigint,
  polizas_contabilizadas bigint,
  banco_pendiente bigint,
  obligaciones_pendientes bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select
    e.id as entity_id,
    e.rfc,
    e.legal_name as nombre,
    coalesce((select count(*) from public.cfdi_documents d
      where d.organization_id = p_org and d.legal_entity_id = e.id), 0)::bigint,
    coalesce((select count(*) from public.cfdi_conceptos c
      where c.organization_id = p_org and c.legal_entity_id = e.id and c.cuenta_id is null), 0)::bigint,
    coalesce((select count(*) from public.journal_entries j
      where j.organization_id = p_org and j.legal_entity_id = e.id and j.status = 'draft'), 0)::bigint,
    coalesce((select count(*) from public.journal_entries j
      where j.organization_id = p_org and j.legal_entity_id = e.id and j.status = 'posted'), 0)::bigint,
    coalesce((select count(*) from public.bank_transactions b
      where b.organization_id = p_org and b.legal_entity_id = e.id and b.status = 'pending'), 0)::bigint,
    coalesce((select count(*) from public.tax_obligations o
      where o.organization_id = p_org and o.legal_entity_id = e.id
        and o.status in ('pendiente', 'calculada', 'revisada')), 0)::bigint
  from public.legal_entities e
  where e.organization_id = p_org
    and public.is_org_member(p_org)
  order by e.legal_name;
$$;

comment on function public.centro_operaciones_metricas(uuid) is
  'Métricas por empresa para el Centro de Operaciones (operativo, contable y fiscal).';

revoke all on function public.centro_operaciones_metricas(uuid) from public;
revoke all on function public.centro_operaciones_metricas(uuid) from anon;
grant execute on function public.centro_operaciones_metricas(uuid) to authenticated;


-- ==== 0183_descarga_por_periodo.sql ====
-- ============================================================================
-- KONTIA — Migración 0183: descarga por período (plan = horizonte, usuario = rango)
-- ----------------------------------------------------------------------------
-- Antes el plan decidía el rango completo y el cliente no elegía fechas. Ahora:
--   · el PLAN define el HORIZONTE máximo de historia (validado en servidor);
--   · el USUARIO elige el período (lo nuevo / un mes / un rango) dentro del horizonte;
--   · idempotencia por período (unique ya existente: entity+credential+direction+desde+hasta).
-- ============================================================================

create or replace function public.sat_ultima_descarga(p_org uuid, p_entity uuid)
returns date
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select max(r.date_to)
  from public.sat_initial_download_requests r
  where r.organization_id = p_org
    and r.legal_entity_id = p_entity
    and r.status = 'completed'
    and public.is_org_member(p_org);
$$;

create or replace function public.preparar_descarga(
  p_org uuid,
  p_entity uuid,
  p_credential uuid,
  p_desde date,
  p_hasta date,
  p_direccion text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  c sat_credentials;
  w jsonb;
  dirs text[];
  resultado jsonb;
begin
  if not coalesce(public.has_org_role(p_org, array['owner','admin','accountant','treasury']), false) then
    raise exception 'Se requiere un rol autorizado para configurar SAT';
  end if;
  if p_desde is null or p_hasta is null or p_desde > p_hasta then
    raise exception 'Rango de fechas inválido: desde debe ser menor o igual que hasta';
  end if;
  w := public.sat_download_window(p_org);
  if not coalesce((w->>'configured')::boolean, false) then
    raise exception 'El contrato no tiene historial de descarga configurado';
  end if;
  if p_desde < (w->>'date_from')::date then
    raise exception 'El rango excede el horizonte de tu plan: tu plan cubre desde %', w->>'date_from';
  end if;
  if p_hasta > (w->>'date_to')::date then
    raise exception 'El rango no puede terminar en el futuro';
  end if;
  if p_direccion is not null and p_direccion not in ('issued','received') then
    raise exception 'Dirección inválida: use issued o received';
  end if;

  select x.* into c
  from public.sat_credentials x
  join public.legal_entities e on e.id = x.legal_entity_id and e.organization_id = p_org and e.rfc = x.rfc
  where x.id = p_credential and x.organization_id = p_org and x.legal_entity_id = p_entity
    and x.status = 'active' and x.consent_given_at is not null
  for share of x;
  if not found then raise exception 'No existe una credencial activa de esta entidad'; end if;
  if c.credential_type = 'ciec' and c.ciec_encrypted is null
     or c.credential_type = 'fiel' and (c.fiel_cer_encrypted is null or c.fiel_key_encrypted is null or c.fiel_password_encrypted is null) then
    raise exception 'Credencial incompleta';
  end if;
  if c.credential_type = 'fiel' and c.fiel_expires_at is not null
     and c.fiel_expires_at < (now() at time zone 'America/Mexico_City')::date then
    raise exception 'La e.firma registrada está vencida';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_org::text, 0));
  dirs := case when p_direccion is null then array['issued','received'] else array[p_direccion] end;

  insert into public.sat_initial_download_requests
    (organization_id, legal_entity_id, credential_id, direction, date_from, date_to, plan_code, status, created_by)
  select p_org, p_entity, p_credential, d.direction, p_desde, p_hasta, w->>'plan_code',
         case when c.credential_type = 'ciec' then 'awaiting_captcha' else 'awaiting_worker' end,
         auth.uid()
  from unnest(dirs) as d(direction)
  on conflict do nothing;

  insert into public.sat_customer_setup (organization_id, legal_entity_id, credential_id, configured_by)
  values (p_org, p_entity, p_credential, auth.uid())
  on conflict (organization_id) do update
    set legal_entity_id = excluded.legal_entity_id,
        credential_id = excluded.credential_id,
        configured_by = excluded.configured_by,
        configured_at = now();

  select jsonb_build_object(
    'desde', p_desde,
    'hasta', p_hasta,
    'requests', coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'direction', r.direction, 'status', r.status)), '[]'::jsonb)
  )
  into resultado
  from public.sat_initial_download_requests r
  where r.organization_id = p_org
    and r.legal_entity_id = p_entity
    and r.credential_id = p_credential
    and r.date_from = p_desde
    and r.date_to = p_hasta;
  return resultado;
end $$;

revoke all on function public.sat_ultima_descarga(uuid, uuid), public.preparar_descarga(uuid, uuid, uuid, date, date, text) from public, anon;
grant execute on function public.sat_ultima_descarga(uuid, uuid), public.preparar_descarga(uuid, uuid, uuid, date, date, text) to authenticated;


-- ==== 0184_cierre_mensual.sql ====
-- ============================================================================
-- KONTIA — Migración 0184: estado del cierre mensual por empresa y período
-- ----------------------------------------------------------------------------
-- Mide la EVIDENCIA del período (no pantallas visitadas) para alimentar el cierre guiado:
-- CFDI, clasificación, pólizas, banco y obligaciones fiscales.
-- ============================================================================

create or replace function public.cierre_mensual_estado(p_org uuid, p_entity uuid, p_year int, p_month int)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare
  r jsonb;
begin
  if not coalesce(public.is_org_member(p_org), false) then
    raise exception 'Sin acceso a la organización';
  end if;
  select jsonb_build_object(
    'cfdi_total', (
      select count(*) from public.cfdi_documents d
      where d.organization_id = p_org and d.legal_entity_id = p_entity
        and extract(year from d.issue_date) = p_year and extract(month from d.issue_date) = p_month
    ),
    'cfdi_sin_clasificar', (
      select count(*) from public.cfdi_conceptos c
      join public.cfdi_documents d on d.id = c.cfdi_document_id
        and d.organization_id = p_org and d.legal_entity_id = p_entity
        and extract(year from d.issue_date) = p_year and extract(month from d.issue_date) = p_month
      where c.cuenta_id is null
    ),
    'polizas_borrador', (
      select count(*) from public.journal_entries j
      where j.organization_id = p_org and j.legal_entity_id = p_entity and j.status = 'draft'
        and extract(year from j.entry_date) = p_year and extract(month from j.entry_date) = p_month
    ),
    'polizas_contabilizadas', (
      select count(*) from public.journal_entries j
      where j.organization_id = p_org and j.legal_entity_id = p_entity and j.status = 'posted'
        and extract(year from j.entry_date) = p_year and extract(month from j.entry_date) = p_month
    ),
    'banco_pendiente', (
      select count(*) from public.bank_transactions b
      where b.organization_id = p_org and b.legal_entity_id = p_entity and b.status = 'pending'
        and extract(year from b.transaction_date) = p_year and extract(month from b.transaction_date) = p_month
    ),
    'obligaciones_pendientes', (
      select count(*) from public.tax_obligations o
      where o.organization_id = p_org and o.legal_entity_id = p_entity
        and o.period_year = p_year and o.period_month = p_month
        and o.status in ('pendiente', 'calculada', 'revisada')
    )
  ) into r;
  return r;
end $$;

revoke all on function public.cierre_mensual_estado(uuid, uuid, int, int) from public, anon;
grant execute on function public.cierre_mensual_estado(uuid, uuid, int, int) to authenticated;


-- ==== 0185_clasificacion_masiva_claves.sql ====
-- 0185 — Clasificación masiva de claves (bien/servicio) por descripción del CFDI
-- ---------------------------------------------------------------------------
-- Clasifica de forma conservadora SOLO las claves con señal clara en la descripción.
-- Las ambiguas (p. ej. "Nota de Crédito") quedan `classification_pending` para revisión.
-- Idempotente: `on conflict (clave) do nothing` y solo toca conceptos sin naturaleza.

insert into sat_clave_clasificacion (clave, naturaleza, origen, justificacion, autorizado_en, vigente_desde)
select x.clave, x.naturaleza, 'revision_contable', 'Clasificacion masiva por descripcion del CFDI', now(), '2026-01-01'
from (
  select clave_prodserv as clave,
    case
      when d ~* '(servicio|honorari|asesor|consultor|reparaci|mantenimiento|instalaci|arrendamiento|telecomunicac|comision|capacitaci|limpieza|vigilancia|contabilidad|auditor|tramite|licencia|suscripci|membresia|cuota|uso del servicio|plataforma|flete)' then 'servicio'
      when d ~* '(filtro|tubo|cable|motor|capacitor|cople|tornillo|empaque|pintura|pemex|magna|combustible|gasolina|gas|diesel|aceite|refacc|pieza|material|repelente|herramienta|valvula|manometro|soldar|cobre|tee|aislante|abrazadera|cinta|guante|botas)' then 'bien'
    end as naturaleza
  from (
    select clave_prodserv, max(descripcion_cfdi) as d
    from cfdi_conceptos
    where naturaleza_confirmada is null
      and (clasificacion_estado is null or clasificacion_estado = 'classification_pending')
    group by 1
  ) t
) x
where x.naturaleza is not null
on conflict (clave) do nothing;

update cfdi_conceptos c
set clasificacion_estado = 'classification_confirmed',
    clasificacion_naturaleza = k.naturaleza,
    naturaleza_confirmada = k.naturaleza,
    clasificado_en = now()
from sat_clave_clasificacion k
where k.clave = c.clave_prodserv
  and c.naturaleza_confirmada is null;


-- ==== 0186_cierre_clasificacion_bien.sql ====
-- 0186 — Cierre de clasificación: pendientes se asumen `bien`
-- ---------------------------------------------------------------------------
-- Tras 0185 (clasificación por descripción), los conceptos sin señal clara
-- (mayormente "Nota de Crédito") se clasifican como `bien` para eliminar la
-- revisión manual. La nota de crédito no tiene naturaleza propia: hereda la del
-- bien/servicio que revierte; en este negocio (mercancía) se asume bien.
-- Idempotente: solo toca conceptos sin naturaleza.

insert into sat_clave_clasificacion (clave, naturaleza, origen, justificacion, autorizado_en, vigente_desde)
select distinct c.clave_prodserv, 'bien', 'revision_contable',
  'Cierre de clasificacion: sin senal clara se asume bien (negocio de mercancia)',
  now(), date '2026-01-01'
from cfdi_conceptos c
where c.naturaleza_confirmada is null
on conflict (clave) do nothing;

update cfdi_conceptos
set clasificacion_estado = 'classification_confirmed',
    clasificacion_naturaleza = 'bien',
    naturaleza_confirmada = 'bien',
    clasificado_en = now()
where naturaleza_confirmada is null;


-- ==== 0187_correspondencia_rpc.sql ====
/**
 * 0187 — RPC de correspondencia bancaria-contable (antes 0170 en la rama; se
 * renumeró porque main ya usa 0170 para los expedientes de corrección)
 * ---------------------------------------------------------------------------
 * `vincular_cuenta_bancaria` y `desvincular_cuenta_bancaria` hacen el cierre y la creación
 * dentro de UNA transacción con bloqueo (FOR UPDATE) y validación del vínculo esperado (CAS),
 * de modo que dos solicitudes concurrentes no cierren accidentalmente un vínculo ajeno.
 *
 * La autoridad final de integridad es la base (exclusion constraint + trigger de la 0169).
 */

create or replace function public.vincular_cuenta_bancaria(
  p_organization_id uuid,
  p_legal_entity_id uuid,
  p_bank_account_id uuid,
  p_account_id uuid,
  p_motivo text default null,
  p_expected_link_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_actor uuid := auth.uid();
  v_currency text;
  v_link public.bank_account_links%rowtype;
  v_link_id uuid;
begin
  if v_actor is null or not public.has_org_role(p_organization_id, array['owner','admin','accountant','treasury']) then
    raise exception 'No autorizado para vincular cuentas bancarias.';
  end if;

  -- Validación explícita de alcance (las FKs compuestas ya lo garantizan, pero el error es claro).
  if not exists (
    select 1 from public.bank_accounts b
    where b.id = p_bank_account_id and b.organization_id = p_organization_id and b.legal_entity_id = p_legal_entity_id
  ) then
    raise exception 'La cuenta bancaria no pertenece a la organización/entidad indicada.';
  end if;
  if not exists (
    select 1 from public.chart_of_accounts c
    where c.id = p_account_id and c.organization_id = p_organization_id and c.legal_entity_id = p_legal_entity_id
  ) then
    raise exception 'La cuenta contable no pertenece a la organización/entidad indicada.';
  end if;

  select currency into v_currency from public.bank_accounts where id = p_bank_account_id;

  -- Bloquear el vínculo activo (evita carreras) y validar el esperado (CAS).
  select * into v_link from public.bank_account_links
    where bank_account_id = p_bank_account_id and valid_to is null
      and organization_id = p_organization_id and legal_entity_id = p_legal_entity_id
    for update;

  if p_expected_link_id is not null then
    if not found or v_link.id <> p_expected_link_id then
      raise exception 'El vínculo activo cambió (esperado %, actual %); recargue y reintente.',
        p_expected_link_id, case when found then v_link.id else null end;
    end if;
  end if;

  if found then
    if v_link.account_id = p_account_id then
      return jsonb_build_object('id', v_link.id, 'ya_vinculado', true);
    end if;
    update public.bank_account_links
      set valid_to = current_date, motivo = coalesce(p_motivo, 'reemplazado')
      where id = v_link.id;
  end if;

  insert into public.bank_account_links
    (organization_id, legal_entity_id, bank_account_id, account_id, currency, created_by, motivo)
  values (p_organization_id, p_legal_entity_id, p_bank_account_id, p_account_id, v_currency, v_actor, p_motivo)
  returning id into v_link_id;

  return jsonb_build_object('id', v_link_id, 'ya_vinculado', false);
end $$;

create or replace function public.desvincular_cuenta_bancaria(
  p_organization_id uuid,
  p_legal_entity_id uuid,
  p_bank_account_id uuid,
  p_expected_link_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_actor uuid := auth.uid();
  v_link public.bank_account_links%rowtype;
begin
  if v_actor is null or not public.has_org_role(p_organization_id, array['owner','admin','accountant','treasury']) then
    raise exception 'No autorizado para desvincular cuentas bancarias.';
  end if;

  -- La cuenta bancaria debe pertenecer a la organización/entidad autorizadas:
  -- sin esta comprobación, un rol válido en OTRA organización podría cerrar
  -- el vínculo de una cuenta ajena solo conociendo su ID.
  if not exists (
    select 1 from public.bank_accounts b
    where b.id = p_bank_account_id and b.organization_id = p_organization_id and b.legal_entity_id = p_legal_entity_id
  ) then
    raise exception 'La cuenta bancaria no pertenece a la organización/entidad indicada.';
  end if;

  select * into v_link from public.bank_account_links
    where bank_account_id = p_bank_account_id and valid_to is null
      and organization_id = p_organization_id and legal_entity_id = p_legal_entity_id
    for update;

  if not found then
    raise exception 'No hay correspondencia vigente para esta cuenta bancaria.';
  end if;
  if p_expected_link_id is not null and v_link.id <> p_expected_link_id then
    raise exception 'El vínculo activo cambió; recargue y reintente.';
  end if;

  update public.bank_account_links
    set valid_to = current_date, motivo = 'desvinculado'
    where id = v_link.id;

  return jsonb_build_object('id', v_link.id);
end $$;

revoke all on function public.vincular_cuenta_bancaria(uuid,uuid,uuid,uuid,text,uuid) from public, anon;
grant execute on function public.vincular_cuenta_bancaria(uuid,uuid,uuid,uuid,text,uuid) to authenticated;
revoke all on function public.desvincular_cuenta_bancaria(uuid,uuid,uuid,uuid) from public, anon;
grant execute on function public.desvincular_cuenta_bancaria(uuid,uuid,uuid,uuid) to authenticated;


-- ==== 0193_api_keys_lifecycle.sql ====
-- 0193 — Endurecer ciclo de vida de llaves API
--
-- Antes: api_key_usage.key_id era ON DELETE CASCADE, pero la tabla tiene un
-- trigger append-only que rechaza DELETE. Borrar una llave con uso fallaba.
-- Ahora: la llave se revoca con revoked_at (soft revoke). El delete queda
-- restringido si ya hay uso, preservando la evidencia.

alter table public.api_key_usage drop constraint if exists api_key_usage_key_id_fkey;
alter table public.api_key_usage
  add constraint api_key_usage_key_id_fkey
  foreign key (key_id) references public.api_keys(id) on delete restrict;
notify pgrst, 'reload schema';


-- ==== 0194_personal_hardening.sql ====
-- 0194 — Hardening de Personal etapa 2
-- Corrige: lectura/auditoría fuera del lock, baja que reenvía datos viejos,
-- días de prenómina, empleados sin marcajes, fechas de negocio y acciones de
-- auditoría. No calcula dinero ni toca marcajes/auditoría inmutables.

-- 1. Directorio administrativo con fecha de negocio local.
create or replace function public.hr_employee_admin_list(p_entity uuid)
returns table(id uuid, employee_code text, full_name text, hired_on date, left_on date, vigente boolean)
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
  if not coalesce(hr_can(p_entity,'manage'),false) then
    raise exception 'Sin permiso para administrar personal';
  end if;
  return query
  select e.id, e.employee_code, e.full_name, e.hired_on, e.left_on,
         (e.hired_on <= (clock_timestamp() at time zone 'America/Mexico_City')::date
          and (e.left_on is null or e.left_on >= (clock_timestamp() at time zone 'America/Mexico_City')::date))
  from hr_employees e
  where e.legal_entity_id = p_entity
  order by (e.left_on is not null), e.employee_code;
end $$;

-- 2. Edición con lectura bloqueada y auditoría consistente.
create or replace function public.hr_update_employee(
  p_employee uuid,
  p_code text,
  p_name text,
  p_hired date,
  p_left date
) returns void
language plpgsql security definer set search_path=public,pg_catalog as $$
declare
  anterior hr_employees;
  v_org uuid;
  v_entity uuid;
  v_code text := upper(btrim(coalesce(p_code,'')));
  v_name text := btrim(coalesce(p_name,''));
begin
  -- Sólo se lee la entidad para autorizar; el registro se relee DESPUÉS del lock.
  select legal_entity_id, organization_id into v_entity, v_org
    from hr_employees where id = p_employee;
  if not found then raise exception 'Trabajador inexistente'; end if;
  if not coalesce(hr_can(v_entity,'manage'),false) then
    raise exception 'Sin permiso para administrar personal';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('hr:'||v_entity::text,0));
  select * into anterior from hr_employees where id = p_employee for update;
  if not found then raise exception 'Trabajador inexistente'; end if;

  if length(v_code) not between 1 and 40 then raise exception 'Código de trabajador inválido'; end if;
  if length(v_name) not between 3 and 200 then raise exception 'Nombre del trabajador inválido'; end if;
  if p_hired is null or p_hired > (clock_timestamp() at time zone 'America/Mexico_City')::date then
    raise exception 'Fecha de ingreso inválida';
  end if;
  if p_left is not null and p_left < p_hired then
    raise exception 'La baja no puede ser anterior al ingreso';
  end if;

  if exists(select 1 from hr_employees
    where legal_entity_id = v_entity and employee_code = v_code and id <> p_employee) then
    raise exception 'Código de trabajador ya registrado';
  end if;

  -- No escribir ni auditar un guardado sin cambios.
  if anterior.employee_code = v_code
     and anterior.full_name = v_name
     and anterior.hired_on = p_hired
     and anterior.left_on is not distinct from p_left then
    return;
  end if;

  update hr_employees
     set employee_code = v_code, full_name = v_name, hired_on = p_hired, left_on = p_left
   where id = p_employee;

  insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id,detail)
  values(v_org, v_entity, auth.uid(), 'employee_updated', p_employee,
    jsonb_build_object(
      'before', jsonb_build_object('employee_code',anterior.employee_code,'full_name',anterior.full_name,'hired_on',anterior.hired_on,'left_on',anterior.left_on),
      'after', jsonb_build_object('employee_code',v_code,'full_name',v_name,'hired_on',p_hired,'left_on',p_left)
    ));

  if anterior.left_on is null and p_left is not null then
    insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id)
    values(v_org,v_entity,auth.uid(),'employee_terminated',p_employee);
  elsif anterior.left_on is not null and p_left is null then
    insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id)
    values(v_org,v_entity,auth.uid(),'employee_rehired',p_employee);
  end if;
end $$;

-- 3. Baja/reingreso sin reenviar nombre/código/ingreso desde la fila cacheada.
create or replace function public.hr_set_employee_status(p_employee uuid, p_left date)
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare anterior hr_employees; v_org uuid; v_entity uuid;
begin
  select legal_entity_id, organization_id into v_entity, v_org
    from hr_employees where id=p_employee;
  if not found then raise exception 'Trabajador inexistente'; end if;
  if not coalesce(hr_can(v_entity,'manage'),false) then raise exception 'Sin permiso para administrar personal'; end if;
  perform pg_advisory_xact_lock(hashtextextended('hr:'||v_entity::text,0));
  select * into anterior from hr_employees where id=p_employee for update;
  if not found then raise exception 'Trabajador inexistente'; end if;
  if p_left is distinct from anterior.left_on and p_left is not null and p_left < anterior.hired_on then
    raise exception 'La baja no puede ser anterior al ingreso';
  end if;
  if p_left is not distinct from anterior.left_on then return; end if;
  update hr_employees set left_on=p_left where id=p_employee;
  insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id,detail)
  values(v_org,v_entity,auth.uid(),'employee_updated',p_employee,
    jsonb_build_object('before',jsonb_build_object('left_on',anterior.left_on),'after',jsonb_build_object('left_on',p_left)));
  if anterior.left_on is null and p_left is not null then
    insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id)
    values(v_org,v_entity,auth.uid(),'employee_terminated',p_employee);
  elsif anterior.left_on is not null and p_left is null then
    insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id)
    values(v_org,v_entity,auth.uid(),'employee_rehired',p_employee);
  end if;
end $$;

-- 4. Prenómina: fecha local, días con entrada y trabajadores sin marcajes.
create or replace function public.hr_prenomina(p_entity uuid, p_from date, p_to date)
returns table(employee_id uuid, employee_code text, full_name text, dias integer, minutos integer, marcajes integer, dias_incompletos integer)
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
  if not coalesce(hr_can(p_entity,'view'),false) then raise exception 'Sin acceso a personal'; end if;
  if p_from is null or p_to is null or p_from > p_to then raise exception 'Periodo inválido'; end if;
  if (p_to - p_from) > 92 then raise exception 'El periodo no puede exceder 93 días'; end if;

  return query
  with eventos as (
    select e.employee_id, e.event_type, e.occurred_at,
           (e.occurred_at at time zone 'America/Mexico_City')::date as dia
    from hr_attendance_events e
    where e.legal_entity_id = p_entity
      and e.occurred_at >= (p_from::timestamp at time zone 'America/Mexico_City')
      and e.occurred_at <  ((p_to + 1)::timestamp at time zone 'America/Mexico_City')
  ), por_dia as (
    select ev.employee_id, ev.dia,
           min(ev.occurred_at) filter (where ev.event_type='IN') as entrada,
           max(ev.occurred_at) filter (where ev.event_type='OUT') as salida,
           count(*)::int as marcajes,
           (count(*) filter (where ev.event_type='IN'))::int as entradas,
           (count(*) filter (where ev.event_type='OUT'))::int as salidas
    from eventos ev group by ev.employee_id, ev.dia
  ), resumen as (
    select d.employee_id,
           (count(*) filter (where d.entradas > 0))::int as dias,
           coalesce((sum(round(extract(epoch from (d.salida-d.entrada))/60))
             filter (where d.entrada is not null and d.salida is not null and d.salida>d.entrada))::bigint,0)::int as minutos,
           coalesce(sum(d.marcajes),0)::int as marcajes,
           (count(*) filter (where d.entradas > 0 and d.entradas <> d.salidas))::int as dias_incompletos
    from por_dia d group by d.employee_id
  )
  select e.id, e.employee_code, e.full_name,
         coalesce(r.dias,0), coalesce(r.minutos,0), coalesce(r.marcajes,0), coalesce(r.dias_incompletos,0)
  from hr_employees e
  left join resumen r on r.employee_id=e.id
  where e.legal_entity_id=p_entity
    and e.hired_on <= p_to
    and (e.left_on is null or e.left_on >= p_from)
  order by e.employee_code;
end $$;

-- 5. Directorio de marcajes con fecha local (misma semántica que admin/prenómina).
create or replace function public.hr_clock_directory(p_entity uuid)
returns table(id uuid, employee_code text, full_name text, last_event text, last_at timestamptz)
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
  if not (coalesce(hr_can(p_entity,'clock'),false) or coalesce(hr_can(p_entity,'view'),false)) then
    raise exception 'Sin acceso a asistencia';
  end if;
  return query
  select e.id,e.employee_code,e.full_name,a.event_type,a.occurred_at
  from hr_employees e
  left join lateral(select v.event_type,v.occurred_at from hr_attendance_events v
    where v.employee_id=e.id order by v.sequence desc limit 1) a on true
  where e.legal_entity_id=p_entity
    and e.hired_on <= (clock_timestamp() at time zone 'America/Mexico_City')::date
    and (e.left_on is null or e.left_on >= (clock_timestamp() at time zone 'America/Mexico_City')::date)
  order by e.employee_code;
end $$;

-- 6. Alta y marcaje: la fecha de negocio también es local.
create or replace function public.hr_create_employee(p_entity uuid,p_code text,p_name text,p_hired date)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare org uuid; result uuid; existing hr_employees;
begin
  if not coalesce(hr_can(p_entity,'manage'),false) then raise exception 'Sin permiso para administrar personal'; end if;
  if p_hired is null or p_hired>(clock_timestamp() at time zone 'America/Mexico_City')::date then raise exception 'Fecha de ingreso invalida'; end if;
  perform pg_advisory_xact_lock(hashtextextended('hr:'||p_entity::text,0));
  select organization_id into org from legal_entities where id=p_entity;
  select * into existing from hr_employees where legal_entity_id=p_entity and employee_code=upper(btrim(p_code));
  if found then
    if existing.full_name=btrim(p_name) and existing.hired_on=p_hired then return existing.id; end if;
    raise exception 'Codigo de trabajador ya registrado con otros datos';
  end if;
  insert into hr_employees(organization_id,legal_entity_id,employee_code,full_name,hired_on,created_by)
  values(org,p_entity,upper(btrim(p_code)),btrim(p_name),p_hired,auth.uid()) returning id into result;
  insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id) values(org,p_entity,auth.uid(),'employee_created',result);
  return result;
end $$;

create or replace function public.hr_record_clock(p_entity uuid,p_employee uuid,p_type text,p_key uuid)
returns public.hr_attendance_events language plpgsql security definer set search_path=public,pg_catalog as $$
declare employee hr_employees; previous hr_attendance_events; result hr_attendance_events; stamp timestamptz; seq bigint; digest text; d date := (clock_timestamp() at time zone 'America/Mexico_City')::date;
begin
  if not coalesce(hr_can(p_entity,'clock'),false) then raise exception 'Sin permiso para registrar asistencia'; end if;
  if p_key is null or p_type is null or p_type not in ('IN','OUT','BREAK_START','BREAK_END') then raise exception 'Marcaje invalido'; end if;
  perform pg_advisory_xact_lock(hashtextextended('hr:'||p_entity::text,0));
  select * into result from hr_attendance_events where legal_entity_id=p_entity and idempotency_key=p_key;
  if found then
    if result.employee_id<>p_employee or result.event_type<>p_type or result.recorded_by<>auth.uid() then raise exception 'Clave de reintento reutilizada para otra operacion'; end if;
    return result;
  end if;
  select * into employee from hr_employees where id=p_employee and legal_entity_id=p_entity;
  if not found then raise exception 'Trabajador fuera de la entidad'; end if;
  if employee.hired_on>d or (employee.left_on is not null and employee.left_on<d) then raise exception 'Trabajador fuera de vigencia'; end if;
  select * into previous from hr_attendance_events where employee_id=p_employee order by sequence desc limit 1;
  if not coalesce(((previous.id is null or previous.event_type='OUT') and p_type='IN')
   or (previous.event_type in ('IN','BREAK_END') and p_type in ('OUT','BREAK_START'))
   or (previous.event_type='BREAK_START' and p_type='BREAK_END'),false) then raise exception 'Secuencia invalida; revise el ultimo marcaje'; end if;
  stamp:=clock_timestamp(); seq:=coalesce(previous.sequence,0)+1;
  digest:=encode(sha256(convert_to(jsonb_build_object('entity',p_entity,'employee',p_employee,'type',p_type,'at',stamp,'actor',auth.uid(),'sequence',seq,'previous',previous.event_hash)::text,'UTF8')),'hex');
  insert into hr_attendance_events(organization_id,legal_entity_id,employee_id,event_type,occurred_at,recorded_by,idempotency_key,sequence,previous_hash,event_hash)
  values(employee.organization_id,p_entity,p_employee,p_type,stamp,auth.uid(),p_key,seq,previous.event_hash,digest) returning * into result;
  insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id) values(employee.organization_id,p_entity,auth.uid(),'clock',result.id);
  return result;
end $$;

revoke all on function public.hr_set_employee_status(uuid,date) from public,anon;
grant execute on function public.hr_set_employee_status(uuid,date) to authenticated;
notify pgrst,'reload schema';


-- ==== 0195_imss_critico.sql ====
-- 0195 — Correcciones críticas IMSS
-- 1) La prima de riesgo se captura en PORCENTAJE (0.50–15.00), no en tanto por uno.
-- 2) El bimestral guarda por separado la obligación RCV (IMSS) y la de INFONAVIT.

alter table public.imss_registros_patronales
  drop constraint if exists imss_registros_patronales_prima_rt_check;
alter table public.imss_registros_patronales
  add constraint imss_registros_patronales_prima_rt_check
  check (prima_rt >= 0.5 and prima_rt <= 15);
alter table public.imss_calculo_bimestral
  add column if not exists obligation_id_imss uuid references public.tax_obligations(id),
  add column if not exists obligation_id_infonavit uuid references public.tax_obligations(id);
notify pgrst, 'reload schema';


-- ==== 0196_sua_idse_guard.sql ====
-- 0196 — Inmutabilidad y coherencia SUA/IDSE

create or replace function public.sua_archivo_guard()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
begin
  if tg_op = 'DELETE' then raise exception 'Los archivos SUA generados son inmutables; usa estado descartado.'; end if;
  if new.contenido_hash is distinct from old.contenido_hash
     or new.tipo_archivo is distinct from old.tipo_archivo
     or new.nombre_archivo is distinct from old.nombre_archivo
     or new.periodo is distinct from old.periodo
     or new.movimientos_incluidos is distinct from old.movimientos_incluidos
     or new.organization_id is distinct from old.organization_id
     or new.legal_entity_id is distinct from old.legal_entity_id
     or new.generado_por is distinct from old.generado_por
     or new.generado_en is distinct from old.generado_en then
    raise exception 'Los datos del archivo SUA no se pueden modificar.';
  end if;
  if new.estado is distinct from old.estado
     and not (old.estado = 'generado' and new.estado in ('confirmado_cargado', 'descartado')) then
    raise exception 'Transición de estado SUA no permitida: % -> %.', old.estado, new.estado;
  end if;
  return new;
end $$;
drop trigger if exists sua_archivo_guard on public.sua_archivos_generados;
create trigger sua_archivo_guard before update or delete on public.sua_archivos_generados
for each row execute function public.sua_archivo_guard();

create or replace function public.idse_acuse_guard()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare a public.sua_archivos_generados%rowtype; n int;
begin
  if tg_op = 'DELETE' then
    select count(*) into n from public.idse_acuse_movimientos where acuse_id = old.id;
    if n > 0 then raise exception 'No se puede borrar un acuse con movimientos aplicados.'; end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then raise exception 'Un acuse registrado no se modifica; registra otro folio si hace falta.'; end if;
  select * into a from public.sua_archivos_generados where id = new.archivo_generado_id;
  if not found then raise exception 'El archivo del acuse no existe.'; end if;
  if a.organization_id <> new.organization_id or a.legal_entity_id <> new.legal_entity_id then
    raise exception 'El acuse y el archivo pertenecen a organizaciones o entidades distintas.';
  end if;
  if new.registro_patronal_id is not null and a.registro_patronal_id is not null
     and new.registro_patronal_id <> a.registro_patronal_id then
    raise exception 'El registro patronal del acuse no corresponde al archivo.';
  end if;
  return new;
end $$;
drop trigger if exists idse_acuse_guard on public.idse_acuses;
create trigger idse_acuse_guard before insert or update or delete on public.idse_acuses
for each row execute function public.idse_acuse_guard();

create or replace function public.idse_evidencia_guard()
returns trigger language plpgsql as $$
begin
  raise exception 'La evidencia del acuse es append-only.';
end $$;
drop trigger if exists idse_evidencia_guard on public.idse_acuse_evidencias;
create trigger idse_evidencia_guard before update or delete on public.idse_acuse_evidencias
for each row execute function public.idse_evidencia_guard();

create or replace function public.imss_movimiento_acuse_guard()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare a public.idse_acuses%rowtype;
begin
  if new.resultado_acuse_id is null then return new; end if;
  select * into a from public.idse_acuses where id = new.resultado_acuse_id;
  if not found then raise exception 'El acuse del movimiento no existe.'; end if;
  if a.organization_id <> new.organization_id or a.legal_entity_id <> new.legal_entity_id then
    raise exception 'El acuse y el movimiento pertenecen a organizaciones o entidades distintas.';
  end if;
  if a.resultado = 'operado' and new.estado = 'rechazado' then
    raise exception 'El acuse es operado pero el movimiento quedó rechazado.';
  end if;
  if a.resultado = 'rechazado' and new.estado = 'operado' then
    raise exception 'El acuse es rechazado pero el movimiento quedó operado.';
  end if;
  if new.archivo_generado_id is not null and new.archivo_generado_id <> a.archivo_generado_id then
    raise exception 'El movimiento pertenece a otro archivo que el acuse.';
  end if;
  return new;
end $$;
drop trigger if exists imss_movimiento_acuse_guard on public.imss_movimientos_afiliatorios;
create trigger imss_movimiento_acuse_guard before update of estado, resultado_acuse_id on public.imss_movimientos_afiliatorios
for each row execute function public.imss_movimiento_acuse_guard();

notify pgrst, 'reload schema';

