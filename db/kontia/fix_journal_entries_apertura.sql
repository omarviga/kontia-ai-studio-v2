-- =============================================================================
-- KONTIA — Parche idempotente: columnas faltantes en journal_entries para
-- aprobar propuestas manuales (apertura Hielo Polar al 01/11/2026) y posteo SAT.
-- Proyecto destino: pkrxfjuquhfchbwtiqqd
-- NO modifica supabase/migrations/ ni drizzle/. Seguro para re-ejecutar.
--
-- Problema real en producción:
--   db/kontia/batch_01.sql:310-329 creó public.journal_entries SIN:
--     · created_by
--     · posted_by
--     · sat_poliza_type
--   Mientras que public.approve_accounting_proposal (batch_07.sql:1650-1658)
--   inserta created_by y sat_poliza_type y actualiza posted_by.
--
-- Este parche:
--   1) Agrega las columnas faltantes de forma idempotente (preserva RLS).
--   2) Rellena sat_poliza_type en pólizas existentes que estén en NULL.
--   3) Actualiza public.approve_accounting_proposal preservando todas las
--      validaciones (roles, idempotencia, período abierto, cuentas activas,
--      cuadre exacto en centavos y lock de concurrencia) e infiriendo
--      sat_poliza_type = 'A' cuando el concepto es apertura / saldos iniciales.
--   4) Recarga el schema cache de PostgREST.
-- =============================================================================

-- 1) Columnas faltantes en public.journal_entries (sin romper datos existentes)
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

-- 2) Backfill de sat_poliza_type solo donde esté vacío
update public.journal_entries
set sat_poliza_type = case
  when entry_type = 'ingreso' then 'I'
  when entry_type = 'egreso' then 'E'
  when concept ~* '(p[oó]liza de apertura|saldos iniciales)' then 'A'
  when concept ~* '(p[oó]liza de cierre|asiento de cierre|cierre del ejercicio)' then 'C'
  else 'D'
end
where sat_poliza_type is null or btrim(sat_poliza_type) = '';

-- Índice útil para consultas de apertura / cierre / Anexo 24 (idempotente)
create index if not exists idx_journal_entries_entity_sat_type
  on public.journal_entries (organization_id, legal_entity_id, sat_poliza_type, entry_date);

