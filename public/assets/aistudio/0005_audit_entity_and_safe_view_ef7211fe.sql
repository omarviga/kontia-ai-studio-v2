-- ============================================================================
-- KONTIA — Migración 0005: auditoría con entidad + vista segura de credenciales
-- ----------------------------------------------------------------------------
-- Aplicar después de 0004. Idempotente.
--
-- QUÉ ARREGLA
--
-- 1. `append_audit_event` PERDÍA `entity_type` y `entity_id`.
--    La tabla `audit_events` SÍ tiene esas columnas (se añadieron después de
--    escribir el diseño original), y la versión previa de la función las
--    recibía y las escribía. Al reescribir la función en 0002 con la firma
--    canónica perdí esos dos parámetros: la llamada de una Edge Function
--    (`p_entity_type`, `p_entity_id`) falla con "function not found", y aunque
--    no fallara, la trazabilidad de QUÉ objeto cambió se habría perdido.
--    Aquí se restauran como parámetros con DEFAULT y se insertan.
--
-- 2. `sat_credentials` era legible COMPLETA por owner/admin, incluidas
--    `ciec_encrypted` y `fiel_key_encrypted`.
--    Un `revoke select (columna)` no es fiable con PostgREST (cachea el
--    esquema). La vista `sat_credentials_safe` elimina la fuga ACCIDENTAL: si el
--    código lee de ella, no puede devolver las columnas cifradas ni por error.
--
--    ALCANCE REAL (no exagerar): la vista NO impide que un owner/admin con
--    conocimiento del esquema consulte `sat_credentials?select=ciec_encrypted`
--    directamente por PostgREST. La tabla sigue siendo legible por filas según
--    la política RLS. Eliminar esa vía exige quitar el SELECT de la tabla a
--    `authenticated` y dejar el acceso a credenciales sólo por RPC con
--    `service_role`; es un cambio mayor, pendiente de decidir.
--
-- NOTA SOBRE LA FIRMA DE append_audit_event
-- Se añaden parámetros EN MEDIO de la lista, así que cambia la identidad de la
-- función (los tipos de los argumentos 5º y 6º pasan de uuid/jsonb a text/uuid).
-- Por eso hay que eliminarla y recrearla: `create or replace` crearía una
-- SEGUNDA función y las llamadas por nombre podrían resolver a la equivocada.
-- Es seguro eliminarla: no hay políticas que dependan de ella (a diferencia de
-- `is_org_member`/`has_org_role`, que sí son referenciadas por RLS), y las
-- tablas de auditoría están vacías.
-- ============================================================================


-- ============================================================================
-- 1. append_audit_event con soporte de entidad
-- ============================================================================

