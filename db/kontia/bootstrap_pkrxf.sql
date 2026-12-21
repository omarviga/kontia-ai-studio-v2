-- ============================================================================
-- KONTIA — Bootstrap inicial de acceso y tablas base SAT para Supabase
-- Proyecto destino: pkrxfjuquhfchbwtiqqd
-- ============================================================================
-- Cómo usar:
--   1. Asegúrate de crear (o confirmar) tu usuario en Supabase:
--      Authentication -> Users -> tenant@oxfordacambaro.edu.mx
--   2. Pega y ejecuta este archivo completo en Supabase -> SQL Editor.
--   3. Es idempotente: puedes volver a ejecutarlo sin duplicar datos.
--   4. Incluye las 4 tablas base SAT faltantes (sat_credentials,
--      sat_extraction_jobs, sat_consultas, risk_scores), el esquema de acceso
--      multi-tenant, permisos, onboarding SAT y el alta inicial del usuario.
--   5. Después de esto ya podrás iniciar sesión en KONTIA. Si también requieres
--      el resto de tablas operativas (CFDI, pólizas, bancos, nómina, etc.),
--      ejecuta en orden db/kontia/batch_01.sql .. batch_08.sql.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Núcleo multi-tenant: organizations, memberships, legal_entities
-- ----------------------------------------------------------------------------
create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  plan_tier text not null default 'despacho',
  created_at timestamptz not null default now()
);

create table if not exists public.memberships (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  email text,
  full_name text,
  role text not null check (role in ('owner', 'admin', 'accountant', 'treasury', 'auditor', 'viewer')),
  status text not null default 'active' check (status in ('active', 'invited', 'suspended')),
  created_at timestamptz not null default now(),
  unique (organization_id, user_id)
);

create index if not exists idx_memberships_lookup
  on public.memberships (organization_id, user_id, status);

create index if not exists idx_memberships_user
  on public.memberships (user_id, status);

create table if not exists public.legal_entities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rfc text not null check (char_length(rfc) between 12 and 13),
  legal_name text not null,
  tax_regime text not null default '601',
  fiscal_year int not null default extract(year from now())::int,
  latitud double precision,
  longitud double precision,
  created_at timestamptz not null default now(),
  unique (organization_id, rfc),
  unique (organization_id, id)
);

create index if not exists idx_legal_entities_org
  on public.legal_entities (organization_id, legal_name);

-- ----------------------------------------------------------------------------
-- 2. Funciones de seguridad RLS (SECURITY DEFINER evita recursión en policies)
-- ----------------------------------------------------------------------------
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

create or replace function public.admin_es_kontia()
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select coalesce(((auth.jwt() -> 'app_metadata' ->> 'kontia_admin')::boolean), false);
$$;

revoke all on function public.is_org_member(uuid) from public;
revoke all on function public.has_org_role(uuid, text[]) from public;
grant execute on function public.is_org_member(uuid) to authenticated, anon;
grant execute on function public.has_org_role(uuid, text[]) to authenticated;
grant execute on function public.admin_es_kontia() to authenticated;

-- RLS núcleo multi-tenant
alter table public.organizations enable row level security;
alter table public.memberships enable row level security;
alter table public.legal_entities enable row level security;

drop policy if exists organizations_select_member on public.organizations;
create policy organizations_select_member on public.organizations
  for select to authenticated
  using (public.is_org_member(id));

drop policy if exists organizations_update_admin on public.organizations;
create policy organizations_update_admin on public.organizations
  for update to authenticated
  using (public.has_org_role(id, array['owner','admin']))
  with check (public.has_org_role(id, array['owner','admin']));

drop policy if exists memberships_select_self_or_admin on public.memberships;
create policy memberships_select_self_or_admin on public.memberships
  for select to authenticated
  using (
    user_id = auth.uid()
    or public.has_org_role(organization_id, array['owner','admin'])
  );

