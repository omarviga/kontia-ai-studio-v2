
-- ==== 0061_sello_sat_offline.sql ====
-- 0061 — Validación offline de sello SAT: campos de timbre y estado
-- ---------------------------------------------------------------------------
-- El CFDI no incluye el certificado del SAT; para verificar `SelloSAT` se necesita el
-- certificado correspondiente a `NoCertificadoSAT`. Se guardan los datos del TFD que forman
-- la cadena original y el resultado de validación, con estados explícitos (nunca un "verde"
-- genérico):
--   no_revisado · valido · invalido · no_verificable

alter table public.cfdi_documents
  add column if not exists tfd_version text,
  add column if not exists rfc_prov_certif text,
  add column if not exists sello_sat_status text not null default 'no_revisado'
    check (sello_sat_status in ('no_revisado','valido','invalido','no_verificable')),
  add column if not exists sello_sat_reason text,
  add column if not exists sello_validated_at timestamptz,
  add column if not exists sello_validation_hash text,
  add column if not exists sat_status_source text default 'import',
  add column if not exists sat_status_checked_at timestamptz;

create index if not exists cfdi_documents_sello_status_idx
  on public.cfdi_documents (organization_id, sello_sat_status);

comment on column public.cfdi_documents.sello_sat_status is
  'Resultado de verificación criptográfica de SelloSAT. no_revisado por defecto; nunca se asume válido.';
comment on column public.cfdi_documents.tfd_version is
  'Versión del TimbreFiscalDigital (normalmente 1.1), necesaria para la cadena original.';
comment on column public.cfdi_documents.rfc_prov_certif is
  'RfcProvCertif del TFD, parte de la cadena original del sello SAT.';

-- Staging/aprobación de certificados: el admin debe aprobar antes de usar un certificado nuevo.
-- La aprobación se hace con service role/edge; los usuarios autenticados sólo leen.
create or replace function public.approve_sat_certificate(
  p_staging_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_stage public.sat_certificates_staging%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Se requiere sesión autenticada.';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid() and m.status = 'active' and m.role in ('owner','admin')
  ) then
    raise exception 'Solo owner o admin pueden aprobar certificados SAT.';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'La aprobación del certificado exige motivo.';
  end if;
  select * into v_stage from public.sat_certificates_staging
  where id = p_staging_id for update;
  if not found then
    raise exception 'Certificado en staging no encontrado.';
  end if;
  if v_stage.status <> 'pendiente' then
    raise exception 'El certificado ya fue revisado.';
  end if;

  insert into public.sat_certificates (
    no_certificado, pem, valid_from, valid_to, source, downloaded_at, approved_by, approved_at, status, metadata
  ) values (
    v_stage.no_certificado, v_stage.pem, v_stage.valid_from, v_stage.valid_to,
    v_stage.source, v_stage.downloaded_at, auth.uid(), now(), 'approved', v_stage.metadata
  )
  on conflict (no_certificado) do update
    set pem = excluded.pem,
        valid_from = excluded.valid_from,
        valid_to = excluded.valid_to,
        approved_by = excluded.approved_by,
        approved_at = excluded.approved_at,
        status = 'approved',
        metadata = excluded.metadata;

  update public.sat_certificates_staging
  set status = 'aprobado', reviewed_by = auth.uid(), reviewed_at = now(), review_reason = btrim(p_reason)
  where id = p_staging_id;

  return jsonb_build_object('no_certificado', v_stage.no_certificado, 'status', 'aprobado');
end;
$$;


-- ==== 0062_sat_offline_completo.sql ====
-- 0062 — Validación offline completa (Hito 2): checks agregados y rechazo de certificados
-- ---------------------------------------------------------------------------
-- `sat_validation` guarda el resultado por CFDI de los checks offline:
--   sello, timbre, RFC emisor/receptor, cancelado (estatus al descargar), 69-B.
-- `sello_sat_status` sigue siendo la columna principal del sello; el JSON conserva el detalle.
-- No se marca ningún CFDI como "vigente en línea": eso requiere CIEC (Fase 2).

alter table public.cfdi_documents
  add column if not exists sat_validation jsonb not null default '{}'::jsonb,
  add column if not exists sat_validated_at timestamptz;

create index if not exists cfdi_documents_sat_validation_idx
  on public.cfdi_documents (organization_id, sat_validated_at);

comment on column public.cfdi_documents.sat_validation is
  'Checks offline por CFDI: sello, timbre, RFC, cancelado al descargar y 69-B. No sustituye consulta en línea.';

create or replace function public.reject_sat_certificate(
  p_staging_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_stage public.sat_certificates_staging%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Se requiere sesión autenticada.';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid() and m.status = 'active' and m.role in ('owner','admin')
  ) then
    raise exception 'Solo owner o admin pueden rechazar certificados SAT.';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'El rechazo exige motivo.';
  end if;
  select * into v_stage from public.sat_certificates_staging
  where id = p_staging_id for update;
  if not found then
    raise exception 'Certificado en staging no encontrado.';
  end if;
  if v_stage.status <> 'pendiente' then
    raise exception 'El certificado ya fue revisado.';
  end if;
  update public.sat_certificates_staging
  set status = 'rechazado', reviewed_by = auth.uid(), reviewed_at = now(), review_reason = btrim(p_reason)
  where id = p_staging_id;
  return jsonb_build_object('no_certificado', v_stage.no_certificado, 'status', 'rechazado');
end;
$$;


-- ==== 0063_fix_cert_approval.sql ====
-- 0063 — Corrección: aprobación/rechazo de certificados con SECURITY DEFINER
-- ---------------------------------------------------------------------------
-- Las funciones de 0061/0062 eran `security invoker`; con RLS en staging y sin policy de
-- UPDATE, `select ... for update` no encontraba la fila. El chequeo de rol ya está dentro
-- de la función, por lo que `security definer` es seguro y permite el flujo admin.

create or replace function public.approve_sat_certificate(
  p_staging_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_stage public.sat_certificates_staging%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Se requiere sesión autenticada.';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid() and m.status = 'active' and m.role in ('owner','admin')
  ) then
    raise exception 'Solo owner o admin pueden aprobar certificados SAT.';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'La aprobación del certificado exige motivo.';
  end if;
  select * into v_stage from public.sat_certificates_staging
  where id = p_staging_id for update;
  if not found then
    raise exception 'Certificado en staging no encontrado.';
  end if;
  if v_stage.status <> 'pendiente' then
    raise exception 'El certificado ya fue revisado.';
  end if;

  insert into public.sat_certificates (
    no_certificado, pem, valid_from, valid_to, source, downloaded_at, approved_by, approved_at, status, metadata
  ) values (
    v_stage.no_certificado, v_stage.pem, v_stage.valid_from, v_stage.valid_to,
    v_stage.source, v_stage.downloaded_at, auth.uid(), now(), 'approved', v_stage.metadata
  )
  on conflict (no_certificado) do update
    set pem = excluded.pem,
        valid_from = excluded.valid_from,
        valid_to = excluded.valid_to,
        approved_by = excluded.approved_by,
        approved_at = excluded.approved_at,
        status = 'approved',
        metadata = excluded.metadata;

  update public.sat_certificates_staging
  set status = 'aprobado', reviewed_by = auth.uid(), reviewed_at = now(), review_reason = btrim(p_reason)
  where id = p_staging_id;

  return jsonb_build_object('no_certificado', v_stage.no_certificado, 'status', 'aprobado');
end;
$$;

create or replace function public.reject_sat_certificate(
  p_staging_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_stage public.sat_certificates_staging%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Se requiere sesión autenticada.';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid() and m.status = 'active' and m.role in ('owner','admin')
  ) then
    raise exception 'Solo owner o admin pueden rechazar certificados SAT.';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'El rechazo exige motivo.';
  end if;
  select * into v_stage from public.sat_certificates_staging
  where id = p_staging_id for update;
  if not found then
    raise exception 'Certificado en staging no encontrado.';
  end if;
  if v_stage.status <> 'pendiente' then
    raise exception 'El certificado ya fue revisado.';
  end if;
  update public.sat_certificates_staging
  set status = 'rechazado', reviewed_by = auth.uid(), reviewed_at = now(), review_reason = btrim(p_reason)
  where id = p_staging_id;
  return jsonb_build_object('no_certificado', v_stage.no_certificado, 'status', 'rechazado');
end;
$$;


-- ==== 0064_confirmacion_estatus_sat.sql ====
-- 0064 — Confirmación de estatus SAT por cálculo (regla de 7 días)
-- ---------------------------------------------------------------------------
-- El estatus "vigente al descargar" caduca a los 7 días. La confirmación es POR CÁLCULO
-- (no por período ni por CFDI): IVA e ISR pueden tener cortes distintos.
-- Esta infraestructura la consumirá el motor 601 (Hito 4); aquí queda la evidencia y el plazo.

alter table public.tax_calculation_runs
  add column if not exists sat_status_confirmed_at timestamptz,
  add column if not exists sat_status_confirmed_by uuid references auth.users(id),
  add column if not exists sat_status_confirmation_expires_at timestamptz,
  add column if not exists sat_status_confirmation_reason text;

create or replace function public.confirm_sat_status(
  p_run_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_run public.tax_calculation_runs%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Se requiere sesión autenticada.';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'La confirmación exige motivo.';
  end if;
  select * into v_run from public.tax_calculation_runs where id = p_run_id for update;
  if not found then
    raise exception 'Cálculo no encontrado.';
  end if;
  if not public.has_org_role(v_run.organization_id, array['owner','admin','accountant']) then
    raise exception 'Solo owner, admin o accountant pueden confirmar el estatus.';
  end if;
  update public.tax_calculation_runs
  set sat_status_confirmed_at = now(),
      sat_status_confirmed_by = auth.uid(),
      sat_status_confirmation_expires_at = now() + interval '7 days',
      sat_status_confirmation_reason = btrim(p_reason)
  where id = p_run_id;
  return jsonb_build_object(
    'run_id', p_run_id,
    'confirmed_at', now(),
    'expires_at', now() + interval '7 days'
  );
end;
$$;

comment on column public.tax_calculation_runs.sat_status_confirmation_expires_at is
  'La confirmación de estatus caduca a los 7 días; el cálculo debe volver a pedirla.';


-- ==== 0065_revision_clasificaciones.sql ====
-- 0065 — Aprobación/rechazo de clasificaciones POR CFDI (Hito 3)
-- ---------------------------------------------------------------------------
-- La decisión del contador aplica a todas las reglas de ese CFDI, nunca a otros CFDI
-- con la misma regla. La regla no se "autoaprueba" por haber sido aprobada en otro caso.
-- El motor no contabiliza ni presenta: sólo deja la clasificación y su evidencia.

create or replace function public.review_cfdi_classifications(
  p_cfdi_id uuid,
  p_decision text,
  p_reason text default null
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_doc public.cfdi_documents%rowtype;
  v_count integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Se requiere sesión autenticada.';
  end if;
  if p_decision not in ('approved','rejected') then
    raise exception 'Decisión inválida: usa approved o rejected.';
  end if;
  if p_decision = 'rejected' and (p_reason is null or btrim(p_reason) = '') then
    raise exception 'El rechazo de una clasificación exige motivo.';
  end if;
  select * into v_doc from public.cfdi_documents where id = p_cfdi_id for update;
  if not found then
    raise exception 'CFDI no encontrado.';
  end if;
  if not public.has_org_role(v_doc.organization_id, array['owner','admin','accountant']) then
    raise exception 'Solo owner, admin o accountant pueden aprobar clasificaciones.';
  end if;

  update public.tax_classifications
  set status = p_decision,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      override_reason = nullif(btrim(coalesce(p_reason, '')), '')
  where cfdi_document_id = p_cfdi_id
    and organization_id = v_doc.organization_id;
  get diagnostics v_count = row_count;

  return jsonb_build_object(
    'cfdi_id', p_cfdi_id,
    'decision', p_decision,
    'classifications_updated', v_count
  );
end;
$$;

comment on function public.review_cfdi_classifications(uuid, text, text) is
  'Aprueba/rechaza todas las clasificaciones de un CFDI. No propaga la decisión a otros CFDI.';


-- ==== 0066_motor_601_versionado.sql ====
-- 0066 — Versionado de corridas y snapshots del motor 601 (Hito 4)
-- ---------------------------------------------------------------------------
-- Permite múltiples corridas por período (histórico) y múltiples snapshots por corrida,
-- en lugar de sobrescribir. Cada corrida conserva motor, versión de reglas, hash de entradas,
-- bloqueos y cobertura. El snapshot es inmutable (sin UPDATE/DELETE para usuarios).

alter table public.tax_calculation_runs
  drop constraint if exists tax_calculation_runs_unique;
alter table public.tax_calculation_snapshots
  drop constraint if exists tax_calculation_snapshots_run_id_key;

alter table public.tax_calculation_runs
  add column if not exists motor_version text,
  add column if not exists input_hash text,
  add column if not exists blocked_reasons jsonb not null default '[]'::jsonb,
  add column if not exists consolidated_parent_id uuid references public.tax_calculation_runs(id) on delete set null;

create index if not exists tax_calculation_runs_period_kind_idx
  on public.tax_calculation_runs (legal_entity_id, period_year, period_month, tax_code, run_kind, created_at desc);
create index if not exists tax_calculation_snapshots_run_idx
  on public.tax_calculation_snapshots (run_id, created_at desc);

comment on column public.tax_calculation_runs.blocked_reasons is
  'Razones por las que el cálculo no está listo para revisión/declaración.';
comment on column public.tax_calculation_runs.input_hash is
  'Hash determinista de entradas + versión del motor; reconstruye por qué se calculó así.';


-- ==== 0067_aceptacion_manual_independiente.sql ====
-- 0067 — Aceptación 601 con cálculo manual independiente (Hito 4)
-- ---------------------------------------------------------------------------
-- La firma NO certifica "KONTIA coincide con KONTIA". El contador recibe sólo los insumos,
-- calcula a mano SIN usar KONTIA, y su resultado manual se registra ANTES de revelar el motor.
-- La aprobación exige:
--   · resultado manual del contador (no el del motor);
--   · hoja de cálculo/evidencia con hash;
--   · declaración de independencia;
--   · firma del contador;
--   · para `certified`, firma del cliente externo.
-- El resultado del motor queda como `obtained_result` para comparar, nunca como fuente de firma.

alter table public.acceptance_cases
  add column if not exists manual_result jsonb,
  add column if not exists manual_worksheet_url text,
  add column if not exists manual_worksheet_hash text,
  add column if not exists manual_calculated_at timestamptz,
  add column if not exists manual_method text check (manual_method in ('papel','excel','calculadora','otro')),
  add column if not exists independence_declaration text,
  add column if not exists engine_revealed_at timestamptz,
  add column if not exists external_client_name text,
  add column if not exists external_client_rfc text,
  add column if not exists external_client_signed_at timestamptz,
  add column if not exists external_evidence_hash text;

alter table public.acceptance_cases drop constraint if exists acceptance_cases_status_check;
alter table public.acceptance_cases
  add constraint acceptance_cases_status_check check (
    status in ('pending','pending_manual','manual_received','signed','certified','rejected')
  );

alter table public.acceptance_cases drop constraint if exists acceptance_signed_fields;
alter table public.acceptance_cases
  add constraint acceptance_signed_fields check (
    status not in ('signed','certified') or (
      accountant_name is not null and btrim(accountant_name) <> '' and
      accountant_rfc is not null and btrim(accountant_rfc) <> '' and
      signed_at is not null and
      evidence_hash is not null and
      snapshot_hash is not null and
      manual_result is not null and
      manual_worksheet_hash is not null and
      manual_calculated_at is not null and
      manual_method is not null and
      independence_declaration is not null and
      btrim(independence_declaration) <> '' and
      declaration is not null and btrim(declaration) <> ''
    )
  );

-- Reaplicar sobre una base que ya tiene este candado debe conservar su definición.
-- DROP + ADD en una sola sentencia es atómico: si la validación falla,
-- PostgreSQL conserva la restricción anterior.
alter table public.acceptance_cases
  drop constraint if exists acceptance_certified_external,
  add constraint acceptance_certified_external check (
    status <> 'certified' or (
      external_client_name is not null and btrim(external_client_name) <> '' and
      external_client_rfc is not null and btrim(external_client_rfc) <> '' and
      external_client_signed_at is not null and
      external_evidence_hash is not null
    )
  );

comment on column public.acceptance_cases.manual_result is
  'Cálculo del contador hecho SIN KONTIA, registrado antes de revelar el resultado del motor.';
comment on column public.acceptance_cases.independence_declaration is
  'Declaración explícita de que el cálculo manual se hizo sin utilizar KONTIA.';
comment on column public.acceptance_cases.engine_revealed_at is
  'Momento en que el resultado del motor se reveló, posterior al registro manual.';


-- ==== 0068_pilar2_sensibles.sql ====
-- 0068 — Pilar 2: inventario de campos sensibles y bitácora de rotación
-- ---------------------------------------------------------------------------
-- · `fiel_password_key_version` faltaba: el password FIEL se cifraba pero no se versionaba.
-- · `sensitive_fields_snapshot()` permite auditar el schema sin acceso SQL directo.
-- · `master_key_rotations` es la bitácora append-only de rotaciones (no se rota nada aquí).

alter table public.sat_credentials
  add column if not exists fiel_password_key_version integer not null default 1;

create table if not exists public.master_key_rotations (
  id uuid primary key default gen_random_uuid(),
  old_version integer not null,
  new_version integer not null,
  credentials_rotated integer not null,
  backup_path text,
  backup_sha256 text,
  performed_by uuid references auth.users(id),
  performed_at timestamptz not null default now(),
  details jsonb not null default '{}'::jsonb,
  constraint master_key_rotations_versions_check check (new_version > old_version)
);

alter table public.master_key_rotations enable row level security;
-- Sin policies: solo service role escribe/lee. La evidencia se consulta por SQL seguro.

create or replace function public.sensitive_fields_snapshot()
returns jsonb
language sql
security definer
set search_path = public, pg_catalog
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'table_name', c.table_name,
    'column_name', c.column_name,
    'data_type', c.data_type
  ) order by c.table_name, c.column_name), '[]'::jsonb)
  from information_schema.columns c
  join information_schema.tables t
    on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
  where c.table_schema = 'public'
