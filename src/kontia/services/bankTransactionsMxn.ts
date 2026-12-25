import { getSupabase } from '@/kontia/lib/supabase';

export interface MovimientoBancarioMxn {
  id: string;
  transaction_date: string;
  description: string;
  amount: number;
}

export interface ConsultaBancosMxnParams {
  organizationId?: string | undefined;
  legalEntityId: string;
  transactionType: 'debit' | 'credit';
  status?: 'pending' | 'reconciled' | 'in_transit' | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

/**
 * Consulta movimientos bancarios en MXN SIN usar embedding PostgREST
 * (`bank_accounts!inner(currency)`), evitando errores de relación/caché
 * entre `bank_transactions` y `bank_accounts` cuando la FK es compuesta.
 */
export async function cargarMovimientosBancariosMxn(
  params: ConsultaBancosMxnParams,
): Promise<{ data: MovimientoBancarioMxn[]; error: { message: string } | null }> {
  const sb = getSupabase();
  let accQuery = sb
    .from('bank_accounts')
    .select('id, currency')
    .eq('legal_entity_id', params.legalEntityId)
    .eq('currency', 'MXN');
  if (params.organizationId) {
    accQuery = accQuery.eq('organization_id', params.organizationId);
  }
  const accRes = await accQuery;
  if (accRes.error) {
    return { data: [], error: { message: accRes.error.message } };
  }
  const mxnIds = (accRes.data ?? []).map((a) => String(a.id));
  if (mxnIds.length === 0) {
    return { data: [], error: null };
  }

  let txQuery = sb
    .from('bank_transactions')
    .select('id, transaction_date, description, amount')
    .eq('legal_entity_id', params.legalEntityId)
    .in('bank_account_id', mxnIds)
    .eq('transaction_type', params.transactionType)
    .order('transaction_date', { ascending: false })
    .order('id');

  if (params.organizationId) {
    txQuery = txQuery.eq('organization_id', params.organizationId);
  }
  if (params.status) {
    txQuery = txQuery.eq('status', params.status);
  }
  const limit = params.limit ?? 100;
  if (typeof params.offset === 'number') {
    txQuery = txQuery.range(params.offset, params.offset + limit - 1);
  } else {
    txQuery = txQuery.limit(limit);
  }

  const txRes = await txQuery;
  if (txRes.error) {
    return { data: [], error: { message: txRes.error.message } };
  }
  return {
    data: (txRes.data ?? []).map((row) => ({
      id: String(row.id),
      transaction_date: String(row.transaction_date),
      description: String(row.description ?? ''),
      amount: Number(row.amount ?? 0),
    })),
    error: null,
  };
}
