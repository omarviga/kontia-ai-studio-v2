-- =============================================================================
-- KONTIA — Parche idempotente: limpieza segura de propuestas draft (Hielo Polar)
-- Proyecto destino: pkrxfjuquhfchbwtiqqd
-- NO modifica supabase/migrations/ ni drizzle/. Seguro para re-ejecutar.
-- NO aprueba ni elimina automáticamente ningún draft existente en producción.
--
-- Corrige los 4 flujos del ciclo de vida de accounting_proposals:
--   1) Editar partidas, fecha y concepto de una propuesta draft
--      → public.update_accounting_proposal_draft(p_id, p_date, p_concept, p_lines)
--   2) Descartar/eliminar una propuesta draft con motivo obligatorio y auditoría
--      inmutable (audit_events con cadena SHA-256 + accounting_activity)
--      → public.discard_accounting_proposal_draft(p_id, p_reason)
--   3) Regenerar propuesta desde CFDI usando la clasificación/reglas actuales
--      (reemplaza líneas stale p. ej. 602.84 en vez de devolver el draft viejo)
--      → public.save_cfdi_accounting_proposal(p_entity, p_cfdi, p_date, p_concept, p_lines, p_source)
--      (mantiene la firma exacta de 6 parámetros para evitar ambigüedad PostgREST)
--   4) Bloquear aprobar cualquier draft cuyo CFDI ya tenga una póliza posteada
--      vigente (no revertida) o ya tenga otra propuesta posted del mismo CFDI
--      → public.approve_accounting_proposal(p_id)
--      (preserva íntegramente el parche fix_journal_entries_apertura.sql:
--       columnas sat_poliza_type/created_by/posted_by/posted_at y tipo 'A'/'C'/'D')
-- =============================================================================

-- 0) Garantizar columnas compatibles (idempotente, preserva fix_journal_entries_apertura.sql)
alter table if exists public.journal_entries
  add column if not exists sat_poliza_type text,
  add column if not exists created_by uuid,
  add column if not exists posted_by uuid,
  add column if not exists posted_at timestamptz;

alter table if exists public.chart_of_accounts
  add column if not exists is_active boolean not null default true;

update public.chart_of_accounts
  set is_active = true
  where is_active is null;

-- Helper interno: añade un eslabón válido a la cadena SHA-256 de audit_events
-- sin depender de extensiones externas (pg_catalog.sha256 built-in en PG 11+).
create or replace function public._append_server_audit_event(
  p_organization_id uuid,
  p_legal_entity_id uuid,
  p_event_type text,
  p_actor_id uuid,
  p_payload jsonb
) returns void
language plpgsql
security definer
set search_path = public, pg_catalog
as $function$
declare
  v_prev text;
  v_curr text;
  v_ts text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_raw text;
begin
  perform pg_advisory_xact_lock(
    hashtextextended('audit:' || p_organization_id::text || ':' || p_legal_entity_id::text, 0)
  );

  select a.current_hash
    into v_prev
    from public.audit_events a
   where a.organization_id = p_organization_id
     and a.legal_entity_id = p_legal_entity_id
   order by a.created_at desc, a.id desc
   limit 1;

  v_prev := coalesce(
    v_prev,
    '0000000000000000000000000000000000000000000000000000000000000000'
  );

  v_raw := v_prev || '|' || p_event_type || '|' || p_actor_id::text || '|' || v_ts || '|' || coalesce(p_payload::text, '{}');
  v_curr := encode(pg_catalog.sha256(convert_to(v_raw, 'UTF8')), 'hex');

  if v_curr = v_prev then
    v_curr := encode(pg_catalog.sha256(convert_to(v_raw || '|' || gen_random_uuid()::text, 'UTF8')), 'hex');
  end if;

  insert into public.audit_events (
    organization_id,
    legal_entity_id,
    event_type,
    actor_id,
    previous_hash,
    current_hash,
    payload
  ) values (
    p_organization_id,
    p_legal_entity_id,
    p_event_type,
    p_actor_id,
    v_prev,
    v_curr,
    coalesce(p_payload, '{}'::jsonb)
  );
end $function$;

revoke all on function public._append_server_audit_event(uuid, uuid, text, uuid, jsonb)
  from public, anon, authenticated;

