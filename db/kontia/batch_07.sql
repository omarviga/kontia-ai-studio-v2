
-- ==== 0197_cfdi_correccion_expedientes.sql ====
-- 0197 — Expediente de corrección fiscal por comprobante
-- Capa de trabajo sobre cfdi_correccion_documental: responsable, plazo,
-- estado, evidencia privada y bitácora. La evaluación sigue siendo append-only.

create table if not exists public.cfdi_correccion_expedientes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  cfdi_document_id uuid not null references public.cfdi_documents(id) on delete cascade,
  hallazgo_id uuid references public.cfdi_hallazgos(id) on delete set null,
  evaluacion_id uuid references public.cfdi_correccion_documental(id) on delete set null,
  estado text not null default 'abierto' check (estado in ('abierto','en_proceso','corregido','descartado')),
  prioridad text not null default 'media' check (prioridad in ('alta','media','baja')),
  responsable_user_id uuid references auth.users(id) on delete set null,
  fecha_compromiso date,
  nota text not null default '' check (char_length(nota) <= 4000),
  creado_por uuid not null default auth.uid() references auth.users(id),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  cerrado_en timestamptz
);

-- Un solo expediente vigente por CFDI. Cerrado/descartado conserva historial.
create unique index if not exists cfdi_expediente_vigente_uniq
  on public.cfdi_correccion_expedientes (cfdi_document_id)
  where estado in ('abierto','en_proceso');
create index if not exists cfdi_expediente_org_idx
  on public.cfdi_correccion_expedientes (organization_id, legal_entity_id, estado);
create index if not exists cfdi_expediente_plazo_idx
  on public.cfdi_correccion_expedientes (fecha_compromiso)
  where estado in ('abierto','en_proceso');