$$;

comment on function public.sensitive_fields_snapshot() is
  'Snapshot de columnas públicas para el candado de cifrado por defecto (Pilar 2).';


-- ==== 0069_f03_aceptacion_inmutable.sql ====
-- 0069 — F-03: inmutabilidad de evidencia de aceptación
-- ---------------------------------------------------------------------------
-- Una fila firmada/certificada no puede editarse ni borrarse. El hash no se "confirma"
-- sólo por existir: `verificar_aceptacion` comprueba formato, vínculo con snapshot y estado.

create or replace function public.prevent_acceptance_mutation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if tg_op = 'UPDATE' and old.status in ('signed','certified') then
    raise exception 'La evidencia de aceptación firmada/certificada es inmutable (UPDATE bloqueado).';
  end if;
  if tg_op = 'DELETE' and old.status in ('signed','certified') then
    raise exception 'La evidencia de aceptación firmada/certificada es inmutable (DELETE bloqueado).';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists trg_acceptance_immutable on public.acceptance_cases;
create trigger trg_acceptance_immutable
  before update or delete on public.acceptance_cases
  for each row execute function public.prevent_acceptance_mutation();

create or replace function public.verificar_aceptacion(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v public.acceptance_cases%rowtype;
  v_snapshot_hash text;
  v_errores text[] := array[]::text[];
begin
  select * into v from public.acceptance_cases where id = p_id;
  if not found then
    return jsonb_build_object('ok', false, 'errores', array['Caso no encontrado']);
  end if;
  if v.status in ('signed','certified') then
    if v.evidence_hash is null or length(v.evidence_hash) <> 64 then
      v_errores := array_append(v_errores, 'evidence_hash ausente o no es SHA-256 hex (64).');
    end if;
    if v.manual_worksheet_hash is null or length(v.manual_worksheet_hash) <> 64 then
      v_errores := array_append(v_errores, 'manual_worksheet_hash ausente o inválido.');
    end if;
    if v.snapshot_id is not null then
      select snapshot_hash into v_snapshot_hash from public.tax_calculation_snapshots where id = v.snapshot_id;
      if v_snapshot_hash is null or v_snapshot_hash <> v.snapshot_hash then
        v_errores := array_append(v_errores, 'snapshot_hash no coincide con el snapshot vinculado.');
      end if;
    end if;
    if v.independence_declaration is null or btrim(v.independence_declaration) = '' then
      v_errores := array_append(v_errores, 'Falta declaración de independencia.');
    end if;
  end if;
  return jsonb_build_object('ok', cardinality(v_errores) = 0, 'status', v.status, 'errores', v_errores);
end;
$$;

comment on function public.verificar_aceptacion(uuid) is
  'Verifica formato de hashes, vínculo con snapshot y declaración de independencia de una aceptación.';


-- ==== 0070_f04_rotacion_atomica.sql ====
-- 0070 — F-04: rotación atómica de credenciales
-- ---------------------------------------------------------------------------
-- Una sola transacción actualiza TODAS las credenciales o ninguna. Si el número de filas
-- actualizadas no coincide con el payload, se lanza excepción y la transacción revierte.

alter table public.master_key_rotations
  add column if not exists status text not null default 'completed' check (status in ('completed','failed')),
  add column if not exists error text;

create or replace function public.apply_master_key_rotation(
  p_updates jsonb,
  p_old_version integer,
  p_new_version integer,
  p_backup_path text,
  p_backup_sha256 text,
  p_actor uuid
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_count integer := 0;
  v_rotation_id uuid;
  v_expected integer := jsonb_array_length(coalesce(p_updates, '[]'::jsonb));
begin
  if p_actor is null then
    raise exception 'La rotación atómica exige un actor.';
  end if;
  if p_new_version <= p_old_version then
    raise exception 'La nueva versión debe ser mayor que la anterior.';
  end if;

  update public.sat_credentials c
  set ciec_encrypted = u.ciec_encrypted,
      ciec_iv = u.ciec_iv,
      ciec_key_version = u.ciec_key_version,
      fiel_key_encrypted = u.fiel_key_encrypted,
      fiel_key_iv = u.fiel_key_iv,
      fiel_key_version = u.fiel_key_version,
      fiel_password_encrypted = u.fiel_password_encrypted,
      fiel_password_iv = u.fiel_password_iv,
      fiel_password_key_version = u.fiel_password_key_version,
      fiel_cer_encrypted = u.fiel_cer_encrypted,
      fiel_cer_iv = u.fiel_cer_iv,
      fiel_cer_key_version = u.fiel_cer_key_version,
      updated_at = now()
  from jsonb_to_recordset(coalesce(p_updates, '[]'::jsonb)) as u(
    id uuid,
    ciec_encrypted text, ciec_iv text, ciec_key_version integer,
    fiel_key_encrypted text, fiel_key_iv text, fiel_key_version integer,
    fiel_password_encrypted text, fiel_password_iv text, fiel_password_key_version integer,
    fiel_cer_encrypted text, fiel_cer_iv text, fiel_cer_key_version integer
  )
  where c.id = u.id;
  get diagnostics v_count = row_count;

  if v_count <> v_expected then
    raise exception 'Rotación atómica abortada: se esperaban % credenciales y se actualizaron %.', v_expected, v_count;
  end if;

  insert into public.master_key_rotations (
    old_version, new_version, credentials_rotated, backup_path, backup_sha256,
    performed_by, status, details
  ) values (
    p_old_version, p_new_version, v_count, p_backup_path, p_backup_sha256,
    p_actor, 'completed', jsonb_build_object('atomic', true)
  ) returning id into v_rotation_id;

  return jsonb_build_object(
    'rotation_id', v_rotation_id,
    'credentials_rotated', v_count,
    'old_version', p_old_version,
    'new_version', p_new_version
  );
end;
$$;

comment on function public.apply_master_key_rotation(jsonb, integer, integer, text, text, uuid) is
  'Actualiza todas las credenciales en una transacción; falla y revierte si no cuadra el conteo.';


-- ==== 0071_f09_backfill_fecha.sql ====
-- 0071 — F-09: fecha del backfill alineada al ejercicio con datos
-- ---------------------------------------------------------------------------
-- El backfill usaba `current_date` (2026), aunque HIELO tenga contabilidad 2024.
-- Se usa el menor entre el ejercicio fiscal de la entidad y el primer asiento/CFDI.
-- Sólo aplica a registros/actividades de backfill pendientes; no toca confirmados.

with origen as (
  select
    le.id as legal_entity_id,
    least(
      coalesce(le.fiscal_year, extract(year from current_date)::int),
      coalesce((select extract(year from min(je.entry_date))::int from public.journal_entries je where je.legal_entity_id = le.id), 9999),
      coalesce((select extract(year from min(cd.issue_date))::int from public.cfdi_documents cd where cd.legal_entity_id = le.id), 9999)
    ) as anio
  from public.legal_entities le
)
update public.tax_registrations tr
set valid_from = make_date(origen.anio, 1, 1),
    notes = coalesce(tr.notes, '') || ' | Fecha corregida al ejercicio con datos.',
    updated_at = now()
from origen
where tr.legal_entity_id = origen.legal_entity_id
  and tr.source = 'backfill'
  and tr.review_status = 'pendiente'
  and origen.anio between 2000 and 2200;

update public.economic_activities ea
set valid_from = tr.valid_from,
    updated_at = now()
from public.tax_registrations tr
where ea.registration_id = tr.id
  and ea.source = 'backfill'
  and ea.review_status = 'pendiente'
  and ea.valid_from <> tr.valid_from;


-- ==== 0072_f12_snapshot_hash.sql ====
-- 0072 — F-12: hash de snapshot sobre outputs y resultado
alter table public.tax_calculation_snapshots
  add column if not exists outputs_hash text,
  add column if not exists result_hash text;

comment on column public.tax_calculation_snapshots.snapshot_hash is
  'SHA-256 determinista de rule_set_version | input_hash | outputs_hash | result_hash. No incluye timestamps.';


-- ==== 0073_f10_revision_version.sql ====
-- 0073 — F-10: revisión de clasificaciones por versión de reglas
-- ---------------------------------------------------------------------------
-- Antes: `review_cfdi_classifications` actualizaba TODAS las filas del CFDI, incluidas
-- versiones históricas de reglas. Eso altera evidencia de otro corte.
-- Ahora: acepta `p_rule_version`; si se informa, sólo actualiza esa versión.
-- Compatibilidad: los llamadores de 3 argumentos siguen funcionando (default null).

create or replace function public.review_cfdi_classifications(
  p_cfdi_id uuid,
  p_decision text,
  p_reason text default null,
  p_rule_version text default null
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_doc public.cfdi_documents%rowtype;
  v_count integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Se requiere sesión autenticada.';
  end if;
  if p_decision not in ('approved','rejected') then
    raise exception 'Decisión inválida: usa approved o rejected.';
  end if;
  if p_decision = 'rejected' and (p_reason is null or btrim(p_reason) = '') then
    raise exception 'El rechazo de una clasificación exige motivo.';
  end if;
  select * into v_doc from public.cfdi_documents where id = p_cfdi_id for update;
  if not found then
    raise exception 'CFDI no encontrado.';
  end if;
  if not public.has_org_role(v_doc.organization_id, array['owner','admin','accountant']) then
    raise exception 'Solo owner, admin o accountant pueden aprobar clasificaciones.';
  end if;

  update public.tax_classifications
  set status = p_decision,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      override_reason = nullif(btrim(coalesce(p_reason, '')), '')
  where cfdi_document_id = p_cfdi_id
    and organization_id = v_doc.organization_id
    and (p_rule_version is null or rule_version = p_rule_version);
  get diagnostics v_count = row_count;

  return jsonb_build_object(
    'cfdi_id', p_cfdi_id,
    'decision', p_decision,
    'rule_version', p_rule_version,
    'classifications_updated', v_count
  );
end;
$$;

comment on function public.review_cfdi_classifications(uuid, text, text, text) is
  'Aprueba/rechaza clasificaciones de un CFDI, opcionalmente sólo de una versión de reglas.';


-- ==== 0074_payment_security_hardening.sql ====
-- 0074 — Rebanada 0: hardening documental
-- ---------------------------------------------------------------------------
-- OBJETIVO
--   El histórico fiscal no se borra físicamente desde la aplicación.
--   1) Se revoca DELETE a `authenticated` en documentos fiscales y de proveedor.
--   2) Se eliminan las políticas RLS de DELETE.
--   3) `provider_documents` gana baja lógica por sustitución (status='superseded').
--
-- ALCANCE
--   No crea tablas de cobros, no toca `collection_payments`, no migra datos.
--   El service_role conserva capacidad de mantenimiento; la aplicación no la usa.

-- 1. Baja lógica de documentos de proveedor ---------------------------------
alter table public.provider_documents
  add column if not exists superseded_by uuid,
  add column if not exists superseded_at timestamptz;

alter table public.provider_documents
  drop constraint if exists provider_documents_status_check;

alter table public.provider_documents
  add constraint provider_documents_status_check
  check (status in ('valid', 'expired', 'pending', 'rejected', 'superseded'));

-- 2. Revocar DELETE físico a la aplicación ----------------------------------
revoke delete on table public.provider_documents from authenticated;
revoke delete on table public.payment_complements from authenticated;
revoke delete on table public.payment_complement_documents from authenticated;

drop policy if exists provider_documents_delete_writer on public.provider_documents;
drop policy if exists payment_complements_delete_writer on public.payment_complements;
drop policy if exists payment_complement_documents_delete_writer on public.payment_complement_documents;

-- 3. Auditoría de la sustitución --------------------------------------------
comment on column public.provider_documents.superseded_by is
  'Usuario que archivó/sustituyó el documento. El archivo original se conserva.';
comment on column public.provider_documents.superseded_at is
  'Fecha de archivo/sustitución lógica. No implica borrado del objeto de storage.';


-- ==== 0075_payment_collections.sql ====
-- 0075 — Cobranza multi-factura: cabecera, aplicaciones, excepciones y evidencia bancaria
-- ---------------------------------------------------------------------------
-- No toca `collection_payments` (staging bancario existente).
-- Importes operativos en centavos MXN; los CFDI conservan sus numeric(19,4).

-- La base viva no tenía el unique compuesto que sí declaraba schema.sql.
-- Se añade para poder usar FK compuesta y evitar cruces entre entidades.
create unique index if not exists uq_bank_transactions_org_entity_id
  on public.bank_transactions (organization_id, legal_entity_id, id);

create table if not exists public.payment_collections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  customer_rfc text not null,
  customer_name text not null,
  collection_date date not null,
  amount_cents bigint not null check (amount_cents > 0),
  currency char(3) not null default 'MXN',
  payment_form text,
  reference text,
  idempotency_key text not null,
  content_hash text not null,
  application_status text not null default 'draft'
    check (application_status in ('draft','confirmed','cancelled')),
  fiscal_status text not null default 'draft'
    check (fiscal_status in ('draft','exported','imported','validated','rejected','superseded')),
  conciliation_status text not null default 'pending'
    check (conciliation_status in ('pending','matched','exception','reconciled')),
  confirmed_at timestamptz,
  confirmed_by uuid,
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, legal_entity_id, id),
  unique (organization_id, legal_entity_id, idempotency_key),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

create table if not exists public.payment_applications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  collection_id uuid not null,
  cfdi_document_id uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  previous_balance_cents bigint not null check (previous_balance_cents >= 0),
  resulting_balance_cents bigint not null check (resulting_balance_cents >= 0),
  partiality_number int not null check (partiality_number >= 1),
  status text not null default 'draft' check (status in ('draft','confirmed','cancelled')),
  payment_complement_document_id uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  confirmed_by uuid,
  unique (organization_id, legal_entity_id, id),
  unique (collection_id, cfdi_document_id),
  check (resulting_balance_cents = previous_balance_cents - amount_cents),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, collection_id)
    references public.payment_collections(organization_id, legal_entity_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, cfdi_document_id)
    references public.cfdi_documents(organization_id, legal_entity_id, id) on delete restrict
);