-- Helper interno: valida estructura, cuentas activas de la entidad, centavos exactos
-- y cuadre exacto debe = haber > 0 de un arreglo jsonb de partidas.
create or replace function public._validate_proposal_lines(
  p_org uuid,
  p_entity uuid,
  p_lines jsonb
) returns numeric
language plpgsql
security definer
set search_path = public, pg_catalog
as $function$
declare
  l jsonb;
  v_debit numeric := 0;
  v_credit numeric := 0;
  v_d numeric;
  v_c numeric;
  v_acct uuid;
begin
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 2 then
    raise exception 'Se requieren al menos dos partidas.';
  end if;

  for l in select value from jsonb_array_elements(p_lines) loop
    if coalesce(l->>'account_id', '') = '' then
      raise exception 'Cada partida debe tener una cuenta contable válida.';
    end if;

    begin
      v_acct := (l->>'account_id')::uuid;
    exception when invalid_text_representation then
      raise exception 'Identificador de cuenta contable inválido.';
    end;

    if not exists (
      select 1
        from public.chart_of_accounts
       where id = v_acct
         and organization_id = p_org
         and legal_entity_id = p_entity
         and coalesce(is_active, true) = true
    ) then
      raise exception 'Cuenta inválida, inactiva o perteneciente a otra entidad.';
    end if;

    if coalesce(l->>'debit', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
       or coalesce(l->>'credit', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
    then
      raise exception 'Partida inválida: use centavos exactos (hasta 2 decimales, sin signo).';
    end if;

    v_d := (l->>'debit')::numeric;
    v_c := (l->>'credit')::numeric;

    if v_d < 0 or v_c < 0
       or round(v_d, 2) <> v_d
       or round(v_c, 2) <> v_c
       or (v_d > 0) = (v_c > 0)
    then
      raise exception 'Partida inválida: use centavos exactos y un único lado positivo.';
    end if;

    v_debit := v_debit + v_d;
    v_credit := v_credit + v_c;
  end loop;

  if v_debit <> v_credit or v_debit <= 0 then
    raise exception 'La propuesta no cuadra exactamente (debe: %, haber: %).', v_debit, v_credit;
  end if;

  return v_debit;
end $function$;

revoke all on function public._validate_proposal_lines(uuid, uuid, jsonb)
  from public, anon, authenticated;

-- Helper interno: detecta si un UUID de CFDI ya tiene una póliza posteada vigente
-- (ni original revertido ni la propia póliza de reversión). Revisa tanto
-- journal_lines.uuid_cfdi como fallback por concepto en pólizas legacy donde
-- rule_version era NULL y uuid_cfdi no se estampaba.
create or replace function public._find_active_posted_entry_for_cfdi(
  p_org uuid,
  p_entity uuid,
  p_cfdi_uuid text
) returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $function$
declare
  v_uuid text := upper(nullif(btrim(p_cfdi_uuid), ''));
  v_prefix8 text;
  v_hit uuid;
begin
  if v_uuid is null then
    return null;
  end if;

  -- 1) Coincidencia exacta en journal_lines.uuid_cfdi.
  select j.id
    into v_hit
    from public.journal_lines jl
    join public.journal_entries j
      on j.id = jl.journal_entry_id
     and j.organization_id = jl.organization_id
     and j.legal_entity_id = jl.legal_entity_id
   where j.organization_id = p_org
     and j.legal_entity_id = p_entity
     and j.status = 'posted'
     and upper(jl.uuid_cfdi::text) = v_uuid
     and not exists (
       select 1
         from public.accounting_reversals r
        where r.original_entry_id = j.id
           or r.reversal_entry_id = j.id
     )
   order by j.entry_date desc, j.entry_number desc
   limit 1;

  if v_hit is not null then
    return v_hit;
  end if;

  -- 2) Fallback para pólizas legacy con uuid_cfdi NULL cuyo concepto incluye UUID o prefijo 8-hex.
  v_prefix8 := left(v_uuid, 8);
  if v_prefix8 ~ '^[0-9A-F]{8}$' then
    select j.id
      into v_hit
      from public.journal_entries j
     where j.organization_id = p_org
       and j.legal_entity_id = p_entity
       and j.status = 'posted'
       and (
         position(v_uuid in upper(coalesce(j.concept, ''))) > 0
         or upper(coalesce(j.concept, '')) ~ ('(^|[^0-9A-F])' || v_prefix8 || '($|[^0-9A-F])')
       )
       and not exists (
         select 1
           from public.accounting_reversals r
          where r.original_entry_id = j.id
             or r.reversal_entry_id = j.id
       )
     order by j.entry_date desc, j.entry_number desc
     limit 1;
  end if;

  return v_hit;