-- 3) public.approve_accounting_proposal idempotente con sat_poliza_type real
create or replace function public.approve_accounting_proposal(p_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  v accounting_proposals%rowtype;
  v_period uuid;
  v_entry uuid;
  v_num bigint;
  l jsonb;
  v_n int := 0;
  v_debit numeric := 0;
  v_credit numeric := 0;
  v_source jsonb;
  v_old jsonb;
  v_sat_type text;
begin
  select * into v from accounting_proposals where id = p_id for update;
  if not found
     or auth.uid() is null
     or not coalesce(public.has_org_role(v.organization_id, array['owner','admin','accountant']), false)
  then
    raise exception 'No autorizado.';
  end if;

  -- Idempotencia: si ya está posteada, devuelve el asiento existente sin duplicar.
  if v.status = 'posted' then
    return v.journal_entry_id;
  end if;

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
      from cfdi_documents c
      where id = split_part(v.source_key, ':', 2)::uuid
        and organization_id = v.organization_id
        and legal_entity_id = v.legal_entity_id
      for update;
    elsif v.source_key like 'collection:%' then
      select to_jsonb(c) into v_source
      from payment_collections c
      where id = split_part(v.source_key, ':', 2)::uuid
        and organization_id = v.organization_id
        and legal_entity_id = v.legal_entity_id
      for update;
    elsif v.source_key like 'bank:%' then
      select to_jsonb(c) || jsonb_build_object('currency', a.currency) into v_source
      from bank_transactions c
      join bank_accounts a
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
  from fiscal_periods
  where organization_id = v.organization_id
    and legal_entity_id = v.legal_entity_id
    and fiscal_year = extract(year from v.entry_date)
    and month = extract(month from v.entry_date)
    and status in ('open', 'reopened')
  for update;

  if v_period is null then
    raise exception 'No existe un período abierto para la fecha %. Crea o abre el período fiscal antes de aprobar.', v.entry_date;
  end if;

  for l in select value from jsonb_array_elements(v.lines) loop
    if not exists (
      select 1
      from chart_of_accounts
      where id = (l->>'account_id')::uuid
        and organization_id = v.organization_id
        and legal_entity_id = v.legal_entity_id
        and coalesce(is_active, true) = true
    ) then
      raise exception 'Cuenta inválida o de otra entidad.';
    end if;

    if coalesce(l->>'debit', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
       or coalesce(l->>'credit', '') !~ '^[0-9]+([.][0-9]{1,2})?$'
       or (l->>'debit')::numeric < 0
       or (l->>'credit')::numeric < 0
       or round((l->>'debit')::numeric, 2) <> (l->>'debit')::numeric
       or round((l->>'credit')::numeric, 2) <> (l->>'credit')::numeric
       or ((l->>'debit')::numeric > 0) = ((l->>'credit')::numeric > 0)
    then
      raise exception 'Partida inválida: use centavos exactos y un único lado positivo.';
    end if;

    v_debit := v_debit + (l->>'debit')::numeric;
    v_credit := v_credit + (l->>'credit')::numeric;
  end loop;

  if v_debit <> v_credit or v_debit <= 0 then
    raise exception 'La propuesta no cuadra exactamente.';
  end if;

  -- Preserva el tipo SAT correcto para aperturas ('A') y cierres ('C').
  v_sat_type := case
    when v.concept ~* '(p[oó]liza de apertura|saldos iniciales|apertura)' then 'A'
    when v.concept ~* '(p[oó]liza de cierre|asiento de cierre|cierre del ejercicio)' then 'C'
    else 'D'
  end;

  select coalesce(max(entry_number), 0) + 1 into v_num
  from journal_entries
  where legal_entity_id = v.legal_entity_id
    and entry_type = 'diario';

  insert into journal_entries (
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
    insert into journal_lines (
      organization_id, legal_entity_id, journal_entry_id,
      account_id, line_number, concept, debit, credit, uuid_cfdi, rfc
    )
    values (
      v.organization_id, v.legal_entity_id, v_entry,
      (l->>'account_id')::uuid, v_n,
      coalesce(nullif(l->>'concept', ''), v.concept),
      (l->>'debit')::numeric, (l->>'credit')::numeric,
      case when v.rule_version is not null then nullif(l->>'uuid_cfdi', '') else null end,
      case when v.rule_version is not null then l->>'rfc' else null end
    );
  end loop;

  update accounting_proposals set journal_entry_id = v_entry where id = p_id;
  update journal_entries
    set status = 'posted', posted_by = auth.uid(), posted_at = now()
    where id = v_entry;
  update accounting_proposals
    set status = 'posted', journal_entry_id = v_entry, approved_by = auth.uid(), approved_at = now()
    where id = p_id;

  return v_entry;
end $function$;

notify pgrst, 'reload schema';

-- =============================================================================
-- 4) VERIFICACIÓN Y REINTENTO (sin duplicar captura)
-- Después de ejecutar este script:
--   a) Localiza el draft cuadrado de apertura de Hielo Polar al 2026-11-01:
--      select id, entry_date, status, concept, journal_entry_id
--      from public.accounting_proposals
--      where entry_date = '2026-11-01' and status = 'draft'
--      order by created_at desc;
--   b) Aprueba ese mismo draft desde la UI (/contabilidad/electronica →
--      «Revisar partidas» → «Aprobar y contabilizar estas partidas»), o vía RPC
--      como usuario autenticado owner/admin/accountant:
--      select public.approve_accounting_proposal('<PROPOSAL_ID>'::uuid);
--   c) Verifica el asiento posteado y que sea sat_poliza_type = 'A':
--      select id, entry_number, entry_date, entry_type, sat_poliza_type, status,
--             created_by, posted_by, posted_at
--      from public.journal_entries
--      where entry_date = '2026-11-01'
--      order by created_at desc;
-- =============================================================================