create table if not exists public.cfdi_correccion_eventos (
  id uuid primary key default gen_random_uuid(),
  expediente_id uuid not null references public.cfdi_correccion_expedientes(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  tipo text not null check (tipo in ('creado','actualizado','estado','nota','evidencia','cierre')),
  detalle text not null check (char_length(detalle) between 1 and 2000),
  metadata jsonb not null default '{}'::jsonb,
  creado_por uuid not null default auth.uid() references auth.users(id),
  creado_en timestamptz not null default now()
);
create index if not exists cfdi_evento_expediente_idx
  on public.cfdi_correccion_eventos (expediente_id, creado_en desc);

create table if not exists public.cfdi_correccion_evidencias (
  id uuid primary key default gen_random_uuid(),
  expediente_id uuid not null references public.cfdi_correccion_expedientes(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  cfdi_document_id uuid not null references public.cfdi_documents(id) on delete cascade,
  storage_path text not null unique,
  file_name text not null check (char_length(file_name) between 1 and 200),
  mime_type text not null check (mime_type in ('application/pdf','application/xml','text/xml','image/png','image/jpeg')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 10485760),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  creado_por uuid not null default auth.uid() references auth.users(id),
  creado_en timestamptz not null default now()
);
create index if not exists cfdi_evidencia_expediente_idx
  on public.cfdi_correccion_evidencias (expediente_id, creado_en desc);

-- Coherencia: el CFDI debe pertenecer a la misma organización y entidad.
create or replace function public.cfdi_expediente_validar()
returns trigger language plpgsql security definer set search_path = public, pg_catalog as $$
declare v_org uuid; v_entity uuid;
begin
  select organization_id, legal_entity_id into v_org, v_entity
  from public.cfdi_documents where id = new.cfdi_document_id;
  if not found then raise exception 'El CFDI del expediente no existe.'; end if;
  if v_org <> new.organization_id or v_entity <> new.legal_entity_id then
    raise exception 'El expediente no corresponde a la organización o entidad del CFDI.';
  end if;
  if tg_op = 'UPDATE' then
    if new.cfdi_document_id is distinct from old.cfdi_document_id
       or new.organization_id is distinct from old.organization_id
       or new.legal_entity_id is distinct from old.legal_entity_id
       or new.creado_por is distinct from old.creado_por
       or new.creado_en is distinct from old.creado_en then
      raise exception 'Los datos de identidad del expediente son inmutables.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists cfdi_expediente_validar on public.cfdi_correccion_expedientes;
create trigger cfdi_expediente_validar before insert or update of cfdi_document_id, organization_id, legal_entity_id
on public.cfdi_correccion_expedientes for each row execute function public.cfdi_expediente_validar();

create or replace function public.cfdi_expediente_touch()
returns trigger language plpgsql as $$
begin
  new.actualizado_en = now();
  if new.estado in ('corregido','descartado') and new.cerrado_en is null then
    new.cerrado_en = now();
  elsif new.estado in ('abierto','en_proceso') then
    new.cerrado_en = null;
  end if;
  return new;
end $$;
drop trigger if exists cfdi_expediente_touch on public.cfdi_correccion_expedientes;
create trigger cfdi_expediente_touch before update on public.cfdi_correccion_expedientes
for each row execute function public.cfdi_expediente_touch();

-- Bitácora automática: el usuario no puede omitir el registro de un cambio.
create or replace function public.cfdi_expediente_bitacora()
returns trigger language plpgsql security definer set search_path = public, pg_catalog as $$
declare v_tipo text; v_detalle text;
begin
  if tg_op = 'INSERT' then
    v_tipo := 'creado'; v_detalle := 'Expediente creado.';
  elsif new.estado is distinct from old.estado then
    v_tipo := 'estado'; v_detalle := 'Estado: ' || old.estado || ' → ' || new.estado || '.';
  elsif new.nota is distinct from old.nota then
    v_tipo := 'nota'; v_detalle := 'Nota actualizada.';
  elsif new.fecha_compromiso is distinct from old.fecha_compromiso
     or new.prioridad is distinct from old.prioridad
     or new.responsable_user_id is distinct from old.responsable_user_id then
    v_tipo := 'actualizado'; v_detalle := 'Responsable, prioridad o plazo actualizado.';
  else
    return new;
  end if;
  insert into public.cfdi_correccion_eventos (expediente_id, organization_id, legal_entity_id, tipo, detalle, metadata, creado_por)
  values (new.id, new.organization_id, new.legal_entity_id, v_tipo, v_detalle, jsonb_build_object('estado', new.estado, 'prioridad', new.prioridad), auth.uid());
  return new;
end $$;
drop trigger if exists cfdi_expediente_bitacora on public.cfdi_correccion_expedientes;
create trigger cfdi_expediente_bitacora after insert or update on public.cfdi_correccion_expedientes
for each row execute function public.cfdi_expediente_bitacora();

create or replace function public.cfdi_evidencia_bitacora()
returns trigger language plpgsql security definer set search_path = public, pg_catalog as $$
begin
  insert into public.cfdi_correccion_eventos (expediente_id, organization_id, legal_entity_id, tipo, detalle, metadata, creado_por)
  values (new.expediente_id, new.organization_id, new.legal_entity_id, 'evidencia', 'Evidencia agregada: ' || new.file_name || '.', jsonb_build_object('evidencia_id', new.id, 'sha256', new.sha256), auth.uid());
  return new;
end $$;
drop trigger if exists cfdi_evidencia_bitacora on public.cfdi_correccion_evidencias;
create trigger cfdi_evidencia_bitacora after insert on public.cfdi_correccion_evidencias
for each row execute function public.cfdi_evidencia_bitacora();

create or replace function public.cfdi_evidencia_validar()
returns trigger language plpgsql security definer set search_path = public, pg_catalog as $$
declare v_org uuid; v_entity uuid; v_cfdi uuid; v_prefix text;
begin
  select organization_id, legal_entity_id, cfdi_document_id into v_org, v_entity, v_cfdi
  from public.cfdi_correccion_expedientes where id = new.expediente_id;
  if not found then raise exception 'El expediente de la evidencia no existe.'; end if;
  if v_org <> new.organization_id or v_entity <> new.legal_entity_id or v_cfdi <> new.cfdi_document_id then
    raise exception 'La evidencia no corresponde al expediente.';
  end if;
  v_prefix := v_org::text || '/' || v_entity::text || '/' || v_cfdi::text || '/';
  if new.storage_path not like v_prefix || '%' then
    raise exception 'La ruta de la evidencia debe iniciar con organización/entidad/CFDI.';
  end if;
  return new;
end $$;
drop trigger if exists cfdi_evidencia_validar on public.cfdi_correccion_evidencias;
create trigger cfdi_evidencia_validar before insert on public.cfdi_correccion_evidencias
for each row execute function public.cfdi_evidencia_validar();

-- Append-only real para eventos y evidencia.
create or replace function public.cfdi_expediente_append_only()
returns trigger language plpgsql as $$
begin
  raise exception 'El expediente sólo permite agregar eventos y evidencia; no modificar ni borrar.';
end $$;
drop trigger if exists cfdi_evento_append_only on public.cfdi_correccion_eventos;
create trigger cfdi_evento_append_only before update or delete on public.cfdi_correccion_eventos
for each row execute function public.cfdi_expediente_append_only();
drop trigger if exists cfdi_evidencia_append_only on public.cfdi_correccion_evidencias;
create trigger cfdi_evidencia_append_only before update or delete on public.cfdi_correccion_evidencias
for each row execute function public.cfdi_expediente_append_only();

-- Acceso por entidad, respetando permisos finos.
create or replace function public.can_access_cfdi_expediente(p_entity uuid, p_edit boolean)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.legal_entities e
    join public.memberships m on m.organization_id = e.organization_id
    left join public.membership_entity_permissions ep
      on ep.membership_id = m.id and ep.organization_id = e.organization_id and ep.legal_entity_id = e.id
    where e.id = p_entity and m.user_id = auth.uid() and m.status = 'active'
      and (case when p_edit then coalesce(ep.can_edit, true) else coalesce(ep.can_view, true) end)
  );
$$;
revoke all on function public.can_access_cfdi_expediente(uuid, boolean) from public;
grant execute on function public.can_access_cfdi_expediente(uuid, boolean) to authenticated;

alter table public.cfdi_correccion_expedientes enable row level security;
alter table public.cfdi_correccion_eventos enable row level security;
alter table public.cfdi_correccion_evidencias enable row level security;

grant select, insert, update on public.cfdi_correccion_expedientes to authenticated;
grant select, insert on public.cfdi_correccion_eventos to authenticated;
grant select, insert on public.cfdi_correccion_evidencias to authenticated;

drop policy if exists cfdi_expediente_select on public.cfdi_correccion_expedientes;
create policy cfdi_expediente_select on public.cfdi_correccion_expedientes for select to authenticated
  using (public.can_access_cfdi_expediente(legal_entity_id, false));
drop policy if exists cfdi_expediente_insert on public.cfdi_correccion_expedientes;
create policy cfdi_expediente_insert on public.cfdi_correccion_expedientes for insert to authenticated
  with check (public.can_access_cfdi_expediente(legal_entity_id, true) and creado_por = auth.uid());
drop policy if exists cfdi_expediente_update on public.cfdi_correccion_expedientes;
create policy cfdi_expediente_update on public.cfdi_correccion_expedientes for update to authenticated
  using (public.can_access_cfdi_expediente(legal_entity_id, true))
  with check (public.can_access_cfdi_expediente(legal_entity_id, true));

drop policy if exists cfdi_evento_select on public.cfdi_correccion_eventos;
create policy cfdi_evento_select on public.cfdi_correccion_eventos for select to authenticated
  using (public.can_access_cfdi_expediente(legal_entity_id, false));
drop policy if exists cfdi_evento_insert on public.cfdi_correccion_eventos;
create policy cfdi_evento_insert on public.cfdi_correccion_eventos for insert to authenticated
  with check (public.can_access_cfdi_expediente(legal_entity_id, true) and creado_por = auth.uid());

drop policy if exists cfdi_evidencia_select on public.cfdi_correccion_evidencias;
create policy cfdi_evidencia_select on public.cfdi_correccion_evidencias for select to authenticated
  using (public.can_access_cfdi_expediente(legal_entity_id, false));
drop policy if exists cfdi_evidencia_insert on public.cfdi_correccion_evidencias;
create policy cfdi_evidencia_insert on public.cfdi_correccion_evidencias for insert to authenticated
  with check (public.can_access_cfdi_expediente(legal_entity_id, true) and creado_por = auth.uid());

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cfdi-correction-evidence','cfdi-correction-evidence',false,10485760,array['application/pdf','application/xml','text/xml','image/png','image/jpeg'])
on conflict (id) do update set public=false, file_size_limit=excluded.file_size_limit, allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists cfdi_correction_evidence_select on storage.objects;
create policy cfdi_correction_evidence_select on storage.objects for select to authenticated
  using (bucket_id='cfdi-correction-evidence' and exists (
    select 1 from public.legal_entities e
    where e.organization_id::text=(storage.foldername(name))[1]
      and e.id::text=(storage.foldername(name))[2]
      and public.can_access_cfdi_expediente(e.id,false)
  ));
drop policy if exists cfdi_correction_evidence_insert on storage.objects;
create policy cfdi_correction_evidence_insert on storage.objects for insert to authenticated
  with check (bucket_id='cfdi-correction-evidence' and exists (
    select 1 from public.legal_entities e
    where e.organization_id::text=(storage.foldername(name))[1]
      and e.id::text=(storage.foldername(name))[2]
      and public.can_access_cfdi_expediente(e.id,true)
  ));

notify pgrst, 'reload schema';


-- ==== 0198_cfdi_expediente_bandeja.sql ====
-- 0198 — Bandeja de expedientes: tipo de evidencia y miembros asignables

alter table public.cfdi_correccion_evidencias
  add column if not exists tipo_evidencia text not null default 'otro'
  check (tipo_evidencia in ('acuse_cancelacion','nota_credito','xml','acuse_sat','otro'));

create index if not exists cfdi_evidencia_tipo_idx
  on public.cfdi_correccion_evidencias (expediente_id, tipo_evidencia);

-- Miembros de la organización que pueden ser responsables del expediente.
create or replace function public.cfdi_expediente_members(p_entity uuid)
returns table (user_id uuid, full_name text)
language sql stable security definer set search_path = '' as $$
  select m.user_id, coalesce(
    nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
    u.email::text,
    m.user_id::text
  ) as full_name
  from public.legal_entities e
  join public.memberships m on m.organization_id = e.organization_id
  join auth.users u on u.id = m.user_id
  left join public.membership_entity_permissions ep
    on ep.membership_id = m.id and ep.organization_id = e.organization_id and ep.legal_entity_id = e.id
  where e.id = p_entity and m.status = 'active' and coalesce(ep.can_view, true)
    and public.can_access_cfdi_expediente(p_entity, true)
  order by 2, m.user_id;
$$;
revoke all on function public.cfdi_expediente_members(uuid) from public;
grant execute on function public.cfdi_expediente_members(uuid) to authenticated;

notify pgrst, 'reload schema';


-- ==== 0199_cfdi_expediente_responsables.sql ====
-- 0199 — Responsables visibles para la bandeja de expedientes

create or replace function public.cfdi_expediente_responsables(p_organization_id uuid)
returns table (user_id uuid, full_name text)
language sql stable security definer set search_path = '' as $$
  select m.user_id, coalesce(
    nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
    u.email::text,
    m.user_id::text
  ) as full_name
  from public.memberships m
  join auth.users u on u.id = m.user_id
  where m.organization_id = p_organization_id
    and m.status = 'active'
    and public.is_org_member(p_organization_id)
  order by 2, 1;
$$;
revoke all on function public.cfdi_expediente_responsables(uuid) from public;
grant execute on function public.cfdi_expediente_responsables(uuid) to authenticated;

notify pgrst, 'reload schema';


-- ==== 0200_sat_catalogo_completo.sql ====
-- 0200 — Catálogo completo de códigos agrupadores SAT (Anexo 24 RMF 2026)
-- Generado desde docs/anexo24/CatalogosParaEsqContE.xsd (c_CodAgrup, 1,080 códigos).
-- Completa el catálogo local (43 códigos) para que la validación de la balanza no marque
-- como inválidos los códigos oficiales que faltaban (p. ej. 209.01).
insert into public.sat_account_groups (code, name, level, parent_code, nature, is_postable)
values
  ('000', '000', 1, null, 'deudora', false),
  ('100.01', '100.01', 2, '100', 'deudora', false),
  ('100.02', '100.02', 2, '100', 'deudora', false),
  ('101.01', '101.01', 3, '101', 'deudora', true),
  ('103.01', '103.01', 3, '103', 'deudora', true),
  ('103.02', '103.02', 3, '103', 'deudora', true),
  ('103.03', '103.03', 3, '103', 'deudora', true),
  ('105.01', '105.01', 3, '105', 'deudora', true),
  ('105.02', '105.02', 3, '105', 'deudora', true),
  ('105.03', '105.03', 3, '105', 'deudora', true),
  ('105.04', '105.04', 3, '105', 'deudora', true),
  ('106.02', '106.02', 3, '106', 'deudora', true),
  ('106.03', '106.03', 3, '106', 'deudora', true),
  ('106.04', '106.04', 3, '106', 'deudora', true),
  ('106.05', '106.05', 3, '106', 'deudora', true),
  ('106.06', '106.06', 3, '106', 'deudora', true),
  ('106.07', '106.07', 3, '106', 'deudora', true),
  ('106.08', '106.08', 3, '106', 'deudora', true),
  ('106.09', '106.09', 3, '106', 'deudora', true),
  ('106.10', '106.10', 3, '106', 'deudora', true),
  ('107.01', '107.01', 3, '107', 'deudora', true),
  ('107.02', '107.02', 3, '107', 'deudora', true),
  ('107.03', '107.03', 3, '107', 'deudora', true),
  ('107.04', '107.04', 3, '107', 'deudora', true),
  ('107.05', '107.05', 3, '107', 'deudora', true),
  ('108.01', '108.01', 3, '108', 'deudora', true),
  ('108.02', '108.02', 3, '108', 'deudora', true),
  ('108.03', '108.03', 3, '108', 'deudora', true),
  ('108.04', '108.04', 3, '108', 'deudora', true),
  ('109', '109', 1, null, 'deudora', false),
  ('109.01', '109.01', 2, '109', 'deudora', false),
  ('109.02', '109.02', 2, '109', 'deudora', false),
  ('109.03', '109.03', 2, '109', 'deudora', false),
  ('109.04', '109.04', 2, '109', 'deudora', false),
  ('109.05', '109.05', 2, '109', 'deudora', false),
  ('109.06', '109.06', 2, '109', 'deudora', false),
  ('109.07', '109.07', 2, '109', 'deudora', false),
  ('109.08', '109.08', 2, '109', 'deudora', false),
  ('109.09', '109.09', 2, '109', 'deudora', false),
  ('109.10', '109.10', 2, '109', 'deudora', false),
  ('109.11', '109.11', 2, '109', 'deudora', false),
  ('109.12', '109.12', 2, '109', 'deudora', false),
  ('109.13', '109.13', 2, '109', 'deudora', false),
  ('109.14', '109.14', 2, '109', 'deudora', false),
  ('109.15', '109.15', 2, '109', 'deudora', false),
  ('109.16', '109.16', 2, '109', 'deudora', false),
  ('109.17', '109.17', 2, '109', 'deudora', false),
  ('109.18', '109.18', 2, '109', 'deudora', false),
  ('109.19', '109.19', 2, '109', 'deudora', false),
  ('109.20', '109.20', 2, '109', 'deudora', false),
  ('109.21', '109.21', 2, '109', 'deudora', false),
  ('109.22', '109.22', 2, '109', 'deudora', false),
  ('109.23', '109.23', 2, '109', 'deudora', false),
  ('110', '110', 1, null, 'deudora', false),
  ('110.01', '110.01', 2, '110', 'deudora', false),
  ('111', '111', 1, null, 'deudora', false),
  ('111.01', '111.01', 2, '111', 'deudora', false),
  ('112', '112', 1, null, 'deudora', false),
  ('112.01', '112.01', 2, '112', 'deudora', false),
  ('113', '113', 1, null, 'deudora', false),
  ('113.01', '113.01', 2, '113', 'deudora', false),
  ('113.02', '113.02', 2, '113', 'deudora', false),
  ('113.03', '113.03', 2, '113', 'deudora', false),
  ('113.04', '113.04', 2, '113', 'deudora', false),
  ('113.05', '113.05', 2, '113', 'deudora', false),
  ('113.06', '113.06', 2, '113', 'deudora', false),
  ('113.07', '113.07', 2, '113', 'deudora', false),
  ('113.08', '113.08', 2, '113', 'deudora', false),
  ('114', '114', 1, null, 'deudora', false),
  ('114.01', '114.01', 2, '114', 'deudora', false),
  ('115', '115', 1, null, 'deudora', false),
  ('115.01', '115.01', 2, '115', 'deudora', false),
  ('115.02', '115.02', 2, '115', 'deudora', false),
  ('115.03', '115.03', 2, '115', 'deudora', false),
  ('115.04', '115.04', 2, '115', 'deudora', false),
  ('115.05', '115.05', 2, '115', 'deudora', false),
  ('115.06', '115.06', 2, '115', 'deudora', false),
  ('115.07', '115.07', 2, '115', 'deudora', false),
  ('116', '116', 1, null, 'deudora', false),
  ('116.01', '116.01', 2, '116', 'deudora', false),
  ('117', '117', 1, null, 'deudora', false),
  ('117.01', '117.01', 2, '117', 'deudora', false),
  ('118', '118', 1, null, 'deudora', false),
  ('118.01', '118.01', 2, '118', 'deudora', false),
  ('118.02', '118.02', 2, '118', 'deudora', false),
  ('118.03', '118.03', 2, '118', 'deudora', false),
  ('118.04', '118.04', 2, '118', 'deudora', false),
  ('119', '119', 1, null, 'deudora', false),
  ('119.01', '119.01', 2, '119', 'deudora', false),
  ('119.02', '119.02', 2, '119', 'deudora', false),
  ('119.03', '119.03', 2, '119', 'deudora', false),
  ('119.04', '119.04', 2, '119', 'deudora', false),
  ('120', '120', 1, null, 'deudora', false),
  ('120.01', '120.01', 2, '120', 'deudora', false),
  ('120.02', '120.02', 2, '120', 'deudora', false),
  ('120.03', '120.03', 2, '120', 'deudora', false),
  ('120.04', '120.04', 2, '120', 'deudora', false),
  ('121', '121', 1, null, 'deudora', false),
  ('121.01', '121.01', 2, '121', 'deudora', false),
  ('151', '151', 1, null, 'deudora', false),
  ('151.01', '151.01', 2, '151', 'deudora', false),
  ('152', '152', 1, null, 'deudora', false),
  ('152.01', '152.01', 2, '152', 'deudora', false),
  ('153', '153', 1, null, 'deudora', false),
  ('153.01', '153.01', 2, '153', 'deudora', false),
  ('154', '154', 1, null, 'deudora', false),
  ('154.01', '154.01', 2, '154', 'deudora', false),
  ('155', '155', 1, null, 'deudora', false),
  ('155.01', '155.01', 2, '155', 'deudora', false),
  ('156', '156', 1, null, 'deudora', false),
  ('156.01', '156.01', 2, '156', 'deudora', false),
  ('157', '157', 1, null, 'deudora', false),
  ('157.01', '157.01', 2, '157', 'deudora', false),
  ('158', '158', 1, null, 'deudora', false),
  ('158.01', '158.01', 2, '158', 'deudora', false),
  ('159', '159', 1, null, 'deudora', false),
  ('159.01', '159.01', 2, '159', 'deudora', false),
  ('160', '160', 1, null, 'deudora', false),
  ('160.01', '160.01', 2, '160', 'deudora', false),
  ('161', '161', 1, null, 'deudora', false),
  ('161.01', '161.01', 2, '161', 'deudora', false),
  ('162', '162', 1, null, 'deudora', false),
  ('162.01', '162.01', 2, '162', 'deudora', false),
  ('163', '163', 1, null, 'deudora', false),
  ('163.01', '163.01', 2, '163', 'deudora', false),
  ('164', '164', 1, null, 'deudora', false),
  ('164.01', '164.01', 2, '164', 'deudora', false),
  ('165', '165', 1, null, 'deudora', false),
  ('165.01', '165.01', 2, '165', 'deudora', false),
  ('166', '166', 1, null, 'deudora', false),
  ('166.01', '166.01', 2, '166', 'deudora', false),
  ('167', '167', 1, null, 'deudora', false),
  ('167.01', '167.01', 2, '167', 'deudora', false),
  ('168', '168', 1, null, 'deudora', false),
  ('168.01', '168.01', 2, '168', 'deudora', false),
  ('169', '169', 1, null, 'deudora', false),
  ('169.01', '169.01', 2, '169', 'deudora', false),
  ('170', '170', 1, null, 'deudora', false),
  ('170.01', '170.01', 2, '170', 'deudora', false),
  ('171', '171', 1, null, 'deudora', false),
  ('171.01', '171.01', 2, '171', 'deudora', false),
  ('171.02', '171.02', 2, '171', 'deudora', false),
  ('171.03', '171.03', 2, '171', 'deudora', false),
  ('171.04', '171.04', 2, '171', 'deudora', false),
  ('171.05', '171.05', 2, '171', 'deudora', false),
  ('171.06', '171.06', 2, '171', 'deudora', false),
  ('171.07', '171.07', 2, '171', 'deudora', false),
  ('171.08', '171.08', 2, '171', 'deudora', false),
  ('171.09', '171.09', 2, '171', 'deudora', false),
  ('171.10', '171.10', 2, '171', 'deudora', false),
  ('171.11', '171.11', 2, '171', 'deudora', false),
  ('171.12', '171.12', 2, '171', 'deudora', false),
  ('171.13', '171.13', 2, '171', 'deudora', false),
  ('171.14', '171.14', 2, '171', 'deudora', false),
  ('171.15', '171.15', 2, '171', 'deudora', false),
  ('171.16', '171.16', 2, '171', 'deudora', false),
  ('171.17', '171.17', 2, '171', 'deudora', false),
  ('171.18', '171.18', 2, '171', 'deudora', false),
  ('172', '172', 1, null, 'deudora', false),
  ('172.01', '172.01', 2, '172', 'deudora', false),
  ('172.02', '172.02', 2, '172', 'deudora', false),
  ('172.03', '172.03', 2, '172', 'deudora', false),
  ('172.04', '172.04', 2, '172', 'deudora', false),
  ('172.05', '172.05', 2, '172', 'deudora', false),
  ('172.06', '172.06', 2, '172', 'deudora', false),
  ('172.07', '172.07', 2, '172', 'deudora', false),
  ('172.08', '172.08', 2, '172', 'deudora', false),
  ('172.09', '172.09', 2, '172', 'deudora', false),
  ('172.10', '172.10', 2, '172', 'deudora', false),
  ('172.11', '172.11', 2, '172', 'deudora', false),
  ('172.12', '172.12', 2, '172', 'deudora', false),
  ('172.13', '172.13', 2, '172', 'deudora', false),
  ('172.14', '172.14', 2, '172', 'deudora', false),
  ('172.15', '172.15', 2, '172', 'deudora', false),
  ('172.16', '172.16', 2, '172', 'deudora', false),
  ('172.17', '172.17', 2, '172', 'deudora', false),
  ('172.18', '172.18', 2, '172', 'deudora', false),
  ('173', '173', 1, null, 'deudora', false),
  ('173.01', '173.01', 2, '173', 'deudora', false),
  ('174', '174', 1, null, 'deudora', false),
  ('174.01', '174.01', 2, '174', 'deudora', false),
  ('175', '175', 1, null, 'deudora', false),
  ('175.01', '175.01', 2, '175', 'deudora', false),
  ('176', '176', 1, null, 'deudora', false),
  ('176.01', '176.01', 2, '176', 'deudora', false),
  ('177', '177', 1, null, 'deudora', false),
  ('177.01', '177.01', 2, '177', 'deudora', false),
  ('178', '178', 1, null, 'deudora', false),
  ('178.01', '178.01', 2, '178', 'deudora', false),
  ('179', '179', 1, null, 'deudora', false),
  ('179.01', '179.01', 2, '179', 'deudora', false),
  ('180', '180', 1, null, 'deudora', false),
  ('180.01', '180.01', 2, '180', 'deudora', false),
  ('181', '181', 1, null, 'deudora', false),
  ('181.01', '181.01', 2, '181', 'deudora', false),
  ('182', '182', 1, null, 'deudora', false),
  ('182.01', '182.01', 2, '182', 'deudora', false),
  ('183', '183', 1, null, 'deudora', false),
  ('183.01', '183.01', 2, '183', 'deudora', false),
  ('183.02', '183.02', 2, '183', 'deudora', false),
  ('183.03', '183.03', 2, '183', 'deudora', false),
  ('183.04', '183.04', 2, '183', 'deudora', false),
  ('183.05', '183.05', 2, '183', 'deudora', false),
  ('183.06', '183.06', 2, '183', 'deudora', false),
  ('183.07', '183.07', 2, '183', 'deudora', false),
  ('183.08', '183.08', 2, '183', 'deudora', false),
  ('183.09', '183.09', 2, '183', 'deudora', false),
  ('183.10', '183.10', 2, '183', 'deudora', false),
  ('184', '184', 1, null, 'deudora', false),
  ('184.01', '184.01', 2, '184', 'deudora', false),
  ('184.02', '184.02', 2, '184', 'deudora', false),
  ('184.03', '184.03', 2, '184', 'deudora', false),
  ('185', '185', 1, null, 'deudora', false),
  ('185.01', '185.01', 2, '185', 'deudora', false),
  ('186', '186', 1, null, 'deudora', false),
  ('186.01', '186.01', 2, '186', 'deudora', false),
  ('186.02', '186.02', 2, '186', 'deudora', false),
  ('186.03', '186.03', 2, '186', 'deudora', false),
  ('186.04', '186.04', 2, '186', 'deudora', false),
  ('186.05', '186.05', 2, '186', 'deudora', false),
  ('186.06', '186.06', 2, '186', 'deudora', false),
  ('186.07', '186.07', 2, '186', 'deudora', false),
  ('186.08', '186.08', 2, '186', 'deudora', false),
  ('186.09', '186.09', 2, '186', 'deudora', false),
  ('186.10', '186.10', 2, '186', 'deudora', false),
  ('187', '187', 1, null, 'deudora', false),
  ('187.01', '187.01', 2, '187', 'deudora', false),
  ('188', '188', 1, null, 'deudora', false),
  ('188.01', '188.01', 2, '188', 'deudora', false),
  ('188.02', '188.02', 2, '188', 'deudora', false),
  ('188.03', '188.03', 2, '188', 'deudora', false),
  ('189', '189', 1, null, 'deudora', false),
  ('189.01', '189.01', 2, '189', 'deudora', false),
  ('190', '190', 1, null, 'deudora', false),
  ('190.01', '190.01', 2, '190', 'deudora', false),
  ('191', '191', 1, null, 'deudora', false),
  ('191.01', '191.01', 2, '191', 'deudora', false),
  ('200.01', '200.01', 2, '200', 'acreedora', false),
  ('200.02', '200.02', 2, '200', 'acreedora', false),
  ('201.03', '201.03', 3, '201', 'acreedora', true),
  ('201.04', '201.04', 3, '201', 'acreedora', true),
  ('202.01', '202.01', 3, '202', 'acreedora', true),
  ('202.02', '202.02', 3, '202', 'acreedora', true),
  ('202.03', '202.03', 3, '202', 'acreedora', true),
  ('202.04', '202.04', 3, '202', 'acreedora', true),
  ('202.05', '202.05', 3, '202', 'acreedora', true),
  ('202.06', '202.06', 3, '202', 'acreedora', true),
  ('202.07', '202.07', 3, '202', 'acreedora', true),
  ('202.08', '202.08', 3, '202', 'acreedora', true),
  ('202.09', '202.09', 3, '202', 'acreedora', true),
  ('202.10', '202.10', 3, '202', 'acreedora', true),
  ('202.11', '202.11', 3, '202', 'acreedora', true),
  ('202.12', '202.12', 3, '202', 'acreedora', true),
  ('203.02', '203.02', 3, '203', 'acreedora', true),
  ('203.03', '203.03', 3, '203', 'acreedora', true),
  ('203.04', '203.04', 3, '203', 'acreedora', true),
  ('203.05', '203.05', 3, '203', 'acreedora', true),
  ('203.06', '203.06', 3, '203', 'acreedora', true),
  ('203.07', '203.07', 3, '203', 'acreedora', true),
  ('203.08', '203.08', 3, '203', 'acreedora', true),
  ('203.09', '203.09', 3, '203', 'acreedora', true),
  ('203.10', '203.10', 3, '203', 'acreedora', true),
  ('203.11', '203.11', 3, '203', 'acreedora', true),
  ('203.12', '203.12', 3, '203', 'acreedora', true),
  ('203.13', '203.13', 3, '203', 'acreedora', true),
  ('203.14', '203.14', 3, '203', 'acreedora', true),
  ('203.15', '203.15', 3, '203', 'acreedora', true),
  ('203.16', '203.16', 3, '203', 'acreedora', true),
  ('203.17', '203.17', 3, '203', 'acreedora', true),
  ('203.18', '203.18', 3, '203', 'acreedora', true),
  ('204.01', '204.01', 3, '204', 'acreedora', true),
  ('205.01', '205.01', 3, '205', 'acreedora', true),
  ('205.02', '205.02', 3, '205', 'acreedora', true),
  ('205.03', '205.03', 3, '205', 'acreedora', true),
  ('205.04', '205.04', 3, '205', 'acreedora', true),
  ('205.05', '205.05', 3, '205', 'acreedora', true),
  ('205.06', '205.06', 3, '205', 'acreedora', true),
  ('206.01', '206.01', 3, '206', 'acreedora', true),
  ('206.02', '206.02', 3, '206', 'acreedora', true),
  ('206.03', '206.03', 3, '206', 'acreedora', true),
  ('206.04', '206.04', 3, '206', 'acreedora', true),
  ('206.05', '206.05', 3, '206', 'acreedora', true),
  ('207', '207', 1, null, 'acreedora', false),
  ('207.01', '207.01', 2, '207', 'acreedora', false),
  ('207.02', '207.02', 2, '207', 'acreedora', false),
  ('208', '208', 1, null, 'acreedora', false),
  ('208.01', '208.01', 2, '208', 'acreedora', false),
  ('208.02', '208.02', 2, '208', 'acreedora', false),
  ('209', '209', 1, null, 'acreedora', false),
  ('209.01', '209.01', 2, '209', 'acreedora', false),
  ('209.02', '209.02', 2, '209', 'acreedora', false),
  ('210', '210', 1, null, 'acreedora', false),
  ('210.01', '210.01', 2, '210', 'acreedora', false),
  ('210.02', '210.02', 2, '210', 'acreedora', false),
  ('210.03', '210.03', 2, '210', 'acreedora', false),
  ('210.04', '210.04', 2, '210', 'acreedora', false),
  ('210.05', '210.05', 2, '210', 'acreedora', false),
  ('210.06', '210.06', 2, '210', 'acreedora', false),
  ('210.07', '210.07', 2, '210', 'acreedora', false),
  ('211', '211', 1, null, 'acreedora', false),
  ('211.01', '211.01', 2, '211', 'acreedora', false),
  ('211.02', '211.02', 2, '211', 'acreedora', false),
  ('211.03', '211.03', 2, '211', 'acreedora', false),
  ('212', '212', 1, null, 'acreedora', false),
  ('212.01', '212.01', 2, '212', 'acreedora', false),
  ('213', '213', 1, null, 'acreedora', false),
  ('213.01', '213.01', 2, '213', 'acreedora', false),
  ('213.02', '213.02', 2, '213', 'acreedora', false),
  ('213.03', '213.03', 2, '213', 'acreedora', false),
  ('213.04', '213.04', 2, '213', 'acreedora', false),
  ('213.05', '213.05', 2, '213', 'acreedora', false),
  ('213.06', '213.06', 2, '213', 'acreedora', false),
  ('213.07', '213.07', 2, '213', 'acreedora', false),
  ('214', '214', 1, null, 'acreedora', false),
  ('214.01', '214.01', 2, '214', 'acreedora', false),
  ('215', '215', 1, null, 'acreedora', false),
  ('215.01', '215.01', 2, '215', 'acreedora', false),
  ('215.02', '215.02', 2, '215', 'acreedora', false),
  ('215.03', '215.03', 2, '215', 'acreedora', false),
  ('216', '216', 1, null, 'acreedora', false),
  ('216.01', '216.01', 2, '216', 'acreedora', false),
  ('216.02', '216.02', 2, '216', 'acreedora', false),
  ('216.03', '216.03', 2, '216', 'acreedora', false),
  ('216.04', '216.04', 2, '216', 'acreedora', false),
  ('216.05', '216.05', 2, '216', 'acreedora', false),
  ('216.06', '216.06', 2, '216', 'acreedora', false),
  ('216.07', '216.07', 2, '216', 'acreedora', false),
  ('216.08', '216.08', 2, '216', 'acreedora', false),
  ('216.09', '216.09', 2, '216', 'acreedora', false),
  ('216.10', '216.10', 2, '216', 'acreedora', false),
  ('216.11', '216.11', 2, '216', 'acreedora', false),
  ('216.12', '216.12', 2, '216', 'acreedora', false),
  ('217', '217', 1, null, 'acreedora', false),
  ('217.01', '217.01', 2, '217', 'acreedora', false),
  ('218', '218', 1, null, 'acreedora', false),
  ('218.01', '218.01', 2, '218', 'acreedora', false),
  ('251', '251', 1, null, 'acreedora', false),
  ('251.01', '251.01', 2, '251', 'acreedora', false),
  ('251.02', '251.02', 2, '251', 'acreedora', false),
  ('251.03', '251.03', 2, '251', 'acreedora', false),
  ('251.04', '251.04', 2, '251', 'acreedora', false),
  ('251.05', '251.05', 2, '251', 'acreedora', false),
  ('251.06', '251.06', 2, '251', 'acreedora', false),
  ('252', '252', 1, null, 'acreedora', false),
  ('252.01', '252.01', 2, '252', 'acreedora', false),
  ('252.02', '252.02', 2, '252', 'acreedora', false),
  ('252.03', '252.03', 2, '252', 'acreedora', false),
  ('252.04', '252.04', 2, '252', 'acreedora', false),
  ('252.05', '252.05', 2, '252', 'acreedora', false),
  ('252.06', '252.06', 2, '252', 'acreedora', false),
  ('252.07', '252.07', 2, '252', 'acreedora', false),
  ('252.08', '252.08', 2, '252', 'acreedora', false),
  ('252.09', '252.09', 2, '252', 'acreedora', false),
  ('252.10', '252.10', 2, '252', 'acreedora', false),
  ('252.11', '252.11', 2, '252', 'acreedora', false),
  ('252.12', '252.12', 2, '252', 'acreedora', false),
  ('252.13', '252.13', 2, '252', 'acreedora', false),
  ('252.14', '252.14', 2, '252', 'acreedora', false),
  ('252.15', '252.15', 2, '252', 'acreedora', false),
  ('252.16', '252.16', 2, '252', 'acreedora', false),
  ('252.17', '252.17', 2, '252', 'acreedora', false),
  ('253', '253', 1, null, 'acreedora', false),
  ('253.01', '253.01', 2, '253', 'acreedora', false),
  ('253.02', '253.02', 2, '253', 'acreedora', false),
  ('253.03', '253.03', 2, '253', 'acreedora', false),
  ('253.04', '253.04', 2, '253', 'acreedora', false),
  ('253.05', '253.05', 2, '253', 'acreedora', false),
  ('253.06', '253.06', 2, '253', 'acreedora', false),
  ('253.07', '253.07', 2, '253', 'acreedora', false),
  ('253.08', '253.08', 2, '253', 'acreedora', false),
  ('253.09', '253.09', 2, '253', 'acreedora', false),
  ('253.10', '253.10', 2, '253', 'acreedora', false),
  ('253.11', '253.11', 2, '253', 'acreedora', false),
  ('253.12', '253.12', 2, '253', 'acreedora', false),
  ('253.13', '253.13', 2, '253', 'acreedora', false),
  ('253.14', '253.14', 2, '253', 'acreedora', false),
  ('253.15', '253.15', 2, '253', 'acreedora', false),
  ('253.16', '253.16', 2, '253', 'acreedora', false),
  ('253.17', '253.17', 2, '253', 'acreedora', false),
  ('253.18', '253.18', 2, '253', 'acreedora', false),
  ('254', '254', 1, null, 'acreedora', false),
  ('254.01', '254.01', 2, '254', 'acreedora', false),
  ('255', '255', 1, null, 'acreedora', false),
  ('255.01', '255.01', 2, '255', 'acreedora', false),
  ('256', '256', 1, null, 'acreedora', false),
  ('256.01', '256.01', 2, '256', 'acreedora', false),
  ('257', '257', 1, null, 'acreedora', false),
  ('257.01', '257.01', 2, '257', 'acreedora', false),
  ('258', '258', 1, null, 'acreedora', false),
  ('258.01', '258.01', 2, '258', 'acreedora', false),
  ('259', '259', 1, null, 'acreedora', false),
  ('259.01', '259.01', 2, '259', 'acreedora', false),
  ('259.02', '259.02', 2, '259', 'acreedora', false),
  ('259.03', '259.03', 2, '259', 'acreedora', false),
  ('260', '260', 1, null, 'acreedora', false),
  ('260.01', '260.01', 2, '260', 'acreedora', false),
  ('301', '301', 1, null, 'acreedora', false),
  ('301.01', '301.01', 2, '301', 'acreedora', false),
  ('301.02', '301.02', 2, '301', 'acreedora', false),
  ('301.03', '301.03', 2, '301', 'acreedora', false),
  ('301.04', '301.04', 2, '301', 'acreedora', false),
  ('301.05', '301.05', 2, '301', 'acreedora', false),
  ('302', '302', 1, null, 'acreedora', false),
  ('302.01', '302.01', 2, '302', 'acreedora', false),
  ('302.02', '302.02', 2, '302', 'acreedora', false),
  ('302.03', '302.03', 2, '302', 'acreedora', false),
  ('303', '303', 1, null, 'acreedora', false),
  ('303.01', '303.01', 2, '303', 'acreedora', false),
  ('304', '304', 1, null, 'acreedora', false),
  ('304.01', '304.01', 2, '304', 'acreedora', false),
  ('304.02', '304.02', 2, '304', 'acreedora', false),
  ('304.03', '304.03', 2, '304', 'acreedora', false),
  ('304.04', '304.04', 2, '304', 'acreedora', false),
  ('305', '305', 1, null, 'acreedora', false),
  ('305.01', '305.01', 2, '305', 'acreedora', false),
  ('305.02', '305.02', 2, '305', 'acreedora', false),
  ('305.03', '305.03', 2, '305', 'acreedora', false),
  ('306', '306', 1, null, 'acreedora', false),
  ('306.01', '306.01', 2, '306', 'acreedora', false),
  ('401.02', '401.02', 3, '401', 'acreedora', true),
  ('401.03', '401.03', 3, '401', 'acreedora', true),
  ('401.04', '401.04', 3, '401', 'acreedora', true),
  ('401.05', '401.05', 3, '401', 'acreedora', true),
  ('401.06', '401.06', 3, '401', 'acreedora', true),
  ('401.07', '401.07', 3, '401', 'acreedora', true),
  ('401.08', '401.08', 3, '401', 'acreedora', true),
  ('401.09', '401.09', 3, '401', 'acreedora', true),
  ('401.10', '401.10', 3, '401', 'acreedora', true),
  ('401.11', '401.11', 3, '401', 'acreedora', true),
  ('401.12', '401.12', 3, '401', 'acreedora', true),
  ('401.13', '401.13', 3, '401', 'acreedora', true),
  ('401.14', '401.14', 3, '401', 'acreedora', true),
  ('401.15', '401.15', 3, '401', 'acreedora', true),
  ('401.16', '401.16', 3, '401', 'acreedora', true),
  ('401.17', '401.17', 3, '401', 'acreedora', true),
  ('401.18', '401.18', 3, '401', 'acreedora', true),
  ('401.19', '401.19', 3, '401', 'acreedora', true),
  ('401.20', '401.20', 3, '401', 'acreedora', true),
  ('401.21', '401.21', 3, '401', 'acreedora', true),
  ('401.22', '401.22', 3, '401', 'acreedora', true),
  ('401.23', '401.23', 3, '401', 'acreedora', true),
  ('401.24', '401.24', 3, '401', 'acreedora', true),
  ('401.25', '401.25', 3, '401', 'acreedora', true),
  ('401.26', '401.26', 3, '401', 'acreedora', true),
  ('401.27', '401.27', 3, '401', 'acreedora', true),
  ('401.28', '401.28', 3, '401', 'acreedora', true),
  ('401.29', '401.29', 3, '401', 'acreedora', true),
  ('401.30', '401.30', 3, '401', 'acreedora', true),
  ('401.31', '401.31', 3, '401', 'acreedora', true),
  ('401.32', '401.32', 3, '401', 'acreedora', true),
  ('401.33', '401.33', 3, '401', 'acreedora', true),
  ('401.34', '401.34', 3, '401', 'acreedora', true),
  ('401.35', '401.35', 3, '401', 'acreedora', true),
  ('401.36', '401.36', 3, '401', 'acreedora', true),
  ('401.37', '401.37', 3, '401', 'acreedora', true),
  ('401.38', '401.38', 3, '401', 'acreedora', true),
  ('401.39', '401.39', 3, '401', 'acreedora', true),
  ('401.40', '401.40', 3, '401', 'acreedora', true),
  ('401.41', '401.41', 3, '401', 'acreedora', true),
  ('402.02', '402.02', 3, '402', 'acreedora', true),
  ('402.03', '402.03', 3, '402', 'acreedora', true),
  ('402.04', '402.04', 3, '402', 'acreedora', true),
  ('402.05', '402.05', 3, '402', 'acreedora', true),
  ('403', '403', 1, null, 'acreedora', false),
  ('403.01', '403.01', 2, '403', 'acreedora', false),
  ('403.02', '403.02', 2, '403', 'acreedora', false),
  ('403.03', '403.03', 2, '403', 'acreedora', false),
  ('403.04', '403.04', 2, '403', 'acreedora', false),
  ('403.05', '403.05', 2, '403', 'acreedora', false),
  ('501.01', '501.01', 3, '501', 'deudora', true),
  ('501.02', '501.02', 3, '501', 'deudora', true),
  ('501.03', '501.03', 3, '501', 'deudora', true),
  ('501.04', '501.04', 3, '501', 'deudora', true),
  ('501.05', '501.05', 3, '501', 'deudora', true),
  ('501.06', '501.06', 3, '501', 'deudora', true),
  ('501.07', '501.07', 3, '501', 'deudora', true),
  ('501.08', '501.08', 3, '501', 'deudora', true),
  ('502.01', '502.01', 3, '502', 'deudora', true),
  ('502.02', '502.02', 3, '502', 'deudora', true),
  ('502.03', '502.03', 3, '502', 'deudora', true),
  ('502.04', '502.04', 3, '502', 'deudora', true),
  ('503', '503', 1, null, 'deudora', false),
  ('503.01', '503.01', 2, '503', 'deudora', false),
  ('504', '504', 1, null, 'deudora', false),
  ('504.01', '504.01', 2, '504', 'deudora', false),
  ('504.02', '504.02', 2, '504', 'deudora', false),
  ('504.03', '504.03', 2, '504', 'deudora', false),
  ('504.04', '504.04', 2, '504', 'deudora', false),
  ('504.05', '504.05', 2, '504', 'deudora', false),
  ('504.06', '504.06', 2, '504', 'deudora', false),
  ('504.07', '504.07', 2, '504', 'deudora', false),
  ('504.08', '504.08', 2, '504', 'deudora', false),
  ('504.09', '504.09', 2, '504', 'deudora', false),
  ('504.10', '504.10', 2, '504', 'deudora', false),
  ('504.11', '504.11', 2, '504', 'deudora', false),
  ('504.12', '504.12', 2, '504', 'deudora', false),
  ('504.13', '504.13', 2, '504', 'deudora', false),
  ('504.14', '504.14', 2, '504', 'deudora', false),
  ('504.15', '504.15', 2, '504', 'deudora', false),
  ('504.16', '504.16', 2, '504', 'deudora', false),
  ('504.17', '504.17', 2, '504', 'deudora', false),
  ('504.18', '504.18', 2, '504', 'deudora', false),
  ('504.19', '504.19', 2, '504', 'deudora', false),
  ('504.20', '504.20', 2, '504', 'deudora', false),
  ('504.21', '504.21', 2, '504', 'deudora', false),
  ('504.22', '504.22', 2, '504', 'deudora', false),
  ('504.23', '504.23', 2, '504', 'deudora', false),
  ('504.24', '504.24', 2, '504', 'deudora', false),
  ('504.25', '504.25', 2, '504', 'deudora', false),
  ('505', '505', 1, null, 'deudora', false),
  ('505.01', '505.01', 2, '505', 'deudora', false),
  ('505.02', '505.02', 2, '505', 'deudora', false),
  ('601.02', '601.02', 3, '601', 'deudora', true),
  ('601.03', '601.03', 3, '601', 'deudora', true),
  ('601.04', '601.04', 3, '601', 'deudora', true),
  ('601.05', '601.05', 3, '601', 'deudora', true),
  ('601.06', '601.06', 3, '601', 'deudora', true),
  ('601.07', '601.07', 3, '601', 'deudora', true),
  ('601.08', '601.08', 3, '601', 'deudora', true),
  ('601.09', '601.09', 3, '601', 'deudora', true),
  ('601.10', '601.10', 3, '601', 'deudora', true),
  ('601.11', '601.11', 3, '601', 'deudora', true),
  ('601.12', '601.12', 3, '601', 'deudora', true),
  ('601.13', '601.13', 3, '601', 'deudora', true),
  ('601.14', '601.14', 3, '601', 'deudora', true),
  ('601.15', '601.15', 3, '601', 'deudora', true),
  ('601.16', '601.16', 3, '601', 'deudora', true),
  ('601.17', '601.17', 3, '601', 'deudora', true),
  ('601.18', '601.18', 3, '601', 'deudora', true),
  ('601.19', '601.19', 3, '601', 'deudora', true),
  ('601.20', '601.20', 3, '601', 'deudora', true),
  ('601.21', '601.21', 3, '601', 'deudora', true),
  ('601.22', '601.22', 3, '601', 'deudora', true),
  ('601.23', '601.23', 3, '601', 'deudora', true),
  ('601.24', '601.24', 3, '601', 'deudora', true),
  ('601.25', '601.25', 3, '601', 'deudora', true),
  ('601.26', '601.26', 3, '601', 'deudora', true),
  ('601.27', '601.27', 3, '601', 'deudora', true),
  ('601.28', '601.28', 3, '601', 'deudora', true),
  ('601.29', '601.29', 3, '601', 'deudora', true),
  ('601.30', '601.30', 3, '601', 'deudora', true),
  ('601.31', '601.31', 3, '601', 'deudora', true),
  ('601.32', '601.32', 3, '601', 'deudora', true),
  ('601.33', '601.33', 3, '601', 'deudora', true),
  ('601.34', '601.34', 3, '601', 'deudora', true),
  ('601.35', '601.35', 3, '601', 'deudora', true),
  ('601.36', '601.36', 3, '601', 'deudora', true),
  ('601.37', '601.37', 3, '601', 'deudora', true),
  ('601.38', '601.38', 3, '601', 'deudora', true),
  ('601.39', '601.39', 3, '601', 'deudora', true),
  ('601.40', '601.40', 3, '601', 'deudora', true),
  ('601.41', '601.41', 3, '601', 'deudora', true),
  ('601.42', '601.42', 3, '601', 'deudora', true),
  ('601.43', '601.43', 3, '601', 'deudora', true),
  ('601.44', '601.44', 3, '601', 'deudora', true),
  ('601.45', '601.45', 3, '601', 'deudora', true),
  ('601.46', '601.46', 3, '601', 'deudora', true),
  ('601.47', '601.47', 3, '601', 'deudora', true),
  ('601.48', '601.48', 3, '601', 'deudora', true),
  ('601.49', '601.49', 3, '601', 'deudora', true),
  ('601.50', '601.50', 3, '601', 'deudora', true),
  ('601.51', '601.51', 3, '601', 'deudora', true),
  ('601.52', '601.52', 3, '601', 'deudora', true),
  ('601.53', '601.53', 3, '601', 'deudora', true),
  ('601.54', '601.54', 3, '601', 'deudora', true),
  ('601.55', '601.55', 3, '601', 'deudora', true),
  ('601.56', '601.56', 3, '601', 'deudora', true),
  ('601.57', '601.57', 3, '601', 'deudora', true),
  ('601.58', '601.58', 3, '601', 'deudora', true),
  ('601.59', '601.59', 3, '601', 'deudora', true),
  ('601.60', '601.60', 3, '601', 'deudora', true),
  ('601.61', '601.61', 3, '601', 'deudora', true),
  ('601.62', '601.62', 3, '601', 'deudora', true),
  ('601.63', '601.63', 3, '601', 'deudora', true),
  ('601.64', '601.64', 3, '601', 'deudora', true),
  ('601.65', '601.65', 3, '601', 'deudora', true),
  ('601.66', '601.66', 3, '601', 'deudora', true),
  ('601.67', '601.67', 3, '601', 'deudora', true),
  ('601.68', '601.68', 3, '601', 'deudora', true),
  ('601.69', '601.69', 3, '601', 'deudora', true),
  ('601.70', '601.70', 3, '601', 'deudora', true),
  ('601.71', '601.71', 3, '601', 'deudora', true),
  ('601.72', '601.72', 3, '601', 'deudora', true),
  ('601.73', '601.73', 3, '601', 'deudora', true),
  ('601.74', '601.74', 3, '601', 'deudora', true),
  ('601.75', '601.75', 3, '601', 'deudora', true),
  ('601.76', '601.76', 3, '601', 'deudora', true),
  ('601.77', '601.77', 3, '601', 'deudora', true),
  ('601.78', '601.78', 3, '601', 'deudora', true),
  ('601.79', '601.79', 3, '601', 'deudora', true),
  ('601.80', '601.80', 3, '601', 'deudora', true),
  ('601.81', '601.81', 3, '601', 'deudora', true),
  ('601.82', '601.82', 3, '601', 'deudora', true),
  ('601.83', '601.83', 3, '601', 'deudora', true),
  ('601.84', '601.84', 3, '601', 'deudora', true),
  ('602.02', '602.02', 3, '602', 'deudora', true),
  ('602.03', '602.03', 3, '602', 'deudora', true),
  ('602.04', '602.04', 3, '602', 'deudora', true),
  ('602.05', '602.05', 3, '602', 'deudora', true),
  ('602.06', '602.06', 3, '602', 'deudora', true),
  ('602.07', '602.07', 3, '602', 'deudora', true),
  ('602.08', '602.08', 3, '602', 'deudora', true),
  ('602.09', '602.09', 3, '602', 'deudora', true),
  ('602.10', '602.10', 3, '602', 'deudora', true),
  ('602.11', '602.11', 3, '602', 'deudora', true),
  ('602.12', '602.12', 3, '602', 'deudora', true),
  ('602.13', '602.13', 3, '602', 'deudora', true),
  ('602.14', '602.14', 3, '602', 'deudora', true),
  ('602.15', '602.15', 3, '602', 'deudora', true),
  ('602.16', '602.16', 3, '602', 'deudora', true),
  ('602.17', '602.17', 3, '602', 'deudora', true),
  ('602.18', '602.18', 3, '602', 'deudora', true),
  ('602.19', '602.19', 3, '602', 'deudora', true),
  ('602.20', '602.20', 3, '602', 'deudora', true),
  ('602.21', '602.21', 3, '602', 'deudora', true),
  ('602.22', '602.22', 3, '602', 'deudora', true),
  ('602.23', '602.23', 3, '602', 'deudora', true),
  ('602.24', '602.24', 3, '602', 'deudora', true),
  ('602.25', '602.25', 3, '602', 'deudora', true),
  ('602.26', '602.26', 3, '602', 'deudora', true),
  ('602.27', '602.27', 3, '602', 'deudora', true),
  ('602.28', '602.28', 3, '602', 'deudora', true),
  ('602.29', '602.29', 3, '602', 'deudora', true),
  ('602.30', '602.30', 3, '602', 'deudora', true),
  ('602.31', '602.31', 3, '602', 'deudora', true),
  ('602.32', '602.32', 3, '602', 'deudora', true),
  ('602.33', '602.33', 3, '602', 'deudora', true),
  ('602.34', '602.34', 3, '602', 'deudora', true),
  ('602.35', '602.35', 3, '602', 'deudora', true),
  ('602.36', '602.36', 3, '602', 'deudora', true),
  ('602.37', '602.37', 3, '602', 'deudora', true),
  ('602.38', '602.38', 3, '602', 'deudora', true),
  ('602.39', '602.39', 3, '602', 'deudora', true),
  ('602.40', '602.40', 3, '602', 'deudora', true),
  ('602.41', '602.41', 3, '602', 'deudora', true),
  ('602.42', '602.42', 3, '602', 'deudora', true),
  ('602.43', '602.43', 3, '602', 'deudora', true),
  ('602.44', '602.44', 3, '602', 'deudora', true),
  ('602.45', '602.45', 3, '602', 'deudora', true),
  ('602.46', '602.46', 3, '602', 'deudora', true),
  ('602.47', '602.47', 3, '602', 'deudora', true),
  ('602.48', '602.48', 3, '602', 'deudora', true),
  ('602.49', '602.49', 3, '602', 'deudora', true),
  ('602.50', '602.50', 3, '602', 'deudora', true),
  ('602.51', '602.51', 3, '602', 'deudora', true),
  ('602.52', '602.52', 3, '602', 'deudora', true),
  ('602.53', '602.53', 3, '602', 'deudora', true),
  ('602.54', '602.54', 3, '602', 'deudora', true),
  ('602.55', '602.55', 3, '602', 'deudora', true),
  ('602.56', '602.56', 3, '602', 'deudora', true),
  ('602.57', '602.57', 3, '602', 'deudora', true),
  ('602.58', '602.58', 3, '602', 'deudora', true),
  ('602.59', '602.59', 3, '602', 'deudora', true),
  ('602.60', '602.60', 3, '602', 'deudora', true),
  ('602.61', '602.61', 3, '602', 'deudora', true),
  ('602.62', '602.62', 3, '602', 'deudora', true),
  ('602.63', '602.63', 3, '602', 'deudora', true),
  ('602.64', '602.64', 3, '602', 'deudora', true),
  ('602.65', '602.65', 3, '602', 'deudora', true),
  ('602.66', '602.66', 3, '602', 'deudora', true),
  ('602.67', '602.67', 3, '602', 'deudora', true),
  ('602.68', '602.68', 3, '602', 'deudora', true),
  ('602.69', '602.69', 3, '602', 'deudora', true),
  ('602.70', '602.70', 3, '602', 'deudora', true),
  ('602.71', '602.71', 3, '602', 'deudora', true),
  ('602.72', '602.72', 3, '602', 'deudora', true),
  ('602.73', '602.73', 3, '602', 'deudora', true),
  ('602.74', '602.74', 3, '602', 'deudora', true),
  ('602.75', '602.75', 3, '602', 'deudora', true),
  ('602.76', '602.76', 3, '602', 'deudora', true),
  ('602.77', '602.77', 3, '602', 'deudora', true),
  ('602.78', '602.78', 3, '602', 'deudora', true),
  ('602.79', '602.79', 3, '602', 'deudora', true),
  ('602.80', '602.80', 3, '602', 'deudora', true),
  ('602.81', '602.81', 3, '602', 'deudora', true),
  ('602.82', '602.82', 3, '602', 'deudora', true),
  ('602.83', '602.83', 3, '602', 'deudora', true),
  ('602.84', '602.84', 3, '602', 'deudora', true),
  ('603.03', '603.03', 3, '603', 'deudora', true),
  ('603.04', '603.04', 3, '603', 'deudora', true),
  ('603.05', '603.05', 3, '603', 'deudora', true),
  ('603.06', '603.06', 3, '603', 'deudora', true),
  ('603.07', '603.07', 3, '603', 'deudora', true),
  ('603.08', '603.08', 3, '603', 'deudora', true),
  ('603.09', '603.09', 3, '603', 'deudora', true),
  ('603.10', '603.10', 3, '603', 'deudora', true),
  ('603.11', '603.11', 3, '603', 'deudora', true),
  ('603.12', '603.12', 3, '603', 'deudora', true),
  ('603.13', '603.13', 3, '603', 'deudora', true),
  ('603.14', '603.14', 3, '603', 'deudora', true),
  ('603.15', '603.15', 3, '603', 'deudora', true),
  ('603.16', '603.16', 3, '603', 'deudora', true),
  ('603.17', '603.17', 3, '603', 'deudora', true),
  ('603.18', '603.18', 3, '603', 'deudora', true),
  ('603.19', '603.19', 3, '603', 'deudora', true),
  ('603.20', '603.20', 3, '603', 'deudora', true),
  ('603.21', '603.21', 3, '603', 'deudora', true),
  ('603.22', '603.22', 3, '603', 'deudora', true),
  ('603.23', '603.23', 3, '603', 'deudora', true),
  ('603.24', '603.24', 3, '603', 'deudora', true),
  ('603.25', '603.25', 3, '603', 'deudora', true),
  ('603.26', '603.26', 3, '603', 'deudora', true),
  ('603.27', '603.27', 3, '603', 'deudora', true),
  ('603.28', '603.28', 3, '603', 'deudora', true),
  ('603.29', '603.29', 3, '603', 'deudora', true),
  ('603.30', '603.30', 3, '603', 'deudora', true),
  ('603.31', '603.31', 3, '603', 'deudora', true),
  ('603.32', '603.32', 3, '603', 'deudora', true),
  ('603.33', '603.33', 3, '603', 'deudora', true),
  ('603.34', '603.34', 3, '603', 'deudora', true),
  ('603.35', '603.35', 3, '603', 'deudora', true),
  ('603.36', '603.36', 3, '603', 'deudora', true),
  ('603.37', '603.37', 3, '603', 'deudora', true),
  ('603.38', '603.38', 3, '603', 'deudora', true),
  ('603.39', '603.39', 3, '603', 'deudora', true),
  ('603.40', '603.40', 3, '603', 'deudora', true),
  ('603.41', '603.41', 3, '603', 'deudora', true),
  ('603.42', '603.42', 3, '603', 'deudora', true),
  ('603.43', '603.43', 3, '603', 'deudora', true),
  ('603.44', '603.44', 3, '603', 'deudora', true),
  ('603.45', '603.45', 3, '603', 'deudora', true),
  ('603.46', '603.46', 3, '603', 'deudora', true),
  ('603.47', '603.47', 3, '603', 'deudora', true),
  ('603.48', '603.48', 3, '603', 'deudora', true),
  ('603.49', '603.49', 3, '603', 'deudora', true),
  ('603.50', '603.50', 3, '603', 'deudora', true),
  ('603.51', '603.51', 3, '603', 'deudora', true),
  ('603.52', '603.52', 3, '603', 'deudora', true),
  ('603.53', '603.53', 3, '603', 'deudora', true),
  ('603.54', '603.54', 3, '603', 'deudora', true),
  ('603.55', '603.55', 3, '603', 'deudora', true),
  ('603.56', '603.56', 3, '603', 'deudora', true),
  ('603.57', '603.57', 3, '603', 'deudora', true),
  ('603.58', '603.58', 3, '603', 'deudora', true),
  ('603.59', '603.59', 3, '603', 'deudora', true),
  ('603.60', '603.60', 3, '603', 'deudora', true),
  ('603.61', '603.61', 3, '603', 'deudora', true),
  ('603.62', '603.62', 3, '603', 'deudora', true),
  ('603.63', '603.63', 3, '603', 'deudora', true),
  ('603.64', '603.64', 3, '603', 'deudora', true),
  ('603.65', '603.65', 3, '603', 'deudora', true),
  ('603.66', '603.66', 3, '603', 'deudora', true),
  ('603.67', '603.67', 3, '603', 'deudora', true),
  ('603.68', '603.68', 3, '603', 'deudora', true),
  ('603.69', '603.69', 3, '603', 'deudora', true),
  ('603.70', '603.70', 3, '603', 'deudora', true),
  ('603.71', '603.71', 3, '603', 'deudora', true),
  ('603.72', '603.72', 3, '603', 'deudora', true),
  ('603.73', '603.73', 3, '603', 'deudora', true),
  ('603.74', '603.74', 3, '603', 'deudora', true),
  ('603.75', '603.75', 3, '603', 'deudora', true),
  ('603.76', '603.76', 3, '603', 'deudora', true),
  ('603.77', '603.77', 3, '603', 'deudora', true),
  ('603.78', '603.78', 3, '603', 'deudora', true),
  ('603.79', '603.79', 3, '603', 'deudora', true),
  ('603.80', '603.80', 3, '603', 'deudora', true),
  ('603.81', '603.81', 3, '603', 'deudora', true),
  ('603.82', '603.82', 3, '603', 'deudora', true),
  ('604', '604', 1, null, 'deudora', false),
  ('604.01', '604.01', 2, '604', 'deudora', false),
  ('604.02', '604.02', 2, '604', 'deudora', false),
  ('604.03', '604.03', 2, '604', 'deudora', false),
  ('604.04', '604.04', 2, '604', 'deudora', false),
  ('604.05', '604.05', 2, '604', 'deudora', false),
  ('604.06', '604.06', 2, '604', 'deudora', false),
  ('604.07', '604.07', 2, '604', 'deudora', false),
  ('604.08', '604.08', 2, '604', 'deudora', false),
  ('604.09', '604.09', 2, '604', 'deudora', false),
  ('604.10', '604.10', 2, '604', 'deudora', false),
  ('604.11', '604.11', 2, '604', 'deudora', false),
  ('604.12', '604.12', 2, '604', 'deudora', false),
  ('604.13', '604.13', 2, '604', 'deudora', false),
  ('604.14', '604.14', 2, '604', 'deudora', false),
  ('604.15', '604.15', 2, '604', 'deudora', false),
  ('604.16', '604.16', 2, '604', 'deudora', false),
  ('604.17', '604.17', 2, '604', 'deudora', false),
  ('604.18', '604.18', 2, '604', 'deudora', false),
  ('604.19', '604.19', 2, '604', 'deudora', false),
  ('604.20', '604.20', 2, '604', 'deudora', false),
  ('604.21', '604.21', 2, '604', 'deudora', false),
  ('604.22', '604.22', 2, '604', 'deudora', false),
  ('604.23', '604.23', 2, '604', 'deudora', false),
  ('604.24', '604.24', 2, '604', 'deudora', false),
  ('604.25', '604.25', 2, '604', 'deudora', false),
  ('604.26', '604.26', 2, '604', 'deudora', false),
  ('604.27', '604.27', 2, '604', 'deudora', false),
  ('604.28', '604.28', 2, '604', 'deudora', false),
  ('604.29', '604.29', 2, '604', 'deudora', false),
  ('604.30', '604.30', 2, '604', 'deudora', false),
  ('604.31', '604.31', 2, '604', 'deudora', false),
  ('604.32', '604.32', 2, '604', 'deudora', false),
  ('604.33', '604.33', 2, '604', 'deudora', false),
  ('604.34', '604.34', 2, '604', 'deudora', false),
  ('604.35', '604.35', 2, '604', 'deudora', false),
  ('604.36', '604.36', 2, '604', 'deudora', false),
  ('604.37', '604.37', 2, '604', 'deudora', false),
  ('604.38', '604.38', 2, '604', 'deudora', false),
  ('604.39', '604.39', 2, '604', 'deudora', false),
  ('604.40', '604.40', 2, '604', 'deudora', false),
  ('604.41', '604.41', 2, '604', 'deudora', false),
  ('604.42', '604.42', 2, '604', 'deudora', false),
  ('604.43', '604.43', 2, '604', 'deudora', false),
  ('604.44', '604.44', 2, '604', 'deudora', false),
  ('604.45', '604.45', 2, '604', 'deudora', false),
  ('604.46', '604.46', 2, '604', 'deudora', false),
  ('604.47', '604.47', 2, '604', 'deudora', false),
  ('604.48', '604.48', 2, '604', 'deudora', false),
  ('604.49', '604.49', 2, '604', 'deudora', false),
  ('604.50', '604.50', 2, '604', 'deudora', false),
  ('604.51', '604.51', 2, '604', 'deudora', false),
  ('604.52', '604.52', 2, '604', 'deudora', false),
  ('604.53', '604.53', 2, '604', 'deudora', false),
  ('604.54', '604.54', 2, '604', 'deudora', false),
  ('604.55', '604.55', 2, '604', 'deudora', false),
  ('604.56', '604.56', 2, '604', 'deudora', false),
  ('604.57', '604.57', 2, '604', 'deudora', false),
  ('604.58', '604.58', 2, '604', 'deudora', false),
  ('604.59', '604.59', 2, '604', 'deudora', false),
  ('604.60', '604.60', 2, '604', 'deudora', false),
  ('604.61', '604.61', 2, '604', 'deudora', false),
  ('604.62', '604.62', 2, '604', 'deudora', false),
  ('604.63', '604.63', 2, '604', 'deudora', false),
  ('604.64', '604.64', 2, '604', 'deudora', false),
  ('604.65', '604.65', 2, '604', 'deudora', false),
  ('604.66', '604.66', 2, '604', 'deudora', false),
  ('604.67', '604.67', 2, '604', 'deudora', false),
  ('604.68', '604.68', 2, '604', 'deudora', false),
  ('604.69', '604.69', 2, '604', 'deudora', false),
  ('604.70', '604.70', 2, '604', 'deudora', false),
  ('604.71', '604.71', 2, '604', 'deudora', false),
  ('604.72', '604.72', 2, '604', 'deudora', false),
  ('604.73', '604.73', 2, '604', 'deudora', false),
  ('604.74', '604.74', 2, '604', 'deudora', false),
  ('604.75', '604.75', 2, '604', 'deudora', false),
  ('604.76', '604.76', 2, '604', 'deudora', false),
  ('604.77', '604.77', 2, '604', 'deudora', false),
  ('604.78', '604.78', 2, '604', 'deudora', false),
  ('604.79', '604.79', 2, '604', 'deudora', false),
  ('604.80', '604.80', 2, '604', 'deudora', false),
  ('604.81', '604.81', 2, '604', 'deudora', false),
  ('604.82', '604.82', 2, '604', 'deudora', false),
  ('605', '605', 1, null, 'deudora', false),
  ('605.01', '605.01', 2, '605', 'deudora', false),
  ('605.02', '605.02', 2, '605', 'deudora', false),
  ('605.03', '605.03', 2, '605', 'deudora', false),
  ('605.04', '605.04', 2, '605', 'deudora', false),
  ('605.05', '605.05', 2, '605', 'deudora', false),
  ('605.06', '605.06', 2, '605', 'deudora', false),
  ('605.07', '605.07', 2, '605', 'deudora', false),
  ('605.08', '605.08', 2, '605', 'deudora', false),
  ('605.09', '605.09', 2, '605', 'deudora', false),
  ('605.10', '605.10', 2, '605', 'deudora', false),
  ('605.11', '605.11', 2, '605', 'deudora', false),
  ('605.12', '605.12', 2, '605', 'deudora', false),
  ('605.13', '605.13', 2, '605', 'deudora', false),
  ('605.14', '605.14', 2, '605', 'deudora', false),
  ('605.15', '605.15', 2, '605', 'deudora', false),
  ('605.16', '605.16', 2, '605', 'deudora', false),
  ('605.17', '605.17', 2, '605', 'deudora', false),
  ('605.18', '605.18', 2, '605', 'deudora', false),
  ('605.19', '605.19', 2, '605', 'deudora', false),
  ('605.20', '605.20', 2, '605', 'deudora', false),
  ('605.21', '605.21', 2, '605', 'deudora', false),
  ('605.22', '605.22', 2, '605', 'deudora', false),
  ('605.23', '605.23', 2, '605', 'deudora', false),
  ('605.24', '605.24', 2, '605', 'deudora', false),
  ('605.25', '605.25', 2, '605', 'deudora', false),
  ('605.26', '605.26', 2, '605', 'deudora', false),
  ('605.27', '605.27', 2, '605', 'deudora', false),
  ('605.28', '605.28', 2, '605', 'deudora', false),
  ('605.29', '605.29', 2, '605', 'deudora', false),
  ('605.30', '605.30', 2, '605', 'deudora', false),
  ('605.31', '605.31', 2, '605', 'deudora', false),
  ('606', '606', 1, null, 'deudora', false),
  ('606.01', '606.01', 2, '606', 'deudora', false),
  ('607', '607', 1, null, 'deudora', false),
  ('607.01', '607.01', 2, '607', 'deudora', false),
  ('608', '608', 1, null, 'deudora', false),
  ('608.01', '608.01', 2, '608', 'deudora', false),
  ('609', '609', 1, null, 'deudora', false),
  ('609.01', '609.01', 2, '609', 'deudora', false),
  ('610', '610', 1, null, 'deudora', false),
  ('610.01', '610.01', 2, '610', 'deudora', false),
  ('611', '611', 1, null, 'deudora', false),
  ('611.01', '611.01', 2, '611', 'deudora', false),
  ('611.02', '611.02', 2, '611', 'deudora', false),
  ('612', '612', 1, null, 'deudora', false),
  ('612.01', '612.01', 2, '612', 'deudora', false),
  ('613', '613', 1, null, 'deudora', false),
  ('613.01', '613.01', 2, '613', 'deudora', false),
  ('613.02', '613.02', 2, '613', 'deudora', false),
  ('613.03', '613.03', 2, '613', 'deudora', false),
  ('613.04', '613.04', 2, '613', 'deudora', false),
  ('613.05', '613.05', 2, '613', 'deudora', false),
  ('613.06', '613.06', 2, '613', 'deudora', false),
  ('613.07', '613.07', 2, '613', 'deudora', false),
  ('613.08', '613.08', 2, '613', 'deudora', false),
  ('613.09', '613.09', 2, '613', 'deudora', false),
  ('613.10', '613.10', 2, '613', 'deudora', false),
  ('613.11', '613.11', 2, '613', 'deudora', false),
  ('613.12', '613.12', 2, '613', 'deudora', false),
  ('613.13', '613.13', 2, '613', 'deudora', false),
  ('613.14', '613.14', 2, '613', 'deudora', false),
  ('613.15', '613.15', 2, '613', 'deudora', false),
  ('613.16', '613.16', 2, '613', 'deudora', false),
  ('613.17', '613.17', 2, '613', 'deudora', false),
  ('613.18', '613.18', 2, '613', 'deudora', false),
  ('614', '614', 1, null, 'deudora', false),
  ('614.01', '614.01', 2, '614', 'deudora', false),
  ('614.02', '614.02', 2, '614', 'deudora', false),
  ('614.03', '614.03', 2, '614', 'deudora', false),
  ('614.04', '614.04', 2, '614', 'deudora', false),
  ('614.05', '614.05', 2, '614', 'deudora', false),
  ('614.06', '614.06', 2, '614', 'deudora', false),
  ('614.07', '614.07', 2, '614', 'deudora', false),
  ('614.08', '614.08', 2, '614', 'deudora', false),
  ('614.09', '614.09', 2, '614', 'deudora', false),
  ('614.10', '614.10', 2, '614', 'deudora', false),
  ('701', '701', 1, null, 'acreedora', false),
  ('701.01', '701.01', 2, '701', 'acreedora', false),
  ('701.02', '701.02', 2, '701', 'acreedora', false),
  ('701.03', '701.03', 2, '701', 'acreedora', false),
  ('701.04', '701.04', 2, '701', 'acreedora', false),
  ('701.05', '701.05', 2, '701', 'acreedora', false),
  ('701.06', '701.06', 2, '701', 'acreedora', false),
  ('701.07', '701.07', 2, '701', 'acreedora', false),
  ('701.08', '701.08', 2, '701', 'acreedora', false),
  ('701.09', '701.09', 2, '701', 'acreedora', false),
  ('701.10', '701.10', 2, '701', 'acreedora', false),
  ('701.11', '701.11', 2, '701', 'acreedora', false),
  ('702', '702', 1, null, 'acreedora', false),
  ('702.01', '702.01', 2, '702', 'acreedora', false),
  ('702.02', '702.02', 2, '702', 'acreedora', false),
  ('702.03', '702.03', 2, '702', 'acreedora', false),
  ('702.04', '702.04', 2, '702', 'acreedora', false),
  ('702.05', '702.05', 2, '702', 'acreedora', false),
  ('702.06', '702.06', 2, '702', 'acreedora', false),
  ('702.07', '702.07', 2, '702', 'acreedora', false),
  ('702.08', '702.08', 2, '702', 'acreedora', false),
  ('702.09', '702.09', 2, '702', 'acreedora', false),
  ('702.10', '702.10', 2, '702', 'acreedora', false),
  ('703', '703', 1, null, 'acreedora', false),
  ('703.01', '703.01', 2, '703', 'acreedora', false),
  ('703.02', '703.02', 2, '703', 'acreedora', false),
  ('703.03', '703.03', 2, '703', 'acreedora', false),
  ('703.04', '703.04', 2, '703', 'acreedora', false),
  ('703.05', '703.05', 2, '703', 'acreedora', false),
  ('703.06', '703.06', 2, '703', 'acreedora', false),
  ('703.07', '703.07', 2, '703', 'acreedora', false),
  ('703.08', '703.08', 2, '703', 'acreedora', false),
  ('703.09', '703.09', 2, '703', 'acreedora', false),
  ('703.10', '703.10', 2, '703', 'acreedora', false),
  ('703.11', '703.11', 2, '703', 'acreedora', false),
  ('703.12', '703.12', 2, '703', 'acreedora', false),
  ('703.13', '703.13', 2, '703', 'acreedora', false),
  ('703.14', '703.14', 2, '703', 'acreedora', false),
  ('703.15', '703.15', 2, '703', 'acreedora', false),
  ('703.16', '703.16', 2, '703', 'acreedora', false),
  ('703.17', '703.17', 2, '703', 'acreedora', false),
  ('703.18', '703.18', 2, '703', 'acreedora', false),
  ('703.19', '703.19', 2, '703', 'acreedora', false),
  ('703.20', '703.20', 2, '703', 'acreedora', false),
  ('703.21', '703.21', 2, '703', 'acreedora', false),
  ('704', '704', 1, null, 'acreedora', false),
  ('704.01', '704.01', 2, '704', 'acreedora', false),
  ('704.02', '704.02', 2, '704', 'acreedora', false),
  ('704.03', '704.03', 2, '704', 'acreedora', false),
  ('704.04', '704.04', 2, '704', 'acreedora', false),
  ('704.05', '704.05', 2, '704', 'acreedora', false),
  ('704.06', '704.06', 2, '704', 'acreedora', false),
  ('704.07', '704.07', 2, '704', 'acreedora', false),
  ('704.08', '704.08', 2, '704', 'acreedora', false),
  ('704.09', '704.09', 2, '704', 'acreedora', false),
  ('704.10', '704.10', 2, '704', 'acreedora', false),
  ('704.11', '704.11', 2, '704', 'acreedora', false),
  ('704.12', '704.12', 2, '704', 'acreedora', false),
  ('704.13', '704.13', 2, '704', 'acreedora', false),
  ('704.14', '704.14', 2, '704', 'acreedora', false),
  ('704.15', '704.15', 2, '704', 'acreedora', false),
  ('704.16', '704.16', 2, '704', 'acreedora', false),
  ('704.17', '704.17', 2, '704', 'acreedora', false),
  ('704.18', '704.18', 2, '704', 'acreedora', false),
  ('704.19', '704.19', 2, '704', 'acreedora', false),
  ('704.20', '704.20', 2, '704', 'acreedora', false),
  ('704.21', '704.21', 2, '704', 'acreedora', false),
  ('704.22', '704.22', 2, '704', 'acreedora', false),
  ('704.23', '704.23', 2, '704', 'acreedora', false),
  ('801', '801', 1, null, 'deudora', false),
  ('801.01', '801.01', 2, '801', 'deudora', false),
  ('801.02', '801.02', 2, '801', 'deudora', false),
  ('802', '802', 1, null, 'deudora', false),
  ('802.01', '802.01', 2, '802', 'deudora', false),
  ('802.02', '802.02', 2, '802', 'deudora', false),
  ('803', '803', 1, null, 'deudora', false),
  ('803.01', '803.01', 2, '803', 'deudora', false),
  ('803.02', '803.02', 2, '803', 'deudora', false),
  ('804', '804', 1, null, 'deudora', false),
  ('804.01', '804.01', 2, '804', 'deudora', false),
  ('804.02', '804.02', 2, '804', 'deudora', false),
  ('805', '805', 1, null, 'deudora', false),
  ('805.01', '805.01', 2, '805', 'deudora', false),
  ('805.02', '805.02', 2, '805', 'deudora', false),
  ('806', '806', 1, null, 'deudora', false),
  ('806.01', '806.01', 2, '806', 'deudora', false),
  ('806.02', '806.02', 2, '806', 'deudora', false),
  ('807', '807', 1, null, 'deudora', false),
  ('807.01', '807.01', 2, '807', 'deudora', false),
  ('807.02', '807.02', 2, '807', 'deudora', false),
  ('808', '808', 1, null, 'deudora', false),
  ('808.01', '808.01', 2, '808', 'deudora', false),
  ('808.02', '808.02', 2, '808', 'deudora', false),
  ('809', '809', 1, null, 'deudora', false),
  ('809.01', '809.01', 2, '809', 'deudora', false),
  ('809.02', '809.02', 2, '809', 'deudora', false),
  ('810', '810', 1, null, 'deudora', false),
  ('810.01', '810.01', 2, '810', 'deudora', false),
  ('810.02', '810.02', 2, '810', 'deudora', false),
  ('811', '811', 1, null, 'deudora', false),
  ('811.01', '811.01', 2, '811', 'deudora', false),
  ('811.02', '811.02', 2, '811', 'deudora', false),
  ('812', '812', 1, null, 'deudora', false),
  ('812.01', '812.01', 2, '812', 'deudora', false),
  ('812.02', '812.02', 2, '812', 'deudora', false),
  ('813', '813', 1, null, 'deudora', false),
  ('813.01', '813.01', 2, '813', 'deudora', false),
  ('813.02', '813.02', 2, '813', 'deudora', false),
  ('814', '814', 1, null, 'deudora', false),
  ('814.01', '814.01', 2, '814', 'deudora', false),
  ('814.02', '814.02', 2, '814', 'deudora', false),
  ('815', '815', 1, null, 'deudora', false),
  ('815.01', '815.01', 2, '815', 'deudora', false),
  ('815.02', '815.02', 2, '815', 'deudora', false),
  ('816', '816', 1, null, 'deudora', false),
  ('816.01', '816.01', 2, '816', 'deudora', false),
  ('816.02', '816.02', 2, '816', 'deudora', false),
  ('899', '899', 1, null, 'deudora', false),
  ('899.01', '899.01', 2, '899', 'deudora', false),
  ('899.02', '899.02', 2, '899', 'deudora', false)
on conflict (code) do nothing;


-- ==== 0201_cfdi_xml_falso_limpieza.sql ====
-- 0201 — CFDI demo: xml_hash/xml_storage_path nullables y limpieza de rutas falsas
-- ---------------------------------------------------------------------------
-- El seeder demo escribía una ruta ("demo/sin-xml/...") y un xml_hash falsos
-- porque ambas columnas eran NOT NULL. Eso hacía que la bandeja dijera "Con XML"
-- (tieneXml) sobre documentos sin archivo. Se relajan a nullable y se limpian los
-- 14 comprobantes sintéticos (8 del seeder + 5 fixtures de test + 1 con ruta real
-- cuyo archivo no existe en ningún bucket).

alter table public.cfdi_documents alter column xml_hash drop not null;
alter table public.cfdi_documents alter column xml_storage_path drop not null;

update public.cfdi_documents
set xml_hash = null, xml_storage_path = null
where uuid in (
  -- 5 fixtures de test (entidad f6e17252…)
  '6408FA72-7238-4456-A39F-33EA0686B85F',
  '712D247F-B1E1-42F0-8B74-686753A1108A',
  'A1B2C3D4-1111-4222-8333-444455556666',
  'AFF5767A-F0AB-45AF-A833-ED98EDB81621',
  'CF6B1FF1-B16F-4A54-BB74-CD01F0455013',
  -- 8 del seeder demo (entidad f6e33e79…)
  '36998A19-D691-4398-A16C-EDE11C2C3F6D',
  '5E51AFC6-89DA-4F74-A51F-FA222D8F5CBB',
  '88AB7522-E985-40D1-A875-6A635B1B7831',
  '8DED2B6F-004B-4762-A9E6-706434F239B6',
  'CD930EEF-AD5F-48E0-ABD4-888F7DF1D6A2',
  'F0C0EB04-97E8-4E86-ABF4-BD29D8BC3C37',
  'F150E844-A09D-4D33-A529-9422EBED0251',
  'FEBCDFAC-29DD-4390-A8AB-160D734BFEAC',
  -- 1 con path cfdi/... pero sin archivo en ningún bucket
  'D52E3503-8009-4D73-9DB3-F9052386FC07'
);


-- ==== 0202_legal_entities_migration_date.sql ====
-- 0202 — Fecha de migración por entidad
-- ---------------------------------------------------------------------------
-- La pantalla de Saldos iniciales no tenía dónde guardar la fecha de migración
-- (solo la usaba la póliza de apertura); al recargar volvía al 1.º del mes en
-- curso. Se persiste por entidad para que la apertura en ceros también la deje.

alter table public.legal_entities add column if not exists migration_date date;


-- ==== 0203_save_cfdi_accounting_proposal.sql ====
-- 0203 — Propuestas contables desde CFDI (source_key 'cfdi:' + snapshot)
-- ---------------------------------------------------------------------------
-- save_accounting_proposal solo crea 'manual:' y no fija source_data, así que
-- approve_accounting_proposal fallaría con «La fuente cambió». Este RPC guarda
-- source_key='cfdi:<id>' y source_data=snapshot del CFDI para que el guard de
-- cambio funcione. Crea SOLO propuestas 'draft': la contabilización es aparte
-- y humana (approve_accounting_proposal).

create or replace function public.save_cfdi_accounting_proposal(
  p_entity uuid,
  p_cfdi uuid,
  p_date date,
  p_concept text,
  p_lines jsonb,
  p_source jsonb
) returns uuid
language plpgsql
security definer
set search_path to 'public','pg_catalog'
as $function$
declare v_org uuid; v_id uuid;
begin
  select organization_id into v_org from legal_entities where id = p_entity;
  if auth.uid() is null or not coalesce(public.has_org_role(v_org, array['owner','admin','accountant']), false) then
    raise exception 'No autorizado.';
  end if;
  if p_date is null or coalesce(btrim(p_concept), '') = '' then
    raise exception 'Fecha y concepto son obligatorios.';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 2 then
    raise exception 'Se requieren al menos dos partidas.';
  end if;
  insert into accounting_proposals(organization_id, legal_entity_id, source_key, entry_date, concept, lines, source_data, status, created_by)
  values (v_org, p_entity, 'cfdi:' || p_cfdi::text, p_date, p_concept, p_lines, p_source, 'draft', auth.uid())
  on conflict (legal_entity_id, source_key) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from accounting_proposals
     where legal_entity_id = p_entity and source_key = 'cfdi:' || p_cfdi::text and status = 'draft';
    if v_id is null then raise exception 'Ya existe una propuesta para este CFDI con otros datos; revísala antes de regenerarla.'; end if;
  end if;
  return v_id;
end
$function$;

grant execute on function public.save_cfdi_accounting_proposal(uuid, uuid, date, text, jsonb, jsonb) to authenticated;


-- ==== 0204_approve_cfdi_snapshot_guard.sql ====
-- 0204 — Guard de cambio del approve alineado al snapshot del constructor de CFDI
-- ---------------------------------------------------------------------------
-- approve_accounting_proposal comparaba (para source_key 'cfdi:') la fila
-- COMPLETA de cfdi_documents (to_jsonb(c)) contra el snapshot de 7 campos que
-- guarda save_cfdi_accounting_proposal. Los JSON nunca coincidían y TODA
-- propuesta del constructor fallaba con «La fuente cambió».
-- Ahora compara la MISMA proyección de 7 campos (uuid, subtotal, iva, total,
-- ret_isr, ret_iva, metodo_pago). Seguro: el constructor es el único flujo que
-- crea propuestas 'cfdi:' y ese es su snapshot.
CREATE OR REPLACE FUNCTION public.approve_accounting_proposal(p_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v accounting_proposals%rowtype; v_period uuid; v_entry uuid; v_num bigint; l jsonb; v_n int:=0; v_debit numeric:=0; v_credit numeric:=0; v_source jsonb;
begin
 select * into v from accounting_proposals where id=p_id for update;
 if not found or auth.uid() is null or not coalesce(public.has_org_role(v.organization_id,array['owner','admin','accountant']),false) then raise exception 'No autorizado.'; end if;
 if v.status='posted' then return v.journal_entry_id; end if;
 if v.source_data is not null then
  if v.source_key like 'cfdi:%' then select jsonb_build_object('uuid',c.uuid,'subtotal',round(c.subtotal_amount,2),'iva',round(c.iva_amount,2),'total',round(c.total_amount,2),'ret_isr',round(c.ret_isr,2),'ret_iva',round(c.ret_iva,2),'metodo_pago',c.payment_method) into v_source from cfdi_documents c where id=split_part(v.source_key,':',2)::uuid and organization_id=v.organization_id and legal_entity_id=v.legal_entity_id for update;
  elsif v.source_key like 'collection:%' then select to_jsonb(c) into v_source from payment_collections c where id=split_part(v.source_key,':',2)::uuid and organization_id=v.organization_id and legal_entity_id=v.legal_entity_id for update;
  elsif v.source_key like 'bank:%' then select to_jsonb(c)||jsonb_build_object('currency',a.currency) into v_source from bank_transactions c join bank_accounts a on a.id=c.bank_account_id and a.organization_id=c.organization_id and a.legal_entity_id=c.legal_entity_id where c.id=split_part(v.source_key,':',2)::uuid and c.organization_id=v.organization_id and c.legal_entity_id=v.legal_entity_id for update of c;
  end if;
  if v_source is distinct from v.source_data then raise exception 'La fuente cambió. Regenere la propuesta y revise las partidas.';end if;
 end if;
 -- Serializar numeración por entidad y coordinar aprobación con el cierre del período.
 perform pg_advisory_xact_lock(hashtextextended(v.legal_entity_id::text,0));
 select id into v_period from fiscal_periods where organization_id=v.organization_id and legal_entity_id=v.legal_entity_id and fiscal_year=extract(year from v.entry_date) and month=extract(month from v.entry_date) and status in ('open','reopened') for update;
 if v_period is null then raise exception 'No existe un período abierto para la fecha.'; end if;
 for l in select value from jsonb_array_elements(v.lines) loop
  if not exists(select 1 from chart_of_accounts where id=(l->>'account_id')::uuid and organization_id=v.organization_id and legal_entity_id=v.legal_entity_id and is_active) then raise exception 'Cuenta inválida o de otra entidad.'; end if;
  if coalesce(l->>'debit','') !~ '^[0-9]+([.][0-9]{1,2})?$' or coalesce(l->>'credit','') !~ '^[0-9]+([.][0-9]{1,2})?$' or (l->>'debit')::numeric<0 or (l->>'credit')::numeric<0 or round((l->>'debit')::numeric,2)<>(l->>'debit')::numeric or round((l->>'credit')::numeric,2)<>(l->>'credit')::numeric or ((l->>'debit')::numeric>0)=((l->>'credit')::numeric>0) then raise exception 'Partida inválida: use centavos exactos y un único lado positivo.'; end if;
  v_debit:=v_debit+(l->>'debit')::numeric; v_credit:=v_credit+(l->>'credit')::numeric;
 end loop;
 if v_debit<>v_credit or v_debit<=0 then raise exception 'La propuesta no cuadra exactamente.'; end if;
 select coalesce(max(entry_number),0)+1 into v_num from journal_entries where legal_entity_id=v.legal_entity_id and entry_type='diario';
 insert into journal_entries(organization_id,legal_entity_id,fiscal_period_id,entry_number,entry_date,entry_type,sat_poliza_type,concept,status,created_by)
 values(v.organization_id,v.legal_entity_id,v_period,v_num,v.entry_date,'diario','D',v.concept,'draft',auth.uid()) returning id into v_entry;
 for l in select value from jsonb_array_elements(v.lines) loop
  v_n:=v_n+1;
  insert into journal_lines(organization_id,legal_entity_id,journal_entry_id,account_id,line_number,concept,debit,credit,uuid_cfdi,rfc)
  values(v.organization_id,v.legal_entity_id,v_entry,(l->>'account_id')::uuid,v_n,coalesce(nullif(l->>'concept',''),v.concept),(l->>'debit')::numeric,(l->>'credit')::numeric,case when v.rule_version is not null then nullif(l->>'uuid_cfdi','') else null end,case when v.rule_version is not null then l->>'rfc' else null end);
 end loop;
 update accounting_proposals set journal_entry_id=v_entry where id=p_id;
 update journal_entries set status='posted',posted_by=auth.uid(),posted_at=now() where id=v_entry;
 update accounting_proposals set status='posted',journal_entry_id=v_entry,approved_by=auth.uid(),approved_at=now() where id=p_id;
 return v_entry;
end $function$




-- ==== 0205_admin_sales_documents.sql ====
-- 0205 — Documentos de ayuda para ventas (Fase 1 del CRM del panel)
-- Bucket privado `sales-docs`; solo administradores KONTIA (admin_es_kontia).

create table if not exists public.admin_sales_documents (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  category text not null default 'otro' check (category in ('ficha_producto','argumentario','propuesta','caso_exito','faq','precios','otro')),
  tags text[] not null default '{}',
  kind text not null check (kind in ('file','link')),
  external_url text,
  current_version int not null default 0 check (current_version >= 0),
  status text not null default 'active' check (status in ('active','archived')),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'link' and external_url is not null) or (kind = 'file'))
);