end $function$;

revoke all on function public._find_active_posted_entry_for_cfdi(uuid, uuid, text)
  from public, anon, authenticated;

-- =============================================================================
-- 1) save_cfdi_accounting_proposal — Regenera borradores existentes en conflicto
--    Mantiene la firma exacta de 6 argumentos usada por constructorPolizaCfdi.ts.
-- =============================================================================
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
set search_path = public, pg_catalog
as $function$
declare
  v_org uuid;
  v_id uuid;
  v_cfdi_uuid text;
  v_existing public.accounting_proposals%rowtype;
  v_posted_entry uuid;
  v_total numeric;
  v_key text := 'cfdi:' || p_cfdi::text;
  v_enriched_lines jsonb;
begin
  select organization_id into v_org from public.legal_entities where id = p_entity;
  if v_org is null
     or auth.uid() is null
     or not coalesce(public.has_org_role(v_org, array['owner','admin','accountant']), false)
  then
    raise exception 'No autorizado.';
  end if;

  if p_date is null or coalesce(btrim(p_concept), '') = '' then
    raise exception 'Fecha y concepto son obligatorios.';
  end if;

  select c.uuid into v_cfdi_uuid
    from public.cfdi_documents c
   where c.id = p_cfdi
     and c.organization_id = v_org
     and c.legal_entity_id = p_entity;

  if v_cfdi_uuid is null then
    raise exception 'El CFDI no existe en esta entidad.';
  end if;

  v_cfdi_uuid := coalesce(nullif(btrim(p_source->>'uuid'), ''), v_cfdi_uuid);

  -- Bloquear si el CFDI ya tiene póliza posteada vigente (evita recrear draft duplicado).
  v_posted_entry := public._find_active_posted_entry_for_cfdi(v_org, p_entity, v_cfdi_uuid);
  if v_posted_entry is not null then
    raise exception 'Este CFDI (%) ya tiene una póliza contabilizada vigente (%). No se generó un nuevo borrador.',
      v_cfdi_uuid, v_posted_entry;
  end if;

  -- Validar cuentas activas, centavos exactos y cuadre.
  v_total := public._validate_proposal_lines(v_org, p_entity, p_lines);

  -- Estampar uuid_cfdi en cada partida para trazabilidad y bloqueo anti-duplicados.
  select coalesce(
    jsonb_agg(
      case
        when nullif(btrim(elem->>'uuid_cfdi'), '') is null
          then elem || jsonb_build_object('uuid_cfdi', upper(v_cfdi_uuid))
        else elem
      end
    ),
    '[]'::jsonb
  )
    into v_enriched_lines
    from jsonb_array_elements(p_lines) as elem;

  select * into v_existing
    from public.accounting_proposals
   where legal_entity_id = p_entity
     and source_key = v_key
   for update;

  if found and v_existing.status = 'posted' then
    raise exception 'Este CFDI ya tiene una propuesta contabilizada (%). No se puede sobrescribir; use reversión si requiere corregirla.',
      coalesce(v_existing.journal_entry_id::text, v_existing.id::text);
  end if;

  insert into public.accounting_proposals (
    organization_id, legal_entity_id, source_key, entry_date, concept,
    lines, source_data, rule_version, status, created_by
  )
  values (
    v_org, p_entity, v_key, p_date, btrim(p_concept),
    v_enriched_lines, p_source, 'cfdi.builder.2', 'draft', auth.uid()
  )
  on conflict (legal_entity_id, source_key) do update
    set entry_date = excluded.entry_date,
        concept = excluded.concept,
        lines = excluded.lines,
        source_data = excluded.source_data,
        rule_version = 'cfdi.builder.2'
  where public.accounting_proposals.status = 'draft'
  returning id into v_id;

  if v_id is null then
    raise exception 'No se pudo regenerar la propuesta para este CFDI porque ya no está en borrador.';
  end if;

  if v_existing.id is not null then
    perform public._append_server_audit_event(
      v_org,
      p_entity,
      'accounting_proposal_regenerated',
      auth.uid(),
      jsonb_build_object(
        'proposal_id', v_id,
        'source_key', v_key,
        'cfdi_uuid', upper(v_cfdi_uuid),
        'total', v_total,
        'previous_concept', v_existing.concept,
        'previous_lines', v_existing.lines,
        'new_concept', btrim(p_concept),
        'new_lines', v_enriched_lines
      )
    );
  end if;

  return v_id;