create table if not exists public.payment_collection_bank_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  collection_id uuid not null,
  bank_transaction_id uuid not null,
  link_type text not null default 'primary' check (link_type in ('primary','adjustment','refund')),
  status text not null default 'active' check (status in ('active','removed')),
  linked_by uuid not null,
  linked_at timestamptz not null default now(),
  unique (organization_id, legal_entity_id, id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, collection_id)
    references public.payment_collections(organization_id, legal_entity_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, bank_transaction_id)
    references public.bank_transactions(organization_id, legal_entity_id, id) on delete restrict
);

create unique index if not exists uq_payment_bank_primary_active
  on public.payment_collection_bank_links (collection_id)
  where status = 'active' and link_type = 'primary';

create table if not exists public.payment_exceptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  collection_id uuid not null,
  application_id uuid,
  complement_document_id uuid,
  bank_transaction_id uuid,
  exception_type text not null check (exception_type in (
    'bank_missing','amount_difference','fiscal_mismatch','provider_risk'
  )),
  status text not null default 'requested' check (status in (
    'requested','approved','rejected','expired','resolved'
  )),
  reason text not null,
  evidence jsonb not null default '{}'::jsonb,
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  authorized_by uuid,
  authorized_at timestamptz,
  expires_at timestamptz,
  resolution text,
  created_at timestamptz not null default now(),
  unique (organization_id, legal_entity_id, id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, collection_id)
    references public.payment_collections(organization_id, legal_entity_id, id) on delete cascade
);

create table if not exists public.payment_collection_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  collection_id uuid not null,
  event_type text not null,
  from_status text,
  to_status text,
  actor_id uuid not null,
  reason text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (organization_id, legal_entity_id, id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, collection_id)
    references public.payment_collections(organization_id, legal_entity_id, id) on delete cascade
);

create index if not exists idx_payment_collections_entity
  on public.payment_collections (legal_entity_id, collection_date desc);
create index if not exists idx_payment_applications_cfdi
  on public.payment_applications (cfdi_document_id, status);
create index if not exists idx_payment_applications_collection
  on public.payment_applications (collection_id);
create index if not exists idx_payment_exceptions_collection
  on public.payment_exceptions (collection_id, status);
create index if not exists idx_payment_events_collection
  on public.payment_collection_events (collection_id, created_at);

-- RLS -----------------------------------------------------------------------
alter table public.payment_collections enable row level security;
alter table public.payment_applications enable row level security;
alter table public.payment_collection_bank_links enable row level security;
alter table public.payment_exceptions enable row level security;
alter table public.payment_collection_events enable row level security;

do $$
declare t text;
begin
  foreach t in array array['payment_collections','payment_applications','payment_collection_bank_links','payment_exceptions','payment_collection_events'] loop
    execute format('grant select, insert, update on public.%I to authenticated', t);
    execute format('revoke delete on public.%I from authenticated', t);
    execute format('drop policy if exists %I_select_member on public.%I', t, t);
    execute format('create policy %I_select_member on public.%I for select to authenticated using (is_org_member(organization_id))', t, t);
    execute format('drop policy if exists %I_insert_writer on public.%I', t, t);
    execute format('create policy %I_insert_writer on public.%I for insert to authenticated with check (has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))', t, t);
    execute format('drop policy if exists %I_update_writer on public.%I', t, t);
    execute format('create policy %I_update_writer on public.%I for update to authenticated using (has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury''])) with check (has_org_role(organization_id, array[''owner'',''admin'',''accountant'',''treasury'']))', t, t);
  end loop;
end $$;


-- ==== 0076_payment_complement_versioning.sql ====
-- 0076 — Versionado inmutable de complementos de pago (D-1 aprobada)
-- ---------------------------------------------------------------------------
-- Un UUID fiscal deja de ser una fila sobrescribible. Cada importación crea una versión.
-- Regla: mismo UUID + mismo xml_hash = idempotente; hash distinto = nueva versión.
-- Historial: is_current + supersedes_id; no se borra ni se actualiza la versión anterior.

alter table public.payment_complements
  drop constraint if exists payment_complements_uuid_key;

alter table public.payment_complements
  add column if not exists version int not null default 1,
  add column if not exists is_current boolean not null default true,
  add column if not exists supersedes_id uuid references public.payment_complements(id) on delete restrict,
  add column if not exists xml_hash text,
  add column if not exists status text not null default 'imported'
    check (status in ('imported','validated','rejected','superseded')),
  add column if not exists source text not null default 'import',
  add column if not exists validated_at timestamptz,
  add column if not exists validated_by uuid,
  add column if not exists rejection_reason text,
  add column if not exists payment_collection_id uuid;

-- Las filas históricas son pocas/cero; se normalizan antes de exigir NOT NULL.
update public.payment_complements
set xml_hash = coalesce(xml_hash, 'legacy-' || id::text)
where xml_hash is null;

alter table public.payment_complements alter column xml_hash set not null;

create unique index if not exists uq_payment_complements_uuid_version
  on public.payment_complements (uuid, version);
create unique index if not exists uq_payment_complements_uuid_hash
  on public.payment_complements (uuid, xml_hash);
create unique index if not exists uq_payment_complements_current
  on public.payment_complements (uuid)
  where is_current;

alter table public.payment_complement_documents
  add column if not exists payment_application_id uuid;

alter table public.payment_complement_documents
  drop constraint if exists payment_complement_documents_application_fk;

alter table public.payment_complement_documents
  add constraint payment_complement_documents_application_fk
  foreign key (payment_application_id) references public.payment_applications(id) on delete set null;

create index if not exists idx_payment_complement_documents_application
  on public.payment_complement_documents (payment_application_id);

-- Una versión validada no puede cambiar su identidad ni su hash.
create or replace function public.guard_payment_complement_version()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'validated' or old.is_current then
    if new.uuid is distinct from old.uuid
       or new.version is distinct from old.version
       or new.xml_hash is distinct from old.xml_hash then
      raise exception 'La identidad de una versión de complemento validada es inmutable.';
    end if;
  end if;
  if new.supersedes_id is not null and new.supersedes_id = new.id then
    raise exception 'Una versión no puede sustituirse a sí misma.';
  end if;
  return new;
end $$;

drop trigger if exists trg_guard_payment_complement_version on public.payment_complements;
create trigger trg_guard_payment_complement_version
before update on public.payment_complements
for each row execute function public.guard_payment_complement_version();

-- El complemento puede quedar ligado a un cobro; no se usa para calcular saldos por sí solo.
alter table public.payment_complements
  drop constraint if exists payment_complements_collection_fk;
alter table public.payment_complements
  add constraint payment_complements_collection_fk
  foreign key (payment_collection_id) references public.payment_collections(id) on delete set null;


-- ==== 0077_payment_collection_functions.sql ====
-- 0077 — Confirmación transaccional de cobros y autorización de excepciones
-- ---------------------------------------------------------------------------
-- El servidor valida saldo disponible y consume las aplicaciones en una sola transacción.
-- La UI no puede saltarse estas reglas.

create or replace function public.confirm_payment_collection(p_collection_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_col public.payment_collections%rowtype;
  v_app public.payment_applications%rowtype;
  v_doc_total numeric(19,4);
  v_available bigint;
  v_used bigint;
  v_sum bigint;
  v_count int;
  v_uid uuid := auth.uid();
  v_has_bank boolean;
  v_has_exception boolean;
begin
  if v_uid is null then raise exception 'Se requiere sesión autenticada.'; end if;

  select * into v_col from public.payment_collections where id = p_collection_id for update;
  if not found then raise exception 'Cobro no encontrado.'; end if;
  if not public.has_org_role(v_col.organization_id, array['owner','admin','accountant']) then
    raise exception 'Solo owner, admin o accountant pueden confirmar cobros.';
  end if;
  if v_col.application_status <> 'draft' then
    raise exception 'El cobro ya no está en borrador (estado: %).', v_col.application_status;
  end if;

  select count(*), coalesce(sum(amount_cents),0) into v_count, v_sum
  from public.payment_applications
  where collection_id = p_collection_id and status = 'draft';
  if v_count = 0 then raise exception 'El cobro no tiene aplicaciones.'; end if;
  if v_sum <> v_col.amount_cents then
    raise exception 'La suma aplicada (%) no coincide con el cobro (%).', v_sum, v_col.amount_cents;
  end if;

  select exists(
    select 1 from public.payment_collection_bank_links
    where collection_id = p_collection_id and status = 'active' and link_type = 'primary'
  ) into v_has_bank;

  select exists(
    select 1 from public.payment_exceptions
    where collection_id = p_collection_id
      and exception_type = 'bank_missing'
      and status = 'approved'
      and (expires_at is null or expires_at > now())
  ) into v_has_exception;

  if not v_has_bank and not v_has_exception then
    raise exception 'El cobro no tiene banco identificado ni excepción bank_missing aprobada.';
  end if;

  for v_app in
    select * from public.payment_applications
    where collection_id = p_collection_id and status = 'draft'
    order by cfdi_document_id
  loop
    select total_amount into v_doc_total
    from public.cfdi_documents
    where id = v_app.cfdi_document_id
      and organization_id = v_col.organization_id
      and legal_entity_id = v_col.legal_entity_id
    for update;
    if not found then raise exception 'Factura % no encontrada.', v_app.cfdi_document_id; end if;
    if v_doc_total * 100 <> round(v_doc_total * 100) then
      raise exception 'La factura % tiene precisión menor a centavos; requiere revisión.', v_app.cfdi_document_id;
    end if;

    select coalesce(sum(amount_cents),0) into v_used
    from public.payment_applications
    where cfdi_document_id = v_app.cfdi_document_id
      and status = 'confirmed'
      and collection_id <> p_collection_id;

    v_available := (v_doc_total * 100)::bigint - v_used;
    if v_app.previous_balance_cents <> v_available then
      raise exception 'Saldo anterior desactualizado para la factura %: esperado %, recibido %.',
        v_app.cfdi_document_id, v_available, v_app.previous_balance_cents;
    end if;
    if v_app.amount_cents > v_available then
      raise exception 'Sobreaplicación en la factura %: disponible %, aplicado %.',
        v_app.cfdi_document_id, v_available, v_app.amount_cents;
    end if;
    if v_app.resulting_balance_cents <> v_available - v_app.amount_cents then
      raise exception 'Saldo resultante incorrecto para la factura %.', v_app.cfdi_document_id;
    end if;
  end loop;

  update public.payment_applications
  set status = 'confirmed', confirmed_at = now(), confirmed_by = v_uid
  where collection_id = p_collection_id and status = 'draft';

  update public.payment_collections
  set application_status = 'confirmed', confirmed_at = now(), confirmed_by = v_uid, updated_at = now()
  where id = p_collection_id;

  insert into public.payment_collection_events(
    organization_id, legal_entity_id, collection_id, event_type,
    from_status, to_status, actor_id, payload
  ) values (
    v_col.organization_id, v_col.legal_entity_id, p_collection_id, 'collection_confirmed',
    'draft', 'confirmed', v_uid,
    jsonb_build_object('amount_cents', v_col.amount_cents, 'applications', v_count)
  );

  return jsonb_build_object(
    'collection_id', p_collection_id,
    'status', 'confirmed',
    'amount_cents', v_col.amount_cents,
    'applications', v_count
  );
end $$;

create or replace function public.authorize_payment_exception(
  p_exception_id uuid,
  p_approve boolean,
  p_resolution text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_exc public.payment_exceptions%rowtype;
  v_uid uuid := auth.uid();
  v_col public.payment_collections%rowtype;
begin
  if v_uid is null then raise exception 'Se requiere sesión autenticada.'; end if;
  select * into v_exc from public.payment_exceptions where id = p_exception_id for update;
  if not found then raise exception 'Excepción no encontrada.'; end if;
  if v_exc.status <> 'requested' then raise exception 'La excepción no está pendiente.'; end if;
  select * into v_col from public.payment_collections where id = v_exc.collection_id;
  if not public.has_org_role(v_col.organization_id, array['owner','admin','accountant']) then
    raise exception 'Solo owner, admin o accountant pueden autorizar excepciones.';
  end if;
  if not p_approve and (p_resolution is null or btrim(p_resolution) = '') then
    raise exception 'Rechazar una excepción exige motivo.';
  end if;

  update public.payment_exceptions
  set status = case when p_approve then 'approved' else 'rejected' end,
      authorized_by = v_uid,
      authorized_at = now(),
      resolution = nullif(btrim(coalesce(p_resolution, '')), '')
  where id = p_exception_id;

  insert into public.payment_collection_events(
    organization_id, legal_entity_id, collection_id, event_type,
    from_status, to_status, actor_id, reason, payload
  ) values (
    v_exc.organization_id, v_exc.legal_entity_id, v_exc.collection_id,
    case when p_approve then 'exception_approved' else 'exception_rejected' end,
    'requested', case when p_approve then 'approved' else 'rejected' end,
    v_uid, p_resolution, jsonb_build_object('exception_id', p_exception_id)
  );

  return jsonb_build_object('exception_id', p_exception_id, 'approved', p_approve);
end $$;

grant execute on function public.confirm_payment_collection(uuid) to authenticated;
grant execute on function public.authorize_payment_exception(uuid, boolean, text) to authenticated;


-- ==== 0078_payment_collection_folio.sql ====
-- 0078 — Folio legible y concurrente de cobros
-- ---------------------------------------------------------------------------
-- El folio se asigna en el servidor con un contador por organización/entidad/año.
-- No se usa MAX(number)+1: dos inserts concurrentes colisionarían.

create table if not exists public.payment_collection_counters (
  organization_id uuid not null,
  legal_entity_id uuid not null,
  period_year int not null,
  last_number bigint not null default 0 check (last_number >= 0),
  primary key (organization_id, legal_entity_id, period_year),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

alter table public.payment_collection_counters enable row level security;
revoke all on public.payment_collection_counters from authenticated, anon;

alter table public.payment_collections
  add column if not exists collection_number text;

create or replace function public.assign_payment_collection_number()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_year int;
  v_num bigint;
begin
  if new.collection_number is not null and btrim(new.collection_number) <> '' then
    raise exception 'El folio de cobro lo asigna el servidor.';
  end if;
  v_year := extract(year from new.collection_date)::int;
  insert into public.payment_collection_counters(
    organization_id, legal_entity_id, period_year, last_number
  ) values (new.organization_id, new.legal_entity_id, v_year, 0)
  on conflict (organization_id, legal_entity_id, period_year) do nothing;

  update public.payment_collection_counters
  set last_number = last_number + 1
  where organization_id = new.organization_id
    and legal_entity_id = new.legal_entity_id
    and period_year = v_year
  returning last_number into v_num;

  new.collection_number := 'COB-' || v_year::text || '-' || lpad(v_num::text, 6, '0');
  return new;
end $$;

drop trigger if exists trg_assign_payment_collection_number on public.payment_collections;
create trigger trg_assign_payment_collection_number
before insert on public.payment_collections
for each row execute function public.assign_payment_collection_number();

alter table public.payment_collections alter column collection_number set not null;

drop index if exists uq_payment_collections_number;
create unique index uq_payment_collections_number
  on public.payment_collections (organization_id, legal_entity_id, collection_number);

comment on column public.payment_collections.collection_number is
  'Folio legible generado por servidor; formato COB-YYYY-NNNNNN, único por entidad y año.';


-- ==== 0079_payment_complement_references.sql ====
-- 0079 — Referencia provisional del complemento de pago (Fase A)
-- ---------------------------------------------------------------------------
-- Una referencia NO es un CFDI. No escribe en `payment_complements`, no altera saldos,
-- aplicaciones ni conciliación. Sólo deja constancia del UUID capturado y su historial.

create table if not exists public.payment_complement_references (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  collection_id uuid not null,
  uuid text not null check (
    uuid ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  ),
  status text not null default 'provisional'
    check (status in ('provisional','replaced','rejected','validated')),
  note text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  replaced_by uuid,
  replaced_at timestamptz,
  replacement_reason text,
  supersedes_id uuid references public.payment_complement_references(id) on delete restrict,
  payment_complement_id uuid references public.payment_complements(id) on delete restrict,
  unique (organization_id, legal_entity_id, id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, collection_id)
    references public.payment_collections(organization_id, legal_entity_id, id) on delete cascade
);

create index if not exists idx_payment_references_collection
  on public.payment_complement_references (collection_id, created_at desc);

-- Una sola referencia provisional activa por cobro.
create unique index if not exists uq_payment_reference_active
  on public.payment_complement_references (collection_id)
  where status = 'provisional';

-- Un UUID activo no puede apuntar a dos cobros de la misma entidad.
create unique index if not exists uq_payment_reference_uuid_active
  on public.payment_complement_references (organization_id, legal_entity_id, uuid)
  where status in ('provisional','validated');

alter table public.payment_complement_references enable row level security;

grant select, insert, update on public.payment_complement_references to authenticated;
revoke delete on public.payment_complement_references from authenticated;

drop policy if exists payment_references_select_member on public.payment_complement_references;
create policy payment_references_select_member on public.payment_complement_references
  for select to authenticated using (is_org_member(organization_id));

drop policy if exists payment_references_insert_writer on public.payment_complement_references;
create policy payment_references_insert_writer on public.payment_complement_references
  for insert to authenticated
  with check (has_org_role(organization_id, array['owner','admin','accountant']));

drop policy if exists payment_references_update_writer on public.payment_complement_references;
create policy payment_references_update_writer on public.payment_complement_references
  for update to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant']))
  with check (has_org_role(organization_id, array['owner','admin','accountant']));

create or replace function public.register_payment_complement_reference(
  p_collection_id uuid,
  p_uuid text,
  p_note text default null,
  p_replacement_reason text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_col public.payment_collections%rowtype;
  v_actual public.payment_complement_references%rowtype;
  v_dup record;
  v_nuevo_id uuid;
  v_uid uuid := auth.uid();
  v_uuid text := upper(btrim(coalesce(p_uuid, '')));
begin
  if v_uid is null then raise exception 'Se requiere sesión autenticada.'; end if;
  if v_uuid !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'El UUID del complemento no tiene formato válido.';
  end if;

  select * into v_col from public.payment_collections where id = p_collection_id for update;
  if not found then raise exception 'Cobro no encontrado.'; end if;
  if not public.has_org_role(v_col.organization_id, array['owner','admin','accountant']) then
    raise exception 'Solo owner, admin o accountant pueden registrar referencias de complemento.';
  end if;
  if v_col.application_status <> 'confirmed' then
    raise exception 'El cobro debe estar confirmado para registrar una referencia.';
  end if;

  select r.*, c.collection_number into v_dup
  from public.payment_complement_references r
  join public.payment_collections c on c.id = r.collection_id
  where r.organization_id = v_col.organization_id
    and r.legal_entity_id = v_col.legal_entity_id
    and r.uuid = v_uuid
    and r.status in ('provisional','validated')
    and r.collection_id <> p_collection_id
  limit 1;
  if found then
    raise exception 'Ese UUID ya está asociado al cobro %.', v_dup.collection_number;
  end if;

  select * into v_actual
  from public.payment_complement_references
  where collection_id = p_collection_id and status = 'provisional'
  for update;

  if found then
    if upper(v_actual.uuid) = v_uuid then
      return jsonb_build_object('id', v_actual.id, 'status', 'provisional', 'idempotent', true);
    end if;
    if p_replacement_reason is null or btrim(p_replacement_reason) = '' then
      raise exception 'Sustituir una referencia provisional exige motivo.';
    end if;
    update public.payment_complement_references
    set status = 'replaced', replaced_by = v_uid, replaced_at = now(),
        replacement_reason = btrim(p_replacement_reason)
    where id = v_actual.id;
  end if;

  insert into public.payment_complement_references(
    organization_id, legal_entity_id, collection_id, uuid, status, note,
    created_by, supersedes_id, payment_complement_id
  ) values (
    v_col.organization_id, v_col.legal_entity_id, p_collection_id, v_uuid, 'provisional',
    nullif(btrim(coalesce(p_note, '')), ''), v_uid,
    case when v_actual.id is null then null else v_actual.id end,
    null
  ) returning id into v_nuevo_id;

  insert into public.payment_collection_events(
    organization_id, legal_entity_id, collection_id, event_type,
    from_status, to_status, actor_id, reason, payload
  ) values (
    v_col.organization_id, v_col.legal_entity_id, p_collection_id,
    case when v_actual.id is null then 'reference_registered' else 'reference_replaced' end,
    case when v_actual.id is null then null else 'provisional' end,
    'provisional', v_uid, p_replacement_reason,
    jsonb_build_object('reference_id', v_nuevo_id, 'uuid', v_uuid,
      'supersedes_id', case when v_actual.id is null then null else v_actual.id end)
  );

  return jsonb_build_object('id', v_nuevo_id, 'status', 'provisional', 'idempotent', false);
end $$;

grant execute on function public.register_payment_complement_reference(uuid,text,text,text) to authenticated;

comment on table public.payment_complement_references is
  'UUID capturado provisionalmente; no es un CFDI. La validación fiscal llega con el XML en Fase B.';


-- ==== 0080_payment_complement_validation.sql ====
-- 0080 — Fase B: identidad por organización, evidencia de importación y RPC atómica
-- ---------------------------------------------------------------------------
-- 1) La unicidad del UUID pasa de global a organización.
-- 2) Se añaden campos de validación/importación.
-- 3) Se crea el bucket privado de complementos.
-- 4) `register_rep_import` es la única vía de escritura, ejecutable sólo por service_role.
--
-- La migración es transaccional: los índices se reemplazan dentro de la misma transacción.
-- Antes de crear los índices se comprueba que no existan duplicados por organización.