drop policy if exists memberships_write_admin on public.memberships;
create policy memberships_write_admin on public.memberships
  for all to authenticated
  using (public.has_org_role(organization_id, array['owner','admin']))
  with check (public.has_org_role(organization_id, array['owner','admin']));

drop policy if exists legal_entities_select_member on public.legal_entities;
create policy legal_entities_select_member on public.legal_entities
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists legal_entities_write_manager on public.legal_entities;
create policy legal_entities_write_manager on public.legal_entities
  for all to authenticated
  using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

grant select, update on public.organizations to authenticated;
grant select, insert, update, delete on public.memberships to authenticated;
grant select, insert, update, delete on public.legal_entities to authenticated;

-- ----------------------------------------------------------------------------
-- 3. Permisos granulares por módulo y por empresa cliente
-- ----------------------------------------------------------------------------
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

create index if not exists membership_module_permissions_org_idx
  on public.membership_module_permissions (organization_id, membership_id);

alter table public.membership_module_permissions enable row level security;

drop policy if exists membership_module_permissions_select on public.membership_module_permissions;
create policy membership_module_permissions_select on public.membership_module_permissions
  for select to authenticated
  using (
    public.has_org_role(organization_id, array['owner','admin'])
    or exists (
      select 1 from public.memberships m
      where m.id = membership_id and m.user_id = auth.uid()
    )
  );

drop policy if exists membership_module_permissions_write on public.membership_module_permissions;
create policy membership_module_permissions_write on public.membership_module_permissions
  for all to authenticated
  using (public.has_org_role(organization_id, array['owner','admin']))
  with check (public.has_org_role(organization_id, array['owner','admin']));

grant select, insert, update, delete on public.membership_module_permissions to authenticated;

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
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

create index if not exists membership_entity_permissions_org_idx
  on public.membership_entity_permissions (organization_id, membership_id);

alter table public.membership_entity_permissions enable row level security;

drop policy if exists membership_entity_permissions_select on public.membership_entity_permissions;
create policy membership_entity_permissions_select on public.membership_entity_permissions
  for select to authenticated
  using (
    public.has_org_role(organization_id, array['owner','admin'])
    or exists (
      select 1 from public.memberships m
      where m.id = membership_id and m.user_id = auth.uid()
    )
  );

drop policy if exists membership_entity_permissions_write on public.membership_entity_permissions;
create policy membership_entity_permissions_write on public.membership_entity_permissions
  for all to authenticated
  using (public.has_org_role(organization_id, array['owner','admin']))
  with check (public.has_org_role(organization_id, array['owner','admin']));

grant select, insert, update, delete on public.membership_entity_permissions to authenticated;

