-- =============================================================================
-- KONTIA — Parche idempotente de auditoría Hielo Polar (fuente única CxC/CxP/Bancos/REP)
-- Proyecto destino: pkrxfjuquhfchbwtiqqd
-- NO modifica supabase/migrations/ ni drizzle/.
-- Seguro para re-ejecutar. Mantiene RLS y privilegios existentes.
-- =============================================================================

-- 1) Guard idempotente para columnas de caja chica en supplier_payments (CxP)
alter table if exists public.supplier_payments
  add column if not exists settlement_method text not null default 'transfer',
  add column if not exists payment_date date,
  add column if not exists cash_reference text,
  add column if not exists cash_box_id uuid;

-- 2) Fuente única para dashboard_pulse_periodo:
--    - Bancos: usa current_balance; si una cuenta activa tiene current_balance = 0
--      pero existen bank_transactions, deriva su saldo desde el último balance_after
--      o initial_balance + SUM(credit - debit). Expone bancos.saldo_fuente.
--    - CxC / CxP: alineado con public.portfolio_invoices (cfdi_type = 'I', no cancelados,
--      descontando payment_applications confirmadas, credit_applications y supplier_payments paid).
--      Conserva ppd_sin_pago como métrica informativa secundaria.
--    - Ventas / Compras: usa coalesce(sat_status,'') not ilike '%cancel%' (inmune a mayúsculas).
--    - REP pendientes: compara UUID en mayúsculas y considera payment_complements vigentes.
create or replace function public.dashboard_pulse_periodo(
  p_organization_id uuid,
  p_legal_entity_id uuid,
  p_periodo text default null
) returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_rfc text;
  v_saldo_bancos numeric := 0;
  v_saldo_reportado numeric := 0;
  v_saldo_movs_fallback boolean := false;
  v_cuentas integer := 0;
  v_movs_pendientes integer := 0;
  v_movs_total integer := 0;
  v_cxc_count integer := 0;
  v_cxc_total numeric := 0;
  v_cxc_vencidas integer := 0;
  v_cxc_vencido_total numeric := 0;
  v_cxp_count integer := 0;
  v_cxp_total numeric := 0;
  v_ppd_cxc_count integer := 0;
  v_ppd_cxc_total numeric := 0;
  v_rep_pendientes integer := 0;
  v_rep_sueltos integer := 0;
  v_periodo text;
  v_periodo_anterior text;
  v_ventas numeric := 0;
  v_ventas_anterior numeric := 0;
  v_compras_anterior numeric := 0;
  v_resultado_anterior numeric := 0;
  v_compras numeric := 0;
  v_resultado numeric := 0;
  v_alertas jsonb := '[]'::jsonb;
  v_eventos jsonb := '[]'::jsonb;
  v_serie jsonb := '[]'::jsonb;
  v_obligacion record;
