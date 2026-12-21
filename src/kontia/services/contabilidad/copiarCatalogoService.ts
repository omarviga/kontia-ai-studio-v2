/**
 * KONTIA — Copiar catálogo de cuentas entre contribuyentes
 * ---------------------------------------------------------------------------
 * Para despachos con varios RFCs de estructura similar: copia el catálogo de una empresa
 * a otra (misma organización). No duplica rutas ni reglas: reutiliza `chart_of_accounts`.
 * Idempotente: omite los códigos que ya existen en el destino.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export interface CuentaOrigen {
  id: string;
  accountCode: string;
  accountName: string;
  accountType: string;
  satGroupingCode: string | null;
  parentAccountId: string | null;
}

/** Ordena por código (padres primero) para poder resolver la jerarquía al copiar. */
export function ordenarPorCodigo(cuentas: CuentaOrigen[]): CuentaOrigen[] {
  return [...cuentas].sort((a, b) => a.accountCode.localeCompare(b.accountCode, undefined, { numeric: true }));
}

/** Códigos ya presentes en el destino (para omitir y hacer idempotente). */
export function codigosYaPresentes(origen: CuentaOrigen[], destinosExistentes: string[]): string[] {
  const existentes = new Set(destinosExistentes.map((c) => c.trim()));
  return origen.filter((c) => existentes.has(c.accountCode.trim())).map((c) => c.accountCode);
}

interface CuentaDestino {
  id: string;
  account_code: string;
  account_name: string;
  account_type: string;
  sat_grouping_code: string | null;
  parent_account_id: string | null;
  es_efectivo: boolean | null;
  clasificacion_balance: string | null;
  actividad_flujo: string | null;
  tax_role: string | null;
}

export async function copiarCatalogo(opts: {
  organizationId: string;
  entityOrigenId: string;
  entityDestinoId: string;
}): Promise<{ copiadas: number; omitidas: number }> {
  const sb = getSupabase();

  const { data: origenData, error: errOrigen } = await sb
    .from('chart_of_accounts')
    .select('id, account_code, account_name, account_type, sat_grouping_code, parent_account_id, es_efectivo, clasificacion_balance, actividad_flujo, tax_role')
    .eq('organization_id', opts.organizationId)
    .eq('legal_entity_id', opts.entityOrigenId)
    .order('account_code');
  if (errOrigen) throw new Error(`Leyendo catálogo de origen: ${errOrigen.message}`);

  const origen = (origenData ?? []) as CuentaDestino[];
  if (origen.length === 0) throw new Error('El contribuyente de origen no tiene catálogo.');

  const { data: destinoData, error: errDestino } = await sb
    .from('chart_of_accounts')
    .select('account_code')
    .eq('organization_id', opts.organizationId)
    .eq('legal_entity_id', opts.entityDestinoId);
  if (errDestino) throw new Error(`Leyendo catálogo de destino: ${errDestino.message}`);

  const existentes = new Set((destinoData ?? []).map((d) => String(d.account_code).trim()));
  const ordenadas = ordenarPorCodigo(
    origen.map((c) => ({
      id: String(c.id),
      accountCode: String(c.account_code),
      accountName: String(c.account_name),
      accountType: String(c.account_type),
      satGroupingCode: c.sat_grouping_code === null ? null : String(c.sat_grouping_code),
      parentAccountId: c.parent_account_id === null ? null : String(c.parent_account_id),
    }))
  );

  const idNuevoPorCodigo = new Map<string, string>();
  let copiadas = 0;
  let omitidas = 0;

  for (const cuenta of ordenadas) {
    const codigo = cuenta.accountCode.trim();
    if (existentes.has(codigo)) { omitidas++; continue; }
    const original = origen.find((c) => String(c.id) === cuenta.id);
    const parentId = cuenta.parentAccountId ? idNuevoPorCodigo.get(cuenta.parentAccountId) ?? null : null;
    const { data, error } = await sb.from('chart_of_accounts').insert({
      organization_id: opts.organizationId,
      legal_entity_id: opts.entityDestinoId,
      account_code: cuenta.accountCode,
      account_name: cuenta.accountName,
      account_type: cuenta.accountType,
      sat_grouping_code: cuenta.satGroupingCode,
      parent_account_id: parentId,
      is_active: true,
      es_efectivo: original?.es_efectivo ?? false,
      clasificacion_balance: original?.clasificacion_balance ?? null,
      actividad_flujo: original?.actividad_flujo ?? null,
      tax_role: original?.tax_role ?? null,
    }).select('id').single();
    if (error) { omitidas++; continue; }
    idNuevoPorCodigo.set(cuenta.id, String(data.id));
    copiadas++;
  }

  return { copiadas, omitidas };
}