create table if not exists public.admin_sales_document_versions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.admin_sales_documents(id) on delete cascade,
  version int not null check (version >= 1),
  file_path text not null,
  file_name text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  change_note text,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (document_id, version)
);
create index if not exists admin_sales_docs_category_idx on public.admin_sales_documents(category, status);
create index if not exists admin_sales_doc_versions_doc_idx on public.admin_sales_document_versions(document_id, version desc);

alter table public.admin_sales_documents enable row level security;
alter table public.admin_sales_document_versions enable row level security;
drop policy if exists admin_sales_documents_all on public.admin_sales_documents;
create policy admin_sales_documents_all on public.admin_sales_documents for all to authenticated using (public.admin_es_kontia()) with check (public.admin_es_kontia());
drop policy if exists admin_sales_document_versions_all on public.admin_sales_document_versions;
create policy admin_sales_document_versions_all on public.admin_sales_document_versions for all to authenticated using (public.admin_es_kontia()) with check (public.admin_es_kontia());
grant select,insert,update,delete on public.admin_sales_documents, public.admin_sales_document_versions to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('sales-docs','sales-docs',false,26214400, array[
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/png','image/jpeg','image/webp'
])
on conflict (id) do update set public=false, file_size_limit=excluded.file_size_limit, allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists sales_docs_select on storage.objects;
create policy sales_docs_select on storage.objects for select to authenticated using (bucket_id='sales-docs' and public.admin_es_kontia());
drop policy if exists sales_docs_insert on storage.objects;
create policy sales_docs_insert on storage.objects for insert to authenticated with check (bucket_id='sales-docs' and public.admin_es_kontia());
drop policy if exists sales_docs_update on storage.objects;
create policy sales_docs_update on storage.objects for update to authenticated using (bucket_id='sales-docs' and public.admin_es_kontia());
drop policy if exists sales_docs_delete on storage.objects;
create policy sales_docs_delete on storage.objects for delete to authenticated using (bucket_id='sales-docs' and public.admin_es_kontia());