begin
  select le.rfc into v_rfc
  from public.legal_entities le
  where le.id = p_legal_entity_id
    and le.organization_id = p_organization_id;

  -- Bancos con fallback a movimientos cuando current_balance está en 0 pero hay transacciones.
  with cuentas_saldo as (
    select
      ba.id,
      coalesce(ba.current_balance, 0) as saldo_reportado,
      (
        select count(*)::integer
        from public.bank_transactions bt
        where bt.bank_account_id = ba.id
          and bt.organization_id = p_organization_id
          and bt.legal_entity_id = p_legal_entity_id
      ) as num_movs,
      (
        select bt.balance_after
        from public.bank_transactions bt
        where bt.bank_account_id = ba.id
          and bt.organization_id = p_organization_id
          and bt.legal_entity_id = p_legal_entity_id
          and bt.balance_after is not null
        order by bt.transaction_date desc, bt.created_at desc, bt.id desc
        limit 1
      ) as ultimo_balance_after,
      coalesce(ba.initial_balance, 0) + coalesce((
        select sum(case when bt.transaction_type = 'credit' then bt.amount else -bt.amount end)
        from public.bank_transactions bt
        where bt.bank_account_id = ba.id
          and bt.organization_id = p_organization_id
          and bt.legal_entity_id = p_legal_entity_id
      ), 0) as saldo_calculado
    from public.bank_accounts ba
    where ba.organization_id = p_organization_id
      and ba.legal_entity_id = p_legal_entity_id
      and ba.is_active = true
  )
  select
    coalesce(sum(saldo_reportado), 0),
    coalesce(sum(
      case
        when saldo_reportado = 0 and num_movs > 0 then coalesce(ultimo_balance_after, saldo_calculado)
        else saldo_reportado
      end
    ), 0),
    coalesce(bool_or(saldo_reportado = 0 and num_movs > 0 and coalesce(ultimo_balance_after, saldo_calculado) <> 0), false),
    count(*)::integer
  into v_saldo_reportado, v_saldo_bancos, v_saldo_movs_fallback, v_cuentas
  from cuentas_saldo;

  select count(*) filter (where bt.status = 'pending'), count(*)
    into v_movs_pendientes, v_movs_total
  from public.bank_transactions bt
  where bt.organization_id = p_organization_id
    and bt.legal_entity_id = p_legal_entity_id;

  -- CxC / CxP unificado con portfolio_invoices (I no canceladas menos aplicaciones confirmadas).
  with cartera as (
    select
      f.id,
      f.issuer_rfc,
      f.receiver_rfc,
      f.payment_method,
      f.issue_date,
      greatest(
        coalesce(f.total_amount, 0) - (
          coalesce((select sum(pa.amount_cents) from public.payment_applications pa where pa.cfdi_document_id = f.id and pa.status = 'confirmed'), 0)
          + coalesce((select sum(ca.amount_cents) from public.credit_applications ca where ca.invoice_cfdi_id = f.id), 0)
          + coalesce((select sum(sp.amount_cents) from public.supplier_payments sp where sp.cfdi_document_id = f.id and sp.status = 'paid'), 0)
        ) / 100.0,
        0
      ) as saldo,
      (f.issue_date::date + coalesce(
        case when f.issuer_rfc = v_rfc then c.payment_terms_days else pv.payment_terms_days end,
        30
      )) as due_date
    from public.cfdi_documents f
    left join public.customers c on c.legal_entity_id = p_legal_entity_id and c.rfc = f.receiver_rfc
    left join public.providers pv on pv.legal_entity_id = p_legal_entity_id and pv.rfc = f.issuer_rfc
    where f.organization_id = p_organization_id
      and f.legal_entity_id = p_legal_entity_id
      and f.cfdi_type = 'I'
      and coalesce(f.sat_status, '') not ilike '%cancel%'
      and (f.issuer_rfc = v_rfc or f.receiver_rfc = v_rfc)
  )
  select
    count(*) filter (where issuer_rfc = v_rfc and saldo > 0.009),
    coalesce(sum(saldo) filter (where issuer_rfc = v_rfc and saldo > 0.009), 0),
    count(*) filter (where issuer_rfc = v_rfc and saldo > 0.009 and due_date < current_date),
    coalesce(sum(saldo) filter (where issuer_rfc = v_rfc and saldo > 0.009 and due_date < current_date), 0),
    count(*) filter (where receiver_rfc = v_rfc and saldo > 0.009),
    coalesce(sum(saldo) filter (where receiver_rfc = v_rfc and saldo > 0.009), 0),
    count(*) filter (where issuer_rfc = v_rfc and payment_method = 'PPD' and saldo > 0.009),
    coalesce(sum(saldo) filter (where issuer_rfc = v_rfc and payment_method = 'PPD' and saldo > 0.009), 0)
  into v_cxc_count, v_cxc_total, v_cxc_vencidas, v_cxc_vencido_total, v_cxp_count, v_cxp_total, v_ppd_cxc_count, v_ppd_cxc_total
  from cartera;

  -- REP: PPD pagado sin complemento vigente persistido.
  select count(*) into v_rep_pendientes
  from public.cfdi_documents d
  where d.organization_id = p_organization_id
    and d.legal_entity_id = p_legal_entity_id
    and d.cfdi_type = 'I'
    and d.payment_method = 'PPD'
    and coalesce(d.sat_status, '') not ilike '%cancel%'
    and exists (select 1 from public.match_cfdi_links l where l.cfdi_document_id = d.id)
    and not exists (
      select 1
      from public.payment_complement_documents pcd
      join public.payment_complements pc on pc.id = pcd.payment_complement_id
      where upper(pcd.related_cfdi_uuid) = upper(d.uuid)
        and pc.organization_id = p_organization_id
        and pc.legal_entity_id = p_legal_entity_id
        and coalesce(pc.is_current, true) = true
        and coalesce(pc.status, '') not in ('superseded', 'rejected')
    );

  select count(*) into v_rep_sueltos
  from public.payment_complements pc
  where pc.organization_id = p_organization_id
    and pc.legal_entity_id = p_legal_entity_id
    and pc.payment_collection_id is null
    and coalesce(pc.is_current, true) = true
    and coalesce(pc.status, '') not in ('superseded', 'rejected');

  -- Período solicitado (YYYY-MM) o último mes con CFDI tipo I.
  v_periodo := nullif(btrim(coalesce(p_periodo, '')), '');
  if v_periodo is not null and v_periodo !~ '^[0-9]{4}-[0-9]{2}$' then
    v_periodo := null;
  end if;
  if v_periodo is null then
    select to_char(max(d.issue_date), 'YYYY-MM') into v_periodo
    from public.cfdi_documents d
    where d.organization_id = p_organization_id
      and d.legal_entity_id = p_legal_entity_id
      and d.cfdi_type = 'I';
  end if;

  if v_periodo is not null then
    select
      coalesce(sum(case when d.issuer_rfc = v_rfc then d.total_amount else 0 end), 0),
      coalesce(sum(case when d.receiver_rfc = v_rfc then d.total_amount else 0 end), 0)
    into v_ventas, v_compras
    from public.cfdi_documents d
    where d.organization_id = p_organization_id
      and d.legal_entity_id = p_legal_entity_id
      and d.cfdi_type = 'I'
      and coalesce(d.sat_status, '') not ilike '%cancel%'
      and to_char(d.issue_date, 'YYYY-MM') = v_periodo;
    v_resultado := v_ventas - v_compras;

    v_periodo_anterior := to_char((to_date(v_periodo || '-01', 'YYYY-MM-DD') - interval '1 month'), 'YYYY-MM');
    select
      coalesce(sum(case when d.issuer_rfc = v_rfc then d.total_amount else 0 end), 0),
      coalesce(sum(case when d.receiver_rfc = v_rfc then d.total_amount else 0 end), 0)
    into v_ventas_anterior, v_compras_anterior
    from public.cfdi_documents d
    where d.organization_id = p_organization_id
      and d.legal_entity_id = p_legal_entity_id
      and d.cfdi_type = 'I'
      and coalesce(d.sat_status, '') not ilike '%cancel%'
      and to_char(d.issue_date, 'YYYY-MM') = v_periodo_anterior;
    v_resultado_anterior := v_ventas_anterior - v_compras_anterior;
  end if;

  if v_cxc_vencidas > 0 then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'error',
      'titulo', 'Cartera vencida',
      'mensaje', format('Tienes %s factura(s) vencida(s) por %s.', v_cxc_vencidas, to_char(v_cxc_vencido_total, 'FM999,999,999.00')),
      'ruta', '/cartera',
      'accion', 'Ir a cartera'
    );
  end if;

  if v_rep_pendientes > 0 then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'warning',
      'titulo', 'REP pendientes',
      'mensaje', format('%s factura(s) PPD pagadas sin REP vinculado. Revisa si falta o se emitió fuera.', v_rep_pendientes),
      'ruta', '/rep?tab=monitor',
      'accion', 'Revisar REP'
    );
  end if;

  if v_movs_pendientes > 0 then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'info',
      'titulo', 'Conciliación',
      'mensaje', format('%s de %s movimientos bancarios sin conciliar.', v_movs_pendientes, v_movs_total),
      'ruta', '/conciliacion',
      'accion', 'Conciliar ahora'
    );
  end if;

  select o.* into v_obligacion
  from public.tax_obligations o
  where o.organization_id = p_organization_id
    and o.legal_entity_id = p_legal_entity_id
    and o.status in ('calculada', 'revisada')
  order by o.due_date asc
  limit 1;

  if v_obligacion.id is not null then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'warning',
      'titulo', 'Fiscal',
      'mensaje', format('%s de %s está lista para revisión (vence %s).',
        v_obligacion.obligation_name, to_char(make_date(v_obligacion.period_year, v_obligacion.period_month, 1), 'MM/YYYY'),
        to_char(v_obligacion.due_date, 'DD/MM/YYYY')),
      'ruta', '/obligaciones',
      'accion', 'Ver Obligaciones'
    );
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'event_type', e.event_type,
    'created_at', e.created_at,
    'entity_type', e.entity_type
  ) order by e.created_at desc), '[]'::jsonb)
  into v_eventos
  from (
    select event_type, created_at, entity_type
    from public.audit_events
    where organization_id = p_organization_id
    order by created_at desc
    limit 5
  ) e;

  if v_periodo is not null then
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'mes', s.mes,
          'entradas', s.entradas,
          'salidas', s.salidas,
          'neto', s.neto
        ) order by s.mes
      ),
      '[]'::jsonb
    )
    into v_serie
    from (
      select
        to_char(date_trunc('month', bt.transaction_date), 'YYYY-MM') as mes,
        sum(case when bt.transaction_type = 'credit' then bt.amount else 0 end) as entradas,
        sum(case when bt.transaction_type = 'debit' then bt.amount else 0 end) as salidas,
        sum(case when bt.transaction_type = 'credit' then bt.amount else -bt.amount end) as neto
      from public.bank_transactions bt
      where bt.organization_id = p_organization_id
        and bt.legal_entity_id = p_legal_entity_id
        and bt.transaction_date >= (to_date(v_periodo || '-01', 'YYYY-MM-DD') - interval '5 months')::date
        and bt.transaction_date < (to_date(v_periodo || '-01', 'YYYY-MM-DD') + interval '1 month')::date
      group by 1
    ) s;
  end if;

  return jsonb_build_object(
    'bancos', jsonb_build_object(
      'saldo', v_saldo_bancos,
      'saldo_reportado', v_saldo_reportado,
      'saldo_fuente', case when v_saldo_movs_fallback then 'movimientos_fallback' else 'current_balance' end,
      'cuentas', v_cuentas
    ),
    'cxc', jsonb_build_object(
      'total', v_cxc_total, 'facturas', v_cxc_count,
      'vencidas', v_cxc_vencidas, 'monto_vencido', v_cxc_vencido_total,
      'ppd_sin_pago_total', v_ppd_cxc_total, 'ppd_sin_pago_facturas', v_ppd_cxc_count,
      'fuente', 'cartera_unificada'
    ),
    'cxp', jsonb_build_object(
      'total', v_cxp_total, 'facturas', v_cxp_count,
      'fuente', 'cartera_unificada'
    ),
    'rep', jsonb_build_object(
      'pendientes', v_rep_pendientes,
      'sueltos_sin_cobro', v_rep_sueltos
    ),
    'conciliacion', jsonb_build_object(
      'pendientes', v_movs_pendientes,
      'total', v_movs_total,
      'conciliados', greatest(v_movs_total - v_movs_pendientes, 0)
    ),
    'resultado', jsonb_build_object(
      'periodo', v_periodo, 'ventas', v_ventas, 'compras', v_compras,
      'resultado', v_resultado, 'fuente', 'cfdi',
      'anterior', jsonb_build_object(
        'periodo', v_periodo_anterior,
        'ventas', v_ventas_anterior,
        'compras', v_compras_anterior,
        'resultado', v_resultado_anterior
      )
    ),
    'alertas', v_alertas,
    'eventos', v_eventos,
    'serie', v_serie,
    'generado_at', now()
  );
end;
$$;

notify pgrst, 'reload schema';