-- 1. Comprobación de duplicados antes de cambiar restricciones -----------------
do $$
begin
  if exists (
    select 1 from public.payment_complements
    where is_current
    group by organization_id, uuid having count(*) > 1
  ) then
    raise exception 'Hay UUID duplicados por organización en payment_complements. Detén la migración y resuélvelos.';
  end if;
  if exists (
    select 1 from public.payment_complement_references
    where status in ('provisional','validated')
    group by organization_id, uuid having count(*) > 1
  ) then
    raise exception 'Hay UUID activos duplicados por organización en payment_complement_references. Detén la migración y resuélvelos.';
  end if;
end $$;

-- 2. Reemplazo de índices globales por índices por organización ---------------
drop index if exists public.uq_payment_complements_current;
drop index if exists public.uq_payment_complements_uuid_version;
drop index if exists public.uq_payment_complements_uuid_hash;
create unique index uq_payment_complements_current
  on public.payment_complements (organization_id, uuid) where is_current;
create unique index uq_payment_complements_uuid_version
  on public.payment_complements (organization_id, uuid, version);
create unique index uq_payment_complements_uuid_hash
  on public.payment_complements (organization_id, uuid, xml_hash);

drop index if exists public.uq_payment_reference_uuid_active;
create unique index uq_payment_reference_uuid_active
  on public.payment_complement_references (organization_id, uuid)
  where status in ('provisional','validated');

-- 3. Campos de validación e importación --------------------------------------
alter table public.payment_complements
  add column if not exists validation_errors jsonb not null default '[]'::jsonb,
  add column if not exists imported_by uuid,
  add column if not exists imported_at timestamptz;

alter table public.payment_exceptions
  add column if not exists payment_complement_id uuid
    references public.payment_complements(id) on delete restrict;

create index if not exists idx_payment_exceptions_complement
  on public.payment_exceptions (payment_complement_id);

-- 4. Bucket privado de complementos -----------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'payment-complements', 'payment-complements', false, 5242880,
  array['application/xml', 'text/xml']
)
on conflict (id) do update
  set public = false,
      file_size_limit = 5242880,
      allowed_mime_types = array['application/xml', 'text/xml'];

-- Sin políticas para authenticated: la Edge Function usa service_role y valida
-- pertenencia antes de escribir. La ruta no otorga autorización.


-- ==== 0081_rep_import_rpc.sql ====
-- 0081 — RPC transaccional de importación REP 2.0 (Fase B)
-- Sólo service_role. La Edge Function valida JWT/archivo y llama esta función.
-- No toca aplicaciones, saldos de facturas ni conciliación.