-- ----------------------------------------------------------------------------
-- 4. Las 4 tablas base SAT faltantes (requeridas por batch_01..batch_08.sql)
-- ----------------------------------------------------------------------------
create table if not exists public.sat_credentials (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  rfc text not null check (char_length(rfc) between 12 and 13),
  credential_type text not null check (credential_type in ('ciec', 'fiel')),
  status text not null default 'active' check (status in ('active', 'inactive', 'expired', 'revoked')),
  ciec_encrypted text,
  ciec_iv text,
  ciec_key_version integer not null default 1,
  fiel_cer_path text,
  fiel_cer_encrypted text,
  fiel_cer_iv text,
  fiel_cer_key_version integer,
  fiel_key_encrypted text,
  fiel_key_iv text,
  fiel_key_key_version integer,
  fiel_password_encrypted text,
  fiel_password_iv text,
  fiel_password_key_version integer not null default 1,
  fiel_expires_at date,
  last_used_at timestamptz,
  last_validated_at timestamptz,
  consent_given_at timestamptz,
  consent_version text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

alter table public.sat_credentials enable row level security;

drop policy if exists sat_credentials_select_admin on public.sat_credentials;
create policy sat_credentials_select_admin on public.sat_credentials
  for select to authenticated
  using (public.has_org_role(organization_id, array['owner','admin']));

drop policy if exists sat_credentials_insert_admin on public.sat_credentials;
create policy sat_credentials_insert_admin on public.sat_credentials
  for insert to authenticated
  with check (public.has_org_role(organization_id, array['owner','admin']));

drop policy if exists sat_credentials_update_admin on public.sat_credentials;
create policy sat_credentials_update_admin on public.sat_credentials
  for update to authenticated
  using (public.has_org_role(organization_id, array['owner','admin']))
  with check (public.has_org_role(organization_id, array['owner','admin']));

drop policy if exists sat_credentials_delete_admin on public.sat_credentials;
create policy sat_credentials_delete_admin on public.sat_credentials
  for delete to authenticated
  using (public.has_org_role(organization_id, array['owner','admin']));

grant select, insert, update, delete on public.sat_credentials to authenticated;

create table if not exists public.sat_extraction_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  sat_credential_id uuid references public.sat_credentials(id) on delete set null,
  extraction_type text not null default 'cfdi_received',
  status text not null default 'pending',
  date_from date,
  date_to date,
  total_found integer not null default 0,
  total_processed integer not null default 0,
  error_message text,
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

alter table public.sat_extraction_jobs enable row level security;

drop policy if exists sat_extraction_jobs_select_member on public.sat_extraction_jobs;
create policy sat_extraction_jobs_select_member on public.sat_extraction_jobs
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists sat_extraction_jobs_insert_writer on public.sat_extraction_jobs;
create policy sat_extraction_jobs_insert_writer on public.sat_extraction_jobs
  for insert to authenticated
  with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists sat_extraction_jobs_update_writer on public.sat_extraction_jobs;
create policy sat_extraction_jobs_update_writer on public.sat_extraction_jobs
  for update to authenticated
  using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists sat_extraction_jobs_delete_writer on public.sat_extraction_jobs;
create policy sat_extraction_jobs_delete_writer on public.sat_extraction_jobs
  for delete to authenticated
  using (public.has_org_role(organization_id, array['owner','admin']));

grant select, insert, update, delete on public.sat_extraction_jobs to authenticated;

create table if not exists public.sat_consultas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid,
  sat_credential_id uuid references public.sat_credentials(id) on delete set null,
  consulta_type text not null,
  queried_rfc text,
  status text not null default 'completed',
  result jsonb not null default '{}'::jsonb,
  consulted_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

alter table public.sat_consultas enable row level security;

drop policy if exists sat_consultas_select_auditor on public.sat_consultas;
create policy sat_consultas_select_auditor on public.sat_consultas
  for select to authenticated
  using (public.has_org_role(organization_id, array['owner','admin','auditor']));

grant select on public.sat_consultas to authenticated;

create table if not exists public.risk_scores (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  score numeric(5,2) not null default 0,
  level text not null default 'low',
  risk_level text not null default 'low',
  factors jsonb not null default '[]'::jsonb,
  calculated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

alter table public.risk_scores enable row level security;

drop policy if exists risk_scores_select_member on public.risk_scores;
create policy risk_scores_select_member on public.risk_scores
  for select to authenticated
  using (public.is_org_member(organization_id));

grant select on public.risk_scores to authenticated;

-- ----------------------------------------------------------------------------
-- 5. Caché SAT (incluye persistencia de reglas de deducibilidad por cliente)
--    y listado Art. 69-B
-- ----------------------------------------------------------------------------
create table if not exists public.sat_consulta_cache (
  id uuid primary key default gen_random_uuid(),
  consulta_type text not null check (consulta_type in (
    'rfc', 'opinion_32d', 'buzon', 'declaraciones', 'listado_69b', 'cfdi_uuid'
  )),
  query_key text not null,
  result jsonb not null,
  fetched_at timestamptz not null default now(),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (consulta_type, query_key)
);

create index if not exists idx_sat_cache_lookup
  on public.sat_consulta_cache (consulta_type, query_key);
create index if not exists idx_sat_cache_expiry
  on public.sat_consulta_cache (expires_at);

alter table public.sat_consulta_cache enable row level security;
revoke all on public.sat_consulta_cache from public, anon, authenticated;
grant all on public.sat_consulta_cache to service_role;

create table if not exists public.sat_listas_69b (
  id uuid primary key default gen_random_uuid(),
  rfc text not null,
  nombre_contribuyente text,
  lista_type text not null,
  fecha_publicacion date,
  oficio_global text,
  datos_completos jsonb,
  archivo_fecha date,
  created_at timestamptz not null default now(),
  unique (lista_type, rfc, fecha_publicacion)
);

create index if not exists idx_sat_listas_69b_rfc on public.sat_listas_69b (rfc);
alter table public.sat_listas_69b enable row level security;

drop policy if exists sat_listas_69b_select_auth on public.sat_listas_69b;
create policy sat_listas_69b_select_auth on public.sat_listas_69b
  for select to authenticated
  using (true);

grant select on public.sat_listas_69b to authenticated;

-- ----------------------------------------------------------------------------
-- 6. Configuración de cliente y cuentas bancarias básicas
-- ----------------------------------------------------------------------------
create table if not exists public.client_profiles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  commercial_name text not null default '',
  contact_name text not null default '',
  contact_email text not null default '',
  contact_phone text not null default '',
  postal_code text not null default '',
  street text not null default '',
  colony text not null default '',
  municipality text not null default '',
  state text not null default '',
  economic_activity text not null default '',
  accounting_start date,
  payroll boolean not null default false,
  inventory boolean not null default false,
  notes text not null default '',
  pac_provider text not null default '',
  pac_authorization_ref text not null default '',
  sat_notes text not null default '',
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  unique (organization_id, legal_entity_id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

alter table public.client_profiles enable row level security;

drop policy if exists client_profiles_select_member on public.client_profiles;
create policy client_profiles_select_member on public.client_profiles
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists client_profiles_write_manager on public.client_profiles;
create policy client_profiles_write_manager on public.client_profiles
  for all to authenticated
  using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

grant select, insert, update, delete on public.client_profiles to authenticated;

create table if not exists public.bank_accounts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  bank_name text not null,
  account_number text not null,
  clabe text,
  currency text not null default 'MXN',
  current_balance numeric(19,4) not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (legal_entity_id, account_number),
  unique (organization_id, legal_entity_id, id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

-- Compatibilidad idempotente si bootstrap_pkrxf.sql ya se había ejecutado antes
alter table public.sat_credentials
  add column if not exists last_used_at timestamptz,
  add column if not exists last_validated_at timestamptz,
  add column if not exists consent_version text;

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
        select array_agg(attnum order by ord)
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
        select array_agg(attnum order by ord)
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
        select array_agg(attnum order by ord)
        from unnest(array['lista_type', 'rfc', 'fecha_publicacion']) with ordinality as u(col, ord)
        join pg_attribute a on a.attrelid = 'public.sat_listas_69b'::regclass and a.attname = u.col
      )
  ) then
    alter table public.sat_listas_69b
      add constraint sat_listas_69b_lista_type_rfc_fecha_publicacion_key
      unique (lista_type, rfc, fecha_publicacion);
  end if;
end $$;

alter table public.bank_accounts enable row level security;

drop policy if exists bank_accounts_select_member on public.bank_accounts;
create policy bank_accounts_select_member on public.bank_accounts
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists bank_accounts_write_manager on public.bank_accounts;
create policy bank_accounts_write_manager on public.bank_accounts
  for all to authenticated
  using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

grant select, insert, update, delete on public.bank_accounts to authenticated;

create or replace function public.save_client_profile(p_entity uuid, p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_org uuid;
begin
  select organization_id into v_org from public.legal_entities where id = p_entity;
  if v_org is null then
    raise exception 'Cliente no encontrado';
  end if;
  if not coalesce(public.has_org_role(v_org, array['owner','admin','accountant','treasury']), false) then
    raise exception 'Sin permisos para editar este cliente';
  end if;
  insert into public.client_profiles (
    organization_id, legal_entity_id, commercial_name, contact_name, contact_email,
    contact_phone, postal_code, street, colony, municipality, state, economic_activity,
    accounting_start, payroll, inventory, notes, pac_provider, pac_authorization_ref,
    sat_notes, updated_by, updated_at
  ) values (
    v_org,
    p_entity,
    coalesce(p_payload->>'commercial_name', ''),
    coalesce(p_payload->>'contact_name', ''),
    coalesce(p_payload->>'contact_email', ''),
    coalesce(p_payload->>'contact_phone', ''),
    coalesce(p_payload->>'postal_code', ''),
    coalesce(p_payload->>'street', ''),
    coalesce(p_payload->>'colony', ''),
    coalesce(p_payload->>'municipality', ''),
    coalesce(p_payload->>'state', ''),
    coalesce(p_payload->>'economic_activity', ''),
    nullif(p_payload->>'accounting_start', '')::date,
    coalesce((p_payload->>'payroll')::boolean, false),
    coalesce((p_payload->>'inventory')::boolean, false),
    coalesce(p_payload->>'notes', ''),
    coalesce(p_payload->>'pac_provider', ''),
    coalesce(p_payload->>'pac_authorization_ref', ''),
    coalesce(p_payload->>'sat_notes', ''),
    auth.uid(),
    now()
  )
  on conflict (organization_id, legal_entity_id) do update set
    commercial_name = excluded.commercial_name,
    contact_name = excluded.contact_name,
    contact_email = excluded.contact_email,
    contact_phone = excluded.contact_phone,
    postal_code = excluded.postal_code,
    street = excluded.street,
    colony = excluded.colony,
    municipality = excluded.municipality,
    state = excluded.state,
    economic_activity = excluded.economic_activity,
    accounting_start = excluded.accounting_start,
    payroll = excluded.payroll,
    inventory = excluded.inventory,
    notes = excluded.notes,
    pac_provider = excluded.pac_provider,
    pac_authorization_ref = excluded.pac_authorization_ref,
    sat_notes = excluded.sat_notes,
    updated_by = excluded.updated_by,
    updated_at = now();
end;
$$;

revoke all on function public.save_client_profile(uuid, jsonb) from public, anon;
grant execute on function public.save_client_profile(uuid, jsonb) to authenticated;

create or replace function public.create_onboarding_entity(
  p_org uuid,
  p_rfc text,
  p_name text,
  p_regime text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  result uuid;
begin
  if not coalesce(public.has_org_role(p_org, array['owner','admin']), false) then
    raise exception 'Sólo owner/admin da de alta la entidad';
  end if;
  if upper(btrim(p_rfc)) !~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$'
     or coalesce(length(btrim(p_name)), 0) < 3
     or p_regime not in ('601','603','605','606','608','610','611','612','614','615','616','620','621','622','623','624','625','626') then
    raise exception 'RFC, razón social y régimen requeridos';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text, 0));
  select id into result
  from public.legal_entities
  where organization_id = p_org and rfc = upper(btrim(p_rfc));
  if found then
    return result;
  end if;
  insert into public.legal_entities (organization_id, rfc, legal_name, tax_regime, fiscal_year)
  values (
    p_org,
    upper(btrim(p_rfc)),
    btrim(p_name),
    p_regime,
    extract(year from (now() at time zone 'America/Mexico_City'))::int
  )
  returning id into result;
  return result;
end;
$$;

revoke all on function public.create_onboarding_entity(uuid, text, text, text) from public, anon;
grant execute on function public.create_onboarding_entity(uuid, text, text, text) to authenticated;

-- ----------------------------------------------------------------------------
-- 7. Onboarding SAT (requerido por SatOnboardingGate al entrar a "/")
-- ----------------------------------------------------------------------------
create table if not exists public.sat_subscription_plans (
  code text primary key,
  display_name text not null,
  base_rfcs int not null,
  bank_limit int,
  bank_scope text not null check (bank_scope in ('entity', 'organization')),
  history_rule text not null check (history_rule in ('current_year', 'previous_year_plus_current', 'rolling_months')),
  history_months int,
  monthly_price_mxn int not null,
  extra_rfc_price_mxn int
);

insert into public.sat_subscription_plans values
  ('starter', 'Básico · Contador', 3, 3, 'entity', 'current_year', null, 299, null),
  ('pyme', 'PyME', 5, 3, 'organization', 'previous_year_plus_current', 12, 1499, null),
  ('despacho', 'Despacho', 10, 5, 'entity', 'rolling_months', 36, 2999, 99),
  ('enterprise', 'Enterprise', 30, null, 'organization', 'rolling_months', 60, 4999, null)
on conflict (code) do nothing;

alter table public.sat_subscription_plans enable row level security;
revoke all on public.sat_subscription_plans from public, anon, authenticated;
grant all on public.sat_subscription_plans to service_role;

create table if not exists public.sat_download_entitlements (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  plan_code text not null references public.sat_subscription_plans(code),
  extra_rfcs int not null default 0 check (extra_rfcs >= 0),
  check (plan_code in ('despacho', 'enterprise') or extra_rfcs = 0),
  enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

alter table public.sat_download_entitlements enable row level security;
revoke all on public.sat_download_entitlements from public, anon, authenticated;
grant all on public.sat_download_entitlements to service_role;

create table if not exists public.sat_initial_download_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  credential_id uuid not null references public.sat_credentials(id) on delete restrict,
  direction text not null check (direction in ('issued', 'received')),
  date_from date not null,
  date_to date not null,
  plan_code text not null,
  status text not null check (status in ('awaiting_worker', 'awaiting_captcha', 'running', 'completed', 'failed')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  check (date_from <= date_to),
  unique (legal_entity_id, credential_id, direction, date_from, date_to),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

create table if not exists public.sat_customer_setup (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  credential_id uuid not null references public.sat_credentials(id) on delete restrict,
  configured_by uuid not null,
  configured_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

create table if not exists public.demo_organizations (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.sat_initial_download_requests enable row level security;
alter table public.sat_customer_setup enable row level security;
alter table public.demo_organizations enable row level security;

revoke all on public.sat_initial_download_requests, public.sat_customer_setup, public.demo_organizations
  from public, anon, authenticated;
grant select on public.sat_initial_download_requests to authenticated;
grant all on public.sat_initial_download_requests, public.sat_customer_setup, public.demo_organizations
  to service_role;

drop policy if exists sat_initial_download_read on public.sat_initial_download_requests;
create policy sat_initial_download_read on public.sat_initial_download_requests
  for select to authenticated
  using (public.is_org_member(organization_id));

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
  select * into entitlement from public.sat_download_entitlements where organization_id = p_org and enabled;
  if not found then
    return jsonb_build_object('configured', false, 'reason', 'El contrato aún no tiene un plan de descarga asignado');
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
    'bank_limit', plan.bank_limit,
    'bank_scope', plan.bank_scope
  );
end;
$$;

create or replace function public.sat_onboarding_status(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare
  body jsonb;
begin
  if not coalesce(public.is_org_member(p_org), false) then
    raise exception 'Sin acceso a la organización';
  end if;
  select jsonb_build_object(
    'window', public.sat_download_window(p_org),
    'needs_setup', not exists (
      select 1
      from public.sat_customer_setup s
      join public.sat_credentials c
        on c.id = s.credential_id
       and c.organization_id = s.organization_id
       and c.legal_entity_id = s.legal_entity_id
       and c.status = 'active'
      where s.organization_id = p_org
    ),
    'entities', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', e.id,
          'rfc', e.rfc,
          'name', e.legal_name,
          'credentials', coalesce((
            select jsonb_agg(
              jsonb_build_object('id', c.id, 'type', c.credential_type, 'stored', true)
              order by c.created_at, c.id
            )
            from public.sat_credentials c
            where public.has_org_role(p_org, array['owner','admin','accountant','treasury'])
              and c.organization_id = p_org
              and c.legal_entity_id = e.id
              and c.rfc = e.rfc
              and c.status = 'active'
              and c.consent_given_at is not null
              and (
                (c.credential_type = 'ciec' and c.ciec_encrypted is not null)
                or (
                  c.credential_type = 'fiel'
                  and c.fiel_cer_encrypted is not null
                  and c.fiel_key_encrypted is not null
                  and c.fiel_password_encrypted is not null
                )
              )
          ), '[]'::jsonb)
        )
        order by e.created_at, e.id
      )
      from public.legal_entities e
      where e.organization_id = p_org
    ), '[]'::jsonb)
  ) into body;

  if exists (select 1 from public.demo_organizations d where d.organization_id = p_org) then
    body := body || jsonb_build_object('demo_mode', true, 'needs_setup', false);
  else
    body := body || jsonb_build_object('demo_mode', false);
  end if;

  return body;
end;
$$;

revoke all on function public.sat_download_window(uuid), public.sat_onboarding_status(uuid) from public, anon;
grant execute on function public.sat_download_window(uuid), public.sat_onboarding_status(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 8. Alta automática del despacho inicial para tenant@oxfordacambaro.edu.mx
-- ----------------------------------------------------------------------------
do $$
declare
  v_email text := 'tenant@oxfordacambaro.edu.mx';
  v_user_id uuid;
  v_org_id uuid;
  v_entity_id uuid;
begin
  select id into v_user_id
  from auth.users
  where lower(email) = lower(v_email)
  order by created_at asc
  limit 1;

  if v_user_id is null then
    raise notice 'AVISO: No existe aún el usuario % en auth.users. Créalo en Authentication -> Users y vuelve a ejecutar este script.', v_email;
    return;
  end if;

  select m.organization_id into v_org_id
  from public.memberships m
  where m.user_id = v_user_id
  order by m.created_at asc
  limit 1;

  if v_org_id is null then
    select id into v_org_id
    from public.organizations
    order by created_at asc
    limit 1;
  end if;

  if v_org_id is null then
    insert into public.organizations (name, plan_tier)
    values ('Despacho Contable', 'despacho')
    returning id into v_org_id;
  end if;

  insert into public.memberships (organization_id, user_id, email, full_name, role, status)
  values (v_org_id, v_user_id, v_email, 'Administrador del despacho', 'owner', 'active')
  on conflict (organization_id, user_id) do update set
    role = 'owner',
    status = 'active',
    email = coalesce(excluded.email, public.memberships.email);

  insert into public.sat_download_entitlements (organization_id, plan_code, enabled)
  values (v_org_id, 'despacho', true)
  on conflict (organization_id) do update set enabled = true;

  select id into v_entity_id
  from public.legal_entities
  where organization_id = v_org_id
  order by created_at asc
  limit 1;

  if v_entity_id is null then
    insert into public.legal_entities (organization_id, rfc, legal_name, tax_regime, fiscal_year)
    values (v_org_id, 'EKU9003173C9', 'Empresa Inicial (Actualizar RFC)', '601', extract(year from now())::int)
    on conflict (organization_id, rfc) do nothing;
  end if;

  raise notice 'LISTO: Usuario % vinculado como owner en la organización %.', v_email, v_org_id;
end;
$$;

-- Recargar esquema de PostgREST inmediatamente
notify pgrst, 'reload schema';

select m.user_id, m.email, m.role, m.status, o.id as organization_id, o.name
from public.memberships m
join public.organizations o on o.id = m.organization_id
where lower(m.email) = 'tenant@oxfordacambaro.edu.mx';