notify pgrst,'reload schema';


-- ==== 0206_impuestos_locales_isn.sql ====
-- 0206 — Impuestos locales (ISH) en CFDI + cuentas ISN
-- ---------------------------------------------------------------------------
-- 1) `cfdi_documents` guarda los impuestos locales del complemento `implocal`:
--    totales trasladados/retenidos y el detalle (impuesto, tasa, importe).
--    Sin estas columnas el constructor no puede cuadrar un CFDI de hotel:
--    subtotal + IVA != total porque falta el ISH.
-- 2) `cuenta_por_defecto` acepta los tipos nuevos: retenciones locales del CFDI,
--    gasto ISN, ISN por pagar y bancos (provisión y pago del ISN estatal).
-- 3) El guard de `approve_accounting_proposal` (migración 0204) compara el
--    snapshot del constructor; el snapshot ahora incluye IEPS y locales, así que
--    la proyección del guard crece en los mismos campos.

alter table public.cfdi_documents
  add column if not exists impuestos_locales_trasladados numeric(19,4) not null default 0,
  add column if not exists impuestos_locales_retenidos numeric(19,4) not null default 0,
  add column if not exists impuestos_locales_detalle jsonb;

-- La columna ya se usa desde el fix de DIOT (iva_base); se declara por si una
-- instalación la creó fuera de migraciones o aún no la tiene.
alter table public.cfdi_documents
  add column if not exists iva_base numeric(19,4);