create or replace function public.register_rep_import(
  p_collection_id uuid,
  p_canonical jsonb,
  p_xml_path text,
  p_xml_hash text,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_col public.payment_collections%rowtype;
  v_role text;
  v_entity_rfc text;
  v_uuid text;
  v_ref public.payment_complement_references%rowtype;
  v_comp public.payment_complements%rowtype;
  v_doc jsonb;
  v_app public.payment_applications%rowtype;
  v_count int;
  v_doc_count int;
  v_distinct int;
  v_comp_id uuid;
  v_exception_id uuid;
  v_docs jsonb := coalesce(p_canonical -> 'documentos', '[]'::jsonb);
begin
  if p_actor_id is null then raise exception 'Actor requerido.'; end if;
  if coalesce(btrim(p_xml_path), '') = '' or coalesce(btrim(p_xml_hash), '') = '' then
    raise exception 'Ruta y hash del XML son obligatorios.';
  end if;
  if jsonb_typeof(p_canonical) <> 'object' then raise exception 'Payload canónico inválido.'; end if;

  select * into v_col from public.payment_collections where id = p_collection_id for update;
  if not found then raise exception 'Cobro no encontrado.'; end if;
  if v_col.application_status <> 'confirmed' then
    raise exception 'El cobro debe estar confirmado para importar el complemento.';
  end if;

  select role into v_role from public.memberships
  where organization_id = v_col.organization_id and user_id = p_actor_id and status = 'active'
  limit 1;
  if v_role is null or v_role not in ('owner','admin','accountant') then
    raise exception 'Solo owner, admin o accountant pueden importar complementos.';
  end if;

  v_uuid := upper(btrim(coalesce(p_canonical ->> 'uuid', '')));
  if v_uuid !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'UUID del complemento inválido.';
  end if;
  if upper(btrim(coalesce(p_canonical ->> 'currency', ''))) <> 'MXN' then
    raise exception 'Solo se admite MXN en el MVP.';
  end if;

  select rfc into v_entity_rfc from public.legal_entities
  where organization_id = v_col.organization_id and id = v_col.legal_entity_id;
  if upper(coalesce(p_canonical ->> 'issuer_rfc','')) <> upper(coalesce(v_entity_rfc,'')) then
    raise exception 'El RFC emisor no corresponde a la entidad legal.';
  end if;
  if upper(coalesce(p_canonical ->> 'receiver_rfc','')) <> upper(v_col.customer_rfc) then
    raise exception 'El RFC receptor no corresponde al cliente del cobro.';
  end if;

  -- Referencia provisional activa del cobro.
  select * into v_ref from public.payment_complement_references
  where collection_id = p_collection_id and status in ('provisional','validated')
  order by created_at desc limit 1 for update;

  -- Caso D: UUID distinto de la referencia provisional. Se conserva evidencia rechazada.
  if found and upper(v_ref.uuid) <> v_uuid then
    insert into public.payment_complements(
      organization_id, legal_entity_id, uuid, payment_date, payment_form, amount,
      currency, tipo_cambio, xml_storage_path, raw_data, xml_hash, version,
      is_current, status, validation_errors, payment_collection_id, imported_by, imported_at
    ) values (
      v_col.organization_id, v_col.legal_entity_id, v_uuid,
      coalesce((p_canonical ->> 'payment_date')::timestamptz, now()),
      coalesce(p_canonical ->> 'payment_form', '99'),
      coalesce((p_canonical ->> 'amount')::numeric, 0), 'MXN', 1,
      p_xml_path, p_canonical, p_xml_hash, 1, true, 'rejected',
      jsonb_build_array(jsonb_build_object('code','UUID_MISMATCH',
        'provisional_uuid', v_ref.uuid, 'xml_uuid', v_uuid)),
      p_collection_id, p_actor_id, now()
    ) returning id into v_comp_id;

    insert into public.payment_exceptions(
      organization_id, legal_entity_id, collection_id, exception_type, status,
      reason, evidence, requested_by, payment_complement_id
    ) values (
      v_col.organization_id, v_col.legal_entity_id, p_collection_id,
      'fiscal_mismatch', 'requested',
      'El UUID del XML no coincide con la referencia provisional.',
      jsonb_build_object('provisional_uuid', v_ref.uuid, 'xml_uuid', v_uuid,
        'xml_path', p_xml_path, 'xml_hash', p_xml_hash),
      p_actor_id, v_comp_id
    ) returning id into v_exception_id;

    insert into public.payment_collection_events(
      organization_id, legal_entity_id, collection_id, event_type,
      from_status, to_status, actor_id, reason, payload
    ) values (
      v_col.organization_id, v_col.legal_entity_id, p_collection_id,
      'rep_uuid_mismatch', null, 'fiscal_mismatch', p_actor_id,
      'UUID del XML distinto de la referencia provisional',
      jsonb_build_object('exception_id', v_exception_id, 'xml_uuid', v_uuid)
    );
    return jsonb_build_object('ok', false, 'status', 'exception_required',
      'exception_id', v_exception_id, 'complement_id', v_comp_id);
  end if;

  -- Caso A/B: UUID ya existe en la organización.
  select * into v_comp from public.payment_complements
  where organization_id = v_col.organization_id and uuid = v_uuid and is_current
  for update;
  if found then
    if v_comp.payment_collection_id is not null and v_comp.payment_collection_id <> p_collection_id then
      raise exception 'El UUID ya está vinculado a otro cobro.';
    end if;

    if v_comp.xml_hash = p_xml_hash then
      if found then
        update public.payment_complement_references
        set status = 'validated', payment_complement_id = v_comp.id
        where collection_id = p_collection_id and uuid = v_uuid
          and status in ('provisional','validated');
        update public.payment_collections
        set fiscal_status = 'validated', updated_at = now()
        where id = p_collection_id;
      end if;
      return jsonb_build_object('ok', true, 'status', 'idempotent',
        'complement_id', v_comp.id, 'reference_id', v_ref.id);
    end if;

    insert into public.payment_exceptions(
      organization_id, legal_entity_id, collection_id, exception_type, status,
      reason, evidence, requested_by, payment_complement_id
    ) values (
      v_col.organization_id, v_col.legal_entity_id, p_collection_id,
      'fiscal_mismatch', 'requested',
      'El UUID existe con un XML de hash distinto; no se sobrescribe.',
      jsonb_build_object('original_hash', v_comp.xml_hash, 'received_hash', p_xml_hash,
        'xml_path', p_xml_path),
      p_actor_id, v_comp.id
    ) returning id into v_exception_id;
    return jsonb_build_object('ok', false, 'status', 'exception_required',
      'exception_id', v_exception_id, 'complement_id', v_comp.id);
  end if;

  -- Caso C: UUID nuevo. Validar correspondencia completa antes de escribir.
  if (p_canonical ->> 'amount')::numeric * 100 <> v_col.amount_cents then
    raise exception 'El importe del XML no coincide con el cobro.';
  end if;
  if jsonb_typeof(v_docs) <> 'array' then raise exception 'Documentos del XML inválidos.'; end if;
  v_doc_count := jsonb_array_length(v_docs);
  select count(*) into v_count from public.payment_applications
  where collection_id = p_collection_id and status = 'confirmed';
  if v_doc_count = 0 or v_doc_count <> v_count then
    raise exception 'El XML no relaciona exactamente las facturas aplicadas.';
  end if;
  select count(distinct value ->> 'uuid') into v_distinct from jsonb_array_elements(v_docs);
  if v_distinct <> v_doc_count then raise exception 'El XML contiene documentos duplicados.'; end if;

  for v_doc in select value from jsonb_array_elements(v_docs) loop
    select a.* into v_app
    from public.payment_applications a
    join public.cfdi_documents f on f.id = a.cfdi_document_id
    where a.collection_id = p_collection_id and a.status = 'confirmed'
      and upper(f.uuid) = upper(v_doc ->> 'uuid')
    limit 1;
    if not found then raise exception 'Factura relacionada no encontrada: %', v_doc ->> 'uuid'; end if;
    if (v_doc ->> 'partiality_number')::int <> v_app.partiality_number then
      raise exception 'Parcialidad distinta para la factura %.', v_doc ->> 'uuid';
    end if;
    if round((v_doc ->> 'previous_balance')::numeric * 100) <> v_app.previous_balance_cents
       or round((v_doc ->> 'paid_amount')::numeric * 100) <> v_app.amount_cents
       or round((v_doc ->> 'remaining_balance')::numeric * 100) <> v_app.resulting_balance_cents then
      raise exception 'Saldos o importes distintos para la factura %.', v_doc ->> 'uuid';
    end if;
  end loop;

  insert into public.payment_complements(
    organization_id, legal_entity_id, uuid, payment_date, payment_form, amount,
    currency, tipo_cambio, xml_storage_path, raw_data, xml_hash, version,
    is_current, status, validation_errors, payment_collection_id, imported_by,
    imported_at, validated_at, validated_by
  ) values (
    v_col.organization_id, v_col.legal_entity_id, v_uuid,
    coalesce((p_canonical ->> 'payment_date')::timestamptz, now()),
    coalesce(p_canonical ->> 'payment_form', '99'),
    (p_canonical ->> 'amount')::numeric, 'MXN', 1, p_xml_path, p_canonical,
    p_xml_hash, 1, true, 'validated', '[]'::jsonb, p_collection_id, p_actor_id,
    now(), now(), p_actor_id
  ) returning id into v_comp_id;

  for v_doc in select value from jsonb_array_elements(v_docs) loop
    select a.* into v_app
    from public.payment_applications a
    join public.cfdi_documents f on f.id = a.cfdi_document_id
    where a.collection_id = p_collection_id and a.status = 'confirmed'
      and upper(f.uuid) = upper(v_doc ->> 'uuid')
    limit 1;
    insert into public.payment_complement_documents(
      organization_id, legal_entity_id, payment_complement_id, cfdi_document_id,
      related_cfdi_uuid, partiality_number, imp_saldo_ant, imp_pagado,
      imp_saldo_insoluto, moneda_dr, tipo_cambio_dr, equivalencia_dr,
      payment_application_id
    ) values (
      v_col.organization_id, v_col.legal_entity_id, v_comp_id, v_app.cfdi_document_id,
      upper(v_doc ->> 'uuid'), (v_doc ->> 'partiality_number')::int,
      (v_doc ->> 'previous_balance')::numeric, (v_doc ->> 'paid_amount')::numeric,
      (v_doc ->> 'remaining_balance')::numeric, 'MXN', 1, 1,
      v_app.id
    );
  end loop;

  update public.payment_complement_references
  set status = 'validated', payment_complement_id = v_comp_id
  where collection_id = p_collection_id and uuid = v_uuid
    and status in ('provisional','validated');

  update public.payment_collections
  set fiscal_status = 'validated', updated_at = now()
  where id = p_collection_id;

  insert into public.payment_collection_events(
    organization_id, legal_entity_id, collection_id, event_type,
    from_status, to_status, actor_id, reason, payload
  ) values (
    v_col.organization_id, v_col.legal_entity_id, p_collection_id,
    'rep_validated', null, 'validated', p_actor_id, 'XML REP validado estructuralmente',
    jsonb_build_object('complement_id', v_comp_id, 'xml_hash', p_xml_hash,
      'documents', v_doc_count)
  );

  return jsonb_build_object('ok', true, 'status', 'validated',
    'complement_id', v_comp_id, 'reference_id', v_ref.id, 'documents', v_doc_count);
end $$;

revoke all on function public.register_rep_import(uuid, jsonb, text, text, uuid) from public, authenticated, anon;
grant execute on function public.register_rep_import(uuid, jsonb, text, text, uuid) to service_role;

comment on function public.register_rep_import(uuid, jsonb, text, text, uuid) is
  'Fase B: única vía de escritura para importar REP. La invoca la Edge Function con service_role.';


-- ==== 0082_accounting_workspace.sql ====
-- Contabilidad electrónica: snapshots inmutables y propuestas revisables.
-- Aplicar en staging después de 0081. No realiza backfill ni modifica saldos.

alter table public.chart_of_accounts add column if not exists parent_account_id uuid references public.chart_of_accounts(id);
create table public.accounting_snapshots (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
 legal_entity_id uuid not null references public.legal_entities(id), period date not null,
 payload jsonb not null, created_by uuid not null, created_at timestamptz not null default now()
);
create table public.accounting_proposals (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
 legal_entity_id uuid not null references public.legal_entities(id), source_key text not null,
 entry_date date not null, concept text not null, lines jsonb not null,
 source_data jsonb, rule_version text, status text not null default 'draft' check(status in ('draft','posted')),
 journal_entry_id uuid references public.journal_entries(id), created_by uuid not null,
 created_at timestamptz not null default now(), approved_by uuid, approved_at timestamptz,
 unique(legal_entity_id,source_key)
);
alter table public.accounting_snapshots enable row level security;
alter table public.accounting_proposals enable row level security;
create policy accounting_snapshots_read on public.accounting_snapshots for select to authenticated
 using(public.has_org_role(organization_id,array['owner','admin','accountant']));
create policy accounting_proposals_read on public.accounting_proposals for select to authenticated
 using(public.has_org_role(organization_id,array['owner','admin','accountant']));
grant select on public.accounting_snapshots, public.accounting_proposals to authenticated;
revoke all on public.accounting_snapshots,public.accounting_proposals from authenticated,anon;
grant select on public.accounting_snapshots,public.accounting_proposals to authenticated;

create or replace function public.create_accounting_snapshot(p_entity uuid,p_period date)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_org uuid; v_payload jsonb; v_id uuid; v_end date;
begin
 select organization_id into v_org from legal_entities where id=p_entity;
 if auth.uid() is null or not coalesce(public.has_org_role(v_org,array['owner','admin','accountant']),false) then
  raise exception 'No autorizado para generar contabilidad electrónica.';
 end if;
 if p_period is null or extract(day from p_period)<>1 then raise exception 'Seleccione el primer día del período.'; end if;
 v_end := (p_period+interval '1 month')::date;
 -- Una sola sentencia: catálogo, asientos, partidas y CFDI comparten snapshot MVCC.
 select jsonb_build_object('entity',(select to_jsonb(e) from legal_entities e where e.id=p_entity),
 'period',p_period,'version','anexo24.1',
 'accounts',coalesce((select jsonb_agg(to_jsonb(c) order by c.account_code,c.id) from chart_of_accounts c where c.organization_id=v_org and c.legal_entity_id=p_entity),'[]'::jsonb),
 'entries',coalesce((select jsonb_agg(to_jsonb(j) order by j.entry_date,j.entry_type,j.entry_number,j.id) from journal_entries j where j.organization_id=v_org and j.legal_entity_id=p_entity and j.entry_date<v_end and j.status='posted'),'[]'::jsonb),
 'lines',coalesce((select jsonb_agg(to_jsonb(l)||jsonb_build_object('debit',l.debit::text,'credit',l.credit::text) order by l.journal_entry_id,l.line_number,l.id) from journal_lines l join journal_entries j on j.id=l.journal_entry_id where j.organization_id=v_org and j.legal_entity_id=p_entity and j.entry_date<v_end and j.status='posted'),'[]'::jsonb),
 'cfdis',coalesce((select jsonb_agg(to_jsonb(d)||jsonb_build_object('total_amount',d.total_amount::text) order by d.uuid,d.id) from cfdi_documents d where d.organization_id=v_org and d.legal_entity_id=p_entity and exists(select 1 from journal_lines l join journal_entries j on j.id=l.journal_entry_id where j.organization_id=v_org and j.legal_entity_id=p_entity and j.status='posted' and j.entry_date<v_end and upper(l.uuid_cfdi::text)=upper(d.uuid::text))),'[]'::jsonb)) into v_payload;
 insert into accounting_snapshots(organization_id,legal_entity_id,period,payload,created_by)
 values(v_org,p_entity,p_period,v_payload,auth.uid()) returning id into v_id;
 return jsonb_build_object('id',v_id,'payload',v_payload);
end $$;

-- Captura manual explícita: las líneas son una propuesta, nunca un asiento automático.
create or replace function public.save_accounting_proposal(p_entity uuid,p_key text,p_date date,p_concept text,p_lines jsonb)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_org uuid; v_id uuid;
begin
 select organization_id into v_org from legal_entities where id=p_entity;
 if auth.uid() is null or not coalesce(public.has_org_role(v_org,array['owner','admin','accountant']),false) then raise exception 'No autorizado.'; end if;
 if coalesce(btrim(p_key),'')='' or length(p_key)>200 or coalesce(btrim(p_concept),'')='' or p_date is null then raise exception 'Fecha, concepto y referencia son obligatorios.'; end if;
 if jsonb_typeof(p_lines)<>'array' or jsonb_array_length(p_lines)<2 then raise exception 'Se requieren al menos dos partidas.'; end if;
 insert into accounting_proposals(organization_id,legal_entity_id,source_key,entry_date,concept,lines,created_by)
 values(v_org,p_entity,'manual:'||p_key,p_date,p_concept,p_lines,auth.uid())
 on conflict(legal_entity_id,source_key) do nothing returning id into v_id;
 if v_id is null then
  select id into v_id from accounting_proposals where legal_entity_id=p_entity and source_key='manual:'||p_key and entry_date=p_date and concept=p_concept and lines=p_lines;
  if v_id is null then raise exception 'Referencia utilizada con otros datos; use otra referencia.'; end if;
 end if;
 return v_id;
end $$;

create or replace function public.approve_accounting_proposal(p_id uuid)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare v accounting_proposals%rowtype; v_period uuid; v_entry uuid; v_num bigint; l jsonb; v_n int:=0; v_debit numeric:=0; v_credit numeric:=0; v_source jsonb;
begin
 select * into v from accounting_proposals where id=p_id for update;
 if not found or auth.uid() is null or not coalesce(public.has_org_role(v.organization_id,array['owner','admin','accountant']),false) then raise exception 'No autorizado.'; end if;
 if v.status='posted' then return v.journal_entry_id; end if;
 if v.source_data is not null then
  if v.source_key like 'cfdi:%' then select to_jsonb(c) into v_source from cfdi_documents c where id=split_part(v.source_key,':',2)::uuid and organization_id=v.organization_id and legal_entity_id=v.legal_entity_id for update;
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
end $$;
revoke all on function public.create_accounting_snapshot(uuid,date), public.save_accounting_proposal(uuid,text,date,text,jsonb), public.approve_accounting_proposal(uuid) from public,anon;
grant execute on function public.create_accounting_snapshot(uuid,date), public.save_accounting_proposal(uuid,text,date,text,jsonb), public.approve_accounting_proposal(uuid) to authenticated;


-- ==== 0083_accounting_exports.sql ====

create table public.accounting_exports (
 id uuid primary key default gen_random_uuid(), snapshot_id uuid not null references public.accounting_snapshots(id),
 organization_id uuid not null references public.organizations(id), legal_entity_id uuid not null references public.legal_entities(id),
 fingerprint text not null check(fingerprint ~ '^[0-9a-f]{64}$'), manifest jsonb not null, files jsonb not null,
 created_by uuid not null, created_at timestamptz not null default now(), unique(organization_id,fingerprint)
);
alter table public.accounting_exports enable row level security;
create policy accounting_exports_read on public.accounting_exports for select to authenticated
 using(public.has_org_role(organization_id,array['owner','admin','accountant']));
grant select on public.accounting_exports to authenticated;
revoke all on public.accounting_exports from authenticated,anon;
grant select on public.accounting_exports to authenticated;
-- Sólo el backend validador con service_role registra un resultado validado.


-- ==== 0084_rep_import_retry.sql ====
-- 0084 — Endurecimiento de reintentos y concurrencia REP. Reemplaza RPC 0081.
-- RPC transaccional de importación REP 2.0 (Fase B)
-- Sólo service_role. La Edge Function valida JWT/archivo y llama esta función.
-- No toca aplicaciones, saldos de facturas ni conciliación.

create or replace function public.register_rep_import(
  p_collection_id uuid,
  p_canonical jsonb,
  p_xml_path text,
  p_xml_hash text,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_col public.payment_collections%rowtype;
  v_role text;
  v_entity_rfc text;
  v_uuid text;
  v_ref public.payment_complement_references%rowtype;
  v_comp public.payment_complements%rowtype;
  v_doc jsonb;
  v_app public.payment_applications%rowtype;
  v_count int;
  v_doc_count int;
  v_distinct int;
  v_comp_id uuid;
  v_exception_id uuid;
  v_docs jsonb := coalesce(p_canonical -> 'documentos', '[]'::jsonb);
begin
  if p_actor_id is null then raise exception 'Actor requerido.'; end if;
  if coalesce(btrim(p_xml_path), '') = '' or coalesce(btrim(p_xml_hash), '') = '' then
    raise exception 'Ruta y hash del XML son obligatorios.';
  end if;
  if jsonb_typeof(p_canonical) <> 'object' then raise exception 'Payload canónico inválido.'; end if;

  select * into v_col from public.payment_collections where id = p_collection_id for update;
  if not found then raise exception 'Cobro no encontrado.'; end if;
  if v_col.application_status <> 'confirmed' then
    raise exception 'El cobro debe estar confirmado para importar el complemento.';
  end if;

  select role into v_role from public.memberships
  where organization_id = v_col.organization_id and user_id = p_actor_id and status = 'active'
  limit 1;
  if v_role is null or v_role not in ('owner','admin','accountant') then
    raise exception 'Solo owner, admin o accountant pueden importar complementos.';
  end if;

  v_uuid := upper(btrim(coalesce(p_canonical ->> 'uuid', '')));
  if v_uuid !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'UUID del complemento inválido.';
  end if;
  if upper(btrim(coalesce(p_canonical ->> 'currency', ''))) <> 'MXN' then
    raise exception 'Solo se admite MXN en el MVP.';
  end if;

  select rfc into v_entity_rfc from public.legal_entities
  where organization_id = v_col.organization_id and id = v_col.legal_entity_id;
  if upper(coalesce(p_canonical ->> 'issuer_rfc','')) <> upper(coalesce(v_entity_rfc,'')) then
    raise exception 'El RFC emisor no corresponde a la entidad legal.';
  end if;
  if upper(coalesce(p_canonical ->> 'receiver_rfc','')) <> upper(v_col.customer_rfc) then
    raise exception 'El RFC receptor no corresponde al cliente del cobro.';
  end if;

  -- Evita carreras del mismo UUID entre dos cobros de la organización.
  perform pg_advisory_xact_lock(hashtextextended(v_col.organization_id::text || ':' || v_uuid, 0));

  -- Referencia provisional activa del cobro.
  select * into v_ref from public.payment_complement_references
  where collection_id = p_collection_id and status in ('provisional','validated')
  order by created_at desc limit 1 for update;

  if coalesce(p_canonical->>'payment_date','')='' or (p_canonical->>'payment_date')::timestamp::date <> v_col.collection_date then raise exception 'La fecha del pago no coincide con el cobro.'; end if;
  if coalesce(p_canonical->>'payment_form','') <> v_col.payment_form then raise exception 'La forma de pago no coincide con el cobro.'; end if;

  -- Caso A/B: UUID ya existe en la organización.
  select * into v_comp from public.payment_complements
  where organization_id = v_col.organization_id and uuid = v_uuid and is_current
  for update;
  if found then
    if v_comp.payment_collection_id is not null and v_comp.payment_collection_id <> p_collection_id then
      raise exception 'El UUID ya está vinculado a otro cobro.';
    end if;

    if v_comp.xml_hash = p_xml_hash then
      if v_comp.status is distinct from 'validated' or v_comp.payment_collection_id is distinct from p_collection_id then
        return jsonb_build_object('ok', false, 'status', 'exception_required', 'complement_id', v_comp.id,
          'errors',jsonb_build_array(jsonb_build_object('code','REVIEW_REQUIRED','message','El documento existente requiere revisión; no se valida por reintento.')));
      end if;
      if v_ref.id is not null and upper(v_ref.uuid) <> v_uuid then raise exception 'Referencia provisional incompatible.'; end if;
      if found then
        update public.payment_complement_references
        set status = 'validated', payment_complement_id = v_comp.id
        where collection_id = p_collection_id and uuid = v_uuid
          and status in ('provisional','validated');
        update public.payment_collections
        set fiscal_status = 'validated', updated_at = now()
        where id = p_collection_id;
      end if;
      return jsonb_build_object('ok', true, 'status', 'idempotent',
        'complement_id', v_comp.id, 'reference_id', v_ref.id);
    end if;

    select id into v_exception_id from public.payment_exceptions
    where collection_id=p_collection_id and payment_complement_id=v_comp.id and evidence->>'received_hash'=p_xml_hash order by created_at limit 1;
    if v_exception_id is not null then return jsonb_build_object('ok',false,'status','exception_required','exception_id',v_exception_id,'complement_id',v_comp.id);end if;
    insert into public.payment_exceptions(
      organization_id, legal_entity_id, collection_id, exception_type, status,
      reason, evidence, requested_by, payment_complement_id
    ) values (
      v_col.organization_id, v_col.legal_entity_id, p_collection_id,
      'fiscal_mismatch', 'requested',
      'El UUID existe con un XML de hash distinto; no se sobrescribe.',
      jsonb_build_object('original_hash', v_comp.xml_hash, 'received_hash', p_xml_hash,
        'xml_path', p_xml_path),
      p_actor_id, v_comp.id
    ) returning id into v_exception_id;
    return jsonb_build_object('ok', false, 'status', 'exception_required',
      'exception_id', v_exception_id, 'complement_id', v_comp.id);
  end if;

  -- Caso D: UUID distinto de la referencia provisional. Se conserva evidencia rechazada.
  if v_ref.id is not null and upper(v_ref.uuid) <> v_uuid then
    insert into public.payment_complements(
      organization_id, legal_entity_id, uuid, payment_date, payment_form, amount,
      currency, tipo_cambio, xml_storage_path, raw_data, xml_hash, version,
      is_current, status, validation_errors, payment_collection_id, imported_by, imported_at
    ) values (
      v_col.organization_id, v_col.legal_entity_id, v_uuid,
      coalesce((p_canonical ->> 'payment_date')::timestamptz, now()),
      coalesce(p_canonical ->> 'payment_form', '99'),
      coalesce((p_canonical ->> 'amount')::numeric, 0), 'MXN', 1,
      p_xml_path, p_canonical, p_xml_hash, 1, true, 'rejected',
      jsonb_build_array(jsonb_build_object('code','UUID_MISMATCH',
        'provisional_uuid', v_ref.uuid, 'xml_uuid', v_uuid)),
      p_collection_id, p_actor_id, now()
    ) returning id into v_comp_id;

    insert into public.payment_exceptions(
      organization_id, legal_entity_id, collection_id, exception_type, status,
      reason, evidence, requested_by, payment_complement_id
    ) values (
      v_col.organization_id, v_col.legal_entity_id, p_collection_id,
      'fiscal_mismatch', 'requested',
      'El UUID del XML no coincide con la referencia provisional.',
      jsonb_build_object('provisional_uuid', v_ref.uuid, 'xml_uuid', v_uuid,
        'xml_path', p_xml_path, 'xml_hash', p_xml_hash),
      p_actor_id, v_comp_id
    ) returning id into v_exception_id;

    insert into public.payment_collection_events(
      organization_id, legal_entity_id, collection_id, event_type,
      from_status, to_status, actor_id, reason, payload
    ) values (
      v_col.organization_id, v_col.legal_entity_id, p_collection_id,
      'rep_uuid_mismatch', null, 'fiscal_mismatch', p_actor_id,
      'UUID del XML distinto de la referencia provisional',
      jsonb_build_object('exception_id', v_exception_id, 'xml_uuid', v_uuid)
    );
    return jsonb_build_object('ok', false, 'status', 'exception_required',
      'exception_id', v_exception_id, 'complement_id', v_comp_id);
  end if;

  -- Caso C: UUID nuevo. Validar correspondencia completa antes de escribir.
  if (p_canonical ->> 'amount')::numeric * 100 <> v_col.amount_cents then
    raise exception 'El importe del XML no coincide con el cobro.';
  end if;
  if jsonb_typeof(v_docs) <> 'array' then raise exception 'Documentos del XML inválidos.'; end if;
  v_doc_count := jsonb_array_length(v_docs);
  select count(*) into v_count from public.payment_applications
  where collection_id = p_collection_id and status = 'confirmed';
  if v_doc_count = 0 or v_doc_count <> v_count then
    raise exception 'El XML no relaciona exactamente las facturas aplicadas.';
  end if;
  select count(distinct value ->> 'uuid') into v_distinct from jsonb_array_elements(v_docs);
  if v_distinct <> v_doc_count then raise exception 'El XML contiene documentos duplicados.'; end if;

  for v_doc in select value from jsonb_array_elements(v_docs) loop
    select a.* into v_app
    from public.payment_applications a
    join public.cfdi_documents f on f.id = a.cfdi_document_id
    where a.collection_id = p_collection_id and a.status = 'confirmed'
      and upper(f.uuid) = upper(v_doc ->> 'uuid')
    limit 1;
    if not found then raise exception 'Factura relacionada no encontrada: %', v_doc ->> 'uuid'; end if;
    if (v_doc ->> 'partiality_number')::int <> v_app.partiality_number then
      raise exception 'Parcialidad distinta para la factura %.', v_doc ->> 'uuid';
    end if;
    if ((v_doc ->> 'previous_balance')::numeric * 100) <> v_app.previous_balance_cents
       or ((v_doc ->> 'paid_amount')::numeric * 100) <> v_app.amount_cents
       or ((v_doc ->> 'remaining_balance')::numeric * 100) <> v_app.resulting_balance_cents then
      raise exception 'Saldos o importes distintos para la factura %.', v_doc ->> 'uuid';
    end if;
  end loop;

  insert into public.payment_complements(
    organization_id, legal_entity_id, uuid, payment_date, payment_form, amount,
    currency, tipo_cambio, xml_storage_path, raw_data, xml_hash, version,
    is_current, status, validation_errors, payment_collection_id, imported_by,
    imported_at, validated_at, validated_by
  ) values (
    v_col.organization_id, v_col.legal_entity_id, v_uuid,
    coalesce((p_canonical ->> 'payment_date')::timestamptz, now()),
    coalesce(p_canonical ->> 'payment_form', '99'),
    (p_canonical ->> 'amount')::numeric, 'MXN', 1, p_xml_path, p_canonical,
    p_xml_hash, 1, true, 'validated', '[]'::jsonb, p_collection_id, p_actor_id,
    now(), now(), p_actor_id
  ) returning id into v_comp_id;

  for v_doc in select value from jsonb_array_elements(v_docs) loop
    select a.* into v_app
    from public.payment_applications a
    join public.cfdi_documents f on f.id = a.cfdi_document_id
    where a.collection_id = p_collection_id and a.status = 'confirmed'
      and upper(f.uuid) = upper(v_doc ->> 'uuid')
    limit 1;
    insert into public.payment_complement_documents(
      organization_id, legal_entity_id, payment_complement_id, cfdi_document_id,
      related_cfdi_uuid, partiality_number, imp_saldo_ant, imp_pagado,
      imp_saldo_insoluto, moneda_dr, tipo_cambio_dr, equivalencia_dr,
      payment_application_id
    ) values (
      v_col.organization_id, v_col.legal_entity_id, v_comp_id, v_app.cfdi_document_id,
      upper(v_doc ->> 'uuid'), (v_doc ->> 'partiality_number')::int,
      (v_doc ->> 'previous_balance')::numeric, (v_doc ->> 'paid_amount')::numeric,
      (v_doc ->> 'remaining_balance')::numeric, 'MXN', 1, 1,
      v_app.id
    );
  end loop;

  update public.payment_complement_references
  set status = 'validated', payment_complement_id = v_comp_id
  where collection_id = p_collection_id and uuid = v_uuid
    and status in ('provisional','validated');

  update public.payment_collections
  set fiscal_status = 'validated', updated_at = now()
  where id = p_collection_id;

  insert into public.payment_collection_events(
    organization_id, legal_entity_id, collection_id, event_type,
    from_status, to_status, actor_id, reason, payload
  ) values (
    v_col.organization_id, v_col.legal_entity_id, p_collection_id,
    'rep_validated', null, 'validated', p_actor_id, 'XML REP validado estructuralmente',
    jsonb_build_object('complement_id', v_comp_id, 'xml_hash', p_xml_hash,
      'documents', v_doc_count)
  );

  return jsonb_build_object('ok', true, 'status', 'validated',
    'complement_id', v_comp_id, 'reference_id', v_ref.id, 'documents', v_doc_count);
end $$;

revoke all on function public.register_rep_import(uuid, jsonb, text, text, uuid) from public, authenticated, anon;
grant execute on function public.register_rep_import(uuid, jsonb, text, text, uuid) to service_role;

comment on function public.register_rep_import(uuid, jsonb, text, text, uuid) is
  'Fase B: única vía de escritura para importar REP. La invoca la Edge Function con service_role.';


-- ==== 0085_accounting_rules.sql ====

create table public.accounting_rules (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),legal_entity_id uuid not null references public.legal_entities(id),
 rule_key text not null check(rule_key in ('cfdi_issued','cfdi_received','credit_issued','credit_received','collection','bank_credit','bank_debit')),
 version int not null, lines jsonb not null, created_by uuid not null,created_at timestamptz not null default now(),unique(legal_entity_id,rule_key,version)
);
alter table public.accounting_rules enable row level security;
create policy accounting_rules_read on public.accounting_rules for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant']));
grant select on public.accounting_rules to authenticated;
revoke all on public.accounting_rules from authenticated,anon;
grant select on public.accounting_rules to authenticated;
create or replace function public.save_accounting_rule(p_entity uuid,p_key text,p_lines jsonb)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_org uuid;v_version int;v_id uuid;l jsonb;
begin
 select organization_id into v_org from legal_entities where id=p_entity;
 if auth.uid() is null or not coalesce(public.has_org_role(v_org,array['owner','admin']),false) then raise exception 'Sólo administradores pueden versionar reglas.';end if;
 if jsonb_typeof(p_lines)<>'array' or jsonb_array_length(p_lines)<2 then raise exception 'La regla requiere dos o más partidas.';end if;
 for l in select value from jsonb_array_elements(p_lines) loop
  if coalesce(l->>'side','') not in ('debit','credit') or coalesce(l->>'component','') not in ('total','subtotal','iva','ret_isr','ret_iva') then raise exception 'Componente o lado inválido.';end if;
  if not exists(select 1 from chart_of_accounts where id=(l->>'account_id')::uuid and organization_id=v_org and legal_entity_id=p_entity and is_active) then raise exception 'Cuenta inválida.';end if;
 end loop;
 perform pg_advisory_xact_lock(hashtextextended(p_entity::text||':rule:'||p_key,0));
 select coalesce(max(version),0)+1 into v_version from accounting_rules where legal_entity_id=p_entity and rule_key=p_key;
 insert into accounting_rules(organization_id,legal_entity_id,rule_key,version,lines,created_by) values(v_org,p_entity,p_key,v_version,p_lines,auth.uid()) returning id into v_id;return v_id;
end $$;

create or replace function public.propose_accounting_source(p_rule uuid,p_source uuid)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare r accounting_rules%rowtype;d jsonb;v_key text;v_rfc text;v_date date;v_uuid text;v_third text;components jsonb;l jsonb;amount numeric;v_lines jsonb:='[]';v_id uuid;v_bank uuid;
begin
 select * into r from accounting_rules where id=p_rule;
 if not found or auth.uid() is null or not coalesce(public.has_org_role(r.organization_id,array['owner','admin','accountant']),false) then raise exception 'No autorizado.';end if;
 select rfc into v_rfc from legal_entities where id=r.legal_entity_id and organization_id=r.organization_id;
 if r.rule_key in ('cfdi_issued','cfdi_received','credit_issued','credit_received') then
  select to_jsonb(c) into d from cfdi_documents c where id=p_source and organization_id=r.organization_id and legal_entity_id=r.legal_entity_id;
  if d is null then raise exception 'CFDI no disponible.';end if;
  if d->>'currency'<>'MXN' or coalesce(d->>'sat_status','') ilike '%cancel%' then raise exception 'CFDI fuera del alcance MXN o cancelado.';end if;
  if (r.rule_key like 'credit_%' and d->>'cfdi_type'<>'E') or (r.rule_key like 'cfdi_%' and d->>'cfdi_type'<>'I') then raise exception 'Tipo CFDI incompatible con la regla.';end if;
  if (r.rule_key like '%_issued' and upper(d->>'issuer_rfc')<>upper(v_rfc)) or (r.rule_key like '%_received' and upper(d->>'receiver_rfc')<>upper(v_rfc)) then raise exception 'Dirección CFDI incompatible.';end if;
  v_key:='cfdi:'||p_source::text;v_date:=(d->>'issue_date')::date;v_uuid:=d->>'uuid';v_third:=case when upper(d->>'issuer_rfc')=upper(v_rfc) then d->>'receiver_rfc' else d->>'issuer_rfc' end;
  components:=jsonb_build_object('total',d->'total_amount','subtotal',d->'subtotal_amount','iva',d->'iva_amount','ret_isr',d->'ret_isr','ret_iva',d->'ret_iva');
 elsif r.rule_key='collection' then
  select to_jsonb(c) into d from payment_collections c where id=p_source and organization_id=r.organization_id and legal_entity_id=r.legal_entity_id and application_status='confirmed' and currency='MXN';
  if d is null then raise exception 'Cobro confirmado MXN no disponible.';end if;
  v_key:='collection:'||p_source::text;v_date:=(d->>'collection_date')::date;
  components:=jsonb_build_object('total',(d->>'amount_cents')::numeric/100);
 else
  select to_jsonb(b)||jsonb_build_object('currency',a.currency) into d from bank_transactions b join bank_accounts a on a.id=b.bank_account_id and a.organization_id=b.organization_id and a.legal_entity_id=b.legal_entity_id where b.id=p_source and b.organization_id=r.organization_id and b.legal_entity_id=r.legal_entity_id;
  if d is null or d->>'currency'<>'MXN' or d->>'transaction_type'<>replace(r.rule_key,'bank_','') then raise exception 'Movimiento bancario incompatible.';end if;
  v_key:='bank:'||p_source::text;v_date:=(d->>'transaction_date')::date;
  components:=jsonb_build_object('total',abs((d->>'amount')::numeric));
 end if;
 for l in select value from jsonb_array_elements(r.lines) loop
  if components->>(l->>'component') is null then raise exception 'Falta un componente requerido por la regla; revisión manual necesaria.';end if;
  amount:=(components->>(l->>'component'))::numeric;
  if amount<0 or amount<>round(amount,2) then raise exception 'Importe fuera del alcance de precisión MXN.';end if;
  if amount>0 then v_lines:=v_lines||jsonb_build_array(jsonb_build_object('account_id',l->>'account_id','debit',case when l->>'side'='debit' then round(amount,2)::text else '0.00' end,'credit',case when l->>'side'='credit' then round(amount,2)::text else '0.00' end,'concept',r.rule_key,'uuid_cfdi',v_uuid,'rfc',v_third));end if;
 end loop;
 insert into accounting_proposals(organization_id,legal_entity_id,source_key,entry_date,concept,lines,source_data,rule_version,created_by)
 values(r.organization_id,r.legal_entity_id,v_key,v_date,(case r.rule_key when 'cfdi_issued' then 'CFDI emitido' when 'cfdi_received' then 'CFDI recibido' when 'credit_issued' then 'Nota de crédito emitida' when 'credit_received' then 'Nota de crédito recibida' when 'collection' then 'Cobro' when 'bank_credit' then 'Ingreso bancario' else 'Egreso bancario' end)||' '||coalesce(d->>'uuid',d->>'collection_number',d->>'description',''),v_lines,d,r.id::text||':'||r.version,auth.uid()) on conflict(legal_entity_id,source_key) do update set lines=excluded.lines,source_data=excluded.source_data,rule_version=excluded.rule_version,entry_date=excluded.entry_date,concept=excluded.concept where accounting_proposals.status='draft' returning id into v_id;
 if v_id is null then select id into v_id from accounting_proposals where legal_entity_id=r.legal_entity_id and source_key=v_key;end if;return v_id;
end $$;
revoke all on function public.save_accounting_rule(uuid,text,jsonb),public.propose_accounting_source(uuid,uuid) from public,anon;
grant execute on function public.save_accounting_rule(uuid,text,jsonb),public.propose_accounting_source(uuid,uuid) to authenticated;


-- ==== 0086_accounting_event_guard.sql ====

-- Un movimiento bancario sólo puede contabilizarse una vez, desde propuestas o conciliación.
create table public.accounting_event_links (
 organization_id uuid not null,legal_entity_id uuid not null,event_key text not null,
 journal_entry_id uuid not null references public.journal_entries(id),created_at timestamptz not null default now(),
 primary key(legal_entity_id,event_key)
);
alter table public.accounting_event_links enable row level security;
create policy accounting_event_read on public.accounting_event_links for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant']));
grant select on public.accounting_event_links to authenticated;
revoke all on public.accounting_event_links from authenticated,anon;
grant select on public.accounting_event_links to authenticated;
create or replace function public.guard_accounting_event()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_key text;v_bank uuid;v_source text;v_other uuid;
begin
 if new.status<>'posted' or (TG_OP='UPDATE' and old.status='posted') then return new;end if;
 select source_key into v_source from accounting_proposals where journal_entry_id=new.id;
 if v_source like 'bank:%' then v_bank:=split_part(v_source,':',2)::uuid;
 elsif v_source like 'collection:%' then
  select bank_transaction_id into v_bank from payment_collection_bank_links where collection_id=split_part(v_source,':',2)::uuid and status='active' and link_type='primary';
 elsif new.reconciliation_match_id is not null then
  select bank_transaction_id into v_bank from reconciliation_matches where id=new.reconciliation_match_id;
 end if;
 v_key:=case when v_bank is not null then 'bank:'||v_bank::text else v_source end;
 if v_key is null then return new;end if;
 perform pg_advisory_xact_lock(hashtextextended(new.legal_entity_id::text||':'||v_key,0));
 if v_bank is not null and exists(select 1 from journal_entries j join reconciliation_matches m on m.id=j.reconciliation_match_id where j.legal_entity_id=new.legal_entity_id and j.id<>new.id and j.status='posted' and m.bank_transaction_id=v_bank) then raise exception 'El movimiento ya tiene una póliza contabilizada.';end if;
 insert into accounting_event_links(organization_id,legal_entity_id,event_key,journal_entry_id) values(new.organization_id,new.legal_entity_id,v_key,new.id) on conflict do nothing;
 select journal_entry_id into v_other from accounting_event_links where legal_entity_id=new.legal_entity_id and event_key=v_key;
 if v_other<>new.id then raise exception 'El hecho ya está contabilizado; revise su póliza original.';end if;
 return new;
end $$;
create trigger trg_accounting_event before insert or update of status on public.journal_entries for each row execute function public.guard_accounting_event();
-- Si el banco se vincula después del posteo, se reclama la misma identidad financiera.
create or replace function public.guard_collection_bank_accounting() returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_entry uuid;v_other uuid;v_key text;
begin
 if new.status<>'active' or new.link_type<>'primary' then return new;end if;
 select journal_entry_id into v_entry from accounting_proposals where legal_entity_id=new.legal_entity_id and source_key='collection:'||new.collection_id::text and status='posted';
 if v_entry is null then return new;end if;
 v_key:='bank:'||new.bank_transaction_id::text;
 perform pg_advisory_xact_lock(hashtextextended(new.legal_entity_id::text||':'||v_key,0));
 if exists(select 1 from journal_entries j join reconciliation_matches m on m.id=j.reconciliation_match_id where j.legal_entity_id=new.legal_entity_id and j.status='posted' and j.id<>v_entry and m.bank_transaction_id=new.bank_transaction_id) then raise exception 'El banco ya está contabilizado en otra póliza; revisión necesaria.';end if;
 insert into accounting_event_links(organization_id,legal_entity_id,event_key,journal_entry_id) values(new.organization_id,new.legal_entity_id,v_key,v_entry) on conflict do nothing;
 select journal_entry_id into v_other from accounting_event_links where legal_entity_id=new.legal_entity_id and event_key=v_key;
 if v_other<>v_entry then raise exception 'El hecho financiero ya tiene otra póliza.';end if;return new;
end $$;
create trigger collection_bank_accounting before insert or update on public.payment_collection_bank_links for each row execute function public.guard_collection_bank_accounting();


-- ==== 0087_accounting_evidence_reversal.sql ====

create table public.accounting_receipts (
 id uuid primary key default gen_random_uuid(),export_id uuid not null references public.accounting_exports(id),
 organization_id uuid not null references public.organizations(id),legal_entity_id uuid not null references public.legal_entities(id),
 reported_status text not null check(reported_status in ('presented','accepted','rejected')),
 file_path text not null,file_hash text not null check(file_hash ~ '^[0-9a-f]{64}$'),
 note text not null,created_by uuid not null,created_at timestamptz not null default now(),unique(export_id,file_hash,reported_status)
);
alter table public.accounting_receipts enable row level security;
create policy accounting_receipts_read on public.accounting_receipts for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant']));
grant select on public.accounting_receipts to authenticated;
revoke all on public.accounting_receipts from authenticated,anon;
grant select on public.accounting_receipts to authenticated;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('accounting-evidence','accounting-evidence',false,5242880,array['application/pdf','application/xml','text/plain']) on conflict(id) do update set public=false;
create table public.accounting_reversals (
 original_entry_id uuid primary key references public.journal_entries(id),reversal_entry_id uuid not null unique references public.journal_entries(id),
 organization_id uuid not null,legal_entity_id uuid not null,reason text not null,created_by uuid not null,created_at timestamptz not null default now()
);
alter table public.accounting_reversals enable row level security;
create policy accounting_reversals_read on public.accounting_reversals for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant']));
grant select on public.accounting_reversals to authenticated;
revoke all on public.accounting_reversals from authenticated,anon;
grant select on public.accounting_reversals to authenticated;
create or replace function public.reverse_accounting_entry(p_entry uuid,p_date date,p_reason text)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare j journal_entries%rowtype;v_period uuid;v_id uuid;v_num bigint;
begin
 select * into j from journal_entries where id=p_entry for update;
 if not found or auth.uid() is null or not coalesce(public.has_org_role(j.organization_id,array['owner','admin','accountant']),false) then raise exception 'No autorizado.';end if;
 select reversal_entry_id into v_id from accounting_reversals where original_entry_id=p_entry;if found then return v_id;end if;
 if j.status<>'posted' or coalesce(length(btrim(p_reason)),0)<10 or p_date is null then raise exception 'Se requiere póliza contabilizada, fecha y motivo de al menos 10 caracteres.';end if;
 perform pg_advisory_xact_lock(hashtextextended(j.legal_entity_id::text,0));
 select id into v_period from fiscal_periods where organization_id=j.organization_id and legal_entity_id=j.legal_entity_id and fiscal_year=extract(year from p_date) and month=extract(month from p_date) and status in ('open','reopened') for update;
 if v_period is null then raise exception 'El período de reversión debe estar abierto.';end if;
 select coalesce(max(entry_number),0)+1 into v_num from journal_entries where legal_entity_id=j.legal_entity_id and entry_type='diario';
 insert into journal_entries(organization_id,legal_entity_id,fiscal_period_id,entry_number,entry_date,entry_type,sat_poliza_type,concept,status,created_by)
 values(j.organization_id,j.legal_entity_id,v_period,v_num,p_date,'diario','D','Reversión: '||left(p_reason,350),'draft',auth.uid()) returning id into v_id;
 insert into journal_lines(organization_id,legal_entity_id,journal_entry_id,account_id,line_number,concept,debit,credit,uuid_cfdi,rfc)
 select organization_id,legal_entity_id,v_id,account_id,line_number,'Reversión',credit,debit,uuid_cfdi,rfc from journal_lines where journal_entry_id=p_entry;
 update journal_entries set status='posted',posted_by=auth.uid(),posted_at=now() where id=v_id;
 insert into accounting_reversals(original_entry_id,reversal_entry_id,organization_id,legal_entity_id,reason,created_by) values(p_entry,v_id,j.organization_id,j.legal_entity_id,p_reason,auth.uid());
 -- Original posted + contrapartida posted = efecto neto cero; no se excluye el original de reportes.
 return v_id;
end $$;
revoke all on function public.reverse_accounting_entry(uuid,date,text) from public,anon;
grant execute on function public.reverse_accounting_entry(uuid,date,text) to authenticated;
create table public.accounting_activity (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,
 entity_type text not null,entity_id text not null,operation text not null,payload jsonb not null,actor_id uuid,created_at timestamptz not null default now()
);
alter table public.accounting_activity enable row level security;
create policy accounting_activity_read on public.accounting_activity for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant']));
grant select on public.accounting_activity to authenticated;
revoke all on public.accounting_activity from authenticated,anon;
grant select on public.accounting_activity to authenticated;
create or replace function public.audit_accounting_change() returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare d jsonb:=to_jsonb(new);
begin
 insert into accounting_activity(organization_id,legal_entity_id,entity_type,entity_id,operation,payload,actor_id)
 values((d->>'organization_id')::uuid,(d->>'legal_entity_id')::uuid,TG_TABLE_NAME,coalesce(d->>'id',d->>'original_entry_id'),TG_OP,jsonb_build_object('status',coalesce(d->>'status',d->>'reported_status'),'entry_id',d->>'journal_entry_id','rule_version',d->>'rule_version'),coalesce(auth.uid(),(d->>'approved_by')::uuid,(d->>'created_by')::uuid));return new;
end $$;
create trigger accounting_proposal_audit after insert or update on public.accounting_proposals for each row execute function public.audit_accounting_change();
create trigger accounting_rule_audit after insert on public.accounting_rules for each row execute function public.audit_accounting_change();
create trigger accounting_export_audit after insert on public.accounting_exports for each row execute function public.audit_accounting_change();
create trigger accounting_receipt_audit after insert on public.accounting_receipts for each row execute function public.audit_accounting_change();
create trigger accounting_reversal_audit after insert on public.accounting_reversals for each row execute function public.audit_accounting_change();
grant all on public.accounting_snapshots,public.accounting_proposals,public.accounting_rules,public.accounting_exports,public.accounting_receipts,public.accounting_reversals,public.accounting_activity,public.accounting_event_links to service_role;
create or replace function public.protect_generated_accounting_history() returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_id uuid;v_status text;
begin
 if TG_TABLE_NAME='journal_lines' then v_id:=case when TG_OP='INSERT' then new.journal_entry_id else old.journal_entry_id end;else v_id:=old.id;end if;
 select status into v_status from journal_entries where id=v_id;
 if v_status='posted' and (exists(select 1 from accounting_proposals where journal_entry_id=v_id and status='posted') or exists(select 1 from accounting_reversals where reversal_entry_id=v_id)) then
  raise exception 'Historial contable inmutable. Registre una reversión.';
 end if;
 if TG_OP='DELETE' then return old;end if;return new;
end $$;
create trigger generated_entry_immutable before update or delete on public.journal_entries for each row execute function public.protect_generated_accounting_history();
create trigger generated_line_immutable before insert or update or delete on public.journal_lines for each row execute function public.protect_generated_accounting_history();


-- ==== 0088_erp_portfolio.sql ====

create table public.customers (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id),legal_entity_id uuid not null references public.legal_entities(id),
 rfc text not null,legal_name text not null,payment_terms_days int not null default 30 check(payment_terms_days between 0 and 365),contact_email text,
 created_by uuid not null,created_at timestamptz not null default now(),unique(legal_entity_id,rfc)
);
create table public.credit_applications (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,
 credit_cfdi_id uuid not null references public.cfdi_documents(id),invoice_cfdi_id uuid not null references public.cfdi_documents(id),
 amount_cents bigint not null check(amount_cents>0),created_by uuid not null,created_at timestamptz not null default now(),unique(credit_cfdi_id,invoice_cfdi_id)
);
create table public.supplier_payments (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,
 cfdi_document_id uuid not null references public.cfdi_documents(id),amount_cents bigint not null check(amount_cents>0),scheduled_date date not null,
 status text not null default 'planned' check(status in ('planned','approved','paid','cancelled')),
 bank_transaction_id uuid references public.bank_transactions(id),risk_resolution text,approved_by uuid,approved_at timestamptz,paid_by uuid,paid_at timestamptz,
 created_by uuid not null,created_at timestamptz not null default now(),idempotency_key text not null,unique(legal_entity_id,idempotency_key)
);
alter table public.customers enable row level security;
alter table public.credit_applications enable row level security;
alter table public.supplier_payments enable row level security;
create policy customers_read on public.customers for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant','treasury','auditor','viewer']));
create policy credits_read on public.credit_applications for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant','treasury','auditor','viewer']));
create policy supplier_payments_read on public.supplier_payments for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant','treasury','auditor','viewer']));
grant select on public.customers,public.credit_applications,public.supplier_payments to authenticated;
revoke all on public.customers,public.credit_applications,public.supplier_payments from authenticated,anon;
grant select on public.customers,public.credit_applications,public.supplier_payments to authenticated;
grant all on public.customers,public.credit_applications,public.supplier_payments to service_role;
create or replace function public.save_customer(p_entity uuid,p_rfc text,p_name text,p_terms int,p_email text)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_org uuid;v_id uuid;
begin
 select organization_id into v_org from legal_entities where id=p_entity;
 if auth.uid() is null or not coalesce(public.has_org_role(v_org,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.';end if;
 if upper(btrim(p_rfc)) !~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$' or coalesce(btrim(p_name),'')='' then raise exception 'RFC y nombre requeridos.';end if;
 insert into customers(organization_id,legal_entity_id,rfc,legal_name,payment_terms_days,contact_email,created_by) values(v_org,p_entity,upper(btrim(p_rfc)),p_name,p_terms,p_email,auth.uid())
 on conflict(legal_entity_id,rfc) do update set legal_name=excluded.legal_name,payment_terms_days=excluded.payment_terms_days,contact_email=excluded.contact_email returning id into v_id;return v_id;
end $$;
create or replace function public.apply_credit_note(p_credit uuid,p_invoice uuid,p_cents bigint)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare c cfdi_documents%rowtype;f cfdi_documents%rowtype;v_used bigint;v_balance bigint;v_id uuid;
begin
 -- Mismo orden de bloqueo para cualquier aplicación de esta pareja.
 perform id from cfdi_documents where id in(p_credit,p_invoice) order by id for update;
 select * into c from cfdi_documents where id=p_credit;select * into f from cfdi_documents where id=p_invoice;
 if c.id is null or f.id is null or auth.uid() is null or not coalesce(public.has_org_role(f.organization_id,array['owner','admin','accountant']),false) then raise exception 'No autorizado.';end if;
 if c.organization_id<>f.organization_id or c.legal_entity_id<>f.legal_entity_id or c.issuer_rfc<>f.issuer_rfc or c.receiver_rfc<>f.receiver_rfc or c.currency<>'MXN' or f.currency<>'MXN' or c.cfdi_type<>'E' or f.cfdi_type<>'I' or coalesce(c.sat_status,'') ilike '%cancel%' or coalesce(f.sat_status,'') ilike '%cancel%' then raise exception 'Documentos incompatibles.';end if;
 if not exists(select 1 from cfdi_relations where source_cfdi_id=p_credit and upper(related_cfdi_uuid)=upper(f.uuid)) then raise exception 'La nota no contiene relación con esta factura.';end if;
 select id into v_id from credit_applications where credit_cfdi_id=p_credit and invoice_cfdi_id=p_invoice and amount_cents=p_cents;if found then return v_id;end if;
 if p_cents is null or p_cents<=0 or c.total_amount*100<>round(c.total_amount*100) or f.total_amount*100<>round(f.total_amount*100) then raise exception 'Importe inválido.';end if;
 select coalesce(sum(amount_cents),0) into v_used from credit_applications where credit_cfdi_id=p_credit;
 if p_cents>c.total_amount*100-v_used then raise exception 'La aplicación excede la nota.';end if;
 select f.total_amount*100-coalesce((select sum(amount_cents) from credit_applications where invoice_cfdi_id=p_invoice),0)-coalesce((select sum(amount_cents) from payment_applications where cfdi_document_id=p_invoice and status='confirmed'),0)-coalesce((select sum(amount_cents) from supplier_payments where cfdi_document_id=p_invoice and status in ('approved','paid')),0) into v_balance;
 if p_cents>v_balance then raise exception 'La aplicación excede el saldo disponible.';end if;
 insert into credit_applications(organization_id,legal_entity_id,credit_cfdi_id,invoice_cfdi_id,amount_cents,created_by) values(f.organization_id,f.legal_entity_id,p_credit,p_invoice,p_cents,auth.uid()) returning id into v_id;return v_id;
end $$;
create or replace function public.manage_supplier_payment(p_entity uuid,p_invoice uuid,p_cents bigint,p_date date,p_key text)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare f cfdi_documents%rowtype;v_rfc text;v_id uuid;
begin
 select * into f from cfdi_documents where id=p_invoice and legal_entity_id=p_entity;
 if not found or auth.uid() is null or not coalesce(public.has_org_role(f.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.';end if;
 select rfc into v_rfc from legal_entities where id=p_entity and organization_id=f.organization_id;
 if f.cfdi_type<>'I' or f.receiver_rfc<>v_rfc or f.currency<>'MXN' or coalesce(f.sat_status,'') ilike '%cancel%' or coalesce(btrim(p_key),'')='' then raise exception 'Factura o referencia inválida.';end if;
 insert into supplier_payments(organization_id,legal_entity_id,cfdi_document_id,amount_cents,scheduled_date,created_by,idempotency_key) values(f.organization_id,p_entity,p_invoice,p_cents,p_date,auth.uid(),p_key) on conflict(legal_entity_id,idempotency_key) do nothing returning id into v_id;
 if v_id is null then select id into v_id from supplier_payments where legal_entity_id=p_entity and idempotency_key=p_key and cfdi_document_id=p_invoice and amount_cents=p_cents and scheduled_date=p_date;if v_id is null then raise exception 'Referencia utilizada con otros datos.';end if;end if;return v_id;
end $$;
create or replace function public.transition_supplier_payment(p_id uuid,p_action text,p_bank uuid default null,p_reason text default null)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare p supplier_payments%rowtype;f cfdi_documents%rowtype;b bank_transactions%rowtype;v_available bigint;v_risk boolean;v_currency text;
begin
 select * into p from supplier_payments where id=p_id for update;
 if not found or auth.uid() is null or not coalesce(public.has_org_role(p.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.';end if;
 select * into f from cfdi_documents where id=p.cfdi_document_id for update;
 if p_action='cancel' and p.status in ('planned','approved') then update supplier_payments set status='cancelled' where id=p_id;return p_id;end if;
 if p_action='approve' then
  if not public.has_org_role(p.organization_id,array['owner','admin','accountant']) then raise exception 'Tesorería no autoriza pagos.';end if;
  if p.status='approved' then return p_id;end if;if p.status<>'planned' then raise exception 'Estado incompatible.';end if;
  if coalesce(f.sat_status,'') ilike '%cancel%' or f.total_amount*100<>round(f.total_amount*100) then raise exception 'Factura cancelada o importe fuera de precisión.';end if;
  select exists(select 1 from providers where organization_id=p.organization_id and legal_entity_id=p.legal_entity_id and rfc=f.issuer_rfc and (status='blocked' or is_69b or is_69b_definitive)) into v_risk;
  if v_risk and (not public.has_org_role(p.organization_id,array['owner','admin']) or coalesce(length(btrim(p_reason)),0)<20) then raise exception 'Riesgo de proveedor: requiere resolución documentada de owner/admin.';end if;
  select f.total_amount*100-coalesce((select sum(amount_cents) from credit_applications where invoice_cfdi_id=f.id),0)-coalesce((select sum(amount_cents) from supplier_payments where cfdi_document_id=f.id and id<>p_id and status in ('approved','paid')),0) into v_available;
  if p.amount_cents>v_available then raise exception 'Pago mayor al saldo disponible.';end if;
  update supplier_payments set status='approved',approved_by=auth.uid(),approved_at=now(),risk_resolution=p_reason where id=p_id;return p_id;
 elsif p_action='paid' then
  if p.status='paid' and p.bank_transaction_id=p_bank then return p_id;end if;
  if p.status<>'approved' then raise exception 'El pago requiere aprobación previa.';end if;
  if coalesce(f.sat_status,'') ilike '%cancel%' then raise exception 'La factura fue cancelada; revise la programación.';end if;
  if exists(select 1 from providers where organization_id=p.organization_id and legal_entity_id=p.legal_entity_id and rfc=f.issuer_rfc and (status='blocked' or is_69b or is_69b_definitive)) and coalesce(length(btrim(p.risk_resolution)),0)<20 then raise exception 'El riesgo del proveedor requiere una nueva aprobación documentada.';end if;
  select * into b from bank_transactions where id=p_bank and organization_id=p.organization_id and legal_entity_id=p.legal_entity_id for update;
  select currency into v_currency from bank_accounts where id=b.bank_account_id and organization_id=p.organization_id and legal_entity_id=p.legal_entity_id;
  if b.id is null or b.transaction_type<>'debit' or v_currency is distinct from 'MXN' or abs(b.amount)*100<>p.amount_cents then raise exception 'Seleccione un egreso MXN por el importe exacto del pago.';end if;
  if exists(select 1 from supplier_payments where bank_transaction_id=p_bank and status='paid') then raise exception 'Egreso bancario ya utilizado.';end if;
  update supplier_payments set status='paid',bank_transaction_id=p_bank,paid_by=auth.uid(),paid_at=now() where id=p_id;return p_id;
 end if;
 raise exception 'Transición no permitida.';
end $$;
create or replace function public.portfolio_invoices(p_entity uuid,p_direction text)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_org uuid;v_rfc text;v_data jsonb;
begin
 select organization_id,rfc into v_org,v_rfc from legal_entities where id=p_entity;
 if auth.uid() is null or not coalesce(public.has_org_role(v_org,array['owner','admin','accountant','treasury','auditor','viewer']),false) then raise exception 'No autorizado.';end if;
 if p_direction not in ('issued','received') then raise exception 'Dirección inválida.';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',f.id,'uuid',f.uuid,'rfc',case when p_direction='issued' then f.receiver_rfc else f.issuer_rfc end,'name',case when p_direction='issued' then f.receiver_name else f.issuer_name end,'date',f.issue_date,'total_cents',round(f.total_amount*100),'currency',f.currency,'precision_supported',(f.total_amount*100=round(f.total_amount*100) and abs(f.total_amount*100)<=9007199254740991),
 'due_date',f.issue_date::date+coalesce(case when p_direction='issued' then c.payment_terms_days else pv.payment_terms_days end,30),
 'applied_cents',coalesce((select sum(amount_cents) from payment_applications where cfdi_document_id=f.id and status='confirmed'),0)+coalesce((select sum(amount_cents) from credit_applications where invoice_cfdi_id=f.id),0)+coalesce((select sum(amount_cents) from supplier_payments where cfdi_document_id=f.id and status='paid'),0)) order by f.issue_date,f.id),'[]') into v_data
 from cfdi_documents f left join customers c on c.legal_entity_id=p_entity and c.rfc=f.receiver_rfc left join providers pv on pv.legal_entity_id=p_entity and pv.rfc=f.issuer_rfc
 where f.organization_id=v_org and f.legal_entity_id=p_entity and f.cfdi_type='I' and coalesce(f.sat_status,'') not ilike '%cancel%' and (case when p_direction='issued' then f.issuer_rfc=v_rfc else f.receiver_rfc=v_rfc end);
 return v_data;
end $$;
revoke all on function public.save_customer(uuid,text,text,int,text),public.apply_credit_note(uuid,uuid,bigint),public.manage_supplier_payment(uuid,uuid,bigint,date,text),public.transition_supplier_payment(uuid,text,uuid,text),public.portfolio_invoices(uuid,text) from public,anon;
grant execute on function public.save_customer(uuid,text,text,int,text),public.apply_credit_note(uuid,uuid,bigint),public.manage_supplier_payment(uuid,uuid,bigint,date,text),public.transition_supplier_payment(uuid,text,uuid,text),public.portfolio_invoices(uuid,text) to authenticated;
create trigger customer_audit after insert or update on public.customers for each row execute function public.audit_accounting_change();
create trigger credit_audit after insert on public.credit_applications for each row execute function public.audit_accounting_change();
create trigger supplier_payment_audit after insert or update on public.supplier_payments for each row execute function public.audit_accounting_change();


-- ==== 0089_collection_credit_balance.sql ====

create or replace function public.confirm_payment_collection(p_collection_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_col public.payment_collections%rowtype;
  v_app public.payment_applications%rowtype;
  v_doc_total numeric(19,4);
  v_available bigint;
  v_used bigint;
  v_sum bigint;
  v_count int;
  v_uid uuid := auth.uid();
  v_has_bank boolean;
  v_has_exception boolean;
begin
  if v_uid is null then raise exception 'Se requiere sesión autenticada.'; end if;

  select * into v_col from public.payment_collections where id = p_collection_id for update;
  if not found then raise exception 'Cobro no encontrado.'; end if;
  if not public.has_org_role(v_col.organization_id, array['owner','admin','accountant']) then
    raise exception 'Solo owner, admin o accountant pueden confirmar cobros.';
  end if;
  if v_col.application_status <> 'draft' then
    raise exception 'El cobro ya no está en borrador (estado: %).', v_col.application_status;
  end if;

  select count(*), coalesce(sum(amount_cents),0) into v_count, v_sum
  from public.payment_applications
  where collection_id = p_collection_id and status = 'draft';
  if v_count = 0 then raise exception 'El cobro no tiene aplicaciones.'; end if;
  if v_sum <> v_col.amount_cents then
    raise exception 'La suma aplicada (%) no coincide con el cobro (%).', v_sum, v_col.amount_cents;
  end if;

  select exists(
    select 1 from public.payment_collection_bank_links
    where collection_id = p_collection_id and status = 'active' and link_type = 'primary'
  ) into v_has_bank;

  select exists(
    select 1 from public.payment_exceptions
    where collection_id = p_collection_id
      and exception_type = 'bank_missing'
      and status = 'approved'
      and (expires_at is null or expires_at > now())
  ) into v_has_exception;

  if not v_has_bank and not v_has_exception then
    raise exception 'El cobro no tiene banco identificado ni excepción bank_missing aprobada.';
  end if;

  for v_app in
    select * from public.payment_applications
    where collection_id = p_collection_id and status = 'draft'
    order by cfdi_document_id
  loop
    select total_amount into v_doc_total
    from public.cfdi_documents
    where id = v_app.cfdi_document_id
      and organization_id = v_col.organization_id
      and legal_entity_id = v_col.legal_entity_id
    for update;
    if not found then raise exception 'Factura % no encontrada.', v_app.cfdi_document_id; end if;
    if v_doc_total * 100 <> round(v_doc_total * 100) then
      raise exception 'La factura % tiene precisión menor a centavos; requiere revisión.', v_app.cfdi_document_id;
    end if;

    select coalesce(sum(amount_cents),0) into v_used
    from public.payment_applications
    where cfdi_document_id = v_app.cfdi_document_id
      and status = 'confirmed'
      and collection_id <> p_collection_id;

    v_used := v_used + coalesce((select sum(amount_cents) from public.credit_applications where invoice_cfdi_id=v_app.cfdi_document_id),0);
    v_available := (v_doc_total * 100)::bigint - v_used;
    if v_app.previous_balance_cents <> v_available then
      raise exception 'Saldo anterior desactualizado para la factura %: esperado %, recibido %.',
        v_app.cfdi_document_id, v_available, v_app.previous_balance_cents;
    end if;
    if v_app.amount_cents > v_available then
      raise exception 'Sobreaplicación en la factura %: disponible %, aplicado %.',
        v_app.cfdi_document_id, v_available, v_app.amount_cents;
    end if;
    if v_app.resulting_balance_cents <> v_available - v_app.amount_cents then
      raise exception 'Saldo resultante incorrecto para la factura %.', v_app.cfdi_document_id;
    end if;
  end loop;

  update public.payment_applications
  set status = 'confirmed', confirmed_at = now(), confirmed_by = v_uid
  where collection_id = p_collection_id and status = 'draft';

  update public.payment_collections
  set application_status = 'confirmed', confirmed_at = now(), confirmed_by = v_uid, updated_at = now()
  where id = p_collection_id;

  insert into public.payment_collection_events(
    organization_id, legal_entity_id, collection_id, event_type,
    from_status, to_status, actor_id, payload
  ) values (
    v_col.organization_id, v_col.legal_entity_id, p_collection_id, 'collection_confirmed',
    'draft', 'confirmed', v_uid,
    jsonb_build_object('amount_cents', v_col.amount_cents, 'applications', v_count)
  );

  return jsonb_build_object(
    'collection_id', p_collection_id,
    'status', 'confirmed',
    'amount_cents', v_col.amount_cents,
    'applications', v_count
  );
end $$;


-- ==== 0090_account_hierarchy.sql ====

create or replace function public.guard_account_hierarchy() returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 if auth.uid() is not null and ((TG_OP='INSERT' and new.parent_account_id is not null) or (TG_OP='UPDATE' and old.parent_account_id is distinct from new.parent_account_id)) and not coalesce(public.has_org_role(new.organization_id,array['owner','admin']),false) then raise exception 'Sólo administradores pueden configurar jerarquía.';end if;
 if new.parent_account_id is not null then
  if not exists(select 1 from chart_of_accounts where id=new.parent_account_id and organization_id=new.organization_id and legal_entity_id=new.legal_entity_id) then raise exception 'La cuenta padre debe pertenecer a la misma entidad.';end if;
  perform pg_advisory_xact_lock(hashtextextended(new.legal_entity_id::text,0));
  if exists(with recursive ancestors as (select id,parent_account_id from chart_of_accounts where id=new.parent_account_id union select c.id,c.parent_account_id from chart_of_accounts c join ancestors a on c.id=a.parent_account_id) select 1 from ancestors where id=new.id) then raise exception 'La jerarquía no permite ciclos.';end if;
 end if;
 return new;
end $$;
create trigger account_hierarchy_guard before insert or update of parent_account_id on public.chart_of_accounts for each row execute function public.guard_account_hierarchy();
create or replace function public.set_account_parent(p_account uuid,p_parent uuid) returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare c chart_of_accounts%rowtype;
begin
 select * into c from chart_of_accounts where id=p_account;
 if not found or auth.uid() is null or not coalesce(public.has_org_role(c.organization_id,array['owner','admin']),false) then raise exception 'Sólo administradores pueden configurar jerarquía.';end if;
 update chart_of_accounts set parent_account_id=p_parent where id=p_account;
 insert into accounting_activity(organization_id,legal_entity_id,entity_type,entity_id,operation,payload,actor_id) values(c.organization_id,c.legal_entity_id,'chart_of_accounts',p_account::text,'parent_changed',jsonb_build_object('parent_account_id',p_parent),auth.uid());
end $$;
revoke all on function public.set_account_parent(uuid,uuid) from public,anon;grant execute on function public.set_account_parent(uuid,uuid) to authenticated;