end $function$;

revoke all on function public.save_cfdi_accounting_proposal(uuid, uuid, date, text, jsonb, jsonb) from public, anon;
grant execute on function public.save_cfdi_accounting_proposal(uuid, uuid, date, text, jsonb, jsonb) to authenticated;

-- =============================================================================
-- 2) update_accounting_proposal_draft — Edición segura de fecha/concepto/partidas
-- =============================================================================
create or replace function public.update_accounting_proposal_draft(
  p_id uuid,
  p_date date,
  p_concept text,
  p_lines jsonb
) returns public.accounting_proposals
language plpgsql
security definer
set search_path = public, pg_catalog
as $function$
declare
  v public.accounting_proposals%rowtype;
  v_updated public.accounting_proposals%rowtype;
  v_total numeric;
begin
  select * into v from public.accounting_proposals where id = p_id for update;
  if not found
     or auth.uid() is null
     or not coalesce(public.has_org_role(v.organization_id, array['owner','admin','accountant']), false)
  then
    raise exception 'No autorizado.';
  end if;

  if v.status <> 'draft' or v.journal_entry_id is not null then
    raise exception 'Solo se pueden editar propuestas en estado borrador (draft) sin póliza contabilizada.';
  end if;

  if p_date is null or coalesce(btrim(p_concept), '') = '' then
    raise exception 'Fecha y concepto son obligatorios.';
  end if;

  v_total := public._validate_proposal_lines(v.organization_id, v.legal_entity_id, p_lines);

  update public.accounting_proposals
     set entry_date = p_date,
         concept = btrim(p_concept),
         lines = p_lines
   where id = p_id
   returning * into v_updated;

  perform public._append_server_audit_event(
    v.organization_id,
    v.legal_entity_id,
    'accounting_proposal_draft_edited',
    auth.uid(),
    jsonb_build_object(
      'proposal_id', v.id,
      'source_key', v.source_key,
      'total', v_total,
      'before', jsonb_build_object(
        'entry_date', v.entry_date,
        'concept', v.concept,
        'lines', v.lines
      ),
      'after', jsonb_build_object(
        'entry_date', v_updated.entry_date,
        'concept', v_updated.concept,
        'lines', v_updated.lines
      )
    )
  );

  return v_updated;
end $function$;

revoke all on function public.update_accounting_proposal_draft(uuid, date, text, jsonb) from public, anon;
grant execute on function public.update_accounting_proposal_draft(uuid, date, text, jsonb) to authenticated;