comment on column public.cfdi_documents.impuestos_locales_trasladados is
  'Impuestos locales trasladados (implocal, p. ej. ISH). No es IVA acreditable ni base DIOT.';
comment on column public.cfdi_documents.impuestos_locales_retenidos is
  'Impuestos locales retenidos (implocal).';
comment on column public.cfdi_documents.impuestos_locales_detalle is
  'Detalle implocal: {traslados:[{impuesto,tasa,importe}], retenciones:[...]}.';

-- Nuevos tipos de cuenta por defecto (se sustituye el CHECK de la 0180).
do $$
declare c text;
begin
  select conname into c
    from pg_constraint
   where conrelid = 'public.cuenta_por_defecto'::regclass
     and contype = 'c'
     and pg_get_constraintdef(oid) like '%tipo%';
  if c is not null then
    execute format('alter table public.cuenta_por_defecto drop constraint %I', c);
  end if;
end $$;

alter table public.cuenta_por_defecto
  add constraint cuenta_por_defecto_tipo_check check (tipo in (
    'iva_acreditable', 'iva_trasladado', 'gasto_general', 'ingresos',
    'proveedores', 'clientes', 'retencion_isr', 'retencion_iva',
    'retencion_locales', 'gasto_isn', 'isn_por_pagar', 'bancos'
  ));