drop function if exists public.append_audit_event(
  uuid, uuid, text, uuid, jsonb, text, text, text, text
);
drop function if exists public.append_audit_event(
  uuid, uuid, text, uuid, text, jsonb, text, text
);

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
    raise exception 'append_audit_event requiere sesión autenticada'
      using errcode = '42501';
  end if;

  -- El actor debe ser quien invoca: no se puede auditar en nombre de otro.
  if p_actor_id <> auth.uid() then
    raise exception 'p_actor_id (%) no coincide con la sesión (%)', p_actor_id, auth.uid()
      using errcode = '42501';
  end if;

  if not public.has_org_role(
       p_organization_id,
       array['owner','admin','accountant','treasury','auditor']
     ) then
    raise exception 'Sin membresía activa con rol autorizado para auditar en la organización %',
      p_organization_id
      using errcode = '42501';
  end if;

  -- IMPORTANTE para el llamador (Edge Function):
  -- esta función EXIGE `auth.uid()`, así que debe invocarse con el JWT del
  -- usuario, NO con service_role (que no tiene auth.uid()). La Edge Function
  -- usa el cliente de administración para el INSERT de la credencial, pero la
  -- RPC de auditoría se llama con el cliente del usuario.

  if p_previous_hash !~ '^[0-9a-f]{64}$' or p_current_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Los hashes de auditoría deben ser SHA-256 en hexadecimal minúscula (64 caracteres)'
      using errcode = '22023';
  end if;

  if p_current_hash = p_previous_hash then
    raise exception 'current_hash no puede ser igual a previous_hash'
      using errcode = '22023';
  end if;

  -- Último eslabón de la cadena (usa idx_audit_events_chain).
  select a.current_hash
    into v_expected_previous
    from public.audit_events a
   where a.organization_id = p_organization_id
     and a.legal_entity_id = p_legal_entity_id
   order by a.created_at desc, a.id desc
   limit 1;

  v_expected_previous := coalesce(
    v_expected_previous,
    '0000000000000000000000000000000000000000000000000000000000000000'
  );

  if p_previous_hash <> v_expected_previous then
    raise exception
      'Cadena de auditoría desactualizada: se esperaba previous_hash=% pero se recibió %',
      v_expected_previous, p_previous_hash
      using errcode = '40001';
  end if;

  insert into public.audit_events (
    organization_id,
    legal_entity_id,
    event_type,
    entity_type,
    entity_id,
    actor_id,
    ip_address,
    user_agent,
    previous_hash,
    current_hash,
    payload
  ) values (
    p_organization_id,
    p_legal_entity_id,
    p_event_type,
    p_entity_type,
    p_entity_id,
    p_actor_id,
    p_ip_address,
    p_user_agent,
    p_previous_hash,
    p_current_hash,
    p_payload
  )
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.append_audit_event(
  uuid, uuid, text, uuid, jsonb, text, text, text, uuid, text, text
) from public;
grant execute on function public.append_audit_event(
  uuid, uuid, text, uuid, jsonb, text, text, text, uuid, text, text
) to authenticated, anon;

-- Índice para la nueva columna de entidad (trazabilidad por objeto).
create index if not exists idx_audit_events_entity
  on public.audit_events (organization_id, entity_type, entity_id)
  where entity_id is not null;


-- ============================================================================
-- 2. Vista segura de credenciales SAT
-- ============================================================================
-- Expone sólo las columnas no sensibles. Las Edge Functions y la UI deben leer
-- de aquí, nunca de la tabla.
--
-- `security_invoker = true` hace que la vista respete las políticas RLS del
-- usuario que consulta (no las del dueño de la vista). Sin esto, la vista
-- saltaría RLS y expondría credenciales de otras organizaciones.
create or replace view public.sat_credentials_safe
with (security_invoker = true)
as
select
  id,
  organization_id,
  legal_entity_id,
  rfc,
  credential_type,
  status,
  fiel_expires_at,
  last_used_at,
  last_validated_at,
  consent_given_at,
  consent_version,
  created_by,
  created_at,
  updated_at,
  -- Sólo si la credencial está configurada, sin revelar el contenido.
  (ciec_encrypted is not null) as has_ciec,
  (fiel_key_encrypted is not null) as has_fiel_key,
  (fiel_password_encrypted is not null) as has_fiel_password
from public.sat_credentials;

comment on view public.sat_credentials_safe is
  'Vista sin columnas cifradas de sat_credentials. Úsala en Edge Functions y UI; nunca selecciones la tabla directamente.';

grant select on public.sat_credentials_safe to authenticated;


-- ============================================================================
-- 3. Verificación
-- ============================================================================
--
-- 3.1 La función tiene los 11 parámetros:
--   select p.oid::regprocedure::text as firma
--     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname='public' and p.proname='append_audit_event';
--   -- Esperado: append_audit_event(uuid,uuid,text,uuid,jsonb,text,text,text,uuid,text,text)
--
-- 3.2 La vista NO expone columnas cifradas:
--   select column_name from information_schema.columns
--    where table_schema='public' and table_name='sat_credentials_safe'
--      and column_name like '%encrypted%' or column_name like '%_iv';
--   -- Esperado: 0 filas
--
-- 3.3 La vista es security_invoker:
--   select relname, reloptions from pg_class where relname='sat_credentials_safe';
--   -- Esperado: {security_invoker=true}