-- =============================================================================
-- 3) discard_accounting_proposal_draft — Descarte con motivo y auditoría previa
-- =============================================================================
create or replace function public.discard_accounting_proposal_draft(
  p_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $function$
declare
  v public.accounting_proposals%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  select * into v from public.accounting_proposals where id = p_id for update;
  if not found
     or auth.uid() is null
     or not coalesce(public.has_org_role(v.organization_id, array['owner','admin','accountant']), false)
  then
    raise exception 'No autorizado.';
  end if;

  if v.status <> 'draft' or v.journal_entry_id is not null then
    raise exception 'No se puede descartar una propuesta ya contabilizada. Use reversión con contrapartida.';
  end if;

  if length(v_reason) < 5 then
    raise exception 'Indica un motivo de descarte (mínimo 5 caracteres) para la auditoría.';
  end if;

  perform public._append_server_audit_event(
    v.organization_id,
    v.legal_entity_id,
    'accounting_proposal_draft_discarded',
    auth.uid(),
    jsonb_build_object(
      'proposal_id', v.id,
      'source_key', v.source_key,
      'entry_date', v.entry_date,
      'concept', v.concept,
      'lines', v.lines,
      'source_data', v.source_data,
      'rule_version', v.rule_version,
      'reason', v_reason
    )
  );

  insert into public.accounting_activity (
    organization_id, legal_entity_id, entity_type, entity_id,
    operation, payload, actor_id
  ) values (
    v.organization_id, v.legal_entity_id, 'accounting_proposals', v.id::text,
    'DELETE_DRAFT',
    jsonb_build_object(
      'source_key', v.source_key,
      'concept', v.concept,
      'reason', v_reason,
      'lines_count', case when jsonb_typeof(v.lines) = 'array' then jsonb_array_length(v.lines) else 0 end
    ),
    auth.uid()
  );

  begin
    delete from public.accounting_proposals where id = p_id and status = 'draft';
  exception when foreign_key_violation then
    raise exception 'Este borrador está referenciado por otro proceso (p. ej. reclasificación IVA PUE) y no puede eliminarse directamente.';
  end;

  return jsonb_build_object(
    'discarded', true,
    'proposal_id', v.id,
    'source_key', v.source_key,
    'reason', v_reason
  );
end $function$;

revoke all on function public.discard_accounting_proposal_draft(uuid, text) from public, anon;
grant execute on function public.discard_accounting_proposal_draft(uuid, text) to authenticated;

-- =============================================================================
-- 4) approve_accounting_proposal — Preserva apertura 'A'/'C'/'D' + bloquea CFDI
--    ya contabilizado (en otro proposal posted o en journal_lines.uuid_cfdi).
-- =============================================================================
create or replace function public.approve_accounting_proposal(p_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  v public.accounting_proposals%rowtype;
  v_period uuid;
  v_entry uuid;
  v_num bigint;
  l jsonb;
  v_n int := 0;
  v_total numeric;
  v_source jsonb;
  v_old jsonb;
  v_sat_type text;
  v_cfdi_uuid text;
  v_posted_entry uuid;
  v_other_posted uuid;
  v_line_uuid text;
  v_line_rfc text;
begin
  select * into v from public.accounting_proposals where id = p_id for update;
  if not found
     or auth.uid() is null
     or not coalesce(public.has_org_role(v.organization_id, array['owner','admin','accountant']), false)
  then
    raise exception 'No autorizado.';
  end if;

  -- Idempotencia para esta misma fila.
  if v.status = 'posted' then
    return v.journal_entry_id;
  end if;

  -- Bloqueo 1: otra propuesta ya posted con el mismo source_key.
  select id into v_other_posted
    from public.accounting_proposals
   where organization_id = v.organization_id
     and legal_entity_id = v.legal_entity_id
     and source_key = v.source_key
     and id <> v.id
     and status = 'posted'
   limit 1;

  if v_other_posted is not null then
    raise exception 'Ya existe una propuesta contabilizada (%) para la misma fuente (%). Descarta este borrador para evitar duplicar pólizas.',
      v_other_posted, v.source_key;
  end if;

  -- Bloqueo 2: detectar si el CFDI asociado (source_key, source_data o líneas)
  -- ya tiene una póliza posteada vigente en journal_entries / journal_lines.
  if v.source_key like 'cfdi:%' then
    select c.uuid into v_cfdi_uuid
      from public.cfdi_documents c
     where c.id = split_part(v.source_key, ':', 2)::uuid
       and c.organization_id = v.organization_id
       and c.legal_entity_id = v.legal_entity_id;
  end if;

  v_cfdi_uuid := coalesce(nullif(btrim(v_cfdi_uuid), ''), nullif(btrim(v.source_data->>'uuid'), ''));

  if v_cfdi_uuid is not null then
    select id into v_other_posted
      from public.accounting_proposals ap
     where ap.organization_id = v.organization_id
       and ap.legal_entity_id = v.legal_entity_id
       and ap.id <> v.id
       and ap.status = 'posted'
       and upper(coalesce(ap.source_data->>'uuid', '')) = upper(v_cfdi_uuid)
       and not exists (
         select 1
           from public.accounting_reversals r
          where r.original_entry_id = ap.journal_entry_id
       )
     limit 1;
    if v_other_posted is not null then
      raise exception 'Ya existe otra propuesta contabilizada (%) para el CFDI %. Descarta este borrador para evitar duplicar pólizas.',
        v_other_posted, upper(v_cfdi_uuid);
    end if;

    v_posted_entry := public._find_active_posted_entry_for_cfdi(v.organization_id, v.legal_entity_id, v_cfdi_uuid);
    if v_posted_entry is not null then
      raise exception 'El CFDI % ya tiene una póliza contabilizada vigente (%). Descarta este borrador para evitar duplicar.',
        upper(v_cfdi_uuid), v_posted_entry;
    end if;
  end if;

  -- También revisar si alguna partida manual trae uuid_cfdi ya contabilizado.
  for l in select value from jsonb_array_elements(v.lines) loop
    v_line_uuid := nullif(btrim(l->>'uuid_cfdi'), '');
    if v_line_uuid is not null then
      v_posted_entry := public._find_active_posted_entry_for_cfdi(v.organization_id, v.legal_entity_id, v_line_uuid);
      if v_posted_entry is not null then
        raise exception 'El CFDI % ya tiene una póliza contabilizada vigente (%). Descarta este borrador para evitar duplicar.',
          upper(v_line_uuid), v_posted_entry;
      end if;
    end if;
  end loop;

  -- Guard de integridad de la fuente (source_data).
  if v.source_data is not null then
    if v.source_key like 'cfdi:%' then
      select
        jsonb_build_object(
          'uuid', c.uuid,
          'subtotal', round(c.subtotal_amount, 2),
          'iva', round(c.iva_amount, 2),
          'ieps', round(coalesce(c.ieps_amount, 0), 2),
          'total', round(c.total_amount, 2),
          'ret_isr', round(c.ret_isr, 2),
          'ret_iva', round(c.ret_iva, 2),
          'impuestos_locales_trasladados', round(coalesce(c.impuestos_locales_trasladados, 0), 2),
          'impuestos_locales_retenidos', round(coalesce(c.impuestos_locales_retenidos, 0), 2),
          'metodo_pago', c.payment_method
        ),
        jsonb_build_object(
          'uuid', c.uuid,
          'subtotal', round(c.subtotal_amount, 2),
          'iva', round(c.iva_amount, 2),
          'total', round(c.total_amount, 2),
          'ret_isr', round(c.ret_isr, 2),
          'ret_iva', round(c.ret_iva, 2),
          'metodo_pago', c.payment_method
        )
      into v_source, v_old
      from public.cfdi_documents c
      where id = split_part(v.source_key, ':', 2)::uuid
        and organization_id = v.organization_id
        and legal_entity_id = v.legal_entity_id
      for update;
    elsif v.source_key like 'collection:%' then
      select to_jsonb(c) into v_source
      from public.payment_collections c
      where id = split_part(v.source_key, ':', 2)::uuid
        and organization_id = v.organization_id
        and legal_entity_id = v.legal_entity_id
      for update;
    elsif v.source_key like 'bank:%' then
      select to_jsonb(c) || jsonb_build_object('currency', a.currency) into v_source
      from public.bank_transactions c
      join public.bank_accounts a
        on a.id = c.bank_account_id
       and a.organization_id = c.organization_id
       and a.legal_entity_id = c.legal_entity_id
      where c.id = split_part(v.source_key, ':', 2)::uuid
        and c.organization_id = v.organization_id
        and c.legal_entity_id = v.legal_entity_id
      for update of c;
    end if;

    if v_source is distinct from v.source_data
       and coalesce(v_old, 'null'::jsonb) is distinct from v.source_data
    then
      raise exception 'La fuente cambió. Regenere la propuesta y revise las partidas.';
    end if;
  end if;

  -- Serializar numeración por entidad y coordinar aprobación con el cierre del período.
  perform pg_advisory_xact_lock(hashtextextended(v.legal_entity_id::text, 0));

  select id into v_period
  from public.fiscal_periods
  where organization_id = v.organization_id
    and legal_entity_id = v.legal_entity_id
    and fiscal_year = extract(year from v.entry_date)
    and month = extract(month from v.entry_date)
    and status in ('open', 'reopened')
  for update;

  if v_period is null then
    raise exception 'No existe un período abierto para la fecha %. Crea o abre el período fiscal antes de aprobar.', v.entry_date;
  end if;

  v_total := public._validate_proposal_lines(v.organization_id, v.legal_entity_id, v.lines);

  -- Preserva tipo SAT correcto para aperturas ('A') y cierres ('C').
  v_sat_type := case
    when v.concept ~* '(p[oó]liza de apertura|saldos iniciales|apertura)' then 'A'
    when v.concept ~* '(p[oó]liza de cierre|asiento de cierre|cierre del ejercicio)' then 'C'
    else 'D'
  end;

  select coalesce(max(entry_number), 0) + 1 into v_num
  from public.journal_entries
  where legal_entity_id = v.legal_entity_id
    and entry_type = 'diario';

  insert into public.journal_entries (
    organization_id, legal_entity_id, fiscal_period_id,
    entry_number, entry_date, entry_type, sat_poliza_type,
    concept, status, created_by
  )
  values (
    v.organization_id, v.legal_entity_id, v_period,
    v_num, v.entry_date, 'diario', v_sat_type,
    v.concept, 'draft', auth.uid()
  )
  returning id into v_entry;

  for l in select value from jsonb_array_elements(v.lines) loop
    v_n := v_n + 1;
    -- Estampar uuid_cfdi y rfc siempre que estén presentes (aunque rule_version sea NULL).
    v_line_uuid := coalesce(
      nullif(btrim(l->>'uuid_cfdi'), ''),
      case when v.source_key like 'cfdi:%' then nullif(upper(v_cfdi_uuid), '') else null end
    );
    v_line_rfc := nullif(btrim(l->>'rfc'), '');

    insert into public.journal_lines (
      organization_id, legal_entity_id, journal_entry_id,
      account_id, line_number, concept, debit, credit, uuid_cfdi, rfc
    )
    values (
      v.organization_id, v.legal_entity_id, v_entry,
      (l->>'account_id')::uuid, v_n,
      coalesce(nullif(l->>'concept', ''), v.concept),
      (l->>'debit')::numeric, (l->>'credit')::numeric,
      v_line_uuid,
      case when v.rule_version is not null or v.source_key like 'cfdi:%' then v_line_rfc else null end
    );
  end loop;

  update public.accounting_proposals set journal_entry_id = v_entry where id = p_id;
  update public.journal_entries
    set status = 'posted', posted_by = auth.uid(), posted_at = now()
    where id = v_entry;
  update public.accounting_proposals
    set status = 'posted', journal_entry_id = v_entry, approved_by = auth.uid(), approved_at = now()
    where id = p_id;

  return v_entry;
end $function$;

notify pgrst, 'reload schema';

-- =============================================================================
-- 5) CONSULTAS DE DIAGNÓSTICO (SOLO LECTURA — NO MODIFICAN NI APRUEBAN DATOS)
-- Ejecutar en SQL Editor de pkrxfjuquhfchbwtiqqd para ubicar drafts stale
-- (602.84 / IVA manual equivocado) y comprobar si su CFDI ya está posteado:
--
--   select
--     p.id,
--     p.entry_date,
--     p.status,
--     p.source_key,
--     p.concept,
--     p.source_data->>'uuid' as cfdi_uuid,
--     exists (
--       select 1
--       from public.journal_lines jl
--       join public.journal_entries je on je.id = jl.journal_entry_id
--       where je.legal_entity_id = p.legal_entity_id
--         and je.status = 'posted'
--         and upper(jl.uuid_cfdi::text) = upper(p.source_data->>'uuid')
--         and not exists (
--           select 1 from public.accounting_reversals r
--           where r.original_entry_id = je.id or r.reversal_entry_id = je.id
--         )
--     ) as cfdi_ya_posteado,
--     exists (
--       select 1
--       from jsonb_array_elements(p.lines) l
--       join public.chart_of_accounts ca on ca.id = (l->>'account_id')::uuid
--       where ca.account_code like '602.84%' or ca.account_code like '60284%'
--     ) as contiene_602_84
--   from public.accounting_proposals p
--   where p.status = 'draft'
--   order by p.created_at desc;
--
--   -- Diagnóstico específico para AC224264 (clasificación 601.51 vs cuenta_id stale 602.84):
--   select d.id, d.uuid, d.classification_status, d.classification_sat_group,
--          d.classified_at, c.numero, c.clave_prodserv, c.cuenta_id, c.cuenta_origen,
--          ca.account_code, ca.sat_grouping_code
--   from public.cfdi_documents d
--   left join public.cfdi_conceptos c on c.cfdi_document_id = d.id
--   left join public.chart_of_accounts ca on ca.id = c.cuenta_id
--   where upper(d.uuid) like 'AC224264%';
-- =============================================================================