-- Guard de aprobación: misma proyección que el snapshot nuevo del constructor.
CREATE OR REPLACE FUNCTION public.approve_accounting_proposal(p_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v accounting_proposals%rowtype; v_period uuid; v_entry uuid; v_num bigint; l jsonb; v_n int:=0; v_debit numeric:=0; v_credit numeric:=0; v_source jsonb; v_old jsonb;
begin
 select * into v from accounting_proposals where id=p_id for update;
 if not found or auth.uid() is null or not coalesce(public.has_org_role(v.organization_id,array['owner','admin','accountant']),false) then raise exception 'No autorizado.'; end if;
 if v.status='posted' then return v.journal_entry_id; end if;
 if v.source_data is not null then
  if v.source_key like 'cfdi:%' then select jsonb_build_object('uuid',c.uuid,'subtotal',round(c.subtotal_amount,2),'iva',round(c.iva_amount,2),'ieps',round(coalesce(c.ieps_amount,0),2),'total',round(c.total_amount,2),'ret_isr',round(c.ret_isr,2),'ret_iva',round(c.ret_iva,2),'impuestos_locales_trasladados',round(coalesce(c.impuestos_locales_trasladados,0),2),'impuestos_locales_retenidos',round(coalesce(c.impuestos_locales_retenidos,0),2),'metodo_pago',c.payment_method), jsonb_build_object('uuid',c.uuid,'subtotal',round(c.subtotal_amount,2),'iva',round(c.iva_amount,2),'total',round(c.total_amount,2),'ret_isr',round(c.ret_isr,2),'ret_iva',round(c.ret_iva,2),'metodo_pago',c.payment_method) into v_source, v_old from cfdi_documents c where id=split_part(v.source_key,':',2)::uuid and organization_id=v.organization_id and legal_entity_id=v.legal_entity_id for update;
  elsif v.source_key like 'collection:%' then select to_jsonb(c) into v_source from payment_collections c where id=split_part(v.source_key,':',2)::uuid and organization_id=v.organization_id and legal_entity_id=v.legal_entity_id for update;
  elsif v.source_key like 'bank:%' then select to_jsonb(c)||jsonb_build_object('currency',a.currency) into v_source from bank_transactions c join bank_accounts a on a.id=c.bank_account_id and a.organization_id=c.organization_id and a.legal_entity_id=c.legal_entity_id where c.id=split_part(v.source_key,':',2)::uuid and c.organization_id=v.organization_id and c.legal_entity_id=v.legal_entity_id for update of c;
  end if;
  if v_source is distinct from v.source_data and coalesce(v_old, 'null'::jsonb) is distinct from v.source_data then raise exception 'La fuente cambió. Regenere la propuesta y revise las partidas.';end if;
 end if;
 -- Serializar numeración por entidad y coordinar aprobación con el cierre del período.
 perform pg_advisory_xact_lock(hashtextextended(v.legal_entity_id::text,0));
 select id into v_period from fiscal_periods where organization_id=v.organization_id and legal_entity_id=v.legal_entity_id and fiscal_year=extract(year from v.entry_date) and month=extract(month from v.entry_date) and status in ('open','reopened') for update;
 if v_period is null then raise exception 'No existe un período abierto para la fecha.'; end if;
 for l in select value from jsonb_array_elements(v.lines) loop
  if not exists(select 1 from chart_of_accounts where id=(l->>'account_id')::uuid and organization_id=v.organization_id and legal_entity_id=v.legal_entity_id and is_active) then raise exception 'Cuenta inválida o de otra entidad.'; end if;
  if coalesce(l->>'debit','') !~ '^[0-9]+([.][0-9]{1,2})?$' or coalesce(l->>'credit','') !~ '^[0-9]+([.][0-9]{1,2})?$' or (l->>'debit')::numeric<0 or (l->>'credit')::numeric<0 or round((l->>'debit')::numeric,2)<>(l->>'debit')::numeric or round((l->>'credit')::numeric,2)<>(l->>'credit')::numeric or ((l->>'debit')::numeric>0)=((l->>'credit')::numeric>0) then raise exception 'Partida inválida: use centavos exactos y un único lado positivo.'; end if;
  v_debit:=v_debit+(l->>'debit')::numeric; v_credit:=v_credit+(l->>'credit')::numeric;
 end loop;
 if v_debit<>v_credit or v_debit<=0 then raise exception 'La propuesta no cuadra exactamente.'; end if;
 select coalesce(max(entry_number),0)+1 into v_num from journal_entries where legal_entity_id=v.legal_entity_id and entry_type='diario';
 insert into journal_entries(organization_id,legal_entity_id,fiscal_period_id,entry_number,entry_date,entry_type,sat_poliza_type,concept,status,created_by)
 values(v.organization_id,v.legal_entity_id,v_period,v_num,v.entry_date,'diario','D',v.concept,'draft',auth.uid()) returning id into v_entry;
 for l in select value from jsonb_array_elements(v.lines) loop
  v_n:=v_n+1;
  insert into journal_lines(organization_id,legal_entity_id,journal_entry_id,account_id,line_number,concept,debit,credit,uuid_cfdi,rfc)
  values(v.organization_id,v.legal_entity_id,v_entry,(l->>'account_id')::uuid,v_n,coalesce(nullif(l->>'concept',''),v.concept),(l->>'debit')::numeric,(l->>'credit')::numeric,case when v.rule_version is not null then nullif(l->>'uuid_cfdi','') else null end,case when v.rule_version is not null then l->>'rfc' else null end);
 end loop;
 update accounting_proposals set journal_entry_id=v_entry where id=p_id;
 update journal_entries set status='posted',posted_by=auth.uid(),posted_at=now() where id=v_entry;
 update accounting_proposals set status='posted',journal_entry_id=v_entry,approved_by=auth.uid(),approved_at=now() where id=p_id;
 return v_entry;
end $function$;

notify pgrst, 'reload schema';


-- ==== 0207_viaticos_desde_cfdi.sql ====
-- 0207 — Viáticos derivados del CFDI: asignación de viajero y chequeo fiscal
-- ---------------------------------------------------------------------------
-- El flujo del despacho ya no exige registrar un viaje manual antes de validar:
-- el viaje se deriva del CFDI (fecha, CP de expedición, montos, tipo por
-- clave_prodserv). Lo único que se persiste por CFDI es:
--   · el viajero asignado UNA vez (relación laboral o servicios profesionales);
--   · el resultado del chequeo fiscal (distancia >50 km, deducible/exceso).
-- El registro manual de viajes (`travel_expenses`) se conserva como ruta
-- opcional para gastos sin CFDI; esta tabla no lo sustituye ni lo bloquea.

create table if not exists public.cfdi_viatico_asignacion (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  cfdi_document_id uuid not null references public.cfdi_documents (id) on delete cascade,
  viajero_nombre text not null,
  relacion text not null check (relacion in ('laboral', 'servicios_profesionales')),
  employee_id uuid references public.hr_employees (id),
  -- Punto parametrizable (decisión de Omar): 'despacho' = el contador asigna en
  -- la bandeja (por defecto); 'empresa_xml' = la empresa lo indica al enviar el
  -- XML y llega en el CFDI. Cambiar el origen no rehace el flujo.
  origen text not null default 'despacho' check (origen in ('despacho', 'empresa_xml')),
  distancia_km numeric(10, 3),
  cumple_distancia boolean,
  deducible numeric(19, 4),
  exceso numeric(19, 4),
  chequeo jsonb,
  asignado_por uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cfdi_viatico_asignacion_unica unique (legal_entity_id, cfdi_document_id)
);

comment on table public.cfdi_viatico_asignacion is
  'Viajero asignado a un CFDI de viáticos y resultado de su chequeo fiscal (distancia, topes). El viaje se deriva del CFDI; no es un registro manual previo.';

create index if not exists cfdi_viatico_asignacion_entity_idx
  on public.cfdi_viatico_asignacion (legal_entity_id);

alter table public.cfdi_viatico_asignacion enable row level security;

drop policy if exists cfdi_viatico_asignacion_select on public.cfdi_viatico_asignacion;
create policy cfdi_viatico_asignacion_select on public.cfdi_viatico_asignacion
  for select using (public.is_org_member(organization_id));

drop policy if exists cfdi_viatico_asignacion_insert on public.cfdi_viatico_asignacion;
create policy cfdi_viatico_asignacion_insert on public.cfdi_viatico_asignacion
  for insert with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists cfdi_viatico_asignacion_update on public.cfdi_viatico_asignacion;
create policy cfdi_viatico_asignacion_update on public.cfdi_viatico_asignacion
  for update using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop trigger if exists cfdi_viatico_asignacion_touch on public.cfdi_viatico_asignacion;
create trigger cfdi_viatico_asignacion_touch
  before update on public.cfdi_viatico_asignacion
  for each row execute function public.touch_updated_at();

notify pgrst, 'reload schema';


-- ==== 0208_caja_chica_fondo.sql ====
-- 0208 — Caja Chica: fondo, gastos, reposición y arqueo
-- ---------------------------------------------------------------------------
-- Caja Chica NO es un gasto: es un FONDO (activo). Por eso el gasto individual
-- no toca bancos; sólo la constitución y la reposición lo hacen.
--
-- Eventos contables cubiertos (4):
--   1. Constitución  Dr Caja Chica / Cr Bancos.
--   2. Gasto         Dr Gasto + IVA / Cr Caja Chica.
--   3. Reposición    Dr Caja Chica / Cr Bancos.
--   4. Arqueo        Dr/Cr Caja Chica contra Diferencias de Caja.
--
-- Cada gasto conserva el dictamen del motor de deducibilidad (R001-R019):
-- estado, importes deducible/no deducible, IVA y la trazabilidad de reglas.
-- Nada se contabiliza sin aprobación humana.

create table if not exists public.petty_cash_funds (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  fondo_folio text not null,
  responsable_id uuid references public.hr_employees (id),
  responsable_nombre text not null,
  monto_asignado numeric(19, 4) not null check (monto_asignado > 0),
  saldo_actual numeric(19, 4) not null default 0 check (saldo_actual >= 0),
  fecha_creacion date not null default current_date,
  status text not null default 'activo' check (status in ('activo', 'cerrado', 'traspasado')),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint petty_cash_funds_folio_unico unique (legal_entity_id, fondo_folio)
);

comment on table public.petty_cash_funds is
  'Fondo fijo de Caja Chica (activo, no gasto). El efectivo sale del fondo al constituirse; los gastos disminuyen el saldo disponible.';

create index if not exists petty_cash_funds_entity_idx on public.petty_cash_funds (legal_entity_id);

alter table public.petty_cash_funds enable row level security;

drop policy if exists petty_cash_funds_select on public.petty_cash_funds;
create policy petty_cash_funds_select on public.petty_cash_funds
  for select using (public.is_org_member(organization_id));

drop policy if exists petty_cash_funds_insert on public.petty_cash_funds;
create policy petty_cash_funds_insert on public.petty_cash_funds
  for insert with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists petty_cash_funds_update on public.petty_cash_funds;
create policy petty_cash_funds_update on public.petty_cash_funds
  for update using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop trigger if exists petty_cash_funds_touch on public.petty_cash_funds;
create trigger petty_cash_funds_touch
  before update on public.petty_cash_funds
  for each row execute function public.touch_updated_at();

create table if not exists public.petty_cash_expenses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  fund_id uuid not null references public.petty_cash_funds (id) on delete cascade,
  expense_date date not null,
  cfdi_uuid text,
  source text not null default 'CAJA_CHICA' check (source in ('CAJA_CHICA', 'VIATICOS', 'COMPRA', 'REEMBOLSO')),
  payment_method text not null default 'EFECTIVO',
  amount numeric(19, 4) not null check (amount > 0),
  iva_trasladado numeric(19, 4) not null default 0,
  deducibility_status text not null default 'OBSERVADO'
    check (deducibility_status in ('DEDUCTIBLE', 'PARCIALMENTE_DEDUCIBLE', 'OBSERVADO', 'NO_DEDUCTIBLE')),
  deductible_amount numeric(19, 4) not null default 0,
  non_deductible_amount numeric(19, 4) not null default 0,
  iva_acreditable numeric(19, 4) not null default 0,
  iva_non_acreditable numeric(19, 4) not null default 0,
  deducibility jsonb,
  created_by uuid,
  created_at timestamptz not null default now()
);

comment on table public.petty_cash_expenses is
  'Gasto individual contra un fondo de Caja Chica. No toca bancos: disminuye el saldo del fondo. Conserva el dictamen del motor de deducibilidad (rulesApplied + observations).';

create index if not exists petty_cash_expenses_fund_idx on public.petty_cash_expenses (fund_id);
create index if not exists petty_cash_expenses_entity_idx on public.petty_cash_expenses (legal_entity_id);
create index if not exists petty_cash_expenses_cfdi_idx on public.petty_cash_expenses (cfdi_uuid) where cfdi_uuid is not null;

alter table public.petty_cash_expenses enable row level security;

drop policy if exists petty_cash_expenses_select on public.petty_cash_expenses;
create policy petty_cash_expenses_select on public.petty_cash_expenses
  for select using (public.is_org_member(organization_id));

drop policy if exists petty_cash_expenses_insert on public.petty_cash_expenses;
create policy petty_cash_expenses_insert on public.petty_cash_expenses
  for insert with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

create table if not exists public.petty_cash_replenishments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  fund_id uuid not null references public.petty_cash_funds (id) on delete cascade,
  monto numeric(19, 4) not null check (monto > 0),
  fecha date not null,
  bank_transaction_id uuid,
  status text not null default 'registrado' check (status in ('registrado', 'contabilizado')),
  created_by uuid,
  created_at timestamptz not null default now()
);

comment on table public.petty_cash_replenishments is
  'Reposición del fondo de Caja Chica (Dr Caja Chica / Cr Bancos). El fondo regresa al saldo original.';

create index if not exists petty_cash_replenishments_fund_idx on public.petty_cash_replenishments (fund_id);

alter table public.petty_cash_replenishments enable row level security;

drop policy if exists petty_cash_replenishments_select on public.petty_cash_replenishments;
create policy petty_cash_replenishments_select on public.petty_cash_replenishments
  for select using (public.is_org_member(organization_id));

drop policy if exists petty_cash_replenishments_insert on public.petty_cash_replenishments;
create policy petty_cash_replenishments_insert on public.petty_cash_replenishments
  for insert with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

create table if not exists public.petty_cash_audits (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  fund_id uuid not null references public.petty_cash_funds (id) on delete cascade,
  fecha date not null,
  saldo_teorico numeric(19, 4) not null,
  saldo_fisico numeric(19, 4) not null,
  diferencia numeric(19, 4) not null,
  tipo text not null check (tipo in ('faltante', 'sobrante', 'cuadra')),
  created_by uuid,
  created_at timestamptz not null default now()
);

comment on table public.petty_cash_audits is
  'Arqueo de Caja Chica: compara saldo teórico contra físico. Faltante → Dr Otros Gastos / Cr Caja Chica; sobrante → Dr Caja Chica / Cr Otros Ingresos.';

create index if not exists petty_cash_audits_fund_idx on public.petty_cash_audits (fund_id);

alter table public.petty_cash_audits enable row level security;

drop policy if exists petty_cash_audits_select on public.petty_cash_audits;
create policy petty_cash_audits_select on public.petty_cash_audits
  for select using (public.is_org_member(organization_id));

drop policy if exists petty_cash_audits_insert on public.petty_cash_audits;
create policy petty_cash_audits_insert on public.petty_cash_audits
  for insert with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

notify pgrst, 'reload schema';


-- ==== 0209_bandeja_inteligente_dfn.sql ====
-- 0209 — Bandeja Inteligente: esquema DFN (13 tablas) + cfdi_ingestion_jobs
-- ---------------------------------------------------------------------------
-- Convive con cfdi_documents (docs/decision-dfn-coexistencia-2026-12-08.md):
-- la ingesta nueva escribe SOLO en DFN, legacy queda de solo lectura, el
-- vínculo es por UUID sin FK y no hay doble escritura.
-- tenant_id = organization_id de KONTIA (mismo criterio RLS que 0208).
-- Ningún módulo consume XML directo: la única frontera con XML es el parser
-- del Ingestion Service; todo lo demás consume DFN. Nada se aprueba ni se
-- contabiliza sin aprobación humana: el motor solo genera PolicyDraft DRAFT.
-- Migración NUEVA de la rama feat/bandeja-inteligente (no aplicada, no fusionada);
-- no edita ninguna migración ya aplicada.

create table if not exists public.fiscal_documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid,
  uuid_cfdi text not null unique,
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
comment on table public.fiscal_documents is
  'DFN: documento fiscal normalizado. Contrato único entre motores; ningún módulo consume XML CFDI directo.';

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
  status text not null check (status in ('DEDUCTIBLE','PARCIALMENTE_DEDUCIBLE','OBSERVADO','NO_DEDUCIBLE')),
  deductible_amount numeric(19,4) not null default 0,
  non_deductible_amount numeric(19,4) not null default 0,
  iva_accreditable numeric(19,4) not null default 0,
  iva_non_accreditable numeric(19,4) not null default 0,
  observations jsonb not null default '[]'::jsonb,
  evaluated_at timestamptz not null default now()
);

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
comment on table public.cfdi_ingestion_jobs is
  'Trazabilidad de ingesta Storage→DFN: ¿llegaron los CFDI?, ¿cuántos fallaron?, ¿cuáles quedan pendientes?';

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

notify pgrst, 'reload schema';


-- ==== 0210_deductibility_not_applicable.sql ====
-- 0210 — Deductibilidad: permite NOT_APPLICABLE (nómina y otros no-gasto)
-- ---------------------------------------------------------------------------
-- La integración de nómina produce un dictamen de deducibilidad con
-- status = 'NOT_APPLICABLE': la nómina no es un gasto comprable y no pasa por
-- las reglas R001-R019. El CHECK de la migración 0209 no contemplaba ese valor,
-- así que al conectar la ingesta persistente con los motores, guardar un DFN de
-- nómina fallaría con violación de CHECK.
--
-- Migración NUEVA: no se edita la 0209 (ya aplicada).

alter table public.deductibility_evaluations
  drop constraint if exists deductibility_evaluations_status_check;

alter table public.deductibility_evaluations
  add constraint deductibility_evaluations_status_check
  check (status in (
    'DEDUCTIBLE',
    'PARCIALMENTE_DEDUCIBLE',
    'OBSERVADO',
    'NO_DEDUCIBLE',
    'NOT_APPLICABLE'
  ));

comment on column public.deductibility_evaluations.status is
  'DEDUCTIBLE | PARCIALMENTE_DEDUCIBLE | OBSERVADO | NO_DEDUCIBLE | NOT_APPLICABLE (nómina: la deducibilidad de gastos no aplica).';

notify pgrst, 'reload schema';


-- ==== 0211_owner_crm.sql ====
-- 0211 — CRM privado de propietarios: prospectos, pruebas y conversiones

create table if not exists public.owner_prospects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  contact_name text not null,
  firm_name text not null,
  email text not null,
  phone text,
  estimated_rfcs int not null default 3 check (estimated_rfcs >= 0),
  trial_days int not null default 14 check (trial_days > 0),
  trial_started_at timestamptz not null default now(),
  trial_ends_at timestamptz not null,
  status text not null default 'trial' check (status in ('trial','converted','archived')),
  plan_name text,
  converted_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists owner_prospects_owner_status_idx on public.owner_prospects(owner_id, status, trial_ends_at);

create table if not exists public.owner_prospect_activities (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid not null references public.owner_prospects(id) on delete cascade,
  owner_id uuid not null,
  kind text not null default 'note' check (kind in ('note','call','trial_extended','converted','created')),
  body text not null,
  created_at timestamptz not null default now()
);

create index if not exists owner_prospect_activities_prospect_idx on public.owner_prospect_activities(prospect_id, created_at);

alter table public.owner_prospects enable row level security;
alter table public.owner_prospect_activities enable row level security;

drop policy if exists owner_prospects_all on public.owner_prospects;
create policy owner_prospects_all on public.owner_prospects for all to authenticated using (public.admin_es_kontia()) with check (public.admin_es_kontia());

drop policy if exists owner_prospect_activities_all on public.owner_prospect_activities;
create policy owner_prospect_activities_all on public.owner_prospect_activities for all to authenticated using (public.admin_es_kontia()) with check (public.admin_es_kontia());

grant select,insert,update,delete on public.owner_prospects to authenticated;
grant select,insert,update,delete on public.owner_prospect_activities to authenticated;

-- Alta de prospecto: arranca la prueba de N días desde ahora y registra el primer movimiento.
create or replace function public.owner_crm_create_prospect(
  p_owner_id uuid,
  p_contact_name text,
  p_firm_name text,
  p_email text,
  p_phone text,
  p_estimated_rfcs int default 3,
  p_trial_days int default 14,
  p_notes text default null
) returns uuid
language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_id uuid;
begin
  if not public.admin_es_kontia() then raise exception 'No autorizado.'; end if;
  insert into public.owner_prospects (owner_id, contact_name, firm_name, email, phone, estimated_rfcs, trial_days, trial_started_at, trial_ends_at, status, notes)
  values (p_owner_id, p_contact_name, p_firm_name, p_email, nullif(p_phone, ''), coalesce(p_estimated_rfcs, 3), coalesce(p_trial_days, 14), now(), now() + make_interval(days => coalesce(p_trial_days, 14)), 'trial', nullif(p_notes, ''))
  returning id into v_id;
  insert into public.owner_prospect_activities (prospect_id, owner_id, kind, body)
  values (v_id, p_owner_id, 'created', 'Prueba iniciada: ' || coalesce(p_trial_days, 14) || ' días.');
  return v_id;
end $$;

-- Extensión de prueba: +7 días desde el vencimiento actual (o desde ahora si ya venció).
create or replace function public.owner_crm_extend_trial(p_id uuid, p_owner_id uuid) returns void
language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_end timestamptz;
begin
  if not public.admin_es_kontia() then raise exception 'No autorizado.'; end if;
  select trial_ends_at into v_end from public.owner_prospects where id = p_id and owner_id = p_owner_id;
  if not found then raise exception 'Prospecto no encontrado.'; end if;
  update public.owner_prospects
     set trial_ends_at = greatest(v_end, now()) + make_interval(days => 7),
         updated_at = now()
   where id = p_id;
  insert into public.owner_prospect_activities (prospect_id, owner_id, kind, body)
  values (p_id, p_owner_id, 'trial_extended', 'Prueba extendida 7 días.');
end $$;

-- Conversión a plan de cliente: el prospecto deja de ser trial.
create or replace function public.owner_crm_convert_prospect(p_id uuid, p_owner_id uuid, p_plan_name text) returns void
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
  if not public.admin_es_kontia() then raise exception 'No autorizado.'; end if;
  update public.owner_prospects
     set status = 'converted',
         plan_name = p_plan_name,
         converted_at = now(),
         updated_at = now()
   where id = p_id and owner_id = p_owner_id;
  insert into public.owner_prospect_activities (prospect_id, owner_id, kind, body)
  values (p_id, p_owner_id, 'converted', 'Convertido al plan ' || p_plan_name || '.');
end $$;

-- Seguimiento (notas y llamadas) sobre un prospecto activo.
create or replace function public.owner_crm_add_activity(p_prospect_id uuid, p_owner_id uuid, p_kind text, p_body text) returns void
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
  if not public.admin_es_kontia() then raise exception 'No autorizado.'; end if;
  insert into public.owner_prospect_activities (prospect_id, owner_id, kind, body)
  values (p_prospect_id, p_owner_id, p_kind, p_body);
end $$;

revoke all on function public.owner_crm_create_prospect(uuid, text, text, text, text, int, int, text) from public, anon;
revoke all on function public.owner_crm_extend_trial(uuid, uuid) from public, anon;
revoke all on function public.owner_crm_convert_prospect(uuid, uuid, text) from public, anon;
revoke all on function public.owner_crm_add_activity(uuid, uuid, text, text) from public, anon;

grant execute on function public.owner_crm_create_prospect(uuid, text, text, text, text, int, int, text) to authenticated;
grant execute on function public.owner_crm_extend_trial(uuid, uuid) to authenticated;
grant execute on function public.owner_crm_convert_prospect(uuid, uuid, text) to authenticated;
grant execute on function public.owner_crm_add_activity(uuid, uuid, text, text) to authenticated;

notify pgrst,'reload schema';


-- ==== 0212_owner_crm_prospect_password.sql ====
-- 0212 — CRM privado de propietarios: contraseña temporal de acceso al prospecto

alter table public.owner_prospects add column if not exists password text;

