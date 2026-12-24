-- =============================================================================
-- KONTIA — Endurecimiento de funciones SECURITY DEFINER (Supabase SQL Editor)
-- Proyecto destino: pkrxfjuquhfchbwtiqqd
-- =============================================================================
-- Qué resuelve:
--   1. Revoca ejecución pública de `apply_master_key_rotation` y
--      `sensitive_fields_snapshot` (solo `service_role`).
--   2. Exige membresía activa de la organización dentro de
--      `verificar_aceptacion(p_id)` antes de validar/exponer datos del caso.
--   3. Restringe `approve_sat_certificate` y `reject_sat_certificate` a
--      administradores de plataforma (`public.admin_es_kontia()`) o
--      `service_role`, evitando que cualquier owner/admin de una organización
--      apruebe certificados globales para todos los clientes.
-- =============================================================================

begin;

-- 1. Rotación de llave maestra: únicamente service_role
revoke all on function public.apply_master_key_rotation(jsonb, integer, integer, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.apply_master_key_rotation(jsonb, integer, integer, text, text, uuid)
  to service_role;

-- 2. Snapshot de esquema/columnas: únicamente service_role
revoke all on function public.sensitive_fields_snapshot()
  from public, anon, authenticated;
grant execute on function public.sensitive_fields_snapshot()
  to service_role;

-- 3. Verificación de casos de aceptación: validar membresía en la organización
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
  if not found or (
    coalesce(auth.role(), '') <> 'service_role'
    and not coalesce(public.is_org_member(v.organization_id), false)
  ) then
    return jsonb_build_object('ok', false, 'errores', array['Caso no encontrado']);
  end if;

  if v.status in ('signed', 'certified') then
    if v.evidence_hash is null or length(v.evidence_hash) <> 64 then
      v_errores := array_append(v_errores, 'evidence_hash ausente o no es SHA-256 hex (64).');
    end if;
    if v.manual_worksheet_hash is null or length(v.manual_worksheet_hash) <> 64 then
      v_errores := array_append(v_errores, 'manual_worksheet_hash ausente o inválido.');
    end if;
    if v.snapshot_id is not null then
      select snapshot_hash into v_snapshot_hash
      from public.tax_calculation_snapshots
      where id = v.snapshot_id;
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

revoke all on function public.verificar_aceptacion(uuid) from public, anon;
grant execute on function public.verificar_aceptacion(uuid) to authenticated, service_role;

-- 4. Certificados SAT globales: solo administradores KONTIA o service_role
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
  if coalesce(auth.role(), '') <> 'service_role' then
    if auth.uid() is null then
      raise exception 'Se requiere sesión autenticada.';
    end if;
    if not public.admin_es_kontia() then
      raise exception 'Solo administradores de la plataforma KONTIA pueden aprobar certificados SAT globales.';
    end if;
  end if;

  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'La aprobación del certificado exige motivo.';
  end if;

  select * into v_stage
  from public.sat_certificates_staging
  where id = p_staging_id
  for update;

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
  set status = 'aprobado',
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_reason = btrim(p_reason)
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
  if coalesce(auth.role(), '') <> 'service_role' then
    if auth.uid() is null then
      raise exception 'Se requiere sesión autenticada.';
    end if;
    if not public.admin_es_kontia() then
      raise exception 'Solo administradores de la plataforma KONTIA pueden rechazar certificados SAT globales.';
    end if;
  end if;

  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'El rechazo exige motivo.';
  end if;

  select * into v_stage
  from public.sat_certificates_staging
  where id = p_staging_id
  for update;

  if not found then
    raise exception 'Certificado en staging no encontrado.';
  end if;
  if v_stage.status <> 'pendiente' then
    raise exception 'El certificado ya fue revisado.';
  end if;

  update public.sat_certificates_staging
  set status = 'rechazado',
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_reason = btrim(p_reason)
  where id = p_staging_id;

  return jsonb_build_object('no_certificado', v_stage.no_certificado, 'status', 'rechazado');
end;
$$;

revoke all on function public.approve_sat_certificate(uuid, text) from public, anon;
revoke all on function public.reject_sat_certificate(uuid, text) from public, anon;
grant execute on function public.approve_sat_certificate(uuid, text) to authenticated, service_role;
grant execute on function public.reject_sat_certificate(uuid, text) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