create or replace function public.owner_crm_create_prospect(
  p_owner_id uuid,
  p_contact_name text,
  p_firm_name text,
  p_email text,
  p_phone text,
  p_estimated_rfcs int default 3,
  p_trial_days int default 14,
  p_notes text default null,
  p_password text default null
) returns uuid
language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_id uuid;
begin
  if not public.admin_es_kontia() then raise exception 'No autorizado.'; end if;
  insert into public.owner_prospects (owner_id, contact_name, firm_name, email, phone, estimated_rfcs, trial_days, trial_started_at, trial_ends_at, status, notes, password)
  values (p_owner_id, p_contact_name, p_firm_name, p_email, nullif(p_phone, ''), coalesce(p_estimated_rfcs, 3), coalesce(p_trial_days, 14), now(), now() + make_interval(days => coalesce(p_trial_days, 14)), 'trial', nullif(p_notes, ''), nullif(p_password, ''));
  insert into public.owner_prospect_activities (prospect_id, owner_id, kind, body)
  values (v_id, p_owner_id, 'created', 'Prueba iniciada: ' || coalesce(p_trial_days, 14) || ' días.');
  return v_id;
end $$;

revoke all on function public.owner_crm_create_prospect(uuid, text, text, text, text, int, int, text, text) from public, anon;
revoke all on function public.owner_crm_create_prospect(uuid, text, text, text, text, int, int, text, text) from authenticated;
grant execute on function public.owner_crm_create_prospect(uuid, text, text, text, text, int, int, text, text) to authenticated;

notify pgrst,'reload schema';


-- ==== 0213_owner_crm_prospect_password_fn.sql ====
-- 0213 — CRM privado de propietarios: corrección de owner_crm_create_prospect
-- (missing `returning id into v_id`) y soporte de contraseña temporal de acceso.

create or replace function public.owner_crm_create_prospect(
  p_owner_id uuid,
  p_contact_name text,
  p_firm_name text,
  p_email text,
  p_phone text,
  p_estimated_rfcs int default 3,
  p_trial_days int default 14,
  p_notes text default null,
  p_password text default null
) returns uuid
language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_id uuid;
begin
  if not public.admin_es_kontia() then raise exception 'No autorizado.'; end if;
  insert into public.owner_prospects (owner_id, contact_name, firm_name, email, phone, estimated_rfcs, trial_days, trial_started_at, trial_ends_at, status, notes, password)
  values (p_owner_id, p_contact_name, p_firm_name, p_email, nullif(p_phone, ''), coalesce(p_estimated_rfcs, 3), coalesce(p_trial_days, 14), now(), now() + make_interval(days => coalesce(p_trial_days, 14)), 'trial', nullif(p_notes, ''), nullif(p_password, ''))
  returning id into v_id;
  insert into public.owner_prospect_activities (prospect_id, owner_id, kind, body)
  values (v_id, p_owner_id, 'created', 'Prueba iniciada: ' || coalesce(p_trial_days, 14) || ' días.');
  return v_id;
end $$;

revoke all on function public.owner_crm_create_prospect(uuid, text, text, text, text, int, int, text, text) from public, anon;
revoke all on function public.owner_crm_create_prospect(uuid, text, text, text, text, int, int, text, text) from authenticated;
grant execute on function public.owner_crm_create_prospect(uuid, text, text, text, text, int, int, text, text) to authenticated;

notify pgrst,'reload schema';


-- ==== 0214_sat_worker_hardening.sql ====
-- 0211 — Worker SAT: estado sat_portal_changed, contador CIEC y bucket de sesiones
-- ---------------------------------------------------------------------------
-- Tres cambios que el worker necesita y que no caben en una migración aplicada:
--
-- 1. `sat_portal_changed` es un estado TERMINAL nuevo: el SAT cambió el HTML del
--    portal (captcha/login) y el worker no puede seguir solo. Se distingue de
--    `failed` porque requiere que un humano actualice el parser del portal.
-- 2. `ciec_attempts` cuenta los ErrorCiec CONSECUTIVOS del login CIEC. Al llegar
--    a 3 se marca `sat_portal_changed`.
-- 3. Bucket privado `sat-ciec-sessions` para guardar las cookies de sesión CIEC
--    CIFRADAS (mismo sobre AES-256-GCM que el resto de credenciales).

alter table public.sat_initial_download_requests
  drop constraint if exists sat_initial_download_requests_status_check;

alter table public.sat_initial_download_requests
  add constraint sat_initial_download_requests_status_check
  check (status in (
    'awaiting_worker',
    'awaiting_captcha',
    'running',
    'completed',
    'failed',
    'sat_portal_changed'
  ));

alter table public.sat_initial_download_requests
  add column if not exists ciec_attempts integer not null default 0;

insert into storage.buckets (id, name, public, allowed_mime_types)
values ('sat-ciec-sessions', 'sat-ciec-sessions', false, array['application/json'])
on conflict (id) do nothing;

notify pgrst, 'reload schema';


-- ==== 0215_sat_claim_accept_ciec.sql ====
-- 0215 — El claim de la cola acepta credenciales CIEC además de FIEL
-- ---------------------------------------------------------------------------
-- La función original (migración 0166) exige `c.credential_type = 'fiel'`, así
-- que los jobs que nacen con una credencial CIEC NUNCA se reclamaban: el
-- Worker los dejaba en `awaiting_worker` para siempre y `process_ciec` era
-- código muerto en producción.
--
-- Se reemplaza el claim para aceptar ambas vías. El resto del contrato (lease
-- de 15 min, SKIP LOCKED, `next_attempt_at`) no cambia.

create or replace function public.claim_initial_sat_download()
returns setof public.sat_initial_download_requests
language sql set search_path = ''
as $$
  with candidate as (
    select r.id
    from public.sat_initial_download_requests r
    join public.sat_credentials c on c.id = r.credential_id
      and c.legal_entity_id = r.legal_entity_id and c.organization_id = r.organization_id
    where c.credential_type in ('fiel', 'ciec') and c.status = 'active'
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

notify pgrst, 'reload schema';


-- ==== 0216_cuenta_por_defecto_fase2.sql ====
-- ============================================================================
-- KONTIA — Migración 0216: nuevos tipos de cuenta por defecto (Fase 2)
-- ----------------------------------------------------------------------------
-- JUSTIFICACIÓN:
--  · `activo_fijo`: destino de una compra de inversión (UsoCFDI I01–I08). La
--    decisión gasto vs activo la toma el motor (`gastoActivo.ts`) con UsoCFDI,
--    ClaveUnidad y monto; la cuenta debe ser configurable por entidad.
--  · `iva_pendiente`: cuenta 119 de IVA pendiente para CFDI PPD (recibido: IVA
--    aún no acreditable; emitido: IVA trasladado por cobrar). Si la entidad no
--    la configura, el constructor conserva el comportamiento anterior.
--
-- Se sustituye el CHECK de la 0206 (mismo patrón: se localiza y se recrea).
-- ============================================================================

do $$
declare c text;
begin
  select conname into c
    from pg_constraint
   where conrelid = 'public.cuenta_por_defecto'::regclass
     and contype = 'c'
     and pg_get_constraintdef(oid) like '%tipo%';
  if c is not null then
    execute format('alter table public.cuenta_por_defecto drop constraint %I', c);
  end if;
end $$;

alter table public.cuenta_por_defecto
  add constraint cuenta_por_defecto_tipo_check check (tipo in (
    'iva_acreditable', 'iva_pendiente', 'iva_trasladado',
    'gasto_general', 'activo_fijo', 'ingresos',
    'proveedores', 'clientes', 'retencion_isr', 'retencion_iva',
    'retencion_locales', 'gasto_isn', 'isn_por_pagar', 'bancos'
  ));

notify pgrst, 'reload schema';


-- ==== 0217_cuentas_faltantes_fase2.sql ====
-- ============================================================================
-- KONTIA — Migración 0217: cuentas contables que faltaban para Fase 2
-- ----------------------------------------------------------------------------
-- JUSTIFICACIÓN:
--  · El catálogo de las entidades existentes sólo tenía las cuentas de la
--    semilla. No existía ninguna 119 (IVA pendiente de acreditamiento) ni
--    ninguna cuenta de activo fijo (15x/16x/17x), así que en
--    /configuracion/cuentas-por-defecto los tipos `iva_pendiente` y
--    `activo_fijo` no tenían qué seleccionar.
--  · Se agrega el mínimo para operar Fase 2:
--      119000100000 · IVA pendiente de pago (PPD)   agrupador 119.01
--      160000100000 · Otros activos fijos            agrupador 160.01
--    El catálogo detallado de activo fijo (151–170) se puede cargar después:
--    estas cuentas son sólo el destino por defecto del motor.
--  · Se corrigen dos hojas del catálogo SAT que el cargador dejó como no
--    postables (119.01 y 160.01), para que la semilla y el verificador de
--    agrupadores sean coherentes con el Anexo 24.
-- ============================================================================

update public.sat_account_groups
   set name = 'IVA pendiente de pago', is_postable = true
 where code = '119.01';

update public.sat_account_groups
   set name = 'Otros activos fijos', is_postable = true
 where code = '160.01';

-- Cuentas para toda entidad que ya tenga catálogo (se omite la entidad vacía).
insert into public.chart_of_accounts
  (organization_id, legal_entity_id, account_code, account_name, account_type,
   sat_grouping_code, is_active, clasificacion_balance, actividad_flujo)
select le.organization_id, le.id,
       '119000100000', 'IVA pendiente de pago (PPD)', 'asset',
       '119.01', true, 'activo_corriente', 'operacion'
  from public.legal_entities le
 where exists (
   select 1 from public.chart_of_accounts ca
    where ca.legal_entity_id = le.id and ca.is_active
 )
on conflict (legal_entity_id, account_code) do nothing;

insert into public.chart_of_accounts
  (organization_id, legal_entity_id, account_code, account_name, account_type,
   sat_grouping_code, is_active, clasificacion_balance, actividad_flujo)
select le.organization_id, le.id,
       '160000100000', 'Otros activos fijos', 'asset',
       '160.01', true, 'activo_no_corriente', 'inversion'
  from public.legal_entities le
 where exists (
   select 1 from public.chart_of_accounts ca
    where ca.legal_entity_id = le.id and ca.is_active
 )
on conflict (legal_entity_id, account_code) do nothing;

-- Cuentas por defecto nuevas: sólo se asignan si la entidad aún no las tiene.
insert into public.cuenta_por_defecto (organization_id, legal_entity_id, tipo, cuenta_id)
select ca.organization_id, ca.legal_entity_id, 'activo_fijo', ca.id
  from public.chart_of_accounts ca
 where ca.account_code = '160000100000' and ca.is_active
on conflict (legal_entity_id, tipo) do nothing;

insert into public.cuenta_por_defecto (organization_id, legal_entity_id, tipo, cuenta_id)
select ca.organization_id, ca.legal_entity_id, 'iva_pendiente', ca.id
  from public.chart_of_accounts ca
 where ca.account_code = '119000100000' and ca.is_active
on conflict (legal_entity_id, tipo) do nothing;

-- ============================================================================
-- Semilla de entidades nuevas: mismas dos cuentas.
-- Se conserva la firma, los guards y el `on conflict` de la versión anterior.
-- ============================================================================
create or replace function public.seed_standard_chart_of_accounts(
  p_organization_id uuid,
  p_legal_entity_id uuid
)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_insertadas integer := 0;
begin
    if not public.has_org_role(p_organization_id, array['owner', 'admin']) then
        raise exception 'No autorizado para inicializar el catálogo de la organización %',
            p_organization_id
            using errcode = '42501';
    end if;

    if not exists (
        select 1 from public.legal_entities
         where id = p_legal_entity_id and organization_id = p_organization_id
    ) then
        raise exception 'La entidad % no pertenece a la organización %',
            p_legal_entity_id, p_organization_id
            using errcode = '23503';
    end if;

    insert into public.chart_of_accounts
        (organization_id, legal_entity_id, account_code, account_name,
         account_type, sat_grouping_code, is_active)
    values
        (p_organization_id, p_legal_entity_id, '112000100000',
         'Bancos Nacionales - BBVA Operativa MXN', 'asset', '102.01', true),
        (p_organization_id, p_legal_entity_id, '115000100000',
         'Clientes Nacionales - Cartera General', 'asset', '104.01', true),
        (p_organization_id, p_legal_entity_id, '211000100000',
         'Proveedores Nacionales - Cuentas por Pagar', 'liability', '201.01', true),
        (p_organization_id, p_legal_entity_id, '118000100000',
         'IVA Acreditable Efectivamente Pagado', 'asset', '106.01', true),
        (p_organization_id, p_legal_entity_id, '119000100000',
         'IVA pendiente de pago (PPD)', 'asset', '119.01', true),
        (p_organization_id, p_legal_entity_id, '160000100000',
         'Otros activos fijos', 'asset', '160.01', true),
        (p_organization_id, p_legal_entity_id, '218000100000',
         'IVA Trasladado Efectivamente Cobrado', 'liability', '203.01', true),
        (p_organization_id, p_legal_entity_id, '610000100000',
         'Gastos Financieros - Comisiones Bancarias', 'expense', '603.01', true)
    on conflict (legal_entity_id, account_code) do nothing;

    get diagnostics v_insertadas = row_count;
    return v_insertadas;
end;
$function$;

notify pgrst, 'reload schema';


-- ==== 0218_alinear_cuentas_defecto_fase2.sql ====
-- ============================================================================
-- KONTIA — Migración 0218: alinear las cuentas por defecto de Fase 2
-- ----------------------------------------------------------------------------
-- JUSTIFICACIÓN:
--  La 0217 creó las cuentas 119000100000 (119.01) y 160000100000 (160.01) y
--  asignó los defaults nuevos. En la entidad HRA811221Q94 ya existían filas
--  `activo_fijo` e `iva_pendiente` capturadas a mano antes de que las cuentas
--  correctas existieran (apuntaban a "Almacén e inventarios" e "IVA retenido").
--  El `on conflict do nothing` de la 0217 respetó esos valores, que son
--  incorrectos para el tipo.
--
--  Esta migración alinea ÚNICAMENTE esos dos tipos a las cuentas recién
--  creadas. No toca ningún otro default (gasto, ingresos, IVA, etc.).
-- ============================================================================

update public.cuenta_por_defecto cpd
   set cuenta_id = ca.id
  from public.chart_of_accounts ca
 where cpd.tipo = 'activo_fijo'
   and ca.legal_entity_id = cpd.legal_entity_id
   and ca.account_code = '160000100000'
   and ca.is_active
   and cpd.cuenta_id <> ca.id;

update public.cuenta_por_defecto cpd
   set cuenta_id = ca.id
  from public.chart_of_accounts ca
 where cpd.tipo = 'iva_pendiente'
   and ca.legal_entity_id = cpd.legal_entity_id
   and ca.account_code = '119000100000'
   and ca.is_active
   and cpd.cuenta_id <> ca.id;

notify pgrst, 'reload schema';


-- ==== 0219_cuentas_isn.sql ====
-- ============================================================================
-- KONTIA — Migración 0219: cuentas de ISN (gasto y por pagar)
-- ----------------------------------------------------------------------------
-- JUSTIFICACIÓN:
--  Los tipos de cuenta por defecto `gasto_isn` e `isn_por_pagar` existen desde
--  la 0206, pero ninguna entidad tenía cuentas contables para ellos: en
--  /configuracion/cuentas-por-defecto aparecían sólo como "sin asignar".
--
--  Se agregan con los agrupadores del Anexo 24:
--      620000600000 · Gasto ISN (impuesto estatal sobre nóminas)  601.29
--      213000400000 · ISN por pagar                               213.04
--
--  Se usa 620000600000 (no 620000500000, que HRA ya ocupa para "Gastos no
--  deducibles") para que el código esté libre en todas las entidades.
-- ============================================================================

-- El cargador dejó 213.04 como no postable y ambos nombres en el código.
update public.sat_account_groups
   set name = 'Impuesto estatal sobre nóminas', is_postable = true
 where code = '601.29';

update public.sat_account_groups
   set name = 'Impuesto estatal sobre nóminas por pagar', is_postable = true
 where code = '213.04';

-- Cuentas para toda entidad que ya tenga catálogo (se omite la entidad vacía).
insert into public.chart_of_accounts
  (organization_id, legal_entity_id, account_code, account_name, account_type,
   sat_grouping_code, is_active, tax_role, clasificacion_balance, actividad_flujo)
select le.organization_id, le.id,
       '620000600000', 'Gasto ISN (impuesto estatal sobre nóminas)', 'expense',
       '601.29', true, 'deduccion_autorizada', null, 'operacion'
  from public.legal_entities le
 where exists (
   select 1 from public.chart_of_accounts ca
    where ca.legal_entity_id = le.id and ca.is_active
 )
on conflict (legal_entity_id, account_code) do nothing;

insert into public.chart_of_accounts
  (organization_id, legal_entity_id, account_code, account_name, account_type,
   sat_grouping_code, is_active, clasificacion_balance, actividad_flujo)
select le.organization_id, le.id,
       '213000400000', 'ISN por pagar', 'liability',
       '213.04', true, 'pasivo_corriente', 'operacion'
  from public.legal_entities le
 where exists (
   select 1 from public.chart_of_accounts ca
    where ca.legal_entity_id = le.id and ca.is_active
 )
on conflict (legal_entity_id, account_code) do nothing;

-- Cuentas por defecto: sólo si la entidad aún no las tiene.
insert into public.cuenta_por_defecto (organization_id, legal_entity_id, tipo, cuenta_id)
select ca.organization_id, ca.legal_entity_id, 'gasto_isn', ca.id
  from public.chart_of_accounts ca
 where ca.account_code = '620000600000' and ca.is_active
on conflict (legal_entity_id, tipo) do nothing;

insert into public.cuenta_por_defecto (organization_id, legal_entity_id, tipo, cuenta_id)
select ca.organization_id, ca.legal_entity_id, 'isn_por_pagar', ca.id
  from public.chart_of_accounts ca
 where ca.account_code = '213000400000' and ca.is_active
on conflict (legal_entity_id, tipo) do nothing;

-- ============================================================================
-- Semilla de entidades nuevas: mismas cuentas de ISN.
-- Se conserva la firma, los guards y el `on conflict` de la versión anterior.
-- ============================================================================
create or replace function public.seed_standard_chart_of_accounts(
  p_organization_id uuid,
  p_legal_entity_id uuid
)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_insertadas integer := 0;
begin
    if not public.has_org_role(p_organization_id, array['owner', 'admin']) then
        raise exception 'No autorizado para inicializar el catálogo de la organización %',
            p_organization_id
            using errcode = '42501';
    end if;

    if not exists (
        select 1 from public.legal_entities
         where id = p_legal_entity_id and organization_id = p_organization_id
    ) then
        raise exception 'La entidad % no pertenece a la organización %',
            p_legal_entity_id, p_organization_id
            using errcode = '23503';
    end if;

    insert into public.chart_of_accounts
        (organization_id, legal_entity_id, account_code, account_name,
         account_type, sat_grouping_code, is_active)
    values
        (p_organization_id, p_legal_entity_id, '112000100000',
         'Bancos Nacionales - BBVA Operativa MXN', 'asset', '102.01', true),
        (p_organization_id, p_legal_entity_id, '115000100000',
         'Clientes Nacionales - Cartera General', 'asset', '104.01', true),
        (p_organization_id, p_legal_entity_id, '211000100000',
         'Proveedores Nacionales - Cuentas por Pagar', 'liability', '201.01', true),
        (p_organization_id, p_legal_entity_id, '213000400000',
         'ISN por pagar', 'liability', '213.04', true),
        (p_organization_id, p_legal_entity_id, '118000100000',
         'IVA Acreditable Efectivamente Pagado', 'asset', '106.01', true),
        (p_organization_id, p_legal_entity_id, '119000100000',
         'IVA pendiente de pago (PPD)', 'asset', '119.01', true),
        (p_organization_id, p_legal_entity_id, '160000100000',
         'Otros activos fijos', 'asset', '160.01', true),
        (p_organization_id, p_legal_entity_id, '218000100000',
         'IVA Trasladado Efectivamente Cobrado', 'liability', '203.01', true),
        (p_organization_id, p_legal_entity_id, '610000100000',
         'Gastos Financieros - Comisiones Bancarias', 'expense', '603.01', true),
        (p_organization_id, p_legal_entity_id, '620000600000',
         'Gasto ISN (impuesto estatal sobre nóminas)', 'expense', '601.29', true)
    on conflict (legal_entity_id, account_code) do nothing;

    get diagnostics v_insertadas = row_count;
    return v_insertadas;
end;
$function$;

notify pgrst, 'reload schema';


-- ==== 0220_classification_rules.sql ====
-- ============================================================================
-- KONTIA — Reglas de clasificación por contribuyente
-- ----------------------------------------------------------------------------
-- Una regla dice: "si el ClaveProdServ empieza con X y es del contexto Y,
-- entonces va al código agrupador SAT Z y se enruta al submódulo W".
--
-- El motor (src/services/motorClasificacion.ts) es puro y espera esta forma:
--   { id, tenantId, clientRfc, productServicePrefix, matchLevel,
--     businessContext, satGroupingCode, targetSubmodule, priority, isActive }
--
-- `tenantId` es `organization_id` en el resto del esquema; se mapea en la Edge
-- Function. El UNIQUE impide dos reglas contradictorias en el mismo nivel.
-- ============================================================================

create table if not exists public.classification_rules (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references public.organizations (id) on delete cascade,
    client_rfc text not null,
    /** Prefijo del ClaveProdServ, con la longitud del match_level. */
    product_service_prefix text not null,
    match_level text not null check (match_level in ('segment', 'family', 'class', 'key')),
    /** Rama del SAT: obligatoria para saber a qué familia (601/602/...) va. */
    business_context text not null check (business_context in (
        'gasto_general', 'gasto_venta', 'financiero', 'costo', 'ingreso'
    )),
    /** Código agrupador SAT destino, ej. "601.50". */
    sat_grouping_code text not null,
    /** Submódulo de KONTIA al que se enruta el CFDI. */
    target_submodule text not null check (target_submodule in (
        'gastos', 'viaticos', 'caja_chica', 'activos_fijos',
        'nomina', 'inventarios', 'compras', 'ventas'
    )),
    /** Menor número = mayor prioridad (solo si hay empate de nivel). */
    priority integer not null default 100,
    is_active boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    -- Coherencia: la longitud del prefijo debe corresponder al nivel.
    constraint classification_rules_prefix_len check (
        (match_level = 'segment' and length(product_service_prefix) = 2) or
        (match_level = 'family'  and length(product_service_prefix) = 4) or
        (match_level = 'class'   and length(product_service_prefix) = 6) or
        (match_level = 'key'     and length(product_service_prefix) = 8)
    ),
    constraint classification_rules_unique unique (tenant_id, client_rfc, product_service_prefix, match_level)
);

create index if not exists classification_rules_lookup_idx
    on public.classification_rules (tenant_id, client_rfc, is_active);

alter table public.classification_rules enable row level security;

drop policy if exists classification_rules_select on public.classification_rules;
create policy classification_rules_select on public.classification_rules
    for select using (
        exists (
            select 1 from public.memberships m
            where m.organization_id = classification_rules.tenant_id
              and m.user_id = auth.uid()
        )
    );

drop policy if exists classification_rules_write on public.classification_rules;
create policy classification_rules_write on public.classification_rules
    for all using (
        exists (
            select 1 from public.memberships m
            where m.organization_id = classification_rules.tenant_id
              and m.user_id = auth.uid()
              and m.role in ('owner', 'admin', 'accountant')
        )
    ) with check (
        exists (
            select 1 from public.memberships m
            where m.organization_id = classification_rules.tenant_id
              and m.user_id = auth.uid()
              and m.role in ('owner', 'admin', 'accountant')
        )
    );

comment on table public.classification_rules is
    'Reglas de clasificación al catálogo agrupador SAT por contribuyente. El motor puro (motorClasificacion.ts) las consume; el UNIQUE evita contradicciones.';


-- ==== 0221_cfdi_classification_columns.sql ====
-- ============================================================================
-- KONTIA — Columnas de clasificación en cfdi_documents
-- ----------------------------------------------------------------------------
-- El drawer de Facturas (src/components/facturas/FacturaDrawer.tsx) y su
-- cliente (src/services/contabilidad/clasificacionCfdi.ts) escriben y leen
-- columnas que NO existían:
--   classification_status, classification_sat_group, classification_context,
--   classification_confidence, classification_reasons, classified_at,
--   classified_by, submodule
--
-- La Edge Function classify-cfdi también las actualiza. Sin esta migración el
-- drawer abre pero no puede confirmar ni rechazar.
-- ============================================================================

alter table public.cfdi_documents
    add column if not exists classification_status text
        check (classification_status in ('suggested', 'review', 'ambiguous', 'confirmed', 'rejected')),
    add column if not exists classification_sat_group text,
    add column if not exists classification_context text
        check (classification_context in ('gasto_general', 'gasto_venta', 'financiero', 'costo', 'ingreso')),
    add column if not exists classification_confidence numeric(4, 2),
    add column if not exists classification_reasons jsonb,
    add column if not exists classified_at timestamptz,
    add column if not exists classified_by uuid references auth.users (id),
    add column if not exists submodule text;

comment on column public.cfdi_documents.classification_status is
    'Estado del dictamen del motor puro: suggested/review/ambiguous y la decisión humana confirmed/rejected.';
comment on column public.cfdi_documents.classification_sat_group is
    'Código agrupador SAT (Anexo 24) asignado al CFDI. FK lógica a sat_account_groups(code).';
comment on column public.cfdi_documents.classification_context is
    'Rama contable del SAT: gasto_general (601), gasto_venta (602), financiero (603), costo (501-504).';
comment on column public.cfdi_documents.classification_confidence is
    'Confianza 0.00-1.00 del motor. Solo >= 0.85 permite auto-aprobación visual.';
comment on column public.cfdi_documents.classification_reasons is
    'JSON con reasons, rulesApplied y desglose por concepto: base de la explicabilidad.';
comment on column public.cfdi_documents.submodule is
    'Submódulo de KONTIA al que se enruta el CFDI: gastos, viaticos, caja_chica, activos_fijos, nomina, inventarios, compras.';

create index if not exists cfdi_documents_classification_idx
    on public.cfdi_documents (organization_id, classification_status);

create index if not exists cfdi_documents_sat_group_idx
    on public.cfdi_documents (classification_sat_group);


-- ==== 0222_cfdi_concepto_senales.sql ====
-- ============================================================================
-- KONTIA — Señales reales de los conceptos para el motor de clasificación
-- ----------------------------------------------------------------------------
-- B3 del encargo 2026-12-10. El motor necesitaba cantidad, valor unitario y
-- objeto de impuesto reales; antes la Edge Function asumía cantidad=1,
-- unitPrice=importe y objetoImp='02', lo que rompía el umbral de activo fijo
-- (10 piezas de $600 se veían como $6,000) y las señales de CFDI_USE.
--
-- `cfdi_documents.receiver_uso_cfdi` YA existe y se puebla desde el XML, así
-- que no se toca. Lo que faltaba era el detalle por concepto.
-- ============================================================================

alter table public.cfdi_conceptos
    add column if not exists cantidad numeric(18, 4),
    add column if not exists valor_unitario numeric(18, 4),
    add column if not exists objeto_imp text;

comment on column public.cfdi_conceptos.cantidad is
    'Cantidad declarada en el XML. Sin ella el umbral de activo fijo se calcula sobre el importe y sobreestima.';
comment on column public.cfdi_conceptos.valor_unitario is
    'ValorUnitario declarado en el XML. Base real para gasto vs activo fijo.';
comment on column public.cfdi_conceptos.objeto_imp is
    'ObjetoImp del concepto (01 no objeto, 02 sí objeto, 03 sí objeto sin desglose).';


-- ==== 0223_cfdi_reconciliation_route.sql ====
-- ============================================================================
-- KONTIA — Ruta de conciliación en cfdi_documents
-- ----------------------------------------------------------------------------
-- B18 del encargo 2026-12-10 (tabla de formas confirmada por Omar 16:07):
--   bank    → 02, 03, 04, 05, 06, 28, 29, 31 (PUE con forma bancaria)
--   cash    → 01 (PUE en efectivo → arqueo)
--   pending → PPD / forma 99 (la ruta la define el REP)
--   other   → 08, 12–15, 17, 23–27, 30 (revisión manual)
--
-- No cambia la cuenta SAT ni el submódulo: solo dice a qué módulo de
-- conciliación debe ir el movimiento para encontrarlo.
-- ============================================================================

alter table public.cfdi_documents
    add column if not exists reconciliation_route text
        check (reconciliation_route in ('bank', 'cash', 'pending', 'other'));

comment on column public.cfdi_documents.reconciliation_route is
    'B18: dónde se concilia el pago según forma + método. bank/cash/pending/other. No decide la cuenta SAT.';

create index if not exists cfdi_documents_reconciliation_idx
    on public.cfdi_documents (organization_id, legal_entity_id, reconciliation_route);


-- ==== 0224_cfdi_reglas_clasificacion.sql ====
-- ============================================================================
-- KONTIA — Migración 0214: memoria contable por proveedor + clave
-- ----------------------------------------------------------------------------
-- JUSTIFICACIÓN: el motor de clasificación asistida ya recibe `cuentaPorClave`
-- pero el servicio lo llenaba con un `new Map()` vacío. El contador vuelve a
-- decidir la misma cuenta en cada CFDI del mismo proveedor con la misma clave.
--
-- Esta migración agrega dos piezas, sin tocar la clasificación fiscal:
--
-- 1. `cfdi_reglas_clasificacion`: regla fija del despacho
--      (entidad, contraparte RFC, ClaveProdServ) -> cuenta contable.
--    Nace de una corrección humana o de una captura manual. Es explícita,
--    auditable y borrable: nunca se infiere sola.
--
-- 2. `cfdi_historial_clasificacion`: vista de solo lectura que deriva la ÚLTIMA
--    cuenta confirmada por (entidad, contraparte RFC, clave) desde
--    `cfdi_conceptos`, con el número de usos. No duplica datos ni crea reglas
--    silenciosas: es historial, no configuración.
--
-- PRECEDENCIA en el motor (la aplica el código, no la base):
--    cuenta confirmada del documento > regla fija > historial proveedor+clave
--    > historial por clave > sin evidencia (revisión humana).
--
-- La contraparte es el PROVEEDOR en un CFDI recibido y el CLIENTE en uno
-- emitido: se resuelve comparando el RFC del emisor contra el RFC de la entidad.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Reglas fijas del despacho
-- ----------------------------------------------------------------------------
create table if not exists public.cfdi_reglas_clasificacion (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  -- RFC de la contraparte: proveedor (recibido) o cliente (emitido).
  contraparte_rfc text not null check (char_length(contraparte_rfc) between 12 and 13),
  clave_prodserv text not null check (clave_prodserv ~ '^[0-9]{8}$'),
  cuenta_id uuid not null references public.chart_of_accounts (id) on delete cascade,
  -- Cómo nació la regla. `correccion_humana` = el contador corrigió una propuesta.
  origen text not null default 'correccion_humana'
    check (origen in ('correccion_humana', 'manual', 'importacion')),
  creado_por uuid references auth.users (id),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  vigente boolean not null default true,
  constraint cfdi_reglas_clasificacion_unica
    unique (legal_entity_id, contraparte_rfc, clave_prodserv)
);

comment on table public.cfdi_reglas_clasificacion is
  'Regla fija del despacho: (entidad, contraparte RFC, ClaveProdServ) -> cuenta contable. '
  'Se crea por corrección humana o captura manual; nunca se infiere.';
comment on column public.cfdi_reglas_clasificacion.contraparte_rfc is
  'RFC del proveedor en un CFDI recibido o del cliente en uno emitido.';
comment on column public.cfdi_reglas_clasificacion.origen is
  'correccion_humana = nació de corregir una propuesta; manual = captura directa; importacion = carga masiva.';

create index if not exists cfdi_reglas_clasificacion_entity_idx
  on public.cfdi_reglas_clasificacion (legal_entity_id);
create index if not exists cfdi_reglas_clasificacion_busqueda_idx
  on public.cfdi_reglas_clasificacion (legal_entity_id, contraparte_rfc, clave_prodserv)
  where vigente;

alter table public.cfdi_reglas_clasificacion enable row level security;

drop policy if exists cfdi_reglas_clasificacion_select on public.cfdi_reglas_clasificacion;
create policy cfdi_reglas_clasificacion_select on public.cfdi_reglas_clasificacion
  for select using (public.is_org_member(organization_id));

drop policy if exists cfdi_reglas_clasificacion_insert on public.cfdi_reglas_clasificacion;
create policy cfdi_reglas_clasificacion_insert on public.cfdi_reglas_clasificacion
  for insert with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists cfdi_reglas_clasificacion_update on public.cfdi_reglas_clasificacion;
create policy cfdi_reglas_clasificacion_update on public.cfdi_reglas_clasificacion
  for update using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists cfdi_reglas_clasificacion_delete on public.cfdi_reglas_clasificacion;
create policy cfdi_reglas_clasificacion_delete on public.cfdi_reglas_clasificacion
  for delete using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop trigger if exists cfdi_reglas_clasificacion_touch on public.cfdi_reglas_clasificacion;
create trigger cfdi_reglas_clasificacion_touch
  before update on public.cfdi_reglas_clasificacion
  for each row execute function public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- 2. Historial derivado (vista, sin tabla nueva)
-- ----------------------------------------------------------------------------
-- Una fila por (entidad, contraparte, clave) con la última cuenta confirmada y
-- cuántas veces se confirmó. `security_invoker` respeta las políticas RLS de
-- `cfdi_conceptos` y `cfdi_documents`: no filtra datos entre organizaciones.
create or replace view public.cfdi_historial_clasificacion
with (security_invoker = true) as
with base as (
  select
    c.organization_id,
    c.legal_entity_id,
    upper(
      case
        when upper(d.issuer_rfc) = upper(le.rfc) then d.receiver_rfc
        else d.issuer_rfc
      end
    ) as contraparte_rfc,
    c.clave_prodserv,
    c.cuenta_id,
    c.cuenta_confirmado_en,
    c.id as concepto_id
  from public.cfdi_conceptos c
  join public.cfdi_documents d on d.id = c.cfdi_document_id
  join public.legal_entities le on le.id = c.legal_entity_id
  where c.cuenta_id is not null
    and c.cuenta_origen = 'confirmada'
    and d.cfdi_type = 'I'
), ranked as (
  select
    base.*,
    count(*) over (
      partition by organization_id, legal_entity_id, contraparte_rfc, clave_prodserv
    ) as usos,
    row_number() over (
      partition by organization_id, legal_entity_id, contraparte_rfc, clave_prodserv
      order by cuenta_confirmado_en desc nulls last, concepto_id desc
    ) as rn
  from base
)
select
  organization_id,
  legal_entity_id,
  contraparte_rfc,
  clave_prodserv,
  cuenta_id,
  cuenta_confirmado_en,
  usos
from ranked
where rn = 1;

comment on view public.cfdi_historial_clasificacion is
  'Última cuenta contable confirmada por (entidad, contraparte RFC, ClaveProdServ), '
  'con número de usos. Historial derivado de cfdi_conceptos; no es una regla.';


-- ==== 0225_cfdi_concepto_clave_unidad.sql ====
-- ============================================================================
-- KONTIA — Migración 0215: ClaveUnidad por concepto de CFDI
-- ----------------------------------------------------------------------------
-- JUSTIFICACIÓN: la decisión gasto vs activo (Fase 2) necesita saber si el
-- concepto es un bien durable o un servicio. `ClaveProdServ` no distingue
-- bien/servicio y la `ClaveUnidad` (p. ej. H87 pieza vs E48 unidad de servicio)
-- es la señal que el XML ya trae y que hasta ahora se descartaba al importar.
--
-- Se guarda el código tal como viene en el CFDI, sin traducirlo ni inferir nada.
-- Las filas importadas antes de esta migración quedan en NULL: el motor las
-- trata como evidencia insuficiente, no como bien ni como servicio.
-- ============================================================================

alter table public.cfdi_conceptos
  add column if not exists clave_unidad text;

comment on column public.cfdi_conceptos.clave_unidad is
  'ClaveUnidad declarada en el CFDI (c_ClaveUnidad). NULL si el XML no la traía '
  'o si el concepto se importó antes de la migración 0215. No se infiere.';


-- ==== 0226_fix_classification_constraints.sql ====
-- ============================================================================
-- KONTIA — Corrección de constraints de clasificación (2026-12-11)
-- ----------------------------------------------------------------------------
-- PROBLEMA EN PRODUCCIÓN: las columnas de clasificación de cfdi_documents son
-- anteriores a la migración 0221. El `add column if not exists` de 0221 las
-- saltó, dejando la definición vieja:
--
--   · chk_cfdi_classification_status permite {pending, suggested, confirmed,
--     rejected}: falta review y ambiguous. El motor devuelve `review` cuando no
--     hay regla, así que el UPDATE del drawer falla con 500.
--   · cfdi_documents_classification_sat_group_fkey apunta a
--     sat_catalog_grouping_codes (tabla vieja, 15 filas) en vez de
--     sat_account_groups (1,081 filas). Cualquier código sugerido del catálogo
--     real romperá la FK.
--   · classification_context no tiene el check que define 0221.
--
-- Esta migración NO toca datos de negocio: solo normaliza a NULL los valores
-- fuera de rango (no hay filas afectadas hoy: NULL en 1,819 y rejected en 1) y
-- deja las constraints como las definen las migraciones.
--
-- Es idempotente: busca las constraints por catálogo (pg_constraint) en vez de
-- asumir nombres, y puede correrse varias veces sin efecto adicional.
-- NO borra sat_catalog_grouping_codes: sigue existiendo y puede tener datos.
-- ============================================================================

do $$
declare
    r record;
    valores_invalidos integer;
begin
    -- ---- 1. classification_status: quitar cualquier CHECK y recrear el bueno
    for r in
        select c.conname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'cfdi_documents'
          and c.contype = 'c'
          and pg_get_constraintdef(c.oid) ilike '%classification_status%'
    loop
        execute format('alter table public.cfdi_documents drop constraint %I', r.conname);
        raise notice 'DROP CHECK classification_status: %', r.conname;
    end loop;

    -- Normaliza valores que la constraint nueva no acepta (defensivo).
    update public.cfdi_documents
       set classification_status = null
     where classification_status is not null
       and classification_status not in ('suggested', 'review', 'ambiguous', 'confirmed', 'rejected');
    get diagnostics valores_invalidos = row_count;
    if valores_invalidos > 0 then
        raise notice 'classification_status normalizados a NULL: %', valores_invalidos;
    end if;

    alter table public.cfdi_documents
        add constraint cfdi_documents_classification_status_chk
        check (classification_status in ('suggested', 'review', 'ambiguous', 'confirmed', 'rejected'));

    -- ---- 2. classification_sat_group: quitar la FK a la tabla vieja
    for r in
        select c.conname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'cfdi_documents'
          and c.contype = 'f'
          and pg_get_constraintdef(c.oid) ilike '%classification_sat_group%'
    loop
        execute format('alter table public.cfdi_documents drop constraint %I', r.conname);
        raise notice 'DROP FK classification_sat_group: %', r.conname;
    end loop;

    -- ---- 3. classification_context: quitar CHECK viejo (si existe) y recrear
    for r in
        select c.conname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'cfdi_documents'
          and c.contype = 'c'
          and pg_get_constraintdef(c.oid) ilike '%classification_context%'
    loop
        execute format('alter table public.cfdi_documents drop constraint %I', r.conname);
        raise notice 'DROP CHECK classification_context: %', r.conname;
    end loop;

    update public.cfdi_documents
       set classification_context = null
     where classification_context is not null
       and classification_context not in ('gasto_general', 'gasto_venta', 'financiero', 'costo', 'ingreso');

    alter table public.cfdi_documents
        add constraint cfdi_documents_classification_context_chk
        check (classification_context in ('gasto_general', 'gasto_venta', 'financiero', 'costo', 'ingreso'));

    -- ---- 4. reconciliation_route: mismo tratamiento defensivo
    for r in
        select c.conname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'cfdi_documents'
          and c.contype = 'c'
          and pg_get_constraintdef(c.oid) ilike '%reconciliation_route%'
    loop
        execute format('alter table public.cfdi_documents drop constraint %I', r.conname);
        raise notice 'DROP CHECK reconciliation_route: %', r.conname;
    end loop;

    update public.cfdi_documents
       set reconciliation_route = null
     where reconciliation_route is not null
       and reconciliation_route not in ('bank', 'cash', 'pending', 'other');

    alter table public.cfdi_documents
        add constraint cfdi_documents_reconciliation_route_chk
        check (reconciliation_route in ('bank', 'cash', 'pending', 'other'));
end $$;

comment on constraint cfdi_documents_classification_status_chk on public.cfdi_documents is
    'Estados del motor puro (suggested/review/ambiguous) y la decisión humana (confirmed/rejected).';
comment on constraint cfdi_documents_classification_context_chk on public.cfdi_documents is
    'Rama contable del SAT, incluida ingreso (B1).';
comment on constraint cfdi_documents_reconciliation_route_chk on public.cfdi_documents is
    'B18: dónde se concilia el pago (bank/cash/pending/other).';

